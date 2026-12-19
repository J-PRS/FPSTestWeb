/**
 * Netcode v2 tier connect - tries transports best-first and hands back a
 * GameTransport. Order (see _docs/2026-09-26_netcode-v2.md):
 *
 *   WebTransport (QUIC datagrams) → WebRTC datachannel → WebSocket
 *
 * All three tiers are live. The ladder is the default: with no ?net the
 * WT/RTC probes run in parallel and the winner serves, WS underneath.
 * ?net=wt|ws pins one tier for testing.
 */

import {type ConnectionConfig, WebSocketConnection} from './WebSocketConnection.js';
import type { GameTransport } from './transport.js';
import type { ServerMessage } from '../../../shared/protocol.js';
import { netLogger } from './netLog.js';
import { tryWebTransport, wtProbeUnreachable } from './tiersWebTransport.js';
// failing for unrelated reasons. Cache the miss for 30s.
const MISS_CACHE_MS = 30_000;

const logger = netLogger('NetTiers');

/** Tier pin - the net worker can't read ?net off window.location, so the
 *  caller (WorkerTransport init / page code) passes it down. */
export interface TierOpts { net?: string; norotate?: boolean }

/** Best-tier selection: ?net=wt|ws pins a single tier; otherwise WT and
 *  RTC probe in parallel and the better of whatever succeeded wins. WS is
 *  always the floor. */
/** A config whose callbacks stay muted until `arm()` - lets a probe lose
 *  the tier race and tear down silently instead of impersonating a drop
 *  of the winning session. */
function muteable(config: ConnectionConfig): { config: ConnectionConfig; arm(): void } {
  let armed = false;
  const wrapped: Partial<ConnectionConfig> = {
    onConnect: (): void => { if (armed) {config.onConnect?.();} },
    onDisconnect: (c, r): void => { if (armed) {config.onDisconnect?.(c, r);} },
    onError: (e): void => { if (armed) {config.onError?.(e);} },
    onMessage: (m): void => { if (armed) {config.onMessage?.(m);} },
    onBinaryMessage: (b, rxAt, lane): void => { if (armed) {config.onBinaryMessage?.(b, rxAt, lane);} },
  };
  return {
    arm(): void { armed = true; },
    config: Object.assign({}, config, wrapped),
  };
}

/** ?net=ws|wt pins a single tier for testing. The raced probes were
 *  the session layer's bug source once - muteable/gen/flap-breaker/miss-
 *  cache now hold that fault line, so the ladder is the default again. */
async function pinnedTier(want: string | null | undefined, config: ConnectionConfig, opts?: TierOpts): Promise<GameTransport> {
  // A pinned tier must not silently substitute another transport - the
  // pin exists for lane-attributed measurement, and a quiet WS fallback
  // corrupts every census that trusts it. Fail the join loudly instead.
  if (want === 'wt') {
    const wt = await tryWebTransport(config, Object.assign({}, opts, { handshakeMs: 15_000 }));
    if (!wt) {throw new Error('net=wt pinned but the WebTransport handshake failed');}
    return wt;
  }
  logger.info('tier: WebSocket');
  return new WebSocketConnection(config);
}



export async function connectGameTransport(config: ConnectionConfig, opts?: TierOpts): Promise<GameTransport> {
  const want = opts?.net ?? 'auto';
  if (want !== 'auto') {return pinnedTier(want, config, opts);}
  const now = Date.now();
  const probeWt = now >= missUntil.wt;
  const wtC = muteable(config);
  // Hard cap - a dead/slow WT (non-QUIC origin, filterbox) must not
  // starve the ws floor. A late-resolving probe is orphaned with a muted
  // config: dispose it or it sits as a zombie lane holding a seat.
  let capExpired = false;
  const wt = probeWt
    ? await Promise.race([
        tryWebTransport(wtC.config, opts).then(
          (t): GameTransport | null => { if (capExpired) { t?.disconnect(); return null; } return t; },
          (error: unknown): null => { logger.warn('wt probe threw', { err: error instanceof Error ? error.message : String(error) }); return null; },
        ),
        new Promise<null>((res): void => { setTimeout((): void => res(null), 4000); }),
      ])
    : null;
  capExpired = true;
  // Only an actual probe refreshes the miss window - a skipped probe must
  // not extend the cache or the tier never gets retried. And only a probe
  // that REACHED the server is a WT verdict: across a restart every retry
  // fails at the wthash fetch, and caching those blinded the one reconnect
  // that mattered - the client landed on WS and never re-probed (the
  // deterministic wt -> ws downgrade the restartheal epilogues showed).
  if (probeWt && !wt && !wtProbeUnreachable()) {missUntil.wt = Date.now() + MISS_CACHE_MS;}
  if (wt) { wtC.arm(); logger.info('tier: WebTransport'); return wt; }
  if (probeWt && wtProbeUnreachable()) {
    // The server is DOWN - the WS floor can't connect either, and settling
    // on it would let its private retry loop own the whole down-window
    // with the probe never re-running: the generation would connect WS on
    // the server's return and never re-probe WT (the deterministic
    // wt -> ws post-restart downgrade the restartheal epilogues showed).
    // Fail the attempt instead - the outer loop re-probes every cycle, so
    // the first retry after the server boots measures WT fairly.
    throw new Error('server unreachable - wt probe inconclusive, retrying');
  }
  logger.info('tier: WebSocket');
  return new WebSocketConnection(config);
}

// Negative tier cache - a failed WT probe leaves the QUIC session pending
// in Chrome (cap: 64 per profile). Retrying every reconnect tick exhausts
// QUIC cap ("Too many pending WebTransport sessions") and the transport starts
const missUntil = { wt: 0 };
// Per-tier bench streak: a repeated flap doubles the bench (cap 4 min),
// a proven-healthy session halves it via rewardTier - a flat 30s both
// under-deters a flapping tier and over-punishes a spurious one.
const benchStreak = { wt: 0 };

/** Called when a tier carries live traffic past its warmup - decays the
 *  bench streak so one spurious flap doesn't lock a good lane out. */
export function rewardTier(tier: 'wt'): void {
  benchStreak[tier] = Math.max(0, benchStreak[tier] - 1);
}

/** Session-level bench - the flap breaker only sees onDisconnect, but a
 *  lane can die WITHOUT it: the zombie WT sessions the soak hits die
 *  server-side (E_SESSION_CLOSED on the reliable pump) while the client's
 *  session object still reports open, so the disconnect path never runs.
 *  The NM stall watchdog detects that shape (inbound = inputSync only)
 *  and calls this so the forced re-probe lands on WS, not back on the
 *  same dead tier. */
export function benchTier(tier: 'wt', ms?: number): number {
  const base = ms ?? MISS_CACHE_MS;
  const dur = Math.min(base * 2 ** benchStreak[tier], 240_000);
  benchStreak[tier] += 1;
  missUntil[tier] = Date.now() + dur;
  return missUntil[tier];
}

/** Server restarted (new bootId on the fresh gameState): every prior
 *  disconnect was process death, not a tier verdict - wipe the benches
 *  or a dev-watch respawn benches WT for minutes at a time. */
export function unbenchTiers(): void {
  missUntil.wt = 0;
  benchStreak.wt = 0;
  logger.info('server rebooted - tier benches cleared');
}


/**
 * GameTransport that runs the tier probe on connect() and delegates to the
 * winner. NetworkManager's factory hook is synchronous, so the probe is
 * lazy: sends made before resolution queue briefly (the winner flushes
 * them right after its own connect - same guarantee WebSocketConnection
 * already gives for pre-open sends).
 */
export class TieredTransport implements GameTransport {
  private inner: GameTransport | null = null;
  private pending: (string | Uint8Array)[] = [];
  private url: string | undefined;
  private closed = false;
  private attempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private connectedAt = 0;
  /** Connect-attempt epoch - losing-tier probes and stale reconnect timers
   *  fire callbacks too; only the CURRENT generation may re-arm a probe or
   *  claim the inner slot, or a loser's teardown orphans a live session
   *  (the connect storm: parallel sockets → "Player ID already connected"
   *  → new id minted → another orphan, ad infinitum). */
  private gen = 0;
  private static readonly BACKOFF_MS = 1000;

  constructor(private readonly config: ConnectionConfig, private readonly opts?: TierOpts) {}

  get tier(): GameTransport['tier'] | undefined { return this.inner?.tier; }

  connect(url?: string): void {
    this.url = url;
    this.gen += 1;
    const {gen} = this;
    this.closed = false;
    // Sends queued during a superseded attempt belong to that generation -
    // flushing them into the new probe could replay a stale join.
    this.pending.length = 0;
    // Per-generation connect marker - 0 until THIS attempt's onConnect.
    // Without the reset a lane that dies mid-handshake keeps an old stamp
    // and dodges the flap bench forever (the 15s join-timeout loop).
    this.connectedAt = 0;
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
    // A previous inner can still be alive here (its teardown raced the
    // new attempt) - orphaning its socket is exactly the session leak
    // that floods the server with parallel joins.
    if (this.inner) { const old = this.inner; this.inner = null; old.disconnect(); }
    // Re-probe on each (re)connect: the previous best tier may be gone.
    // Inner transports see wrapped callbacks - a drop re-arms the probe
    // here, mirroring WebSocketConnection's own reconnect loop so a WT/RTC
    // session survives a blip instead of dying on first packet loss.
    // A server session reject (stale token, id claimed) is an application
    // answer, not a transport fault - the tier stays eligible.
    let rejected = false;
    const innerConfig: ConnectionConfig = Object.assign({}, this.config, {onDisconnect: (code?: number, reason?: string): void => {
        // Stale generation - a losing probe's teardown or a superseded
        // attempt's timer. Forward nothing, schedule nothing.
        if (gen !== this.gen) {return;}
        this.config.onDisconnect?.(code, reason);
        if (this.closed) {return;}
        // Flap breaker: a tier that dies seconds after connecting is worse
        // than not having it - mark the miss so the re-probe skips it and
        // the session lands on WS instead of connect/disconnect looping.
        const flapTier = this.inner?.tier;
        if (flapTier === 'wt' && !rejected &&
            (this.connectedAt === 0 || Date.now() - this.connectedAt < 10_000)) {
          missUntil[flapTier] = Date.now() + MISS_CACHE_MS;
          logger.warn(`${flapTier} session flapped - tier benched for 30s`, { code, reason });
        }
        // WebSocketConnection runs its own reconnect loop - reprobing here
        // would double-schedule connections.
        if (this.inner instanceof WebSocketConnection) {return;}
        if (this.attempts < (this.config.maxReconnectAttempts ?? Infinity)) {
this.attempts += 1;
          // A long-stable session's first retry jumps the queue - the 1s
          // probe cadence is dead time the player feels when the drop was
          // a transient blip. Young/dead-on-arrival sessions keep the full
          // cadence: they're the flap/boot-loop candidates.
          const uptime = this.connectedAt > 0 ? Date.now() - this.connectedAt : 0;
          const delay = this.attempts === 1 && uptime > 10_000 ? 150 : TieredTransport.BACKOFF_MS;
          this.reconnectTimer = setTimeout((): void => {
            if (!this.closed && this.gen === gen) {this.connect(this.url);}
          }, delay);
        }
      },onConnect: (): void => {
        if (gen !== this.gen) {return;}
        this.attempts = 0;
        this.connectedAt = Date.now();
        this.config.onConnect?.();
      },onMessage: (data: ServerMessage): void => { if (data.type === 'sessionRejected') {rejected = true;} if (gen === this.gen) {this.config.onMessage?.(data);} },onBinaryMessage: (data: Uint8Array, rxAt?: number, lane?: 'dg' | 'rel'): void => { if (gen === this.gen) {this.config.onBinaryMessage?.(data, rxAt, lane);} }});
    connectGameTransport(innerConfig, this.opts).then((t): void => {
      if (this.closed || gen !== this.gen) { t.disconnect(); return; }
      this.inner = t;
      t.connect(url);
      for (const d of this.pending) {
        // The join queued before the probe picked a lane - it advertises
        // 'transport' but couldn't know it; stamp the negotiated tier here.
        t.send(typeof d === 'string' && d.startsWith('{"type":"join"')
          ? ((): string => { try { const j = JSON.parse(d) as { transport?: string }; j.transport = t.tier; return JSON.stringify(j); } catch { return d; } })()
          : d);
      }
      this.pending.length = 0;
    return; }).catch((error): void => {
      if (gen !== this.gen) {return;}
      this.config.onError?.(error instanceof Error ? error : new Error(String(error)));
      // A failed probe is a failed connect - cycle the outer loop so the
      // next attempt re-probes. This is the path the server-down window
      // drives: no inner transport exists to retry, so without the timer
      // the generation would die here and never notice the server boot.
      if (!this.closed) {
        this.reconnectTimer = setTimeout((): void => {
          if (!this.closed && this.gen === gen) {this.connect(this.url);}
        }, TieredTransport.BACKOFF_MS);
      }
    });
  }

  send(data: string | Uint8Array): boolean {
    if (this.inner) {return this.inner.send(data);}
    // Binary frames are volatile state - keep only the freshest while the
    // probe resolves, same rule WebSocketConnection applies during downtime.
    // Keepalives are volatile too: a ping queued during a multi-second wt
    // probe flushes BEFORE the join the server demands first (the rejected-
    // handshake flap storm - every retry died on 'pre-join ping').
    if (typeof data === 'string' &&
        (data.startsWith('{"type":"ping"') || data.startsWith('{"type":"pong"') || data.startsWith('{"type":"clientStats"') || data.startsWith('{"type":"tickNack"'))) {
      return true;
    }
    if (data instanceof Uint8Array) {
      this.pending = this.pending.filter((m): boolean => !(m instanceof Uint8Array));
    }
    if (this.pending.length < 100) {this.pending.push(data);}
    return false;
  }

  connected(): boolean { return this.inner?.connected() ?? false; }
  disconnect(): void {
    this.closed = true;
    if (this.reconnectTimer) {clearTimeout(this.reconnectTimer);}
    this.inner?.disconnect();
  }
}
