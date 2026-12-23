import { checkFinite, GeometryError } from '../geometry/GeometryError';
import type { Summit, SummitTree } from './SummitTree';

export interface SkylineOptions {
  /** Lowest height shown. Regions that only join below it are drawn as separate mountains. */
  base: number;
  /** Summits rising less than this above their pass (or the base) get no mountain; their area counts from the height at which they join one. */
  minProminence?: number;
  /** Left-to-right sort key, for example the summit's anterior coordinate. Default: vertex index. */
  order?: (summit: Summit) => number;
}

export interface SkylineMountain {
  readonly summit: Summit;
  /** Height at which the mountain leaves its parent, or the base. */
  readonly foot: number;
  /** Id of the mountain it leaves, or null when it stands on the base. */
  readonly parent: number | null;
  /** Outline from foot to summit; x is in mm² of cortex, so width at a height is the area above that height. */
  readonly heights: Float64Array;
  readonly left: Float64Array;
  readonly right: Float64Array;
  /** Cortical area of the mountain at its foot. */
  readonly areaMm2: number;
}

export interface Skyline {
  readonly base: number;
  readonly top: number;
  /** Total width, including the gaps between mountains that stand on the base. */
  readonly width: number;
  readonly mountains: readonly SkylineMountain[];
}

interface Node { summit: Summit; foot: number; parent: Node | null; children: Node[]; heights: Float64Array; cumulative: Float64Array; total: number }

/**
 * Lay the merge tree out as a mountain range. The width of a mountain at any height is
 * the cortical area its region covers at that threshold, and valleys sit at the passes.
 */
export function layoutSkyline(tree: SummitTree, vertexAreasMm2: ArrayLike<number>, options: SkylineOptions): Skyline {
  const base = checkFinite(options.base, 'base'), minProminence = checkFinite(options.minProminence ?? 0, 'minProminence', 0);
  if (vertexAreasMm2.length !== tree.vertexCount) throw new GeometryError('invalid-shape', 'Vertex areas must match the map');
  const order = options.order ?? ((summit: Summit) => summit.vertex);
  // Above the base, height over the base caps how far a summit can be seen to rise.
  const shown = (summit: Summit) => summit.height > base && summit.height - Math.max(base, summit.passHeight ?? -Infinity) >= minProminence;
  const nodes = new Map<number, Node>(), samples = new Map<number, number[]>();
  for (const summit of tree.summits) if (shown(summit)) {
    let parent: Node | null = null;
    // Parents are always higher, so they already have a node when they are shown.
    if (summit.parent !== null && summit.passHeight! > base) {
      let id: number | null = summit.parent;
      while (id !== null && !nodes.has(id)) id = tree.summits[id]!.parent;
      parent = id === null ? null : nodes.get(id)!;
    }
    const node: Node = { summit, foot: parent ? summit.passHeight! : base, parent, children: [], heights: new Float64Array(0), cumulative: new Float64Array(0), total: 0 };
    nodes.set(summit.id, node); samples.set(summit.id, []); parent?.children.push(node);
  }
  for (let v = 0; v < tree.vertexCount; v++) {
    if (!tree.isValid(v) || tree.value(v) < base) continue;
    const area = checkFinite(vertexAreasMm2[v]!, 'vertex area', 0);
    let height = tree.value(v), summit: Summit | undefined = tree.summits[tree.leaderAt(tree.summitOf(v)!.id, height)];
    // A summit too small to draw adds its area only from the pass down, where it really has
    // joined; one that joins at or below the base never touches a mountain and is left out.
    while (summit && !nodes.has(summit.id)) {
      if (summit.parent === null || summit.passHeight! <= base) { summit = undefined; break; }
      height = Math.min(height, summit.passHeight!); summit = tree.summits[summit.parent];
    }
    if (summit) samples.get(summit.id)!.push(height, area);
  }
  const all = [...nodes.values()];
  for (const node of [...all].reverse()) {
    const pairs = samples.get(node.summit.id)!, count = pairs.length / 2;
    const rank = Array.from({ length: count }, (_, i) => i).sort((a, b) => pairs[2 * b]! - pairs[2 * a]!);
    node.heights = Float64Array.from(rank, i => pairs[2 * i]!);
    let sum = 0; node.cumulative = Float64Array.from(rank, i => (sum += pairs[2 * i + 1]!));
    node.total = sum + node.children.reduce((total, child) => total + child.total, 0);
  }
  /** Area at or above a height; children count in full once the threshold is at or below their foot. */
  const areaAt = (node: Node, height: number, joined: (child: Node) => boolean): number => {
    let low = 0, high = node.heights.length;
    while (low < high) { const middle = (low + high) >> 1; if (node.heights[middle]! >= height) low = middle + 1; else high = middle; }
    return (low ? node.cumulative[low - 1]! : 0) + node.children.reduce((sum, child) => sum + (joined(child) ? child.total : 0), 0);
  };
  const top = Math.max(base, ...all.map(node => node.summit.height)), step = (top - base) / 96;
  const mountains: SkylineMountain[] = [];
  const place = (node: Node, left: number) => {
    const heights: number[] = [], lefts: number[] = [], rights: number[] = [];
    const push = (height: number, l: number, r: number) => { heights.push(height); lefts.push(l); rights.push(r); };
    const children = [...node.children].sort((a, b) => a.foot - b.foot || a.summit.id - b.summit.id), split = new Set<Node>();
    let l = left, r = left + node.total;
    const narrow = (height: number) => {
      const width = areaAt(node, height, child => !split.has(child)), middle = (l + r) / 2;
      if (width < r - l) { l = middle - width / 2; r = middle + width / 2; }
      push(height, l, r);
    };
    push(node.foot, l, r);
    let next = node.foot + step;
    const climbTo = (height: number) => { for (; next < height; next += step) narrow(next); };
    for (const child of children) {
      climbTo(child.foot); narrow(child.foot);
      split.add(child);
      const own = Math.min(areaAt(node, child.foot, c => !split.has(c)), r - l - child.total);
      if (order(child.summit) > order(node.summit)) { place(child, r - child.total); r = l + own; }
      else { place(child, l); l = r - own; }
      push(child.foot, l, r);
    }
    climbTo(node.summit.height);
    const middle = (l + r) / 2; push(node.summit.height, middle, middle);
    mountains.push({ summit: node.summit, foot: node.foot, parent: node.parent?.summit.id ?? null, areaMm2: node.total,
      heights: Float64Array.from(heights), left: Float64Array.from(lefts), right: Float64Array.from(rights) });
  };
  const standing = all.filter(node => !node.parent).sort((a, b) => order(a.summit) - order(b.summit));
  const gap = standing.reduce((sum, node) => sum + node.total, 0) * 0.02;
  let width = 0;
  standing.forEach((node, i) => { if (i) width += gap; place(node, width); width += node.total; });
  mountains.sort((a, b) => a.summit.id - b.summit.id);
  return { base, top, width, mountains };
}
