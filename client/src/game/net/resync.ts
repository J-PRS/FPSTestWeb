// Alt-tab catch-up - a hidden tab throttles rAF to ~1fps while the wire
// keeps delivering in real time, so the backgrounded interval piles up as
// client-side prediction debt (CFWK corrections + stale shells/fx). The
// fix is the player's proposal: don't rewind, refetch. On regain after a
// long hidden stretch we drop the volatile layer locally and ask the
// server to replay the world state (gameState + rosters).

import type { NetCtx } from './ctx.js';

// Below this the normal prediction paths already bridge the gap fine - 
// resync is for real alt-tabs, not a quick task switch.
const HIDDEN_RESYNC_MS = 3000;

let lastRebaseAt = 0;
/** ms since the volatile layer was last dropped for a world rebase
 *  (hidden regain or gameState snapshot). Parity verdicts discovered in
 *  that window are replayed backlog - rest edges/knockbacks the client
 *  never had sim-time to predict - not live mirror bugs. */
export function msSinceRebase(): number {
  return lastRebaseAt === 0 ? Infinity : performance.now() - lastRebaseAt;
}

// Volatile-visual seating: between a rebase and the gameState re-seat
// the wire backlog drains stale fire/spawn events into the world - the
// zombie-sky factory (2026-12-11 post-restore evidence: hundreds of
// mortar shells + trails alive that died server-side minutes before).
// gameState re-seeds every durable truth, so volatile visuals from the
// gap are never trustworthy; spawns resume when truth lands (the seat
// marks the end of the backlog - everything after it is live fire).
// The cap covers a resync the server never answers: rather a few
// seconds of possibly-stale spawns than a permanently blind world.
let truthSeatedAt = 0;
let unseatedAt = 0;
const UNSEATED_CAP_MS = 5000;
export function markRebaseUnseated(): void {
  truthSeatedAt = 0;
  unseatedAt = performance.now();
}
export function markTruthSeated(): void {
  truthSeatedAt = performance.now();
  unseatedAt = 0;
}
export function volatileVisualsSeated(): boolean {
  if (unseatedAt === 0) {return true;}
  if (truthSeatedAt >= unseatedAt) {return true;}
  return performance.now() - unseatedAt > UNSEATED_CAP_MS;
}

/** Volatile visuals can't be trusted after a backlog - shells the client
 *  fast-forwarded blind and fx that spawned (and slow-mo decayed at 5%
 *  speed) while the tab was hidden. Kill them; authoritative state
 *  (gameState/rosters/resync reply) re-seeds truth. Local shells stay. */
export function dropVolatileWorldFx(w: { projectiles: { isRemote: boolean; dispose(): void }[]; explosions: { dispose(): void }[]; implosions: { dead: boolean }[] }): number {
  lastRebaseAt = performance.now();
  let dropped = 0;
  // Splice in place - the dump/debug ctx captured world.projectiles by
  // reference at wire-up; rebinding the array leaves every such holder
  // reading a frozen list forever (the "0 live" artifact after resync).
  for (let i = w.projectiles.length - 1; i >= 0; i -= 1) {
    const p = w.projectiles[i]!;
    if (!p.isRemote) {continue;}
    p.dispose();
    w.projectiles.splice(i, 1);
dropped += 1;
  }
  for (const e of w.explosions) { e.dispose(); }
  w.explosions.length = 0;
  for (const i of w.implosions) { i.dead = true; }
  w.implosions.length = 0;
  return dropped;
}

export function wireResync(ctx: NetCtx): void {
  const { deps, networkManager } = ctx;
  let hiddenAt: number | null = null;

  const rebase = (why: string, hiddenMs: number): void => {
    if (deps.world.playbackMode) {return;}
    // Dedupe the starve-tick vs visibilitychange double-fire on regain
    // (order isn't guaranteed) - and a rebase the gameState handler just
    // ran means truth is already fresh.
    if (lastRebaseAt !== 0 && performance.now() - lastRebaseAt < 2000) {return;}
    // Purge even while disconnected - the socket often dies during the
    // hidden stretch ("CONNECTION LOST" on return) and gating the purge
    // on isConnected() let the whole backlog survive into reconnect.
    markRebaseUnseated();
    const dropped = dropVolatileWorldFx(deps.world);
    if (!networkManager.isConnected()) {
      deps.logger.warn(`[Resync] ${why} ${(hiddenMs / 1000).toFixed(1)}s offline - dropped ${dropped} remote shells`);
      return;
    }

    // A correction arriving now must hard-snap to the echoed state - 
    // replaying the journaled inputs of the whole hidden interval is the
    // visible "rewinding" storm.
    networkManager.dropInputJournal();
    networkManager.sendResync();
    deps.logger.warn(`[Resync] ${why} ${(hiddenMs / 1000).toFixed(1)}s - dropped ${dropped} remote shells, requested world-state replay`);
  };

  document.addEventListener('visibilitychange', (): void => {
    if (document.hidden) {
      hiddenAt = performance.now();
      return;
    }
    const hiddenMs = hiddenAt === null ? 0 : performance.now() - hiddenAt;
    hiddenAt = null;
    if (hiddenMs < HIDDEN_RESYNC_MS) {return;}
    rebase('hidden', hiddenMs);
  });

  // Wall-clock starvation twin: an occluded window or a lock screen stops
  // rAF exactly like a hidden tab but never fires visibilitychange (the
  // 2026-12-11 live desync - JP came back to unpickable gizmos after the
  // covered-window interval, and none of this machinery had engaged).
  // The first frame after a multi-second stall means the world is as
  // stale as a hidden tab's, so run the identical purge+refetch. True
  // hidden tabs are skipped here - the visibilitychange path owns them.
  let lastFrameMs = performance.now();
  // Boot-window suppression: the join compile stall (multi-second frame
  // gaps behind the veil) is not world staleness - the joining gameState
  // IS fresh truth, and a rebase here purges live shells + refetches
  // redundantly inside the fragile join window. 20s covers the slowest
  // measured veil; wiring is once per page boot, so wire-time is boot.
  const wiredAt = performance.now();
  frameTickHook = (): void => {
    const now = performance.now();
    const gap = now - lastFrameMs;
    lastFrameMs = now;
    if (gap < HIDDEN_RESYNC_MS) {return;}
    if (document.hidden) {return;}
    if (now - wiredAt < 20_000) {return;}
    rebase('starved', gap);
  };
}

/** Called once per rendered frame from the game loop - see the wall-clock
 *  starvation twin inside wireResync. No-op before wiring. */
let frameTickHook: (() => void) | null = null;
export function tickResyncWallclock(): void {
  frameTickHook?.();
}
