/**
 * How often does participant resampling support a split that is not there?
 * Produces the table in docs/guide/summits.md. Build first, then for example:
 *   node scripts/simulate-summit-support.mjs --truth strip --participants 24 --studies 50 --part 1
 * Each run prints one JSON line; runs with different --part values are independent.
 */
import { readFile } from 'node:fs/promises';
import { gunzipSync, inflateSync } from 'node:zlib';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(import.meta.dirname, '..');
const option = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? fallback : process.argv[i + 1]; };
const truthName = option('truth', 'strip'), participants = Number(option('participants', 24)), studies = Number(option('studies', 50)), part = Number(option('part', 1));
const dist = resolve(option('dist', join(root, 'dist'))), load = file => import(pathToFileURL(join(dist, file)).href);
const { SurfaceDomain, SurfaceMetric, GeodesicIndex } = await load('surfview.es.js');
const { buildSummitTree, resampleSummits, summitNeighborhoods, dipSupport, resampleQuantile } = await load('surfview.summits.es.js');

const settings = { resamples: 100, effectSdMm: 9, noiseSd: 0.7, smoothingPasses: 20, wanderMm: 8, minSeparationMm: 12, minHeight: 0.5, minProminence: 0.02 };
const xml = await readFile(join(root, 'tests/data/fs_LR.32k.L.midthickness.surf.gii'), 'utf8');
const [positions, faces] = [...xml.matchAll(/<DataArray([\s\S]*?)>([\s\S]*?)<\/DataArray>/g)].map(match => {
  const bytes = Buffer.from(/<Data>([\s\S]*?)<\/Data>/.exec(match[2])[1].trim(), 'base64'), raw = bytes[0] === 0x1f ? gunzipSync(bytes) : inflateSync(bytes);
  const buffer = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length);
  return match[1].includes('FLOAT') ? new Float32Array(buffer) : new Int32Array(buffer);
});
const n = positions.length / 3, domain = new SurfaceDomain({ id: 'fslr32k-left', structure: 'left', vertexCount: n, faces });
const metric = new SurfaceMetric(domain, { positions, frame: 'fsLR', units: 'mm' }), index = new GeodesicIndex(metric);
const nearest = point => { let best = 0, distance = Infinity; for (let v = 0; v < n; v++) { const d = Math.hypot(...point.map((x, j) => positions[3 * v + j] - x)); if (d < distance) { distance = d; best = v; } } return best; };
const ends = [nearest([-62, -44, 10]), nearest([-60, -8, -4])];
const strip = index.shortestPath(...ends).locations.filter(l => l.kind === 'vertex').map(l => l.vertex), toStrip = index.distanceToRegion(strip);
const effect = (truthName === 'strip' ? toStrip : index.distanceToRegion(ends)).map(d => Math.exp(-d * d / (2 * settings.effectSdMm ** 2)));

let state = 100000 * part + 1000 + participants;
const random = () => { state = (state + 0x6d2b79f5) >>> 0; let t = Math.imul(state ^ (state >>> 15), state | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const neighbors = Array.from({ length: n }, (_, v) => domain.topology.neighbors(v));
const participant = () => {
  let map = Float64Array.from({ length: n }, () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random())), next = new Float64Array(n);
  for (let pass = 0; pass < settings.smoothingPasses; pass++) {
    for (let v = 0; v < n; v++) { let sum = map[v]; for (const u of neighbors[v]) sum += map[u]; next[v] = sum / (1 + neighbors[v].length); }
    [map, next] = [next, map];
  }
  const sd = Math.sqrt(map.reduce((sum, x) => sum + x * x, 0) / n);
  return map.map((x, v) => effect[v] + settings.noiseSd * x / sd);
};

const rows = [];
for (let study = 0; study < studies; study++) {
  const maps = Array.from({ length: participants }, participant), mean = new Float64Array(n);
  for (const map of maps) for (let v = 0; v < n; v++) mean[v] += map[v] / participants;
  const tree = buildSummitTree(domain, mean);
  const inside = tree.prominentSummits(settings.minProminence).filter(s => toStrip[s.vertex] < settings.effectSdMm && s.height > settings.minHeight);
  // The most convincing pair, chosen from the same data as a reader would.
  let best = null;
  for (const a of inside) { const distance = index.distanceToRegion([a.vertex]);
    for (const b of inside) if (a.id < b.id && distance[b.vertex] >= settings.minSeparationMm) { const { dip } = tree.passBetween(a.vertex, b.vertex); if (!best || dip > best.dip) best = { a: a.vertex, b: b.vertex, dip }; } }
  if (!best) { rows.push(null); continue; }
  const { observed, dips } = resampleSummits(domain, { participants: maps, pairs: [summitNeighborhoods(index, best.a, best.b, settings.wanderMm)], resamples: settings.resamples, seed: 1000 * part + study }).pairs[0];
  rows.push({ dip: best.dip, measuredDip: observed.dip, medianDip: resampleQuantile(dips, 0.5), support: [0.1, 0.2, 0.3].map(size => dipSupport(dips, size)) });
}
process.stdout.write(`${JSON.stringify({ truth: truthName, participants, studies, part, settings, supportAtDips: [0.1, 0.2, 0.3], rows })}\n`);
