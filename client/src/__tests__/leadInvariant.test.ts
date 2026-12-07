// Trailing-only invariant (JP's asymmetry principle, 2026-12-06): the
// render target of a led victim may NEVER move backward along the
// victim's motion - trailing errors correct forward (invisible), leading
// errors correct backward (the rubberband class). This test simulates
// the full composition target = samplePos + v*lead through engagement,
// hold, and disengagement at realistic victim speeds, and asserts the
// along-track target position is monotonically non-decreasing. Pre-fix
// (symmetric 5000ms/sec slew) this failed catastrophically: a victim
// landing at 45m/s watched its target retreat at 180m/s.
import { describe, it, expect } from 'vitest';
import { leadSlewStep } from '../entities/remoteInterp.js';

function simulate(speed: number, engageMs: number, holdFrames: number): number[] {
  // Victim flies at `speed` m/s along +x. Wire samples advance at the
  // victim speed. Lead engages toward engageMs over the first frames,
  // holds, then the candidacy drops (landing) and the target goes to 0.
  const positions: number[] = [];
  let lead = 0, sampleX = 0;
  const dt = 1 / 60;
  for (let f = 0; f < holdFrames + 120; f += 1) {
    const target = f < holdFrames ? engageMs : 0;
    lead = leadSlewStep(lead, target, dt);
    sampleX += speed * dt;
    positions.push(sampleX + speed * (lead / 1000));
  }
  return positions;
}

describe('trailing-only invariant', () => {
  it('render target never moves backward on lead disengage at blast speeds', () => {
    for (const speed of [25, 45, 90]) {
      const pos = simulate(speed, 160, 60);
      for (let i = 1; i < pos.length; i += 1) {
        expect(pos[i] - pos[i - 1]).toBeGreaterThanOrEqual(-1e-9);
      }
    }
  });

  it('lead engagement is fast enough to matter within a knockback arc', () => {
    // From zero, the lead must reach 80% of a 160ms target in under
    // 150ms of wall time - slower and the prediction never engages
    // inside the typical blast flight window.
    let lead = 0;
    const dt = 1 / 60;
    let frames = 0;
    while (lead < 128 && frames < 30) {lead = leadSlewStep(lead, 160, dt); frames += 1;}
    expect(frames / 60).toBeLessThan(0.15);
  });

  it('down-rate cap is structurally below the reversal threshold', () => {
    // The reversal threshold: decaying lead at r ms/sec drags the target
    // backward at v*(r/1000). Reversal impossible requires r <= 1000.
    // Measure the effective rate directly from the step function.
    const dt = 1 / 60;
    const before = 200;
    const after = leadSlewStep(before, 0, dt);
    const ratePerSec = (before - after) / dt;
    expect(ratePerSec).toBeLessThanOrEqual(1000);
  });
});

describe('grounded-lead candidacy', () => {
  it('fast grounded victims lead without the gravity term', async () => {
    const { leadCandidacy } = await import('../entities/remoteInterp.js');
    // Skier at 25m/s on the ground: leads at 60% of view lag, flat.
    const c = leadCandidacy({ airborne: false, vertish: false, spd: 25, viewLagMs: 200 });
    expect(c.ms).toBeCloseTo(120, 0);
    expect(c.gravity).toBe(false);
  });

  it('ballistic victims keep the deeper lead with gravity', async () => {
    const { leadCandidacy } = await import('../entities/remoteInterp.js');
    const c = leadCandidacy({ airborne: true, vertish: true, spd: 30, viewLagMs: 200 });
    expect(c.ms).toBeCloseTo(160, 0);
    expect(c.gravity).toBe(true);
  });

  it('slow movers never lead - strafe-dodge reversals live there', async () => {
    const { leadCandidacy } = await import('../entities/remoteInterp.js');
    for (const spd of [0, 8, 14.9]) {
      expect(leadCandidacy({ airborne: false, vertish: false, spd, viewLagMs: 200 }).ms).toBe(0);
    }
  });
});
