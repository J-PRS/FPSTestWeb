// Gib geometry flow counters: baked-per-kill vs disposed-at-release.
// The leakWatch census convicts off-scene undisposed geometry, but pool
// warm-up mimics leak growth on short windows - the FLOW delta is the
// decisive discriminator: baked minus disposed should return to ~zero
// within one shard lifetime (~8s) of the last kill. Monotonic growth
// of the delta is the unbounded-leak signature. Alt+Q diag section.
import { registerDiag } from '../core/fxDiag.js';

export const gibFlow = {
  baked: 0,
  disposed: 0,
  /** debris instances created vs fully disposed - instance-level leaks
   *  (a constructor throw / never-dying shard strands the whole batch) */
  spawned: 0,
  instanceDisposed: 0,
};

registerDiag('gibflow', () => ({
  gibBaked: gibFlow.baked,
  gibDisposed: gibFlow.disposed,
  gibDelta: gibFlow.baked - gibFlow.disposed,
  gibInstDelta: gibFlow.spawned - gibFlow.instanceDisposed,
}));
