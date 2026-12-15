// Gib geometry flow counters: baked-per-kill vs disposed-at-release.
// Count deltas can be masked by double-disposal (shared part geos) -
// the uuid-exact open set cannot: every baked geometry uuid enters on
// bake and leaves on first dispose. A leak strands its uuid forever;
// a double-dispose surfaces as overDisposed instead of silently
// balancing the count. Alt+Q diag section.
import { registerDiag } from '../core/fxDiag.js';

const open = new Map<string, string>();

export const gibFlow = {
  baked: 0,
  disposed: 0,
  /** baked uuid disposed more than once - the count-masking signature */
  overDisposed: 0,
  /** debris instances created vs fully disposed - instance-level leaks
   *  (a constructor throw / never-dying shard strands the whole batch) */
  spawned: 0,
  instanceDisposed: 0,
};

export function gibBake(uuid: string, owner = 'unknown'): void {
  gibFlow.baked += 1;
  open.set(uuid, owner);
}

export function gibDispose(uuid: string): void {
  gibFlow.disposed += 1;
  if (!open.delete(uuid)) {gibFlow.overDisposed += 1;}
}

/** Live open-count by producing system. Aggregate gibOpen alone could not
 *  distinguish pooled/intentional retention from a body-part leak in prod
 *  dumps; the owner split makes the next dump actionable without source maps. */
export function gibOpenByOwner(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const owner of open.values()) {out[owner] = (out[owner] ?? 0) + 1;}
  return out;
}

registerDiag('gibflow', () => ({
  gibBaked: gibFlow.baked,
  gibDisposed: gibFlow.disposed,
  gibNaiveDelta: gibFlow.baked - gibFlow.disposed,
  gibOpenExact: open.size,
  gibOpenBy: gibOpenByOwner(),
  gibOverDisposed: gibFlow.overDisposed,
  gibInstDelta: gibFlow.spawned - gibFlow.instanceDisposed,
}));
