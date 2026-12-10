// Gib geometry flow counters: baked-per-kill vs disposed-at-release.
// Count deltas can be masked by double-disposal (shared part geos) -
// the uuid-exact open set cannot: every baked geometry uuid enters on
// bake and leaves on first dispose. A leak strands its uuid forever;
// a double-dispose surfaces as overDisposed instead of silently
// balancing the count. Alt+Q diag section.
import { registerDiag } from '../core/fxDiag.js';

const open = new Set<string>();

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

export function gibBake(uuid: string): void {
  gibFlow.baked += 1;
  open.add(uuid);
}

export function gibDispose(uuid: string): void {
  gibFlow.disposed += 1;
  if (!open.delete(uuid)) {gibFlow.overDisposed += 1;}
}

registerDiag('gibflow', () => ({
  gibBaked: gibFlow.baked,
  gibDisposed: gibFlow.disposed,
  gibDelta: gibFlow.baked - gibFlow.disposed,
  gibOpen: open.size,
  gibOverDisposed: gibFlow.overDisposed,
  gibInstDelta: gibFlow.spawned - gibFlow.instanceDisposed,
}));
