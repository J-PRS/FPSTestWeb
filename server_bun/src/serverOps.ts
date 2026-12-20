import { monitorEventLoopDelay, type IntervalHistogram } from 'perf_hooks';
import { readdirSync, readFileSync } from 'node:fs';
import { CONFIG } from './config.js';
import type { GameServer } from './GameServer.js';
import type { PlayerState } from './types.ts';
import { wallNow } from './wallClock.ts';
import { SERVER_VERSION, SERVER_BUILD } from './version.ts';

// Ops/metrics surface - totalPlayers, the server-browser card, the
// /health row and the /metrics snapshot. GameServer is the host; these
// take it flat (same pattern as the client *Host splits).

// monitorEventLoopDelay - enabled lazily on first scrape (perf_hooks
// needs a live loop on Bun). Exported in ms.
let _eld: IntervalHistogram | null = null;
function eventLoopHist(): IntervalHistogram {
  if (!_eld) {
    _eld = monitorEventLoopDelay({ resolution: 20 });
    _eld.enable();
  }
  return _eld;
}

export function totalPlayers(g: GameServer): number {
  let n = 0;
  for (const room of g.rooms.values()) {n += room.playerCount();}
  return n;
}
interface SplitBucket {
  wtN: number; wtLoss: number; wtGap: number; wtPing: number; wtStarveMs: number;
  wsN: number; wsLoss: number; wsGap: number; wsPing: number; wsStarveMs: number;
}

interface HistAcc {
  n: number; loss: number; ping: number; gap: number; starveMs: number;
  wtLoss: number; wtGap: number; wtPing: number; wsLoss: number; wsGap: number; wsPing: number;
  buckets: Map<number, SplitBucket>;
}

function emptyBucket(): SplitBucket {
  return { wtN: 0, wtLoss: 0, wtGap: 0, wtPing: 0, wtStarveMs: 0, wsN: 0, wsLoss: 0, wsGap: 0, wsPing: 0, wsStarveMs: 0 };
}

function noteHist(acc: HistAcc, h: { at: number; ping: number; loss: number; gap: number; starveMs: number }, transport: string | undefined): void {
  acc.n += 1;
  acc.loss = Math.max(acc.loss, h.loss);
  acc.ping = Math.max(acc.ping, h.ping);
  acc.gap = Math.max(acc.gap, h.gap);
  acc.starveMs = Math.max(acc.starveMs, h.starveMs);
  const bucketAt = Math.floor(h.at / 5000) * 5000;
  const bucket = acc.buckets.get(bucketAt) ?? emptyBucket();
  acc.buckets.set(bucketAt, bucket);
  if (transport === 'wt') {
    acc.wtLoss = Math.max(acc.wtLoss, h.loss);
    acc.wtGap = Math.max(acc.wtGap, h.gap);
    acc.wtPing = Math.max(acc.wtPing, h.ping);
    bucket.wtN += 1;
    bucket.wtLoss = Math.max(bucket.wtLoss, h.loss);
    bucket.wtGap = Math.max(bucket.wtGap, h.gap);
    bucket.wtPing = Math.max(bucket.wtPing, h.ping);
    bucket.wtStarveMs = Math.max(bucket.wtStarveMs, h.starveMs);
  } else if (transport === 'ws') {
    acc.wsLoss = Math.max(acc.wsLoss, h.loss);
    acc.wsGap = Math.max(acc.wsGap, h.gap);
    acc.wsPing = Math.max(acc.wsPing, h.ping);
    bucket.wsN += 1;
    bucket.wsLoss = Math.max(bucket.wsLoss, h.loss);
    bucket.wsGap = Math.max(bucket.wsGap, h.gap);
    bucket.wsPing = Math.max(bucket.wsPing, h.ping);
    bucket.wsStarveMs = Math.max(bucket.wsStarveMs, h.starveMs);
  }
}

function linkBad(loss: number, gap: number, ping: number, starveMs: number): boolean {
  return loss >= 5 || gap >= 5 || ping >= 120 || starveMs >= 1000;
}

function bucketScore(b: SplitBucket): number {
  return Math.max(b.wtLoss, b.wsLoss) * 4 + Math.max(b.wtGap, b.wsGap) * 2 + Math.max(b.wtPing, b.wsPing) / 100;
}

function splitWorstFields(worst: SplitBucket | undefined, worstAt: number, now: number): Record<string, number> {
  if (!worst) {
    return { splitWorstAgeS: 0, splitWorstWtLoss: 0, splitWorstWsLoss: 0, splitWorstWtGap: 0, splitWorstWsGap: 0, splitWorstWtPing: 0, splitWorstWsPing: 0 };
  }
  return {
    splitWorstAgeS: Math.max(0, Math.round((now - worstAt) / 1000)),
    splitWorstWtLoss: worst.wtLoss, splitWorstWsLoss: worst.wsLoss,
    splitWorstWtGap: worst.wtGap, splitWorstWsGap: worst.wsGap,
    splitWorstWtPing: worst.wtPing, splitWorstWsPing: worst.wsPing,
  };
}

function splitRollup(buckets: Map<number, SplitBucket>, now: number): Record<string, number> {
  let n = 0, bothBad = 0, wtOnlyBad = 0, wsOnlyBad = 0, worstAt = 0, worstScore = -1, worst: SplitBucket | undefined;
  for (const [at, b] of buckets) {
    if (b.wtN === 0 || b.wsN === 0) {continue;}
    n += 1;
    const wtBad = linkBad(b.wtLoss, b.wtGap, b.wtPing, b.wtStarveMs);
    const wsBad = linkBad(b.wsLoss, b.wsGap, b.wsPing, b.wsStarveMs);
    if (wtBad && wsBad) {bothBad += 1;}
    else if (wtBad) {wtOnlyBad += 1;}
    else if (wsBad) {wsOnlyBad += 1;}
    const score = bucketScore(b);
    if (score > worstScore || (score === worstScore && at > worstAt)) {
      worstScore = score;
      worstAt = at;
      worst = b;
    }
  }
  return {
    splitBuckets: n, splitBothBad: bothBad, splitWtOnlyBad: wtOnlyBad, splitWsOnlyBad: wsOnlyBad,
    ...splitWorstFields(worst, worstAt, now),
  };
}

interface CurrAcc {
  n: number; fpsSum: number; fpsMin: number; loss: number; ping: number; gap: number; starve: number; starveMs: number; drainMs: number;
  wtN: number; wtLoss: number; wtGap: number; wsN: number; wsLoss: number; wsGap: number;
}

function noteCurrent(acc: CurrAcc, s: NonNullable<PlayerState['clientStats']>, transport: string | undefined): void {
  acc.n += 1;
  acc.fpsSum += s.fps;
  acc.fpsMin = Math.min(acc.fpsMin, s.fps);
  acc.loss = Math.max(acc.loss, s.loss);
  acc.ping = Math.max(acc.ping, s.ping);
  acc.gap = Math.max(acc.gap, s.gap ?? 0);
  acc.starve = Math.max(acc.starve, s.starve ?? 0);
  acc.starveMs = Math.max(acc.starveMs, s.starveMs ?? 0);
  acc.drainMs = Math.max(acc.drainMs, s.drainMsMax ?? 0);
  if (transport === 'wt') {
    acc.wtN += 1;
    acc.wtLoss = Math.max(acc.wtLoss, s.loss);
    acc.wtGap = Math.max(acc.wtGap, s.gap ?? 0);
  } else if (transport === 'ws') {
    acc.wsN += 1;
    acc.wsLoss = Math.max(acc.wsLoss, s.loss);
    acc.wsGap = Math.max(acc.wsGap, s.gap ?? 0);
  }
}

export function clientStatsRollup(players: Iterable<PlayerState>, now: number): Record<string, number> | undefined {
  const cur: CurrAcc = { n: 0, fpsSum: 0, fpsMin: Infinity, loss: 0, ping: 0, gap: 0, starve: 0, starveMs: 0, drainMs: 0, wtN: 0, wtLoss: 0, wtGap: 0, wsN: 0, wsLoss: 0, wsGap: 0 };
  const hist: HistAcc = { n: 0, loss: 0, ping: 0, gap: 0, starveMs: 0, wtLoss: 0, wtGap: 0, wtPing: 0, wsLoss: 0, wsGap: 0, wsPing: 0, buckets: new Map() };
  for (const p of players) {
    const s = p.clientStats;
    if (!s) {continue;}
    // The 90s ring survives the instantaneous freshness window: otherwise
    // the exact burst that killed/stalled a client disappears before an
    // operator can scrape /metrics. Transport maxima are the attribution
    // experiment - simultaneous WT+WS degradation convicts the shared
    // path, WT-only degradation points at UDP/QUIC treatment.
    for (const h of s.hist ?? []) {
      if (now - h.at > 90_000) {continue;}
      noteHist(hist, h, p.transport);
    }
    if (now - s.at > 30_000) {continue;}
    noteCurrent(cur, s, p.transport);
  }
  if (cur.n === 0 && hist.n === 0) {return undefined;}
  return {
    n: cur.n, fpsAvg: cur.n ? Math.round(cur.fpsSum / cur.n) : 0, fpsMin: cur.n ? cur.fpsMin : 0,
    lossMax: cur.loss, pingMax: cur.ping, gapMax: cur.gap, starveMax: cur.starve, starveMsMax: cur.starveMs, drainMsMax: cur.drainMs,
    wtN: cur.wtN, wtLossMax: cur.wtLoss, wtGapMax: cur.wtGap, wsN: cur.wsN, wsLossMax: cur.wsLoss, wsGapMax: cur.wsGap,
    histN: hist.n, histLossMax: hist.loss, histPingMax: hist.ping, histGapMax: hist.gap, histStarveMsMax: hist.starveMs,
    histWtLossMax: hist.wtLoss, histWtGapMax: hist.wtGap, histWtPingMax: hist.wtPing,
    histWsLossMax: hist.wsLoss, histWsGapMax: hist.wsGap, histWsPingMax: hist.wsPing,
    ...splitRollup(hist.buckets, now),
  };
}

  /** Server-browser card: what a master list / LAN browser displays per
   *  host. Cheap to poll - one row per room, no per-player data. */
export function getServerInfo(g: GameServer): Record<string, unknown> {
    const uptimeS = Math.floor((wallNow() - g.ops.startedAt) / 1000);
    return {
      name: CONFIG.serverName,
      version: SERVER_VERSION,
      region: CONFIG.serverRegion || undefined,
      tickRate: CONFIG.tickRate,
      maxPlayers: CONFIG.maxPlayers,
      players: totalPlayers(g),
      uptimeS,
      rooms: g.listRooms(),
    };
  }

export function getHealthStatus(g: GameServer): Record<string, unknown> {
    // 'degraded' when anything's already on fire: a quarantined room
    // stopped simulating, or the tick loop is running meaningfully late.
    // A monitor polling /health sees the failure instead of 'running'.
    const quarantined = g.tickLoop.quarantinedRooms();
    // Bun's setInterval fires ~11ms late at baseline - degraded means the
    // loop is losing a real slice of the 50ms budget, not normal jitter.
    const lagBad = g.ops.tickLagSamples > 100 && g.ops.tickLagMsSum / g.ops.tickLagSamples > 20;
    const degraded = quarantined.length > 0 || lagBad;
    let status = 'running';
    if (g.draining) {status = 'draining';}
    else if (degraded) {status = 'degraded';}
    return Object.assign({}, {status,version: SERVER_VERSION,build: SERVER_BUILD,bun: Bun.version,players: totalPlayers(g),maxPlayers: CONFIG.globalMaxPlayers || CONFIG.maxPlayers,tickRate: CONFIG.tickRate,boot: process.env.FPS_BOOT ?? null}, (quarantined.length > 0 ? { quarantined } : {}), (lagBad ? { tickLagMsAvg: Number((g.ops.tickLagMsSum / g.ops.tickLagSamples).toFixed(1)) } : {}));
  }

  /** Ops snapshot for /metrics - counts since boot plus tick-lag stats,
   *  with per-room occupancy/ball counts for match-level observability. */
export function getMetrics(g: GameServer): Record<string, unknown> {
    const o = g.ops;
    const now = wallNow();
    // Event-loop stall histogram - catches what tickLag can't: ANY long
    // task on the loop (GC, a fat message handler, sync fs). Reset per
    // scrape so each window is fresh; lazy-init since perf_hooks needs
    // a live loop. Values arrive in ns, exported in ms.
    const eld = eventLoopHist();
    const eldStats = {
      p50: Number((eld.percentile(50) / 1e6).toFixed(2)),
      p99: Number((eld.percentile(99) / 1e6).toFixed(2)),
      max: Number((eld.max / 1e6).toFixed(2)),
    };
    eld.reset();
    const uptimeS = Math.floor((now - o.startedAt) / 1000);
    const rooms = [...g.rooms.values()].map(r => {
      const clientStats = clientStatsRollup(r.players.getAllPlayers().values(), now);
      return {
      name: r.name,
      players: r.playerCount(),
      humans: r.players.getHumanCount(),
      // Names so deploy drains can skip a wait when the only humans are
      // the operator testing their own build - a count can't tell that.
      humanNames: [...r.players.getAllPlayers().values()].filter(p => !p.isBot).map(p => p.name).filter(Boolean),
      balls: r.ballSim.ballCount,
      clientStats,
      scores: r.modeSpec?.teams ? Object.assign({}, r.scores) : undefined,
      // Bot CPU per stage as ms/sec over the last 10s window - a room
      // melting on think/drive shows it here instead of needing a soak.
      botMs: r.bots ? {
        flagGoal: Number(r.bots.stageMs[0]!.toFixed(1)), build: Number(r.bots.stageMs[1]!.toFixed(1)),
        think: Number(r.bots.stageMs[2]!.toFixed(1)), fire: Number(r.bots.stageMs[3]!.toFixed(1)),
        drive: Number(r.bots.stageMs[4]!.toFixed(1)),
        // Single-tick burst maxima (ms) over the window - the freeze
        // attribution: which stage spiked, not which averages hot.
        burst: r.bots.stageMaxWin.map(v => Number(v.toFixed(1))),
      } : undefined,
      botIdle: r.bots?.parkedCount(),
      botParked: r.bots?.parkedDebug(),
      pickups: r.pickups?.snapshot().length ?? 0,
      gracePending: r.sessions?.graceInRoom(r.name) ?? 0,
      ballSimNow: r.ballSim.simNow,
      // Clock-offset instrument: fireAt uplink vs the unblended pong
      // channel. Persistent nonzero bias is the rewind/fireAt window
      // skew, the number behind trajDiv/dmg-echo drift.
      uplinkBias: ((): { n: number; avg: number; maxAbs: number; life: { n: number; avg: number; maxAbs: number } } | undefined => {
        const b = r.moveSim.uplinkBiasStats();
        return b.n > 0 || b.life.n > 0 ? b : undefined;
      })(),
      // Since-boot judge/claim counters - the room's 15s rollup clears
      // per flush, so scrapes need the cumulative mirror.
      health: Object.fromEntries(r.healthTotal),
      };
    });
    const mem = process.memoryUsage();
    return {
      uptimeS,
      players: totalPlayers(g),
      humans: [...g.rooms.values()].reduce((n, r): number => n + r.players.getHumanCount(), 0),
      memMB: {
        rss: Number((mem.rss / 1_048_576).toFixed(1)),
        heapUsed: Number((mem.heapUsed / 1_048_576).toFixed(1)),
        heapTotal: Number((mem.heapTotal / 1_048_576).toFixed(1)),
      },
      // Last 10s tick-fanout window - null until a player has been connected
      // long enough to close one.
      bandwidth: g.tickLoop.bandwidthWindow(),
      quarantined: g.tickLoop.quarantinedRooms(),
      rooms,
      joins: o.joins,
      // Join-phase rollup - wait = upgrade→handshake (inbound starvation),
      // work = seat+worldstate emit. introDrain lives per-room in health.
      joinMs: {
        n: o.joinN,
        waitAvg: o.joinN ? Number((o.joinWaitMsSum / o.joinN).toFixed(1)) : 0,
        waitMax: o.joinWaitMsMax,
        workAvg: o.joinN ? Number((o.joinWorkMsSum / o.joinN).toFixed(1)) : 0,
        workMax: o.joinWorkMsMax,
      },
      leaves: o.leaves,
      // Close attribution - ws close-code histogram + pre-seat deaths;
      // settles whether a mass drop was drown(1011), timeout(1000), or
      // client-side (1006) without log spelunking.
      closeCodes: Object.fromEntries(o.closeCodes),
      closesUnseated: o.closesUnseated,
      msgsIn: o.msgsIn,
      msgsRejected: o.msgsRejected,
      posBinPlain: o.posBinPlain,
      posBinAimSized: o.posBinAimSized,
      // Session lifecycle rollup - live census + per-edge totals +
      // anomaly counters (illegal edges, rebegin-over-live, reclaim on
      // non-live). Anomalies > 0 means lifecycle code disagreed with the
      // state machine - page on it.
      sessions: g.registry.metrics(),
      tiers: { ws: o.tierWs, wt: o.tierWt, rtc: o.tierRtc, other: o.tierOther },
      // Native QUIC queue/loss counters - client seq holes alone cannot
      // separate network loss from transport buffer eviction/backpressure.
      wt: g.wtMetricsProvider?.(),
      tickLagMs: {
        avg: o.tickLagSamples ? Number((o.tickLagMsSum / o.tickLagSamples).toFixed(2)) : 0,
        max: o.tickLagMsMax,
      },
      // Deadline overruns the compensated timer skipped - nonzero means
      // the loop stalled hard enough to lose whole ticks (GC pause,
      // syscall storm) rather than merely running late.
      ticksDropped: o.ticksDropped ?? 0,
      eventLoopDelayMs: eldStats,
      // Heap census - heapUsed flat while rss ratchets = allocator cache
      // retention (Bun's libpas holds freed backing stores), not a leak.
      memory: ((): Record<string, number> => {
        const m = process.memoryUsage();
        return { rssMb: Math.round(m.rss / 1_048_576), heapUsedMb: Math.round(m.heapUsed / 1_048_576), heapTotalMb: Math.round(m.heapTotal / 1_048_576) };
      })(),
      // Per-thread CPU (Linux /proc, undefined elsewhere) - splits "JS
      // loop busy" from "native helpers busy" (GC markers/JIT/io) which
      // the cpuprofile can't see. Consumers diff successive scrapes.
      threadCpu: threadCpu(),
    };
  }

/** Linux procfs per-thread cumulative CPU ms (self/task entries' stat).
 *  Returns undefined on platforms without procfs (Windows/macOS). */
function threadCpu(): { tid: number; comm: string; cpuMs: number }[] | undefined {
  try {
    const dir = `/proc/self/task`;
    const out: { tid: number; comm: string; cpuMs: number }[] = [];
    for (const tid of readdirSync(dir)) {
      try {
        const stat = readFileSync(`${dir}/${tid}/stat`, 'utf8');
        // comm is "(name)" possibly containing spaces - split after it.
        const end = stat.lastIndexOf(')');
        const comm = stat.slice(stat.indexOf('(') + 1, end);
        const f = stat.slice(end + 2).split(' ');
        // fields after comm: state(3) → utime is field 14 → index 11
        const utime = Number(f[11] ?? 0), stime = Number(f[12] ?? 0);
        out.push({ tid: Number(tid), comm, cpuMs: Math.round((utime + stime) * 10) }); // 100Hz jiffies
      } catch { /* thread exited mid-read */ }
    }
    return out.toSorted((a, b): number => b.cpuMs - a.cpuMs).slice(0, 12);
  } catch { return undefined; }
}

