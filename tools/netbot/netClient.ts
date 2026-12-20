// Headless game client - connects to a running server over a REAL
// WebSocket, speaks the real shared/protocol + wire codec, and keeps the
// same client-side bookkeeping the browser client does (roster, per-room
// seq watermarks, claim→projectile binding). The behavior layer lives in
// bot.ts; this file is transport + state.

import type { ClientMessage, ServerMessage, TickUpdatePlayer, Vec3 } from '../../shared/protocol.ts';
import { decodeTickFrame, decodeWireJson, isWireFrame, iterBatch, decodeHit, decodeWidPos, decodeShotEv, decodeKnock, decodeKill, decodeProjSpawn, WIRE_BATCH, WIRE_JSON, WIRE_PROJSPAWN } from '../../shared/wire.ts';
import { hmParseBin, type Heightfield } from '../../shared/heightfield.ts';
import { FieldSurface } from '../../shared/fieldSurface.ts';
import { SolidWorld } from '../../shared/solidWorld.ts';
import type { StructureSpec } from '../../shared/mapSpec.ts';
import { ServerClock } from '../../shared/serverClock.ts';

import { fileURLToPath } from 'node:url';
import { dns } from 'bun';
import { LatencyLink } from './latency.ts';
import { WtBotSocket } from './wtSocket.ts';
/** The slice of the WebSocket surface NetClient actually uses - a real
 *  WebSocket satisfies it unchanged. */
export interface BotSocket {
  send(data: string): unknown;
  readyState: number;
  close(): void;
}


export interface RemoteEntry {
  pos: Vec3;
  vel: Vec3;
  health: number;
  isDead: boolean;
  team?: string;
  /** Armor tier - squad role weighting reads kit, not just ids. */
  cls?: string;
  /** Wall time the wire last moved this row - paint extrapolation reads
   *  the staleness so it can dead-reckon the victim instead of testing
   *  the stepped wire copy (the false-terminal harness class). */
  posAt?: number;
  /** Arrival-stamped position history - browser-parity victim rendering:
   *  exact paint evidence samples the victim at a PAST epoch inside this
   *  ring (what the shooter actually saw), never a forward projection. */
  hist?: { t: number; x: number; y: number; z: number }[];
}

export interface NetTelemetry {
  hitsDealt: number;
  hitsTaken: number;
  kills: number;
  deaths: number;
  shots: number;
  claims: number;
  rejects: Map<string, number>;
  corrections: number;
  gameStates: number;
  /** Accepted tick frames - stream-liveness signal per client. */
  ticks: number;
  /** Tick seqs missing past the reorder window - permanent loss. */
  tickGaps: number;
  /** Longest confirmed permanent-loss streak. */
  tickGapMax: number;
  /** Hole seqs that did arrive inside the reorder window. */
  tickReorders: number;
  /** Accepted-tick arrival gap buckets: <=70, <=110, <=210, <=500,
   *  <=1500, >1500 ms. The shape separates ordinary reorder/one-frame
   *  holes from long starvation bursts. */
  tickArriveGaps: number[];
  tickArriveGapMax: number;
  hops: number;
  dedupDrops: number;
  /** Brain fire intents and which gate each died on - the difference
   *  between "never chose to shoot" and "chose but couldn't claim". */
  fireIntents: number;
  fireBlocked: Map<string, number>;
  /** Every projectileCreated this socket received, in arrival order -
   *  the replication-repair tests diff these against shells the server
   *  says were in flight. */
  projCreated: { projectileId: string; ownerId: string; age: number }[];
  /** Raw-UDP control lane traffic (transport=udp): datagrams received /
   *  datagram-bearing client frames sent. */
  udpRx: number;
  udpTx: number;
  pingRx: number;
  srvPingRx: number;
  paintPaints: number;
  paintTx: number;
  paintWidMiss: number;
  moveKeysRx: number;
  smoothN: number;
  smoothLatSum: number;
  smoothLatMax: number;
  smoothOver10: number;
  smoothBotN?: number;
  smoothBotLat?: number;
  smoothBotMax?: number;
  smoothHumN?: number;
  smoothHumLat?: number;
  smoothHumMax?: number;
}

const EVENT_TYPES = new Set(['playerHit', 'playerKill', 'playerRespawn', 'shotRejected', 'correction', 'yourHealth']);

// Minimal structural socket - a real WebSocket and RtcGameSocket both fit.
// Handler props are `unknown` so each side can keep its own event shape;
// connect() assigns them once with locally-typed callbacks.
type AnySocket = BotSocket & {
  onopen: unknown;
  onmessage: unknown;
  onclose: unknown;
  onerror: unknown;
};

export class NetClient {
  readonly id: string;
  ws: AnySocket | null = null;
  link: LatencyLink;
  tel: NetTelemetry = {
    hitsDealt: 0, hitsTaken: 0, kills: 0, deaths: 0,
    shots: 0, claims: 0, rejects: new Map(), corrections: 0,
    gameStates: 0, ticks: 0, tickGaps: 0, tickGapMax: 0, tickReorders: 0, tickArriveGaps: [0, 0, 0, 0, 0, 0], tickArriveGapMax: 0, hops: 0, dedupDrops: 0,
    fireIntents: 0, fireBlocked: new Map(), projCreated: [], udpRx: 0, udpTx: 0, pingRx: 0, srvPingRx: 0, paintPaints: 0, paintTx: 0, paintWidMiss: 0, moveKeysRx: 0,
    smoothN: 0, smoothLatSum: 0, smoothLatMax: 0, smoothOver10: 0,
  };

  /** Self state - pos driven by bot locomotion (position channel), the
   *  rest adopted from server events exactly like the browser client. */
  self = { pos: { x: 0, y: 60, z: 0 } as Vec3, vel: { x: 0, y: 0, z: 0 } as Vec3, health: 100, isDead: false, team: undefined as string | undefined };
  roster = new Map<string, RemoteEntry>();
  /** Remote-motion smoothness probe: last two tick positions per remote.
   *  Constant-velocity extrapolation error decomposed lateral/along -
   *  lateral noise is what reads as choppiness in straight-line motion
   *  (2026-12-20: JP's remote-jitter hunt needed the motion itself as
   *  a number, not another proxy). Real turns legitimately deviate, so
   *  the distribution floor (not the max) is the noise signal. */
  private smoothPrev = new Map<string, { p1: Vec3; p2: Vec3 }>();
  /** shotId → server projectile id, learned from projectileCreated echoes. */
  projectiles = new Map<string, string>();
  /** Deployables visible in this room - deploySpawn/Gone/Hp plus the
   *  gameState snapshot, same lifecycle as the browser's deploy layer. */
  deployables = new Map<number, { owner: string; kind: string; pos: Vec3; hp: number }>();
  /** CTF flag states by team - gameState.flags + flagUpdate. */
  flags = new Map<string, { pos: Vec3; state: 'home' | 'carried' | 'dropped'; carrier: string | null }>();
  /** Server-owned creatures - ballRoster/ballSegment and crawlRoster/
   *  crawlEvt streams, same lifecycle as the browser's creature layer. */
  balls = new Map<number, RemoteEntry>();
  crawlers = new Map<number, RemoteEntry>();
  /** Recent combat-event arrivals - the desync forensic: when a ghost
   *  paints a phantom death, this ring says WHICH wire event wrote it. */
  readonly evLog: string[] = [];
  private logEv(s: string): void { if (this.evLog.length >= 32) {this.evLog.shift();} this.evLog.push(s); }
  /** Per-room hit seq watermark - same rule as the browser client: reset
   *  on every gameState so a room hop can't drop the new seq space. */
  private lastHitSeq = 0;
  private lastTickSeq = -1;
  private lastTickQuiet = -1;
  private lastTickNackAt = 0;
  private readonly pendingTickMissed = new Set<number>();
  private lastConfirmedTickLoss = -1;
  private tickLossStreak = 0;
  /** True between switchRoom and the new room's gameState - gameplay
   *  sends during the gap carry the OLD room's position, which the new
   *  room's server rightly rejects as an implausible spawn. */
  private pendingRoom = false;
  /** True only after a gameState arrives on THIS socket - tel.gameStates
   *  is cumulative across reconnects, so gating join/gameplay on it
   *  would let a fresh socket emit gameplay before its handshake and
   *  get closed on the spot. */
  private joined = false;
  /** Server-issued seat token - reclaiming a grace-period slot (or any
   *  already-claimed id) requires presenting it in the next join, same
   *  as the browser client's localStorage 'fps-session-token' path. */
  private sessionToken?: string;
  /** Terrain the room's sims run on - bot locomotion steps a real MoveSim
   *  against it so reports and the server's shadow sim replay the same
   *  physics; without it a bot's eased positions read as airborne drift. */
  field: Heightfield | null = null;
  surface: FieldSurface | null = null;
  /** Last incoming hit + the shooter's roster position at that moment - 
   *  the pain signal a real player reacts to (server bots get it via
   *  brain.takeHit off the combat funnel). */
  lastAttacker: { at: number; shooterId: string | undefined } | null = null;
  /** Behavior-layer hook for claim verdicts - a reject is a verdict, not
   *  transport loss, so the bot stops retransmitting that spawn. */
  onShotRejected?: (m: Extract<ServerMessage, { type: 'shotRejected' }>) => void;
  /** Same hook for honest-lag discards - the claim is dead server-side,
   *  re-firing it only burns the fire window. */
  onClaimDropped?: (m: Extract<ServerMessage, { type: 'claimDropped' }>) => void;
  /** Behavior-layer hook for world resyncs - a gameState means the world
   *  may have moved on without us (grace-gap knockback/kills), so claims
   *  queued before it are stale the same way pre-hop claims are. */
  onGameState?: () => void;
  /** Server blast shove aimed at us - the impulse the shadow sim already
   *  received. The bot's local MoveSim must get the same dv or every
   *  blast reads as a teleport-scale divergence on the judge (the
   *  'Movement cheat' warns were exactly this gap). */
  onKnockback?: (pos: Vec3, force: number, pull?: boolean) => void;
  /** Structures from gameState/mapUpdate - stashed until the field
   *  finishes loading so the attach survives a slow .bin fetch. */
  private structures?: readonly StructureSpec[];
  private attachStructures(list: readonly StructureSpec[]): void {
    this.structures = list;
    if (this.surface) {this.surface.solid = list.length > 0 ? SolidWorld.fromSpecs(list) : null;}
  }
  private fieldPromise: Promise<void> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private joinTimer: ReturnType<typeof setInterval> | null = null;
  /** Rolling clientStats window - the server rollup needs current loss,
   *  not a lifetime average that asymptotically hides every new burst. */
  private statsLastSend = 0;
  private statsBaseAt = 0;
  private statsTicks0 = 0;
  private statsGaps0 = 0;
  private statsArriveMissed0 = 0;
  private arriveMissedTotal = 0;
  pingMs = 0;
  private readonly serverClock = new ServerClock();
  private readonly pingRxAt = new Map<number, number>();
  /** Server-measured ping/pong RTT - the reference uplinkBias subtracts,
   *  distinct from the client-measured pingMs event-loop number. */
  srvPingMs: number | undefined;
  /** Estimated server wall-clock now - the value fireAt claims carry. */
  serverNowMs(): number | undefined {
    return this.serverClock.serverNow(Date.now());
  }
  /** Clock-sync observability for harness reports - same meaning as the
   *  browser dump's clk field. Undefined until the first server probe. */
  get clockOffsetMs(): number | undefined {
    return this.serverClock.isSynced ? this.serverClock.offsetMs : undefined;
  }
  get clockSampleMs(): number | undefined { return this.serverClock.sampleMs; }
  get clockBiasMs(): number | undefined { return this.serverClock.biasMs; }
  get clockBiasStreak(): number { return this.serverClock.biasStreak; }
  get clockStaleDrops(): number { return this.serverClock.staleDrops; }

  widOf(playerId: string): number | undefined {
    for (const [wid, pid] of this.wireIds) {if (pid === playerId) {return wid;}}
    return undefined;
  }

  closed = false;
  closeInfo = '';
  /** Authoritative confirmation for one of this client's shots. */
  onHitConfirm: ((targetId: string, shotId?: string) => void) | null = null;
  /** Server inputSync hint - the bot adopts the watermark like the browser
   *  client's InputStream.resend (fresh-page rejoins depend on it). */
  onInputSync?: (lastSeq: number) => void;
  /** Own-shell spawn echo - carries the server-assigned bloomSeq so the
   *  bot can resync its predicted cone counter exactly like the browser. */
  onOwnShellEcho?: (shotId: string, bloomSeq: number | undefined) => void;
  private lastTickAt = 0;
  /** Ms since the freshest tick landed - paint-evidence staleness math. */
  msSinceLastTick(): number { return this.lastTickAt > 0 ? Date.now() - this.lastTickAt : 0; }

  /** Browser-parity victim sampling: interpolate the victim's arrival-stamped
   *  history ring at a past epoch - what the shooter actually rendered - and
   *  never extrapolate past the newest sample. Returns the position plus the
   *  epoch actually used (clamped to the ring edges when starved), so callers
   *  can keep the collision pair frame-coherent. */
  sampleVictimAt(playerId: string, epochMs: number): { x: number; y: number; z: number; epoch: number } | undefined {
    const e = this.roster.get(playerId);
    if (e === undefined || e.pos === undefined) {return undefined;}
    const h = e.hist;
    if (h === undefined || h.length === 0) {
      return { x: e.pos.x, y: e.pos.y, z: e.pos.z, epoch: e.posAt ?? epochMs };
    }
    const newest = h[h.length - 1]!;
    const oldest = h[0]!;
    if (epochMs >= newest.t) {return { x: newest.x, y: newest.y, z: newest.z, epoch: newest.t };}
    if (epochMs <= oldest.t) {return { x: oldest.x, y: oldest.y, z: oldest.z, epoch: oldest.t };}
    for (let i = h.length - 1; i > 0; i--) {
      const a = h[i - 1]!;
      const b = h[i]!;
      if (a.t <= epochMs && b.t >= epochMs) {
        const span = b.t - a.t;
        const f = span > 0 ? (epochMs - a.t) / span : 0;
        return {
          x: a.x + (b.x - a.x) * f,
          y: a.y + (b.y - a.y) * f,
          z: a.z + (b.z - a.z) * f,
          epoch: epochMs,
        };
      }
    }
    return { x: newest.x, y: newest.y, z: newest.z, epoch: newest.t };
  }
  private lastAcceptedTickAt = 0;

  /** Browser-parity stall detector: a seated session that stops seeing
   *  tick frames for seconds is dead even if the native WT close edge
   *  never reaches JavaScript. */
  tickStarved(now: number, afterMs: number): boolean {
    return this.joined && this.lastTickAt > 0 && now - this.lastTickAt > afterMs;
  }

  /** Browser-parity burst recovery: ask while the lane is silent instead
   *  of waiting for a later datagram to prove the hole after the burst. */
  pollTickStarvation(now = Date.now()): void {
    if (!this.tickStarved(now, 300) || now - this.lastTickNackAt < 250) {return;}
    this.lastTickNackAt = now;
    this.send({ type: 'tickNack' });
  }

  wtStats(): Record<string, unknown> | null {
    return (this.ws as unknown as { wtStats?(): Record<string, unknown> | null } | null)?.wtStats?.() ?? null;
  }

  /** Browser-shaped ops uplink. The netbot has no renderer, so fps/jsMs
   *  are honestly zero; ping/loss/gap are the transport evidence the
   *  persistent WT-vs-WS production pair exists to provide. */
  private sendClientStats(now = Date.now()): void {
    if (!this.joined || now - this.statsLastSend < 1900) {return;}
    if (this.statsBaseAt === 0) {
      this.statsBaseAt = now;
      this.statsTicks0 = this.tel.ticks;
      this.statsGaps0 = this.tel.tickGaps;
      this.statsArriveMissed0 = this.arriveMissedTotal;
      this.statsLastSend = now;
      return;
    }
    const span = Math.max(1, now - this.statsBaseAt);
    const ticks = this.tel.ticks - this.statsTicks0;
    const gaps = this.tel.tickGaps - this.statsGaps0;
    const loss = Math.min(100, Math.round((gaps / Math.max(1, ticks + gaps)) * 100));
    const expected = Math.max(1, Math.round(span / 50));
    const arriveMissed = this.arriveMissedTotal - this.statsArriveMissed0;
    const gap = Math.min(100, Math.round((arriveMissed / expected) * 100));
    const silence = this.lastTickAt > 0 ? now - this.lastTickAt : 0;
    // Honest per-victim staleness: the netbot's victim knowledge is wire
    // truth aged by server->client transit + tick quantization + the time
    // since the freshest tick landed. The blast/lagcomp rewind reads this
    // map - without it every splash validation fell back to a flat depth
    // (prod census 2026-12-20: blastNoRep 100%, the channel structurally
    // absent from every non-browser client).
    const staleness = Math.round(this.pingMs / 2 + 25 + Math.min(200, silence));
    const renderLag: Record<string, number> = {};
    for (const id of this.roster.keys()) {renderLag[id] = staleness;}
    this.send({
      type: 'clientStats', fps: 0, jsMs: 0,
      ping: Math.round(this.pingMs), loss, jitter: 0, gap,
      starve: this.tickStarved(now, 300) ? 1 : 0,
      starveMs: silence,
      renderLag,
    }, true);
    this.statsBaseAt = now;
    this.statsTicks0 = this.tel.ticks;
    this.statsGaps0 = this.tel.tickGaps;
    this.statsArriveMissed0 = this.arriveMissedTotal;
    this.statsLastSend = now;
  }

  constructor(private url: string, id: string, link?: LatencyLink, private joinOpts: { room?: string; mode?: string; map?: string; transport?: 'ws' | 'wt' | 'wt-nobin' | 'udp'; bots?: number; armorClass?: string; adminKey?: string; name?: string; roomPassword?: string } = {}) {
    this.id = id;
    this.link = link ?? new LatencyLink({ pingMs: 0, jitterMs: 0, lossRate: 0 });
  }

  async connect(): Promise<void> {
    this.closeUdpLane();
    const transport = this.joinOpts.transport ?? 'ws';
    const ws: AnySocket = transport.startsWith('wt')
      ? await WtBotSocket.dial(this.url, { binLane: transport !== 'wt-nobin' }) as unknown as AnySocket
      : new WebSocket(this.url) as AnySocket;
    if (ws instanceof WebSocket) {ws.binaryType = 'arraybuffer';}
    this.ws = ws;
    this.joined = false;
    this.closed = false;
    this.closeInfo = '';
    return new Promise((resolve, reject) => {
      // RTC fires per-channel open (game + ctrl) - arm the handshake once.
      let opened = false;
      ws.onopen = () => {
        if (opened) {return;}
        opened = true;
        // Join retries until the first gameState lands - a swallowed or
        // throttled join would otherwise leave the bot a silent ghost,
        // the same failure a real client's retry button papers over.
        const wireTransport = transport.startsWith('wt') ? 'wt' : transport;
        const joinMsg = JSON.stringify({ type: 'join', playerId: this.id, transport: wireTransport, token: this.sessionToken, room: this.joinOpts.room, mode: this.joinOpts.mode, map: this.joinOpts.map, bots: this.joinOpts.bots, armorClass: this.joinOpts.armorClass, adminKey: this.joinOpts.adminKey, name: this.joinOpts.name, roomPassword: this.joinOpts.roomPassword });
        ws.send(joinMsg);
        let tries = 0;
        this.joinTimer = setInterval(() => {
          if (this.joined || ++tries > 10) { if (this.joinTimer) {clearInterval(this.joinTimer);} return; }
          // The handshake bypasses the latency link - jittering the join
          // would let gameplay messages beat it, and the server rightly
          // closes any socket whose first word isn't 'join'.
          if (ws.readyState === 1) {
            ws.send(joinMsg);
          }
        }, 400);
        this.pingTimer = setInterval(() => {
          this.send({ type: 'ping', timestamp: Date.now() });
          this.sendClientStats();
        }, 2000);
        resolve();
      };
      ws.onmessage = (ev: { data: string | ArrayBuffer }) => {
        if (typeof ev.data === 'string') {this.onMessage(JSON.parse(ev.data) as ServerMessage);}
        else {this.onBinary(new Uint8Array(ev.data as ArrayBuffer));}
      };
      ws.onclose = (ev: { code: number; reason: string }) => {
        // Retried connects can overlap a stale failure's close event; only
        // the current socket may poison the live client state.
        if (this.ws === ws) {this.closed = true; this.closeInfo = `${ev.code} ${ev.reason}`;}
      };
      ws.onerror = () => reject(new Error(`netbot ${this.id} ${transport} error`));
      // RtcGameSocket.dial resolves only after a channel opened - the open
      // event fired before these handlers existed, so re-arm manually.
      if (ws.readyState === 1) {(ws.onopen as () => void)?.();}
    });
  }

  /** Fetch the room's heightfield the way the browser does - the gameState
   *  names a maps/<file>.bin the server also serves over HTTP. A spec-less
   *  room falls back to the server's default field file read off disk,
   *  the same one GameServer itself boots with. */
  private async loadField(terrain?: string, heightScale = 1): Promise<void> {
    try {
      let buf: Uint8Array | null = null;
      if (terrain) {
        const base = this.url.replace(/^ws/, 'http').replace(/\/ws$/, '');
        const res = await fetch(`${base}/maps/${terrain}`);
        if (res.ok) {buf = new Uint8Array(await res.arrayBuffer());}
      }
      if (!buf) {
        const bunFile = (globalThis as { Bun?: { file(p: string): { arrayBuffer(): Promise<ArrayBuffer> } } }).Bun?.file;
        const ab = await bunFile?.(fileURLToPath(new URL('../../server_bun/heightmap.bin', import.meta.url)))?.arrayBuffer().catch(() => null);
        if (ab) {buf = new Uint8Array(ab);}
      }
      if (!buf || buf.byteLength < 9) {return;}
      const field = hmParseBin(buf, heightScale);
      this.field = field;
      // Same FieldSurface the server shadow integrates on - terrain-only
      // sims diverge exactly where a wall one side can't see stands.
      this.surface = FieldSurface.fromField(field);
      if (this.structures?.length) {this.surface.solid = SolidWorld.fromSpecs(this.structures);}
    } catch {
      // No terrain - the bot stays on flat-world kinematics.
    }
  }

  /** All outbound traffic flows through the latency shim - combat claims
   *  take the full jitter (unordered transport), steady=true pins a fixed
   *  half-ping so a channel stays ordered. */
  send(msg: ClientMessage, steady = false): void {
    if (msg.type === 'switchRoom') {this.pendingRoom = true;}
    // Gameplay sends are gated on the join handshake landing - the server
    // closes any socket whose first word isn't 'join', so a jittered ping
    // or position arriving early would kill the connection outright.
    if (!this.ws || !this.joined || (this.pendingRoom && msg.type !== 'switchRoom')) {return;}
    this.link.send(this.ws, JSON.stringify(msg), steady);
  }

  /** Ordered backup for causal one-shot binary evidence. WT movement is
   *  normally datagram-only; exact paint is causal truth, so it also rides
   *  the reliable JSON/binary envelope exactly like the browser echo. */
  sendReliableBin(data: Uint8Array): void {
    if (!this.ws || !this.joined || this.pendingRoom) {return;}
    const ws = this.ws as unknown as { sendReliableBin?(data: Uint8Array): boolean };
    if (ws.sendReliableBin?.(data) !== true) {this.sendBin(data, true);}
  }

  /** Binary lane - same joined gate as send(); the movement/intent frames
   *  a real client ships as wire binary instead of JSON text. */
  sendBin(data: Uint8Array, steady = false): void {
    if (!this.ws || !this.joined || this.pendingRoom) {return;}
    if (data[1] !== WIRE_JSON && this.udpSock && this.udpToken) {
      const packet = new Uint8Array(16 + data.byteLength);
      packet.set(this.udpToken);
      packet.set(data, 16);
      try {
        if (this.udpSock.send(packet, this.udpPort, this.udpHost)) {this.tel.udpTx += 1; return;}
      } catch { /* fall back to the reliable lane below */ }
    }
    this.link.send(this.ws, data, steady);
  }

  private udpSock: { send(data: Uint8Array, port: number, address: string): boolean; close(): void } | null = null;
  private udpToken: Uint8Array | null = null;
  private udpHost = '';
  private udpPort = 0;
  private udpGen = 0;

  /** WS reliable lane + raw-UDP volatile lane - the production native-shell
   *  topology as a network probe. Unlike QUIC WT this isolates packet loss
   *  from the QUIC/WT implementation while carrying real game frames. */
  private async adoptUdpLane(bind: { token: string; port: number }): Promise<void> {
    const gen = (this.udpGen += 1);
    const bun = (globalThis as { Bun?: { udpSocket(opts: { socket: { data(sock: unknown, buf: Uint8Array, port: number, addr: string): void } }): Promise<{ send(data: Uint8Array, port: number, address: string): boolean; close(): void }> } }).Bun;
    if (!bun || typeof bind.token !== 'string' || bind.token.length !== 32) {return;}
    const token = new Uint8Array(16);
    for (let i = 0; i < 16; i += 1) {token[i] = Number.parseInt(bind.token.slice(i * 2, i * 2 + 2), 16);}
    try {
      const sock = await bun.udpSocket({ socket: { data: (_s, buf): void => { this.tel.udpRx += 1; this.onBinary(buf); } } });
      if (gen !== this.udpGen || this.closed) {sock.close(); return;}
      const address = (await dns.lookup(new URL(this.url).hostname, { family: 4 }))[0]?.address;
      if (!address) {sock.close(); return;}
      this.udpSock = sock;
      this.udpToken = token;
      this.udpHost = address;
      this.udpPort = bind.port;
    } catch { /* UDP unavailable - stay WS-only */ }
  }

  private closeUdpLane(): void {
    this.udpGen += 1;
    const sock = this.udpSock;
    this.udpSock = null;
    this.udpToken = null;
    try { sock?.close(); } catch { /* gone */ }
  }

  close(): void {
    if (this.pingTimer) {clearInterval(this.pingTimer);}
    if (this.joinTimer) {clearInterval(this.joinTimer);}
    this.link.close();
    this.closeUdpLane();
    this.ws?.close();
  }

  /** v3 roster: u16 -> playerId - gameState snapshot + 'wireIds' deltas. */
  private readonly wireIds = new Map<number, string>();
  private readonly tickPool = { slots: [] as never[], byId: new Map(), resolveId: (id: number) => this.wireIds.get(id) };

  private onBinary(u8: Uint8Array): void {
    if (!isWireFrame(u8)) {return;}
    // The server coalesces each socket's tick traffic into ONE send - 
    // demux subframes back through the ordinary handlers (in-tick
    // reliable events arrive JSON-in-binary inside the batch).
    if (u8[1] === WIRE_BATCH) {
      for (const sub of iterBatch(u8)) {this.onBinary(sub);}
      return;
    }
    if (u8[1] === WIRE_JSON) {
      const text = decodeWireJson(u8);
      if (text !== null) {this.onMessage(JSON.parse(text) as ServerMessage);}
      return;
    }
    // Shell spawn edges ride the binary lane in production; string ids
    // are `sp-<n>` so the numeric projId keys into the same telemetry
    // space the JSON replay uses.
    if (u8[1] === WIRE_PROJSPAWN) {
      const sp = decodeProjSpawn(u8);
      if (sp) {
        const ownerId = this.wireIds.get(sp.ownerWireId) ?? '';
        this.tel.projCreated.push({ projectileId: `sp-${sp.projId}`, ownerId, age: sp.age });
      }
      return;
    }
    // playerHit on the binary lane - same JSON-path handler (dedupe kept).
    if (u8[1] === 0x13) {
      const h = decodeHit(u8);
      const targetId = h ? this.wireIds.get(h.targetWid) : undefined;
      const shooterId = h ? (h.shooterWid === 0 ? 'environment' : this.wireIds.get(h.shooterWid)) : undefined;
      if (h && targetId && shooterId) {
        this.onMessage({ type: 'playerHit', shooterId, targetId, damage: h.damage, health: h.health, armor: h.armor, seq: h.seq, shotId: h.shotId, gd: h.gd });
      }
      return;
    }
    // wireId+pos event family - demux into the same onMessage the JSON
    // relay used (kind 0x14-0x19 share the decodeWidPos/etc codecs).
    if (u8[1]! >= 0x14 && u8[1]! <= 0x19) {
      const kind = u8[1]!;
      if (kind === 0x14 || kind === 0x15 || kind === 0x16) {
        const w = decodeWidPos(u8, kind);
        const pid = w ? this.wireIds.get(w.wid) : undefined;
        if (w && pid) {this.onMessage((kind === 0x16 ? { type: 'landed', playerId: pid, pos: w.pos, impact: w.extra } : { type: kind === 0x14 ? 'jump' : 'jetpack', playerId: pid, position: w.pos }) as ServerMessage);}
      } else if (kind === 0x17) {
        const s = decodeShotEv(u8);
        const pid = s ? this.wireIds.get(s.wid) : undefined;
        if (s && pid) {this.onMessage({ type: 'playerShot', id: pid, weaponType: s.weaponType, pos: s.pos, dir: s.dir });}
      } else if (kind === 0x18) {
        const k = decodeKnock(u8);
        const tid = k ? this.wireIds.get(k.wid) : undefined;
        if (k && tid) {this.onMessage({ type: 'knockback', targetId: tid, position: k.pos, force: k.force, pull: k.pull, yank: k.yank });}
      } else if (kind === 0x19) {
        const k = decodeKill(u8);
        const tid = k ? this.wireIds.get(k.targetWid) : undefined;
        const sid = k ? (k.shooterWid === 0 ? 'environment' : this.wireIds.get(k.shooterWid)) : undefined;
        if (k && tid && sid) {this.onMessage({ type: 'playerKill', shooterId: sid, targetId: tid, weapon: k.weapon, streak: k.streak, air: k.air, steal: k.steal });}
      }
      return;
    }
    // Stale-check BEFORE decode - v4 decode mutates the byId baseline,
    // so a reordered frame must never reach the decoder (see wireIn).
    const frameSeq = u8.byteLength >= 15 ? new DataView(u8.buffer, u8.byteOffset, u8.byteLength).getUint32(6, true) : -1;
    this.lastTickAt = Date.now();
    if (frameSeq >= 0 && frameSeq <= this.lastTickSeq) {
      if (this.pendingTickMissed.delete(frameSeq)) {this.tel.tickReorders += 1;}
      return;
    }
    const tick = decodeTickFrame(u8, this.tickPool as never);
    if (!tick) {return;}
    let quietForArrival = 0;
    if (this.lastTickSeq >= 0 && tick.tickSeq > this.lastTickSeq + 1) {
      const rawGap = tick.tickSeq - this.lastTickSeq - 1;
      // V5 quiet is cumulative empty-tick truth, not loss. Browser wireIn
      // subtracts it before seq accounting; netbots must do the same or
      // intentional sparse cadence masquerades as WT packet loss.
      const quietDelta = this.lastTickQuiet >= 0 ? (tick.quiet - this.lastTickQuiet + 256) % 256 : 0;
      quietForArrival = Math.min(quietDelta, rawGap);
      let quietLeft = quietForArrival;
      let missing = 0;
      for (let s = this.lastTickSeq + 1; s < tick.tickSeq; s += 1) {
        if (quietLeft > 0) {quietLeft -= 1; continue;}
        this.pendingTickMissed.add(s);
        missing += 1;
      }
      if (this.pendingTickMissed.size > 256) {this.pendingTickMissed.clear();}
      // Browser parity: a real client asks for a full-record window after
      // a non-quiet burst instead of waiting for staggered fulls. Keep the
      // raw loss accounting above; the nack exercises recovery rather than
      // hiding the hole.
      const now = Date.now();
      if (missing > 0 && now - this.lastTickNackAt >= 250) {
        this.lastTickNackAt = now;
        this.send({ type: 'tickNack' });
      }
    }
    const acceptAt = Date.now();
    if (this.lastAcceptedTickAt > 0) {
      const arriveGap = acceptAt - this.lastAcceptedTickAt;
      this.arriveMissedTotal += Math.max(0, Math.round(arriveGap / 50) - 1 - quietForArrival);
      this.tel.tickArriveGapMax = Math.max(this.tel.tickArriveGapMax, arriveGap);
      const bucket = arriveGap <= 70 ? 0 : arriveGap <= 110 ? 1 : arriveGap <= 210 ? 2 : arriveGap <= 500 ? 3 : arriveGap <= 1500 ? 4 : 5;
      this.tel.tickArriveGaps[bucket] = (this.tel.tickArriveGaps[bucket] ?? 0) + 1;
    }
    this.lastAcceptedTickAt = acceptAt;
    this.confirmTickLosses(tick.tickSeq);
    this.lastTickSeq = tick.tickSeq;
    this.lastTickQuiet = tick.quiet;
    this.tel.ticks++;
    this.applyTick(tick.updates, tick.count);
  }

  /** Datagram reordering means a hole is only a loss after newer truth
   *  has had several ticks to arrive. Confirming late avoids counting
   *  ordinary QUIC reorder bursts as permanent packet loss. */
  private confirmTickLosses(newestSeq: number): void {
    const due: number[] = [];
    for (const s of this.pendingTickMissed) {if (s <= newestSeq - 8) {due.push(s);}}
    due.sort((a, b): number => a - b);
    for (const s of due) {
      this.pendingTickMissed.delete(s);
      this.tel.tickGaps += 1;
      // Exact seqs are the cross-client causality test: holes shared by
      // independent netbots convict server/near-server loss; disjoint holes
      // convict the last mile or per-connection transport.
      console.log(`[tick-loss ${new Date().toISOString()}] ${this.id} seq=${s}`);
      this.tickLossStreak = this.lastConfirmedTickLoss === s - 1 ? this.tickLossStreak + 1 : 1;
      this.lastConfirmedTickLoss = s;
      this.tel.tickGapMax = Math.max(this.tel.tickGapMax, this.tickLossStreak);
    }
  }

  private applyTick(updates: TickUpdatePlayer[], count = updates.length): void {
    // `updates` is the pooled slots array - bound by `count`: entries
    // past it are STALE tail rows replaying their last decode every tick
    // (the phantom-ghost path - a slot once holding a poisoned baseline
    // keeps injecting it into the roster even when the player isn't in
    // the frame).
    for (let i = 0; i < count && i < updates.length; i++) {
      const u = updates[i]!;
      if (!u.playerId || u.playerId === this.id) {continue;}
      // Server invariant is dead-or-health>0 - a row claiming health 0
      // on a LIVE player is a fabricated decode (masked baseline 0 or a
      // wid aliased to a dying teammate). Log it: that's the phantom
      // death the wsFight desync hunt is after.
      if (u.health === 0 && !u.isDead) {this.logEv(`tick-phantom ${u.playerId} wid=${(u as { wireId?: number }).wireId} hp=0 alive`);}
      // Input-replication proof: rows carrying nonzero directional keys
      //  prove the MOVEKEYS group survives the wire end-to-end. Absence
      //  while remotes visibly move would convict the replication chain.
      if ((u.moveF ?? 0) !== 0 || (u.moveR ?? 0) !== 0) {this.tel.moveKeysRx = (this.tel.moveKeysRx ?? 0) + 1;}
      const e = this.roster.get(u.playerId) ?? { pos: { ...u.position }, vel: { x: 0, y: 0, z: 0 }, health: 100, isDead: false };
      e.pos = { ...u.position };
      e.vel = { ...u.velocity };
      e.health = u.health;
      e.isDead = u.isDead;
      e.posAt = Date.now();
      (e.hist ??= []).push({ t: e.posAt, x: u.position.x, y: u.position.y, z: u.position.z });
      if (e.hist.length > 40) {e.hist.shift();}
      this.roster.set(u.playerId, e);
      this.noteSmoothness(u.playerId, u.position);
    }
  }

  private noteSmoothness(playerId: string, pos: Vec3): void {
    const prev = this.smoothPrev.get(playerId);
    if (prev) {
      const stepX = prev.p2.x - prev.p1.x;
      const stepY = prev.p2.y - prev.p1.y;
      const stepZ = prev.p2.z - prev.p1.z;
      const speed = Math.hypot(stepX, stepY, stepZ) * 20; // steps are 50ms ticks
      if (speed >= 10) {
        const ex = prev.p2.x + stepX;
        const ey = prev.p2.y + stepY;
        const ez = prev.p2.z + stepZ;
        const dx = pos.x - ex;
        const dy = pos.y - ey;
        const dz = pos.z - ez;
        const err = Math.hypot(dx, dy, dz);
        const stepLen = Math.hypot(stepX, stepY, stepZ) || 1;
        const along = Math.abs((dx * stepX + dy * stepY + dz * stepZ) / stepLen);
        const lateral = Math.sqrt(Math.max(0, err * err - along * along));
        // Split by mover class: server-native BOT-* rows are server truth
        // (no uplink/no shadow in the path) - their floor exonerates or
        // convicts the network by contrast. Humans+netbots ride reports.
        if (playerId.startsWith('BOT-')) {
          this.tel.smoothBotN = (this.tel.smoothBotN ?? 0) + 1;
          this.tel.smoothBotLat = (this.tel.smoothBotLat ?? 0) + lateral;
          if (lateral > (this.tel.smoothBotMax ?? 0)) {this.tel.smoothBotMax = lateral;}
        } else {
          this.tel.smoothHumN = (this.tel.smoothHumN ?? 0) + 1;
          this.tel.smoothHumLat = (this.tel.smoothHumLat ?? 0) + lateral;
          if (lateral > (this.tel.smoothHumMax ?? 0)) {this.tel.smoothHumMax = lateral;}
        }
        this.tel.smoothN += 1;
        this.tel.smoothLatSum += lateral;
        if (lateral > (this.tel.smoothLatMax ?? 0)) {this.tel.smoothLatMax = lateral;}
        if (lateral > 0.1) {this.tel.smoothOver10 = (this.tel.smoothOver10 ?? 0) + 1;}
      }
    }
    const old2 = this.smoothPrev.get(playerId);
    this.smoothPrev.set(playerId, { p1: old2 ? old2.p2 : { x: pos.x, y: pos.y, z: pos.z }, p2: { x: pos.x, y: pos.y, z: pos.z } });
  }

  onMessage(m: ServerMessage): void {
    switch (m.type) {
      case 'inputSync': {
        if (typeof (m as { lastSeq?: number }).lastSeq === 'number') {this.onInputSync?.((m as { lastSeq?: number }).lastSeq!);}
        break;
      }
      case 'gameState': {
        this.tel.gameStates++;
        this.joined = true;
        this.lastTickAt = Date.now();
        this.wireIds.clear();
        this.tickPool.byId.clear(); // v4 masked state must not cross room epochs
        if (m.wireIds) {for (const [id, pid] of Object.entries(m.wireIds)) {this.wireIds.set(Number(id), pid);}}
        this.pendingRoom = false;
        // Per-room seq spaces restart at 1 - the bug class this whole
        // harness exists to catch lived in forgetting this.
        this.lastHitSeq = 0;
        this.lastTickSeq = -1;
        this.lastTickQuiet = -1;
        this.pendingTickMissed.clear();
        this.lastConfirmedTickLoss = -1;
        this.tickLossStreak = 0;
        this.roster.clear();
        for (const p of m.players) {
          if (p.id === this.id) {continue;}
          this.roster.set(p.id, { pos: { ...p.position }, vel: { ...p.velocity }, health: p.health, isDead: p.isDead, team: p.team, cls: p.armorClass });
        }
        if (m.localPlayerState) {
          this.self.pos = { ...m.localPlayerState.position };
          this.self.health = m.localPlayerState.health;
          this.self.isDead = m.localPlayerState.isDead;
        }
        this.deployables.clear();
        for (const d of m.deployables ?? []) {this.deployables.set(d.id, { owner: d.owner, kind: d.kind, pos: { ...d.pos }, hp: d.hp ?? 0 });}
        this.flags.clear();
        for (const f of m.flags ?? []) {this.flags.set(f.team, { pos: { ...f.pos }, state: f.state, carrier: f.carrier });}
        this.balls.clear();
        this.crawlers.clear();
        if (!this.fieldPromise) {this.fieldPromise = this.loadField(m.map?.terrain, m.map?.heightScale);}
        if (m.map?.structures) {this.attachStructures(m.map.structures);}
        if (m.sessionToken) {this.sessionToken = m.sessionToken;}
        if (m.udp && this.joinOpts.transport === 'udp') {
          this.closeUdpLane();
          void this.adoptUdpLane(m.udp);
        }
        this.self.team = m.team;
        // Seats hold off-spawn until 'ready' - no veil in a netbot.
        this.send({ type: 'ready' });
        this.onGameState?.();
        break;
      }
      case 'mapUpdate': {
        if (m.structures) {this.attachStructures(m.structures);}
        if (m.terrain || m.heightScale) {this.fieldPromise = this.loadField(m.terrain, m.heightScale);}
        break;
      }
      case 'ballRoster': {
        for (const b of m.balls) {this.balls.set(b.id, { pos: { ...b.position }, vel: { ...b.velocity }, health: 100, isDead: false });}
        break;
      }
      case 'ballSpawn': { this.balls.set(m.id, { pos: { ...m.position }, vel: { ...m.velocity }, health: 100, isDead: false }); break;
      }
      case 'ballSegment': { const b = this.balls.get(m.id); if (b) { b.pos = { ...m.position }; b.vel = { ...m.velocity }; } break; }
      case 'ballDie': { this.balls.delete(m.id); break;
      }
      case 'crawlRoster': {
        for (const c of m.crawlers) {this.crawlers.set(c.id, { pos: { ...c.position }, vel: { ...c.velocity }, health: 100, isDead: false });}
        break;
      }
      case 'crawlSpawn': { this.crawlers.set(m.id, { pos: { ...m.position }, vel: { x: 0, y: 0, z: 0 }, health: 100, isDead: false }); break;
      }
      case 'crawlEvt': { const c = this.crawlers.get(m.id); if (c) { c.pos = { ...m.position }; c.vel = { ...m.velocity }; } break; }
      case 'crawlDie': { this.crawlers.delete(m.id); break;
      }
      case 'flagUpdate': {
        for (const f of m.flags) {this.flags.set(f.team, { pos: { ...f.pos }, state: f.state, carrier: f.carrier });}
        break;
      }
      case 'deploySpawn': {
        this.deployables.set(m.id, { owner: m.owner, kind: m.kind, pos: { ...m.pos }, hp: 0 });
        break;
      }
      case 'deployGone': { this.deployables.delete(m.id); break;
      }
      case 'deployHp': { const d = this.deployables.get(m.id); if (d) {d.hp = m.hp;} break; }
      case 'playerJoined': {
        this.roster.set(m.playerId, { pos: { ...m.position }, vel: { x: 0, y: 0, z: 0 }, health: 100, isDead: false, team: m.team, cls: m.armorClass });
        break;
      }
      case 'playerLeft': { this.roster.delete(m.playerId); break;
      }
      case 'teamUpdate': {
        const e = this.roster.get(m.playerId);
        if (e) {e.team = m.team;}
        break;
      }
      case 'tickUpdate': { this.applyTick(m.updates); break;
      }
      case 'wireIds': {
        for (const [id, pid] of Object.entries(m.add)) {
          const wid = Number(id);
          // Re-seat without remove: the departed owner's baseline must
          // not feed the new owner's masked deltas (same fix as wireIn).
          if (this.wireIds.has(wid)) {this.tickPool.byId.delete(wid);}
          this.wireIds.set(wid, pid);
        }
        for (const id of (m.remove ?? []) as number[]) {
          this.wireIds.delete(id);
          this.tickPool.byId.delete(id); // retired baseline dies with the id
        }
        break;
      }
      case 'playerHit': {
        if (m.seq !== undefined) {
          if (m.seq <= this.lastHitSeq) { this.tel.dedupDrops++; break; }
          this.lastHitSeq = m.seq;
        }
        this.logEv(`hit tgt=${m.targetId} by=${m.shooterId} dmg=${m.damage} hp=${m.health} seq=${m.seq ?? '-'}`);
        if (m.targetId === this.id) { this.tel.hitsTaken++; this.self.health = m.health; this.lastAttacker = { at: Date.now(), shooterId: m.shooterId }; }
        if (m.shooterId === this.id) {this.tel.hitsDealt++; this.onHitConfirm?.(m.targetId, m.shotId);}
        const e = this.roster.get(m.targetId);
        if (e) {e.health = m.health;}
        break;
      }
      case 'playerKill': {
        this.logEv(`kill tgt=${m.targetId} by=${m.shooterId}`);
        if (m.shooterId === this.id) {this.tel.kills++;}
        if (m.targetId === this.id) { this.tel.deaths++; this.self.isDead = true; this.self.health = 0; }
        const e = this.roster.get(m.targetId);
        if (e) { e.isDead = true; e.health = 0; }
        break;
      }
      case 'playerRespawn': {
        this.logEv(`respawn ${m.playerId}`);
        if (m.playerId === this.id) {
          this.self.isDead = false;
          this.self.health = 100;
          this.self.pos = { ...m.position };
          // Respawn is a full state reset - keeping the pre-death
          // velocity launches the local sim off the spawn point while
          // the server shadow starts stationary (~35m/s × seconds of
          // phantom divergence → judge 'Movement cheat' false trips).
          this.self.vel = { x: 0, y: 0, z: 0 };
        }
        const e = this.roster.get(m.playerId);
        if (e) { e.isDead = false; e.health = 100; e.pos = { ...m.position }; if (m.armorClass) {e.cls = m.armorClass;} }
        break;
      }
      case 'yourHealth': { this.self.health = m.health; break;
      }
      case 'knockback': { if (m.targetId === this.id) {this.onKnockback?.(m.position, m.force, m.pull);} break;
      }
      case 'correction': {
        this.tel.corrections++;
        this.self.pos = { ...m.position };
        this.self.vel = { ...m.velocity };
        break;
      }
      case 'shotRejected': {
        const n = (this.tel.rejects.get(m.reason) ?? 0) + 1;
        this.tel.rejects.set(m.reason, n);
        this.onShotRejected?.(m);
        break;
      }
      case 'claimDropped': { this.onClaimDropped?.(m); break;
      }
      case 'projectileCreated': {
        if (m.ownerId === this.id && m.shotId) {
          this.projectiles.set(m.shotId, m.projectileId);
          this.onOwnShellEcho?.(m.shotId, (m as { bloomSeq?: number }).bloomSeq);
        }
        this.tel.projCreated.push({ projectileId: m.projectileId, ownerId: m.ownerId, age: m.age ?? 0 });
        break;
      }
      case 'projectileDestroyed': { this.projectiles.delete(m.shotId ?? ''); break;
      }
      case 'pong': { this.pingMs = Date.now() - m.timestamp; break;
      }
      case 'srvPing': {
        this.tel.srvPingRx += 1;
        this.srvPingMs = m.rtt;
        if (m.timestamp !== undefined) {
          const rx = this.pingRxAt.get(m.timestamp);
          if (rx !== undefined) {
            this.pingRxAt.delete(m.timestamp);
            this.serverClock.pingReceived(m.timestamp, m.rtt, rx, undefined, true);
          }
        }
        break;
      }
      // Server-issued RTT probe - echo verbatim like the browser's
      // pingReceived; the timestamp is the server's clock, not ours.
      // stamp + rtt/2 also seeds the clock offset fireAt rides on -
      // same math as NetworkManager.pingReceived.
      case 'ping': {
        this.tel.pingRx += 1;
        this.send({ type: 'pong', timestamp: m.timestamp });
        const rx = Date.now();
        this.pingRxAt.set(m.timestamp, rx);
        if (this.pingRxAt.size > 8) {this.pingRxAt.delete(this.pingRxAt.keys().next().value as number);}
        this.serverClock.pingReceived(m.timestamp, this.srvPingMs ?? this.pingMs, rx, m.clk);
        break;
      }
    }
    void EVENT_TYPES; // doc anchor for future event taps
  }
}
