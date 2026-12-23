import { GeometryError } from '../geometry/GeometryError';
import { dipSupport, resampleQuantile } from './SummitResampling';
import { element, format, GROUND, INK, MARK, MUTED, observeSize, RULE, ticks } from './svg';

export interface SummitProfileState {
  /** Distance along the route at each point, in mm. */
  distancesMm: ArrayLike<number>;
  /** Heights of the displayed map along the route. */
  heights: ArrayLike<number>;
  /** Index of the pass on the route. */
  passIndex: number;
  units?: string;
  /** Resampled heights along the same route, row-major (resamples x points). */
  profiles?: Float64Array | null;
  dips?: Float64Array | null;
  /** The smallest dip the reader cares about, in map units. */
  smallestDip?: number;
}

/** Pointwise quantile of row-major resampled profiles. */
export function profileQuantile(profiles: Float64Array, points: number, fraction: number): Float64Array {
  if (!points || !profiles.length || profiles.length % points) throw new GeometryError('invalid-shape', 'Profiles must hold whole routes');
  const rows = profiles.length / points, column = new Float64Array(rows);
  return Float64Array.from({ length: points }, (_, j) => {
    for (let r = 0; r < rows; r++) column[r] = profiles[r * points + j]!;
    return resampleQuantile(column, fraction);
  });
}

/** The terrain between two summits, and how deep the dip between them is across resamples. */
export class SummitProfileView {
  readonly svg: SVGSVGElement;
  private state: SummitProfileState | null = null;
  private readonly unobserve: () => void;

  constructor(readonly container: HTMLElement) {
    this.svg = element('svg', { role: 'img' });
    this.svg.style.cssText = 'display:block;width:100%;height:100%';
    container.append(this.svg);
    this.unobserve = observeSize(container, () => this.draw());
  }

  update(state: SummitProfileState | null): void {
    if (state && (state.distancesMm.length !== state.heights.length || state.passIndex < 0 || state.passIndex >= state.heights.length)) {
      throw new GeometryError('invalid-shape', 'A profile needs one height per distance and a pass on the route');
    }
    this.state = state; this.draw();
  }
  dispose(): void { this.unobserve(); this.svg.remove(); }

  private draw(): void {
    this.svg.replaceChildren();
    const state = this.state;
    if (!state) {
      const empty = 'There is no pair of summits to compare.';
      this.svg.removeAttribute('viewBox'); this.svg.setAttribute('aria-label', empty);
      this.svg.append(element('text', { x: 6, y: 13, fill: MUTED, style: 'font:10.5px var(--summit-font, ui-monospace, monospace)' }, empty));
      return;
    }
    const width = Math.max(200, this.container.clientWidth || 420), height = Math.max(110, this.container.clientHeight || 220);
    this.svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    const font = 'font:10.5px var(--summit-font, ui-monospace, monospace);font-variant-numeric:tabular-nums';
    const text = (x: number, y: number, value: string, anchor = 'start', fill = MUTED) => this.svg.append(element('text', { x, y, 'text-anchor': anchor, fill, style: font }, value));

    const heights = Float64Array.from(state.heights), distances = Float64Array.from(state.distancesMm), points = heights.length;
    const band = state.profiles?.length ? [0.05, 0.95].map(q => profileQuantile(state.profiles!, points, q)) : null;
    const all = [...heights, ...(band ? [...band[0]!, ...band[1]!] : [])], span = Math.max(...all) - Math.min(...all) || 1;
    const low = Math.min(...all) - span * 0.06, high = Math.max(...all) + span * 0.12;
    const top = 24, bottom = height - 30, left = 40, histogram = state.dips?.length ? Math.max(84, width * 0.3) : 0;
    const plotRight = width - 12 - (histogram ? histogram + 26 : 0), length = distances[points - 1]! || 1;
    const x = (mm: number) => left + mm / length * (plotRight - left), y = (value: number) => bottom - (value - low) / (high - low) * (bottom - top);
    const line = (values: Float64Array, reverse = false) => {
      const list = Array.from(values, (value, i) => `${x(distances[i]!).toFixed(2)},${y(value).toFixed(2)}`);
      return (reverse ? list.reverse() : list).join('L');
    };

    text(6, 13, `Route from A to B${state.units ? ` (${state.units})` : ''}`);
    for (const tick of ticks(low, high, Math.max(2, (bottom - top) / 34))) {
      this.svg.append(element('line', { x1: left, x2: plotRight, y1: y(tick), y2: y(tick), stroke: RULE, 'stroke-width': 0.75 }));
      text(left - 6, y(tick) + 3.5, format(tick, 1), 'end');
    }
    for (const tick of ticks(0, length, 3)) text(x(tick), bottom + 14, tick === 0 ? '0 mm' : String(tick), 'middle');
    if (band) this.svg.append(element('path', { d: `M${line(band[0]!)}L${line(band[1]!, true)}Z`, fill: INK, 'fill-opacity': 0.2, 'data-part': 'band' }));
    this.svg.append(element('path', { d: `M${line(heights)}`, fill: 'none', stroke: INK, 'stroke-width': 2, 'stroke-linejoin': 'round' }));

    // The dip: from the lower summit down to the pass.
    const pass = heights[state.passIndex]!, lower = Math.min(heights[0]!, heights[points - 1]!), px = x(distances[state.passIndex]!), dip = lower - pass;
    if (dip > 0) this.svg.append(element('path', { d: `M${px - 5} ${y(lower)}h10M${px} ${y(lower)}V${y(pass)}`, fill: 'none', stroke: MARK, 'stroke-width': 1.5 }));
    this.svg.append(element('circle', { cx: px, cy: y(pass), r: 3.5, fill: MARK, stroke: GROUND }));
    text(px, Math.max(top + 4, y(lower) - 7), `dip ${format(dip)}`, 'middle', MARK);
    text(left + 2, y(heights[0]!) - 8, 'A', 'start', INK); text(plotRight - 2, y(heights[points - 1]!) - 8, 'B', 'end', INK);

    let summary = `Heights from A to B over ${Math.round(length)} millimetres. The dip is ${format(dip)}.`;
    if (histogram && state.dips) {
      const dips = state.dips, small = state.smallestDip, x0 = width - 12 - histogram, bins = 18;
      const end = Math.max(resampleQuantile(dips, 1), dip, (small ?? 0) * 1.4) * 1.02 || 1, counts = new Array<number>(bins).fill(0);
      for (const value of dips) counts[Math.min(bins - 1, Math.floor(value / end * bins))]!++;
      const most = Math.max(...counts), bar = histogram / bins, hx = (value: number) => x0 + value / end * histogram;
      text(width - 12, 13, histogram < 130 ? 'Resampled dips' : 'Dip in each resample', 'end');
      counts.forEach((count, i) => {
        const big = small === undefined || (i + 0.5) * end / bins >= small, tall = count / most * (bottom - top - 8);
        if (count) this.svg.append(element('rect', { x: x0 + i * bar + 0.5, y: bottom - tall, width: bar - 1, height: tall, fill: INK, 'fill-opacity': big ? 0.85 : 0.28 }));
      });
      this.svg.append(element('line', { x1: x0, x2: x0 + histogram, y1: bottom, y2: bottom, stroke: RULE }));
      for (const tick of ticks(0, end, 2)) text(hx(tick), bottom + 14, format(tick, 1), 'middle');
      if (small !== undefined && small > 0) {
        this.svg.append(element('line', { x1: hx(small), x2: hx(small), y1: top, y2: bottom, stroke: MARK, 'stroke-dasharray': '3 3' }));
        summary += ` It reaches ${format(small)} in ${Math.round(dipSupport(dips, small) * 100)}% of ${dips.length} resamples.`;
      }
    }
    this.svg.setAttribute('aria-label', summary);
  }
}
