import { createGeodesicIndex } from '@src/index.js';
import type { SurfaceDomain, SurfaceMetric } from '@src/index.js';
import { seededRandom } from './data';

export type StudyName = 'a' | 'b';

/** Study A has two centres; study B has one continuous strip between the same two places. */
const PLACES = { posterior: [-62, -44, 10], anterior: [-60, -8, -4] } as const;
const EFFECT_SIGMA_MM = 9;
const NOISE_SD = 0.7;
/** Neighbour-averaging passes that give each participant's noise its smoothness. */
const SMOOTHING_PASSES = 20;
export const MAX_PARTICIPANTS = 48;

export interface SummitCohort {
  /** The constructed effect, before any participant noise. */
  truth: Record<StudyName, Float32Array>;
  /** Noise is drawn once and shared by both studies, so only the truth differs between them. */
  participants: (study: StudyName, count: number) => Float32Array[];
  mean: (study: StudyName, count: number) => Float32Array;
}

function nearest(positions: Float64Array, point: readonly [number, number, number]): number {
  let best = 0, distance = Infinity;
  for (let v = 0; v < positions.length / 3; v++) {
    const d = Math.hypot(positions[3 * v]! - point[0], positions[3 * v + 1]! - point[1], positions[3 * v + 2]! - point[2]);
    if (d < distance) { distance = d; best = v; }
  }
  return best;
}

function smoothNoise(domain: SurfaceDomain, offsets: Uint32Array, neighbors: Uint32Array, random: () => number): Float32Array {
  const n = domain.vertexCount;
  let values = Float32Array.from({ length: n }, () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random())), next = new Float32Array(n);
  for (let pass = 0; pass < SMOOTHING_PASSES; pass++) {
    for (let v = 0; v < n; v++) {
      let sum = values[v]!;
      for (let k = offsets[v]!; k < offsets[v + 1]!; k++) sum += values[neighbors[k]!]!;
      next[v] = sum / (1 + offsets[v + 1]! - offsets[v]!);
    }
    [values, next] = [next, values];
  }
  const sd = Math.sqrt(values.reduce((sum, x) => sum + x * x, 0) / n);
  return values.map(x => x / sd * NOISE_SD);
}

/** Two synthetic studies on the folded fs_LR surface. Deterministic for a seed. */
export function createSummitCohort(metric: SurfaceMetric, seed: number): SummitCohort {
  const { domain } = metric, n = domain.vertexCount, positions = metric.copyPositions(), index = createGeodesicIndex(metric);
  const posterior = nearest(positions, PLACES.posterior), anterior = nearest(positions, PLACES.anterior);
  const strip = index.shortestPath(posterior, anterior).locations.flatMap(location => (location.kind === 'vertex' ? [location.vertex] : []));
  const effect = (seeds: number[]) => Float32Array.from(index.distanceToRegion(seeds), d => Math.exp(-d * d / (2 * EFFECT_SIGMA_MM ** 2)));
  const truth = { a: effect([posterior, anterior]), b: effect(strip) };

  const offsets = new Uint32Array(n + 1), neighbors = new Uint32Array(domain.topology.edgeCount * 2);
  for (let v = 0; v < n; v++) { const list = domain.topology.neighbors(v); neighbors.set(list, offsets[v]!); offsets[v + 1] = offsets[v]! + list.length; }
  const random = seededRandom(seed), noise: Float32Array[] = [];
  const noiseFor = (count: number) => { while (noise.length < count) noise.push(smoothNoise(domain, offsets, neighbors, random)); return noise.slice(0, count); };
  const participants = (study: StudyName, count: number) => noiseFor(count).map(map => map.map((x, v) => x + truth[study][v]!));
  return {
    truth, participants,
    mean: (study, count) => {
      const sum = new Float64Array(n);
      for (const map of noiseFor(count)) for (let v = 0; v < n; v++) sum[v]! += map[v]!;
      return Float32Array.from(sum, (x, v) => x / count + truth[study][v]!);
    }
  };
}
