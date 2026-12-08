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

  it('rescues a collapsed window at the transit floor (never zero on a converged link)', (): void => {
    setWallNow((): number => NOW);
    // fireAt noise measured 5ms but the link honestly transits 40±5:
    // floor = 40 - 2*5 = 30. Zero windows are catastrophic (server arc
    // trails the paint by the full transit) - the floor is asymmetric law.
    const { lagWindow } = handlerWith({ transit: 40, tvar: 5, bias: 0 });
    expect(lagWindow(NOW - 5)).toBeCloseTo(30, 6);
  });

  it('caps runaway inflation at transit + 3*tvar + 60 on jittery links', (): void => {
    setWallNow((): number => NOW);
    // 40+15+60 = 115ms cap - a forged or batched 300ms fireAt may not
    // over-age past it (over-aging is strictly worse than under-aging).
    const { lagWindow } = handlerWith({ transit: 40, tvar: 5, bias: 0 });
    expect(lagWindow(NOW - 300)).toBeCloseTo(115, 6);
  });

  it('capFloor keeps at least 40ms of headroom on perfect links', (): void => {
    setWallNow((): number => NOW);
    // LAN-grade link: transit 1ms, no jitter. bound = 1+0+60 = 61 but
    // capFloor = max(40, 1*2+30) = 40 - cap is max(bound, capFloor) = 61.
    const { lagWindow } = handlerWith({ transit: 1, tvar: 0, bias: 0 });
    expect(lagWindow(NOW - 200)).toBeCloseTo(61, 6);
  });

  it('capFloor scales with slow links so one resend round-trip fits', (): void => {
    setWallNow((): number => NOW);
    // 150ms transit, jitter 30: bound = 150+90+60 = 300; capFloor =
    // max(40, 300+30) = 330 - the resend-scaled floor dominates.
    const { lagWindow } = handlerWith({ transit: 150, tvar: 30, bias: 0 });
    expect(lagWindow(NOW - 500)).toBeCloseTo(330, 6);
  });

  it('missing fireAt is a zero window, not a crash', (): void => {
    setWallNow((): number => NOW);
    const { lagWindow } = handlerWith({ transit: 40, tvar: 5, bias: 0 });
    // JSON wires can't carry NaN - absent is the real case.
    expect(lagWindow(undefined as unknown as number)).toBe(0);
  });

  it('missing bias degrades to uncorrected raw rather than collapsing', (): void => {
    setWallNow((): number => NOW);
    // Bias not yet converged: corrected = raw - 0. Honest 45 passes.
    const { lagWindow } = handlerWith({ transit: 40, tvar: 5, bias: undefined });
    expect(lagWindow(NOW - 45)).toBeCloseTo(45, 6);
  });
});
