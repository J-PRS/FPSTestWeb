/** Characterization tests for CombatHandler.lagWindowMs - the most
 *  prod-surgeried function in the fire pipeline, previously zero direct
 *  coverage. These pin the ENVELOPE behavior (floor/cap/bias) so future
 *  surgery is diffed against characterized truth, not memory. */
import { describe, it, expect, afterEach } from 'bun:test';
import { CombatHandler } from '../src/CombatHandler.ts';
import { setWallNow } from '../src/wallClock.ts';

interface StubLink { transit: number; tvar: number; bias?: number }

function handlerWith(link: StubLink): { lagWindow: (fireAt: number) => number } {
  // Harness stub: only the deps lagWindowMs reads are wired;
  // PlayerManager/broadcast are unused on this path.
  const noop = (): void => undefined;
  type Ctor = new (pm: unknown, bc: unknown, stp: unknown, deps: unknown) => CombatHandler;
  const h = new (CombatHandler as unknown as Ctor)(undefined, noop, noop, {
    transitOf: (): number => link.transit,
    transitVarOf: (): number => link.tvar,
    uplinkBiasOf: (): number | undefined => link.bias,
  });
  return {
    lagWindow: (fireAt: number): number => (h as unknown as { lagWindowMs: (pid: string, msg: { fireAt?: number }) => number }).lagWindowMs('p1', { fireAt }),
  };
}

const NOW = 1_000_000;

afterEach((): void => { setWallNow(undefined); });

describe('lagWindowMs envelope', (): void => {
  it('passes a nominal corrected window through unchanged', (): void => {
    setWallNow((): number => NOW);
    // 40ms-transit link, mild jitter, converged zero bias: a 45ms fireAt
    // gap is honest transit + batching - inside floor..cap, untouched.
    const { lagWindow } = handlerWith({ transit: 40, tvar: 5, bias: 0 });
    expect(lagWindow(NOW - 45)).toBeCloseTo(45, 6);
  });

  it('subtracts the converged clock bias before clamping', (): void => {
    setWallNow((): number => NOW);
    // Client clock runs 30ms behind: raw 75 - bias 30 = honest 45.
    const { lagWindow } = handlerWith({ transit: 40, tvar: 5, bias: 30 });
    expect(lagWindow(NOW - 75)).toBeCloseTo(45, 6);
  });

  it('caps the converged-bias floor at 10ms (transit-scale floors over-age truthful claims)', (): void => {
    setWallNow((): number => NOW);
    // Convicted in prod 2026-12-20: with a converged bias the corrected
    // window IS the true claim age (batching is real flight time - the
    // shell honestly flew it), so a transit-scale floor manufactures
    // over-aging: a truthful 24.7ms claim was force-aged to 83.6ms on a
    // hot-EMA link, a permanent speed-proportional shell displacement.
    // The floor survives only as a small guard against bias EMA noise:
    // min(40 - 2*5, 10) = 10.
    const { lagWindow } = handlerWith({ transit: 40, tvar: 5, bias: 0 });
    expect(lagWindow(NOW - 5)).toBeCloseTo(10, 6);
  });

  it('keeps the transit-scale floor while the bias is unconverged', (): void => {
    setWallNow((): number => NOW);
    // Bias missing: raw carries the unmeasured client clock offset, a
    // collapsed window can be a catastrophically wrong clock rather
    // than a fast claim - the transit floor is the asymmetric-safe law
    // for exactly the join/reset window, then convergence retires it.
    const { lagWindow } = handlerWith({ transit: 40, tvar: 5 });
    expect(lagWindow(NOW - 5)).toBeCloseTo(30, 6);
  });

  it('deep forgery caps at the 1500ms dodge-compression ceiling', (): void => {
    setWallNow((): number => NOW);
    // A 5s-old stamp is never honest transit - the ceiling clamps it to
    // 1.5s regardless of link quality. Below the ceiling the window is
    // the claim's own measurement: blackout-tail claims really are that
    // old (postscript 28), and truncating them under-aged births by the
    // truncation. The aging-past-terrain forgery this cap once covered
    // is structurally dead (birthFastForward sweeps with collision).
    const { lagWindow } = handlerWith({ transit: 40, tvar: 5, bias: 0 });
    expect(lagWindow(NOW - 5000)).toBeCloseTo(1500, 6);
  });

  it('mid-range inflation passes through unclamped even on perfect links', (): void => {
    setWallNow((): number => NOW);
    // LAN-grade link, a 200ms window: OS batching/GC/tab throttle really
    // park claims that long, and the shell honestly flew meanwhile -
    // granting the measurement is correct; only the 1500 ceiling binds.
    const { lagWindow } = handlerWith({ transit: 1, tvar: 0, bias: 0 });
    expect(lagWindow(NOW - 200)).toBeCloseTo(200, 6);
  });

  it('congestion-scale inflation passes through on slow links', (): void => {
    setWallNow((): number => NOW);
    // 150ms transit link, a 500ms window: a loss-reorder episode's true
    // transit - granted in full under the ceiling.
    const { lagWindow } = handlerWith({ transit: 150, tvar: 30, bias: 0 });
    expect(lagWindow(NOW - 500)).toBeCloseTo(500, 6);
  });

  it('missing fireAt falls back to the transit estimate, not zero', (): void => {
    setWallNow((): number => NOW);
    const { lagWindow } = handlerWith({ transit: 40, tvar: 5, bias: 0 });
    // Pre-sync claims (post-reconnect before clock convergence) omit
    // fireAt entirely: a zero window births the shell trailing the
    // painted arc by the full transit - meters at bolt speed. The
    // server-measured transit EMA is the best honest age estimate in
    // exactly that window.
    expect(lagWindow(undefined as unknown as number)).toBe(40);
  });

  it('missing bias degrades to uncorrected raw rather than collapsing', (): void => {
    setWallNow((): number => NOW);
    // Bias not yet converged: corrected = raw - 0. Honest 45 passes.
    const { lagWindow } = handlerWith({ transit: 40, tvar: 5, bias: undefined });
    expect(lagWindow(NOW - 45)).toBeCloseTo(45, 6);
  });
});
