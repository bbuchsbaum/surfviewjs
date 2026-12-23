const SVG = 'http://www.w3.org/2000/svg';
let serial = 0;
export function uniqueId(prefix: string): string { return `${prefix}-${++serial}`; }

export function element<K extends keyof SVGElementTagNameMap>(name: K, attributes: Record<string, string | number> = {}, text?: string): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Colours come from CSS custom properties, so a host can theme the plots without rebuilding them. */
export const INK = 'var(--summit-ink, #edf2f5)';
export const MUTED = 'var(--summit-muted, #93a6b4)';
export const RULE = 'var(--summit-rule, #213040)';
export const GROUND = 'var(--summit-ground, #0b1118)';
export const MARK = 'var(--summit-mark, #f2c230)';
export const MARK_INK = 'var(--summit-mark-ink, #1a1405)';

/** Round tick positions covering [low, high]. */
export function ticks(low: number, high: number, target: number): number[] {
  const span = high - low;
  if (!(span > 0)) return [low];
  const rough = span / Math.max(1, target), power = 10 ** Math.floor(Math.log10(rough)), scaled = rough / power;
  const step = (scaled > 5 ? 10 : scaled > 2 ? 5 : scaled > 1 ? 2 : 1) * power, result: number[] = [];
  for (let i = Math.ceil(low / step - 1e-9); i * step <= high + step * 1e-9; i++) result.push(i * step);
  return result;
}
/** The largest 1, 2 or 5 times a power of ten that does not exceed `limit`. */
export function roundDown(limit: number): number {
  if (!(limit > 0)) return 0;
  const power = 10 ** Math.floor(Math.log10(limit)), scaled = limit / power;
  return (scaled >= 5 ? 5 : scaled >= 2 ? 2 : 1) * power;
}
export function format(value: number, digits = 2): string { return value.toFixed(digits).replace('-', '\u2212'); }

/** Redraw on container size changes. */
export function observeSize(container: HTMLElement, redraw: () => void): () => void {
  if (typeof ResizeObserver === 'undefined') return () => {};
  let frame = 0;
  const observer = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(redraw); });
  observer.observe(container);
  return () => { cancelAnimationFrame(frame); observer.disconnect(); };
}
