import { BELT_THROW_WEAPONS, WeaponType } from '../../../shared/weapons.js';
import { THROW_RELEASE, THROW_TOTAL } from '../entities/vmEnvelopes.js';
import { ProjectileEventType, type ProjectileEvent } from './types.js';

export interface PlaybackThrowCue {
  start: number;
  end: number;
  scale: number;
}

function throwScale(weaponType: number): number {
  // Satchel is the only stretched throw today (Player.BELT_THROW_TIME).
  // Keep this leaf-local: importing Player here would drag the whole local
  // player assembly into demo playback just for one timing row.
  return weaponType === WeaponType.SatchelCharge ? 1.9 : 1;
}

/** Local belt throws are recorded at projectile release. Back-date each
 *  release by the throw envelope's wind-up so playback can rebuild the
 *  first-person animation the live client saw. targetId 0 is the local
 *  shooter lane; remote belt throws must never drive the viewmodel. */
export function buildPlaybackThrowCues(events: ProjectileEvent[]): PlaybackThrowCue[] {
  const cues: PlaybackThrowCue[] = [];
  for (const e of events) {
    if (e.eventType !== ProjectileEventType.Fired || e.targetId !== 0 || !BELT_THROW_WEAPONS.has(e.weaponType)) {continue;}
    const scale = throwScale(e.weaponType);
    const start = e.timestamp - THROW_RELEASE * scale;
    cues.push({ start, end: start + THROW_TOTAL * scale, scale });
  }
  return cues.toSorted((a, b): number => a.start - b.start);
}

/** Latest cue whose wind-up has begun at `time`, or -1 outside its body.
 *  Binary search keeps this cheap on long cool-shot reels. */
export function activePlaybackThrowCue(cues: PlaybackThrowCue[], time: number): number {
  let lo = 0, hi = cues.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid]!.start <= time) {lo = mid + 1;}
    else {hi = mid;}
  }
  const i = lo - 1;
  return i >= 0 && time < cues[i]!.end ? i : -1;
}
