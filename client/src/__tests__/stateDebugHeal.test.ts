import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {wireStateDebug, type StateDebugContext} from '../core/stateDebug.js';
import { NetworkManager } from '../networking/NetworkManager.js';
import type { RemotePlayer } from '../entities/RemotePlayer.js';
import type { Player } from '../entities/Player.js';
import type { SnapshotPlayer, ServerMessage } from '../../../shared/protocol.js';
import { computeWireStateHash, replicaHash } from '../../../shared/stateHash.js';
import { WORLD_MODEL } from '../../../shared/worldModel.js';
import { STATUS } from '../../../shared/status.js';

// The snapshot-heal path inside wireStateDebug is the roster's last-line
// recovery: hash mismatch → snapshot request → membership/health/liveness
// heal from server truth. Unpinned until now - a regression here degrades
// to "warns forever" instead of converging.

const log = { debug: (): void => { return; }, info: (): void => { return; }, warn: vi.fn(), error: (): void => { return; } };

function mkPlayer(): Player {
  return {
    health: 100, isDead: false,
    pos: { set: vi.fn() },
    resetLifeState: vi.fn(function (this: { isDead: boolean }): void { this.isDead = false; }),
    syncMovement: vi.fn(),
    markTeleport: vi.fn(),
  } as unknown as Player;
}

function mk(): { nm: NetworkManager; ctx: StateDebugContext; remotePlayers: Map<string, RemotePlayer>; player: Player; hud: { hide: ReturnType<typeof vi.fn>; show: ReturnType<typeof vi.fn>; setDeathOverlay: ReturnType<typeof vi.fn> }; } {
  const nm = new NetworkManager();
  const remotePlayers = new Map<string, RemotePlayer>();
  const player = mkPlayer();
  const hud = { hide: vi.fn(), show: vi.fn(), setDeathOverlay: vi.fn() };
  const ctx: StateDebugContext = {
    networkManager: nm,
    hud,
    getPlayer: (): Player => player,
    remotePlayers: remotePlayers as StateDebugContext['remotePlayers'],
    projectiles: [],
    getLastSentPos: (): { x: number; y: number; z: number; } => ({ x: 0, y: 0, z: 0 }),
    world: { mode: 'test' },
    logger: log as unknown as StateDebugContext['logger'],
  };
  wireStateDebug(ctx);
  return { nm, ctx, remotePlayers, player, hud };
}

function hashMsg(tick: number, playerCount: number, timestamp: number, hashV3?: string, replica?: Extract<ServerMessage, { type: 'stateHash' }>['replica']): Extract<ServerMessage, { type: 'stateHash' }> {
  return { type: 'stateHash', hash: 'zz', tick, playerCount, timestamp, hashV3, replica };
}

// A mismatch forces sendSnapshotRequest; reply via the onSnapshot hook.
function snap(id: string, position: { x: number; y: number; z: number }, health: number, isDead: boolean): SnapshotPlayer {
  return { id, internalId: 0, position, rotation: 0, velocity: { x: 0, y: 0, z: 0 }, health, isDead, kills: 0, deaths: 0 } as unknown as SnapshotPlayer;
}

function driveSnapshot(ctx: StateDebugContext, serverPlayers: SnapshotPlayer[]): void {
  const nm = ctx.networkManager;
  let requested = false;
  const origSend = nm.sendSnapshotRequest.bind(nm);
  nm.sendSnapshotRequest = (): void => { requested = true; origSend(); };
  // One mismatch can be an edge in flight; the second consecutive check
  // is the persistent replication failure that earns the snapshot.
  nm.onStateHash?.(hashMsg(1, serverPlayers.length + 1, Date.now(), 'zz'));
  nm.onStateHash?.(hashMsg(2, serverPlayers.length + 1, Date.now(), 'zz'));
  expect(requested).toBe(true);
  nm.onSnapshot?.(serverPlayers, Date.now());
}

function localOnlyHash(ctx: StateDebugContext): string {
  return computeWireStateHash(new Map([[ctx.networkManager.getLocalPlayerId(), { x: 0, y: 0, z: 0, health: 100, isDead: false }]]));
}

describe('stateDebug admission hash scope', (): void => {
  beforeEach((): void => { vi.clearAllMocks(); });

  it('skips stale point-in-time hashes instead of healing against old truth', (): void => {
    const { nm } = mk();
    nm.serverNowMs = (): number => 10_000;
    let requested = false;
    nm.sendSnapshotRequest = (): void => { requested = true; };
    nm.onStateHash?.(hashMsg(1, 2, 8000, 'zz'));
    expect(requested).toBe(false);
    nm.onStateHash?.(hashMsg(1, 2, 9500, 'zz'));
    expect(requested).toBe(false);
    nm.onStateHash?.(hashMsg(2, 2, 9500, 'zz'));
    expect(requested).toBe(true);
  });

  it('skips hashes causally contaminated by newer health events', (): void => {
    const { nm } = mk();
    nm.serverNowMs = (): number => 10_000;
    let requested = false;
    nm.sendSnapshotRequest = (): void => { requested = true; };
    nm.recentEvents = (): readonly { type: string; t: number; detail: string; serverMs?: number }[] => [{ type: 'playerHit', t: 9900, detail: 'hit', serverMs: 100 }];
    nm.onStateHash?.(hashMsg(2, 2, 9500, 'zz'));
    expect(requested).toBe(false);
    nm.recentEvents = (): readonly { type: string; t: number; detail: string; serverMs?: number }[] => [{ type: 'playerHit', t: 9900, detail: 'hit', serverMs: 50 }];
    nm.onStateHash?.(hashMsg(2, 2, 9500, 'zz'));
    expect(requested).toBe(false);
    nm.onStateHash?.(hashMsg(3, 2, 9500, 'zz'));
    expect(requested).toBe(true);
  });

  it('skips hashes causally contaminated by a newer vitals liveness echo', (): void => {
    const { ctx, nm } = mk();
    ctx.localVitalsMs = (): number => 100;
    nm.serverNowMs = (): number => 10_000;
    let requested = false;
    nm.sendSnapshotRequest = (): void => { requested = true; };
    nm.onStateHash?.(hashMsg(2, 2, 9500, 'zz'));
    expect(requested).toBe(false);
    ctx.localVitalsMs = (): number => 50;
    nm.onStateHash?.(hashMsg(2, 2, 9500, 'zz'));
    nm.onStateHash?.(hashMsg(3, 2, 9500, 'zz'));
    expect(requested).toBe(true);
  });

  it('legacy hashes without hashV3 do not convict the rolling-deploy client', (): void => {
    const { nm } = mk();
    let requested = false;
    nm.sendSnapshotRequest = (): void => { requested = true; };
    nm.onStateHash?.(hashMsg(1, 2, Date.now()));
    expect(requested).toBe(false);
  });

  it('unadmitted local seats are omitted from the player hash', (): void => {
    const { ctx, nm } = mk();
    ctx.localAdmitted = (): boolean => false;
    let requested = false;
    nm.sendSnapshotRequest = (): void => { requested = true; };
    nm.onStateHash?.(hashMsg(1, 0, Date.now(), computeWireStateHash(new Map())));
    expect(requested).toBe(false);
  });

  it('young admission membership gaps stay transient instead of desync warnings', (): void => {
    const { ctx, nm } = mk();
    ctx.localAdmitted = (): boolean => true;
    driveSnapshot(ctx, []);
    const desyncs = log.warn.mock.calls.filter((c) => String(c[0]).includes('DESYNC DETECTED'));
    expect(desyncs).toHaveLength(0);
    expect(nm.getLocalPlayerId()).toBeTruthy();
  });

  it('cloaked local and remote seats stay outside the global player hash', (): void => {
    const { ctx, nm, player } = mk();
    ctx.localAdmitted = (): boolean => true;
    nm.upsertRemotePlayer('cloaked-remote', { position: { x: 4, y: 5, z: 6 }, health: 100, isDead: false, status: STATUS.CLOAK });
    let requested = false;
    nm.sendSnapshotRequest = (): void => { requested = true; };
    nm.onStateHash?.(hashMsg(1, 2, Date.now(), localOnlyHash(ctx)));
    expect(requested).toBe(false);

    (player as unknown as { isCloaked: boolean }).isCloaked = true;
    nm.onStateHash?.(hashMsg(1, 2, Date.now(), computeWireStateHash(new Map())));
    expect(requested).toBe(false);
  });
});

describe('stateDebug snapshot heal', (): void => {
  beforeEach((): void => { vi.clearAllMocks(); });
  afterEach((): void => { vi.useRealTimers(); });

  it('a player the server has but the client lacks gets roster-seeded', (): void => {
    const { nm, ctx } = mk();
    driveSnapshot(ctx, [snap('ghost-1', { x: 1, y: 2, z: 3 }, 80, false)]);
    const p = nm.getPlayers().get('ghost-1');
    expect(p, 'missing member must be upserted from snapshot').toBeTruthy();
    expect(p!.health).toBe(80);
  });

  it('a roster member the server dropped gets remoteDelete-d', (): void => {
    const { nm, ctx, remotePlayers } = mk();
    nm.upsertRemotePlayer('stale-1', { position: { x: 0, y: 0, z: 0 }, health: 100, isDead: false });
    remotePlayers.set('stale-1', {} as RemotePlayer);
    let removed: string | null = null;
    (remotePlayers as StateDebugContext['remotePlayers']).remove = (id): true => { removed = id; return true; };
    driveSnapshot(ctx, []);
    expect(nm.getPlayers().has('stale-1'), 'stale member must be retired').toBe(false);
    expect(removed).toBe('stale-1');
  });

  it('health diverges beyond tolerance → healRemoteHealth lands', (): void => {
    const { nm, ctx } = mk();
    nm.upsertRemotePlayer('p1', { position: { x: 0, y: 0, z: 0 }, health: 100, isDead: false });
    driveSnapshot(ctx, [snap('p1', { x: 0, y: 0, z: 0 }, 40, false)]);
    expect(nm.getPlayers().get('p1')!.health).toBe(40);
  });

  it('liveness flip mirrors into the entity', (): void => {
    const { nm, ctx, remotePlayers } = mk();
    nm.upsertRemotePlayer('p1', { position: { x: 0, y: 0, z: 0 }, health: 100, isDead: false });
    const rp = { respawn: vi.fn(), playDeath: vi.fn() } as unknown as RemotePlayer;
    remotePlayers.set('p1', rp);
    driveSnapshot(ctx, [snap('p1', { x: 0, y: 0, z: 0 }, 0, true)]);
    expect(nm.getPlayers().get('p1')!.isDead).toBe(true);
    expect(rp.playDeath, 'dead flip must mirror to the entity').toHaveBeenCalled();
  });

  it('matching-ish snapshot still heals but warns only on real diffs', (): void => {
    const { nm, ctx } = mk();
    nm.upsertRemotePlayer('p1', { position: { x: 0, y: 0, z: 0 }, health: 99, isDead: false });
    driveSnapshot(ctx, [
      snap(nm.getLocalPlayerId(), { x: 0, y: 0, z: 0 }, 100, false),
      snap('p1', { x: 0, y: 0, z: 0 }, 99, false),
    ]);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('local seat dead-but-server-alive revives like a respawn edge (respawn edge lost across flap)', (): void => {
    vi.useFakeTimers();
    const { ctx, player, hud, nm } = mk();
    player.isDead = true;
    nm.lastHealthEventAt = 0; // no recent edge traffic - the flap was seconds ago
    const localId = nm.getLocalPlayerId();
    driveSnapshot(ctx, [snap(localId, { x: 50, y: 5, z: 50 }, 100, false)]); // stamps firstSeenAt
    vi.advanceTimersByTime(6500); // past the 1500ms young-id grace AND the 5000ms snapshot cooldown
    driveSnapshot(ctx, [snap(localId, { x: 50, y: 5, z: 50 }, 100, false)]);
    expect(player.resetLifeState, 'revive must mirror the respawn edge per-life reset').toHaveBeenCalled();
    expect(player.isDead).toBe(false);
    expect(player.pos.set, 'server truth has the body at the respawn point, not the corpse').toHaveBeenCalledWith(50, 5, 50);
    expect(player.markTeleport).toHaveBeenCalled();
    expect(hud.show).toHaveBeenCalled();
    expect(hud.setDeathOverlay).toHaveBeenCalledWith(false);
  });

  it('local seat alive-but-server-dead latches dead (kill edge lost across flap)', (): void => {
    const { ctx, player, hud, nm } = mk();
    player.isDead = false;
    const localId = nm.getLocalPlayerId();
    vi.useFakeTimers();
    driveSnapshot(ctx, [snap(localId, { x: 0, y: 0, z: 0 }, 0, true)]);
    vi.advanceTimersByTime(6500);
    driveSnapshot(ctx, [snap(localId, { x: 0, y: 0, z: 0 }, 0, true)]);
    expect(player.isDead).toBe(true);
    expect(player.health).toBe(0);
    expect(hud.hide).toHaveBeenCalled();
    expect(hud.setDeathOverlay).toHaveBeenCalledWith(true);
  });

  it('revive yields to a fresh health edge - lane reordering settles next probe', (): void => {
    vi.useFakeTimers();
    const { ctx, player, nm } = mk();
    player.isDead = true;
    nm.lastHealthEventAt = Date.now(); // edge traffic inside the freshness window
    const localId = nm.getLocalPlayerId();
    driveSnapshot(ctx, [snap(localId, { x: 50, y: 5, z: 50 }, 100, false)]);
    vi.advanceTimersByTime(6500);
    nm.lastHealthEventAt = Date.now(); // re-stamp AFTER the clock jump - still fresh
    driveSnapshot(ctx, [snap(localId, { x: 50, y: 5, z: 50 }, 100, false)]);
    expect(player.resetLifeState, 'a fresh edge must win this cycle').not.toHaveBeenCalled();
    expect(player.isDead).toBe(true);
  });

  it('starvation escalation: hits on the diverged body cannot renew the gate forever', (): void => {
    // 2026-12-14 deadlock: server alive / client dead, bots keep shooting
    // the invisible standing body, every hit re-stamps lastHealthEventAt,
    // the freshness window never opens - the user could not respawn for
    // ~30s. The first suppressed probe is the reorder grace; the next
    // probe in the same diverged state must heal regardless of freshness.
    vi.useFakeTimers();
    const { ctx, player, nm } = mk();
    player.isDead = true;
    const localId = nm.getLocalPlayerId();
    nm.lastHealthEventAt = Date.now(); // hit traffic on the diverged body
    driveSnapshot(ctx, [snap(localId, { x: 50, y: 5, z: 50 }, 100, false)]); // probe 1: suppressed (grace)
    vi.advanceTimersByTime(6500);
    nm.lastHealthEventAt = Date.now(); // hits keep landing - the starvation stamp
    driveSnapshot(ctx, [snap(localId, { x: 50, y: 5, z: 50 }, 100, false)]); // probe 2: must force-heal
    expect(player.resetLifeState, 'starved gate must escalate, not starve forever').toHaveBeenCalled();
    expect(player.isDead).toBe(false);
    expect(player.pos.set).toHaveBeenCalledWith(50, 5, 50);
  });

  it('pickup rest-position hash diffs self-heal from server truth', (): void => {
    const { nm, ctx } = mk();
    const serverPos = { x: 10, y: 2, z: 3 };
    const nug = {
      atRest: true,
      vel: { x: 0, y: 0, z: 0 },
      pos: { x: 8, y: 2, z: 3 },
      serverRest(p: { x: number; y: number; z: number }): void { this.pos = { x: p.x, y: p.y, z: p.z }; this.atRest = true; },
    };
    (ctx.world as { netPickups?: Map<number, { kind: string; nugget: unknown }> }).netPickups = new Map([[7, { kind: 'gem', nugget: nug }]]);
    const serverRows = new Map([[7, { kind: 'gem', pos: serverPos }]]);
    const hash = replicaHash(WORLD_MODEL.pickup!, serverRows);
    nm.onStateHash?.(hashMsg(1, 0, Date.now(), undefined, { pickup: { hash, fields: [[7, 'gem', serverPos]] } }));
    expect(nug.pos).toEqual(serverPos);
  });
});
