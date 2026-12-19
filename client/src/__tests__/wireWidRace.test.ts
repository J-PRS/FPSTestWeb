/* oxlint-disable typescript/no-explicit-any -- test host is a deliberate wire seam stub */
import { describe, expect, it } from 'vitest';
import { WireIn } from '../networking/wireIn.js';
import { encodeBatch, encodeHit, decodeHit, encodeKill, decodeKill, encodeKnock, decodeKnock, encodeProjBounce, encodeProjGone, encodeProjSpawn, encodeTickFrame, encodeTickPlayerV4, encodeWireJson, tickEncodeScratch, v4Last, WIRE_TICK_V5 } from '../../../shared/wire.js';
import { PROTOCOL_VERSION, type ServerMessage } from '../../../shared/protocol.js';

function makeWire(): { wire: WireIn; kills: any[][]; created: any[][]; destroyed: any[][]; hits: any[][]; teleports: any[][]; respawns: any[][]; updates: any[][]; knocks: any[][]; bounces: any[][] } {
  const kills: any[][] = [];
  const knocks: any[][] = [];
  const bounces: any[][] = [];
  const created: any[][] = [];
  const destroyed: any[][] = [];
  const hits: any[][] = [];
  const teleports: any[][] = [];
  const respawns: any[][] = [];
  const updates: any[][] = [];
  const host = {
    noteRx(): void { return; },
    tickArrived(): void { return; },
    resetJsonLaneCounter(): void { return; },
    acceptSessionToken(): void { return; },
    dropClaims(): void { return; },
    clearResyncQuiet(): void { return; },
    remoteReset(): void { return; },
    replayFireIntents(): void { return; },
    sendHeldWeapon(): void { return; },
    joinHeld(): undefined { return undefined; },
    reseat(): void { return; },
    onGameState(): void { return; },
    getLocalPlayerId(): string { return 'local'; },
    confirmClaimHit(): void { return; },
    patchRemotePlayer(): void { return; },
    upsertRemotePlayer(): void { return; },
    onPlayerKill: (...args: any[]): void => { kills.push(args); },
    onProjectileCreated: (...args: any[]): void => { created.push(args); },
    onProjectileDestroyed: (...args: any[]): void => { destroyed.push(args); },
    onPlayerHit: (...args: any[]): void => { hits.push(args); },
    onRemoteTeleport: (...args: any[]): void => { teleports.push(args); },
    onPlayerRespawn: (...args: any[]): void => { respawns.push(args); },
    onPlayerUpdate: (...args: any[]): void => { updates.push(args); },
    onKnockback: (...args: any[]): void => { knocks.push(args); },
    onProjectileBounced: (...args: any[]): void => { bounces.push(args); },
  };
  return { wire: new WireIn(host as never), kills, created, destroyed, hits, teleports, respawns, updates, knocks, bounces };
}

function gameState(roomEpoch = 1, wireIds: Record<number, string> = { 7: 'shooter', 9: 'target' }): ServerMessage {
  return {
    type: 'gameState', players: [], room: 'headhunt-1', bootId: 10, roomEpoch,
    protocolVersion: PROTOCOL_VERSION, wireIds,
    localPlayerState: { position: { x: 0, y: 0, z: 0 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 }, health: 100, armor: 0, isDead: false },
  } as unknown as ServerMessage;
}

describe('wire-id event/gameState race', (): void => {
  it('holds a pre-seed kill until the first same-epoch gameState mints its ids', (): void => {
    const { wire, kills } = makeWire();
    wire.binary(encodeKill({ shooterWid: 7, targetWid: 9, weapon: 1 }));
    expect(kills).toHaveLength(0);
    wire.message(gameState());
    expect(kills).toHaveLength(1);
    expect(kills[0][0]).toBe('shooter');
    expect(kills[0][1]).toBe('target');
  });

  it('drops unresolved events across a room-epoch remint instead of resolving old wids', (): void => {
    const { wire, kills } = makeWire();
    wire.message(gameState(1));
    wire.binary(encodeKill({ shooterWid: 7, targetWid: 9, weapon: 1 }));
    expect(kills).toHaveLength(1); // control: the same event resolves while the epoch is live
    wire.binary(encodeKill({ shooterWid: 8, targetWid: 9, weapon: 1 }));
    wire.message(gameState(2, { 7: 'shooter', 8: 'new-owner', 9: 'target' }));
    expect(kills).toHaveLength(1);
  });

  it('never early-drops reliable JSON edges hidden inside binary batches', (): void => {
    const { wire, kills } = makeWire();
    wire.armEarlyQueue();
    const edge = encodeBatch([encodeWireJson(JSON.stringify({ type: 'playerKill', shooterId: 'shooter', targetId: 'target', weapon: 1 }))]);
    wire.binary(edge);
    const filler = encodeProjSpawn({ projId: 11, ownerWireId: 7, weaponType: 5, pellet: 0, age: 0.1, t: 999, position: { x: 1, y: 2, z: 3 }, velocity: { x: 4, y: 5, z: 6 }, shotId: 'shot1' });
    for (let i = 0; i < 530; i += 1) {wire.binary(filler);}
    wire.markReady();
    expect(kills).toHaveLength(1);
    expect(kills[0][0]).toBe('shooter');
    expect(kills[0][1]).toBe('target');
  });

  it('suppresses a pre-death spawn that loses the unordered volatile race to its gone edge', (): void => {
    const { wire, created, destroyed } = makeWire();
    wire.message(gameState(1));
    wire.binary(encodeProjGone({ projId: 11, age: 0.6, position: { x: 3, y: 4, z: 5 }, shotId: 'shot1' }));
    expect(destroyed).toHaveLength(1);
    wire.binary(encodeProjSpawn({ projId: 11, ownerWireId: 7, weaponType: 5, pellet: 0, age: 0.1, t: 999, position: { x: 1, y: 2, z: 3 }, velocity: { x: 4, y: 5, z: 6 }, shotId: 'shot1' }));
    expect(created).toHaveLength(0);
  });

  it('keeps a wid-parked spawn suppressed when its terminal edge lands before the roster', (): void => {
    const { wire, created } = makeWire();
    wire.binary(encodeProjSpawn({ projId: 12, ownerWireId: 7, weaponType: 5, pellet: 0, age: 0.1, t: 999, position: { x: 1, y: 2, z: 3 }, velocity: { x: 4, y: 5, z: 6 }, shotId: 'shot1' }));
    wire.binary(encodeProjGone({ projId: 12, age: 0.6, position: { x: 3, y: 4, z: 5 }, shotId: 'shot1' }));
    wire.message(gameState(1));
    expect(created).toHaveLength(0);
  });

  it('dedupes exact redundant spawn relays without suppressing a fresh replay stamp', (): void => {
    const { wire, created } = makeWire();
    wire.message(gameState(1));
    const edge = encodeProjSpawn({ projId: 11, ownerWireId: 7, weaponType: 5, pellet: 0, age: 0.1, t: 999, position: { x: 1, y: 2, z: 3 }, velocity: { x: 4, y: 5, z: 6 }, shotId: 'shot1' });
    wire.binary(edge);
    wire.binary(edge);
    expect(created).toHaveLength(1);
    wire.binary(encodeProjSpawn({ projId: 11, ownerWireId: 7, weaponType: 5, pellet: 0, age: 0.2, t: 1001, position: { x: 1, y: 2, z: 3 }, velocity: { x: 4, y: 5, z: 6 }, shotId: 'shot1' }));
    expect(created).toHaveLength(2);
  });

  it('suppresses keyframes that lose the unordered race to a terminal gone edge', (): void => {
    const { wire, bounces } = makeWire();
    wire.binary(encodeProjGone({ projId: 11, age: 0.2, position: { x: 1, y: 2, z: 3 }, shotId: 'shot1' }));
    wire.binary(encodeProjBounce({ projId: 11, age: 0.19, t: 1000, position: { x: 1, y: 2, z: 3 }, velocity: { x: 4, y: 5, z: 6 } }));
    expect(bounces).toHaveLength(0);
    wire.binary(encodeProjBounce({ projId: 12, age: 0.19, t: 1000, position: { x: 1, y: 2, z: 3 }, velocity: { x: 4, y: 5, z: 6 } }));
    expect(bounces).toHaveLength(1);
  });

  it('dedupes redundant terminal gone relays and clears lifecycle dedupe on reconnect', (): void => {
    const { wire, destroyed } = makeWire();
    const edge = encodeProjGone({ projId: 11, age: 0.2, position: { x: 1, y: 2, z: 3 }, shotId: 'shot1' });
    wire.binary(edge);
    wire.binary(edge);
    expect(destroyed).toHaveLength(1);
    wire.resetForReconnect();
    wire.binary(edge);
    expect(destroyed).toHaveLength(2);
  });

  it('carries swept terminal contact fractions through the gone callback', (): void => {
    const { wire, destroyed } = makeWire();
    wire.binary(encodeProjGone({ projId: 11, age: 0.2, position: { x: 1, y: 2, z: 3 }, shotId: 'shot1', hit: true, contactT: 0.375, contactBackMs: 87.5 }));
    expect(destroyed).toHaveLength(1);
    expect(destroyed[0]?.[6]).toBe(true);
    expect(destroyed[0]?.[7]).toBeCloseTo(0.375);
    expect(destroyed[0]?.[8]).toBeCloseTo(87.5);
  });

});

describe('wire lifecycle ordering', (): void => {
  it('dedupes exact redundant teleport copies by reliable ev', (): void => {
    const { wire, teleports } = makeWire();
    const edge = {
      type: 'teleport', playerId: 'target', ev: 44,
      position: { x: 10, y: 60, z: 2 }, velocity: { x: 0, y: 0, z: 0 },
    } as unknown as ServerMessage;
    const binEdge = encodeWireJson(JSON.stringify(edge));
    wire.binary(binEdge, undefined, 'dg');
    wire.binary(binEdge, undefined, 'dg');
    expect(teleports).toHaveLength(1);
    expect(wire.evWatermark).toBe(0); // volatile proof is not reliable replay progress
    wire.message(edge);
    expect(teleports).toHaveLength(1);
    expect(wire.evWatermark).toBe(44);
    wire.message(Object.assign({}, edge, { ev: 45 }) as ServerMessage);
    expect(teleports).toHaveLength(2);
    wire.resetForReconnect();
    wire.message(edge);
    expect(teleports).toHaveLength(3);
  });

  it('dedupes respawn copies in the same per-player reseat order as teleports', (): void => {
    const { wire, teleports, respawns } = makeWire();
    const respawn = {
      type: 'playerRespawn', playerId: 'target', internalId: 'target', ev: 50,
      position: { x: 20, y: 60, z: 2 }, rotation: { yaw: 0, pitch: 0 },
    } as unknown as ServerMessage;
    wire.message(respawn);
    wire.message(respawn);
    expect(respawns).toHaveLength(1);
    const olderTeleport = {
      type: 'teleport', playerId: 'target', ev: 49,
      position: { x: 10, y: 60, z: 2 }, velocity: { x: 0, y: 0, z: 0 },
    } as unknown as ServerMessage;
    wire.message(olderTeleport);
    expect(teleports).toHaveLength(0); // causally before the respawn already applied
  });

  it('drops pre-reseat tick records by server tick floor instead of dragging the body backward', (): void => {
    const { wire, updates } = makeWire();
    wire.message({
      type: 'playerRespawn', playerId: 'target', internalId: 'target', ev: 50, reseatMs: 5000,
      position: { x: 20, y: 60, z: 2 }, rotation: { yaw: 0, pitch: 0 },
    } as unknown as ServerMessage);
    const inner = wire as unknown as { applyTickPlayerUpdate(u: any, serverMs: number): void };
    const row = { playerId: 'target', position: { x: 1, y: 60, z: 2 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 } };
    inner.applyTickPlayerUpdate(row, 4950);
    expect(updates).toHaveLength(0);
    inner.applyTickPlayerUpdate(row, 5000);
    expect(updates).toHaveLength(1);
  });

});

describe('wire combat causal ordering', (): void => {
  it('hit server-tick metadata round-trips after the lane byte', (): void => {
    const h = decodeHit(encodeHit({ targetWid: 9, shooterWid: 7, damage: 20, health: 80, seq: 3, lane: 'body', serverMs: 5050, weapon: 12, br: 14 } as never));
    expect(h).toMatchObject({ targetWid: 9, shooterWid: 7, damage: 20, health: 80, seq: 3, lane: 'body', serverMs: 5050, weapon: 12, br: 14 });
    expect(decodeHit(encodeHit({ targetWid: 9, shooterWid: 7, damage: 6, health: 74, shotId: 'shotT', lane: 'topup' }))).toMatchObject({ shotId: 'shotT', lane: 'topup' });
    const k = decodeKill(encodeKill({ shooterWid: 7, targetWid: 9, weapon: 1, at: { x: 1, y: 2, z: 3 }, serverMs: 5050 }));
    expect(k).toMatchObject({ shooterWid: 7, targetWid: 9, weapon: 1, serverMs: 5050 });
    expect(decodeKnock(encodeKnock(9, { x: 1, y: 2, z: 3 }, 10, false, false, 5050))).toMatchObject({ wid: 9, force: 10, serverMs: 5050 });
  });

  it('carries hit causal stamps into the health-event ring', (): void => {
    const { wire, hits } = makeWire();
    wire.message(gameState());
    wire.binary(encodeHit({ targetWid: 9, shooterWid: 7, damage: 20, health: 80, seq: 1, lane: 'body', serverMs: 5050 }));
    expect(wire.recentEvents().at(-1)).toMatchObject({ type: 'playerHit', serverMs: 5050 });
    expect(hits[0]?.[9]).toBe(5050);
    expect(hits[0]?.[10]).toBe('body');
    wire.resetForReconnect();
    expect(wire.recentEvents()).toHaveLength(0);
  });

  it('carries lifecycle causal stamps into the state-event ring', (): void => {
    const { wire } = makeWire();
    wire.message({ type: 'playerLeft', playerId: 'target', serverMs: 5100 } as ServerMessage);
    expect(wire.recentEvents().at(-1)).toMatchObject({ type: 'playerLeft', serverMs: 5100 });
  });

  it('suppresses guaranteed pre-respawn hits without eating post-resseat hits', (): void => {
    const { wire, hits } = makeWire();
    wire.message(gameState(1));
    wire.message({
      type: 'playerRespawn', playerId: 'target', internalId: 'target', ev: 50, reseatMs: 5000,
      position: { x: 20, y: 60, z: 2 }, rotation: { yaw: 0, pitch: 0 },
    } as unknown as ServerMessage);
    wire.binary(encodeHit({ targetWid: 9, shooterWid: 7, damage: 20, health: 80, seq: 1, serverMs: 4900 }));
    expect(hits).toHaveLength(0);
    wire.binary(encodeHit({ targetWid: 9, shooterWid: 7, damage: 20, health: 80, seq: 2, serverMs: 5000 }));
    expect(hits).toHaveLength(1);
  });

  it('marks guaranteed pre-respawn kills so the fresh body is not gibbed again', (): void => {
    const { wire, kills } = makeWire();
    wire.message(gameState(1));
    wire.message({
      type: 'playerRespawn', playerId: 'target', internalId: 'target', ev: 50, reseatMs: 5000,
      position: { x: 20, y: 60, z: 2 }, rotation: { yaw: 0, pitch: 0 },
    } as unknown as ServerMessage);
    wire.binary(encodeKill({ shooterWid: 7, targetWid: 9, weapon: 1, serverMs: 4900 }));
    expect(kills).toHaveLength(1);
    expect(kills[0][2].preReseat).toBe(true);
    wire.binary(encodeKill({ shooterWid: 7, targetWid: 9, weapon: 1, serverMs: 5000 }));
    expect(kills).toHaveLength(2);
    expect(kills[1][2].preReseat).toBe(false);
  });

  it('suppresses guaranteed pre-respawn knockback impulses on the fresh body', (): void => {
    const { wire, knocks } = makeWire();
    wire.message(gameState(1));
    wire.message({
      type: 'playerRespawn', playerId: 'target', internalId: 'target', ev: 50, reseatMs: 5000,
      position: { x: 20, y: 60, z: 2 }, rotation: { yaw: 0, pitch: 0 },
    } as unknown as ServerMessage);
    wire.binary(encodeKnock(9, { x: 1, y: 2, z: 3 }, 10, false, false, 4900));
    expect(knocks).toHaveLength(0);
    wire.binary(encodeKnock(9, { x: 1, y: 2, z: 3 }, 10, false, false, 5000));
    expect(knocks).toHaveLength(1);
  });

  it('uses a tick-carried reseat floor to snap when the declared edge loses the volatile race', (): void => {
    const { wire, teleports, respawns, updates } = makeWire();
    wire.message(gameState(1));
    const row = { playerId: 'target', position: { x: 20, y: 60, z: 2 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 }, health: 100, isDead: false, ski: 0 };
    const rec = (force: boolean): Uint8Array => encodeTickPlayerV4(9, row, tickEncodeScratch(), v4Last(), force);
    wire.binary(encodeTickFrame(0, 100, 0, [rec(true)], WIRE_TICK_V5, { reseats: [{ wireId: 9, floorTick: 100 }] }));
    expect(teleports).toHaveLength(1);
    expect(updates).toHaveLength(1);
    wire.binary(encodeTickFrame(0, 101, 0, [rec(true)], WIRE_TICK_V5, { reseats: [{ wireId: 9, floorTick: 100 }] }));
    expect(teleports).toHaveLength(1);
    expect(updates).toHaveLength(2);
    wire.message({
      type: 'playerRespawn', playerId: 'target', internalId: 'target', ev: 50, reseatMs: 5000,
      position: { x: 20, y: 60, z: 2 }, rotation: { yaw: 0, pitch: 0 },
    } as unknown as ServerMessage);
    expect(respawns).toHaveLength(0);
    wire.message({
      type: 'playerRespawn', playerId: 'target', internalId: 'target', ev: 51, reseatMs: 6000,
      position: { x: 30, y: 60, z: 2 }, rotation: { yaw: 0, pitch: 0 },
    } as unknown as ServerMessage);
    expect(respawns).toHaveLength(1);
  });

  it('out-of-order hit copies remain feedback while exact copies dedupe', (): void => {
    const { wire, hits } = makeWire();
    wire.message(gameState(1));
    const hit3 = encodeHit({ targetWid: 9, shooterWid: 7, damage: 20, health: 60, seq: 3 });
    const hit2 = encodeHit({ targetWid: 9, shooterWid: 7, damage: 20, health: 80, seq: 2 });
    const hit1 = encodeHit({ targetWid: 9, shooterWid: 7, damage: 20, health: 100, seq: 1 });
    wire.binary(hit1);
    expect(hits).toHaveLength(1);
    wire.binary(hit3);
    expect(hits).toHaveLength(2);
    wire.binary(hit2);
    expect(hits).toHaveLength(3);
    wire.binary(hit3);
    expect(hits).toHaveLength(3);
  });
});
