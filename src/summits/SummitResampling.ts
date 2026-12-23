import { checkBudget, checkFinite, checkFraction, checkIndex, GeometryError } from '../geometry/GeometryError';
import type { GeodesicIndex } from '../geometry/GeodesicIndex';
import { runGeometrySync, type GeometryJobOptions } from '../geometry/GeometryExecutor';
import type { GeometryWorkerClient } from '../geometry/GeometryWorkerClient';
import type { SurfaceDomain } from '../geometry/SurfaceDomain';
import { SummitTree } from './SummitTree';

/** Two places to compare. Each is a set of vertices in which the local summit may move between resamples. */
export interface SummitPair { readonly a: Uint32Array; readonly b: Uint32Array }

export interface SummitResamplingInput {
  /** One map per participant, on the same vertices. */
  participants: readonly ArrayLike<number>[];
  pairs: readonly SummitPair[];
  /** Fixed vertex routes (one per pair, or empty) along which to record the resampled heights. */
  routes?: readonly Uint32Array[];
  /** Number of bootstrap resamples. Default 200. */
  resamples?: number;
  /** Seed of the participant draws; recorded in the result. Default 1. */
  seed?: number;
  budgetBytes?: number;
}

export interface SummitPairResult {
  /** The unresampled participant mean, measured by the same rule as every resample. */
  observed: { summitA: number; summitB: number; heightA: number; heightB: number; passHeight: number; passVertex: number; dip: number };
  dips: Float64Array;
  /** Most frequent pass vertices are where the two regions tend to join. */
  passVertices: Uint32Array;
  /** Row-major resamples x route length. Empty without a route. */
  profiles: Float64Array;
  routeLength: number;
}

export interface SummitResamplingResult {
  method: 'participant-bootstrap-mean';
  participants: number;
  resamples: number;
  seed: number;
  /** Vertices with a finite value in every participant; all others are left out throughout. */
  validVertices: number;
  pairs: SummitPairResult[];
}

/** mulberry32: small, seedable and identical in the worker and on the main thread. */
function randomStream(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Redraw participants with replacement, average, rebuild the whole terrain and measure the
 * dip between each pair again. In every resample each side is represented by the highest
 * local maximum of its region, and the pass is found afresh, so neither is pinned to where
 * the original map had it. A region without a local maximum uses its highest vertex, whose
 * dip is 0 when it merely slopes up to the other side.
 *
 * This describes how stable a dip is across participants like these. It is not a p-value.
 */
export function* resampleSummitsSteps(domain: SurfaceDomain, input: SummitResamplingInput): Generator<void, SummitResamplingResult, void> {
  const n = domain.vertexCount, count = input.participants.length, resamples = input.resamples ?? 200, seed = input.seed ?? 1;
  if (count < 2) throw new GeometryError('invalid-shape', 'Resampling needs at least two participants');
  if (!Number.isSafeInteger(resamples) || resamples < 1 || resamples > 10_000) throw new GeometryError('invalid-shape', 'resamples must be an integer from 1 to 10000');
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff) throw new GeometryError('invalid-shape', 'seed must be an unsigned 32-bit integer');
  if (!input.pairs.length) throw new GeometryError('invalid-shape', 'Supply at least one pair');
  const routes = input.routes ?? [];
  if (routes.length && routes.length !== input.pairs.length) throw new GeometryError('invalid-shape', 'Supply one route per pair');
  for (const map of input.participants) if (map.length !== n) throw new GeometryError('invalid-shape', 'Every participant map must match the surface');
  const routeTotal = routes.reduce((sum, route) => sum + route.length, 0);
  checkBudget(domain.byteLength + n * (8 * count + 49) + resamples * (input.pairs.length * 12 + routeTotal * 8), input.budgetBytes);

  const maps = input.participants.map(map => Float64Array.from(map));
  const validity = new Uint8Array(n);
  let validVertices = 0;
  for (let v = 0; v < n; v++) if (maps.every(map => Number.isFinite(map[v]!))) { validity[v] = 1; validVertices++; }
  const usable = (vertices: Uint32Array, name: string): Uint32Array => {
    for (const v of vertices) checkIndex(v, n, name);
    const kept = vertices.filter(v => validity[v]);
    if (!kept.length) throw new GeometryError('invalid-shape', `${name} has no vertex measured in every participant`);
    return kept;
  };
  const pairs = input.pairs.map((pair, i) => {
    const a = usable(pair.a, `pair ${i} region a`), b = usable(pair.b, `pair ${i} region b`), inA = new Set(a);
    if (b.some(v => inA.has(v))) throw new GeometryError('invalid-shape', `The two regions of pair ${i} overlap`);
    return { a, b };
  });
  for (const route of routes) for (const v of route) { checkIndex(v, n, 'route vertex'); if (!validity[v]) throw new GeometryError('invalid-shape', 'A route crosses vertices that some participants lack'); }

  const mean = new Float64Array(n), weights = new Float64Array(count);
  const measure = () => {
    mean.fill(0);
    for (let s = 0; s < count; s++) {
      const weight = weights[s]! / count, map = maps[s]!;
      if (weight) for (let v = 0; v < n; v++) mean[v]! += weight * map[v]!;
    }
    const tree = new SummitTree(domain, mean, { validity });
    // A region can reach up a taller neighbour's slope; that slope is not a summit of its own.
    const highest = (vertices: Uint32Array) => {
      const maxima = vertices.filter(v => tree.summitOf(v)!.vertex === v), candidates = maxima.length ? maxima : vertices;
      return candidates.reduce((best, v) => (mean[v]! > mean[best]! ? v : best), candidates[0]!);
    };
    return pairs.map(({ a, b }, i) => {
      const top = highest(a), other = highest(b), pass = tree.passBetween(top, other);
      if (!pass) throw new GeometryError('invalid-domain', `The valid map does not connect the two regions of pair ${i}`);
      return { summitA: top, summitB: other, heightA: mean[top]!, heightB: mean[other]!, passHeight: pass.height, passVertex: pass.vertex, dip: pass.dip };
    });
  };
  weights.fill(1);
  const results = measure().map((observed, i): SummitPairResult => ({
    observed, dips: new Float64Array(resamples), passVertices: new Uint32Array(resamples),
    routeLength: routes[i]?.length ?? 0, profiles: new Float64Array(resamples * (routes[i]?.length ?? 0))
  }));
  yield;
  const random = randomStream(seed);
  for (let r = 0; r < resamples; r++) {
    weights.fill(0);
    for (let s = 0; s < count; s++) weights[Math.floor(random() * count)]!++;
    measure().forEach((measured, i) => {
      const result = results[i]!;
      result.dips[r] = measured.dip; result.passVertices[r] = measured.passVertex;
      routes[i]?.forEach((v, j) => { result.profiles[r * result.routeLength + j] = mean[v]!; });
    });
    yield;
  }
  return { method: 'participant-bootstrap-mean', participants: count, resamples, seed, validVertices, pairs: results };
}

export function resampleSummits(domain: SurfaceDomain, input: SummitResamplingInput): SummitResamplingResult {
  return runGeometrySync(resampleSummitsSteps(domain, input));
}

/** The same kernel in the geometry worker. Cancel it with the job's signal or preview key. */
export async function resampleSummitsInWorker(client: GeometryWorkerClient, domain: SurfaceDomain, input: SummitResamplingInput, job: GeometryJobOptions = {}): Promise<SummitResamplingResult> {
  const participants = input.participants.map(map => Float64Array.from(map));
  const pairs = input.pairs.map(pair => ({ a: pair.a.slice(), b: pair.b.slice() }));
  const { signal } = job;
  const handle = await client.registerDomain(domain, signal ? { signal } : {});
  try {
    return await client.request<SummitResamplingResult>({ type: 'summit-resample', domain: handle, input: { ...input, participants, pairs } }, job);
  } finally { await client.release(handle).catch(() => {}); }
}

/**
 * Regions for one pair: everything within `radiusMm` of each summit, with shared ground
 * going to the nearer one. The radius is how far a summit is allowed to wander between resamples.
 */
export function summitNeighborhoods(index: GeodesicIndex, a: number, b: number, radiusMm: number): SummitPair {
  checkFinite(radiusMm, 'radiusMm', 0);
  if (a === b) throw new GeometryError('invalid-shape', 'Choose two different summits');
  const nearA = index.withinRadius([a], radiusMm), nearB = index.withinRadius([b], radiusMm);
  const toA = new Map(Array.from(nearA.vertices, (v, i) => [v, nearA.distances[i]!])), toB = new Map(Array.from(nearB.vertices, (v, i) => [v, nearB.distances[i]!]));
  return {
    a: nearA.vertices.filter(v => toA.get(v)! < (toB.get(v) ?? Infinity)),
    b: nearB.vertices.filter(v => toB.get(v)! < (toA.get(v) ?? Infinity))
  };
}

/** Linear-interpolation quantile of finite values. */
export function resampleQuantile(values: ArrayLike<number>, fraction: number): number {
  checkFraction(fraction, 'fraction');
  if (!values.length) throw new GeometryError('invalid-shape', 'No values');
  const sorted = Float64Array.from(values).sort(), at = fraction * (sorted.length - 1), low = Math.floor(at);
  return sorted[low]! + (at - low) * ((sorted[low + 1] ?? sorted[low]!) - sorted[low]!);
}

/** Share of resamples whose dip is at least `smallestDip`, a size that matters in the map's own units. */
export function dipSupport(dips: ArrayLike<number>, smallestDip: number): number {
  // Any noise leaves some dip, so counting dips above zero would call almost every pair separate.
  if (!(smallestDip > 0) || !Number.isFinite(smallestDip)) throw new GeometryError('invalid-shape', 'smallestDip must be a positive number');
  if (!dips.length) throw new GeometryError('invalid-shape', 'No values');
  let count = 0;
  for (let i = 0; i < dips.length; i++) if (dips[i]! >= smallestDip) count++;
  return count / dips.length;
}
