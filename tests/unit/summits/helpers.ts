import { SurfaceDomain } from '../../../src/geometry/SurfaceDomain';

/** A flat triangulated grid with unit spacing; vertex = row * columns + column. */
export function gridDomain(columns: number, rows: number) {
  const faces: number[] = [], positions: number[] = [];
  for (let y = 0; y < rows; y++) for (let x = 0; x < columns; x++) {
    positions.push(x, y, 0);
    if (x + 1 < columns && y + 1 < rows) {
      const v = y * columns + x;
      faces.push(v, v + 1, v + columns, v + 1, v + columns + 1, v + columns);
    }
  }
  return { faces: Uint32Array.from(faces), positions, domain: new SurfaceDomain({ id: 'grid', structure: 'test', vertexCount: columns * rows, faces }) };
}

export function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
