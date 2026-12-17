import { describe, it, expect } from 'bun:test';
import { mkRoom, freeze, twoPlayers } from './harness.ts';
import { WeaponType } from '../../../shared/weapons.ts';
import { wallNow, wallMs } from '../../src/wallClock.ts';
import type { Vec3 } from '../../src/types.ts';

// Absolute-WYSIWYG beam anchoring (JP 2026-12-17): a fresh crosshair
// report naming the victim is the RENDERED spot the shooter aims the
// beam at, and inside the wire reachability gate the beam validates
// there - not at the rewind reconstruction, whose composite estimation
// error times victim speed reads as flickering connect/disconnect on
// tracking shots. These pins stage the divergence statically: victim
// frozen, report painted 4m lateral of truth (inside slack), beam aimed
// at the painted spot. The rewind capsule is a certain miss; only the
// ghost anchor can pay.

type Room = ReturnType<typeof mkRoom>;
type Player = ReturnType<typeof twoPlayers>[number];

function beamAt(room: Room, shooter: Player, at: Vec3): void {
  const eye = shooter.position;
  const dir = { x: at.x - eye.x, y: at.y - eye.y, z: at.z - eye.z };
  const len = Math.hypot(dir.x, dir.y, dir.z) || 1;
  room.messages.handleMessage(shooter.id, {
    type: 'shotFired',
    weaponType: WeaponType.Lightning,
    dir: { x: dir.x / len, y: dir.y / len, z: dir.z / len },
  } as never);
}

function pair(): { room: Room; a: Player; b: Player } {
  const room = mkRoom({ bots: 2 }, 'dm');
  const [a, b] = twoPlayers(room);
  freeze(room, a.id, { x: 0, y: 31, z: 0 });
  a.armorClass = 'light'; // Lightning is light-tier - the class-lock gate refuses medium/heavy
  freeze(room, b.id, { x: 30, y: 31, z: 0 });
  return { room, a, b };
}

describe('scenario: beam ghost anchoring (absolute WYSIWYG)', () => {
  it('a fresh crosshair report anchors the beam where the shooter actually aims', () => {
    const { room, a, b } = pair();
    const hp0 = b.health;
    // Painted 4m lateral of the frozen victim - inside the 6m wire
    // slack, but a certain miss against the rewind/live capsule.
    const painted = { x: b.position.x, y: b.position.y, z: b.position.z + 4 };
    room.players.getPlayer(a.id)!.aimGhosts = new Map([[b.id, Object.assign({ at: wallMs(wallNow()) }, painted)]]);
    beamAt(room, a, painted);
    expect(b.health).toBeLessThan(hp0);
    expect(room.health.get('beam.ghostAnchor') ?? 0).toBeGreaterThan(0);
  });

  it('without a report the same lateral beam is an honest miss', () => {
    const { room, a, b } = pair();
    const hp0 = b.health;
    beamAt(room, a, { x: b.position.x, y: b.position.y, z: b.position.z + 4 });
    expect(b.health).toBe(hp0);
  });

  it('a painted spot outside the wire slack still buys nothing', () => {
    const { room, a, b } = pair();
    const hp0 = b.health;
    // 7m lateral: outside the 6m gate for a stationary victim - the
    // anchor must refuse or forged reports score bodies the wire never
    // visited.
    const painted = { x: b.position.x, y: b.position.y, z: b.position.z + 7 };
    room.players.getPlayer(a.id)!.aimGhosts = new Map([[b.id, Object.assign({ at: wallMs(wallNow()) }, painted)]]);
    beamAt(room, a, painted);
    expect(b.health).toBe(hp0);
  });

  it('a stale report past the unlabeled window does not anchor', () => {
    const { room, a, b } = pair();
    const hp0 = b.health;
    const painted = { x: b.position.x, y: b.position.y, z: b.position.z + 4 };
    // 400ms old - past the 300ms beam freshness cap. Shot-labeled paint
    // stays valid 2.5s for PROJECTILES, but a beam tracks what the
    // screen shows NOW: stale evidence is not it.
    room.players.getPlayer(a.id)!.aimGhosts = new Map([[b.id, Object.assign({ at: wallMs(wallNow() - 400) }, painted)]]);
    beamAt(room, a, painted);
    expect(b.health).toBe(hp0);
  });

  it('a beam straight at the victim still pays - the no-regression pin', () => {
    const { room, a, b } = pair();
    const hp0 = b.health;
    beamAt(room, a, { x: b.position.x, y: b.position.y - 0.9, z: b.position.z });
    expect(b.health).toBeLessThan(hp0);
  });
});
