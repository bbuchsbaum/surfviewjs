import {
  ColorMap, DataLayer, GeometryWorkerClient, MultiLayerNeuroSurface, SurfaceMetric, SurfacePolyline,
  computeVertexAreas, createGeodesicIndex, getDisplayGeometryBinding, vertexLocation
} from '@src/index.js';
import type { SurfacePickEvent } from '@src/index.js';
import {
  SummitProfileView, SummitSkylineView, SurfaceContours, buildSummitTree, dipSupport, layoutSkyline,
  resampleQuantile, resampleSummitsInWorker, summitNeighborhoods
} from '@src/index.summits.js';
import type { Skyline, Summit, SummitResamplingResult, SummitTree } from '@src/index.summits.js';
import excerpt from '../excerpts/summits.ts?raw';
import { choice, fmt, note, readout, section, select, slider, toggle } from '../kit/controls';
import { DEPTH_UNDERLAY, loadMesh, sulcalDepthOf } from '../kit/data';
import { createFilmViewer } from '../kit/film';
import { createSummitCohort, type StudyName } from '../kit/summit-cohort';
import type { Scenario } from '../types';
import './summits.css';

/** Chosen so that study B, whose truth is one strip, shows two peaks in its 24-participant average. */
const COHORT_SEED = 25;
const BASE = 0.2;
const RANGE: [number, number] = [0, 1.3];
const LEVEL_STEP = 0.2;
const WANDER_MM = 8;
const RESAMPLES = 200;
const MARK = 0xf2c230;
/** Deep teal to ice: yellow is reserved for the reader's own marks. */
const RAMP = [[12, 61, 82], [18, 104, 130], [47, 151, 170], [122, 199, 206], [232, 248, 247]] as const;
const COLORS = Array.from({ length: 128 }, (_, i) => {
  const at = i / 127 * (RAMP.length - 1), k = Math.min(RAMP.length - 2, Math.floor(at));
  return [0, 1, 2].map(j => (RAMP[k]![j]! + (at - k) * (RAMP[k + 1]![j]! - RAMP[k]![j]!)) / 255);
}) as [number, number, number][];
/** Everything below the threshold is hidden; the map's lower tail is not part of this question. */
const hideBelow = (threshold: number): [number, number] => [-1e6, threshold];

export const summits: Scenario = {
  id: 'summits',
  title: 'Summits',
  short: 'Summits',
  group: 'surfaces',
  tags: ['merge tree', 'threshold', 'clusters', 'contours', 'peaks', 'bootstrap', 'prominence'],
  summary:
    'One activation or two? A threshold gives one answer at a time. Here the map is terrain: the skyline shows how clusters appear, grow and join as the threshold falls, with width equal to cortical area and valleys at the joins. Values below 0.20 and summits smaller than the chosen rise are not drawn. Drag the yellow line to move the threshold on the cortex. Choose summits A and B to see the route between them, the dip along it, and how often that dip returns when participants are redrawn.',
  synthetic:
    'Both studies are constructed on real fs_LR anatomy: a known effect plus smooth participant noise. Study B is truly one strip, and its noise seed was chosen so that the 24-participant average looks split. That false split still returns in most resamples; with 48 participants it mostly goes. They are not results.',
  excerpt,
  run: async ctx => {
    ctx.setBusy(true, 'Loading fs_LR 32k and drawing participants');
    const film = document.createElement('div'), cortex = document.createElement('div'), plots = document.createElement('div');
    const skylineHost = document.createElement('div'), profileHost = document.createElement('div');
    film.className = 'summits-film'; cortex.className = 'summits-cortex'; plots.className = 'summits-plots';
    skylineHost.className = 'summits-plot'; profileHost.className = 'summits-plot';
    plots.append(skylineHost, profileHost); film.append(cortex, plots); ctx.mount.replaceChildren(film);
    const { viewer, cleanup } = createFilmViewer(cortex);

    const [inflated, folded, depth] = await Promise.all([loadMesh('fsLR32kLeftInflated'), loadMesh('fsLR32kLeftMidthickness'), sulcalDepthOf('fsLR32kLeftInflated')]);
    const surface = new MultiLayerNeuroSurface(inflated, { curvature: depth, showCurvature: true, curvatureOptions: DEPTH_UNDERLAY });
    viewer.addSurface(surface, 'lh');
    const mesh = surface.mesh!, binding = getDisplayGeometryBinding(mesh), { domain } = binding;
    const metric = new SurfaceMetric(domain, { positions: folded.vertices, frame: 'fsLR-midthickness-RAS', units: 'mm' });
    const index = createGeodesicIndex(metric), areas = computeVertexAreas(metric), cohort = createSummitCohort(metric, COHORT_SEED);
    const palette = new ColorMap(COLORS, { range: RANGE });
    const css = (height: number) => { const [r, g, b] = palette.getColor(height); return `rgb(${Math.round(r * 255)} ${Math.round(g * 255)} ${Math.round(b * 255)})`; };
    const levels = Array.from({ length: 5 }, (_, i) => Number((BASE + (i + 0.5) * LEVEL_STEP).toFixed(3)));

    const worker = new GeometryWorkerClient({ workerFactory: () => new Worker(new URL('../../src/geometry/geometryWorker.ts', import.meta.url), { type: 'module' }) });

    let study: StudyName = 'b', count = 24, threshold = 0.8, smallestDip = 0.2, minProminence = 0.1, showTruth = false;
    let map = cohort.mean(study, count), tree: SummitTree, skyline: Skyline, shown: Summit[] = [], pair: number[] = [];
    let result: SummitResamplingResult | null = null, waiting = 'Resampling…', tested: number[] = [], revision = 0, disposed = false, abort: AbortController | null = null;
    const markers: string[] = [];
    let route: SurfacePolyline | null = null;

    viewer.addLayer('lh', new DataLayer('mean', map, null, COLORS, { range: RANGE, threshold: hideBelow(threshold), presentation: { label: 'Participant mean (synthetic)', units: 'a.u.' } }));
    const contours = new SurfaceContours(domain, { color: 0x0b1118, width: 1.1, opacity: 0.7 });
    mesh.add(contours);

    tree = buildSummitTree(domain, map);
    /** Anterior on the left, as in the lateral view of the left hemisphere above it. */
    const range = () => layoutSkyline(tree, areas, { base: BASE, minProminence, order: summit => -folded.vertices[summit.vertex * 3 + 1]! });
    skyline = range();
    const skylineView = new SummitSkylineView(skylineHost, { skyline, threshold, units: 'mean effect (a.u.)', color: css, levels });
    const profileView = new SummitProfileView(profileHost);

    // ── controls ──
    const studySection = section(ctx.panel, 'Study');
    choice(studySection, {
      id: 'summits-study', label: 'Synthetic study', value: study,
      options: [{ value: 'a', label: 'Study A' }, { value: 'b', label: 'Study B' }] as const,
      onChange: value => { study = value; rebuild(); }
    });
    choice(studySection, {
      id: 'summits-count', label: 'Participants', value: '24',
      options: [{ value: '12', label: '12' }, { value: '24', label: '24' }, { value: '48', label: '48' }] as const,
      onChange: value => { count = Number(value); rebuild(); }
    });
    toggle(studySection, { id: 'summits-truth', label: 'Show the constructed truth', checked: false, onChange: value => { showTruth = value; rebuild(); } });

    const terrain = section(ctx.panel, 'Terrain');
    const thresholdSlider = slider(terrain, {
      id: 'summits-threshold', label: 'Threshold', min: BASE, max: 1.2, step: 0.01, value: threshold, format: value => fmt(value),
      onInput: value => { skylineView.setThreshold(value); applyThreshold(value); }
    });
    const clusterReadout = readout(terrain, 'Clusters above it', 'summits-clusters');
    slider(terrain, {
      id: 'summits-prominence', label: 'Smallest rise drawn as a summit', min: 0.05, max: 0.4, step: 0.05, value: minProminence, format: value => fmt(value),
      onInput: value => { minProminence = value; rebuild(true); }
    });

    const question = section(ctx.panel, 'One or two?');
    const pickers = (['A', 'B'] as const).map((side, i) => select<string>(question, {
      id: `summits-${side.toLowerCase()}`, label: `Summit ${side}`, value: '', options: [],
      onChange: value => choose(i === 0 ? [Number(value), pair[1]!] : [pair[0]!, Number(value)])
    }));
    slider(question, {
      id: 'summits-dip', label: 'Smallest dip that matters', min: 0.05, max: 0.5, step: 0.05, value: smallestDip, format: value => fmt(value),
      onInput: value => { smallestDip = value; paint(); }
    });
    const dipReadout = readout(question, 'Dip in this average', 'summits-observed');
    const spreadReadout = readout(question, '5th to 95th percentile', 'summits-spread');
    const supportReadout = readout(question, 'Dip at least that deep', 'summits-support');
    const movedNote = note(question, `A higher summit lies within ${WANDER_MM} mm of A or B, so the resamples measure that one instead.`);
    movedNote.hidden = true;
    note(question, `Each of ${RESAMPLES} resamples redraws participants with replacement, averages them, and finds both summits (within ${WANDER_MM} mm) and the pass again. Faded mountains rarely stay separate.`);
    note(question, 'This describes stability; it is not a p-value. The summits were chosen from the same data, noise alone leaves some dip, and more smoothing removes it. High support can still accompany a false split.');

    const label = (id: number) => { const at = shown.findIndex(summit => summit.id === id); return at < 0 ? '–' : String(at + 1); };

    function applyThreshold(value: number) {
      threshold = value;
      viewer.updateLayer('lh', 'mean', { threshold: hideBelow(value) });
      const labels = tree.clustersAt(value), sizes = new Map<number, number>();
      labels.forEach((cluster, v) => { if (cluster >= 0) sizes.set(cluster, (sizes.get(cluster) ?? 0) + areas[v]!); });
      const largest = [...sizes.values()].sort((a, b) => b - a).slice(0, 2).map(area => `${Math.round(area).toLocaleString('en-US')} mm²`);
      clusterReadout.set(sizes.size ? `${sizes.size}; largest ${largest.join(', ')}` : 'None');
      ctx.film.set('tr', 'threshold', 'Threshold', fmt(value));
      viewer.requestRender();
    }

    function clearPair() {
      markers.splice(0).forEach(id => viewer.removeAnnotation(id));
      route?.dispose(); route = null;
    }

    /** Draw the chosen pair on the cortex and beside the skyline. */
    function paint() {
      const [a, b] = pair.map(id => tree.summits[id]!);
      const at = result ? tested.indexOf(-1) : -1, dips = at >= 0 ? result!.pairs[at]!.dips : null;
      const support = result ? new Map(tested.flatMap((id, i) => (id >= 0 ? [[id, dipSupport(result!.pairs[i]!.dips, smallestDip)] as const] : []))) : undefined;
      skylineView.update({ skyline, selected: pair, name: label, support: support ?? new Map() });
      if (!a || !b) { ctx.film.set('tr', 'dip', 'Dip A–B', 'One summit'); ctx.film.set('tr', 'support', `Dip ≥ ${fmt(smallestDip)}`, '—'); profileView.update(null); dipReadout.set('—'); spreadReadout.set('—'); supportReadout.set('—'); movedNote.hidden = true; return; }
      const path = tree.routeBetween(a.vertex, b.vertex), pass = tree.passBetween(a.vertex, b.vertex)!;
      const distances = new Float64Array(path.length);
      for (let i = 1; i < path.length; i++) {
        const p = metric.position(path[i - 1]!), q = metric.position(path[i]!);
        distances[i] = distances[i - 1]! + Math.hypot(q[0]! - p[0]!, q[1]! - p[1]!, q[2]! - p[2]!);
      }
      profileView.update({ distancesMm: distances, heights: Float64Array.from(path, v => map[v]!), passIndex: path.indexOf(pass.vertex), units: 'a.u.',
        profiles: at >= 0 ? result!.pairs[at]!.profiles : null, dips, smallestDip });
      dipReadout.set(fmt(pass.dip));
      spreadReadout.set(dips ? `${fmt(resampleQuantile(dips, 0.05))} to ${fmt(resampleQuantile(dips, 0.95))}` : waiting);
      const share = dips ? `${Math.round(dipSupport(dips, smallestDip) * 100)}% of ${RESAMPLES} resamples` : null;
      supportReadout.set(share ?? waiting);
      const moved = at >= 0 && (['summitA', 'summitB'] as const).some((side, i) => result!.pairs[at]!.observed[side] !== [a, b][i]!.vertex);
      movedNote.hidden = !moved;
      ctx.film.set('tr', 'dip', 'Dip A–B', fmt(pass.dip));
      ctx.film.set('tr', 'support', `Dip ≥ ${fmt(smallestDip)}`, share ?? '—');
    }

    function choose(next: number[]) {
      if (next[0] === next[1]) { ctx.status('Choose two different summits'); pickers.forEach((picker, i) => picker.set(String(pair[i]))); return; }
      pair = next;
      pickers.forEach((picker, i) => picker.set(String(pair[i])));
      clearPair();
      const [a, b] = pair.map(id => tree.summits[id]!);
      if (a && b) {
        route = new SurfacePolyline([...tree.routeBetween(a.vertex, b.vertex)].map(v => vertexLocation(domain, v)), 0.5, MARK, 2.5);
        route.updateBinding(binding); mesh.add(route);
        const pass = tree.passBetween(a.vertex, b.vertex)!;
        for (const [vertex, radius, text] of [[a.vertex, 1.8, 'A'], [b.vertex, 1.8, 'B'], [pass.vertex, 1.1, 'Pass']] as const) {
          const id = viewer.annotations.addAnchor('lh', { location: vertexLocation(domain, vertex), offset: 0.4 }, { label: text }, { radius, colorOn: MARK, colorOff: MARK });
          if (id) markers.push(id);
        }
      }
      result = null; waiting = showTruth ? 'Not resampled' : 'Resampling…'; paint(); viewer.requestRender();
      if (a && b && !showTruth) void resample(a, b);
    }

    async function resample(a: Summit, b: Summit) {
      const current = ++revision;
      abort?.abort(); abort = new AbortController();
      // The chosen pair, plus every drawn summit against the one it joins.
      const joins = skyline.mountains.filter(mountain => mountain.parent !== null);
      const pairs = [summitNeighborhoods(index, a.vertex, b.vertex, WANDER_MM), ...joins.map(m => summitNeighborhoods(index, m.summit.vertex, tree.summits[m.parent!]!.vertex, WANDER_MM))];
      const routes = [tree.routeBetween(a.vertex, b.vertex), ...joins.map(() => new Uint32Array(0))];
      try {
        const next = await resampleSummitsInWorker(worker, domain, { participants: cohort.participants(study, count), pairs, routes, resamples: RESAMPLES, seed: 1 }, { signal: abort.signal });
        if (disposed || current !== revision) return;
        result = next; tested = [-1, ...joins.map(m => m.summit.id)];
        paint();
      } catch (error) {
        if (disposed || current !== revision) return;
        waiting = 'Failed'; paint(); ctx.status(error instanceof Error ? error.message : String(error));
      }
    }

    function rebuild(keepPair = false) {
      revision++; abort?.abort(); result = null;
      const kept = keepPair ? pair : [];
      map = showTruth ? cohort.truth[study] : cohort.mean(study, count);
      tree = buildSummitTree(domain, map); skyline = range();
      shown = skyline.mountains.map(mountain => mountain.summit);
      viewer.updateLayer('lh', 'mean', { data: map });
      contours.setMap(map, levels, binding);
      pickers.forEach(picker => picker.element.replaceChildren(...shown.map(summit => {
        const option = document.createElement('option');
        option.value = String(summit.id); option.textContent = `${label(summit.id)} (height ${fmt(summit.height)})`;
        return option;
      })));
      applyThreshold(threshold);
      ctx.perf(`${domain.vertexCount.toLocaleString('en-US')} vertices, ${tree.summits.length} local maxima`);
      ctx.film.set('tl', 'surface', 'Surface', 'fs_LR 32k inflated, L');
      ctx.film.set('tl', 'map', 'Map', showTruth ? `Study ${study.toUpperCase()}, constructed truth` : `Study ${study.toUpperCase()}, mean of ${count}`);
      const [first, second] = shown;
      const usable = kept.length === 2 && kept.every(id => shown.some(summit => summit.id === id));
      if (usable) choose(kept);
      else if (first && second) choose([first, second].sort((x, y) => folded.vertices[y.vertex * 3 + 1]! - folded.vertices[x.vertex * 3 + 1]!).map(summit => summit.id));
      else { pair = []; clearPair(); paint(); }
      viewer.requestRender();
    }

    skylineView.on('threshold', value => { thresholdSlider.set(value); applyThreshold(value); });
    // Selecting a mountain replaces the summit chosen longest ago.
    skylineView.on('select', id => { if (!pair.includes(id)) choose(pair.length === 2 ? [pair[1]!, id] : [...pair, id]); });
    const onClick = (event: SurfacePickEvent) => {
      if (event.vertexIndex === null || event.surfaceId !== 'lh') return;
      viewer.hideCrosshair();
      const summit = tree.summitOf(event.vertexIndex);
      if (!summit) return;
      const leader = label(tree.leaderAt(summit.id, Infinity, minProminence));
      ctx.status(`Vertex ${event.vertexIndex} climbs to ${leader === '–' ? 'a summit too low or small to draw' : `summit ${leader}`}`);
    };
    viewer.on('surface:click', onClick);

    viewer.setAnatomicalView('lateral', { layout: 'single', surfaceId: 'lh', fit: true });
    viewer.fitToView({ padding: 0 });
    ctx.film.trackOrientation(viewer);
    rebuild();
    ctx.setBusy(false);

    return () => {
      disposed = true; revision++; abort?.abort();
      viewer.off('surface:click', onClick);
      clearPair(); contours.dispose(); worker.dispose();
      skylineView.dispose(); profileView.dispose(); cleanup();
    };
  }
};
