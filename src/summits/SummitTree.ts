import { checkBudget, checkFinite, checkIndex, checkMask, GeometryError } from '../geometry/GeometryError';
import type { SurfaceDomain } from '../geometry/SurfaceDomain';
import { meshGraph } from './meshGraph';

/** One local maximum. Ids are ranks: 0 is the highest summit on the map. */
export interface Summit {
  readonly id: number;
  readonly vertex: number;
  readonly height: number;
  /** Vertex where this summit's region first joins a higher one, or null for the highest summit of a connected piece. */
  readonly pass: number | null;
  readonly passHeight: number | null;
  /** The higher summit it joins there. */
  readonly parent: number | null;
  /** Height above the pass; for a summit without a pass, height above the lowest value it is connected to. */
  readonly prominence: number;
}

export interface SummitPass {
  /** The lowest vertex on the best route between two locations. */
  readonly vertex: number;
  readonly height: number;
  /** Lower of the two end heights minus the pass height. Never negative. */
  readonly dip: number;
}

export interface SummitTreeOptions {
  /** 1 = use this vertex. Vertices with non-finite values are always left out. */
  validity?: Uint8Array | undefined;
  budgetBytes?: number | undefined;
}

/** Rank vertices from high to low. Equal values are ordered by vertex index, so every result is deterministic. */
function descendingOrder(values: Float64Array, valid: Uint8Array): Uint32Array {
  let count = 0;
  for (let v = 0; v < valid.length; v++) count += valid[v]!;
  const order = new Uint32Array(count);
  for (let v = 0, i = 0; v < valid.length; v++) if (valid[v]) order[i++] = v;
  return order.sort((a, b) => values[b]! - values[a]! || a - b);
}

/**
 * The merge tree of a vertex map: how the regions above a threshold appear, grow and join
 * as the threshold is lowered from the highest value to the lowest. It holds the clusters
 * at every threshold at once.
 *
 * Connectivity is the mesh edge graph, the same rule `findClusters` uses. For troughs,
 * negate the map first.
 */
export class SummitTree {
  readonly vertexCount: number;
  readonly validCount: number;
  readonly byteLength: number;
  readonly summits: readonly Summit[];
  private readonly values: Float64Array;
  private readonly rank: Int32Array;
  private readonly ascent: Int32Array;
  private readonly territory: Int32Array;
  private readonly passRank: Float64Array;
  /** For each merge: the summit chains [pass vertex, neighbour in the other region]. */
  private readonly bridges: ReadonlyArray<readonly [number, number]>;

  constructor(readonly domain: SurfaceDomain, input: ArrayLike<number>, options: SummitTreeOptions = {}) {
    const n = domain.vertexCount;
    if (input.length !== n) throw new GeometryError('invalid-shape', `Map has ${input.length} values; the surface has ${n} vertices`);
    checkMask(options.validity, n);
    checkBudget(domain.byteLength + n * 40, options.budgetBytes);
    const values = Float64Array.from(input), valid = new Uint8Array(n);
    for (let v = 0; v < n; v++) valid[v] = Number.isFinite(values[v]!) && (options.validity?.[v] ?? 1) ? 1 : 0;
    const order = descendingOrder(values, valid);
    if (!order.length) throw new GeometryError('invalid-shape', 'The map has no finite values inside the validity mask');

    const { offsets, neighbors } = meshGraph(domain);
    const rank = new Int32Array(n).fill(-1), ascent = new Int32Array(n).fill(-1), territory = new Int32Array(n).fill(-1);
    const root = new Int32Array(n).fill(-1), leader = new Int32Array(n).fill(-1);
    const find = (v: number): number => {
      while (root[v] !== v) { root[v] = root[root[v]!]!; v = root[v]!; }
      return v;
    };
    const peaks: number[] = [], parents: (number | null)[] = [], passes: (number | null)[] = [], bridges: [number, number][] = [];
    for (let i = 0; i < order.length; i++) {
      const v = order[i]!;
      rank[v] = i; root[v] = v;
      // The highest neighbour of each region that already touches this vertex.
      const touching: { region: number; via: number }[] = [];
      for (let k = offsets[v]!; k < offsets[v + 1]!; k++) {
        const u = neighbors[k]!;
        if (rank[u]! < 0) continue;
        const region = find(u), known = touching.find(entry => entry.region === region);
        if (!known) touching.push({ region, via: u });
        else if (rank[u]! < rank[known.via]!) known.via = u;
      }
      if (!touching.length) {
        territory[v] = leader[v] = peaks.length;
        peaks.push(v); parents.push(null); passes.push(null);
        continue;
      }
      touching.sort((a, b) => rank[a.via]! - rank[b.via]!);
      const steepest = touching[0]!;
      ascent[v] = steepest.via; territory[v] = territory[steepest.via]!;
      // Summit ids increase as height falls, so the smallest leader is the highest summit.
      const survivor = touching.reduce((best, entry) => Math.min(best, leader[entry.region]!), Infinity);
      root[v] = steepest.region;
      for (const entry of touching) {
        const summit = leader[entry.region]!;
        if (summit !== survivor) { parents[summit] = survivor; passes[summit] = v; }
        if (entry !== steepest) { root[entry.region] = steepest.region; bridges.push([v, entry.via]); }
      }
      leader[steepest.region] = survivor;
    }

    // The lowest value connected to each remaining (never merged) summit.
    const base = new Map<number, number>();
    for (const v of order) base.set(leader[find(v)]!, values[v]!);
    this.summits = Object.freeze(peaks.map((vertex, id): Summit => {
      const pass = passes[id]!, height = values[vertex]!;
      return Object.freeze({
        id, vertex, height, pass, passHeight: pass === null ? null : values[pass]!, parent: parents[id]!,
        prominence: height - (pass === null ? base.get(id)! : values[pass]!)
      });
    }));
    this.passRank = Float64Array.from(passes, pass => (pass === null ? Infinity : rank[pass]!));
    this.vertexCount = n; this.validCount = order.length;
    this.values = values; this.rank = rank; this.ascent = ascent; this.territory = territory; this.bridges = bridges;
    this.byteLength = n * 20 + peaks.length * 96 + bridges.length * 32;
  }

  value(vertex: number): number { checkIndex(vertex, this.vertexCount, 'vertex'); return this.values[vertex]!; }
  isValid(vertex: number): boolean { checkIndex(vertex, this.vertexCount, 'vertex'); return this.rank[vertex]! >= 0; }

  /** The summit reached by always stepping to the highest neighbour, or null outside the valid map. */
  summitOf(vertex: number): Summit | null {
    checkIndex(vertex, this.vertexCount, 'vertex');
    return this.summits[this.territory[vertex]!] ?? null;
  }

  /** Summits that rise at least this far above their pass, highest first. */
  prominentSummits(minProminence = 0): Summit[] {
    checkFinite(minProminence, 'minProminence', 0);
    return this.summits.filter(summit => summit.prominence >= minProminence);
  }

  /** The summit that leads this summit's region once everything at or above `level` is joined up. */
  leaderAt(summit: number, level: number, minProminence = 0): number {
    checkIndex(summit, this.summits.length, 'summit');
    let current = this.summits[summit]!;
    while (current.parent !== null && (current.passHeight! >= level || current.prominence < minProminence)) current = this.summits[current.parent]!;
    return current.id;
  }

  /**
   * Cluster labels at one threshold (value >= threshold): the leading summit's id, or -1.
   * Matches a flood fill at that threshold.
   */
  clustersAt(threshold: number): Int32Array {
    checkFinite(threshold, 'threshold');
    const leaders = this.summits.map(summit => this.leaderAt(summit.id, threshold));
    return Int32Array.from(this.territory, (summit, v) => (summit >= 0 && this.values[v]! >= threshold ? leaders[summit]! : -1));
  }

  /** Territories of the summits that pass a prominence floor; lesser summits fall to the one they join. */
  territories(minProminence = 0): Int32Array {
    checkFinite(minProminence, 'minProminence', 0);
    const leaders = this.summits.map(summit => this.leaderAt(summit.id, Infinity, minProminence));
    return Int32Array.from(this.territory, summit => (summit >= 0 ? leaders[summit]! : -1));
  }

  /**
   * The best route between two vertices is the one whose lowest point is as high as possible;
   * that lowest point is the pass. Returns null when the valid map does not connect them.
   */
  passBetween(a: number, b: number): SummitPass | null {
    checkIndex(a, this.vertexCount, 'vertex'); checkIndex(b, this.vertexCount, 'vertex');
    let first = this.territory[a]!, second = this.territory[b]!;
    if (first < 0 || second < 0) return null;
    // Both ends can climb to their summit, so only the summits' pass or an end itself can be lowest.
    let vertex = this.rank[a]! > this.rank[b]! ? a : b;
    while (first !== second) {
      if (this.passRank[first]! > this.passRank[second]!) [first, second] = [second, first];
      const summit = this.summits[first]!;
      if (summit.pass === null) return null;
      if (this.rank[summit.pass]! > this.rank[vertex]!) vertex = summit.pass;
      first = summit.parent!;
    }
    const height = this.values[vertex]!;
    return { vertex, height, dip: Math.min(this.values[a]!, this.values[b]!) - height };
  }

  /**
   * A ridge route between two vertices along mesh edges whose lowest point is their pass.
   * It climbs steepest-first from each pass, so it follows the terrain rather than the
   * shortest distance. Returns an empty array when the ends are not connected.
   */
  routeBetween(a: number, b: number): Uint32Array {
    if (!this.passBetween(a, b)) return new Uint32Array(0);
    const climb = (v: number): number[] => {
      const chain = [v];
      while (this.ascent[v]! >= 0) { v = this.ascent[v]!; chain.push(v); }
      return chain;
    };
    // Each bridge joins two territories; together they form a tree over the summits.
    const links = new Map<number, { to: number; from: number; via: number }[]>();
    const link = (x: number, y: number) => {
      const from = this.territory[x]!, entry = { to: this.territory[y]!, from: x, via: y }, list = links.get(from);
      if (list) list.push(entry); else links.set(from, [entry]);
    };
    for (const [x, y] of this.bridges) { link(x, y); link(y, x); }
    const start = this.territory[a]!, end = this.territory[b]!;
    const reached = new Map<number, { to: number; from: number; via: number; previous: number } | null>([[start, null]]), queue = [start];
    for (let i = 0; i < queue.length && !reached.has(end); i++) {
      for (const entry of links.get(queue[i]!) ?? []) {
        if (reached.has(entry.to)) continue;
        reached.set(entry.to, { ...entry, previous: queue[i]! }); queue.push(entry.to);
      }
    }
    const crossings: { from: number; via: number }[] = [];
    for (let summit = end; ;) { const step = reached.get(summit); if (!step) break; crossings.unshift(step); summit = step.previous; }
    const walk = climb(a);
    for (const { from, via } of crossings) walk.push(...climb(from).reverse(), ...climb(via));
    walk.push(...climb(b).reverse());
    // Cut out-and-back spurs; what remains is the unique simple path.
    const path: number[] = [], position = new Map<number, number>();
    for (const v of walk) {
      const seen = position.get(v);
      if (seen === undefined) { position.set(v, path.length); path.push(v); continue; }
      for (const dropped of path.splice(seen + 1)) position.delete(dropped);
    }
    return Uint32Array.from(path);
  }
}

export function buildSummitTree(domain: SurfaceDomain, values: ArrayLike<number>, options: SummitTreeOptions = {}): SummitTree {
  return new SummitTree(domain, values, options);
}
