import { describe, expect, it } from 'vitest';
import { SurfaceMetric } from '../../../src/geometry/SurfaceDomain';
import { evaluateSurfaceLocation, vertexLocation } from '../../../src/geometry/SurfaceLocation';
import { buildSummitTree } from '../../../src/summits/SummitTree';
import { layoutSkyline, type SkylineMountain } from '../../../src/summits/skylineLayout';
import { buildSurfaceContours, SurfaceContours } from '../../../src/summits/SurfaceContours';
import { gridDomain, random } from './helpers';

/** Outline width just above a height, summed over the mountains present there. */
function widthAt(mountains: readonly SkylineMountain[], height: number): number {
  let total = 0;
  for (const m of mountains) {
    if (height < m.foot || height > m.summit.height) continue;
    let i = m.heights.length - 1;
    while (i > 0 && m.heights[i]! > height) i--;
    total += m.right[i]! - m.left[i]!;
  }
  return total;
}

describe('skyline layout', () => {
  const { domain } = gridDomain(24, 18), next = random(4);
  const values = Float64Array.from({ length: domain.vertexCount }, (_, v) => Math.sin((v % 24) / 3) + Math.cos(Math.floor(v / 24) / 2.5) + 0.3 * next());
  const areas = Float64Array.from({ length: domain.vertexCount }, () => 0.5 + next());
  const tree = buildSummitTree(domain, values);

  it.each([0, 0.4])('makes width equal to suprathreshold area at the foot of every mountain (prominence floor %d)', minProminence => {
    const skyline = layoutSkyline(tree, areas, { base: 0, minProminence });
    const above = (height: number) => values.reduce((sum, value, v) => sum + (value >= height ? areas[v]! : 0), 0);
    if (!minProminence) {
      expect(skyline.mountains.filter(m => m.parent === null).reduce((sum, m) => sum + m.areaMm2, 0)).toBeCloseTo(above(0), 8);
      for (const m of skyline.mountains) {
        const labels = tree.clustersAt(m.foot + 1e-12);
        expect(m.areaMm2).toBeCloseTo(labels.reduce((sum, label, v) => sum + (label === m.summit.id ? areas[v]! : 0), 0), 8);
      }
    }
    expect(skyline.mountains.length).toBeGreaterThan(2);
    for (const m of skyline.mountains) expect(m.summit.height - m.foot).toBeGreaterThanOrEqual(minProminence);
    expect(widthAt(skyline.mountains, 0)).toBeLessThanOrEqual(skyline.width + 1e-9);
  });

  it.each([0, 0.2, 0.4, 0.8])('draws exactly the area of each cluster at every height (prominence floor %d)', minProminence => {
    const base = -0.3, { mountains } = layoutSkyline(tree, areas, { base, minProminence });
    expect(mountains.length).toBeGreaterThan(0);
    for (const m of mountains) for (let i = 1; i < m.heights.length - 1; i++) {
      const height = m.heights[i]!;
      if (height <= m.foot || height === m.heights[i + 1]) continue; // both sides of a split share one height
      const labels = tree.clustersAt(height);
      // At a pass the outline still shows the joined region; just above it, the separate ones.
      const own = labels.reduce((sum, label, v) => sum + (label === m.summit.id ? areas[v]! : 0), 0);
      if (m.heights[i - 1] !== height) expect(m.right[i]! - m.left[i]!).toBeCloseTo(own, 8);
    }
  });

  it('leaves out separate clusters that are too small to draw', () => {
    const strip = gridDomain(5, 2), row = [5, 3, 0, 1, 0], small = buildSummitTree(strip.domain, [...row, ...row]);
    const { mountains } = layoutSkyline(small, new Array(10).fill(1), { base: 0.5, minProminence: 1 });
    expect(mountains.map(m => m.areaMm2)).toEqual([4]);
  });

  it('nests every mountain inside its parent and never lets siblings overlap', () => {
    const { mountains } = layoutSkyline(tree, areas, { base: -0.5, minProminence: 0.1 });
    const byId = new Map(mountains.map(m => [m.summit.id, m]));
    for (const m of mountains) {
      for (let i = 1; i < m.heights.length; i++) {
        expect(m.heights[i]).toBeGreaterThanOrEqual(m.heights[i - 1]!);
        expect(m.right[i]! - m.left[i]!).toBeLessThanOrEqual(m.right[i - 1]! - m.left[i - 1]! + 1e-9);
        expect(m.right[i]! - m.left[i]!).toBeGreaterThanOrEqual(-1e-9);
      }
      if (m.parent === null) continue;
      const parent = byId.get(m.parent)!, last = parent.heights.lastIndexOf(m.foot);
      expect(last).toBeGreaterThan(0);
      const before = parent.heights.indexOf(m.foot);
      expect(m.left[0]).toBeGreaterThanOrEqual(parent.left[before]! - 1e-9);
      expect(m.right[0]).toBeLessThanOrEqual(parent.right[before]! + 1e-9);
      expect(m.right[0]! <= parent.left[last]! + 1e-9 || m.left[0]! >= parent.right[last]! - 1e-9).toBe(true);
    }
  });

  it('puts summits in the requested order', () => {
    const { mountains } = layoutSkyline(tree, areas, { base: 0.9, order: summit => -(summit.vertex % 24) });
    const standing = mountains.filter(m => m.parent === null).sort((a, b) => a.left[0]! - b.left[0]!);
    const columns = standing.map(m => m.summit.vertex % 24);
    expect(standing.length).toBeGreaterThan(1);
    expect(columns).toEqual([...columns].sort((a, b) => b - a));
  });
});

describe('surface contours', () => {
  const { domain, positions } = gridDomain(6, 5);
  const metric = new SurfaceMetric(domain, { positions, frame: 'test', units: 'mm' });

  it('places a linear map\'s contours exactly at their level', () => {
    const values = Float64Array.from({ length: 30 }, (_, v) => v % 6), c = buildSurfaceContours(domain, values, [1.25, 3, 99]);
    expect([...new Set(c.level)].sort()).toEqual([0, 1]);
    for (let i = 0; i < c.from.length; i++) {
      const a = evaluateSurfaceLocation(vertexLocation(domain, c.from[i]!), metric), b = evaluateSurfaceLocation(vertexLocation(domain, c.to[i]!), metric);
      expect(a[0]! + c.t[i]! * (b[0]! - a[0]!)).toBeCloseTo([1.25, 3][c.level[i >> 1]!]!, 12);
    }
  });

  it('closes a loop around an interior summit and skips missing data', () => {
    const values = new Float64Array(30); values[14] = 1;
    const c = buildSurfaceContours(domain, values, [0.5]), ends = new Map<string, number>();
    for (let i = 0; i < c.from.length; i++) { const key = `${c.from[i]}-${c.to[i]}-${c.t[i]}`; ends.set(key, (ends.get(key) ?? 0) + 1); }
    expect(ends.size).toBe(6);
    expect([...ends.values()].every(count => count === 2)).toBe(true);
    values[15] = NaN;
    expect(buildSurfaceContours(domain, values, [0.5]).level.length).toBeLessThan(6);
  });

  it('lifts drawn lines off the surface and hides when nothing crosses', () => {
    const lines = new SurfaceContours(domain, { offset: 0.5 });
    lines.setMap(Float64Array.from({ length: 30 }, (_, v) => v % 6), [2.5], metric);
    expect(lines.visible).toBe(true);
    const start = lines.geometry.getAttribute('instanceStart');
    for (let i = 0; i < start.count; i++) expect([start.getX(i), start.getZ(i)]).toEqual([2.5, 0.5]);
    lines.setMap(new Float64Array(30), [2.5], metric);
    expect([lines.visible, lines.segmentCount]).toEqual([false, 0]);
    lines.dispose();
  });
});
