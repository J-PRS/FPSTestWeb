import { describe, it, expect } from 'bun:test';
import { spacetimeMin } from '../../src/projContact.ts';
import { wallNow } from '../../src/wallClock.ts';

// The spacetime gate regression suite: the probe is the gate's whole
// logic, so its discrimination must be regression-pinned directly.
// Victim rewind history is hand-populated - a mover crossing the shell
// path perpendicular is the temporal-loophole class the gate exists to
// kill: paths intersect timelessly, positions never coincide.

function movingVictim(speedZ: number, crossX: number): { position: { x: number; y: number; z: number }; velocity: { x: number; y: number; z: number }; armorClass: string; history: { x: number; y: number; z: number; t: number }[] } {
  const now = wallNow();
  const history = [];
  // 2s of rewind at 50ms steps: victim at x=crossX, y=31, moving along z
  // at speedZ. At wall-now the victim sits at z=0 (the shell path).
  for (let ms = -2000; ms <= 0; ms += 50) {
    history.push({ x: crossX, y: 31, z: (ms / 1000) * speedZ, t: now + ms });
  }
  return {
    position: { x: crossX, y: 31, z: 0 },
    velocity: { x: 0, y: 0, z: speedZ },
    armorClass: 'medium',
    history: history as never,
  } as never;
}

function shellAlongX(speed: number, age: number): never {
  return {
    weaponType: 23,
    birth: { o: [-40, 31.4, 0], v: [speed, 0, 0], owv: [0, 0, 0], lag: 0 },
    p: { pos: { x: -40 + speed * age, y: 31.4, z: 0 }, vel: { x: speed, y: 0, z: 0 }, age },
    pull: 'shot-test',
  } as never;
}

describe('spacetime gate discrimination', () => {
  it('victim crossing the path AT the shell passage co-locates small', () => {
    // Shell along +x at 100m/s passes x=20 at t=0.6s. Victim crosses z=0
    // at x=20 exactly when the shell arrives: rewind history arranged so
    // victim is at z=0 at shell-passage wall time. The scan epoch t maps
    // to wall now-(age-t): shell passes x=20 at scan t=0.6 = wall now
    // when age=0.6. Victim history must put z=0 at wall now - so the
    // mover crosses the path RIGHT NOW - st must be ~0.
    const vic = movingVictim(20, 20);
    const st = spacetimeMin(shellAlongX(100, 0.6), vic as never, null, 0);
    expect(st).toBeLessThan(2);
    expect(st).toBeGreaterThanOrEqual(0);
  });

  it('victim crossing the path 400ms EARLY never co-locates - the loophole the gate kills', () => {
    // Same geometry but the victim crossed z=0 400ms ago: at wall now the
    // victim is already 8m past the crossing. Timelessly the paths still
    // intersect (the tube would pay) - but at every shared instant victim
    // and shell are meters apart. st must read the gap, not the crossing.
    const vic = movingVictim(20, 20);
    // shift history forward: victim positions as if everything happened
    // 400ms earlier - at wall now victim is at z=+8.
    for (const h of vic.history) {h.z += 8;}
    vic.position = { x: 20, y: 31, z: 8 };
    const st = spacetimeMin(shellAlongX(100, 0.6), vic as never, null, 0);
    expect(st).toBeGreaterThan(6);
  });

  it('stationary victim off the path reads its true lateral distance', () => {
    const vic = movingVictim(0, 20);
    for (const h of vic.history) {h.z = 12;}
    vic.position = { x: 20, y: 31, z: 12 };
    const st = spacetimeMin(shellAlongX(100, 0.6), vic as never, null, 0);
    expect(st).toBeGreaterThan(10);
    expect(st).toBeLessThan(14);
  });
});
