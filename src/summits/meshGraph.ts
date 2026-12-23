import type { SurfaceDomain } from '../geometry/SurfaceDomain';

export interface MeshGraph { readonly offsets: Uint32Array; readonly neighbors: Uint32Array; readonly faces: Uint32Array }
const graphs = new WeakMap<SurfaceDomain, MeshGraph>();

/** Packed copy of a surface's edges and triangles, made once per surface from its public accessors. Do not modify. */
export function meshGraph(domain: SurfaceDomain): MeshGraph {
  let graph = graphs.get(domain);
  if (!graph) {
    const offsets = new Uint32Array(domain.vertexCount + 1), neighbors = new Uint32Array(domain.topology.edgeCount * 2);
    for (let v = 0; v < domain.vertexCount; v++) {
      const list = domain.topology.neighbors(v);
      neighbors.set(list, offsets[v]!); offsets[v + 1] = offsets[v]! + list.length;
    }
    graph = { offsets, neighbors, faces: domain.copyFaces() };
    graphs.set(domain, graph);
  }
  return graph;
}
