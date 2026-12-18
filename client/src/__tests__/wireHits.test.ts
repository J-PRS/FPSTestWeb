/* oxlint-disable typescript/no-explicit-any -- test stubs are deliberately loosely typed */
/** Victim-side hit edges through the real dispatch: the lethal-echo
 *  zombie guard (a playerHit with health<=0 must NOT revive a predicted-
 *  dead seat - the kill wire owns the death) and the alive-proof revive
 *  (server says we live, un-die to its health). */
import * as THREE from 'three';
import { describe, it, expect, vi } from 'vitest';
import { makeDeps, feed } from './netHarness.js';
import type { ServerMessage } from '../../../shared/protocol.js';

vi.mock('../game/sfx.js', () => ({ sfx: new Proxy({}, { get: (): () => void => (): void => { return; } }) }));
vi.mock('../player/PlayerModel.js', () => ({ PlayerModel: class { readonly stub = true; } }));

function hitMsg(health: number, seq?: number): ServerMessage {
  return {
    type: 'playerHit', shooterId: 'BOT-X', targetId: 'tester-local',
    damage: 35, health, armor: 0, seq,
  } as unknown as ServerMessage;
}

describe('victim-side hit edges (wire level)', (): void => {
  it('a non-lethal hit on a predicted-dead seat revives to server health', (): void => {
    const h = makeDeps();
    const player = h.player as { isDead: boolean; health: number };
    player.isDead = true;
    player.health = 0;
    feed(h.nm, hitMsg(40));
    expect(player.isDead).toBe(false);
    expect(player.health).toBe(40);
  });

  it('a lethal-edge hit does NOT revive - the kill wire owns the death', (): void => {
    const h = makeDeps();
    const player = h.player as { isDead: boolean; health: number };
    player.isDead = true;
    player.health = 0;
    feed(h.nm, hitMsg(0));
    // The zombie guard: reviving into a 0hp body would un-brick the seat
    // one tick before the kill wire re-kills it - a visible corpse flash.
    expect(player.isDead).toBe(true);
  });

  it('a hit on a wire-confirmed corpse never revives', (): void => {
    const h = makeDeps();
    const player = h.player as unknown as { isDead: boolean; health: number; deadConfirmedByWire: boolean };
    player.isDead = true;
    player.health = 0;
    player.deadConfirmedByWire = true;
    feed(h.nm, hitMsg(40));
    expect(player.isDead).toBe(true);
  });

  it('a shooter-dead rejection seats the corpse instead of reject-spamming', (): void => {
    const h = makeDeps();
    const player = h.player as { isDead: boolean };
    feed(h.nm, {
      type: 'shotRejected', reason: 'Shot: shooter dead', health: 0, shotId: 'sx-dead',
    } as unknown as ServerMessage);
    expect(player.isDead).toBe(true);
    expect(h.calls.hud).toContain('hide');
    expect(h.calls.hud).toContain('setDeathOverlay');
  });

  it('reordered hit copies still give feedback without resurrecting vitals', (): void => {
    const h = makeDeps();
    const player = h.player as { health: number };
    feed(h.nm, hitMsg(80, 5));
    expect(player.health).toBe(80);
    expect(h.calls.hud.filter((c): boolean => c === 'showDamage')).toHaveLength(1);
    feed(h.nm, hitMsg(90, 3));
    expect(h.calls.hud.filter((c): boolean => c === 'showDamage')).toHaveLength(2);
    expect(player.health).toBe(80); // feedback yes, stale fast-path vitals no
    feed(h.nm, hitMsg(90, 3));
    expect(h.calls.hud.filter((c): boolean => c === 'showDamage')).toHaveLength(2); // exact dupes still dedupe
  });

  it('late hits cannot resurrect shielded health or a predicted-dead seat', (): void => {
    const h = makeDeps();
    const player = h.player as { health: number; isDead: boolean; isShielded: boolean };
    player.isShielded = true;
    feed(h.nm, hitMsg(80, 5));
    expect(player.health).toBe(80);
    feed(h.nm, hitMsg(90, 3));
    expect(player.health).toBe(80);

    player.isShielded = false;
    player.isDead = true;
    feed(h.nm, hitMsg(90, 4));
    expect(player.isDead).toBe(true);
    expect(player.health).toBe(80);
  });

  it('late remote hits cannot unkill a roster corpse', (): void => {
    const h = makeDeps();
    h.nm.upsertRemotePlayer('BOT-V', { id: 'BOT-V' } as never);
    const row = h.nm.getPlayers().get('BOT-V')!;
    const remoteHit = (health: number, seq: number): ServerMessage => ({
      type: 'playerHit', shooterId: 'BOT-X', targetId: 'BOT-V', damage: 35, health, armor: 0, seq,
    }) as unknown as ServerMessage;
    row.isDead = true;
    row.health = 0;
    feed(h.nm, remoteHit(40, 5));
    expect(row.isDead).toBe(false); // fresh hits remain the lost-respawn alive proof
    expect(row.health).toBe(40);
    row.isDead = true;
    row.health = 0;
    feed(h.nm, remoteHit(90, 3));
    expect(row.isDead).toBe(true); // reordered history is feedback, not present-tense life proof
    expect(row.health).toBe(0);
  });
});

/** Victimhit probe corpse-ring coverage: a bot shell that detonates on
 *  the victim is REAPED before the hit edge processes (destroy edge
 *  lands first) - the probe must still measure the shell's last
 *  on-screen position via the corpse ring, not report noshell. */
describe('victimhit corpse measurement (wire level)', (): void => {
  it('measures the shell corpse when the destroy edge beats the hit edge', async (): Promise<void> => {
    const h = makeDeps();
    const { victimHitProx } = await import('../game/parity.js');
    victimHitProx.length = 0;
    // Bot shell spawns near the player and dies there (the hit case).
    // The shotId echoes on both edges exactly as the real wire carries
    // them (worldModel: spawn echo + playerHit echo) - without it the
    // probe correctly reports -3, the no-attribution-chain sentinel.
    feed(h.nm, {
      type: 'projectileCreated', projectileId: 'sp-55', ownerId: 'BOT-X',
      position: { x: 0.5, y: 5.5, z: 0.5 }, velocity: { x: 0, y: -10, z: 0 },
      weaponType: 0, age: 0.2, shotId: 'pull-55',
    } as unknown as ServerMessage);
    // Seed the visual lag the production probe convicted: birth/keyframe
    // blending can leave the rendered shell meters off its logical arc.
    // A body-contact gone edge must not preserve that gap into the damage
    // feedback frame.
    const shell = h.world.projectiles.find((p: any): boolean => p.shotId === 'pull-55') as any;
    expect(shell).toBeDefined();
    shell.renderOffset.set(4, 0, 0);
    shell.rendered.copy(shell.pos).add(shell.renderOffset);
    // Destroy edge first (the hitting case): replica reaped + corpsed.
    feed(h.nm, {
      type: 'projectileDestroyed', projectileId: 'sp-55',
      position: { x: 0.5, y: 5, z: 0.5 }, age: 0.4, hit: true,
    } as unknown as ServerMessage);
    // Hit edge second: the probe must measure ~1m (shell corpse at the
    // player), not -1/noshell.
    feed(h.nm, {
      type: 'playerHit', shooterId: 'BOT-X', targetId: 'tester-local',
      damage: 35, health: 65, armor: 0, shotId: 'pull-55',
    } as unknown as ServerMessage);
    const row = victimHitProx[victimHitProx.length - 1];
    expect(row).toBeDefined();
    expect(row.d).toBeGreaterThanOrEqual(0);
    expect(row.d).toBeLessThan(3);
    expect(row.sc).toContain('ro0.0');
  });

  it('exact-miss victimhit warnings wait for the delayed terminal corpse', async (): Promise<void> => {
    const h = makeDeps();
    const { victimHitProx } = await import('../game/parity.js');
    victimHitProx.length = 0;
    const shooterPos = new THREE.Vector3(20, 5, 0);
    h.world.remotePlayers.set('BOT-X', {
      pos: shooterPos, position: shooterPos, velocity: new THREE.Vector3(), wirePosition: shooterPos.clone(),
      lastUpdateTime: Date.now(), viewLagMs: 0, renderDelayMs: 0, isDead: false,
    } as never);
    // Hit first, spawn+destroy second: independent lanes can present the
    // exact shell as missing for a beat. The warn must use the same retry
    // scan as the census instead of convicting the transient exact-miss.
    feed(h.nm, {
      type: 'playerHit', shooterId: 'BOT-X', targetId: 'tester-local',
      damage: 35, health: 65, armor: 0, shotId: 'pull-60',
    } as unknown as ServerMessage);
    expect(h.calls.log.some((line): boolean => line.includes('victimhit-big'))).toBe(false);
    feed(h.nm, {
      type: 'projectileCreated', projectileId: 'sp-60', ownerId: 'BOT-X',
      position: { x: 0.5, y: 5.5, z: 0.5 }, velocity: { x: 0, y: -10, z: 0 },
      weaponType: 0, age: 0.2, shotId: 'pull-60',
    } as unknown as ServerMessage);
    feed(h.nm, {
      type: 'projectileDestroyed', projectileId: 'sp-60',
      position: { x: 0.5, y: 5, z: 0.5 }, age: 0.4, hit: true,
    } as unknown as ServerMessage);
    await new Promise((resolve): void => { setTimeout(resolve, 170); });
    expect(h.calls.log.some((line): boolean => line.includes('victimhit-big'))).toBe(false);
    expect(victimHitProx[victimHitProx.length - 1]?.d).toBeLessThan(3);
  });

  it('detonations truth-snap while planted corpses keep continuity', async (): Promise<void> => {
    const h = makeDeps();
    const spawn = async (id: string, shot: string): Promise<any> => {
      feed(h.nm, {
        type: 'projectileCreated', projectileId: id, ownerId: 'BOT-X',
        position: { x: 0.5, y: 5.5, z: 0.5 }, velocity: { x: 0, y: -10, z: 0 },
        weaponType: 0, age: 0.2, shotId: shot,
      } as unknown as ServerMessage);
      const shell = h.world.projectiles.find((p: any): boolean => p.shotId === shot) as any;
      shell.renderOffset.set(4, 0, 0);
      shell.rendered.copy(shell.pos).add(shell.renderOffset);
      return shell;
    };
    const boom = await spawn('sp-56', 'pull-56');
    feed(h.nm, { type: 'projectileDestroyed', projectileId: 'sp-56', position: { x: 0.5, y: 5, z: 0.5 }, age: 0.4 } as unknown as ServerMessage);
    expect(boom.renderOffset.length()).toBe(0);
    const planted = await spawn('sp-57', 'pull-57');
    feed(h.nm, { type: 'projectileDestroyed', projectileId: 'sp-57', position: { x: 0.5, y: 5, z: 0.5 }, age: 0.4, planted: true } as unknown as ServerMessage);
    expect(planted.renderOffset.length()).toBeGreaterThan(0);
  });
});
