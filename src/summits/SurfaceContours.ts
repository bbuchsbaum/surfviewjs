import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { checkFinite, GeometryError } from '../geometry/GeometryError';
import type { SurfaceDomain } from '../geometry/SurfaceDomain';
import type { SurfacePositionBinding } from '../geometry/SurfaceLocation';
import { meshGraph } from './meshGraph';

/**
 * Contour segments as points on mesh edges. Point i lies `t[i]` of the way from vertex
 * `from[i]` to `to[i]`; points 2k and 2k+1 are the ends of segment k.
 */
export interface SurfaceContourSegments {
  readonly from: Uint32Array;
  readonly to: Uint32Array;
  readonly t: Float64Array;
  /** Index into the supplied levels, one per segment. */
  readonly level: Uint32Array;
}

/** Contours of the piecewise-linear map (value >= level is inside). Triangles with a missing corner are skipped. */
export function buildSurfaceContours(domain: SurfaceDomain, values: ArrayLike<number>, levels: ArrayLike<number>): SurfaceContourSegments {
  if (values.length !== domain.vertexCount) throw new GeometryError('invalid-shape', 'Map does not match the surface');
  const heights = Array.from(levels, (level, i) => checkFinite(level, `level ${i}`));
  const faces = meshGraph(domain).faces, from: number[] = [], to: number[] = [], t: number[] = [], level: number[] = [];
  for (let f = 0; f < faces.length; f += 3) {
    const ids = [faces[f]!, faces[f + 1]!, faces[f + 2]!] as const;
    const corner = [values[ids[0]]!, values[ids[1]]!, values[ids[2]]!] as const;
    if (!corner.every(Number.isFinite)) continue;
    const low = Math.min(...corner), high = Math.max(...corner);
    for (let l = 0; l < heights.length; l++) {
      const height = heights[l]!;
      if (height <= low || height > high) continue;
      for (let j = 0; j < 3; j++) {
        const k = (j + 1) % 3;
        if ((corner[j]! >= height) === (corner[k]! >= height)) continue;
        // Order each edge by vertex id so the neighbouring triangle makes the identical point.
        const [a, b] = ids[j]! < ids[k]! ? [j, k] : [k, j];
        from.push(ids[a]!); to.push(ids[b]!); t.push((height - corner[a]!) / (corner[b]! - corner[a]!));
      }
      level.push(l);
    }
  }
  return { from: Uint32Array.from(from), to: Uint32Array.from(to), t: Float64Array.from(t), level: Uint32Array.from(level) };
}

export interface SurfaceContoursOptions {
  color?: number;
  /** Line width in pixels. */
  width?: number;
  opacity?: number;
  /** Lift above the displayed surface, in its own units. Display only. */
  offset?: number;
}

/** Contour lines drawn on a displayed surface. Add it to the surface's mesh and call `updateBinding` after any morph. */
export class SurfaceContours extends LineSegments2 {
  readonly offset: number;
  private segments: SurfaceContourSegments = { from: new Uint32Array(0), to: new Uint32Array(0), t: new Float64Array(0), level: new Uint32Array(0) };

  constructor(readonly domain: SurfaceDomain, options: SurfaceContoursOptions = {}) {
    const opacity = options.opacity ?? 1;
    super(new LineSegmentsGeometry(), new LineMaterial({
      color: options.color ?? 0x0b1118, linewidth: options.width ?? 1.25, opacity, transparent: opacity < 1, depthTest: true, depthWrite: false
    }));
    this.offset = checkFinite(options.offset ?? 0.25, 'offset');
    this.visible = false;
  }

  get segmentCount(): number { return this.segments.level.length; }

  setMap(values: ArrayLike<number>, levels: ArrayLike<number>, binding: SurfacePositionBinding): void {
    this.segments = buildSurfaceContours(this.domain, values, levels);
    this.updateBinding(binding);
  }

  updateBinding(binding: SurfacePositionBinding): void {
    if (binding.domain !== this.domain) throw new GeometryError('invalid-domain', 'Contours and display belong to different surfaces');
    const { from, to, t, level } = this.segments;
    this.visible = level.length > 0;
    if (!level.length) return;
    const n = this.domain.vertexCount, faces = meshGraph(this.domain).faces;
    const positions = new Float64Array(n * 3), normals = new Float64Array(n * 3), point = new Float64Array(3);
    for (let v = 0; v < n; v++) { binding.position(v, point); positions.set(point, v * 3); }
    for (let f = 0; f < faces.length; f += 3) {
      const a = faces[f]! * 3, b = faces[f + 1]! * 3, c = faces[f + 2]! * 3;
      const ux = positions[b]! - positions[a]!, uy = positions[b + 1]! - positions[a + 1]!, uz = positions[b + 2]! - positions[a + 2]!;
      const vx = positions[c]! - positions[a]!, vy = positions[c + 1]! - positions[a + 1]!, vz = positions[c + 2]! - positions[a + 2]!;
      const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
      for (const i of [a, b, c]) { normals[i]! += x; normals[i + 1]! += y; normals[i + 2]! += z; }
    }
    const output = new Float32Array(from.length * 3), normal = [0, 0, 0];
    for (let i = 0; i < from.length; i++) {
      const a = from[i]! * 3, b = to[i]! * 3, s = t[i]!;
      const lengthA = Math.hypot(normals[a]!, normals[a + 1]!, normals[a + 2]!) || 1, lengthB = Math.hypot(normals[b]!, normals[b + 1]!, normals[b + 2]!) || 1;
      for (let j = 0; j < 3; j++) normal[j] = (1 - s) * normals[a + j]! / lengthA + s * normals[b + j]! / lengthB;
      const length = Math.hypot(normal[0]!, normal[1]!, normal[2]!) || 1;
      for (let j = 0; j < 3; j++) output[i * 3 + j] = (1 - s) * positions[a + j]! + s * positions[b + j]! + this.offset * normal[j]! / length;
    }
    this.geometry.dispose();
    this.geometry = new LineSegmentsGeometry().setPositions(output);
  }

  dispose(): void { this.removeFromParent(); this.geometry.dispose(); this.material.dispose(); }
}
