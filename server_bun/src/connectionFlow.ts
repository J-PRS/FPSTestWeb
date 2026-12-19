// Socket flow-control policy for ConnectionManager - the backlog,
// keepalive, join-drain, and drowned-client thresholds read as one contract.

/** Tick frames are drop-safe (peers extrapolate), so a socket that can't
 *  drain must not queue them unboundedly -- a stalled connection otherwise
 *  grows memory while the player sees a worse-than-lossy feed. Above this
 *  backlog the frame is dropped before it hits the send queue. Only the
 *  tick hot path is gated; reliable control/ball traffic still queues. */
export const MAX_TICK_BACKLOG = 256 * 1024;
/** Sparse keepalive on backlogged sockets -- every 4th tick rides through
 *  (~5Hz at 20Hz) instead of all-or-nothing silence. A congested-but-
 *  draining link keeps remotes alive at degrade cadence (interest
 *  philosophy: degrade, never cull); a truly dead reader still feeds the
 *  drown clock and closes on the same schedule. */
export const SHED_KEEPALIVE = 4;
/** Intro-gate grace: ~3s at 20Hz. A join burst legitimately takes
 *  seconds to drain on a slow link -- 'held' is honest while it does.
 *  Past the grace it's a socket that never drains: degrade to the
 *  sparse lane rather than starving the client silently forever. */
export const HELD_GRACE_TICKS = 60;

/** Join-burst hold: a freshly seated client's outbox carries gameState +
 *  rosters + wireIds (often >256KB) while its main thread is still busy
 *  loading the world -- every tick frame queued behind that burst is
 *  delivered stale or shed at the cap, and the seq gaps pollute loss
 *  telemetry with a pattern that isn't loss. Until the outbox first
 *  drains below this floor, tick frames are held (counted separately,
 *  not as drops); the seat's intro full window reseeds the basis either
 *  way, so nothing the client could have decoded is lost. */
export const INTRO_DRAIN_FLOOR = 32 * 1024;

/** Drowned-client drain: tick frames shed at 256KB because they are
 *  superseding state. Durable reliable truth must instead drain or die
 *  with the socket - silently skipping it inside the window manufactures
 *  missing joins/leaves/hits while the connection still looks healthy.
 *  Past this mark we start the clock; a socket still drowned after
 *  SLOW_FOR_MS is closed so the client reclaims through grace. */
export const DROWN_BYTES = 4 * 1024 * 1024;
export const SLOW_FOR_MS = 5000;
