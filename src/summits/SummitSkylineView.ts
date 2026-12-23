import { EventEmitter } from '../EventEmitter';
import { checkFinite } from '../geometry/GeometryError';
import type { Skyline, SkylineMountain } from './skylineLayout';
import { element, format, GROUND, INK, MARK, MARK_INK, MUTED, observeSize, roundDown, RULE, ticks, uniqueId } from './svg';

export interface SummitSkylineEvents {
  /** The reader moved the threshold line. */
  threshold: number;
  /** The reader chose a mountain (summit id). */
  select: number;
  /** Summit id under the pointer or focus, or null. */
  hover: number | null;
}

export interface SummitSkylineState {
  skyline: Skyline;
  threshold: number;
  /** Units of the map, printed on the axis. */
  units?: string;
  /** CSS colour for a height; pass the surface layer's colormap so both agree. */
  color?: (height: number) => string;
  /** Contour heights drawn on the cortex. */
  levels?: readonly number[];
  /** Up to two chosen summit ids, marked A and B. */
  selected?: readonly number[];
  /** Printed name for a summit id. */
  name?: (summit: number) => string;
  /** Share of resamples (0 to 1) in which a mountain stays separate; unsupported ones fade. */
  support?: ReadonlyMap<number, number>;
}

const MARGIN = { top: 26, right: 14, bottom: 30, left: 46 };

/** The merge tree as a mountain range, with a threshold line that can be dragged or moved with the arrow keys. */
export class SummitSkylineView extends EventEmitter<SummitSkylineEvents> {
  readonly svg: SVGSVGElement;
  private state: SummitSkylineState;
  private readonly gradient = uniqueId('summit-gradient');
  private line: SVGGElement | null = null;
  private shade: SVGRectElement | null = null;
  private dragging = false;
  private readonly unobserve: () => void;

  constructor(readonly container: HTMLElement, state: SummitSkylineState) {
    super();
    this.state = { ...state };
    this.svg = element('svg', { role: 'group', 'aria-label': 'Summit skyline: width is cortical area, height is map value' });
    this.svg.style.cssText = 'display:block;width:100%;height:100%;touch-action:none;user-select:none';
    container.append(this.svg);
    this.svg.addEventListener('pointerdown', this.onDown);
    this.svg.addEventListener('pointermove', this.onMove);
    this.svg.addEventListener('pointerup', this.onUp);
    this.svg.addEventListener('pointercancel', this.onUp);
    this.unobserve = observeSize(container, () => this.draw());
    this.draw();
  }

  update(change: Partial<SummitSkylineState>): void { this.state = { ...this.state, ...change }; this.draw(); }

  /** Move the line without rebuilding the range. Does not emit. */
  setThreshold(threshold: number): void {
    this.state.threshold = checkFinite(threshold, 'threshold');
    this.placeLine();
  }

  dispose(): void { this.unobserve(); this.removeAllListeners(); this.svg.remove(); }

  private get size() { return { width: Math.max(160, this.container.clientWidth || 640), height: Math.max(110, this.container.clientHeight || 220) }; }
  private y(value: number): number {
    const { base, top } = this.state.skyline, { height } = this.size;
    return height - MARGIN.bottom - (value - base) / (top - base || 1) * (height - MARGIN.top - MARGIN.bottom);
  }
  private x(area: number): number {
    return MARGIN.left + area / (this.state.skyline.width || 1) * (this.size.width - MARGIN.left - MARGIN.right);
  }
  private valueAt(event: PointerEvent): number {
    const { base, top } = this.state.skyline, { height } = this.size;
    const y = event.clientY - this.svg.getBoundingClientRect().top;
    return Math.min(top, Math.max(base, base + (height - MARGIN.bottom - y) / (height - MARGIN.top - MARGIN.bottom) * (top - base)));
  }
  private move(threshold: number): void { this.setThreshold(threshold); this.emit('threshold', threshold); }

  private onDown = (event: PointerEvent): void => {
    if (event.button !== 0 || (event.target as Element).closest('[data-summit]')) return;
    this.dragging = true;
    this.svg.setPointerCapture(event.pointerId);
    this.move(this.valueAt(event));
  };
  private onMove = (event: PointerEvent): void => { if (this.dragging) this.move(this.valueAt(event)); };
  private onUp = (): void => { this.dragging = false; };
  private onKey = (event: KeyboardEvent): void => {
    const { base, top } = this.state.skyline, step = (top - base) / 100;
    const target = { ArrowUp: this.state.threshold + step, ArrowRight: this.state.threshold + step, ArrowDown: this.state.threshold - step, ArrowLeft: this.state.threshold - step,
      PageUp: this.state.threshold + 10 * step, PageDown: this.state.threshold - 10 * step, Home: base, End: top }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    this.move(Math.min(top, Math.max(base, target)));
  };

  private placeLine(): void {
    if (!this.line || !this.shade) return;
    const { threshold, skyline, units } = this.state, { height } = this.size;
    const y = this.y(Math.min(skyline.top, Math.max(skyline.base, threshold)));
    this.line.setAttribute('transform', `translate(0 ${y})`);
    this.line.setAttribute('aria-valuenow', String(Number(threshold.toFixed(4))));
    this.line.setAttribute('aria-valuetext', `${format(threshold)}${units ? ` ${units}` : ''}`);
    this.line.querySelector('text')!.textContent = format(threshold);
    this.shade.setAttribute('y', String(y));
    this.shade.setAttribute('height', String(Math.max(0, height - MARGIN.bottom - y)));
  }

  private outline(mountain: SkylineMountain): string {
    const points: string[] = [], n = mountain.heights.length;
    for (let i = 0; i < n; i++) points.push(`${this.x(mountain.left[i]!).toFixed(2)},${this.y(mountain.heights[i]!).toFixed(2)}`);
    for (let i = n - 1; i >= 0; i--) points.push(`${this.x(mountain.right[i]!).toFixed(2)},${this.y(mountain.heights[i]!).toFixed(2)}`);
    return `M${points.join('L')}Z`;
  }

  private draw(): void {
    const { skyline, units, levels = [], selected = [], support } = this.state, { width, height } = this.size;
    const color = this.state.color ?? (() => MUTED), name = this.state.name ?? ((id: number) => String(id + 1));
    const active = document.activeElement, focused = active && this.svg.contains(active) ? active.getAttribute('data-focus') : null;
    const right = width - MARGIN.right, floor = height - MARGIN.bottom;
    const font = 'font:10.5px var(--summit-font, ui-monospace, monospace);font-variant-numeric:tabular-nums';
    this.svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    this.svg.replaceChildren();

    const gradient = element('linearGradient', { id: this.gradient, gradientUnits: 'userSpaceOnUse', x1: 0, x2: 0, y1: this.y(skyline.base), y2: this.y(skyline.top) });
    for (let i = 0; i <= 24; i++) gradient.append(element('stop', { offset: i / 24, 'stop-color': color(skyline.base + (skyline.top - skyline.base) * i / 24) }));
    const defs = element('defs'); defs.append(gradient); this.svg.append(defs);

    for (const tick of ticks(skyline.base, skyline.top, Math.max(2, (floor - MARGIN.top) / 34))) {
      this.svg.append(element('text', { x: MARGIN.left - 8, y: this.y(tick) + 3.5, 'text-anchor': 'end', fill: MUTED, style: font }, format(tick, 1)));
      this.svg.append(element('line', { x1: MARGIN.left - 4, x2: MARGIN.left, y1: this.y(tick), y2: this.y(tick), stroke: MUTED }));
    }
    if (units) this.svg.append(element('text', { x: 8, y: 13, fill: MUTED, style: font }, units));

    // Mountains, tallest first, so a mountain is painted over the ground it leaves.
    const marks: SVGElement[] = [];
    let lastLabel: { x: number; y: number }[] = [];
    for (const mountain of skyline.mountains) {
      const { id } = mountain.summit, share = support?.get(id), at = selected.indexOf(id), label = name(id);
      const x = this.x(mountain.left[mountain.left.length - 1]!), y = this.y(mountain.summit.height);
      const group = element('g', { 'data-summit': id, 'data-focus': `summit-${id}`, tabindex: 0, role: 'button', 'aria-pressed': String(at >= 0),
        'aria-label': `Summit ${label}, height ${format(mountain.summit.height)}, rises ${format(mountain.summit.height - mountain.foot)} over ${Math.round(mountain.areaMm2)} square millimetres${share === undefined ? '' : `, separate in ${Math.round(share * 100)}% of resamples`}`,
        style: 'cursor:pointer' });
      const path = element('path', { d: this.outline(mountain), fill: `url(#${this.gradient})`, stroke: at >= 0 ? MARK : GROUND, 'stroke-width': at >= 0 ? 1.75 : 0.75, 'fill-opacity': share === undefined ? 1 : 0.18 + 0.82 * share });
      if (share !== undefined && at < 0) path.setAttribute('stroke-opacity', String(0.3 + 0.7 * share));
      group.append(path);
      group.addEventListener('click', () => this.emit('select', id));
      group.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); this.emit('select', id); } });
      group.addEventListener('pointerenter', () => this.emit('hover', id)); group.addEventListener('pointerleave', () => this.emit('hover', null));
      group.addEventListener('focus', () => this.emit('hover', id)); group.addEventListener('blur', () => this.emit('hover', null));
      this.svg.append(group);
      // Skip a label that would sit on a higher summit's label; the mountain itself stays selectable.
      const chosen = at >= 0;
      if (!chosen && lastLabel.some(other => Math.abs(other.x - x) < 17 && Math.abs(other.y - y) < 16)) continue;
      lastLabel = [...lastLabel, { x, y }];
      if (chosen) marks.push(element('rect', { x: x - 9, y: y - 19, width: 18, height: 15, fill: MARK }));
      marks.push(element('text', { x, y: y - 7.5, 'text-anchor': 'middle', fill: chosen ? MARK_INK : INK, style: `${font};${chosen ? 'font-weight:700' : ''}` }, chosen ? 'AB'[at] ?? label : label));
    }

    for (const level of levels) if (level > skyline.base && level < skyline.top) {
      this.svg.append(element('line', { x1: MARGIN.left, x2: right, y1: this.y(level), y2: this.y(level), stroke: GROUND, 'stroke-width': 0.75, 'stroke-opacity': 0.55, 'pointer-events': 'none' }));
    }
    this.shade = element('rect', { x: MARGIN.left, width: right - MARGIN.left, fill: GROUND, 'fill-opacity': 0.62, 'pointer-events': 'none' });
    this.svg.append(this.shade, element('line', { x1: MARGIN.left, x2: right, y1: floor, y2: floor, stroke: RULE }));

    for (const mark of marks) { mark.setAttribute('pointer-events', 'none'); this.svg.append(mark); }

    // An area scale bar: horizontal position itself carries no value.
    const bar = roundDown(skyline.width / 3), barWidth = this.x(bar) - this.x(0);
    this.svg.append(element('path', { d: `M${MARGIN.left} ${floor + 7}v5h${barWidth}v-5`, fill: 'none', stroke: MUTED }));
    this.svg.append(element('text', { x: MARGIN.left + barWidth + 7, y: floor + 15, fill: MUTED, style: font }, `${bar.toLocaleString('en-US')} mm² of cortex`));

    this.line = element('g', { role: 'slider', tabindex: 0, 'data-focus': 'threshold', 'aria-label': 'Threshold', 'aria-orientation': 'vertical', 'aria-valuemin': skyline.base, 'aria-valuemax': skyline.top, style: 'cursor:ns-resize' });
    this.line.append(element('rect', { x: MARGIN.left, y: -7, width: right - MARGIN.left, height: 14, fill: 'transparent' }),
      element('line', { x1: MARGIN.left, x2: right, stroke: MARK, 'stroke-width': 1.5 }),
      element('rect', { x: right - 36, y: -8, width: 36, height: 16, fill: MARK }),
      element('text', { x: right - 18, y: 3.7, 'text-anchor': 'middle', fill: MARK_INK, style: `${font};font-weight:700` }));
    this.line.addEventListener('keydown', this.onKey);
    this.svg.append(this.line);
    this.placeLine();
    if (focused) this.svg.querySelector<SVGElement>(`[data-focus="${focused}"]`)?.focus();
  }
}
