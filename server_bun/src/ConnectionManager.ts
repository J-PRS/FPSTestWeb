import type { ServerWebSocket } from 'bun';
import type { WebSocketData, ServerMessage } from './types.ts';
import { logger } from './logger.ts';
import { wallNow } from './wallClock.ts';
import { wireTx, wireTxBin, wireClose, BIN_KIND } from './wireMeter.ts';
import { encodeBatch, encodeWireJson, decodeWireJson, tickFrameScratch, isEvScratch, SERVER_TICK_MS, WIRE_JSON, WIRE_TICK, WIRE_TICK_V1, WIRE_TICK_V3, WIRE_TICK_V4, WIRE_TICK_V5, WIRE_PROJSPAWN, WIRE_PROJGONE, WIRE_PROJBOUNCE, WIRE_HIT, WIRE_KILL, WIRE_JUMP, WIRE_JETPACK, WIRE_SHOT, WIRE_E_JUMP, WIRE_E_JET, WIRE_E_LANDED, WIRE_E_SHOT, WIRE_E_KNOCK, type TickFrameScratch } from '../../shared/wire.ts';

/** Tick frames are drop-safe (peers extrapolate), so a socket that can't
 *  drain must not queue them unboundedly -- a stalled connection otherwise
 *  grows memory while the player sees a worse-than-lossy feed. Above this
 *  backlog the frame is dropped before it hits the send queue. Only the
 *  tick hot path is gated; reliable control/ball traffic still queues. */
const MAX_TICK_BACKLOG = 256 * 1024;
/** Sparse keepalive on backlogged sockets -- every 4th tick rides through
 *  (~5Hz at 20Hz) instead of all-or-nothing silence. A congested-but-
 *  draining link keeps remotes alive at degrade cadence (interest
 *  philosophy: degrade, never cull); a truly dead reader still feeds the
 *  drown clock and closes on the same schedule. */
const SHED_KEEPALIVE = 4;
/** Intro-gate grace: ~3s at 20Hz. A join burst legitimately takes
 *  seconds to drain on a slow link -- 'held' is honest while it does.
 *  Past the grace it's a socket that never drains: degrade to the
 *  sparse lane rather than starving the client silently forever. */
const HELD_GRACE_TICKS = 60;

/** Join-burst hold: a freshly seated client's outbox carries gameState +
 *  rosters + wireIds (often >256KB) while its main thread is still busy
 *  loading the world -- every tick frame queued behind that burst is
 *  delivered stale or shed at the cap, and the seq gaps pollute loss
 *  telemetry with a pattern that isn't loss. Until the outbox first
 *  drains below this floor, tick frames are held (counted separately,
 *  not as drops); the seat's intro full window reseeds the basis either
 *  way, so nothing the client could have decoded is lost. */
const INTRO_DRAIN_FLOOR = 32 * 1024;

/** Drowned-client drain: tick frames shed at 256KB because they are
 *  superseding state. Durable reliable truth must instead drain or die
 *  with the socket - silently skipping it inside the window manufactures
 *  missing joins/leaves/hits while the connection still looks healthy.
 *  Past this mark we start the clock; a socket still drowned after
 *  SLOW_FOR_MS is closed so the client reclaims through grace. */
const DROWN_BYTES = 4 * 1024 * 1024;
const SLOW_FOR_MS = 5000;

/** Transient cues -- a muzzle flash, a jump, a knockback shove. A reclaiming
 *  socket replays the journal after possibly seconds of grace; a stale cue
 *  replays as a phantom effect, while skipping it costs nothing because the
 *  reclaim's gameState reseeds every truth these could feed. State events
 *  (joins, kills, flag/deploy/pickup edges, chat) always replay -- they carry
 *  durable fact a snapshot gap would lose. */
const VOLATILE_TYPES = new Set([
  'playerShot', 'jump', 'jetpack', 'knockback', 'playerHit',
  'projectileCreated', 'projectileDestroyed', 'claimAck',
]);

/** Periodic single-recipient echoes -- journaled, each one burns a slot of
 *  the fixed 1024-frame replay window for a truth only one player needs.
 *  At a full roster (~2Hz echo each) they'd churn the whole window in
 *  ~8-16s and evict broadcast truth (kills, flag edges, chat) a reclaimer
 *  actually misses. A dead socket can't consume them anyway: gameState
 *  reseeds health on reclaim, and live echoes self-repeat at 2Hz. */
// stateHash joins the periodic-echo ban for a second reason: replaying
// a seconds-old hash against a replica that kept moving reads as a
// phantom desync + a spurious heal request, and the probe self-repeats
// every 2s -- nothing a reclaim needs journaled. ping/pong too: each
// replayed ping earns a client pong (a reclaim burst tripped the
// rate limiter) and a stale echo would poison the transit EMA.
// gameState too: it's the largest frame type and a reclaimer's stale
// copy is always superseded by the fresh one sent right after replay --
// journaling it spends roster-sized replay bytes for nothing. uplinkStall
// is likewise a diagnosis of the DEAD lane only: replaying it after the
// reclaim rebuild manufactures a second, false rebuild nudge. intel and
// the roster/snapshot frames are superseding world pictures: the reclaim's
// fresh worldState is the only copy that can be true, so replaying a
// seconds-old one is pure visual pollution.
const NO_JOURNAL_TYPES = new Set(['yourHealth', 'yourCharge', 'yourAmmo', 'stateHash', 'ping', 'pong', 'srvPing', 'gameState', 'uplinkStall', 'intel', 'projRoster', 'snapshot', 'ballRoster', 'crawlRoster', 'pickupRoster', 'deployRoster']);
const VOLATILE_TTL_MS = 3000;
/** Binary edges whose loss cannot be papered over by a later periodic
 *  state echo. Projectile keyframes intentionally stay absent: they are
 *  superseding refresh state, while spawn/gone/hit are causal facts. */
const holdsCriticalBinary = (kind: number | undefined): boolean =>
  kind === WIRE_PROJSPAWN || kind === WIRE_PROJGONE || kind === WIRE_HIT;
const tickBinaryKind = (kind: number | undefined): boolean =>
  kind === WIRE_TICK || kind === WIRE_TICK_V1 || kind === WIRE_TICK_V3 || kind === WIRE_TICK_V4 || kind === WIRE_TICK_V5;
/** Frames worth preserving when a drowned socket's ordered batch is held.
 *  Ticks and keyframes are superseding refresh state: replaying a hundred
 *  stale copies after a 5s blackout would manufacture the rubberband the
 *  hold exists to prevent. Durable JSON/binary facts stay in order. */
const holdsOutboxFrame = (frame: Uint8Array): boolean => {
  if (tickBinaryKind(frame[1]) || frame[1] === WIRE_PROJBOUNCE) {return false;}
  if (frame[1] !== WIRE_JSON) {return true;}
  const type = /"type":"([^"]+)/.exec(decodeWireJson(frame) ?? '')?.[1];
  return type === undefined || (type !== 'stateHash' && !VOLATILE_TYPES.has(type));
};
/** Cosmetic lines -- notices, chat, warns. Their truth (scores, roster,
 *  gates) reseeds through the reclaim's gameState; the text itself is
 *  presentation, and replaying it re-fires banners + TTS from a dead
 *  tab's past. A short window still catches a brief flap's missed frag
 *  line, an F5 doesn't dump the stale feed. Kill/deploy/flag edges stay
 *  durable -- killCounts ride their deltas with no snapshot echo. */
const COSMETIC_TTL = new Map<string, number>([['matchNotice', 15_000], ['chat', 15_000], ['serverWarn', 15_000]]);
/** Broadcast JSON whose loss is undesirable but not world-truth critical.
 *  Everything outside this set and outside VOLATILE_TYPES is a durable
 *  lifecycle/edge fact and must drain-or-close rather than silently vanish. */
const NONCRITICAL_BROADCAST_JSON = new Set(['matchNotice', 'chat', 'serverWarn', 'stateHash']);
/** FPS_WIRESPY=1 -- emit-time wire forensics (which pids a keepalive/
 *  broadcast actually targets). Hoisted once: env reads on a per-frame
 *  hot path cost a map lookup every send. */
const WIRESPY = typeof process !== 'undefined' && Boolean(process.env.FPS_WIRESPY);

type JournalEntry = { seq: number; data: string | Uint8Array; only?: string; exclude?: string; volatile?: boolean; ttl?: number; at: number; kind?: string };
type JournalTombstone = Omit<JournalEntry, 'data'>;

const JOURNAL_BIN_KIND: Record<number, string> = {
  [WIRE_PROJSPAWN]: 'projspawn', [WIRE_PROJGONE]: 'projgone', [WIRE_PROJBOUNCE]: 'projbounce',
  [WIRE_HIT]: 'hit', [WIRE_KILL]: 'kill', [WIRE_JUMP]: 'jump', [WIRE_JETPACK]: 'jetpack', [WIRE_SHOT]: 'shot',
  [WIRE_E_JUMP]: 'ejump', [WIRE_E_JET]: 'ejet', [WIRE_E_LANDED]: 'elanded', [WIRE_E_SHOT]: 'eshot', [WIRE_E_KNOCK]: 'knockback',
};
const journalBinKind = (tag: number | undefined): string => JOURNAL_BIN_KIND[tag ?? -1] ?? `bin${tag ?? '?'}`;
const journalKindKey = (e: Pick<JournalEntry, 'kind' | 'volatile' | 'ttl'>): string => {
  const kind = (e.kind ?? 'unknown').replaceAll(':', '.');
  let lane = 'd';
  if (e.volatile === true) {lane = 'v';}
  else if (e.ttl !== undefined) {lane = 'c';}
  return `${lane}.${kind}`;
};
const journalExpired = (e: Pick<JournalEntry, 'ttl' | 'at'>, now: number): boolean =>
  e.ttl !== undefined && now - e.at > e.ttl;

export class ConnectionManager {
  /** uWS native fanout: identical payloads (reliable broadcasts, ball
   *  batches, proj edges) build the frame once and publish to every
   *  subscribed socket -- ~88% of send calls on a combat room collapse
   *  into one `server.publish` per frame. One fn PER Bun.serve listener:
   *  publish() only reaches subscribers of its own uWS server, so the
   *  direct-TLS listener needs its own entry or its sockets (marked
   *  pubbed, skipped by sendReliable) silently lose every async
   *  broadcast -- the missing-playerRespawn desync. Set in server.ts
   *  after each Bun.serve; absent in tests → the per-conn path stands. */
  static publishFns = new Set<(topic: string, data: string | Uint8Array) => number>();
  /** UDP volatile lane (native-shell clients): returns true when the
   *  tick frame rode out over the bound datagram lane -- the ws path is
   *  skipped entirely (control/reliable traffic never touches this).
   *  Set once in server.ts when FPS_UDP_PORT is live. */
  static udpSend: ((playerId: string, data: Uint8Array) => boolean) | undefined;
  /** Session-end hook -- unbinds the udp lane so a stale token dies with
   *  the session. Set alongside udpSend. */
  static onUnreg: ((playerId: string) => void) | undefined;
  /** Lane-alive probe for emit-time display ('ws+udp' scoreboard tier). */
  static udpLive: ((playerId: string) => boolean) | undefined;
  private topic?: string;
  /** Room tick clock for declared reseat causality. Events emitted between
   *  fanouts carry the NEXT tick as their floor: same-tick records may
   *  already encode pre-reseat truth, while one dropped post-reseat tick
   *  costs only 50ms. */
  serverMsOf?: () => number;
  /** Recent declared-reseat floor per victim, in room tick units. Tick
   *  frames carry the table for a few seconds so even a datagram that
   *  beats every redundant declared edge still self-classifies as
   *  post-reseat truth instead of an impossible jump. */
  private readonly reseatTickFloors = new Map<string, { floorTick: number; untilTick: number }>();

  reseatFloorOf(playerId: string, tickSeq: number): number | undefined {
    const r = this.reseatTickFloors.get(playerId);
    if (r === undefined) {return undefined;}
    if (tickSeq > r.untilTick) {this.reseatTickFloors.delete(playerId); return undefined;}
    return r.floorTick;
  }
  /** Pids whose socket took a subscribe (real uWS ws) -- adapters (wt/rtc
   *  lanes) never join the topic and keep per-conn sends. */
  private readonly pubbed = new Set<string>();
  /** One-subscriber topic per live socket. uWS publish() is an order of
   *  magnitude cheaper than the ws.send() wrapper even at fanout=1 on Bun
   *  1.4 (scratch bench: ~1us vs ~12-15us per 40B-1KB frame); routing the
   *  hot per-conn lane through it preserves one recipient while moving the
   *  send loop into the native topic path. Topics carry a process-unique
   *  generation rather than the player id, so a reclaim overlap can never
   *  duplicate frames into the stale socket still closing. */
  private readonly unicastTopics = new Map<string, string>();
  private static unicastSeq = 0;

  setTopic(topic: string): void { this.topic = topic; }

  /** Per-conn tick coalescing: between beginCollect/flushOutboxes every
   *  outbound frame queues per recipient; the flush ships ONE transport
   *  write per conn carrying [in-tick events..., tick frame] as a WIRE_BATCH.
   *  Outside the window sends stay immediate -- no latency change for
   *  async events (joins, reclaims, timers). The batch framing bytes
   *  (~4B/subframe) aren't metered; per-frame kind detail is kept by
   *  metering at queue time, not at the merged send. */
  private collecting = false;
  /** Armed by the first tick -- volatile cues arriving between flushes
   *  queue into the NEXT flush's batch instead of a send each (the
   *  cpuprofile's top line was per-event ws.send fanout). Non-ticking
   *  harnesses never arm it and keep the immediate path. */
  private ticksRunning = false;
  private readonly outbox = new Map<string, Uint8Array[]>();
  /** Batch-encode scratch -- ws.send consumes the bytes synchronously, so
   *  one growable buffer serves every conn's batch (per-conn arenas are
   *  for frames that OUTLIVE their encode, the batch doesn't). Test mocks
   *  that keep the sent Uint8Array MUST .slice() it -- a retained view
   *  silently rewrites to the next conn's batch (firstSeat flake). */
  private batchScratch = new Uint8Array(64 * 1024);
  /** Per-conn tick-frame arena -- the outbox RETAINS the encoded view
   *  until flush, so every conn needs its own buffer: a shared arena
   *  aliases every queued frame to the last-encoded one (the fanout
   *  encodes recipient A, queues the view, then recipient B's encode
   *  overwrites A's bytes mid-batch). One frame per conn per tick, so
   *  a per-conn arena is exactly enough. */
  private readonly frameArenas = new Map<string, TickFrameScratch>();
  frameArenaFor(pid: string): TickFrameScratch {
    let a = this.frameArenas.get(pid);
    if (!a) {a = tickFrameScratch(); this.frameArenas.set(pid, a);}
    return a;
  }
  /** Wall stamp captured once per collection window; buffered-sample caching
   *  only needs tick-window precision, not a native clock read per send. */
  private collectStamp = 0;
  beginCollect(at: number = wallNow()): void { this.collectStamp = at; this.collecting = true; this.ticksRunning = true; }
  private push(pid: string, frame: Uint8Array, frameStable = false): void {
    // evScratch views are only valid until the ring wraps (128 encodes)
    // -- a queued frame would otherwise flush as a DIFFERENT event
    // (a playerHit arriving as a knock: the missing-damage class).
    // Copy only what needs retention; immediate ws.send consumes the
    // scratch synchronously and stays alloc-free. Tick callers mark
    // frameStable because their per-conn arena already survives exactly
    // until this collect window flushes.
    const retained = !frameStable && isEvScratch(frame) ? frame.slice() : frame;
    let q = this.outbox.get(pid);
    if (!q) {q = []; this.outbox.set(pid, q);}
    q.push(retained);
  }
  /** Send-cost telemetry -- counts actual ws.send calls + elapsed inside
   *  flush so the per-call cost is measured, not guessed. Folded into
   *  room metrics; cleared on read. */
  sendsCount = 0;
  sendsNs = 0;
  /** Flush counter -- the tick frame's per-conn drown gate samples
   *  buffered every 4th flush (~200ms) instead of every send: the
   *  native getBufferedAmount read was inside the measured ~26us
   *  ws.send cost, and the 5s drown window doesn't need 20Hz reads. */
  private flushCount = 0;
  /** Spaced transport duplicates for correctness-critical projectile edges.
   *  Kept in the tick flush rather than one timer per shot/recipient. */
  private redundantRetries: { due: number; pid: string; ws: ServerWebSocket<WebSocketData>; data: Uint8Array }[] = [];
  private flushRedundantRetries(): void {
    for (let i = this.redundantRetries.length - 1; i >= 0; i -= 1) {
      const r = this.redundantRetries[i]!;
      if (r.due > this.flushCount) {continue;}
      this.redundantRetries.splice(i, 1);
      if (this.connections.get(r.pid) === r.ws && r.ws.readyState === 1 && this.sendVolatileDirect(r.pid, r.ws, r.data)) {
        wireTxBin(r.pid, r.data.byteLength, r.data[1]!);
      }
    }
  }
  flushOutboxes(): void {
    this.collecting = false;
    this.flushCount += 1;
    this.flushRedundantRetries();
    for (const [pid, q] of this.outbox) {
      // Persistent queue -- the array survives the flush (length reset),
      // so a steady fleet allocates zero outbox objects per tick.
      if (q.length === 0) {continue;}
      const ws = this.connections.get(pid);
      if (!ws || ws.readyState !== 1) {q.length = 0; continue;}
      // A socket already marked drowned must not lose the durable control
      // events sharing this batch. Hold the whole ordered batch until the
      // next drain sample; if the socket never drains, the drown clock
      // closes it and reclaim replays the journal instead of pretending
      // the frames were delivered. The buffered-byte probe still runs only
      // every fourth flush - the 5s window does not need 20Hz reads.
      const marked = ws.data?.slowSince !== undefined;
      const held = (marked && (this.flushCount & 3) !== 0)
        || ((this.flushCount & 3) === 0 && this.drownCheck(pid, ws) !== 'ok');
      if (held) {
        let w = 0;
        for (const frame of q) {
          if (holdsOutboxFrame(frame)) {q[w] = frame; w += 1;}
        }
        q.length = w;
        if (w > 0) {this.onReliableHeld?.(pid);}
        continue;
      }
      const t0 = process.hrtime.bigint();
      const status = this.sendWire(pid, ws, q.length === 1 ? q[0]! : encodeBatch(q, this.batchScratch));
      this.sendsNs += Number(process.hrtime.bigint() - t0);
      this.sendsCount += 1;
      if (status === 0) {
        this.reliableDropped += 1;
        this.onReliableDropped?.(pid);
        try { ws.close(1011, 'reliable drop'); } catch { /* already closing */ }
      }
      q.length = 0;
    }
  }

  /** Register→intro-gate-open span -- how long the join burst takes to
   *  drain under load (the "playable" point, not just first gameState). */
  private introAt = new Map<string, number>();
  /** Fires once per seat when the intro gate opens; room folds it into
   *  health counters. */
  onIntroDrained?: (playerId: string, ms: number) => void;

  private connections: Map<string, ServerWebSocket<WebSocketData>> = new Map();
  /** Pids whose post-join outbox has drained once -- the tick intro gate
   *  holds frames until the join burst clears, not just on first seat. */
  private tickDrained: Set<string> = new Set();

  /** Inbound flood control (Bun 1.4 ws.pause): a tripped rate-limit
   *  socket stops dispatching entirely -- the kernel buffers its frames,
   *  zero parse/validate cost for the window. resume() fires on the
   *  live check only; a socket that died mid-pause is simply gone. */
  private floodTimers = new Map<string, ReturnType<typeof setTimeout>>();
  floodPause(playerId: string, ms: number): void {
    const ws = this.connections.get(playerId);
    if (!ws) {return;}
    // Bun ≥1.4 runtime API -- the installed bun-types predates it, and
    // adapters/test fakes may not carry it at all.
    const sock = ws as unknown as { pause?: () => void; resume?: () => void };
    const resume = sock.resume?.bind(sock);
    if (!sock.pause || !resume) {return;}
    sock.pause();
    const prev = this.floodTimers.get(playerId);
    if (prev) {clearTimeout(prev);}
    this.floodTimers.set(playerId, setTimeout((): void => {
      this.floodTimers.delete(playerId);
      if (ws.readyState === 1) {resume();}
    }, ms).unref());
  }

  // Offset cursor (Socket.IO connection-state-recovery shape): every
  // reliable JSON frame carries a room-scoped `ev` seq, and the last N
  // frames sit in a journal. A reclaim presents the last seq it processed
  // and we replay only what its dead socket missed -- cheaper than a blind
  // resnapshot and it preserves event causality. Binary lanes (ticks,
  // ball segments) skip the journal: ticks are drop-safe and the reclaim's
  // gameState+ballRoster already reseeds ball truth.
  private outSeq = 0;
  /** JSON frames AND opt-in binary events share the journal + one ev seq
   *  space -- replay preserves causal order regardless of lane. */
  private journal: JournalEntry[] = [];
  /** Metadata for evicted journal rows. The data is gone, but replay can
   *  still count exactly which durable facts a reclaim missed instead of
   *  treating unjournaled ev sequence holes as lost events. */
  private journalTombstones: JournalTombstone[] = [];
  static readonly JOURNAL_MAX = 2048;
  // shortcut: tombstones are capped; a client absent long enough to overflow
  // this window is outside the reconnect grace path anyway.
  static readonly TOMBSTONE_MAX = 16_384;
  /** splice(0,1) per push at saturation memmoves the whole journal every
   *  frame -- evict in chunks so the copy amortizes. Cap is a steady-state
   *  target, not a hard bound; replay ordering and oldest-seq lookup are
   *  unchanged. */
  static readonly JOURNAL_EVICT_CHUNK = 128;
  /** Frames evicted from the journal before any in-flight reclaim could
   *  replay them -- a gap the reclaiming client can never see again, so a
   *  nonzero count means a silent desync happened. The room folds this
   *  into its health counters; the owner can bump a tag on each wrap. */
  journalDropped = 0;
  onJournalWrap?: (dropped: number, byKind?: ReadonlyMap<string, number>) => void;
  /** TTL-expired volatile/cosmetic rows pruned before they can crowd
   *  replayable durable facts out of the journal. Not a loss counter. */
  journalExpiredCount = 0;
  onJournalExpire?: (expired: number, byKind?: ReadonlyMap<string, number>) => void;
  /** Frames a reclaim asked for that were already evicted -- the client
   *  gets gameState truth but loses event history (kills, flag edges,
   *  chat). Counted so an undersized journal is visible, not silent. */
  reclaimGap = 0;
  onReclaimGap?: (playerId: string, missed: number, byKind?: ReadonlyMap<string, number>) => void;
  /** Sockets closed by the drown drain -- room health counts each via the
   *  callback so a pathological client shows up in the counters, not
   *  just the close log. */
  onDrowned?: (playerId: string) => void;
  /** Reliable frames uWS refused outright (send()===0, past the 16MB
   *  backpressureLimit). Rare under our own 4MB drown cap, but a real
   *  silent-loss channel: the client stays connected while truth
   *  evaporates. Counted like drowned sockets. */
  reliableDropped = 0;
  onReliableDropped?: (playerId: string) => void;
  /** Durable reliable frames deferred because their socket is inside the
   *  short drown window. Dropping them silently manufactures zombies and
   *  missing lifecycle truth; holding them until drain-or-close preserves
   *  the same ordered truth TCP would have delivered. */
  onReliableHeld?: (playerId: string) => void;
  /** Transient cues intentionally skipped while drowned. Unlike durable
   *  facts, a seconds-late jump/flash is visual pollution even when it
   *  eventually arrives. */
  onVolatileDrowned?: (playerId: string) => void;

  /** Raw buffered-amount sample per reliable send -- the room folds it
   *  into a bufMax gauge. Drown only fires past the cap; this surfaces
   *  the approach (a socket drowning for seconds before it dies). */
  onBuffered?: (playerId: string, bytes: number) => void;

  /** Reliable-lane sends all funnel through here on the way to a socket.
   *  A transient spike (reclaim replay burst) just starts the clock and
   *  drains under the hysteresis; a dead reader holds the mark and gets
   *  closed. While marked, durable frames wait server-side instead of
   *  either inflating the transport buffer or vanishing silently. */
  private drownCheck(playerId: string, ws: ServerWebSocket<WebSocketData>): 'ok' | 'drowned' {
    const buffered = (ws as unknown as { getBufferedAmount?(): number }).getBufferedAmount?.() ?? 0;
    // Sockets without a data slot (test mocks) can't carry the mark --
    // buffered is also 0 there, so there's nothing to track anyway.
    if (!ws.data) {return 'ok';}
    if (buffered > 0) {this.onBuffered?.(playerId, buffered);}
    if (buffered < DROWN_BYTES) {
      ws.data.slowSince = undefined;
      return 'ok';
    }
    const since = ws.data.slowSince;
    if (since === undefined) {
      ws.data.slowSince = wallNow();
      return 'ok'; // first sighting -- could be the reclaim burst
    }
    if (wallNow() - since < SLOW_FOR_MS) {return 'drowned';}
    logger.warn('closing drowned socket', { playerId, buffered, slowMs: wallNow() - since });
    this.onDrowned?.(playerId);
    try { ws.close(1011, 'slow client'); } catch { /* already closing */ }
    return 'drowned';
  }

  /** Reliable-lane send with status check. `send()` returns >0 sent,
   *  -1 queued under backpressure, 0 DROPPED -- and a dropped reliable
   *  frame is the exact "pickup/damage silently missing" bug: the
   *  socket stays open while events vanish, and the journal only
   *  replays on reclaim. A drop means this socket can't be trusted:
   *  close it so the client reclaims and replays honestly. */
  /** Hot per-conn write: prefer the socket's one-subscriber uWS topic.
   *  Bun's ws.send wrapper measured ~12-15us per invocation while
   *  server.publish() to a single subscriber measured ~1us and delivered
   *  every frame in the scratch bench. The same scratch lane verified
   *  alternating cross-topic publish order, copy-before-return frame
   *  ownership, and send-like backpressure statuses (+bytes/-1 queued/0
   *  dropped) behind a non-reading client. Multiple publish fns exist only
   *  because plaintext/TLS listeners do not share topic tables; exactly
   *  one owns the subscriber, so any nonzero status is the real send
   *  result and zeros from the other listener are just no-subscriber
   *  misses. Falls back to direct send for adapters/tests. */
  private sendWire(playerId: string, ws: ServerWebSocket<WebSocketData>, data: string | Uint8Array): number {
    const topic = this.unicastTopics.get(playerId);
    if (topic !== undefined && ConnectionManager.publishFns.size > 0) {
      let status = 0;
      for (const pub of ConnectionManager.publishFns) {
        const st = pub(topic, data);
        if (st !== 0) {status = st;}
      }
      return status;
    }
    return ws.send(data);
  }

  private sendReliable(playerId: string, ws: ServerWebSocket<WebSocketData>, data: string | Uint8Array, kind?: string): void {
    wireTx(playerId, typeof data === 'string' ? Buffer.byteLength(data) : data.byteLength,
      kind ?? (typeof data === 'string' ? `j:${/^.{0,30}?"type":"?([a-zA-Z]+)/.exec(data)?.[1] ?? '?'}` : BIN_KIND[data[1]!]!));
    const status = this.sendWire(playerId, ws, data);
    if (status === 0) {
      this.reliableDropped += 1;
      this.onReliableDropped?.(playerId);
      logger.warn('reliable frame dropped by transport -- closing to force reclaim', { playerId });
      try { ws.close(1011, 'reliable drop'); } catch { /* already closing */ }
    }
  }

  private pushJournal(entry: JournalEntry): void {
    this.journal.push(entry);
    if (this.journal.length <= ConnectionManager.JOURNAL_MAX + ConnectionManager.JOURNAL_EVICT_CHUNK) {return;}
    const now = wallNow();
    // Expired rows are already invisible to replay; letting them occupy
    // ring slots evicts durable facts early under redundant-hit combat volume.
    const live: JournalEntry[] = [];
    const expiredByKind = new Map<string, number>();
    let expired = 0;
    for (const e of this.journal) {
      if (!journalExpired(e, now)) {live.push(e); continue;}
      expired += 1;
      const key = journalKindKey(e);
      expiredByKind.set(key, (expiredByKind.get(key) ?? 0) + 1);
    }
    if (expired > 0) {
      this.journal = live;
      this.journalExpiredCount += expired;
      this.onJournalExpire?.(expired, expiredByKind);
    }
    if (this.journal.length <= ConnectionManager.JOURNAL_MAX + ConnectionManager.JOURNAL_EVICT_CHUNK) {return;}
    const n = this.journal.length - ConnectionManager.JOURNAL_MAX;
    const dropped = this.journal.splice(0, n);
    const droppedByKind = new Map<string, number>();
    for (const e of dropped) {
      this.journalTombstones.push({ seq: e.seq, only: e.only, exclude: e.exclude, volatile: e.volatile, ttl: e.ttl, at: e.at, kind: e.kind });
      const key = journalKindKey(e);
      droppedByKind.set(key, (droppedByKind.get(key) ?? 0) + 1);
    }
    if (this.journalTombstones.length > ConnectionManager.TOMBSTONE_MAX) {
      this.journalTombstones.splice(0, this.journalTombstones.length - ConnectionManager.TOMBSTONE_MAX);
    }
    this.journalDropped += n;
    this.onJournalWrap?.(n, droppedByKind);
  }

  private frame(msg: ServerMessage, only?: string, exclude?: string): { data: string; kind: string } {
    this.outSeq += 1;
    const seq = this.outSeq;
    // Stamp in place -- every call site passes a fresh literal, so the
    // Object.assign({msg, ev}) clone was a throwaway per send (~1-2K/s).
    (msg as { ev?: number }).ev = seq;
    const {type} = (msg as { type: string });
    if ((type === 'teleport' || type === 'playerRespawn') && this.serverMsOf !== undefined) {
      const floorMs = this.serverMsOf() + SERVER_TICK_MS;
      (msg as { reseatMs?: number }).reseatMs ??= floorMs;
      const {playerId} = (msg as { playerId?: string });
      if (playerId !== undefined) {
        const floorTick = Math.ceil(floorMs / SERVER_TICK_MS);
        this.reseatTickFloors.set(playerId, { floorTick, untilTick: floorTick + 120 });
      }
    }
    const data = JSON.stringify(msg);
    if (!NO_JOURNAL_TYPES.has((msg as { type: string }).type)) {
      const volatile_ = VOLATILE_TYPES.has((msg as { type: string }).type);
      const ttl = volatile_ ? VOLATILE_TTL_MS : COSMETIC_TTL.get((msg as { type: string }).type);
      this.pushJournal({ seq, data, only, exclude, volatile: volatile_, ttl, at: wallNow(), kind: (msg as { type: string }).type });
    }
    return { data, kind: `j:${(msg as { type: string }).type}` };
  }

  /** Binary events opt INTO the journal at call time (playerHit etc --
   *  they're the combat stream a reclaim must replay; ticks/ball segs
   *  stay drop-safe and skip). Shares the ev seq space so replay order
   *  matches live order. */
  private journalBinary(data: Uint8Array, only?: string, exclude?: string, volatile_ = false): void {
    this.outSeq += 1;
    // slice() -- emit-time frames live in the shared evScratch ring and
    // recycle after ~128 encodes; the journal retains until replay.
    this.pushJournal({ seq: this.outSeq, data: data.slice(), only, exclude, volatile: volatile_, ttl: volatile_ ? VOLATILE_TTL_MS : undefined, at: wallNow(), kind: journalBinKind(data[1]) });
  }

  /** Reclaim replay -- frames addressed to everyone or to this player that
   *  arrived after their last processed seq. Runs before the handshake
   *  reply so gameState remains the final word on truth. */
  replayTo(playerId: string, ws: ServerWebSocket<WebSocketData>, fromSeq: number): number {
    const now = wallNow();
    let n = 0, skippedStale = 0;
    const oldest = this.journal.length > 0 ? this.journal[0]!.seq : this.outSeq + 1;
    // Cork the burst: replay fires up to ~1024 sends back-to-back --
    // batching them costs one flush instead of one syscall each.
    // (Test mocks have no cork -- flush unbatched there.)
    const stale = (e: JournalTombstone): boolean => journalExpired(e, now);
    const addressed = (e: JournalTombstone): boolean =>
      (e.only === undefined || e.only === playerId) && e.exclude !== playerId;
    const eligible = (e: JournalTombstone): boolean =>
      e.seq > fromSeq && !stale(e) && addressed(e);
    // Sequence numbers are not frame existence: no-journal echoes consume
    // ev values too. Count only tombstones of real journaled frames this
    // recipient can no longer replay, attributed by durability + wire kind
    // or the aggregate stays a meaningless soup of hits, chat, and rosters.
    let missed = 0;
    const missedByKind = new Map<string, number>();
    const noteMissed = (e: JournalTombstone): void => {
      missed += 1;
      const key = journalKindKey(e);
      missedByKind.set(key, (missedByKind.get(key) ?? 0) + 1);
    };
    for (const e of this.journalTombstones) {
      if (e.seq < oldest && eligible(e)) {noteMissed(e);}
    }
    let truncated = 0;
    const pump = (): void => {
      for (const e of this.journal) {
        if (e.seq <= fromSeq) {continue;}
        if (stale(e)) {skippedStale += 1; continue;}
        if (!eligible(e)) {continue;}
        // Replay rides the same backpressure path as live sends -- a
        // drowning socket gets its clock started (or closed) instead of
        // being re-flooded and silently dropping frames.
        if (this.drownCheck(playerId, ws) !== 'ok') {
          // The un-replayed tail was eligible for this recipient but never
          // sent -- count it as a reclaim gap or the client's seq watermark
          // silently jumps past kills/chat it never saw.
          for (const rest of this.journal) {
            if (rest.seq < e.seq || !eligible(rest)) {continue;}
            noteMissed(rest); truncated += 1;
          }
          break;
        }
        this.sendReliable(playerId, ws, e.data);
        n += 1;
      }
    };
    if (typeof ws.cork === 'function') { ws.cork(pump); } else { pump(); }
    if (missed > 0) {
      this.reclaimGap += missed;
      this.onReclaimGap?.(playerId, missed, missedByKind);
    }
    if (n > 0 || skippedStale > 0 || truncated > 0) {logger.info('reclaim replay', { playerId, fromSeq, replayed: n, skippedStale, truncated });}
    return n;
  }

  register(playerId: string, ws: ServerWebSocket<WebSocketData>): void {
    this.connections.set(playerId, ws);
    this.introAt.set(playerId, wallNow());
    this.tickDrained.delete(playerId); // joins re-arm the intro hold
    this.heldPhase.delete(playerId);   // ...and its grace count
    if (ConnectionManager.publishFns.size > 0 && typeof ws.subscribe === 'function') {
      const unicast = `u${(ConnectionManager.unicastSeq += 1)}`;
      ws.subscribe(unicast);
      this.unicastTopics.set(playerId, unicast);
      if (this.topic) {
        ws.subscribe(this.topic);
        this.pubbed.add(playerId);
      }
    }
    logger.info(`Connection registered`, { playerId, total: this.connections.size });
  }

  unregister(playerId: string): void {
    const ws = this.connections.get(playerId);
    if (ws) {
      this.connections.delete(playerId);
      this.introAt.delete(playerId);
      this.tickDrained.delete(playerId);
      this.pubbed.delete(playerId);
      this.drownSweepAt.delete(playerId);
      this.shedPhase.delete(playerId);
      this.heldPhase.delete(playerId);
      this.outbox.delete(playerId);
      this.frameArenas.delete(playerId);
      this.bufSampleAt.delete(playerId);
      this.bufSampleVal.delete(playerId);
      const ft = this.floodTimers.get(playerId);
      if (ft) {clearTimeout(ft); this.floodTimers.delete(playerId);}
      if (this.topic && typeof ws.unsubscribe === 'function') {ws.unsubscribe(this.topic);}
      const unicast = this.unicastTopics.get(playerId);
      if (unicast !== undefined && typeof ws.unsubscribe === 'function') {ws.unsubscribe(unicast);}
      this.unicastTopics.delete(playerId);
      wireClose(playerId); // drop the /wire conn entry -- ghosts otherwise list forever
      ConnectionManager.onUnreg?.(playerId);
      logger.info(`Connection unregistered`, { playerId, total: this.connections.size });
    }
  }

  sendToPlayer(playerId: string, msg: ServerMessage): void {
    // Journal BEFORE delivery -- a frame aimed at a dead/grace socket is
    // exactly what reclaim replay must find later.
    const f = this.frame(msg, playerId);
    // Clock probes never join the collect batch: a tick batch that
    // outgrows one datagram falls to the reliable stream, where the
    // stamp queues head-of-line behind game state and measures queue
    // depth into the clock instead of the wire. Direct sends hit the
    // transport's datagram sniff instead.
    const t = (msg as { type: string }).type;
    const ws = this.connections.get(playerId);
    const marked = ws?.data?.slowSince !== undefined;
    if (marked && VOLATILE_TYPES.has(t)) {
      this.onVolatileDrowned?.(playerId);
      return;
    }
    if (t !== 'ping' && t !== 'pong' && t !== 'srvPing'
        && (this.collecting || (this.ticksRunning && VOLATILE_TYPES.has(t)))) {
      this.push(playerId, encodeWireJson(f.data));
      wireTx(playerId, f.data.length, f.kind);
      return;
    }
    if (WIRESPY && (msg as { type?: string }).type === 'ping') {
      logger.warn('wirespy pingTick', { playerId, wsFound: Boolean(ws), rs: ws?.readyState });
    }
    if (!ws || ws.readyState !== 1) {return;}
    if (this.drownCheck(playerId, ws) === 'ok') {
      this.sendReliable(playerId, ws, f.data, f.kind);
      return;
    }
    // A just-closed drowned socket heals through reclaim replay. While it
    // is merely inside the drain window, durable facts join the ordered
    // outbox instead of vanishing; transient cues are the one droppable class.
    if (ws.readyState === 1 && !VOLATILE_TYPES.has(t)) {
      this.push(playerId, encodeWireJson(f.data));
      wireTx(playerId, f.data.length, f.kind);
    } else if (ws.readyState === 1) {
      this.onVolatileDrowned?.(playerId);
    }
  }

  /** Binary hot-path frames (tickUpdate) -- no JSON.stringify. On WS
   *  this is the single TCP stream; on WT the adapter sends small tick
   *  frames as atomic QUIC datagrams because superseded state must not
   *  head-of-line behind retransmissions. Correctness-critical recovery
   *  copies pair the ordered reliable lane with one best-effort volatile copy. */
  /** Returns 'sent' | 'held' | 'backlogged' | 'sparse' | 'gone' -- 'held'
   *  is the intro gate (counted separately, not a loss); 'backlogged' is
   *  a real shed; 'sparse' is the 1-in-SHED_KEEPALIVE keepalive that still
   *  rode through on a backlogged socket (sent, but the socket is
   *  degraded); a closing socket isn't a dropped frame. `frameStable` is
   *  only for tick frames encoded into the recipient's per-conn arena:
   *  those bytes cannot be rewritten before the same collect window
   *  flushes, so the hot path skips the evScratch ring classification. */
  private sendVolatileDirect(playerId: string, ws: ServerWebSocket<WebSocketData>, data: Uint8Array): boolean {
    if (ConnectionManager.udpSend?.(playerId, data) === true) {return true;}
    return (ws as unknown as { sendVolatile?(frame: Uint8Array): boolean }).sendVolatile?.(data) === true;
  }

  /** Correctness-critical combat edges are latency-critical too: the
   *  reliable copy remains authoritative, while identical volatile copies
   *  bypass reliable retransmission/HoL delay. Projectile lifecycle needs
   *  an explicit client dedupe capability; hit edges are already idempotent
   *  through their monotone seq on every binary-hit-capable client. */
  private sendRedundantVolatile(playerId: string, ws: ServerWebSocket<WebSocketData>, data: Uint8Array, capOk = false): void {
    const caps = ws.data.clientCaps;
    let ok = false;
    if (data[1] === WIRE_PROJSPAWN) {ok = caps?.projspawnDup === 1;}
    else if (data[1] === WIRE_PROJGONE) {ok = caps?.projgoneDup === 1;}
    else if (data[1] === WIRE_PROJBOUNCE) {ok = caps?.projbounceDup === 1;}
    else if (data[1] === WIRE_HIT) {ok = data.byteLength >= 19 && (data[14]! & 2) !== 0;} // seq flag
    else if (data[1] === WIRE_JSON) {ok = capOk;} // reseat relay - caller already checked the type bit
    if (!ok) {return;}
    if (this.sendVolatileDirect(playerId, ws, data)) {wireTxBin(playerId, data.byteLength, data[1]!);}
    // One co-located copy still dies inside the same loss burst. Spaced
    // copies are transport-only duplicates: the client dedupes identical
    // bytes, while the reliable copy remains the authoritative fallback.
    // Copy the frame because hot-path encoders reuse their scratch arenas.
    const retry = data.slice();
    // Flushes run at tick cadence (~50ms): +2/+4 spacing lands near
    // 100/200ms without per-shot timer churn.
    if (this.ticksRunning) {
      this.redundantRetries.push(
        { due: this.flushCount + 2, pid: playerId, ws, data: retry },
        { due: this.flushCount + 4, pid: playerId, ws, data: retry },
      );
    }
  }

  private sendRedundantVolatileBroadcast(data: Uint8Array, exclude?: string): void {
    if (data[1] !== WIRE_PROJSPAWN && data[1] !== WIRE_PROJGONE && data[1] !== WIRE_PROJBOUNCE && data[1] !== WIRE_HIT) {return;}
    this.connections.forEach((ws, pid): void => {
      if (pid !== exclude && ws.readyState === 1) {this.sendRedundantVolatile(pid, ws, data);}
    });
  }

  sendBinaryToPlayer(playerId: string, data: Uint8Array, frameStable = false, forceReliable = false, volatileCopy = false): 'sent' | 'held' | 'backlogged' | 'sparse' | 'gone' {
    const ws = this.connections.get(playerId);
    if (!ws || ws.readyState !== 1) {return 'gone';}
    const buffered = this.bufferedOf(playerId, ws);
    // UDP/WT volatile session: superseding tick frames ride the lossy
    // lane outright -- before the outbox/collect path so they never queue
    // behind reliable in-tick events. Routing after the batch is too late:
    // the outer WIRE_BATCH hides the tick type and reintroduces exactly
    // the head-of-line stall the volatile lane exists to avoid. Recovery
    // fulls may ask for the reliable backup lane instead: volatile loss is
    // exactly the condition they exist to heal.
    if (!forceReliable && this.sendVolatileDirect(playerId, ws, data)) {return 'sent';}
    if (!this.tickDrained.has(playerId)) {
      const gated = this.introGate(playerId, ws, data, buffered, frameStable);
      if (gated !== 'open') {return gated;}
    }
    if (buffered > MAX_TICK_BACKLOG) {return this.sparseOrShed(playerId, ws, data, frameStable);}
    return this.sendBinaryAccepted(playerId, ws, data, frameStable, forceReliable, volatileCopy);
  }

  /** Intro drain gate. 'open' means this sample also opened the gate. */
  private introGate(playerId: string, ws: ServerWebSocket<WebSocketData>, data: Uint8Array, buffered: number, frameStable: boolean): 'held' | 'backlogged' | 'sparse' | 'open' {
    if (buffered > INTRO_DRAIN_FLOOR) {
      const h = (this.heldPhase.get(playerId) ?? 0) + 1;
      this.heldPhase.set(playerId, h);
      // Held PAST the grace isn't a fresh join catching up -- it never
      // drains at all. Pinning it at 'held' starves the client of every
      // tick AND never starts the drown clock (the bigSoak alive-but-
      // stalled signature): degrade it to the sparse lane like a backlog.
      if (h > HELD_GRACE_TICKS) {return this.sparseOrShed(playerId, ws, data, frameStable);}
      return 'held';
    }
    this.heldPhase.delete(playerId);
    this.tickDrained.add(playerId); // first clean sample -- gate opens
    const introT0 = this.introAt.get(playerId);
    if (introT0 !== undefined) {this.introAt.delete(playerId); this.onIntroDrained?.(playerId, wallNow() - introT0);}
    return 'open';
  }

  /** A frame that survived the backlog gates: recovery may choose its
   *  transport-specific backup lane, ordinary binary takes collect/direct reliable. */
  private sendBinaryAccepted(playerId: string, ws: ServerWebSocket<WebSocketData>, data: Uint8Array, frameStable: boolean, forceReliable: boolean, volatileCopy: boolean): 'sent' {
    this.strained.delete(playerId); // clean sample drains the marker
    if (forceReliable) {
      // Only full reseeds may carry a volatile copy. Copying later deltas
      // too would let a fresh datagram overtake the still-unseen reliable
      // reseed and make the client drop that reseed as stale.
      if (volatileCopy && this.sendVolatileDirect(playerId, ws, data)) {wireTxBin(playerId, data.byteLength, data[1]!);}
      const wt = ws as unknown as { sendRecoveryBinary?(frame: Uint8Array): boolean; sendReliableBinary?(frame: Uint8Array): boolean };
      if ((wt.sendRecoveryBinary?.(data) ?? wt.sendReliableBinary?.(data)) === true) {
        wireTxBin(playerId, data.byteLength, data[1]!);
        return 'sent';
      }
    }
    wireTxBin(playerId, data.byteLength, data[1]!);
    if (this.collecting) {this.push(playerId, data, frameStable); return 'sent';}
    this.sendWire(playerId, ws, data);
    return 'sent';
  }

  /** Over-cap lane: SHED_KEEPALIVE-1 of N frames shed, the Nth rides
   *  through at degrade cadence. Backlogged sockets ALSO feed the drown
   *  clock -- the cap sheds frames but a reader that never drains must
   *  still be closed, or a tick-only client lingers below DROWN_BYTES. */
  private sparseOrShed(playerId: string, ws: ServerWebSocket<WebSocketData>, data: Uint8Array, frameStable = false): 'backlogged' | 'sparse' {
    this.strained.add(playerId); // fanout reads this: strained conns get a halved record cap
    this.drownCheck(playerId, ws);
    const n = (this.shedPhase.get(playerId) ?? 0) + 1;
    if (n < SHED_KEEPALIVE) {this.shedPhase.set(playerId, n); return 'backlogged';}
    this.shedPhase.set(playerId, 0);
    wireTxBin(playerId, data.byteLength, data[1]!);
    if (this.collecting) {this.push(playerId, data, frameStable);} else {this.sendWire(playerId, ws, data);}
    return 'sparse';
  }

  /** Correctness-critical binary (ball segments) -- always the reliable
   *  lane. A dropped segment is a resync the client free-runs blind for
   *  ~1.2s, which is exactly the rubberband pattern; a dropped tick frame
   *  is just interpolation noise. At ~50B × ~10/s per ball this is cheap.
   *  Still rides the drown check: a stalled reader otherwise queues
   *  segments forever and -- since ticks ride the capped lane -- a
   *  binary-only client would never even start the drain clock. The
   *  reclaim's ballRoster reseeds ball truth, so the skip is honest. */
  /** Pubbed sockets skip per-conn sends, but the drown clock still needs
   *  a buffered sample -- once per DROWN_SWEEP_MS per conn, not per frame
   *  (a native getBufferedAmount per broadcast×conn was a hot remnant). */
  private drownSweepAt = new Map<string, number>();
  /** getBufferedAmount is a native call -- sampling it per send frame was
   *  a cpuprofile line at 1k conns. Cached while `collecting` (the batched
   *  tick window, ≤50ms -- the shed/held gates tolerate that staleness;
   *  outside the window every read is fresh, per the intro-gate tests). */
  private bufSampleAt = new Map<string, number>();
  private bufSampleVal = new Map<string, number>();
  private bufferedOf(pid: string, ws: ServerWebSocket<WebSocketData>): number {
    if (!this.collecting) {
      return (ws as unknown as { getBufferedAmount?(): number }).getBufferedAmount?.() ?? 0;
    }
    const now = this.collectStamp;
    if (now - (this.bufSampleAt.get(pid) ?? -1e12) < 50) {return this.bufSampleVal.get(pid) ?? 0;}
    const v = (ws as unknown as { getBufferedAmount?(): number }).getBufferedAmount?.() ?? 0;
    this.bufSampleAt.set(pid, now);
    this.bufSampleVal.set(pid, v);
    return v;
  }
  /** Per-conn shed phase -- counts backlogged ticks so every SHED_KEEPALIVE-th
   *  still rides through (sparse keepalive); reset on unregister. */
  private shedPhase = new Map<string, number>();
  /** Conns currently over the tick backlog - set in sparseOrShed,
   *  cleared on the first clean sample. The fanout drops these seats
   *  to a halved record cap: half the encode work and egress land on
   *  exactly the links that can't keep up. */
  readonly strained = new Set<string>();
  isStrained(playerId: string): boolean { return this.strained.has(playerId); }
  /** Per-conn held-gate streak -- the intro burst's grace is counted in
   *  calls (~ticks), not wall time; a conn that drains resets to zero. */
  private heldPhase = new Map<string, number>();
  private static DROWN_SWEEP_MS = 250;
  private drownSweep(pid: string, ws: ServerWebSocket<WebSocketData>, now: number): void {
    if (now - (this.drownSweepAt.get(pid) ?? 0) < ConnectionManager.DROWN_SWEEP_MS) {return;}
    this.drownSweepAt.set(pid, now);
    this.drownCheck(pid, ws);
  }

  broadcastBinaryReliable(data: Uint8Array, journaled: boolean | 'volatile' = false, exclude?: string): void {
    const kind = BIN_KIND[data[1]!]!;
    if (journaled) {this.journalBinary(data, undefined, exclude, journaled === 'volatile');} // combat events replay on reclaim -- 'volatile' carries the same 3s staleness window the JSON version had
    this.sendRedundantVolatileBroadcast(data, exclude);
    if (this.collecting || (this.ticksRunning && journaled === 'volatile')) {
      // Ring views get one shared copy for the whole broadcast -- push()
      // would otherwise slice the same bytes once per recipient.
      const owned = isEvScratch(data) ? data.slice() : data;
      for (const pid of this.connections.keys()) {
        if (pid === exclude) {continue;}
        this.push(pid, owned); wireTx(pid, data.byteLength, kind);
      }
      return;
    }
    // publish() can't exclude a socket -- an excluded broadcast pays the
    // per-conn path like the JSON version does. Causal combat edges pay it
    // too: topic fanout cannot attribute a backpressured drop to one socket,
    // and silently losing spawn/gone/hit is worse than the fanout saving.
    const critical = holdsCriticalBinary(data[1]);
    if (!critical && exclude === undefined && ConnectionManager.publishFns.size > 0 && this.topic && this.pubbed.size > 0) {
      for (const pub of ConnectionManager.publishFns) {pub(this.topic, data);}
    }
    const sweepNow = this.pubbed.size > 0 ? wallNow() : 0; // one broadcast-wide sample; the drown gate has a 250ms cadence
    this.connections.forEach((ws, pid): void => {
      if (pid === exclude) {return;}
      if (!critical && exclude === undefined && this.pubbed.has(pid)) {
        // Published -- keep the drown clock fed anyway: a dead reader on
        // the topic lane queues the same bytes without a per-conn drop
        // signal to catch it early.
        wireTx(pid, data.byteLength, kind);
        this.drownSweep(pid, ws, sweepNow);
        return;
      }
      if (ws.readyState !== 1) {return;}
      if (this.drownCheck(pid, ws) === 'ok') {this.sendReliable(pid, ws, data, kind); return;}
      if (critical && ws.readyState === 1) {
        this.push(pid, data);
        wireTx(pid, data.byteLength, kind);
        this.onReliableHeld?.(pid);
      }
    });
  }

  /** Single-recipient reliable binary (knockback etc) -- journalled with
   *  `only` so a reclaim replays it to the victim alone. */
  sendBinToPlayerReliable(playerId: string, data: Uint8Array, journaled: boolean | 'volatile' = false): void {
    if (journaled) {this.journalBinary(data, playerId, undefined, journaled === 'volatile');}
    const ws0 = this.connections.get(playerId);
    if (ws0 && ws0.readyState === 1) {this.sendRedundantVolatile(playerId, ws0, data);}
    if (this.collecting || (this.ticksRunning && journaled === 'volatile')) {this.push(playerId, data); wireTxBin(playerId, data.byteLength, data[1]!); return;}
    const ws = this.connections.get(playerId);
    if (!ws || ws.readyState !== 1) {return;}
    if (this.drownCheck(playerId, ws) === 'ok') {this.sendReliable(playerId, ws, data, BIN_KIND[data[1]!]!); return;}
    if (holdsCriticalBinary(data[1]) && ws.readyState === 1) {
      this.push(playerId, data);
      wireTxBin(playerId, data.byteLength, data[1]!);
      this.onReliableHeld?.(playerId);
    }
  }

  /** A declared reseat must beat the volatile tick carrying it. The
   *  reliable copy is the ordered fallback; capable clients dedupe the
   *  identical ev, so the path-diverse copies are idempotent. */
  private relayReseatVolatile(type: string, data: string, excludePlayerId?: string): void {
    if (type !== 'teleport' && type !== 'playerRespawn') {return;}
    const bin = encodeWireJson(data);
    this.connections.forEach((ws, pid): void => {
      const caps = ws.data.clientCaps;
      const capable = type === 'teleport' ? caps?.teleportDup === 1 : caps?.respawnDup === 1;
      if (pid !== excludePlayerId && ws.readyState === 1 && capable) {
        this.sendRedundantVolatile(pid, ws, bin, true);
      }
    });
  }

  broadcast(msg: ServerMessage, excludePlayerId?: string): void {
    const f = this.frame(msg, undefined, excludePlayerId);
    const {type} = (msg as { type: string });
    this.relayReseatVolatile(type, f.data, excludePlayerId);
    if (this.collecting || (this.ticksRunning && VOLATILE_TYPES.has(type))) {
      const bin = encodeWireJson(f.data);
      for (const pid of this.connections.keys()) {
        if (pid === excludePlayerId) {continue;}
        this.push(pid, bin);
        wireTx(pid, f.data.length, f.kind);
      }
      return;
    }
    if (WIRESPY && (msg as { type?: string }).type === 'projectileCreated') {
      logger.warn('wirespy broadcast', { type: 'projectileCreated', conns: [...this.connections.keys()] });
    }
    const critical = !VOLATILE_TYPES.has(type) && !NONCRITICAL_BROADCAST_JSON.has(type);
    if (!critical && ConnectionManager.publishFns.size > 0 && this.topic && excludePlayerId === undefined && this.pubbed.size > 0) {
      for (const pub of ConnectionManager.publishFns) {pub(this.topic, f.data);}
      const sweepNow = wallNow(); // one broadcast-wide sample; the drown gate has a 250ms cadence
      this.connections.forEach((ws, pid): void => {
        if (this.pubbed.has(pid)) {
          wireTx(pid, f.data.length, f.kind);
          this.drownSweep(pid, ws, sweepNow);
          return;
        }
        if (ws.readyState === 1 && this.drownCheck(pid, ws) === 'ok') {this.sendReliable(pid, ws, f.data, f.kind);}
      });
      return;
    }
    this.connections.forEach((ws, pid): void => {
      if (excludePlayerId !== undefined && pid === excludePlayerId) {return;}
      if (ws.readyState !== 1) {return;}
      if (this.drownCheck(pid, ws) === 'ok') {
        this.sendReliable(pid, ws, f.data, f.kind);
        return;
      }
      if (critical && ws.readyState === 1) {
        this.push(pid, encodeWireJson(f.data));
        wireTx(pid, f.data.length, f.kind);
        this.onReliableHeld?.(pid);
      } else if (ws.readyState === 1 && VOLATILE_TYPES.has(type)) {
        this.onVolatileDrowned?.(pid);
      }
    });
  }

  /** Intro-gate probe -- false while a fresh seat's outbox still holds
   *  tick frames (its seq gaps are by design; its nacks are noise). */
  drainedForTicks(playerId: string): boolean {
    return this.tickDrained.has(playerId);
  }

  getConnection(playerId: string): ServerWebSocket<WebSocketData> | undefined {
    return this.connections.get(playerId);
  }

  isConnected(playerId: string): boolean {
    const ws = this.connections.get(playerId);
    return ws !== undefined && ws.readyState === 1;
  }

  getConnectionCount(): number {
    return this.connections.size;
  }

  /** Graceful teardown: a real close frame (not a severed socket) tells
   *  the client WHY the session ended -- 1001 'going away' reads as
   *  'server restarting' on the reconnect banner instead of a mystery
   *  drop that looks like their own connection died. */
  closeAll(code: number, reason: string): void {
    this.connections.forEach((ws): void => {
      if (ws.readyState === 1) {
        try { ws.close(code, reason); } catch { /* already closing */ }
      }
    });
  }
}
