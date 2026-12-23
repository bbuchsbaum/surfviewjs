import { computeVertexAreas, createGeodesicIndex, getDisplayGeometryBinding } from '@src/index.js';
import type { GeometryWorkerClient, NeuroSurfaceViewer, SurfaceMetric } from '@src/index.js';
import { SummitSkylineView, SurfaceContours, buildSummitTree, dipSupport, layoutSkyline, resampleSummitsInWorker, summitNeighborhoods } from '@src/index.summits.js';

export function terrain(viewer: NeuroSurfaceViewer, container: HTMLElement, metric: SurfaceMetric, mean: Float32Array) {
  const tree = buildSummitTree(metric.domain, mean); // every cluster at every threshold
  const skyline = layoutSkyline(tree, computeVertexAreas(metric), { base: 0.2, minProminence: 0.1 });
  const view = new SummitSkylineView(container, { skyline, threshold: 0.5 });
  view.on('threshold', t => viewer.updateLayer('lh', 'mean', { threshold: [-1e6, t] }));

  const contours = new SurfaceContours(metric.domain);
  const mesh = viewer.getSurface('lh')!.mesh!;
  contours.setMap(mean, [0.2, 0.4, 0.6, 0.8], getDisplayGeometryBinding(mesh));
  mesh.add(contours);
  return tree;
}

export async function oneOrTwo(worker: GeometryWorkerClient, metric: SurfaceMetric, participants: Float32Array[], a: number, b: number) {
  const pair = summitNeighborhoods(createGeodesicIndex(metric), a, b, 8); // summits may wander 8 mm
  const result = await resampleSummitsInWorker(worker, metric.domain, { participants, pairs: [pair], resamples: 200, seed: 1 });
  return dipSupport(result.pairs[0]!.dips, 0.2); // share of resamples with a dip of at least 0.2; not a p-value
}
