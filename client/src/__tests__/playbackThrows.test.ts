import { describe, expect, it } from 'vitest';

import { THROW_RELEASE, THROW_TOTAL } from '../entities/vmEnvelopes';
import { activePlaybackThrowCue, buildPlaybackThrowCues } from '../demo/playbackThrows';
import { ProjectileEventType, type ProjectileEvent } from '../demo/types';
import { WeaponType } from '../../../shared/weapons';

function fired(weaponType: number, timestamp: number, targetId = 0): ProjectileEvent {
  return {
    eventType: ProjectileEventType.Fired,
    timestamp,
    posX: 0, posY: 0, posZ: 0,
    velX: 0, velY: 0, velZ: 0,
    projectileId: 1,
    weaponType,
    surfaceNormalX: 0, surfaceNormalY: 0, surfaceNormalZ: 0,
    targetId,
    targetType: 0,
    hasPeakPosition: false,
    peakPosX: 0, peakPosY: 0, peakPosZ: 0,
  };
}

describe('playback throw cues', (): void => {
  it('back-dates a local belt release by the throw wind-up', (): void => {
    const [cue] = buildPlaybackThrowCues([fired(WeaponType.Grenade, 4)]);
    expect(cue!.start).toBeCloseTo(4 - THROW_RELEASE);
    expect(cue!.end).toBeCloseTo(cue!.start + THROW_TOTAL);
    expect(cue!.scale).toBe(1);
  });

  it('ignores remote shots and ordinary weapon fire', (): void => {
    expect(buildPlaybackThrowCues([
      fired(WeaponType.Grenade, 4, 2),
      fired(WeaponType.BoltLauncher, 4),
    ])).toHaveLength(0);
  });

  it('stretches satchel wind-ups like the live throw', (): void => {
    const [cue] = buildPlaybackThrowCues([fired(WeaponType.SatchelCharge, 4)]);
    expect(cue!.scale).toBeCloseTo(1.9);
    expect(cue!.start).toBeCloseTo(4 - THROW_RELEASE * 1.9);
    expect(cue!.end).toBeCloseTo(cue!.start + THROW_TOTAL * 1.9);
  });

  it('finds only the cue active at the playback time', (): void => {
    const cues = buildPlaybackThrowCues([fired(WeaponType.Grenade, 4), fired(WeaponType.Grenade, 8)]);
    expect(activePlaybackThrowCue(cues, cues[0]!.start - 0.01)).toBe(-1);
    expect(activePlaybackThrowCue(cues, cues[0]!.start + 0.2)).toBe(0);
    expect(activePlaybackThrowCue(cues, cues[0]!.end + 0.01)).toBe(-1);
    expect(activePlaybackThrowCue(cues, cues[1]!.start + 0.2)).toBe(1);
  });
});
