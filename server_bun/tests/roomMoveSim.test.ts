import { describe, expect, test } from 'bun:test';
import { RoomMoveSim } from '../src/RoomMoveSim.ts';
import { MOVEMENT_CONFIG, GRAVITY } from '../../shared/movement.ts';
import { STATUS } from '../../shared/status.ts';
import { setWallNow } from '../src/wallClock.ts';
import type { Heightfield } from '../../shared/heightfield.ts';

const flat: Heightfield = { size: 2, data: new Uint8Array(4), stride: 1 };
const slopey: Heightfield = { size: 4, data: new Uint8Array(16).fill(128), stride: 1 };

describe('RoomMoveSim', () => {
  test('tracks, ticks, and follows a forward input', () => {
    const m = new RoomMoveSim(flat);
    m.track('p1', { x: 0, y: 0, z: 0 }, 0);
    m.setInput('p1', { forward: 1, right: 0, jumpPressed: false, jumpHeld: false, skiHeld: false });
    for (let i = 0; i < 20; i++) {m.tick(0.05);}
    const pos = m.simPos('p1')!;
    expect(Math.abs(pos.x) + Math.abs(pos.z)).toBeGreaterThan(0.5);
  });

  test('redundant held-input frames never queue as replay edges, changed input still heals', () => {
    const m = new RoomMoveSim(flat);
    m.track('p1', { x: 0, y: 0, z: 0 }, 0);
    m.setInput('p1', { forward: 1, right: 0, jumpPressed: false, jumpHeld: false, skiHeld: false, jetHeld: false });
    m.tick(0.05);
    const sh = (m as unknown as { shadows: Map<string, { pending: unknown[] }> }).shadows.get('p1')!;
    m.queueInput('p1', { forward: 1, right: 0, jumpPressed: false, jumpHeld: false, skiHeld: false, jetHeld: false }, 0);
    expect(sh.pending.length).toBe(0);
    m.queueInput('p1', { forward: 1, right: 0, jumpPressed: false, jumpHeld: false, skiHeld: true, jetHeld: false }, 0);
    expect(sh.pending.length).toBe(1);
    // Healing entries still stamp arrival so they never poison the
    // batch's stamped slicing.
    expect((sh.pending[0] as { est?: number }).est).toBeDefined();
  });

  test('dead uplink trips onUplinkStall once per window, never for never-reported seats', () => {
    let now = 100_000;
    setWallNow(() => now);
    try {
      const m = new RoomMoveSim(flat);
      let nudged = 0;
      m.onUplinkStall = () => { nudged += 1; };
      m.track('p1', { x: 0, y: 0, z: 0 }, 0);
      m.track('b1', { x: 0, y: 0, z: 0 }, 0, { bot: true });
      // Seats that never reported (bots, pre-first-report joins) can't be
      // told apart from quiet-by-design - the clock isn't armed.
      now += 10_000;
      m.tick(0.05);
      expect(nudged).toBe(0);
      m.reconcile('p1', { x: 1, y: 0, z: 0 }, 0); // first report arms it
      const sh = (m as unknown as { shadows: Map<string, { lastReportAt: number }> }).shadows.get('b1')!;
      sh.lastReportAt = now; // bot shadows must still be skipped
      now += 5000; // uplink goes dark past the 4s horizon
      m.tick(0.05);
      expect(nudged).toBe(1);
      m.tick(0.05); // inside the 6s nudge cooldown - no re-fire
      expect(nudged).toBe(1);
      m.reconcile('p1', { x: 1, y: 0, z: 0 }, 0); // lane recovers - clock clears
      m.tick(0.05);
      expect(nudged).toBe(1);
      now += 7000; // dies again past both horizons - nudge refires
      m.tick(0.05);
      expect(nudged).toBe(2);
    } finally {
      setWallNow();
    }
  });

  test('honest report reconciles quietly; divergence returns sim truth', () => {
    const m = new RoomMoveSim(flat);
    m.track('p1', { x: 0, y: 0, z: 0 }, 0);
    for (let i = 0; i < 10; i++) {m.tick(0.05);}
    // small drift - no divergence
    expect(m.reconcile('p1', { x: 1, y: 0, z: 0 }, 0)).toBeNull();
    // 100m blink - correction state comes back, sim keeps its own truth
    // (resyncing onto the rejected report would ping-pong corrections).
    const truth = m.reconcile('p1', { x: 100, y: 0, z: 0 }, 0);
    expect(truth).not.toBeNull();
    expect(Math.abs(m.simPos('p1')!.x)).toBeLessThan(8);
    // Throttled - an immediate second divergent report doesn't refire.
    expect(m.reconcile('p1', { x: 100, y: 0, z: 0 }, 0)).toBeNull();
  });

  test('repeated teleport-scale divergences fire the cheat hook once', () => {
    const m = new RoomMoveSim(flat);
    let flagged = 0;
    m.onCheat = () => flagged++;
    m.track('p1', { x: 0, y: 0, z: 0 }, 0);
    m.reconcile('p1', { x: 1, y: 0, z: 0 }, 0); // seed
    // Way-1: the strike evidence is the report stream's own step - each
    // discrete teleport is a 100m jump between consecutive reports.
    // (Continuous motion, even a huge frozen offset, banks nothing - the
    // reseat adopts it as legitimate in the same breath.)
    for (let i = 0; i < 5; i++) {m.reconcile('p1', { x: 100 + i * 100, y: 0, z: 0 }, 0);}
    expect(flagged).toBe(1);
    // A drift-scale reporter (honest ~15m) never trips the window - the
    // steps are sub-severe so the reseat follows it silently.
    m.track('p2', { x: 0, y: 0, z: 0 }, 0);
    m.reconcile('p2', { x: 1, y: 0, z: 0 }, 0);
    for (let i = 0; i < 5; i++) {m.reconcile('p2', { x: 20 + i * 3, y: 0, z: 0 }, 0);}
    expect(flagged).toBe(1);
  });

  test('resync resets to the declared position', () => {
    const m = new RoomMoveSim(slopey);
    m.track('p1', { x: 0, y: 0, z: 0 }, 0);
    m.resync('p1', { x: 50, y: 60, z: 50 }, 1);
    expect(m.simPos('p1')).toEqual({ x: 50, y: 60, z: 50 });
  });

  test('pre-resync reports (stale epoch seqs) never flag divergence', async () => {
    const m = new RoomMoveSim(flat, true);
    m.track('p1', { x: 0, y: 0, z: 0 }, 0);
    for (let i = 0; i < 10; i++) {m.tick(0.05);}
    m.reconcile('p1', { x: 0, y: 0, z: 0 }, 0); // seed
    for (let s = 1; s <= 5; s++) {m.setInput('p1', { forward: 1 }, 0, s);}
    // Server respawns the player 100m away - the journal is cleared.
    m.resync('p1', { x: 100, y: 0, z: 100 }, 0);
    // A report still in flight from the corpse position (stamped seq 4,
    // at/below the resync seq) must not read as a blow-through.
    expect(m.reconcile('p1', { x: 0, y: 0, z: 0 }, 0, undefined, 4)).toBeNull();
    // A NEW-epoch report is also muted inside the 1-RTT respawn grace -
    // the client hasn't seen its respawn yet and honestly reports the
    // corpse spot. Past the window it must flag again.
    expect(m.reconcile('p1', { x: 0, y: 0, z: 0 }, 0, undefined, 6)).toBeNull();
    // New-epoch seq 7 outruns the consumed watermark (5): the in-flight
    // gap grace (600ms from streak start) defers it. Past the window the
    // report reads as CONTINUOUS motion - but at 141m from the resync
    // point inside 1.5s it is past the physics bound any live client can
    // cover, so the wrong-life judgment gate mutes it entirely: no
    // adoption, no verdict, no noise correction (the live client is at
    // spawn anyway - a correction there would be pure churn).
    await new Promise((r) => setTimeout(r, 620));
    expect(m.reconcile('p1', { x: 0, y: 0, z: 0 }, 0, undefined, 7)).toBeNull();
    // The shadow never adopted the corpse position - truth stays at spawn.
    expect(Math.round(m.simPos('p1')!.x)).toBe(100);
  });

  test('untrack drops the shadow; null field is a no-op', () => {
    const m = new RoomMoveSim(flat);
    m.track('p1', { x: 0, y: 0, z: 0 }, 0);
    m.untrack('p1');
    expect(m.simPos('p1')).toBeNull();
    const noField = new RoomMoveSim(null);
    noField.track('x', { x: 0, y: 0, z: 0 }, 0);
    expect(noField.simPos('x')).toBeNull();
  });

  test('gravity acts on the shadow', () => {
    const m = new RoomMoveSim(flat);
    m.track('p1', { x: 0, y: 50, z: 0 }, 0);
    m.tick(0.05); // first tick just clears onGround - collision runs after move
    m.tick(0.05);
    expect(m.simPos('p1')!.y).toBeLessThan(50);
  });

  test('hard landing fires onLanding at the T1 impact speed; soft never does', () => {
    const m = new RoomMoveSim(flat);
    let hits = 0;
    let impact = 0;
    m.onLanding = (pid, i): void => { expect(pid).toBe('p1'); hits += 1; impact = Math.max(impact, i); };
    m.track('p1', { x: 0, y: 60, z: 0 }, 0);
    for (let i = 0; i < 400 && hits === 0; i++) {m.tick(0.05);}
    expect(hits).toBe(1);
    expect(impact).toBeGreaterThan(MOVEMENT_CONFIG.fallDamageMinSpeed);
    expect(m.simState('p1')!.onGround).toBe(true);
    // A hop off a 3m ledge (~13 m/s) stays under the 25 m/s floor -
    // T1 never charged for small drops either.
    const m2 = new RoomMoveSim(flat);
    let hits2 = 0;
    m2.onLanding = (): void => { hits2 += 1; };
    m2.track('p1', { x: 0, y: MOVEMENT_CONFIG.playerHeight + 3, z: 0 }, 0);
    for (let i = 0; i < 400; i++) {m2.tick(0.05);}
    expect(hits2).toBe(0);
  });

  test('walking cannot exceed the ground speed cap', () => {
    // Regression: the overspeed bleed capped against post-input speed,
    // letting input accel push equilibrium far above maxVelocityGround.
    const m = new RoomMoveSim(flat);
    m.track('p1', { x: 0, y: MOVEMENT_CONFIG.playerHeight, z: 0 }, 0);
    m.setInput('p1', { forward: 1, right: 0 });
    let peak = 0;
    for (let i = 0; i < 300; i++) { // 15s of held-forward walking
      m.tick(0.05);
      const v = m.simState('p1')!.vel;
      peak = Math.max(peak, Math.hypot(v.x, v.z));
    }
    expect(peak).toBeGreaterThan(5);
    expect(peak).toBeLessThanOrEqual(MOVEMENT_CONFIG.maxVelocityGround + 0.01);
  });

  test('impulse overspeed bleeds off instead of snapping or sticking', () => {
    const m = new RoomMoveSim(flat);
    m.track('p1', { x: 0, y: MOVEMENT_CONFIG.playerHeight, z: 0 }, 0);
    const s = m.simState('p1')!;
    s.vel.x = 20; // a blast shove - above cap
    m.setInput('p1', { forward: 1 }); // walking during the slide
    let first = Infinity;
    for (let i = 0; i < 200; i++) {
      m.tick(0.05);
      const v = m.simState('p1')!.vel;
      const h = Math.hypot(v.x, v.z);
      if (i === 0) {first = h;}
    }
    const v = m.simState('p1')!.vel;
    const h = Math.hypot(v.x, v.z);
    expect(first).toBeGreaterThan(MOVEMENT_CONFIG.maxVelocityGround);
    expect(first).toBeLessThan(20);           // decays, doesn't snap
    expect(h).toBeLessThanOrEqual(MOVEMENT_CONFIG.maxVelocityGround + 0.01); // settles at cap, not above
  });

  test('config stays in lockstep with the client values', () => {
    // jumpSpeed is gravity-derived (height-preserving) - the knob contract
    // lives in movementGravity.test.ts; the invariant here is apex parity
    // with the reference tuning, not a literal number.
    expect(MOVEMENT_CONFIG.jumpSpeed ** 2 / (2 * Math.abs(GRAVITY))).toBeCloseTo(9.8 ** 2 / (2 * 28), 6);
    expect(MOVEMENT_CONFIG.maxVelocityGround).toBe(12);
  });

  test('sprint input drains the shadowed tank - free speed cannot be claimed', () => {
    const m = new RoomMoveSim(flat);
    m.track('p1', { x: 0, y: 0, z: 0 }, 0);
    m.setInput('p1', { forward: 1, sprint: true });
    // 8/s drain over 4s = 32 energy - the tank must fall well below full.
    for (let i = 0; i < 80; i++) {m.tick(0.05);}
    const drained = (m as unknown as { shadows: Map<string, { energy: number }> }).shadows.get('p1')!.energy;
    expect(drained).toBeLessThan(60 - 20);
    // Releasing sprint lets regen recover the tank.
    m.setInput('p1', { forward: 1, sprint: false });
    for (let i = 0; i < 80; i++) {m.tick(0.05);}
    const recovered = (m as unknown as { shadows: Map<string, { energy: number }> }).shadows.get('p1')!.energy;
    expect(recovered).toBeGreaterThan(drained);
  });

  test('modeled energy gates the jet claim - infinite jetting dries up', () => {
    const m = new RoomMoveSim(flat);
    m.track('p1', { x: 0, y: 0, z: 0 }, 0);
    m.setInput('p1', { jetHeld: true });
    let peak = 0;
    for (let i = 0; i < 200; i++) { // 10s of claimed jet
      m.tick(0.05);
      peak = Math.max(peak, m.simPos('p1')!.y);
    }
    // 60 energy / 15 per sec ≈ 4s of thrust - after that gravity wins
    // and the player comes back down; an ungated sim would still climb.
    const {y} = m.simPos('p1')!;
    expect(peak).toBeGreaterThan(5);
    expect(y).toBeLessThan(peak);
  });

  test('featherjets perk burns the tank slower', () => {
    const base = new RoomMoveSim(flat);
    const feat = new RoomMoveSim(flat);
    base.track('b', { x: 0, y: 0, z: 0 }, 0);
    feat.track('f', { x: 0, y: 0, z: 0 }, 0, { perk: 'featherjets' });
    base.setInput('b', { jetHeld: true });
    feat.setInput('f', { jetHeld: true });
    // At 5s the base tank (60/15=4s) is dry; featherjets (60/10.5≈5.7s)
    // is still burning and still climbing.
    for (let i = 0; i < 100; i++) { base.tick(0.05); feat.tick(0.05); }
    expect(feat.simPos('f')!.y).toBeGreaterThan(base.simPos('b')!.y);
  });

  test('cloak ante + drain charge the shadow tank', () => {
    const m = new RoomMoveSim(flat);
    // Stand above the collision plane - spawning under it tunnels.
    m.track('p1', { x: 0, y: MOVEMENT_CONFIG.playerHeight + 0.5, z: 0 }, 0);
    // Rising edge on CLOAK costs 20 immediately, then 5/s while up;
    // recharge is suppressed while a toggle skill runs.
    m.setInput('p1', { jetHeld: true }, STATUS.CLOAK);
    let peak = 0;
    for (let i = 0; i < 100; i++) { m.tick(0.05); peak = Math.max(peak, m.simPos('p1')!.y); }
    // 40 energy after the ante ÷ (15+5)/s ≈ 2s of jet - much less
    // than the ~4s a clean tank buys.
    const base = 2.3;
    expect(peak).toBeGreaterThan(base);
    expect(peak).toBeLessThan(60);
  });

  test('authority mode tightens divergence + correction throttle', () => {
    const m = new RoomMoveSim(flat, true);
    expect(m.authoritative).toBe(true);
    m.track('p1', { x: 0, y: 0, z: 0 }, 0);
    for (let i = 0; i < 10; i++) {m.tick(0.05);}
    // First report is the spawn-landing seed - snaps the sim, never judges.
    expect(m.reconcile('p1', { x: 0, y: 0, z: 0 }, 0)).toBeNull();
    // Way-1: small continuous offsets never correct - the reseat absorbs
    // them. What still fires is the step function: an 80m jump between
    // consecutive reports is teleport evidence in any mode.
    expect(m.reconcile('p1', { x: 4, y: 0, z: 0 }, 0)).toBeNull(); // continuous drift - reseated silently
    expect(m.reconcile('p1', { x: 84, y: 0, z: 0 }, 0)).not.toBeNull(); // 80m step - correction
    // Throttled at 100ms - an immediate second step doesn't refire.
    expect(m.reconcile('p1', { x: 164, y: 0, z: 0 }, 0)).toBeNull();
  });

  test('authority without a field falls back to judge (no sim, no flag)', () => {
    const m = new RoomMoveSim(null, true);
    expect(m.authoritative).toBe(false);
  });

  test('stale inputMove seqs are dropped - unordered transports can reorder', () => {
    const m = new RoomMoveSim(flat);
    m.track('p1', { x: 0, y: MOVEMENT_CONFIG.playerHeight + 0.5, z: 0 }, 0);
    expect(m.setInput('p1', { forward: 1 }, 0, 5)).toBe(true);
    // A replayed earlier event must not rewind the input state.
    expect(m.setInput('p1', { forward: 0 }, 0, 3)).toBe(false);
    for (let i = 0; i < 20; i++) {m.tick(0.05);}
    const pos = m.simPos('p1')!;
    expect(Math.abs(pos.x) + Math.abs(pos.z)).toBeGreaterThan(0.5);
    // seq-less callers (old clients / tests) always pass.
    expect(m.setInput('p1', { forward: 0 })).toBe(true);
  });

  test('a stopped skier pushes off at walk speed - never past the cap', () => {
    // Contract 2026-10-23: the ski push-off shares the walker's bounded
    // converge-to-wish force below the class cap (legs still work), but
    // buys nothing above it - the old uncapped accel pumped +8.9..12.2
    // m/s in one flat step (medium hit 23). Pin both halves.
    const m = new RoomMoveSim(flat);
    m.track('p1', { x: 0, y: MOVEMENT_CONFIG.playerHeight, z: 0 }, 0);
    m.setInput('p1', { forward: 1, right: 0, jumpPressed: false, jumpHeld: false, skiHeld: true });
    for (let i = 0; i < 20; i++) {m.tick(0.05);}
    const pos = m.simPos('p1')!;
    expect(Math.abs(pos.x) + Math.abs(pos.z)).toBeGreaterThan(0.5);
    const s = m.simState('p1')!;
    expect(Math.hypot(s.vel.x, s.vel.z)).toBeLessThanOrEqual(MOVEMENT_CONFIG.maxVelocityGround + 0.01);
  });

  test('Jumpstart fires once on the ski edge, capped at walk cap + boost', () => {
    const m = new RoomMoveSim(flat);
    m.track('p1', { x: 0, y: MOVEMENT_CONFIG.playerHeight, z: 0 }, 0);
    m.setPerk('p1', 'jumpstart');
    m.setInput('p1', { forward: 1, right: 0, jumpHeld: false, skiHeld: true });
    m.tick(0.05);
    let s = m.simState('p1')!;
    // The edge boost fired - walking alone reaches ~4 m/s in 3 steps.
    expect(Math.hypot(s.vel.x, s.vel.z)).toBeGreaterThanOrEqual(5.9);
    for (let i = 0; i < 20; i++) {m.tick(0.05);} // held - no re-fire; legs converge to cap, never past it
    s = m.simState('p1')!;
    expect(Math.hypot(s.vel.x, s.vel.z)).toBeLessThanOrEqual(MOVEMENT_CONFIG.maxVelocityGround + 0.01);
    // Pressing AT the walk cap buys the +8 - that cap+8 is the max payout.
    const m2 = new RoomMoveSim(flat);
    m2.track('p2', { x: 0, y: MOVEMENT_CONFIG.playerHeight, z: 0 }, 0);
    m2.setPerk('p2', 'jumpstart');
    m2.setInput('p2', { forward: 1, right: 0, jumpHeld: false, skiHeld: false });
    for (let i = 0; i < 60; i++) {m2.tick(0.05);}
    const cap = Math.hypot(m2.simState('p2')!.vel.x, m2.simState('p2')!.vel.z);
    m2.setInput('p2', { forward: 1, right: 0, jumpHeld: false, skiHeld: true });
    m2.tick(0.05);
    s = m2.simState('p2')!;
    expect(Math.hypot(s.vel.x, s.vel.z)).toBeCloseTo(cap + 8, 0);
    for (let i = 0; i < 20; i++) {m2.tick(0.05);} // held - coasts, never more
    s = m2.simState('p2')!;
    expect(Math.hypot(s.vel.x, s.vel.z)).toBeLessThanOrEqual(cap + 8 + 0.01);
    // At real pace the perk is inert - can't be milked for speed.
    const m3 = new RoomMoveSim(flat);
    m3.track('p3', { x: 0, y: MOVEMENT_CONFIG.playerHeight, z: 0 }, 0);
    m3.setPerk('p3', 'jumpstart');
    m3.setInput('p3', { forward: 1, right: 0, jumpHeld: false, skiHeld: false });
    const fast = m3.simState('p3')!;
    fast.vel.x = 30;
    m3.setInput('p3', { forward: 1, right: 0, jumpHeld: false, skiHeld: true });
    for (let i = 0; i < 10; i++) {m3.tick(0.05);}
    s = m3.simState('p3')!;
    expect(Math.hypot(s.vel.x, s.vel.z)).toBeLessThanOrEqual(30.01);
  });

  test('a report ahead of the shadow by in-flight inputs compares against the probe', () => {
    // The client consumed inputs the server hasn't received yet - its
    // position legitimately leads the sim by ~vel * pending. With the
    // inputSeq anchor this must not flag; without it the same report is
    // a teleport-scale divergence at ski speeds.
    const m = new RoomMoveSim(flat);
    m.track('p1', { x: 0, y: MOVEMENT_CONFIG.playerHeight, z: 0 }, 0);
    m.setInput('p1', { forward: 1, right: 0, jumpHeld: false, skiHeld: true }, 0, 1);
    for (let i = 0; i < 60; i++) {m.tick(1 / 30);} // build up real speed
    const s = m.simState('p1')!;
    // A report ~4 steps ahead of the sim - inside probe range (cap 8).
    const ahead = { x: s.pos.x + s.vel.x * (4 / 30), y: s.pos.y, z: s.pos.z + s.vel.z * (4 / 30) };
    expect(m.reconcile('p1', ahead, 0, s.vel, 5)).toBeNull();
    // Same offset with no anchor (old client) → judged on stale state.
    // At ski speed the gap can exceed tolerance, so this is allowed to
    // flag - the assert that matters is above.
  });

  test('in-flight input gap defers strike banking, not corrections', async () => {
    // Live-net regression: a joiner whose first inputMove is still in
    // flight stamps reports with seqs past everything the server saw.
    // Judging those raw compares a jetting client against an input-
    // starved idle shadow - 60m+ in <1s - and 3 strikes latched the
    // cheat flag on honest queue latency (seen: 7 warns in one batch
    // right after a 16-bot join wave). Young gaps defer STRIKE BANKING
    // for 600ms (heartbeat + RTT) while corrections keep flowing; only a
    // SUSTAINED gap resumes banking, so real teleports still flag.
    const m = new RoomMoveSim(flat);
    let flagged = 0;
    let gaps = 0;
    m.onCheat = () => flagged++;
    m.onInputGap = () => gaps++;
    m.track('p1', { x: 0, y: 0, z: 0 }, 0);
    m.reconcile('p1', { x: 1, y: 0, z: 0 }, 0); // seed
    const corr = m.reconcile('p1', { x: 100, y: 0, z: 0 }, 0, undefined, 9); // in-flight → young gap
    m.reconcile('p1', { x: 110, y: 0, z: 0 }, 0, undefined, 9);
    m.reconcile('p1', { x: 120, y: 0, z: 0 }, 0, undefined, 9); // streak 3 → inputSync hint
    expect(corr).not.toBeNull(); // corrections still flow - only banking defers
    expect(flagged).toBe(0); // queue latency banks no strikes
    expect(gaps).toBe(1);
    // Past the defer window the edge is provably lost - raw judging
    // resumes and teleport-scale departures still reach the latch.
    await new Promise((r) => setTimeout(r, 620));
    // Way-1: strikes ride step evidence - 150m jumps between reports.
    m.reconcile('p1', { x: 280, y: 0, z: 0 }, 0, undefined, 10);
    m.reconcile('p1', { x: 430, y: 0, z: 0 }, 0, undefined, 10);
    m.reconcile('p1', { x: 580, y: 0, z: 0 }, 0, undefined, 10);
    expect(flagged).toBe(1);
  });

  test('open input gap scales the severe bar by starved-input deficit', async () => {
    // RTC-congestion regression: while a report runs ahead of the input
    // watermark the shadow replays stale input, so an honest moving client
    // drifts speed×gapAge - a ~1s blackout at ski speed reads 60 - 99m and
    // banked teleport strikes (seen: ~3 warns/80s on a 16-bot RTC soak).
    // The severe bar now credits the deficit (speed×gap age, capped 2s):
    // divergences/corrections still count, strikes wait for a gap the
    // credit can't explain.
    const m = new RoomMoveSim(flat);
    let flagged = 0;
    m.onCheat = () => flagged++;
    m.track('p1', { x: 0, y: 0, z: 0 }, 0);
    m.reconcile('p1', { x: 1, y: 0, z: 0 }, 0); // seed
    const s = m.simState('p1')!;
    s.vel.x = 30; // ski-speed shadow - credit = 30×gapAge
    // Open a gap: reports stamp seqs ahead of everything consumed.
    m.reconcile('p1', { x: 70, y: 0, z: 0 }, 0, undefined, 9);
    // Past the defer window the gap is still open - dist 70 > SEVERE_M 60
    // but inside 60 + 30×~0.62s credit: no strike banks.
    await new Promise((r) => setTimeout(r, 620));
    for (let i = 0; i < 4; i++) {m.reconcile('p1', { x: 70 + i, y: 0, z: 0 }, 0, undefined, 9);}
    expect(flagged).toBe(0);
    // A real teleport is a step function - far past the linear credit.
    // Each discrete hop banks; continuous coasting between them never
    // would (the dispute suppression keeps it out of world truth instead).
    m.reconcile('p1', { x: 300, y: 0, z: 0 }, 0, undefined, 10);
    m.reconcile('p1', { x: 520, y: 0, z: 0 }, 0, undefined, 10);
    m.reconcile('p1', { x: 740, y: 0, z: 0 }, 0, undefined, 10);
    expect(flagged).toBe(1);
  });

  test('a closed input gap keeps crediting the catch-up report', async () => {
    // 64-client soak regression: when the client's frame stream stalls,
    // the shadow FREE-RUNS the stale input - a ~1.5s stall at ski speed
    // ends with the catch-up report landing ~99m BEHIND it, precisely
    // when the streak closes to zero and the open-gap credit vanishes.
    // That single report banked a strike; the >severeM no-reseat rule
    // left the standing offset in place, so the same offset banked two
    // more and latched the cheat flag without any teleport evidence.
    const m = new RoomMoveSim(flat);
    let flagged = 0;
    m.onCheat = () => flagged++;
    m.track('p1', { x: 0, y: 0, z: 0 }, 0);
    m.reconcile('p1', { x: 1, y: 0, z: 0 }, 0); // seed
    const s = m.simState('p1')!;
    s.vel.x = 60; // ski-speed shadow - the credit is speed × gap age
    // Open a sustained gap: the report's watermark leads everything the
    // server has consumed, so the streak arms and stays open.
    m.reconcile('p1', { x: 5, y: 0, z: 0 }, 0, undefined, 20);
    await new Promise((r) => setTimeout(r, 1520)); // stall the frame stream
    // The shadow free-runs the stale held input meanwhile: ~1.5s × 60.
    s.pos.x = 95;
    // Catch-up report: same seq (covered) closes the streak, dist ~90
    // > SEVERE_M 60 - inside the closed-gap credit (60 × 1.5s), so it
    // banks nothing and the reseat re-anchors the stale shadow.
    m.reconcile('p1', { x: 5, y: 0, z: 0 }, 0, undefined, 20);
    expect(flagged).toBe(0);
    expect(Math.round(s.pos.x)).toBe(5); // snapped to the honest report
    // Past the grace window the raw bars return: a real teleport still
    // banks and latches. The first hop lands past the evidence-validity
    // horizon (2.1s idle - its 93m/s measured rate is physically honest
    // motion, so by design it cannot convict); the follow-up hops at
    // report cadence measure at impossible rates and bank.
    await new Promise((r) => setTimeout(r, 2100));
    // Way-1: banking rides the step evidence - discrete 200m hops.
    m.reconcile('p1', { x: 200, y: 0, z: 0 }, 0, undefined, 21);
    m.reconcile('p1', { x: 400, y: 0, z: 0 }, 0, undefined, 22);
    m.reconcile('p1', { x: 600, y: 0, z: 0 }, 0, undefined, 23);
    m.reconcile('p1', { x: 800, y: 0, z: 0 }, 0, undefined, 24);
    expect(flagged).toBe(1);
  });

  test('a self-admitted catch-up step is credited; a forged step is not', async () => {
    // No streak needed: the report↔report step is the client's OWN claim,
    // and at a legal rate it explains the report↔shadow offset it leaves
    // behind. A starved client that resumes admits a big step and must not
    // bank; a forged jump arrives as a rate past the wire's adoptable bar
    // and banks exactly as before (and, past the bar, still blocks the
    // reseat). This is the discriminator the soak's residual relied on.
    const m = new RoomMoveSim(flat);
    let flagged = 0;
    m.onCheat = () => flagged++;
    m.track('p1', { x: 0, y: 0, z: 0 }, 0);
    m.reconcile('p1', { x: 1, y: 0, z: 0 }, 0); // seed
    const s = m.simState('p1')!;
    s.vel.x = 66; // shadow at ski speed - the credit is speed × elapsed
    await new Promise((r) => setTimeout(r, 1500)); // client stalled, then resumed
    // Self-admitted catch-up: 99m step over ~1.5s at the shadow's ~66 m/s
    // is inside REPORT_VEL_CAP and inside the time-capped credit
    // (66 × 1.5 ≈ 99), so dist 99 ≤ 159 earns no strike and the shadow
    // reseats. The credit is bounded by speed × elapsed, not the raw
    // step, so it can never become a pause-then-hop licence.
    m.reconcile('p1', { x: 100, y: 0, z: 0 }, 0);
    expect(flagged).toBe(0);
    expect(Math.round(s.pos.x)).toBe(100);
    // A forged jump in the same instant: 300m steps at an impossible
    // rate - no credit covers them, strikes bank on each hop, and the
    // dispute suppression means even the continuous coasting between
    // hops never adopts the cheat position into the shadow.
    m.reconcile('p1', { x: 400, y: 0, z: 0 }, 0);
    m.reconcile('p1', { x: 700, y: 0, z: 0 }, 0);
    m.reconcile('p1', { x: 1000, y: 0, z: 0 }, 0);
    expect(flagged).toBe(1);
    expect(Math.round(s.pos.x)).toBe(100); // forged jump never reseats
  });

  test('post-resync jump chain stays seated - a teleport inside the churn still banks', async () => {
    // cheatprobe regression (2026-12-18, live-verified): the grace phase
    // used to null the jump anchor even though resync seats it at server
    // truth - the first post-window judgment measured repJump 0.0, the
    // continuous cheat reports read as clean motion, and the reseat
    // ADOPTED the teleported position into world truth: zero refusals on
    // three memory-write teleports. The chain must stay seated: wrong-
    // life-window reports past the physics bound mute (they cannot be
    // live truth), and the first judgment past the window still measures
    // the step against the spawn-seated anchor - refuse, never adopt.
    const m = new RoomMoveSim(flat);
    let flagged = 0;
    m.onCheat = () => flagged++;
    m.track('p1', { x: 0, y: 0, z: 0 }, 0);
    m.reconcile('p1', { x: 1, y: 0, z: 0 }, 0); // seed
    // Server-ordered discontinuity: respawn reseats truth at the origin.
    m.resync('p1', { x: 0, y: 0, z: 0 }, 0);
    const s = m.simState('p1')!;
    // Cheater teleports +150 inside the post-resync window: outside the
    // physics bound, so the report mutes entirely - no verdict, no
    // adoption, no chain commit.
    expect(m.reconcile('p1', { x: 150, y: 0, z: 0 }, 0)).toBeNull();
    expect(Math.round(s.pos.x)).toBe(0);
    // Past the window the report stream is continuous FROM the cheat
    // position - but the chain never went blind: the first judgment
    // measures the step against the spawn-seated anchor, refuses, and
    // the correction machinery engages (non-null verdict).
    await new Promise((r) => setTimeout(r, 1600));
    expect(m.reconcile('p1', { x: 150, y: 0, z: 0 }, 0)).not.toBeNull();
    expect(Math.round(s.pos.x)).toBe(0); // dispute suppression: never adopted
    // Two more discrete hops bank the remaining strikes - serial
    // teleporters latch the cheat hook even when the first hop hides
    // inside the resync churn.
    m.reconcile('p1', { x: 300, y: 0, z: 0 }, 0);
    m.reconcile('p1', { x: 450, y: 0, z: 0 }, 0);
    expect(flagged).toBe(1);
    expect(Math.round(s.pos.x)).toBe(0);
  });

  test('speed-scaled tolerance absorbs ski-speed drift but not teleports', () => {
    const m = new RoomMoveSim(flat);
    m.track('p1', { x: 0, y: MOVEMENT_CONFIG.playerHeight, z: 0 }, 0);
    m.setInput('p1', { forward: 1, right: 0, skiHeld: true }, 0, 1);
    for (let i = 0; i < 60; i++) {m.tick(1 / 30);}
    const s = m.simState('p1')!;
    const speed = Math.hypot(s.vel.x, s.vel.z);
    const tol = 10 * (1 + speed / 60);
    // Drift just under the scaled tolerance reconciles quietly.
    const near = { x: s.pos.x + tol * 0.9, y: s.pos.y, z: s.pos.z };
    expect(m.reconcile('p1', near, 0, s.vel)).toBeNull();
    // A real teleport still flags.
    expect(m.reconcile('p1', { x: s.pos.x + 200, y: s.pos.y, z: s.pos.z }, 0, s.vel)).not.toBeNull();
  });

  test('forged high-velocity reports cannot buy teleport tolerance', () => {
    const m = new RoomMoveSim(flat);
    m.track('p1', { x: 0, y: MOVEMENT_CONFIG.playerHeight, z: 0 }, 0);
    m.reconcile('p1', { x: 0, y: MOVEMENT_CONFIG.playerHeight, z: 0 }, 0); // seed
    // Wire admits ≤1000 m/s claims; a 500 m/s report used to scale
    // lag/transit tolerance by ~4× before the judge clamped adoption
    // at the plausible ceiling (REPORT_VEL_CAP 200).
    const warp = { x: 900, y: 0, z: 0 }; // 900 > 200 - forged
    const blink = { x: 150, y: 0, z: 0 }; // past SEVERE_M even alone
    // First forged-vel report: correction must still fire (the claim
    // buys clamped-200 tolerance, not claimed-900).
    expect(m.reconcile('p1', blink, 0, warp)).not.toBeNull();
    // Shadow must not adopt the full forged velocity either - adoption
    // of ~900 m/s would compound into later tolerance windows.
    const v = m.simState('p1')!.vel;
    expect(Math.hypot(v.x, v.y, v.z)).toBeLessThanOrEqual(200 + 1e-6);
  });

  test('claim-declared uplink feeds the transit estimate; garbage is ignored', () => {
    const m = new RoomMoveSim(flat);
    m.track('p1', { x: 0, y: 0, z: 0 }, 0);
    expect(m.transitOf('p1')).toBe(0);
    // A measured-uplink sample lands on the server channel directly.
    m.feedUplink('p1', 80);
    expect(m.transitOf('p1')).toBe(80);
    // EMA converges toward the new stream's level.
    for (let i = 0; i < 20; i++) {m.feedUplink('p1', 40);}
    expect(m.transitOf('p1')).toBeLessThan(60);
    // Negative / NaN samples never touch the channel.
    m.feedUplink('p1', -5);
    m.feedUplink('p1', Number.NaN);
    expect(m.transitOf('p1')).toBeLessThan(60);
    // Untracked ids are a no-op.
    m.feedUplink('ghost', 80);
    expect(m.transitOf('ghost')).toBe(0);
  });

  test('uplinkBias measures fireAt uplink against the unblended pong channel', () => {
    const m = new RoomMoveSim(flat);
    m.track('p1', { x: 0, y: 0, z: 0 }, 0);
    // Pong channel only - uplink samples alone never seed the bias base.
    for (let i = 0; i < 5; i++) {m.feedUplink('p1', 100);}
    expect(m.uplinkBiasStats().n).toBe(0);
    // rtt 40 → pong transit 20; a matching uplink stream biases ~0.
    for (let i = 0; i < 5; i++) {m.feedTransit('p1', 40);}
    for (let i = 0; i < 30; i++) {m.feedUplink('p1', 20);}
    expect(Math.abs(m.uplinkBiasStats().avg)).toBeLessThan(5);
    // Uplink running long vs pong rtt/2 = under-dated fireAt (client
    // offset behind server truth): a positive drift.
    for (let i = 0; i < 30; i++) {m.feedUplink('p1', 60);}
    const b = m.uplinkBiasStats();
    expect(b.n).toBe(1);
    expect(b.avg).toBeGreaterThan(20);
    expect(b.maxAbs).toBeGreaterThan(20);
  });

  test('uplinkBias clips physically impossible reference artifacts', () => {
    const m = new RoomMoveSim(flat);
    m.track('p1', { x: 0, y: 0, z: 0 }, 0);
    for (let i = 0; i < 5; i++) {m.feedTransit('p1', 40);} // reference 20ms
    for (let i = 0; i < 30; i++) {m.feedUplink('p1', -300);}
    const b = m.uplinkBiasStats();
    expect(b.n).toBe(1);
    expect(b.avg).toBeGreaterThanOrEqual(-30);
    expect(b.maxAbs).toBeLessThanOrEqual(30);
  });

  test('pong floor keeps a sparse clean sample past stalled echoes', () => {
    let now = 1_000_000;
    setWallNow(() => now);
    try {
      const m = new RoomMoveSim(flat);
      m.track('p1', { x: 0, y: 0, z: 0 }, 0);
      m.feedTransit('p1', 40); // clean floor: uplink reference 20ms
      now += 11_000; // past the old 10s window, still inside the sparse-ping window
      m.feedTransit('p1', 500); // stalled echo must not replace the floor
      for (let i = 0; i < 30; i++) {m.feedUplink('p1', 20);}
      expect(Math.abs(m.uplinkBiasStats().avg)).toBeLessThan(5);
    } finally {
      setWallNow();
    }
  });
});

describe('sprint energy economy', () => {
  const energyOf = (m: RoomMoveSim, id: string): number =>
    (m as unknown as { shadows: Map<string, { energy: number }> }).shadows.get(id)!.energy;

  test('airborne sprint hold drains nothing - the motor buys nothing up there', () => {
    const m = new RoomMoveSim(flat);
    m.track('p1', { x: 0, y: 80, z: 0 }, 0); // high drop - airborne for seconds
    m.setInput('p1', { forward: 1, sprint: true });
    // let the body leave the ground, then read the tank across the fall
    for (let i = 0; i < 4; i++) {m.tick(0.05);}
    expect(m.simState('p1')!.onGround).toBe(false);
    const before = energyOf(m, 'p1');
    for (let i = 0; i < 20; i++) {m.tick(0.05);}
    if (!m.simState('p1')!.onGround) {
      // still falling: the tank must be untouched (regen may only ADD)
      expect(energyOf(m, 'p1')).toBeGreaterThanOrEqual(before);
    }
  });

  test('grounded sprint hold drains the tank', () => {
    const m = new RoomMoveSim(flat);
    m.track('p1', { x: 0, y: 0, z: 0 }, 0);
    m.setInput('p1', { forward: 1, sprint: true });
    for (let i = 0; i < 10; i++) {m.tick(0.05);} // settle grounded
    expect(m.simState('p1')!.onGround).toBe(true);
    const before = energyOf(m, 'p1');
    for (let i = 0; i < 20; i++) {m.tick(0.05);}
    expect(energyOf(m, 'p1')).toBeLessThan(before);
  });

  test('ski-held sprint hold drains nothing - opposite stances', () => {
    const m = new RoomMoveSim(flat);
    m.track('p1', { x: 0, y: 0, z: 0 }, 0);
    m.setInput('p1', { forward: 1, sprint: true, skiHeld: true });
    for (let i = 0; i < 10; i++) {m.tick(0.05);}
    const before = energyOf(m, 'p1');
    for (let i = 0; i < 20; i++) {m.tick(0.05);}
    expect(energyOf(m, 'p1')).toBeGreaterThanOrEqual(before);
  });
});
