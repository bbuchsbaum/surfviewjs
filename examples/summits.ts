import { computeVertexAreas, createGeodesicIndex, getDisplayGeometryBinding } from 'surfview';
import type { GeometryWorkerClient, NeuroSurfaceViewer, SurfaceMetric } from 'surfview';
import {
  SummitSkylineView, SurfaceContours, buildSummitTree, dipSupport, layoutSkyline, resampleSummitsInWorker, summitNeighborhoods
} from 'surfview/summits';

/** Is this one activation or two? `metric` is the folded surface; `participants` holds one map each. */
export async function oneOrTwo(
  container: HTMLElement, viewer: NeuroSurfaceViewer, surfaceId: string, metric: SurfaceMetric,
  mean: Float32Array, participants: Float32Array[], worker: GeometryWorkerClient
) {
  const tree = buildSummitTree(metric.domain, mean); // every cluster at every threshold
  const skyline = layoutSkyline(tree, computeVertexAreas(metric), { base: 0, minProminence: 0.1 });
  const view = new SummitSkylineView(container, { skyline, threshold: 0.4, units: '% signal' });

  const mesh = viewer.getSurface(surfaceId)!.mesh!;
  const contours = new SurfaceContours(metric.domain);
  contours.setMap(mean, [0.2, 0.4, 0.6, 0.8], getDisplayGeometryBinding(mesh));
  mesh.add(contours);
  viewer.requestRender();

  const [a, b] = tree.prominentSummits(0.1);
  if (!a || !b) return { tree, view, contours, separateIn: null };
  const pair = summitNeighborhoods(createGeodesicIndex(metric), a.vertex, b.vertex, 8);
  const result = await resampleSummitsInWorker(worker, metric.domain, { participants, pairs: [pair], resamples: 200, seed: 1 });
  // A stability description, not a p-value: how often the dip is at least 0.2% signal.
  return { tree, view, contours, separateIn: dipSupport(result.pairs[0]!.dips, 0.2) };
}
