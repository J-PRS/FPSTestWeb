// Inbound wire dispatch - the receive half of the wire seam.
//
// WireIn owns everything between "bytes/parsed frame arrive" and "world
// event fires": the handler table, the v3 wire-id roster + tick decode
// pool, and the per-room sequence watermarks (ev / tickSeq / hitSeq) that
// guard stale and re-delivered frames. What it does NOT own lives behind
// the host: NetworkManager keeps transport, the outbound claim/journal
// path, the remote-player roster store, and the onX event surface - the
// small host methods below are the whole back-channel.

import { ChildLogger } from '../core/Logger.js';
import { checkHit } from '../core/liveMonitor.js';
import {
  isWireFrame, decodeTickFrame, decodeBallAny, decodeProjSpawn, decodeProjGone, decodeProjBounce,
  WIRE_BALLSEG, WIRE_BALLBATCH, WIRE_PROJSPAWN, WIRE_PROJGONE, WIRE_PROJBOUNCE, WIRE_BATCH, WIRE_JSON, WIRE_HIT,
  WIRE_E_JUMP, WIRE_E_JET, WIRE_E_LANDED, WIRE_E_SHOT, WIRE_E_KNOCK, WIRE_KILL,
  decodeWireJson, decodeHit, decodeWidPos, decodeShotEv, decodeKnock, decodeKill, iterBatch, SERVER_TICK_MS,
  type TickDecodePool,
} from '../../../shared/wire.js';
import {type ServerMessage, type TickUpdatePlayer, PROTOCOL_VERSION} from '../../../shared/protocol.js';
import { WeaponType } from '../../../shared/weapons.js';
import { WORLD_MODEL, verbForType, checkPacket, rowPatch } from '../../../shared/worldModel.js';
import type { RemotePlayerState,NetworkManager } from './NetworkManager.js';
import { claim as netProbeClaim } from '../debug/netProbe.js';
import { parityProbes, hasPendingEcho, noteVictimDeath, noteVictimRespawn, noteShotWt, voidDamageEchoShot } from '../game/parity.js';
import { recWireIn, recHit } from '../core/telemetry.js';
import { markTruthSeated } from '../game/net/resync.js';

import { rejectCensus, dedupCensus, dropCensus } from './claimLedger.js';

import { urlParams } from '../core/params.js';

const logger = new ChildLogger('Wire');
type PlayerHitCallback = NonNullable<NetworkManager['onPlayerHit']>;
// serverMs/payment lane are part of the hit-edge runtime contract;
// NetworkManager's legacy callback type is being edited in another lane,
// so this seam widens locally instead of colliding with that file.
type PlayerHitWithEpoch = (...args: [...Parameters<PlayerHitCallback>, serverMs?: number, hitLane?: string, weapon?: number, br?: number]) => void;
type ProjectileDestroyedCallback = NonNullable<NetworkManager['onProjectileDestroyed']>;
// contactT rides terminal shell truth; same legacy-callback seam as hit epochs.
type ProjectileDestroyedWithContact = (...args: [...Parameters<ProjectileDestroyedCallback>, contactT?: number, contactBackMs?: number]) => void;
/** Ghost-delta tail stats - see handlePlayerHit. window-exposed for diagDump. */
const gdStats = { n: 0, sum: 0, max: 0, over2: 0, over4: 0 };
// window guard: net-layer unit tests import this module in a DOM-less bun
// process - the export is diagDump-only.
if (typeof window !== 'undefined') {
  (window as unknown as { __gdStats?: typeof gdStats }).__gdStats = gdStats;
}

/** Last gameState's server stamp - Alt+Q prints it next to deploy:. */
export const serverStamp = { version: '?', build: '?', url: '?' };

export class WireIn {
  /** v3 tick-frame roster: u16 -> playerId, fed by 'wireIds' events that
   *  always precede the first frame referencing them (same socket). */
  private readonly wireIds = new Map<number, string>();
  /** Decode slots reused every tick - upsert deep-fills roster vecs so
   *  rostered values never alias a slot (see decodeTickFrame pool docs). */
  private readonly tickPool: TickDecodePool = { slots: [], byId: new Map(), resolveId: (id): string | undefined => this.wireIds.get(id) };

  /** Reverse roster lookup - the drawn-ghost uplink names a remote by
   *  u16 (rosters are small enough that a scan beats a second map). */
  widOf(pid: string): number | undefined {
    for (const [wid, id] of this.wireIds) {if (id === pid) {return wid;}}
    return undefined;
  }

  private lastTickSeq = -1; // highest server tickSeq applied - stale frames drop
  private lastTickQuiet = -1; // cumulative quiet-counter byte from that frame
  /** Seqs counted as missed that a late (reordered) arrival can cancel -
   *  unordered lanes reorder constantly; without this every reorder reads
   *  as packet loss in the HUD + telemetry. */
  private readonly pendingMissed = new Set<number>();
  /** Seqs the drain coalescer intentionally shed (superseded frames) -
   *  skipped in gap accounting: nothing was lost, so they are not loss. */
  private readonly shedSeqs = new Set<number>();
  /** WorkerTransport coalescer shed these seqs deliberately. They never
   *  arrive, so without this note their seq holes would count as packet
   *  loss forever - the "39% loss" readings on a stalled main thread
   *  were mostly this artifact, not the network. */
  noteShedSeqs(seqs: number[]): void {
    for (const s of seqs) {this.shedSeqs.add(s);}
    if (this.shedSeqs.size > 512) {this.shedSeqs.clear();}
  }
  /** Misses canceled by a late arrival - nonzero = the tick lane is
   *  unordered (datagrams), ~0 = stream-2's ordered pump is carrying it. */
  reorderCancels = 0;
  /** ?dropticks=N test hook - see the tick-path comment below. */
  private static dropEvery = Number(urlParams.get('dropticks') ?? 0) || 0;
  private static dropCounter = 0;
  /** Last processed reliable `ev` seq - the host presents it as
   *  resumeSeq on a token-carrying join so the server replays only the
   *  missed frames. */
  private lastEv = 0;
  /** Highest reliable ev applied for a reseat per player. Volatile
   *  copies intentionally overtake the reliable lane; exact same-ev
   *  copies must never re-seat the body twice after it has moved on. */
  private readonly reseatEvs = new Map<string, number>();
  /** Server tick-ms floor under each declared reseat. A volatile position
   *  record generated before the reseat may arrive after it on another
   *  lane; without this causal floor it drags the body back to the corpse
   *  or pre-warp point after the client already applied the new truth. */
  private readonly reseatFloors = new Map<string, number>();
  /** Floors already reseated by either the declared edge or the first
   *  floor-carrying tick row. Prevents double-clearing the interp buffer
   *  when both path-diverse truths arrive in the other order. */
  private readonly reseatAppliedFloors = new Map<string, number>();
  /** Reconnect grace lets the server replay in-flight playerHit events -
   *  seq is per-room monotonic so a stale re-delivery can't double-apply.
   *  Reset on disconnect/gameState: a new room's seq restarts at 1, and a
   *  retained high watermark would silently drop every hit for the whole
   *  session - the "half my damage instances don't work" desync. */
  /** Exact-duplicate dedupe window for hit edges - see hitSeqGate. */
  private readonly hitSeqRing: number[] = [];
  private hitSeqMax = 0;
  /** True once a gameState carried localPlayerState - the demote signal
   *  is a LATER gameState without it (genuine spectators never set it). */
  private hadSeat = false;
  private demoted = false;

  /** Binary hits/kills that arrived before their wireIds minted - a
   *  journaled replay or a cross-stream gameState race can deliver the
   *  damage edge ahead of the roster seed, and a hit dropped here is a
   *  MISSING DAMAGE INSTANCE. Park them until the next 'wireIds' mint or
   *  same-epoch gameState resolves the ids; orphans past the staleness
   *  window drop with a warn. */
  private readonly pendingWidEvents: { at: number; hit?: NonNullable<ReturnType<typeof decodeHit>>; kill?: { shooterWid: number; targetWid: number; weapon?: number; streak?: number; air?: number; steal?: boolean; at?: { x: number; y: number; z: number }; serverMs?: number }; proj?: ReturnType<typeof decodeProjSpawn> }[] = [];
  /** False before this connection's first gameState. WT carries events
   *  and gameState on independent ordered lanes, so post-seed events can
   *  legitimately win the race to the client; expiring them before the
   *  seed lands manufactures orphan storms on join. */
  private wireRosterSeeded = false;
  private wireEpochKey: string | undefined;

  /** Ring of recent causal state events - read by the desync dump so a
   *  hash mismatch says WHICH event diverged, not just that one did. */
  private readonly recentHealthEvents: { type: string; t: number; detail: string; serverMs?: number }[] = [];
  private static readonly HEALTH_EVENT_TYPES = new Set(['playerHit', 'playerKill', 'playerRespawn', 'playerJoined', 'playerLeft', 'buff', 'heal']);

  constructor(private readonly h: NetworkManager) {}

  /** Reliable-side watermark for the join handshake's resumeSeq. */
  get evWatermark(): number { return this.lastEv; }

  /** Highest server tickSeq applied - e2e probes poll it as the
   *  "binary lane alive" signal. */
  get tickSeq(): number { return this.lastTickSeq; }
  /** Worker receipt time of the in-flight message - the ping clock
   *  sample must measure arrival, not main-thread dispatch latency. */
  private curRxAt: number | undefined;
  /** Wire handlers that threw mid-message (contained, counted - see dispatch). */
  handlerThrows = 0;

  recentEvents(): readonly { type: string; t: number; detail: string; serverMs?: number }[] {
    return this.recentHealthEvents;
  }

  /** A disconnect starts fresh per-room seq spaces - a retained high
   *  watermark would silently drop every hit/tick of the next session. */
  resetForReconnect(): void {
    // Liveness stamps are per-connection facts: carrying the dead lane's
    // final traffic into the next session poisons both laneStall cases -
    // (a) can measure a corpse's stamp instead of the live lane's silence,
    // and (b) laneNeverOpened can never fire at all (lastLiveRxAt nonzero
    // forever after the first session). A fresh connection must prove
    // itself from zero.
    this.lastLiveRxAt = 0;
    this.lastJsonRxAt = 0;
    this.lastTickSeq = -1;
    this.lastTickQuiet = -1;
    this.lastTickRxAt = 0;
    this.hitSeqRing.length = 0;
    this.hitSeqMax = 0;
    this.pendingMissed.clear();
    this.pendingWidEvents.length = 0;
    this.projSpawnDupes.clear();
    this.projSpawnDupeRing.length = 0;
    this.projGoneDupes.clear();
    this.projBounceAges.clear();
    this.recentHealthEvents.length = 0;
    this.reseatEvs.clear();
    this.reseatFloors.clear();
    this.reseatAppliedFloors.clear();
    this.wireRosterSeeded = false;
    this.wireEpochKey = undefined;
    this.hadSeat = false; // new session, new seat - stale demote memory would double-join
    this.demoted = false;
    this.h.onRoomEpochReset?.();
  }

  /** Wire-feed seam - one message through the live dispatch path, so
   *  recorded streams (.rec replays) and sockets are indistinguishable. */
  dispatch(data: ServerMessage | Uint8Array): void {
    if (typeof data === 'object' && !(data instanceof Uint8Array)) {this.message(data);}
    else {this.binary(data as Uint8Array);}
  }

  /** Inbound that lands before the app binds its handler deps (the
   *  `h.*` hooks fill in during wireNetworkHandlers) queues here - the
   *  socket is opened at boot start to overlap the handshake with
   *  init, and a worldstate hitting unbound hooks would desync
   *  silently. Flushed through the normal dispatch on markReady. */
  private early: (ServerMessage | Uint8Array)[] = [];
  private ready = true; // boot arms the queue only for the early-connect window
  private earlyDrops = 0;

  /** Wall-clock stamps per lane - reliable JSON events and binary ticks
   *  ride separately drainable pipes (WT stream-0 vs datagram/stream-2).
   *  A seat can lose one without the other; the stall watchdog reads
   *  these to catch a seat that gets ticks but no events (dead JSON
   *  lane → hits/kills/spawns silently gone). */
  lastJsonRxAt = 0;
  lastBinRxAt = 0;
  /** Tick-frame receive edge specifically - binary combat events ride the
   *  reliable lane and must not mask starvation of the volatile tick lane. */
  lastTickRxAt = 0;
  /** Any inbound EXCEPT inputSync - which is the server's starvation
   *  signal, not proof of life: a zombie seat that only gets inputSync
   *  trickles is dead (soak: 75s of inputSync with zero ticks/events -
   *  it kept resetting the liveness clock so the plain watchdog never
   *  fired). */
  lastLiveRxAt = 0;

  armEarlyQueue(): void { this.ready = false; }

  markReady(): void {
    this.ready = true;
    const q = this.early;
    this.early = [];
    if (this.earlyDrops > 0) {logger.warn(`wireIn dropped ${this.earlyDrops} early binary messages over the 512 cap`);}
    for (const m of q) {this.dispatch(m);}
  }

  private gate(data: ServerMessage | Uint8Array): boolean {
    if (this.ready) {return false;}
    // Per-lane QoS, the GONet/yojimbo split: binary frames are
    // latest-wins motion/tick traffic (high-frequency, safe to drop);
    // JSON messages are must-deliver edges (roster, gameState, joins -
    // bounded by entity count, not time). Capping JSON dropped the join
    // roster → frozen bots for ~53s until resync; binary under cap is
    // stale on arrival anyway.
    // WIRE_JSON is a reliable edge in binary clothing; WIRE_BATCH may carry
    // those same edges as subframes. Dropping them through the binary cap
    // silently loses kills/respawns before the handlers even exist.
    const mustDeliver = !(data instanceof Uint8Array) || data[1] === WIRE_BATCH || data[1] === WIRE_JSON;
    if (mustDeliver) {this.early.push(data);}
    else if (this.early.length < 512) {this.early.push(data);}
    else {
      // At cap the OLDEST binary is the stalest - evict it, not the new
      // delta (old behavior buffered 512 stale ticks and dropped fresh
      // state, so post-flush entities replayed a dead epoch). JSON edges
      // never evict - they're must-deliver by design.
      const idx = this.early.findIndex((m) => m instanceof Uint8Array && m[1] !== WIRE_BATCH && m[1] !== WIRE_JSON);
      if (idx !== -1) {this.early.splice(idx, 1); this.early.push(data);}
      this.earlyDrops += 1;
    }
    return true;
  }

  message(data: ServerMessage, bytes?: number, rxAt?: number): void {
    this.curRxAt = rxAt;
    if (this.gate(data)) {return;}
    // inputSync doesn't count as lane health - the server sends it when
    // OUR uplink looks starved, so it's literally the symptom marker of
    // the split-lane failure (a dead reliable lane saw only inputSync for
    // 75s in soak). Everything else - pings, hashes, events - stamps.
    if (data.type !== 'inputSync') {this.lastJsonRxAt = Date.now(); this.lastLiveRxAt = Date.now(); this.h.resetJsonLaneCounter();}
    parityProbes.msgSeen[data.type] = (parityProbes.msgSeen[data.type] ?? 0) + 1;
    recWireIn(data.type, bytes);
    // Rx is an approximation anyway - re-stringifying every event just to
    // size it cost a full second pass over reclaim replays (a 1024-frame
    // burst arrived as one giant main-thread task).
    this.h.noteRx(bytes ?? 256);
    this.noteWireMeta(data);
    // Avoid JSON.stringify on every message - tickUpdate arrives at 20Hz
    const handler = this.handlers[data.type] as ((d: ServerMessage) => void) | undefined;
    if (handler) {
      // A malformed-but-parseable message mustn't reach the connection's
      // onError path - one bad packet shouldn't cost a reconnect.
      try { handler(data); }
      catch (error) {
        // Swallow containment isn't free: the handler may have half-applied
        // state. The count surfaces in the Alt+Q dump so "feels off" reports
        // can be checked for silent partial-apply storms.
this.handlerThrows += 1;
        logger.warn(`Handler threw for ${data.type}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      }
    } else {
      logger.warn(`Unknown message type: ${data.type}`);
    }
  }

  private healthDetail(d: Record<string, unknown>): string {
    const hp = typeof d.health === 'number' ? ` hp${Math.round(d.health)}` : '';
    const tick = typeof d.serverMs === 'number' ? ` t${d.serverMs}` : '';
    return `${d.shooterId ?? d.playerId ?? ''}→${d.targetId ?? ''} ${d.damage ?? ''}${hp}${tick}`;
  }

  private noteHealthEvent(data: ServerMessage): void {
    if (this.recentHealthEvents.length >= 24) {this.recentHealthEvents.shift();}
    const d = data as { serverMs?: number; reseatMs?: number };
    this.recentHealthEvents.push({ type: data.type, t: Date.now(), detail: this.healthDetail(data as Record<string, unknown>), serverMs: d.serverMs ?? d.reseatMs });
  }

  /** Per-message bookkeeping that isn't dispatch: ev watermark, session
   *  token capture, health-event ring, declared-verb field check. */
  private noteWireMeta(data: ServerMessage): void {
    // Offset cursor: every reliable frame carries a room-scoped `ev`.
    // Replays only ever carry seq > our watermark; volatile copies are
    // lane-tagged and must not advance replay progress past unseen reliable events.
    const {ev} = (data as ServerMessage & { ev?: number });
    const datagramCopy = (data as ServerMessage & { _dg?: number })._dg === 1;
    if (ev !== undefined && !datagramCopy && ev > this.lastEv) {this.lastEv = ev;}
    // Capture the server-issued session token for future reconnects.
    // gameState also re-seeds the ev watermark: `ev` is room-scoped, so a
    // room hop or fresh join must adopt THIS room's seq, not max() against
    // a stale watermark from the old room.
    if (data?.type === 'gameState') {
      if (ev !== undefined) {this.lastEv = ev;}
      this.reseatEvs.clear();
      this.reseatFloors.clear();
      this.reseatAppliedFloors.clear();
      if (typeof data.sessionToken === 'string') {this.h.acceptSessionToken(data.sessionToken);}
    }
    if (WireIn.HEALTH_EVENT_TYPES.has(data.type)) {this.noteHealthEvent(data);}
    // Declared entity verbs get the inbound field check - a packet that
    // drops a declared field warns here instead of desyncing silently.
    const decl = verbForType(data.type);
    if (decl) {checkPacket(decl.kind, decl.verb, data as unknown as Record<string, unknown>);}
  }

  /** Byte -> frame handler. Known event bytes dispatch here; anything
   *  else falls through to the tick path (tick frames have no event
   *  byte - the tickSeq watermark + decodeTickFrame own them). Order
   *  is irrelevant: every WIRE_* constant is unique. */
  private readonly binDispatch = new Map<number, (data: Uint8Array) => void>([
    [WIRE_BATCH, (d): void => { for (const sub of iterBatch(d)) {this.binary(sub);} }],
    [WIRE_JSON, (d): void => this.onWireJson(d)],
    [WIRE_HIT, (d): void => this.onWireHit(d)],
    [WIRE_E_JUMP, (d): void => this.onWidPos(d)],
    [WIRE_E_JET, (d): void => this.onWidPos(d)],
    [WIRE_E_LANDED, (d): void => this.onWidPos(d)],
    [WIRE_E_SHOT, (d): void => this.onWireShot(d)],
    [WIRE_E_KNOCK, (d): void => this.onWireKnock(d)],
    [WIRE_KILL, (d): void => this.onWireKill(d)],
    [WIRE_PROJSPAWN, (d): void => this.onProjSpawn(d)],
    [WIRE_PROJGONE, (d): void => this.onProjGone(d)],
    [WIRE_PROJBOUNCE, (d): void => this.onProjBounce(d)],
    [WIRE_BALLSEG, (d): void => this.onBallWire(d)],
    [WIRE_BALLBATCH, (d): void => this.onBallWire(d)],
  ]);

  /** Worker receipt stamp of the binary frame currently dispatching -
   *  JSON subframes (WIRE_JSON) forward it as their rxAt: a ping riding
   *  the datagram lane must measure the clock at wire arrival, not at
   *  main-thread dispatch, or the drain wait lands in the clock offset. */
  private binRxAt: number | undefined;
  private binLane: 'dg' | 'rel' | undefined;

  binary(data: Uint8Array, rxAt?: number, lane?: 'dg' | 'rel'): void {
    if (rxAt !== undefined) {this.binRxAt = rxAt;}
    this.binLane = lane;
    if (this.gate(data)) {return;}
    this.lastBinRxAt = Date.now();
    this.lastLiveRxAt = Date.now();
    this.h.noteRx(data.length);
    if (!isWireFrame(data)) {
      logger.debug(`Received non-wire binary message: ${data.length} bytes`);
      return;
    }
    recWireIn(`bin:${data[1] ?? -1}`, data.length);
    const handler = this.binDispatch.get(data[1] ?? -1);
    if (handler) {handler(data); return;}
    this.tickFrame(data);
  }

  // Reliable events batched into the binary lane arrive JSON-in-binary -
  // decode to text and run the ordinary message dispatch (same parse,
  // same watermarks - ev sequencing is preserved by subframe order).
  private onWireJson(data: Uint8Array): void {
    const text = decodeWireJson(data);
    if (text === null) {return;}
    try {
      const msg = JSON.parse(text) as ServerMessage;
      if (this.binLane === 'dg') {(msg as ServerMessage & { _dg?: number })._dg = 1;}
      this.message(msg, undefined, this.binRxAt);
    }
    catch (error) {this.handlerThrows += 1; logger.warn(`wire-json subframe failed: ${error instanceof Error ? error.message : String(error)}`);}
  }

  /** shooterWid 0 is the environment sentinel - everything else resolves
   *  through the wireId roster (undefined until the roster lands). */
  private resolveShooterId(wid: number): string | undefined {
    return wid === 0 ? 'environment' : this.wireIds.get(wid);
  }

  // playerHit on the binary lane - resolve wireIds then run the same
  // message() dispatch the JSON event used (seq dedupe preserved).
  private onWireHit(data: Uint8Array): void {
    const h = decodeHit(data);
    if (!h) {return;}
    const targetId = this.wireIds.get(h.targetWid);
    const shooterId = this.resolveShooterId(h.shooterWid);
    if (!targetId || !shooterId) {this.pendingWidEvents.push({ at: Date.now(), hit: h }); this.drainPendingWidEvents(); return;}
    try { this.message({ type: 'playerHit', shooterId, targetId, damage: h.damage, health: h.health, armor: h.armor, seq: h.seq, shotId: h.shotId, gd: h.gd, lane: h.lane, weapon: h.weapon, br: h.br, serverMs: h.serverMs } as never); }
    catch (error) {this.handlerThrows += 1; logger.warn(`wire-hit subframe failed: ${error instanceof Error ? error.message : String(error)}`);}
  }

  // Presence relays - wireId + pos, run the JSON-path dispatch so the
  // handlers see the identical message shape either lane.
  private onWidPos(data: Uint8Array): void {
    const w = decodeWidPos(data, data[1]!);
    const playerId = w ? this.wireIds.get(w.wid) : undefined;
    if (w && playerId) {
      try {
        if (data[1] === WIRE_E_LANDED) {this.message({ type: 'landed', playerId, pos: w.pos, impact: w.extra } as ServerMessage);}
        else {this.message({ type: data[1] === WIRE_E_JUMP ? 'jump' : 'jetpack', playerId, position: w.pos });}
      }
      catch (error) {this.handlerThrows += 1; logger.warn(`wire-presence failed: ${error instanceof Error ? error.message : String(error)}`);}
    }
  }

  private onWireShot(data: Uint8Array): void {
    const s = decodeShotEv(data);
    const id = s ? this.wireIds.get(s.wid) : undefined;
    if (s && id) {
      try { this.message({ type: 'playerShot', id, weaponType: s.weaponType, pos: s.pos, dir: s.dir }); }
      catch (error) {this.handlerThrows += 1; logger.warn(`wire-shotev failed: ${error instanceof Error ? error.message : String(error)}`);}
    }
  }

  private onWireKnock(data: Uint8Array): void {
    const k = decodeKnock(data);
    const targetId = k ? this.wireIds.get(k.wid) : undefined;
    if (k && targetId) {
      try { this.message({ type: 'knockback', targetId, position: k.pos, force: k.force, pull: k.pull, yank: k.yank, serverMs: k.serverMs }); }
      catch (error) {this.handlerThrows += 1; logger.warn(`wire-knock failed: ${error instanceof Error ? error.message : String(error)}`);}
    }
  }

  private onWireKill(data: Uint8Array): void {
    const k = decodeKill(data);
    const targetId = k ? this.wireIds.get(k.targetWid) : undefined;
    const shooterId = k ? this.resolveShooterId(k.shooterWid) : undefined;
    if (k && (!targetId || !shooterId)) {this.pendingWidEvents.push({ at: Date.now(), kill: k }); this.drainPendingWidEvents(); return;}
    if (k && targetId && shooterId) {
      try { this.message({ type: 'playerKill', shooterId, targetId, weapon: k.weapon, streak: k.streak, air: k.air, steal: k.steal, direct: k.direct, at: k.at, serverMs: k.serverMs }); }
      catch (error) {this.handlerThrows += 1; logger.warn(`wire-kill failed: ${error instanceof Error ? error.message : String(error)}`);}
    }
  }

  /** Exact duplicate spawn-edge suppression: loss-tolerant relays send the
   *  same bytes on volatile and reliable lanes. The edge's server stamp makes
   *  the pair identical without suppressing a later honest resync replay. */
  private projSpawnDupes = new Set<string>();
  private projSpawnDupeRing: string[] = [];

  private projSpawnDupe(s: NonNullable<ReturnType<typeof decodeProjSpawn>>): boolean {
    const key = `${s.projId}:${s.t}`;
    if (this.projSpawnDupes.has(key)) {recWireIn('bin:projspawnDup', 0); return true;}
    this.projSpawnDupes.add(key);
    this.projSpawnDupeRing.push(key);
    if (this.projSpawnDupeRing.length > 512) {this.projSpawnDupes.delete(this.projSpawnDupeRing.shift()!);}
    return false;
  }

  private onProjSpawn(data: Uint8Array): void {
    const s = decodeProjSpawn(data);
    // Volatile spawn/gone copies are intentionally unordered. If the
    // terminal edge won the race, a late pre-death spawn must not resurrect
    // the corpse as a zombie shell - the gone edge's confirmation path has
    // already run once, and the reliable copy is only redundant ordering.
    if (s && this.projGoneDupes.has(s.projId)) {return;}
    if (s && this.projSpawnDupe(s)) {return;}
    const ownerId = s ? this.wireIds.get(s.ownerWireId) : undefined;
    if (s && !ownerId) {this.pendingWidEvents.push({ at: Date.now(), proj: s }); this.drainPendingWidEvents(); return;}
    if (s && ownerId) {
      try { this.h.onProjectileCreated?.(`sp-${s.projId}`, ownerId, s.position, s.velocity, s.weaponType, s.shotId, s.pellet, s.age, s.t, s.variant, s.bloomSeq); }
      catch (error) {this.handlerThrows += 1; logger.warn(`Handler threw for projSpawn: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);}
    }
  }

  /** Monotone per-shell keyframe admission. Keyframes are superseding
   *  state and may ride redundant unordered volatile copies: exact copies,
   *  spaced retries, and older datagrams must never rewind a newer reseat. */
  private projBounceAges = new Map<number, number>();

  private projBounceStale(b: NonNullable<ReturnType<typeof decodeProjBounce>>): boolean {
    const last = this.projBounceAges.get(b.projId);
    if (last !== undefined && b.age <= last + 1e-6) {recWireIn('bin:projbounceDup', 0); return true;}
    this.projBounceAges.delete(b.projId);
    this.projBounceAges.set(b.projId, b.age);
    if (this.projBounceAges.size > 512) {this.projBounceAges.delete(this.projBounceAges.keys().next().value!);}
    return false;
  }

  private onProjBounce(data: Uint8Array): void {
    const b = decodeProjBounce(data);
    // A terminal gone edge supersedes every in-flight keyframe. Even a
    // genuinely newer pre-death row is obsolete once the corpse/death
    // presentation has been chosen; applying it can only rewind a zombie.
    if (b && this.projGoneDupes.has(b.projId)) {return;}
    if (b && this.projBounceStale(b)) {return;}
    if (b) {
      try { this.h.onProjectileBounced?.(`sp-${b.projId}`, b.position, b.velocity, b.age, b.t); }
      catch (error) {this.handlerThrows += 1; logger.warn(`Handler threw for projBounce: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);}
    }
  }

  /** Gone edges are terminal and keyed by a unique projectile id; exact
   *  volatile/reliable copies must not pay the bookkeeping path twice. */
  private projGoneDupes = new Set<number>();

  private projGoneDupe(g: NonNullable<ReturnType<typeof decodeProjGone>>): boolean {
    if (this.projGoneDupes.has(g.projId)) {recWireIn('bin:projgoneDup', 0); return true;}
    this.projGoneDupes.add(g.projId);
    if (this.projGoneDupes.size > 512) {this.projGoneDupes.delete(this.projGoneDupes.values().next().value!);}
    return false;
  }

  private onProjGone(data: Uint8Array): void {
    const g = decodeProjGone(data);
    if (g && this.projGoneDupe(g)) {return;}
    if (g) {
      try { (this.h.onProjectileDestroyed as ProjectileDestroyedWithContact | null)?.(`sp-${g.projId}`, g.shotId, g.position, g.age, g.fizzle, g.planted, g.hit, g.contactT, g.contactBackMs); }
      catch (error) {this.handlerThrows += 1; logger.warn(`Handler threw for projGone: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);}
    }
  }

  // Binary ball segments decode straight into the JSON message's shape -
  // netBallSegment sees one type regardless of transport.
  private onBallWire(data: Uint8Array): void {
    const segs = decodeBallAny(data);
    for (const seg of segs) {
      // The frame decodes to flat scalars - the declared updateFields
      // own which ones cross into the JSON shape handlers see.
      const src = seg as unknown as Record<string, unknown>;
      const msg: Record<string, unknown> = { type: 'ballSegment', id: seg.id };
      for (const f of WORLD_MODEL.ball!.updateFields!) {msg[f.name] = src[f.name];}
      try { this.h.onBallSegment?.(msg as unknown as Extract<ServerMessage, { type: 'ballSegment' }>); }
      catch (error) {this.handlerThrows += 1; logger.warn(`Handler threw for ballSegment: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`); }
    }
  }

  /** Tick frames carry no event byte - every unrecognized frame lands
   *  here: stale-drop, loss-gap accounting, decode, dispatch. */
  /** Stale-drop BEFORE decode: v4 decode mutates the byId baseline - an
   *  out-of-order datagram frame would smuggle its stale fields into the
   *  retained slots even when dropped here. tickSeq sits at bytes 6-9. */
  private isStaleTick(data: Uint8Array): boolean {
    if (data.byteLength < 15) {return false;}
    const seq = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(6, true);
    if (seq > this.lastTickSeq) {return false;}
    // A "lost" seq arriving late is a reorder, not loss - cancel the
    // miss we counted (unordered lanes reorder constantly; 88% fake
    // loss on a perfect wire in the seqwatch soak).
    if (this.pendingMissed.delete(seq)) {this.reorderCancels += 1; this.h.onSeqReorder?.(1);}
    return true;
  }

  private tickFrame(data: Uint8Array): void {
    if (this.isStaleTick(data)) {return;}
    // ?dropticks=N - drop every Nth tick frame before decode to exercise
    // the tickNack recovery loop (localhost can't produce real loss).
    if (WireIn.dropEvery > 0 && (WireIn.dropCounter += 1) >= WireIn.dropEvery) { WireIn.dropCounter = 0; return; }
    const tick = decodeTickFrame(data, this.tickPool);
    if (!tick) {return;}
    // Starvation recovery keys on FRESH truth, not merely bytes on the
    // lane: a reordered stale tick must not reset the blackout clock.
    this.lastTickRxAt = Date.now();
    const quietForArrival = this.tickGap(tick);
    this.lastTickSeq = tick.tickSeq;
    this.lastTickQuiet = tick.quiet;
    // Same containment as the JSON path - a throwing tick handler at 20Hz
    // would otherwise hit onError and reconnect the socket every frame.
    try { this.handleTickUpdate(tick, quietForArrival); }
    catch (error) {this.handlerThrows += 1; logger.warn(`Handler threw for tickUpdate: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`); }
  }

  /** Loss/nack accounting for one accepted tick frame. Returns the
   *  protocol-quiet slots that must also excuse the arrival-cadence gap. */
  private tickGap(tick: { tickSeq: number; quiet: number }): number {
    // A real loss (the <= drop above already ate reorders): masked fields
    // in the gap are stale until each wireId's staggered full lands -
    // ask for a full-record window instead of waiting out the ~750ms.
    // Only count a gap on an ESTABLISHED stream (lastTickSeq >= 0): the
    // first frame after join/reset starts mid-room-seq, which is not a
    // loss - it used to count thousands of phantom misses into seqWindow
    // (100% packetLoss for the session's first 5s) and nack a burst the
    // roster-intro fulls already cover.
    if (this.lastTickSeq < 0 || tick.tickSeq - this.lastTickSeq <= 1) {return 0;}
    // Intentionally-shed seqs (drain coalescer) are not loss and don't
    // need a nack - skip them in both the accounting and the request.
    let gap = tick.tickSeq - this.lastTickSeq - 1;
    // Remember the seqs counted as missed - a late arrival (unordered
    // datagram lane) cancels its own miss instead of reporting loss.
    // The V5 quiet byte is cumulative modulo 256, so its delta covers
    // empty ticks even when the heartbeat that first carried them was
    // lost or shed. Shed bookkeeping is exact per seq, so apply it first;
    // quiet then cancels the earliest remaining holes (the exact positions
    // are ambiguous across real loss, but the aggregate count is exact).
    const quietDelta = this.lastTickQuiet >= 0 ? (tick.quiet - this.lastTickQuiet + 256) % 256 : 0;
    const quietForArrival = Math.min(quietDelta, gap);
    let quietLeft = quietForArrival;
    for (let s = this.lastTickSeq + 1; s < tick.tickSeq; s += 1) {
      if (this.shedSeqs.delete(s)) {gap -= 1; continue;}
      if (quietLeft > 0) {quietLeft -= 1; gap -= 1; continue;}
      this.pendingMissed.add(s);
    }
    if (this.pendingMissed.size > 256) {this.pendingMissed.clear();}
    if (gap > 0) {this.h.onTickGap?.(gap);}
    return quietForArrival;
  }

  private readonly handlers: { [K in ServerMessage['type']]: (data: Extract<ServerMessage, { type: K }>) => void } = {
    gameState: (data): void => this.handleGameState(data),
    tickUpdate: (data): void => this.handleTickUpdate(data),
    playerJoined: (data): void => this.handlePlayerJoined(data),
    playerLeft: (data): void => this.handlePlayerLeft(data),
    wireIds: (data): void => {
      for (const [idS, pid] of Object.entries(data.add)) {
        const id = Number(idS);
        // A re-seat without a matching remove must still drop the prior
        // owner's decode baseline - deltas can't decode against it.
        if (this.wireIds.has(id)) {this.tickPool.byId?.delete(id);}
        this.wireIds.set(id, pid);
      }
      for (const id of data.remove ?? []) {
        this.wireIds.delete(id);
        // A reissued id must seat a fresh baseline - never inherit the
        // departed owner's retained fields (see WireIdRoster.feed).
        this.tickPool.byId?.delete(id);
      }
      this.drainPendingWidEvents();
    },
    teamUpdate: (data): void => { this.h.patchRemotePlayer(data.playerId, { team: data.team }); },
    playerHeld: (data): void => { this.h.patchRemotePlayer(data.playerId, { held: data.n }); this.h.onPlayerHeld?.(data.playerId, data.n); },
    weaponUpdate: (data): void => { this.h.patchRemotePlayer(data.playerId, { weapon: data.weapon }); this.h.onWeaponUpdate?.(data.playerId, data.weapon); },
    playerStale: (data): void => { this.h.patchRemotePlayer(data.playerId, { stale: data.stale }); this.h.onPlayerStale?.(data.playerId, data.stale); },
    playerCloak: (data): void => {
      // Own id never sits in the remote roster, so the patch reports false
      // for it - the self edge must still reach the local visual hook.
      const isSelf = data.playerId === this.h.getLocalPlayerId();
      if (this.h.patchRemotePlayer(data.playerId, { status: data.status }) || isSelf) {this.h.onPlayerCloak?.(data.playerId, data.cloaked);}
    },
    playerRespawn: (data): void => this.handlePlayerRespawn(data),
    playerHit: (data): void => this.handlePlayerHit(data),
    buff: (data): void | undefined => this.h.onBuff?.(data),
    yourHealth: (data): void => {
      // NOT lastHealthEventAt: the vitals echo is continuous 2Hz state,
      // not edge traffic - stamping it would hold the liveness freshness
      // gates closed forever (they exist to detect reordering EDGES).
      this.h.onYourHealth?.(data.health, data.armor, data.dead, data.pos, { serverMs: data.serverMs, inWorld: data.inWorld });
    },
    yourCharge: (data): void | undefined => this.h.onYourCharge?.(data.charge),
    yourAmmo: (data): void | undefined => {
      if (data.shots !== undefined) {this.h.noteAmmoEcho(data.shots);}
      return this.h.onYourAmmo?.(data.ammo, data.at);
    },
    // Gun-game ladder edge (owner-only): swap the locked band to the
    // rung weapon. Prediction only - the server gate is the law.
    gunRung: (data): void | undefined => this.h.onGunRung?.(data.rung, data.wt),
    playerKill: (data): void => this.handlePlayerKill(data),
    knockback: (data): void | undefined => {
      if (this.eventPreReseat(data.targetId, data.serverMs)) {dedupCensus.knockPreReseatDrops += 1; return undefined;}
      return this.h.onKnockback?.(data.position, data.force, data.pull, data.yank);
    },
    jump: (data): void | undefined => this.h.onPlayerJump?.(data.playerId, data.position),
    jetpack: (data): void | undefined => this.h.onPlayerJetpack?.(data.playerId, data.position),
    projectileCreated: (data): void | undefined => this.h.onProjectileCreated?.(data.projectileId, data.ownerId, data.position, data.velocity, data.weaponType, data.shotId, data.pellet, data.age, data.t, data.variant, data.bloomSeq),
    playerShot: (data): void | undefined => this.h.onPlayerShot?.(data.id, data.weaponType, data.pos, data.dir),
    projectileDestroyed: (data): void | undefined => (this.h.onProjectileDestroyed as ProjectileDestroyedWithContact | null)?.(data.projectileId, data.shotId, data.position ?? undefined, data.age ?? undefined, data.fizzle === true, data.planted === true, data.hit === true, (data as { contactT?: number }).contactT, (data as { contactBackMs?: number }).contactBackMs),
    snapshot: (data): void | undefined => this.h.onSnapshot?.(data.players || [], data.timestamp || Date.now()),
    stateHash: (data): void | undefined => this.h.onStateHash?.(data),
    correction: (data): void => this.h.handleCorrection(data),
    inputSync: (data): void => this.h.resendInputs(data.lastSeq),
    uplinkStall: (): void => this.h.onUplinkStall(),
    claimAck: (data): void => this.h.ackClaim(data),
    teleport: (data): void | undefined => {
      const {ev} = (data as ServerMessage & { ev?: number });
      if (this.reseatDuplicate(data.playerId, ev) || this.reseatAlreadyApplied(data.playerId, data)) {return undefined;}
      this.noteReseatFloor(data.playerId, data);
      return this.h.onRemoteTeleport?.(data.playerId, data.position, data.velocity);
    },
    ballSpawn: (data): void | undefined => this.h.onBallSpawn?.(data),
    ballSegment: (data): void | undefined => this.h.onBallSegment?.(data),
    ballDie: (data): void | undefined => this.h.onBallDie?.(data),
    ballRoster: (data): void | undefined => this.h.onBallRoster?.(data),
    crawlSpawn: (data): void | undefined => this.h.onCrawlSpawn?.(data),
    crawlEvt: (data): void | undefined => this.h.onCrawlEvt?.(data),
    crawlDie: (data): void | undefined => this.h.onCrawlDie?.(data),
    crawlRoster: (data): void | undefined => this.h.onCrawlRoster?.(data),
    // Server-issued RTT probe - echo it back untouched so the server
    // measures round-trip itself instead of trusting our reported ping.
    ping: (data): void => this.h.pingReceived(data.timestamp, typeof data.clk === 'number' ? data.clk : undefined, this.curRxAt, (data as { _we?: number })._we === 1, (data as { _dg?: number })._dg === 1),
    pong: (data): void => this.h.pongReceived(data.timestamp),
    srvPing: (data): void => { this.h.noteSrvPing?.(typeof data.rtt === 'number' ? data.rtt : null, typeof data.timestamp === 'number' ? data.timestamp : undefined, (data as { _dg?: number })._dg === 1); },
    chat: (data): void | undefined => this.h.onChat?.(data.playerId, data.text, data.team === true, typeof data.vgs === 'string' ? data.vgs : undefined, data.muted === true),
    flagUpdate: (data): void | undefined => this.h.onFlagUpdate?.(data.flags),
    nodeUpdate: (data): void | undefined => this.h.onNodeUpdate?.(data.nodes),
    matchNotice: (data): void | undefined => this.h.onMatchNotice?.(data.text, data),
    serverWarn: (data): void | undefined => this.h.onServerWarn?.(data.text),
    // WT/RTC path of the 1008 identity reject - the close code is lost
    // on those tiers, so the server sends this before closing.
    sessionRejected: (data): void => this.h.rejectSession(data.reason),
    pickupSpawn: (data): void | undefined => this.h.onPickupSpawn?.(data.id, data.pos, data.kind, data.val, data.vel),
    pickupRoster: (data): void | undefined => this.h.onPickupRoster?.(data.rows),
    projRoster: (data): void | undefined => this.h.onProjRoster?.(data.ids),
    pickupGone: (data): void | undefined => this.h.onPickupGone?.(data.id, data.by ?? null),
    teamScore: (data): void | undefined => this.h.onTeamScore?.(data.scores, data.winAt),
    ffaScore: (data): void | undefined => this.h.onFfaScore?.(data.scores, data.winAt, data.playerId, data.score, data.rm),
    ffaMatchEnd: (data): void | undefined => this.h.onFfaMatchEnd?.(data.winner, data.scores),
    matchEnd: (data): void | undefined => this.h.onMatchEnd?.(data.winner, data.scores),
    matchStart: (data): void | undefined => this.h.onMatchStart?.(data.mode, data.scores),
    matchToken: (data): void | undefined => this.h.onMatchToken?.(data.token),
    mapUpdate: (data): void | undefined => this.h.onMapUpdate?.(data),
    projRide: (data): void | undefined => this.h.onProjRide?.(data.projectileId, data.host),
    projStick: (data): void | undefined => this.h.onProjStick?.(data.projectileId, data.playerId ?? null, data.off ?? null, data.position ?? null),
    spearCollect: (data): void | undefined => this.h.onSpearCollect?.(data.ownerId, data.position),
    deploySpawn: (data): void | undefined => this.h.onDeploySpawn?.(data.id, data.owner, data.kind, data.pos, data.team),
    deployRoster: (data): void | undefined => this.h.onDeployRoster?.(data.rows),
    deployGone: (data): void | undefined => this.h.onDeployGone?.(data.id, data.cause),
    deployDown: (data): void | undefined => this.h.onDeployDown?.(data.id, data.kind, data.team, data.respawnS),
    deployUp: (data): void | undefined => this.h.onDeployUp?.(data.id),
    sensorPing: (data): void | undefined => this.h.onSensorPing?.(data.id, data.team, data.targets),
    intel: (data): void | undefined => this.h.onIntel?.(data.seen, data.mem),
    turretShot: (data): void | undefined => this.h.onTurretShot?.(data.id, data.owner, data.targetId),
    sentryShot: (data): void | undefined => this.h.onSentryShot?.(data.id, data.owner, data.x, data.y, data.z),
    mortarShot: (data): void | undefined => this.h.onMortarShot?.(data.id, data.owner, data.vx, data.vy, data.vz),
    mineBoom: (data): void | undefined => this.h.onMineBoom?.(data.id, data.pos),
    padBoing: (data): void | undefined => this.h.onPadBoing?.(data.id, data.pos, { x: data.nx, y: data.ny, z: data.nz }, data.pid, data.dvx === undefined ? undefined : { x: data.dvx, y: data.dvy ?? 0, z: data.dvz ?? 0 }),
    medkitUse: (data): void | undefined => this.h.onMedkitUse?.(data.id, data.pos, data.pid, data.left),
    invUse: (data): void | undefined => this.h.onInvUse?.(data.id, data.pid, data.pos, data.durS),
    invBreak: (data): void | undefined => this.h.onInvBreak?.(data.id, data.pid),
    invDone: (data): void | undefined => this.h.onInvDone?.(data.id, data.pid, data.cls, data.perk, data.perk2),
    loiterDive: (data): void | undefined => this.h.onLoiterDive?.(data.id, data.pos, { x: data.vx, y: data.vy, z: data.vz }),
    hopperHop: (data): void | undefined => this.h.onHopperHop?.(data.id, data.pos, data.vel),
    hopperLand: (data): void | undefined => this.h.onHopperLand?.(data.id, data.pos),
    hopperShot: (data): void | undefined => this.h.onHopperShot?.(data.id, data.owner, data.vx, data.vy, data.vz),
    landed: (data): void | undefined => this.h.onLanded?.(data.playerId, data.pos, data.impact),
    chain: (data): void | undefined => this.h.onChain?.(data.playerId, data.anchor, data.len),
    deployHp: (data): void | undefined => this.h.onDeployHp?.(data.id, data.hp, data.armor, data.src),
    // Server refused a hit claim - worth surfacing: a healthy client
    // should basically never see this, so it's a desync tell.
    shotRejected: (data): void => {
rejectCensus.total += 1;
      rejectCensus.byReason.set(data.reason, (rejectCensus.byReason.get(data.reason) ?? 0) + 1);
      rejectCensus.last = `${data.reason}${data.targetId ? ` →${data.targetId}` : ''}`;
      if (data.shotId) {
        voidDamageEchoShot(data.shotId, 'reject');
        if (data.ammoSpent === false) {this.h.releaseAmmoDebit(data.shotId);}
      }
      if (data.targetId || data.shotId) {this.h.confirmClaimHit(data.targetId ?? '', data.shotId, undefined, false);}
      const wName = data.weaponType === undefined ? undefined : String(WeaponType[data.weaponType] ?? data.weaponType);
      netProbeClaim('reject', data.reason, wName, data.targetId, this.h.getPing());
      // 'shooter dead' is the death/respawn race - netcode working, same
      // verdict class as the drop lane; genuine anomalies keep error.
      const rejectAt = /shooter dead/.test(data.reason) ? 'warn' : 'error';
      logger[rejectAt](`shot rejected - predicted damage never applied: ${data.reason}${data.targetId ? ` →${data.targetId}` : ''}`, {
        reason: data.reason,
        targetId: data.targetId,
        weapon: wName,
        seatCls: data.armorClass,
        pingMs: this.h.getPing(),
      });
      this.h.onShotRejected?.(data.reason, data.targetId, data.weaponType, data.health, data.shotId, data.armorClass);
    },
    // Honest-lag discard (dead shooter/target) - not a reject, but the
    // predicted hit still needs clearing or the ledger warns phantom.
    claimDropped: (data): void => {
dropCensus.total += 1;
      dropCensus.byReason.set(data.reason, (dropCensus.byReason.get(data.reason) ?? 0) + 1);
      dropCensus.last = `${data.reason}${data.targetId ? ` →${data.targetId}` : ''}`;
      if (data.shotId) {voidDamageEchoShot(data.shotId, 'drop');}
      if (data.targetId || data.shotId) {this.h.confirmClaimHit(data.targetId ?? '', data.shotId, undefined, false);}
      netProbeClaim('drop', data.reason, data.weaponType === undefined ? undefined : String(WeaponType[data.weaponType] ?? data.weaponType), data.targetId, this.h.getPing());
      logger.warn(`claim dropped - predicted damage never applied: ${data.reason}${data.targetId ? ` →${data.targetId}` : ''}`, {
        reason: data.reason, targetId: data.targetId,
        weapon: data.weaponType === undefined ? undefined : WeaponType[data.weaponType] ?? data.weaponType,
        pingMs: this.h.getPing(),
      });
      this.h.onShotRejected?.(data.reason, data.targetId, data.weaponType, data.health, data.shotId);
    },
  };

  private clearProtocolReloadParam(): void {
    try { sessionStorage.removeItem('fps-proto-reload'); } catch { /* no budget to reset */ } // clean connect - reset the budget
    // pv did its one job (bust the CDN's stale bundle on the mismatch
    // reload) - drop it from the bar so /s/ links stay clean.
    if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('pv')) {
      const u = new URL(window.location.href);
      u.searchParams.delete('pv');
      history.replaceState(null, '', u.toString());
    }
  }

  /** Room-epoch reset: a new gameState means a new room instance - both
   *  seq spaces restart at 1 (hitSeq/tickSeq are per-room), so the prior
   *  room's high watermarks must not gate it. A room hop without reconnect
   *  would otherwise freeze every remote for the session. False = protocol
   *  mismatch, the caller aborts the rest of the handshake. */
  private resetRoomEpoch(data: Extract<ServerMessage, { type: 'gameState' }>): boolean {
    this.hitSeqRing.length = 0;
    this.hitSeqMax = 0;
    this.lastTickSeq = -1;
    this.lastTickQuiet = -1;
    this.lastTickRxAt = 0;
    this.pendingMissed.clear();
    this.h.onRoomEpochReset?.();
    this.h.dropClaims(false);
    this.h.clearResyncQuiet(); // truth landed - position claims are judged fresh
    serverStamp.version = data.serverVersion ?? '?';
    serverStamp.build = data.serverBuild ?? 'dev';
    const serverProto = data.protocolVersion ?? 0;
    if (!this.checkProtocol(serverProto)) {return false;}
    this.clearProtocolReloadParam();

    // gameState is the authoritative roster on (re)connect - clear stale
    // entries for players who left during our disconnect, then add the
    // current set. v3 ids are per-room: the snapshot replaces, not merges.
    this.wireIds.clear();
    // Same epoch rule for queued binary hits - their wids belong to the
    // room that sent them; resolving against a reminted room's map would
    // misattribute the damage. A same-epoch reseed instead drains them
    // after the roster lands: on WT the event and gameState lanes are
    // independently ordered, so a post-seed hit can legitimately win the
    // client-side race and look pre-seed here.
    const epochKey = `${String(data.room)}|${String(data.bootId)}|${String(data.roomEpoch)}`;
    if (this.wireRosterSeeded && this.wireEpochKey !== epochKey) {this.pendingWidEvents.length = 0;}
    this.wireEpochKey = epochKey;
    // v4 masked deltas inherit per-wireId state - a new room epoch must
    // not let a reassigned id keep the old player's last-decoded fields.
    this.tickPool.byId?.clear();
    if (data.wireIds) {for (const [id, pid] of Object.entries(data.wireIds)) {this.wireIds.set(Number(id), pid);}}
    // wid-orphan forensics: an empty/absent seed followed by unminted
    // binary events means this gameState wiped the roster blind.
    const widLine = `gameState wids=${data.wireIds === undefined ? 'ABSENT' : Object.keys(data.wireIds).length} room=${String(data.room)}`;
    // Routine reseeding belongs in Alt+Q; only a missing wid seed is a
    // wire-contract break worth console/client-log severity.
    if (data.wireIds === undefined) {logger.warn(widLine);} else {logger.info(widLine);}
    this.wireRosterSeeded = true;
    this.drainPendingWidEvents();
    this.h.remoteReset(data.players);
    return true;
  }

  /** Continuity classification telemetry (R1 measurement spine, no
   *  behavior yet): comparing consecutive gameStates convicts what kind
   *  of rejoin each one was. same room+epoch+boot = same-process flap;
   *  same room+epoch, new boot = restart handoff carried the world;
   *  same room, new epoch = the room reminted underneath (transition);
   *  epoch absent = pre-epoch server. Dumps name the class so rebuild
   *  cost can be attributed instead of guessed. */
  private lastGameStateId: { room?: string; bootId?: number; roomEpoch?: number } | null = null;

  private classifyGameState(data: Extract<ServerMessage, { type: 'gameState' }>): void {
    const prev = this.lastGameStateId;
    this.lastGameStateId = { room: data.room, bootId: data.bootId, roomEpoch: data.roomEpoch };
    if (!prev) {return;} // first join of the session - nothing to compare
    if (prev.room !== data.room) {
      logger.info(`reconnect class: ROOM-HOP ${String(prev.room)} -> ${String(data.room)}`);
      return;
    }
    if (data.roomEpoch === undefined) {
      logger.info(`reconnect class: UNKNOWN room=${String(data.room)} (server stamps no roomEpoch)`);
      return;
    }
    if (prev.roomEpoch === data.roomEpoch) {
      const acrossRestart = prev.bootId !== undefined && data.bootId !== undefined && prev.bootId !== data.bootId;
      logger.info(`reconnect class: CONTINUATION room=${String(data.room)} epoch=${data.roomEpoch}${acrossRestart ? ' across-restart (handoff carried)' : ' same-process'}`);
    } else {
      logger.info(`reconnect class: TRANSITION room=${String(data.room)} epoch ${String(prev.roomEpoch)} -> ${data.roomEpoch} (world reminted - rebuild is correct)`);
    }
  }

  private handleGameState(data: Extract<ServerMessage, { type: 'gameState' }>): void {
    performance.mark('load:gameStateArrived');
    markTruthSeated();
    this.classifyGameState(data);
    // A new gameState means a new room instance - both seq spaces
    // restart at 1 (hitSeq and tickSeq are per-room), so the prior
    // room's high watermarks must not gate it. A room hop without
    // reconnect would otherwise freeze every remote for the session.
    if (!this.resetRoomEpoch(data)) {return;}
    // Seat is (re)established - replay fire intents a dead lane may have
    // lost. Server dedupes by shotId, so a shot that DID land is a no-op.
    this.h.replayFireIntents(data.room, data.udp, data.localPlayerState?.isDead === true);
    // Same re-announce for the held-weapon roster field - a swap edge
    // sent while the lane was down never reaches the server.
    if (data.localPlayerState) {this.h.sendHeldWeapon(this.h.joinHeld?.());}
    // AFK demotion detection: a seat we used to hold answers resync with
    // the bare spectator envelope (no localPlayerState) - combat claims
    // get refused from here on, so the only sane move is to re-join.
    // Gated on having held a seat before: a genuine spectator handshake
    // must not rejoin-loop.
    if (data.localPlayerState) {this.hadSeat = true; this.demoted = false;}
    else if (this.hadSeat || this.demoted) {
      this.hadSeat = false;
      // A hidden tab has no claims to make - reseating now just re-fills
      // the seat the AFK sweep is trying to free (the 90s demote/rejoin
      // churn loop) and a later spectator gameState finds hadSeat already
      // consumed, leaving us a ghost forever. Defer the rejoin to the
      // next spectator gameState while visible (the un-hide resync).
      if (document.hidden) {this.demoted = true;}
      else {
        this.demoted = false;
        logger.warn(`gameState has no localPlayerState - seat was demoted, re-joining room=${String(data.room)}`);
        this.h.reseat();
      }
    }
    logger.debug(`raw gameState map: ${data.map ? JSON.stringify(data.map).slice(0, 300) : 'none'}`);
    this.h.onGameState?.(data.players || [], data.localPlayerState, { room: data.room, mode: data.mode, instagib: data.instagib, gungame: data.gungame, igun: data.igun, perkSlots: data.perkSlots, mapName: data.mapName, team: data.team, scores: data.scores, ffaScores: data.ffaScores, pickups: data.pickups, flags: data.flags, matchEndsAt: data.matchEndsAt, respawnMs: data.respawnMs, deployables: data.deployables, map: data.map });
  }

  /** Protocol handshake: a stale bundle can't parse a new wire format -
   *  force-reload once (cache-busted) instead of silently desyncing. The
   *  sessionStorage counter caps it at 2 attempts so a genuinely newer
   *  server can't reload-loop the tab. Returns false when the caller must
   *  bail (mismatch handled here). */
  private checkProtocol(serverProto: number): boolean {
    if (serverProto === PROTOCOL_VERSION) {return true;}
    // Storage can throw (private mode / disabled embeds) - treat a dead
    // counter as budget spent: warn + bail, never crash the handler.
    let tries = 2;
    try { tries = Number(sessionStorage.getItem('fps-proto-reload') ?? '0'); } catch { /* fall through */ }
    logger.warn(`Protocol mismatch: client=${PROTOCOL_VERSION} server=${serverProto} (attempt ${tries + 1})`);
    // Browser-only escape: headless harnesses (vitest, e2e replays) have
    // no location to reload - they get the warn + early return only.
    if (tries < 2 && typeof window !== 'undefined') {
      try {
        sessionStorage.setItem('fps-proto-reload', String(tries + 1));
        const url = new URL(window.location.href);
        url.searchParams.set('pv', String(Date.now())); // cache-buster vs CDN staleness
        window.location.href = url.toString();
      } catch { /* storage/nav both optional - warn already logged */ }
    } else if (typeof window !== 'undefined') {
      // Budget spent - a live socket with remotes frozen forever reads as
      // "game is broken", not "stale build". Close it so the normal
      // disconnect UI can name the failure. (Harnesses without a location
      // keep the warn + return.)
      this.h.disconnect();
    }
    return false;
  }

  private handleTickUpdate(data: { updates: TickUpdatePlayer[]; count?: number; ackSeq?: number; inputAck?: number; tickSeq?: number; quiet?: number; reseats?: { wireId: number; floorTick: number }[] }, quiet = data.quiet ?? 0): void {
    this.h.tickArrived(quiet);
    // Batched player updates from server (delta compressed)
    if (data.ackSeq !== undefined && data.ackSeq > 0) {
      this.h.ackPositionSeq(data.ackSeq);
    }
    // Tick-set confirm: the server consumed inputs ≤ inputAck - those
    // journal entries are dead weight and only matter to replay.
    if (data.inputAck !== undefined && data.inputAck > 0) {
      this.h.ackInputs(data.inputAck);
    }
    if (!data.updates || !Array.isArray(data.updates)) {return;}
    const now = Date.now();
    // Snapshots must carry the SERVER timeline (tickSeq×50), not arrival
    // wall time - arrival stamps fold transport jitter into the rendered
    // path itself, which is the rubberband mechanism. The JSON path has
    // no tickSeq and keeps the arrival fallback (host/loopback: jitter≈0).
    const serverMs = data.tickSeq === undefined ? now : data.tickSeq * SERVER_TICK_MS;
    this.noteTickReseats(data.reseats);
    // Pooled decode hands back its whole slots array + a live count -
    // entries past it are stale from earlier, larger frames.
    const n = Math.min(data.count ?? data.updates.length, data.updates.length);
    for (let i = 0; i < n; i += 1) {
      const u = data.updates[i]!; // n is clamped to updates.length above
      // v3 record ahead of its roster - can't build a body without an
      // identity, so it drops; the next record for that id resolves.
      if (!u.playerId) {continue;}
      this.applyTickPlayerUpdate(u, serverMs);
    }
  }

  private noteTickReseats(reseats: { wireId: number; floorTick: number }[] | undefined): void {
    if (reseats === undefined) {return;}
    for (const r of reseats) {
      const playerId = this.wireIds.get(r.wireId);
      if (playerId !== undefined) {this.setReseatFloor(playerId, r.floorTick * SERVER_TICK_MS, false);}
    }
  }

  // Scratch patch reused per record - one fresh object per remote per
  // 20Hz tick was the last steady-state alloc on this path. Every
  // declared field is overwritten each call (absent → undefined), and
  // upsert's `??` merge treats undefined as "keep stored", so a stale
  // key can never leak a previous row's value.
  private readonly tickPatch: Record<string, unknown> = {};

  private applyTickPlayerUpdate(u: TickUpdatePlayer, serverMs: number): void {
    // Defense-in-depth: server already excludes self from tickUpdate,
    // but skip local player here too in case of any server-side regression
    if (u.playerId === this.h.getLocalPlayerId()) {return;}
    // Unresolved wireId: binary ticks reference players by u16 through the
    // wireIds roster - a join-wave update can arrive before its mint. The
    // next tick (50ms) carries the same state resolved, so skipping costs
    // nothing; passing '' downstream constructed phantom id-less remotes
    // (the 2026-12-10 anim-noid wave).
    if (!u.playerId) {return;}
    if (this.preReseatRow(u.playerId, serverMs)) {return;}
    this.reseatFromFloorRow(u, serverMs);
    const patch = this.tickPatch as Partial<RemotePlayerState>;
    for (const f of WORLD_MODEL.player.updateFields!) {
      const v = (u as unknown as Record<string, unknown>)[f.name];
      (patch as Record<string, unknown>)[f.name] = (v === undefined || v === null || v === '') ? undefined : v;
    }
    patch.internalId = u.internalId || undefined;
    this.h.upsertRemotePlayer(u.playerId, patch);
    this.h.onPlayerUpdate?.(u.playerId, u.position, u.rotation, serverMs, u.velocity);
  }

  private preReseatRow(playerId: string, serverMs: number): boolean {
    const floor = this.reseatFloors.get(playerId);
    return floor !== undefined && serverMs < floor;
  }

  private reseatFromFloorRow(u: TickUpdatePlayer, serverMs: number): void {
    const floor = this.reseatFloors.get(u.playerId);
    if (floor === undefined || serverMs < floor || (this.reseatAppliedFloors.get(u.playerId) ?? -1) >= floor) {return;}
    // The floor-carrying tick beat every declared volatile copy. Treat
    // the first post-floor row as the reseat itself: snap/restart interp
    // now, then let the ordinary row seed health/rotation/velocity.
    this.h.onRemoteTeleport?.(u.playerId, u.position, u.velocity);
    this.reseatAppliedFloors.set(u.playerId, floor);
  }

  private handlePlayerJoined(data: Extract<ServerMessage, { type: 'playerJoined' }>): void {
    // Rejoins (grace-period reconnects) re-broadcast playerJoined - only the
    // FIRST sighting is a roster event. Upserting health/isDead on a rejoin
    // would stomp the server-truth values tickUpdate already delivered, and
    // re-firing onPlayerJoined spam-recreates/logs the remote every time.
    const isNew = !this.h.remoteHas(data.playerId);
    const patch = rowPatch(WORLD_MODEL.player.spawnFields!, data as unknown as Record<string, unknown>) as Partial<RemotePlayerState>;
    // Rejoins get identity fields but not vitals - a grace rejoiner
    // keeps the wounded/dead truth tickUpdate already delivered.
    if (isNew) {patch.velocity = { x: 0, y: 0, z: 0 };}
    else { delete patch.health; delete patch.isDead; }
    if (patch.health !== undefined && !Number.isFinite(patch.health)) {delete patch.health;}
    this.h.upsertRemotePlayer(data.playerId, patch);
    if (isNew) {this.h.onPlayerJoined?.(data.playerId, data.position, data.rotation);}
  }

  private handlePlayerLeft(data: Extract<ServerMessage, { type: 'playerLeft' }>): void {
    if (data.playerId) {this.h.remoteDelete(data.playerId);}
    this.reseatFloors.delete(data.playerId);
    this.reseatAppliedFloors.delete(data.playerId);
    this.reseatEvs.delete(data.playerId);
    this.h.onPlayerLeft?.(data.playerId);
  }

  private setReseatFloor(playerId: string, floor: number, applied: boolean): void {
    if (!Number.isFinite(floor)) {return;}
    const next = Math.max(floor, this.reseatFloors.get(playerId) ?? 0);
    this.reseatFloors.set(playerId, next);
    if (applied) {this.reseatAppliedFloors.set(playerId, Math.max(next, this.reseatAppliedFloors.get(playerId) ?? 0));}
  }

  private noteReseatFloor(playerId: string, data: ServerMessage): void {
    const floor = (data as ServerMessage & { reseatMs?: number }).reseatMs;
    if (floor !== undefined) {this.setReseatFloor(playerId, floor, true);}
  }

  private reseatAlreadyApplied(playerId: string, data: ServerMessage): boolean {
    const floor = (data as ServerMessage & { reseatMs?: number }).reseatMs;
    return floor !== undefined && (this.reseatAppliedFloors.get(playerId) ?? -1) >= floor;
  }

  private reseatDuplicate(playerId: string, ev: number | undefined): boolean {
    if (ev === undefined) {return false;}
    const last = this.reseatEvs.get(playerId);
    if (last !== undefined && ev <= last) {return true;}
    this.reseatEvs.set(playerId, ev);
    return false;
  }

  private handlePlayerRespawn(data: Extract<ServerMessage, { type: 'playerRespawn' }>): void {
    if (this.reseatDuplicate(data.playerId, (data as ServerMessage & { ev?: number }).ev) || this.reseatAlreadyApplied(data.playerId, data)) {return;}
    this.noteReseatFloor(data.playerId, data);
    // Update REMOTE player in storage (local player respawn handled by callback)
    if (data.position) {
      this.h.upsertRemotePlayer(data.playerId, Object.assign({}, (rowPatch(WORLD_MODEL.player.events!.playerRespawn!, data as unknown as Record<string, unknown>) as Partial<RemotePlayerState>), {velocity: { x: 0, y: 0, z: 0 },isDead: false,health: data.health ?? 100}));
    }
    this.h.onPlayerRespawn?.(data.playerId, data.position, data.rotation, data.armorClass);
  }

  /** Seq gate for redundant hit copies: exact ordered fallback stays
   *  authoritative, while only contiguous volatile copies may fast-path. */
  private hitSeqGate(seq: number | undefined): 'dupe' | 'fresh' | 'late' | 'pass' {
    if (seq === undefined) {return 'pass';}
    if (this.hitSeqRing.includes(seq)) {
      // Expected redundancy traffic: three copies of every hit make exact
      // duplicates the normal case, so the census carries the count and
      // per-frame rows would drown the forensic log.
      dedupCensus.hitSeqDrops += 1;
      return 'dupe';
    }
    this.hitSeqRing.push(seq);
    if (this.hitSeqRing.length > 64) {this.hitSeqRing.shift();}
    // Reorder tolerance: hit edges are independent events - a hit is a
    // hit, no causal chain orders two hits on different victims. The old
    // monotone gap gate dropped any volatile copy that wasn't exactly
    // +1, converting the redundancy lane into a hit-LOSS lane precisely
    // when the reliable stream collapsed (harsh census: 572 gap drops,
    // zero victim feedback edges delivered). The ring dedupes exact
    // copies; reordered seqs pass with a 'late' mark so health adoption
    // can skip the stale fast-path write while feedback still lands.
    if (seq < this.hitSeqMax) {
      dedupCensus.hitSeqGapDrops += 1;
      return 'late';
    }
    this.hitSeqMax = seq;
    return 'fresh';
  }


  private eventPreReseat(targetId: string, serverMs: number | undefined): boolean {
    const floor = this.reseatFloors.get(targetId);
    // One-tick slack: reseatMs is the next frame boundary, so a same-tick
    // hit is causally ambiguous. Older hits are guaranteed pre-reseat and
    // must not rewrite the fresh life's health/vitals after a lane delay.
    return serverMs !== undefined && floor !== undefined && serverMs + SERVER_TICK_MS < floor;
  }

  private handlePlayerHit(data: Extract<ServerMessage, { type: 'playerHit' }>): void {
    const seqVerdict = this.hitSeqGate(data.seq);
    if (seqVerdict === 'dupe') {return;}
    const lateHit = seqVerdict === 'late' || undefined;
    // Ghost-delta surface: the server credited this hit on a rewind ghost
    // >1.5m off the victim's live truth - the "hit where nobody stood"
    // feel, named on the shooter's HUD via the complaint feed.
    if (data.gd != null && data.gd > 1.5 && data.shooterId === this.h.getLocalPlayerId()) {
      logger.warn(`ghost hit on ${data.targetId} - credited ${data.gd}m behind the live body`);
    }
    // gd distribution feeds the victim-rewind squeeze decision: the
    // server stamps every blast+beam hit since 2026-11-27, so this is
    // the full population shape, not just the complaint tail.
    if (data.gd != null) {
      const st = gdStats;
      st.n += 1; st.sum += data.gd;
      if (data.gd > st.max) {st.max = data.gd;}
      if (data.gd > 4) {st.over4 += 1;} else if (data.gd > 2) {st.over2 += 1;}
    }
    // Telemetry audit: did a prediction stamp precede this wire hit?
    // The confirm below consumes it, so the pending state must be read
    // first - a 'predicted:false' row names the reverse class (server
    // damage the client never predicted).
    const wasPredicted = hasPendingEcho(data.targetId);
    if (data.shooterId === this.h.getLocalPlayerId()) {this.h.confirmClaimHit(data.targetId, data.shotId, (data as { lane?: string }).lane, true, (data as { weapon?: number }).weapon);}
    if (this.eventPreReseat(data.targetId, (data as { serverMs?: number }).serverMs)) {
      dedupCensus.hitPreReseatDrops += 1;
      return;
    }
    checkHit(data.shotId, data.targetId, data.seq, data.damage);
    noteShotWt(data.shotId, data.weapon);
    recHit(data.shooterId, data.targetId, data.damage, wasPredicted, { lane: (data as { lane?: string }).lane, serverMs: (data as { serverMs?: number }).serverMs });
    if (data.targetId === this.h.getLocalPlayerId()) {this.h.lastHealthEventAt = Date.now();}
    // Update REMOTE player health in storage (local player health handled
    // by callback). A fresh hit also proves the server holds the target
    // alive - it never lands a hit on a dead player - so a record still
    // marked dead from a lost respawn edge un-sticks here instead of
    // waiting for the hash-diff heal. Late hits carry no such present-tense
    // proof: they happened, but death/newer damage may already have landed.
    if (!lateHit) {this.h.patchRemotePlayer(data.targetId, { health: data.health, isDead: false });}
    noteVictimRespawn(data.targetId);
    (this.h.onPlayerHit as PlayerHitWithEpoch | null)?.(data.shooterId, data.targetId, data.damage, data.health, data.armor, wasPredicted, data.shotId, data.gd, lateHit, (data as { serverMs?: number }).serverMs, (data as { lane?: string }).lane, data.weapon, data.br);
  }

  private handlePlayerKill(data: Extract<ServerMessage, { type: 'playerKill' }>): void {
    // A kill IS the confirm - the fatal blow arrives as playerKill, not
    // playerHit, so the pending ledger would warn phantom otherwise.
    const killWasPredicted = hasPendingEcho(data.targetId);
    // playerKill carries no shotId - the victim-only fallback consume
    // handles it; shot-aware consume rides the playerHit path.
    if (data.shooterId === this.h.getLocalPlayerId()) {this.h.confirmClaimHit(data.targetId);}
    recHit(data.shooterId, data.targetId, -1, killWasPredicted);
    // Update REMOTE player state (local player death handled by callback).
    // Same phantom-row guard as hits - a kill for a departed target must
    // not mint a stub corpse.
    const preReseat = this.eventPreReseat(data.targetId, (data as { serverMs?: number }).serverMs);
    if (preReseat) {dedupCensus.killPreReseatDrops += 1;}
    if (!preReseat) {
      this.h.patchRemotePlayer(data.targetId, { isDead: true, health: 0 });
      noteVictimDeath(data.targetId);
    }
    this.h.onPlayerKill?.(data.shooterId, data.targetId, { weapon: data.weapon, air: data.air, steal: data.steal, at: data.at, preReseat });
  }

  private widEventMissing(p: (typeof this.pendingWidEvents)[number]): number[] {
    let wids: number[] = [];
    if (p.hit) {wids = [p.hit.shooterWid, p.hit.targetWid];}
    else if (p.kill) {wids = [p.kill.shooterWid, p.kill.targetWid];}
    else if (p.proj) {wids = [p.proj.ownerWireId];}
    return wids.filter((wid): boolean => wid !== 0 && !this.wireIds.has(wid));
  }

  /** Retry wid-unresolved binary hits/kills - resolves once the roster
   *  learns the ids (wireIds delta, gameState seed) or drops with a warn
   *  past the staleness window. A queued hit that replays carries its
   *  original seq, so handlePlayerHit's dedup still applies. */
  private drainPendingWidEvents(): void {
    if (this.pendingWidEvents.length === 0) {return;}
    const now = Date.now();
    for (let i = this.pendingWidEvents.length - 1; i >= 0; i -= 1) {
      const p = this.pendingWidEvents[i]!;
      // Mints ride the same reliable broadcast - an unminted-wid event
      // resolves within a packet or two once seeded. Before the first
      // gameState, though, the event may already be post-seed server-side
      // and merely have won the cross-stream race: keep it for the join
      // window instead of manufacturing an orphan. Both windows sit far
      // below the 60s wireId reissue quiet window.
      const ttl = this.wireRosterSeeded ? 1500 : 10_000;
      if (now - p.at > ttl) {
        this.pendingWidEvents.splice(i, 1);
        if (p.proj) {this.projSpawnDupes.delete(`${p.proj.projId}:${p.proj.t}`);}
        let kind = 'projSpawn';
        if (p.hit) {kind = 'hit';} else if (p.kill) {kind = 'kill';}
        logger.warn('binary wid event orphaned', {
          kind,
          missing: this.widEventMissing(p),
          ageMs: Math.round(now - p.at),
          seeded: this.wireRosterSeeded,
          roster: this.wireIds.size,
          event: p.hit ?? p.kill ?? p.proj,
        });
        continue;
      }
      const run = this.widReplay(p);
      if (!run) {continue;}
      this.pendingWidEvents.splice(i, 1);
      run();
    }
  }

  /** Resolve one queued wid event against the roster; returns the dispatch
   *  closure (caller splices BEFORE running it - replay-once even if the
   *  handler throws) or null while its wids are still unminted. */
  private widReplay(p: (typeof this.pendingWidEvents)[number]): (() => void) | null {
    if (p.hit) {
      const targetId = this.wireIds.get(p.hit.targetWid);
      const shooterId = p.hit.shooterWid === 0 ? 'environment' : this.wireIds.get(p.hit.shooterWid);
      if (!targetId || !shooterId) {return null;}
      const h = p.hit;
      return (): void => { this.message({ type: 'playerHit', shooterId, targetId, damage: h.damage, health: h.health, armor: h.armor, seq: h.seq, shotId: h.shotId, gd: h.gd, lane: h.lane, weapon: h.weapon, br: h.br, serverMs: h.serverMs }); };
    }
    const k = p.kill;
    if (k) {
      const targetId = this.wireIds.get(k.targetWid);
      const shooterId = k.shooterWid === 0 ? 'environment' : this.wireIds.get(k.shooterWid);
      if (!targetId || !shooterId) {return null;}
      return (): void => { this.message({ type: 'playerKill', shooterId, targetId, weapon: k.weapon, streak: k.streak, air: k.air, steal: k.steal, at: k.at, serverMs: k.serverMs }); };
    }
    const s = p.proj!;
    if (this.projGoneDupes.has(s.projId)) {return (): void => undefined;}
    const ownerId = this.wireIds.get(s.ownerWireId);
    if (!ownerId) {return null;}
    return (): void => { this.h.onProjectileCreated?.(`sp-${s.projId}`, ownerId, s.position, s.velocity, s.weaponType, s.shotId, s.pellet, s.age, s.t, s.variant, s.bloomSeq); };
  }

  /** Routed through the NetworkManager seam so tests can wrap/count it. */
  handleCorrection(data: Extract<ServerMessage, { type: 'correction' }>): void {
    // Server rejected our position - snap to last valid state
    const p = data.position;
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) {
      logger.warn(`Server correction at seq ${data.seq} with malformed position - dropped`);
      return;
    }
    logger.warn(`Server correction at seq ${data.seq}: pos=(${p.x.toFixed(1)},${p.y.toFixed(1)},${p.z.toFixed(1)})`);
    this.h.ackPositionSeq(data.seq);
    this.h.onCorrection?.(data.seq, data.position, data.velocity, data.rotation, data.inputSeq, data.grounded);
  }
}
