// Alt-tab catch-up - a hidden tab throttles rAF to ~1fps while the wire
// keeps delivering in real time, so the backgrounded interval piles up as
// client-side prediction debt (CFWK corrections + stale shells/fx). The
// fix is the player's proposal: don't rewind, refetch. On regain after a
// long hidden stretch we drop the volatile layer locally and ask the
// server to replay the world state (gameState + rosters).

import type { NetCtx } from './ctx.js';
import { RibbonTrail } from '../../effects/RibbonTrail.js';
import { purgeVfxWorld } from '../../effects/vfxRuntime.js';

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
  // The full volatile visual layer - a partial purge is why wake looked
  // broken for years: shells died but their smoke ribbons, blast residue
  // and trail particles rendered on for seconds. Other games nuke it ALL
  // on rebase; truth re-seeds in ~1s. Live owners (own shells in flight)
  // lose their trail visual but fly on - the conscious trade.
  dropped += RibbonTrail.disposeAllLive();
  dropped += purgeVfxWorld();
  return dropped;
}

export function wireResync(ctx: NetCtx): void {
  const { deps, networkManager } = ctx;
  let hiddenAt: number | null = null;

  const rebase = (why: string, hiddenMs: number): void => {
    if (deps.world.playbackMode) {return;}
    // Industry readiness gate: the frozen backlog means NOTHING on screen
    // is truth until the replay seats - veil the world rather than render
    // the stale scene through recovery. The veil self-drops on stable
    // frames once the resync gameState reseats (tickVeilDrop). Lazy import:
    // world.ts already imports this module for dropVolatileWorldFx.
    import('./world.js').then((w): void => { w.armSessionVeil('RESYNCING'); }).catch((): void => {});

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
    if (deps.world.playbackMode) {return;}
    import('./world.js').then((w): void => { w.armSessionVeil('RESYNCING'); }).catch((): void => {});

    // Purge even while disconnected - the socket often dies during the
    // hidden stretch ("CONNECTION LOST" on return) and gating the purge
    // on isConnected() let the whole backlog survive into reconnect.
    const dropped = dropVolatileWorldFx(deps.world);
    if (!networkManager.isConnected()) {
      deps.logger.warn(`[Resync] hidden ${(hiddenMs / 1000).toFixed(1)}s offline - dropped ${dropped} remote shells`);
      return;
    }

    // A correction arriving now must hard-snap to the echoed state - 
    // replaying the journaled inputs of the whole hidden interval is the
    // visible "rewinding" storm.
    networkManager.dropInputJournal();
    networkManager.sendResync();
    deps.logger.warn(`[Resync] hidden ${(hiddenMs / 1000).toFixed(1)}s - dropped ${dropped} remote shells, requested world-state replay`);
  });
}
