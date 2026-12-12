/** projRoster - the live-shell roster heartbeat reconcile: teardown truth
 *  for replicas whose destroy edge can never arrive (interest culling,
 *  starved-tab backlog, join mid-flight). Events are lossy one-shots;
 *  state diffs are not. Absent from two consecutive heartbeats = dead
 *  server-side no matter what the wire delivered - the once-for-all
 *  answer to the frozen-zombie-sky class. */
import type { Projectile } from '../../projectiles/Projectile.js';
import type { NetCtx } from './ctx.js';

type KillFn = (deps: NetCtx['deps'], replica: Projectile | undefined, position: { x: number; y: number; z: number } | undefined, planted: boolean | undefined, srvAge: number | undefined) => void;

export function wireProjRoster(ctx: NetCtx, remoteProjectiles: Map<string, Projectile>, kill: KillFn): void {
  const { deps, networkManager } = ctx;
  // Two-absent grace covers the spawn-in-transit race (a shell born
  // after the roster snapshot is legitimately missing from one). No
  // contact point is known, so the shell pops where it flies - the same
  // uncorrelated end it would have painted anyway.
  let prevRoster: Set<string> | null = null;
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
  };
}
