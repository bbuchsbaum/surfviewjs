// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { layoutSkyline } from '../../../src/summits/skylineLayout';
import { buildSummitTree } from '../../../src/summits/SummitTree';
import { profileQuantile, SummitProfileView } from '../../../src/summits/SummitProfileView';
import { SummitSkylineView } from '../../../src/summits/SummitSkylineView';
import { gridDomain } from './helpers';

const { domain } = gridDomain(9, 2), row = [1, 5, 3, 4, 2, 6, 0, 3, 1];
const tree = buildSummitTree(domain, [...row, ...row]);
const skyline = layoutSkyline(tree, new Array(18).fill(1), { base: 0, minProminence: 0.5 });
const host = () => document.body.appendChild(document.createElement('div'));
afterEach(() => document.body.replaceChildren());

describe('SummitSkylineView', () => {
  it('draws one labelled, focusable mountain per summit and selects by click and keyboard', () => {
    const container = host(), view = new SummitSkylineView(container, { skyline, threshold: 2, support: new Map([[1, 0.42]]) }), select = vi.fn();
    view.on('select', select);
    const mountains = [...container.querySelectorAll<SVGGElement>('[data-summit]')];
    expect(mountains.map(m => Number(m.dataset.summit)).sort()).toEqual(skyline.mountains.map(m => m.summit.id).sort());
    expect(mountains[1]!.getAttribute('aria-label')).toContain('42% of resamples');
    mountains[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    mountains[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(select.mock.calls).toEqual([[Number(mountains[0]!.dataset.summit)], [Number(mountains[1]!.dataset.summit)]]);
    view.dispose();
    expect(container.children).toHaveLength(0);
  });

  it('moves the threshold with the keyboard, stays inside the range, and does not echo setThreshold', () => {
    const container = host(), view = new SummitSkylineView(container, { skyline, threshold: 2 }), moved = vi.fn();
    view.on('threshold', moved);
    const line = container.querySelector('[role="slider"]')!;
    view.setThreshold(3);
    expect(moved).not.toHaveBeenCalled();
    expect(line.getAttribute('aria-valuenow')).toBe('3');
    line.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }));
    expect(moved.mock.calls[0]![0]).toBeCloseTo(3.06);
    line.dispatchEvent(new KeyboardEvent('keydown', { key: 'End' })); line.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }));
    expect(moved.mock.lastCall).toEqual([6]);
    view.dispose();
  });

  it('keeps keyboard focus on a mountain across a redraw', () => {
    const container = host(), view = new SummitSkylineView(container, { skyline, threshold: 2 });
    container.querySelector<SVGElement>('[data-focus="summit-1"]')!.focus();
    view.update({ selected: [1, 0] });
    expect(document.activeElement?.getAttribute('data-focus')).toBe('summit-1');
    expect(document.activeElement?.getAttribute('aria-pressed')).toBe('true');
    view.dispose();
  });
});

describe('SummitProfileView', () => {
  it('describes the dip and its support, and clears', () => {
    const container = host(), view = new SummitProfileView(container);
    view.update({ distancesMm: [0, 5, 10], heights: [3, 1, 2], passIndex: 1, profiles: Float64Array.from([3, 1, 2, 3, 0, 2]), dips: Float64Array.from([1, 2, 0.1, 0]), smallestDip: 0.5 });
    expect(view.svg.getAttribute('aria-label')).toBe('Heights from A to B over 10 millimetres. The dip is 1.00. It reaches 0.50 in 50% of 4 resamples.');
    expect(container.querySelector('[data-part="band"]')).not.toBeNull();
    view.update(null);
    expect(container.querySelector('path')).toBeNull();
    expect(container.textContent).toContain('no pair');
    expect(() => view.update({ distancesMm: [0], heights: [1, 2], passIndex: 0 })).toThrow(/profile/);
    view.dispose();
  });

  it('takes quantiles point by point', () => {
    expect([...profileQuantile(Float64Array.from([1, 10, 3, 30]), 2, 0.5)]).toEqual([2, 20]);
    expect(() => profileQuantile(Float64Array.of(1, 2, 3), 2, 0.5)).toThrow(/whole routes/);
  });
});
