import { afterEach, describe, expect, it, vi } from 'vitest';
import { GeometryExecutor } from '../../../src/geometry/GeometryExecutor';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** Every step uses up a whole slice, so the executor must yield after each one. */
function* steps(count: number, onStep: (step: number) => void = () => {}) {
  for (let step = 0; step < count; step++) {
    const start = performance.now(); while (performance.now() - start < 0.2) { /* busy */ }
    onStep(step); yield;
  }
  return count;
}

describe('GeometryExecutor slicing', () => {
  it('does not yield through timers, which browsers hold for at least 4 ms', async () => {
    const timer = vi.spyOn(globalThis, 'setTimeout');
    await expect(new GeometryExecutor({ timeSliceMs: 0.1 }).run(steps(20))).resolves.toBe(20);
    expect(timer).not.toHaveBeenCalled();
  });

  it('lets a queued message cancel the job between slices', async () => {
    const abort = new AbortController(), { port1, port2 } = new MessageChannel(); let last = -1;
    port1.onmessage = () => { abort.abort(); port1.close(); };
    const job = new GeometryExecutor({ timeSliceMs: 0.1 }).run(steps(5000, step => { last = step; if (step === 3) port2.postMessage(null); }), { signal: abort.signal });
    await expect(job).rejects.toMatchObject({ code: 'cancelled' });
    expect(last).toBeLessThan(500);
  });

  it('falls back to timers where MessageChannel is missing', async () => {
    vi.stubGlobal('MessageChannel', undefined);
    await expect(new GeometryExecutor({ timeSliceMs: 0.1 }).run(steps(3))).resolves.toBe(3);
  });
});
