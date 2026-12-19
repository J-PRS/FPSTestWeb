import { describe, expect, it } from 'vitest';
import { aliveSecs, aswAccrue, aswStr, forgetRemoteLife, locoNote, locoVals, pruneRemoteLifeStats } from '../game/remoteLifeStats';

describe('remote life stats', (): void => {
  it('alive and activity clocks belong to the current life only', (): void => {
    const id = 'life-clock';
    expect(aliveSecs(id, false, 1000)).toBe(0);
    expect(aliveSecs(id, false, 3500)).toBe(2);
    aswAccrue(id, false, 0.2, false, 1, 0);
    expect(aswStr(id)).not.toBeNull();

    expect(aliveSecs(id, true, 4000)).toBeNull();
    aswAccrue(id, true, 0, false, 0.016);
    expect(aswStr(id)).toBeNull();
    expect(aliveSecs(id, false, 5000)).toBe(0);
    forgetRemoteLife(id);
  });

  it('forgetting an entity clears every id-keyed cache', (): void => {
    const id = 'life-forget';
    aliveSecs(id, false, 1000);
    aswAccrue(id, false, 0.2, false, 1, 0);
    locoNote(id, false, 0, 0);
    locoNote(id, false, 1, 1);

    forgetRemoteLife(id);

    expect(aswStr(id)).toBeNull();
    expect(locoVals(id)).toEqual([]);
    expect(aliveSecs(id, false, 2000)).toBe(0);
    forgetRemoteLife(id);
  });

  it('scoreboard pruning evicts leavers without touching live ids', (): void => {
    const liveId = 'life-live';
    const goneId = 'life-gone';
    for (const id of [liveId, goneId]) {
      aliveSecs(id, false, 1000);
      aswAccrue(id, false, 0.2, false, 1, 0);
      locoNote(id, false, 0, 0);
    }

    pruneRemoteLifeStats(new Set([liveId]));

    expect(aswStr(liveId)).not.toBeNull();
    expect(aswStr(goneId)).toBeNull();
    expect(locoVals(goneId)).toEqual([]);
    expect(aliveSecs(goneId, false, 2000)).toBe(0); // re-seeded only if seen again
    forgetRemoteLife(liveId);
    forgetRemoteLife(goneId);
  });
});
