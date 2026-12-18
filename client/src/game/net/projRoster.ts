/** projRoster - the live-shell roster heartbeat reconcile, both halves:
 *  teardown truth for replicas whose destroy edge can never arrive
 *  (starved-tab backlog, join mid-flight), and spawn-back truth for
 *  shells whose CREATE edge never landed here (same windows, plus the
 *  post-rebase unseated drop). Events are lossy one-shots; state diffs
 *  are not. Absent from two consecutive heartbeats = dead server-side
 *  no matter what the wire delivered; present in the heartbeat but
 *  missing here = fill-request it. The once-for-all answer to the
 *  frozen-zombie-sky class AND the invisible-shell victimhit class. */
import type { Projectile } from '../../projectiles/Projectile.js';
import type { NetCtx } from './ctx.js';
import { volatileVisualsSeated } from './resync.js';

type KillFn = (deps: NetCtx['deps'], replica: Projectile | undefined, position: { x: number; y: number; z: number } | undefined, planted: boolean | undefined, srvAge: number | undefined, hit?: boolean) => void;

export function wireProjRoster(ctx: NetCtx, remoteProjectiles: Map<string, Projectile>, kill: KillFn): void {
  const { deps, networkManager } = ctx;
  // Two-absent grace covers the spawn-in-transit race (a shell born
  // after the roster snapshot is legitimately missing from one). No
  // contact point is known, so the shell pops where it flies - the same
  // uncorrelated end it would have painted anyway.
  let prevRoster: Set<string> | null = null;
  // Fill bookkeeping: id -> last ask wall-ms. The fill answer rides the
  // reliable lane, so a fill that never materializes means the arrival
  // was gate-dropped here (hidden/unseated) or the shell died first -
  // re-asking after the cooldown is exactly right in both cases.
  const fillAsked = new Map<string, number>();
  networkManager.onProjRoster = (ids: string[]): void => {
    const live = new Set(ids);
    for (const [id, replica] of remoteProjectiles) {
      // Purge-disposed shells (dropVolatileWorldFx) never got an unmap:
      // they are already dead and torn down, so the entry is pure noise -
      // drop it instead of re-exploding a corpse (double blast paint +
      // pushes into pooled ribbons).
      if (replica.dead) {remoteProjectiles.delete(id); continue;}
      if (live.has(id)) {continue;}
      if (prevRoster !== null && !prevRoster.has(id)) {
        kill(deps, replica, undefined, undefined, undefined);
      }
    }
    prevRoster = live;
    fillMissing(ctx, remoteProjectiles, ids, fillAsked);
  };
}

/** Spawn-back half of the reconcile: roster-live shells with no replica
 *  here. The spawn edge is broadcast to everyone, so a miss means this
 *  client dropped it - hidden-tab early-out, the post-rebase unseated
 *  window, dead-on-arrival, the 512 cap, or a join after the birth.
 *  Events are lossy one-shots; this diff is the state repair that closes
 *  the invisible-shell class. Own bound shells live in the projectile
 *  registry, not the remote map - both count as present. */
function fillMissing(ctx: NetCtx, remoteProjectiles: Map<string, Projectile>, ids: string[], fillAsked: Map<string, number>): void {
  if (document.hidden || !volatileVisualsSeated()) {return;}
  const { deps, networkManager } = ctx;
  const now = performance.now();
  const reg = deps.world.projectileRegistry;
  const missing: string[] = [];
  for (const id of ids) {
    if (remoteProjectiles.has(id) || reg?.byId.has(id)) {continue;}
    const askedAt = fillAsked.get(id);
    if (askedAt !== undefined && now - askedAt < 4000) {continue;}
    missing.push(id);
    if (missing.length >= 32) {break;}
  }
  if (missing.length > 0) {
    for (const id of missing) {fillAsked.set(id, now);}
    networkManager.sendProjRosterReq(missing);
  }
  // Bound the bookkeeping: entries age out well past the cooldown so
  // a long match can't grow the map one stale id per dropped spawn.
  if (fillAsked.size <= 128) {return;}
  for (const [id, at] of fillAsked) {
    if (now - at > 10_000) {fillAsked.delete(id);}
  }
}
