/* oxlint-disable typescript/no-explicit-any -- test stubs are deliberately loosely typed */
/** Vitals-echo liveness convergence (wire level): the 2Hz server vitals
 *  heartbeat is the continuously replicated liveness STATE - a lost
 *  kill/respawn edge must converge in ~1s, not starve on the hash probe.
 *  Regression cover for the 2026-12-14 30s no-respawn deadlock. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { makeDeps, feed } from './netHarness.js';
import type { ServerMessage } from '../../../shared/protocol.js';
import { resetVitalsAdmission, vitalsAdmission, vitalsLivenessServerMs } from '../game/net/vitals.js';

vi.mock('../game/sfx.js', () => ({ sfx: new Proxy({}, { get: (): () => void => (): void => { return; } }) }));
vi.mock('../player/PlayerModel.js', () => ({ PlayerModel: class { readonly stub = true; } }));

function vitalsMsg(dead: boolean | undefined, health = 100, pos = { x: 50, y: 5, z: 50 }, serverMs?: number, inWorld?: boolean): ServerMessage {
  return { type: 'yourHealth', health, armor: 0, dead, pos, serverMs, inWorld } as unknown as ServerMessage;
}

describe('vitals echo liveness convergence', (): void => {
  beforeEach((): void => { vi.useFakeTimers(); resetVitalsAdmission(); });
  afterEach((): void => { vi.useRealTimers(); });

  it('divergent liveness echoes expose their causal server stamp', (): void => {
    const h = makeDeps();
    const player = h.player as { isDead: boolean };
    player.isDead = false;
    feed(h.nm, vitalsMsg(true, 0, { x: 50, y: 5, z: 50 }, 5000));
    expect(vitalsLivenessServerMs()).toBe(5000);
  });

  it('server dead + client alive latches dead once the respawn-edge window lapses', (): void => {
    const h = makeDeps();
    const player = h.player as { isDead: boolean; health: number; deadConfirmedByWire: boolean };
    player.isDead = false;
    player.health = 100;
    // No respawn edge anywhere nearby - the echo is unchallenged truth.
    feed(h.nm, vitalsMsg(true, 0));
    expect(player.isDead).toBe(true);
    expect(player.health).toBe(0);
    expect(player.deadConfirmedByWire).toBe(true);
  });

  it('server alive + client dead revives with the server body position', (): void => {
    const h = makeDeps();
    const player = h.player as { isDead: boolean; health: number; pos: { x: number; y: number; z: number }; resetLifeState: ReturnType<typeof vi.fn> };
    player.isDead = true;
    player.health = 0;
    feed(h.nm, vitalsMsg(false, 100));
    expect(player.resetLifeState).toHaveBeenCalled();
    expect(player.isDead).toBe(false);
    expect(player.pos.x).toBe(50);
    expect(player.pos.y).toBe(5);
    expect(player.pos.z).toBe(50);
  });

  it('hit-fresh suppression cannot starve: the stream re-offers truth and escalation fires', (): void => {
    const h = makeDeps();
    const player = h.player as { isDead: boolean; resetLifeState: ReturnType<typeof vi.fn> };
    player.isDead = true;
    // Hits keep lastHealthEventAt fresh forever - the starvation shape.
    h.nm.lastHealthEventAt = Date.now();
    feed(h.nm, vitalsMsg(false)); // suppressed (grace 1)
    expect(player.isDead).toBe(true);
    h.nm.lastHealthEventAt = Date.now(); // hits keep landing
    feed(h.nm, vitalsMsg(false)); // suppressed (grace 2)
    expect(player.isDead).toBe(true);
    h.nm.lastHealthEventAt = Date.now();
    feed(h.nm, vitalsMsg(false)); // escalation: force-converge
    expect(player.resetLifeState).toHaveBeenCalled();
    expect(player.isDead).toBe(false);
  });

  it('server inWorld owns hash admission; legacy pos echoes keep the rolling fallback', (): void => {
    const h = makeDeps();
    feed(h.nm, { type: 'yourHealth', health: 100, armor: 0 } as unknown as ServerMessage);
    expect(vitalsAdmission()).toBe(false);
    feed(h.nm, vitalsMsg(undefined, 100, { x: 50, y: 5, z: 50 }, undefined, false));
    expect(vitalsAdmission()).toBe(false);
    feed(h.nm, vitalsMsg(undefined, 100, { x: 50, y: 5, z: 50 }, undefined, true));
    expect(vitalsAdmission()).toBe(true);
  });

  it('legacy pos-bearing vitals mark admission when inWorld is absent', (): void => {
    const h = makeDeps();
    feed(h.nm, vitalsMsg(undefined));
    expect(vitalsAdmission()).toBe(true);
  });

  it('converged state resets the escalation streak (no cross-episode bleed)', (): void => {
    const h = makeDeps();
    const player = h.player as { isDead: boolean; resetLifeState: ReturnType<typeof vi.fn> };
    player.isDead = true;
    h.nm.lastHealthEventAt = Date.now();
    feed(h.nm, vitalsMsg(false)); // grace 1
    feed(h.nm, vitalsMsg(undefined)); // matching echo (dead undefined = no liveness claim) - must not corrupt the streak
    // Diverged again but freshness lapsed: revive fires clean.
    h.nm.lastHealthEventAt = 0;
    feed(h.nm, vitalsMsg(false));
    expect(player.resetLifeState).toHaveBeenCalled();
  });
});

describe('vitals hp monotone adoption', (): void => {
  beforeEach((): void => { vi.useFakeTimers(); resetVitalsAdmission(); });
  afterEach((): void => { vi.useRealTimers(); });

  it('a reordered stale echo never writes health backwards', (): void => {
    const h = makeDeps();
    const player = h.player as { isDead: boolean; health: number };
    player.isDead = false;
    player.health = 100;
    feed(h.nm, vitalsMsg(undefined, 80, { x: 50, y: 5, z: 50 }, 1500));
    expect(player.health).toBe(80);
    // The pre-damage copy overtakes its fresher successor on a lossy lane:
    // adopting it would resurrect 20hp the server already spent.
    feed(h.nm, vitalsMsg(undefined, 100, { x: 50, y: 5, z: 50 }, 1000));
    expect(player.health).toBe(80);
  });

  it('a 30s+ regression is a new server epoch, not staleness', (): void => {
    const h = makeDeps();
    const player = h.player as { isDead: boolean; health: number };
    player.isDead = false;
    player.health = 100;
    feed(h.nm, vitalsMsg(undefined, 80, { x: 50, y: 5, z: 50 }, 60_000));
    expect(player.health).toBe(80);
    feed(h.nm, vitalsMsg(undefined, 55, { x: 50, y: 5, z: 50 }, 5000));
    expect(player.health).toBe(55);
  });

  it('echoes without a server stamp keep the legacy ungated path', (): void => {
    const h = makeDeps();
    const player = h.player as { isDead: boolean; health: number };
    player.isDead = false;
    player.health = 100;
    feed(h.nm, vitalsMsg(undefined, 80, { x: 50, y: 5, z: 50 }, 1000));
    expect(player.health).toBe(80);
    feed(h.nm, vitalsMsg(undefined, 95));
    expect(player.health).toBe(95);
  });
});
