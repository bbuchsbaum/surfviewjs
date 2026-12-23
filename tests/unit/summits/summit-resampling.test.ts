import { describe, expect, it } from 'vitest';
import { GeodesicIndex } from '../../../src/geometry/GeodesicIndex';
import { SurfaceMetric } from '../../../src/geometry/SurfaceDomain';
import { dipSupport, resampleQuantile, resampleSummits, summitNeighborhoods } from '../../../src/summits/SummitResampling';
import { gridDomain, random } from './helpers';

const COLUMNS = 21, ROWS = 7;
const { domain, positions } = gridDomain(COLUMNS, ROWS);
const metric = new SurfaceMetric(domain, { positions, frame: 'test', units: 'mm' });
const at = (x: number) => 3 * COLUMNS + x;
const bump = (x: number, y: number, cx: number) => Math.exp(-((x - cx) ** 2 + (y - 3) ** 2) / 8);
function cohort(truth: (x: number, y: number) => number, noise: number, seed = 3, count = 12): Float64Array[] {
  const next = random(seed);
  return Array.from({ length: count }, () => {
    const offset = (next() - 0.5) * noise;
    return Float64Array.from({ length: COLUMNS * ROWS }, (_, v) => truth(v % COLUMNS, Math.floor(v / COLUMNS)) + offset + (next() - 0.5) * noise);
  });
}
const two = (x: number, y: number) => Math.max(bump(x, y, 5), bump(x, y, 15));
const pair = () => summitNeighborhoods(new GeodesicIndex(metric), at(5), at(15), 3);

describe('participant resampling of summits', () => {
  it('measures the exact dip and shows no spread when participants agree', () => {
    const map = Float64Array.from({ length: COLUMNS * ROWS }, (_, v) => two(v % COLUMNS, Math.floor(v / COLUMNS)));
    const result = resampleSummits(domain, { participants: [map, map, map], pairs: [pair()], resamples: 20 }).pairs[0]!;
    expect(result.observed.heightA).toBeCloseTo(1, 12);
    expect(result.observed.passHeight).toBeCloseTo(bump(10, 3, 5), 12);
    for (const dip of result.dips) expect(dip).toBeCloseTo(result.observed.dip, 12);
  });

  it('is reproducible from its seed and changes with it', () => {
    const input = { participants: cohort(two, 0.6), pairs: [pair()], resamples: 40 };
    const a = resampleSummits(domain, { ...input, seed: 7 }), b = resampleSummits(domain, { ...input, seed: 7 }), c = resampleSummits(domain, { ...input, seed: 8 });
    expect(a).toEqual(b);
    expect(a.pairs[0]!.dips).not.toEqual(c.pairs[0]!.dips);
    expect(a).toMatchObject({ method: 'participant-bootstrap-mean', participants: 12, resamples: 40, seed: 7, validVertices: COLUMNS * ROWS });
  });

  it('finds no dip along a monotone slope', () => {
    const slope = resampleSummits(domain, { participants: cohort(x => x / 10, 0), pairs: [pair()], resamples: 10 }).pairs[0]!;
    expect(slope.observed.dip).toBe(0);
    expect(Math.max(...slope.dips)).toBe(0);
  });

  it('keeps a summit whose neighbourhood reaches up a taller neighbour', () => {
    const row = [0.5, 0.8, 1, 0.9, 0.8, 0.7, 0.9, 1.1, 1.3, 1.5, 1.7, 1.9, 2.1, 2.3, 2.5, 2.7, 2.5], grid = gridDomain(17, 2), map = [...row, ...row];
    const near = new GeodesicIndex(new SurfaceMetric(grid.domain, { positions: grid.positions, frame: 'test', units: 'mm' }));
    const { observed, dips } = resampleSummits(grid.domain, { participants: [map, map, map], pairs: [summitNeighborhoods(near, 2, 15, 8)], resamples: 5 }).pairs[0]!;
    expect(observed).toMatchObject({ heightA: 1, heightB: 2.7 });
    expect([observed.summitA % 17, observed.summitB % 17]).toEqual([2, 15]);
    for (const dip of [observed.dip, ...dips]) expect(dip).toBeCloseTo(0.3, 12);
  });

  it('records resampled heights along a fixed route', () => {
    const route = Uint32Array.from({ length: 11 }, (_, i) => at(5 + i));
    const participants = cohort(two, 0), result = resampleSummits(domain, { participants, pairs: [pair()], routes: [route], resamples: 3 }).pairs[0]!;
    expect(result.routeLength).toBe(11);
    route.forEach((v, j) => expect(result.profiles[2 * 11 + j]).toBeCloseTo(participants[0]![v]!, 12));
  });

  it('leaves out vertices that any participant lacks, and says so', () => {
    const participants = cohort(two, 0);
    participants[4]![at(5)] = NaN;
    const result = resampleSummits(domain, { participants, pairs: [pair()], resamples: 5 });
    expect(result.validVertices).toBe(COLUMNS * ROWS - 1);
    expect(result.pairs[0]!.observed.heightA).toBeLessThan(1);
    for (const map of participants) for (let y = 0; y < ROWS; y++) map[y * COLUMNS + 10] = NaN;
    expect(() => resampleSummits(domain, { participants, pairs: [pair()], resamples: 5 })).toThrow(/does not connect/);
  });

  it('splits shared ground between the nearer summits', () => {
    const { a, b } = summitNeighborhoods(new GeodesicIndex(metric), at(8), at(12), 4);
    expect([...a].filter(v => b.includes(v))).toEqual([]);
    expect(a).toContain(at(9)); expect(b).toContain(at(11)); expect(a).not.toContain(at(10));
  });

  it('refuses inputs whose answer would be meaningless', () => {
    const participants = cohort(two, 0.1);
    const run = (extra: object) => () => resampleSummits(domain, { participants, pairs: [pair()], ...extra });
    expect(run({ participants: participants.slice(0, 1) })).toThrow(/two participants/);
    expect(run({ pairs: [{ a: Uint32Array.of(1, 2), b: Uint32Array.of(2, 3) }] })).toThrow(/overlap/);
    expect(run({ resamples: 0 })).toThrow(/resamples/);
    expect(run({ seed: -1 })).toThrow(/seed/);
    expect(() => dipSupport([0.1], 0)).toThrow(/positive/);
  });

  it('summarises dips', () => {
    expect(dipSupport([0, 0.1, 0.2, 0.3], 0.2)).toBe(0.5);
    expect(resampleQuantile([4, 1, 3, 2], 0.5)).toBe(2.5);
    expect(resampleQuantile([4, 1, 3, 2], 1)).toBe(4);
  });
});
