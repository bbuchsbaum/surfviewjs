import { describe, expect, it } from 'vitest';
import { SurfaceDomain } from '../../../src/geometry/SurfaceDomain';
import { buildVertexAdjacency } from '../../../src/utils/meshAdjacency';
import { findClusters } from '../../../src/utils/statistics';
import { buildSummitTree } from '../../../src/summits/SummitTree';
import { gridDomain, random } from './helpers';

/** Highest threshold at which a flood fill still joins a and b. */
function bruteForcePass(domain: SurfaceDomain, values: Float64Array, a: number, b: number): number | null {
  for (const level of [...new Set([...values].filter(Number.isFinite))].sort((x, y) => y - x)) {
    if (values[a]! < level || values[b]! < level) continue;
    const seen = new Set([a]), queue = [a];
    for (const v of queue) for (const u of domain.topology.neighbors(v)) if (!seen.has(u) && values[u]! >= level) { seen.add(u); queue.push(u); }
    if (seen.has(b)) return level;
  }
  return null;
}
/** Two clusterings are the same when their labels map one to one. */
function samePartition(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  const forward = new Map<number, number>(), back = new Map<number, number>();
  return Array.from(a).every((x, i) => {
    const y = b[i]!;
    if ((x < 0) !== (y < 0)) return false;
    if (x < 0) return true;
    if (!forward.has(x)) forward.set(x, y);
    if (!back.has(y)) back.set(y, x);
    return forward.get(x) === y && back.get(y) === x;
  });
}
const row = [1, 5, 3, 4, 2, 6, 0, 3, 1];

describe('SummitTree', () => {
  it('reads summits, passes and prominence from a hand-checked ridge', () => {
    // A 9 x 2 strip whose two rows are equal.
    const { domain } = gridDomain(9, 2);
    const tree = buildSummitTree(domain, [...row, ...row]);
    const summits = tree.prominentSummits(0.5);
    expect(summits.map(s => [s.vertex % 9, s.height, s.passHeight, s.prominence])).toEqual([
      [5, 6, null, 6], [1, 5, 2, 3], [3, 4, 3, 1], [7, 3, 0, 3]
    ]);
    expect(tree.summits[summits[1]!.parent!]!.vertex % 9).toBe(5);
    expect(tree.summits[summits[2]!.parent!]!.vertex % 9).toBe(1);
    expect(tree.passBetween(1, 5)).toMatchObject({ height: 2, dip: 3 });
    expect(tree.passBetween(3, 5)).toMatchObject({ height: 2, dip: 2 });
  });

  it.each([1, 2, 3, 4])('matches flood-fill clusters at every threshold, with and without missing vertices (seed %i)', seed => {
    const { domain, faces } = gridDomain(13, 11), next = random(seed);
    // Coarse rounding forces many ties.
    const values = Float64Array.from({ length: domain.vertexCount }, () => Math.round(next() * 12) / 4);
    if (seed > 2) for (let v = 0; v < values.length; v++) if (next() < 0.2) values[v] = NaN;
    const tree = buildSummitTree(domain, values), neighbors = buildVertexAdjacency(faces, domain.vertexCount).neighbors;
    for (let threshold = 0; threshold <= 3; threshold += 0.25) {
      const mask = Uint8Array.from(values, value => Number(value >= threshold));
      expect(samePartition(tree.clustersAt(threshold), findClusters(mask, neighbors).clusterIds)).toBe(true);
    }
  });

  it.each([5, 6, 7])('finds the highest possible pass and a connected route that attains it (seed %i)', seed => {
    const { domain } = gridDomain(10, 9), next = random(seed);
    const values = Float64Array.from({ length: domain.vertexCount }, () => Math.round(next() * 40) / 10);
    if (seed === 7) for (let v = 0; v < values.length; v++) if (next() < 0.5) values[v] = NaN;
    const tree = buildSummitTree(domain, values);
    let disconnected = 0;
    for (let trial = 0; trial < 60; trial++) {
      const a = Math.floor(next() * values.length), b = Math.floor(next() * values.length);
      const pass = tree.passBetween(a, b), route = tree.routeBetween(a, b);
      if (!Number.isFinite(values[a]!) || !Number.isFinite(values[b]!)) { expect(pass).toBeNull(); expect(route).toHaveLength(0); continue; }
      const expected = bruteForcePass(domain, values, a, b);
      if (expected === null) { disconnected++; expect(pass).toBeNull(); expect(route).toHaveLength(0); continue; }
      expect(pass!.height).toBe(expected);
      expect(values[pass!.vertex]).toBe(expected);
      expect(pass!.dip).toBeCloseTo(Math.min(values[a]!, values[b]!) - expected, 12);
      expect([route[0], route[route.length - 1]]).toEqual([a, b]);
      expect(new Set(route).size).toBe(route.length);
      for (let i = 1; i < route.length; i++) expect(domain.topology.neighbors(route[i - 1]!)).toContain(route[i]);
      expect(Math.min(...[...route].map(v => values[v]!))).toBe(expected);
    }
    if (seed === 7) expect(disconnected).toBeGreaterThan(0);
  });

  it('keeps separate pieces separate and leaves masked vertices out', () => {
    const domain = new SurfaceDomain({ id: 'two', structure: 'test', vertexCount: 6, faces: [0, 1, 2, 3, 4, 5] });
    const tree = buildSummitTree(domain, [3, 1, 2, 9, 7, 8]);
    expect(tree.summits.map(s => [s.vertex, s.pass, s.prominence])).toEqual([[3, null, 2], [0, null, 2]]);
    expect(tree.passBetween(0, 3)).toBeNull();
    const masked = buildSummitTree(domain, [3, 1, 2, 9, 7, 8], { validity: Uint8Array.from([1, 1, 1, 0, 1, 1]) });
    expect(masked.isValid(3)).toBe(false);
    expect(masked.summitOf(3)).toBeNull();
    expect(masked.summits[0]!.vertex).toBe(5);
  });

  it('gives small summits to the ones they join when territories are simplified', () => {
    const { domain } = gridDomain(9, 2);
    const tree = buildSummitTree(domain, [...row, ...row]);
    const id = (column: number) => tree.summitOf(column)!.id;
    const all = tree.territories(0.5), coarse = tree.territories(1.5);
    expect(all[3]).toBe(id(3));
    expect(coarse[3]).toBe(id(1));
    expect(new Set(coarse)).toEqual(new Set([id(1), id(5), id(7)]));
  });

  it('is unchanged by a strictly increasing rescaling of the map', () => {
    const { domain } = gridDomain(12, 12), next = random(9), values = Float64Array.from({ length: 144 }, () => next());
    const a = buildSummitTree(domain, values), b = buildSummitTree(domain, values.map(v => Math.exp(3 * v)));
    expect(b.summits.map(s => [s.vertex, s.pass, s.parent])).toEqual(a.summits.map(s => [s.vertex, s.pass, s.parent]));
  });

  it('rejects maps that do not fit the surface or hold nothing', () => {
    const { domain } = gridDomain(3, 3);
    expect(() => buildSummitTree(domain, [1, 2])).toThrow(/9 vertices/);
    expect(() => buildSummitTree(domain, new Array(9).fill(NaN))).toThrow(/no finite values/);
    expect(() => buildSummitTree(domain, new Array(9).fill(1)).clustersAt(NaN)).toThrow(/threshold/);
  });
});
