import { describe, it, expect } from 'bun:test';
import { emitLane } from '../../src/TickLoop.ts';
import { replicaHash } from '../../../shared/stateHash.ts';
import { WORLD_MODEL } from '../../../shared/worldModel.ts';

// The drain-to-empty detection hole, live-convicted 2026-12-18 by
// _tools/e2e/objheal.ts: a phantom deploy replica injected on a healthy
// lane produced ZERO desync warns for 60s because emitLane omitted
// empty rosters - server nothing, client ghost, no lane payload, the
// audit never ran. The flag lane already documented the invariant
// ("emitting an empty lane keeps a client ghost replica tripping the
// check") but deploy/pickup/creature/ball never got the treatment.
describe('empty object lanes still emit', () => {
  it('an empty roster emits a lane whose hash matches the client empty view', () => {
    for (const kind of [WORLD_MODEL.deploy!, WORLD_MODEL.pickup!, WORLD_MODEL.creature!, WORLD_MODEL.ball!]) {
      const lane = emitLane(kind, []);
      expect(lane, `${kind.name ?? 'kind'}: empty roster must still emit`).toBeDefined();
      expect(lane!.fields).toEqual([]);
      // The honest-empty case costs nothing: both ends hash the same
      // empty roster to the same constant, so no false desync.
      expect(lane!.hash).toBe(replicaHash(kind, []));
    }
  });

  it('a ghost client-side id perturbs the hash away from empty truth', () => {
    // The detection direction the hole hid: server empty, client holds
    // a stranded replica - the hashes MUST differ or the audit is blind.
    const serverEmpty = emitLane(WORLD_MODEL.deploy!, [])!;
    const ghostView = replicaHash(WORLD_MODEL.deploy!, [[9999, { kind: 'mine', owner: 'ghost', team: '' }]]);
    expect(ghostView).not.toBe(serverEmpty.hash);
  });
});
