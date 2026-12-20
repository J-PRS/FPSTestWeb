import { describe, it, expect } from 'bun:test';
import { mkRoom, step, pin } from './harness.ts';
import { WeaponType, getWeaponStats } from '../../../shared/weapons.ts';
import { wallNow, wallMs, setWallNow } from '../../src/wallClock.ts';
import type { Vec3 } from '../../src/types.ts';

// The drawn-ghost uplink: a shooter's position report names the remote
// under its crosshair + the RENDERED spot. bodySweep/dischargeRay test
// the capsule there when the report is fresh and reachable - lateral DR
// drift lives at no rewind epoch, so this is how "hit what you saw"
// survives ghosts displaced sideways off the wire path.

function hp(room: ReturnType<typeof mkRoom>, id: string): number {
  return room.players.getPlayer(id)?.health ?? -1;
}

function pair(): { room: ReturnType<typeof mkRoom>; sh: Vec3; vic: Vec3 } {
  const room = mkRoom({ bots: 0 }, 'dm');
  room.players.addPlayer('sh');
  room.players.addPlayer('vic');
  const sh = { x: -30, y: 31, z: 0 };
  const vic = { x: 0, y: 31, z: 0 };
  pin(room, 'sh', sh);
  pin(room, 'vic', vic);
  return { room, sh, vic };
}

function fireAtDrawn(room: ReturnType<typeof mkRoom>, drawn: Vec3, shot = 'shotA'): void {
  // The shell flies along z=drawn.z - it threads the DRAWN capsule dead
  // center while passing ~4m lateral of every wire-epoch capsule.
  room.projectiles.spawn('sh', WeaponType.BoltLauncher,
    { x: -30, y: 31.4, z: drawn.z }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { shotId: shot });
  step(room, 40);
}

describe('scenario: drawn-ghost aim report', () => {
  it('spawn ledger records the pull so terminal forensics can classify causal splits', () => {
    const { room } = pair();
    fireAtDrawn(room, { x: 0, y: 31, z: 4 }, 'shotLedger');
    const spawns = (room.projectiles as unknown as { exactLane: { shotSpawns: Map<string, { at: number; wt: number }> } }).exactLane.shotSpawns;
    expect(spawns.get('shotLedger')?.wt).toBe(WeaponType.BoltLauncher);
  });

  it('stores the reported ghost on the shooter via the position lane', () => {
    const { room, sh } = pair();
    room.wireIds.set('vic', 7);
    room.widToId.set(7, 'vic');
    room.messages.moves.handlePosition('sh', {
      type: 'position',
      position: Object.assign({}, sh), rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
      seq: 1, aim: { wid: 7, x: 0, y: 31, z: 4 },
    });
    expect(room.players.getPlayer('sh')?.aimGhosts?.get('vic')?.z).toBe(4);
  });

  it('unlabeled crosshair evidence still loses to the position seq gate', () => {
    const { room, sh } = pair();
    room.wireIds.set('vic', 7);
    room.widToId.set(7, 'vic');
    const report = (seq: number, z: number): void => {
      room.messages.moves.handlePosition('sh', {
        type: 'position',
        position: Object.assign({}, sh), rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
        seq, aim: { wid: 7, x: 0, y: 31, z },
      });
    };
    report(2, 4);
    report(1, 8);
    expect(room.players.getPlayer('sh')?.aimGhosts?.get('vic')?.z).toBe(4);
  });

  it('exact paint evidence survives the shooter dying before the report arrives', () => {
    const { room, sh } = pair();
    room.wireIds.set('vic', 7);
    room.widToId.set(7, 'vic');
    room.players.getPlayer('sh')!.isDead = true;
    room.messages.moves.handlePosition('sh', {
      type: 'position',
      position: Object.assign({}, sh), rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
      seq: 1, aim: { wid: 7, x: 0, y: 31, z: 4, shot: 'shotTrade' },
    });
    expect(room.players.getPlayer('sh')?.aimGhostShots?.get('vic|shotTrade')?.z).toBe(4);
    expect(room.health.get('shot.exactPaintRx')).toBe(1);
    expect(room.health.get('shot.exactPaintStored')).toBe(1);
    expect(room.health.get('shot.exactPaintSweep')).toBe(1);
    expect(room.health.get('shot.exactPaintUnique')).toBe(1);
  });

  it('exact paint evidence survives a seq-stale position carrier', () => {
    const { room, sh } = pair();
    room.wireIds.set('vic', 7);
    room.widToId.set(7, 'vic');
    const report = (seq: number, aim?: { wid: number; x: number; y: number; z: number; shot: string }): void => {
      room.messages.moves.handlePosition('sh', {
        type: 'position',
        position: Object.assign({}, sh), rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
        seq, ...(aim === undefined ? {} : { aim }),
      });
    };
    report(2);
    report(1, { wid: 7, x: 0, y: 31, z: 4, shot: 'shotStale' });
    expect(room.players.getPlayer('sh')?.aimGhostShots?.get('vic|shotStale')?.z).toBe(4);
  });

  it('re-reporting a shot refreshes its eviction recency at the cap', () => {
    const { room, sh } = pair();
    room.wireIds.set('vic', 7);
    room.widToId.set(7, 'vic');
    const report = (seq: number, shot: string): void => {
      room.messages.moves.handlePosition('sh', {
        type: 'position',
        position: Object.assign({}, sh), rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
        seq, aim: { wid: 7, x: 0, y: 31, z: 4, shot },
      });
    };
    for (let i = 0; i < 32; i += 1) {report(i + 1, `shot${i}`);}
    report(33, 'shot0');
    report(34, 'shot32');
    const shots = room.players.getPlayer('sh')?.aimGhostShots;
    expect(shots?.has('vic|shot0')).toBe(true);
    expect(shots?.has('vic|shot1')).toBe(false);
  });

});

describe('scenario: shot-exact drawn-ghost reports', () => {
  it('keys a shot report exactly instead of lending it to another shell', () => {
    const { room, vic } = pair();
    room.wireIds.set('vic', 7);
    room.widToId.set(7, 'vic');
    const drawn = { x: vic.x, y: vic.y, z: vic.z + 4 };
    const hp0 = hp(room, 'vic');
    room.messages.moves.handlePosition('sh', {
      type: 'position',
      position: { x: -30, y: 31, z: 0 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
      seq: 1, aim: { wid: 7, x: drawn.x, y: drawn.y, z: drawn.z, shot: 'shotB' },
    });
    const shooter = room.players.getPlayer('sh');
    expect(shooter?.aimGhostShots?.get('vic|shotB')?.z).toBe(4);
    fireAtDrawn(room, drawn, 'shotA');
    expect(hp(room, 'vic')).toBe(hp0);
  });

  it('a report for the shell\'s own pull still pays the drawn body', () => {
    const { room, vic } = pair();
    room.wireIds.set('vic', 7);
    room.widToId.set(7, 'vic');
    const drawn = { x: vic.x, y: vic.y, z: vic.z + 4 };
    const hp0 = hp(room, 'vic');
    room.messages.moves.handlePosition('sh', {
      type: 'position',
      position: { x: -30, y: 31, z: 0 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
      seq: 1, aim: { wid: 7, x: drawn.x, y: drawn.y, z: drawn.z, shot: 'shotA' },
    });
    fireAtDrawn(room, drawn, 'shotA');
    expect(hp(room, 'vic')).toBeLessThan(hp0);
  });

  it('shot-exact evidence stays live through slow long-flight catchup', () => {
    const { room, vic } = pair();
    const drawn = { x: vic.x, y: vic.y, z: vic.z + 4 };
    const hp0 = hp(room, 'vic');
    const row = Object.assign({ at: wallMs(wallNow() - 1000), shot: 'shotA' }, drawn);
    room.players.getPlayer('sh')!.aimGhosts = new Map([['vic', row]]);
    room.players.getPlayer('sh')!.aimGhostShots = new Map([['vic|shotA', row]]);
    fireAtDrawn(room, drawn, 'shotA');
    expect(hp(room, 'vic')).toBeLessThan(hp0);
  });

  it('viewLag rewinds the painted victim to the rendered wire epoch, not the paint wall instant', () => {
    const { room, vic } = pair();
    const victim = room.players.getPlayer('vic')!;
    // Rendered truth was z=0 around the paint's view epoch, then the
    // wire moved to z=10. A paint-only timestamp gates the report against
    // z=10 and refuses; pt+viewLag gates it against z=0, exactly what the
    // shooter saw. Velocity stays zero so the base slack cannot save it.
    const now = wallNow();
    victim.position = { x: vic.x, y: vic.y, z: 10 };
    victim.velocity = { x: 0, y: 0, z: 0 };
    victim.history.length = 0;
    victim.history.push(
      { t: wallMs(now - 200), x: vic.x, y: vic.y, z: 0, vx: 0, vy: 0, vz: 0 },
      { t: wallMs(now - 100), x: vic.x, y: vic.y, z: 0, vx: 0, vy: 0, vz: 0 },
      { t: wallMs(now - 50), x: vic.x, y: vic.y, z: 10, vx: 0, vy: 0, vz: 0 },
      { t: wallMs(now), x: vic.x, y: vic.y, z: 10, vx: 0, vy: 0, vz: 0 },
    );
    const drawn = { x: vic.x, y: vic.y, z: 0 };
    const hp0 = hp(room, 'vic');
    room.wireIds.set('vic', 7);
    room.widToId.set(7, 'vic');
    room.projectiles.spawn('sh', WeaponType.BoltLauncher,
      { x: -30, y: 31.4, z: drawn.z }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { shotId: 'shotA' });
    step(room, 6);
    room.messages.moves.handlePosition('sh', {
      type: 'position',
      position: { x: -30, y: 31, z: 0 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
      seq: 1, aim: { wid: 7, x: drawn.x, y: drawn.y, z: drawn.z, pt: wallNow() - 20, viewLagMs: 100, shot: 'shotA' },
    });
    expect(hp(room, 'vic')).toBeLessThan(hp0);
  });

  it('shot-exact corpse evidence survives blackout-scale report transit', () => {
    const { room, vic } = pair();
    room.wireIds.set('vic', 7);
    room.widToId.set(7, 'vic');
    const hp0 = hp(room, 'vic');
    const id = room.projectiles.spawn('sh', WeaponType.Javelin,
      { x: -30, y: 31.4, z: vic.z + 4 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { shotId: 'shotA' });
    expect(id).not.toBeNull();
    const proj = [...(room.projectiles as unknown as { projs: Map<string, { pull: string; p: { pos: Vec3; age: number } }> }).projs.values()]
      .find((p) => p.pull === 'shotA');
    expect(proj).toBeDefined();
    (proj as { p: { age: number } }).p.age = 0.8; // death happens after the paint, before the report arrives.
    room.projectiles.detonate(proj as never, (proj as { p: { pos: Vec3 } }).p.pos);
    const deadAt = wallNow() - 900;
    const gy = (room.projectiles as unknown as { graveyard: { diedAt: number; proj: { diedAt?: number } }[] }).graveyard;
    expect(gy.length).toBe(1);
    gy[0]!.diedAt = deadAt;
    gy[0]!.proj.diedAt = deadAt;
    room.messages.moves.handlePosition('sh', {
      type: 'position',
      position: { x: -30, y: 31, z: 0 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
      seq: 1, aim: { wid: 7, x: vic.x, y: vic.y, z: vic.z, d: 1, pt: wallNow() - 800, viewLagMs: 0, shot: 'shotA' },
    });
    expect(hp(room, 'vic')).toBeLessThan(hp0);
  });

  it('shot-exact Plasma corpse evidence pays the direct victim without replaying splash', () => {
    const { room, vic } = pair();
    room.wireIds.set('vic', 7);
    room.widToId.set(7, 'vic');
    const hp0 = hp(room, 'vic');
    const id = room.projectiles.spawn('sh', WeaponType.PlasmaGun,
      { x: -30, y: 31.4, z: vic.z + 4 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { shotId: 'shotP' });
    expect(id).not.toBeNull();
    const proj = [...(room.projectiles as unknown as { projs: Map<string, { pull: string; p: { pos: Vec3; age: number } }> }).projs.values()]
      .find((p) => p.pull === 'shotP');
    expect(proj).toBeDefined();
    (proj as { p: { age: number } }).p.age = 0.2;
    room.projectiles.detonate(proj as never, (proj as { p: { pos: Vec3 } }).p.pos);
    room.messages.moves.handlePosition('sh', {
      type: 'position',
      position: { x: -30, y: 31, z: 0 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
      seq: 1, aim: { wid: 7, x: vic.x, y: vic.y, z: vic.z + 4, d: 1, pt: wallNow() - 80, viewLagMs: 0, shot: 'shotP' },
    });
    expect(hp(room, 'vic')).toBeLessThan(hp0);
    expect(hp0 - hp(room, 'vic')).toBeLessThan(15);
  });

  it('exact victim epochs use paintAt-fireAt so clock offset error cancels', () => {
    const { room, vic } = pair();
    const victim = room.players.getPlayer('vic')!;
    const now = wallNow();
    const fireWall = now - 300;
    const clockError = 600;
    // The victim was at z=0 at the rendered epoch, then moved to z=10.
    // Zero velocity keeps the legacy slack too small to accidentally pay.
    victim.position = { x: vic.x, y: vic.y, z: 10 };
    victim.velocity = { x: 0, y: 0, z: 0 };
    victim.history.length = 0;
    victim.history.push(
      { t: wallMs(fireWall), x: vic.x, y: vic.y, z: 0, vx: 0, vy: 0, vz: 0 },
      { t: wallMs(fireWall + 150), x: vic.x, y: vic.y, z: 0, vx: 0, vy: 0, vz: 0 },
      { t: wallMs(fireWall + 250), x: vic.x, y: vic.y, z: 10, vx: 0, vy: 0, vz: 0 },
      { t: wallMs(now), x: vic.x, y: vic.y, z: 10, vx: 0, vy: 0, vz: 0 },
    );
    room.wireIds.set('vic', 7);
    room.widToId.set(7, 'vic');
    const hp0 = hp(room, 'vic');
    room.projectiles.spawn('sh', WeaponType.Javelin,
      { x: -30, y: 31.4, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 },
      { shotId: 'shotA', lagS: 0.3, fireAt: fireWall + clockError });
    step(room, 1);
    // True paint was fire+200ms with the victim rendered 100ms stale.
    // The client clock is 600ms ahead, so the absolute stamp is in the
    // server future; only paintAt-fireAt names the physical epoch.
    room.messages.moves.handlePosition('sh', {
      type: 'position',
      position: { x: -30, y: 31, z: 0 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
      seq: 1, aim: { wid: 7, x: vic.x, y: vic.y, z: 0, pt: fireWall + 200 + clockError, viewLagMs: 100, shot: 'shotA' },
    });
    expect(hp(room, 'vic')).toBeLessThan(hp0);
  });

  it('exact evidence after the same shot strict direct payment is classified fulfilled, not unresolved', () => {
    const { room, vic } = pair();
    room.wireIds.set('vic', 7);
    room.widToId.set(7, 'vic');
    room.projectiles.spawn('sh', WeaponType.BoltLauncher,
      { x: -30, y: 31.4, z: vic.z }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { shotId: 'shotPaid' });
    step(room, 40);
    const hpPaid = hp(room, 'vic');
    expect(hpPaid).toBeLessThan(100);
    room.messages.moves.handlePosition('sh', {
      type: 'position',
      position: { x: -30, y: 31, z: 0 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
      seq: 1, aim: { wid: 7, x: vic.x, y: vic.y, z: vic.z, pt: wallNow() - 30, viewLagMs: 0, shot: 'shotPaid' },
    });
    expect(hp(room, 'vic')).toBe(hpPaid);
    expect(room.health.get('shot.exactAlreadyPaid')).toBe(1);
    expect(room.health.get('shot.exactUnresolved') ?? 0).toBe(0);
  });

  it('retransmitted copies past the first ledger horizon never manufacture unresolved outcomes', () => {
    let fakeNow: ReturnType<typeof wallNow> = wallNow();
    setWallNow(() => fakeNow);
    try {
      const { room, vic } = pair();
      room.wireIds.set('vic', 7);
      room.widToId.set(7, 'vic');
      room.projectiles.spawn('sh', WeaponType.BoltLauncher,
        { x: -30, y: 31.4, z: vic.z }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { shotId: 'shotCopy' });
      step(room, 40);
      expect(hp(room, 'vic')).toBeLessThan(100);
      const report = (seq: number): void => {
        room.messages.moves.handlePosition('sh', {
          type: 'position',
          position: { x: -30, y: 31, z: 0 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
          seq, aim: { wid: 7, x: vic.x, y: vic.y, z: vic.z, pt: wallMs(fakeNow - 30), viewLagMs: 0, shot: 'shotCopy' },
        });
      };
      report(1);
      expect(room.health.get('shot.exactAlreadyPaid')).toBe(1);
      // Copies retransmit for ~2.5s post-paint plus transit; the tail
      // lands past a 2500ms payment ledger horizon. Same evidence, same
      // fulfilled payment - never a fresh miss.
      fakeNow = wallMs(fakeNow + 2800);
      report(2);
      expect(room.health.get('shot.exactUnresolved') ?? 0).toBe(0);
    } finally {
      setWallNow();
    }
  });

  it('a strict in-time payment after an early copy never turns terminal', () => {
    let fakeNow = wallNow();
    setWallNow(() => fakeNow);
    try {
      const { room, vic } = pair();
      room.wireIds.set('vic', 7);
      room.widToId.set(7, 'vic');
      room.projectiles.spawn('sh', WeaponType.BoltLauncher,
        { x: -30, y: 31.4, z: vic.z }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { shotId: 'shotEarly' });
      // The copy lands while the shell is still mid-flight: nothing
      // threads yet, so the row is born unresolved. Browser clients
      // then retire the claim on the hit edge - no later copy ever
      // arrives to clear it.
      room.messages.moves.handlePosition('sh', {
        type: 'position',
        position: { x: -30, y: 31, z: 0 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
        seq: 1, aim: { wid: 7, x: vic.x, y: vic.y, z: vic.z, pt: wallMs(fakeNow - 30), viewLagMs: 0, shot: 'shotEarly' },
      });
      expect(room.health.get('shot.exactUnresolved')).toBe(1);
      // Wall time must fly with the sim: production payment lands a few
      // hundred ms after the early copy, not at the same frozen instant.
      for (let i = 0; i < 40; i += 1) {
        step(room, 1);
        fakeNow = wallMs(fakeNow + 50);
      }
      expect(hp(room, 'vic')).toBeLessThan(100);
      fakeNow = wallMs(fakeNow + 2300);
      step(room, 30);
      expect(room.health.get('shot.exactUnresolvedTerminal') ?? 0).toBe(0);
      expect(room.health.get('shot.exactTerminalFulfilled')).toBe(1);
    } finally {
      setWallNow();
    }
  });

  it('exact evidence with no live, corpse, paid, or top-up shell is explicitly unresolved', () => {
    const { room, vic } = pair();
    room.wireIds.set('vic', 7);
    room.widToId.set(7, 'vic');
    room.messages.moves.handlePosition('sh', {
      type: 'position',
      position: { x: -30, y: 31, z: 0 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
      seq: 1, aim: { wid: 7, x: vic.x, y: vic.y, z: vic.z, pt: wallNow() - 30, viewLagMs: 0, shot: 'shotMissing' },
    });
    expect(room.health.get('shot.exactUnresolved')).toBe(1);
  });

  it('an unresolved exact report that later meets its shell is recovered, not a terminal miss', () => {
    const { room, vic } = pair();
    room.wireIds.set('vic', 7);
    room.widToId.set(7, 'vic');
    const report = (seq: number): void => {
      room.messages.moves.handlePosition('sh', {
        type: 'position',
        position: { x: -30, y: 31, z: 0 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
        seq, aim: { wid: 7, x: vic.x, y: vic.y, z: vic.z, pt: wallNow() - 30, viewLagMs: 0, shot: 'shotReorder' },
      });
    };
    report(1);
    expect(room.health.get('shot.exactUnresolved')).toBe(1);
    const hp0 = hp(room, 'vic');
    room.projectiles.spawn('sh', WeaponType.BoltLauncher,
      { x: -30, y: 31.4, z: vic.z }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { shotId: 'shotReorder' });
    step(room, 2);
    report(2);
    expect(hp(room, 'vic')).toBeLessThan(hp0);
    expect(room.health.get('shot.exactUnresolvedRecovered')).toBe(1);
    expect(room.health.get('shot.exactUnresolvedTerminal') ?? 0).toBe(0);
  });

  it('splash evidence for a blast that already paid in-time resolves as already-paid, never unresolved', () => {
    const { room, vic } = pair();
    room.wireIds.set('vic', 7);
    room.widToId.set(7, 'vic');
    const victim = room.players.getPlayer('vic')!;
    victim.position = { x: vic.x, y: vic.y, z: vic.z + 3 };
    victim.velocity = { x: 0, y: 0, z: 0 };
    const hpStart = hp(room, 'vic');
    const id = room.projectiles.spawn('sh', WeaponType.BoltLauncher,
      { x: -30, y: 31.4, z: vic.z + 4 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { shotId: 'shotSplashPaid' });
    expect(id).not.toBeNull();
    const proj = [...(room.projectiles as unknown as { projs: Map<string, { pull: string; p: { pos: Vec3; age: number } }> }).projs.values()]
      .find((p) => p.pull === 'shotSplashPaid');
    expect(proj).toBeDefined();
    (proj as { p: { age: number } }).p.age = 0.2;
    (proj as { p: { pos: Vec3 } }).p.pos.x = 0;
    room.projectiles.detonate(proj as never, (proj as { p: { pos: Vec3 } }).p.pos);
    const hp0 = hp(room, 'vic');
    expect(hp0).toBeLessThan(hpStart);
    room.messages.moves.handlePosition('sh', {
      type: 'position',
      position: { x: -30, y: 31, z: 0 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
      seq: 1, aim: { wid: 7, x: vic.x, y: vic.y, z: vic.z + 3, d: 2, pt: wallNow() - 40, viewLagMs: 0, shot: 'shotSplashPaid' },
    });
    expect(hp(room, 'vic')).toBe(hp0);
    expect(room.health.get('shot.exactSplashAlreadyPaid')).toBe(1);
    expect(room.health.get('shot.exactUnresolved') ?? 0).toBe(0);
  });

  it('shot-exact splash evidence retro-pays the painted blast victim without upgrading to direct', () => {
    const { room, vic } = pair();
    room.wireIds.set('vic', 7);
    room.widToId.set(7, 'vic');
    const victim = room.players.getPlayer('vic')!;
    victim.position = { x: vic.x, y: vic.y, z: vic.z + 12 };
    victim.velocity = { x: 0, y: 0, z: 80 };
    const hpStart = hp(room, 'vic');
    const id = room.projectiles.spawn('sh', WeaponType.BoltLauncher,
      { x: -30, y: 31.4, z: vic.z + 4 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { shotId: 'shotSplash' });
    expect(id).not.toBeNull();
    const proj = [...(room.projectiles as unknown as { projs: Map<string, { pull: string; p: { pos: Vec3; age: number } }> }).projs.values()]
      .find((p) => p.pull === 'shotSplash');
    expect(proj).toBeDefined();
    (proj as { p: { age: number } }).p.age = 0.2;
    (proj as { p: { pos: Vec3 } }).p.pos.x = 0;
    room.projectiles.detonate(proj as never, (proj as { p: { pos: Vec3 } }).p.pos);
    const hp0 = hp(room, 'vic');
    expect(hp0).toBe(hpStart);
    room.messages.moves.handlePosition('sh', {
      type: 'position',
      position: { x: -30, y: 31, z: 0 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
      seq: 1, aim: { wid: 7, x: vic.x, y: vic.y, z: vic.z + 4, d: 2, pt: wallNow() - 40, viewLagMs: 0, shot: 'shotSplash' },
    });
    const paid = hp0 - hp(room, 'vic');
    expect(paid).toBeGreaterThan(0);
    expect(paid).toBeLessThan(50);
    expect(room.health.get('shot.exactSplashRescue')).toBe(1);
  });

  it('an unlabeled stale report still expires fast', () => {
    const { room, vic } = pair();
    const drawn = { x: vic.x, y: vic.y, z: vic.z + 4 };
    const hp0 = hp(room, 'vic');
    room.players.getPlayer('sh')!.aimGhosts = new Map([['vic', Object.assign({ at: wallMs(wallNow() - 400) }, drawn)]]);
    fireAtDrawn(room, drawn, 'shotA');
    expect(hp(room, 'vic')).toBe(hp0);
  });

});

describe('scenario: drawn-ghost aim report', () => {
  it('a second victim\'s report does not evict the first\'s ghost', () => {
    const { room, vic } = pair();
    room.players.addPlayer('vic2');
    pin(room, 'vic2', { x: 0, y: 31, z: 40 });
    room.wireIds.set('vic', 7); room.widToId.set(7, 'vic');
    room.wireIds.set('vic2', 8); room.widToId.set(8, 'vic2');
    const drawn = { x: vic.x, y: vic.y, z: vic.z + 4 };
    const hp0 = hp(room, 'vic');
    // Sweep paints vic, then the crosshair moves to vic2 - the old
    // single-slot report would have dropped vic's ghost before the
    // server shell's sweep read it.
    room.messages.moves.handlePosition('sh', {
      type: 'position',
      position: { x: -30, y: 31, z: 0 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
      seq: 1, aim: { wid: 7, x: drawn.x, y: drawn.y, z: drawn.z },
    });
    room.messages.moves.handlePosition('sh', {
      type: 'position',
      position: { x: -30, y: 31, z: 0 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
      seq: 2, aim: { wid: 8, x: 0, y: 31, z: 40 },
    });
    fireAtDrawn(room, drawn);
    expect(hp(room, 'vic')).toBeLessThan(hp0);
  });

  it('a shell through the drawn spot pays the body the wire never visited', () => {
    const { room, vic } = pair();
    const drawn = { x: vic.x, y: vic.y, z: vic.z + 4 }; // 4m lateral - unmissable vs wire epochs
    const hp0 = hp(room, 'vic');
    room.players.getPlayer('sh')!.aimGhosts = new Map([['vic', Object.assign({ at: wallNow() }, drawn)]]);
    fireAtDrawn(room, drawn);
    expect(hp(room, 'vic')).toBeLessThan(hp0);
  });

  it('without a report the same lateral shell is an honest miss', () => {
    const { room, vic } = pair();
    const hp0 = hp(room, 'vic');
    fireAtDrawn(room, { x: vic.x, y: vic.y, z: vic.z + 4 });
    expect(hp(room, 'vic')).toBe(hp0);
  });

  it('a forged ghost outside the rewind window buys nothing', () => {
    const { room, vic } = pair();
    const hp0 = hp(room, 'vic');
    // 6.5m lateral: inside the broad-phase margin (it must reach the
    // aim check) but outside the 6m reachability slack - the gate
    // refuses, so a shell threading the FORGED spot still misses.
    room.players.getPlayer('sh')!.aimGhosts = new Map([['vic', { x: vic.x, y: vic.y, z: vic.z + 6.5, at: wallNow() }]]);
    fireAtDrawn(room, { x: vic.x, y: vic.y, z: vic.z + 6.5 });
    expect(hp(room, 'vic')).toBe(hp0);
  });

  it('a blast inside the drawn spot but off the wire capsule still splashes', () => {
    const { room, vic } = pair();
    const hp0 = hp(room, 'vic');
    // Drawn 4m lateral of the wire pos, blast detonated there. Radius 3
    // discriminates: out of envelope at every wire epoch, dead center
    // at the rendered spot the shooter named.
    room.players.getPlayer('sh')!.aimGhosts = new Map([['vic', { x: vic.x, y: vic.y, z: vic.z + 4, at: wallNow() }]]);
    const stats = Object.assign({}, getWeaponStats(WeaponType.GrenadeLauncher), { aoeRadius: 3 });
    const { blast } = (room.messages.combat as unknown as { blast: { processAOE(id: string, pos: Vec3, ex: unknown, st: unknown, o: unknown): void } });
    blast.processAOE('sh', { x: vic.x, y: vic.y, z: vic.z + 4 }, null, stats, { weapon: WeaponType.GrenadeLauncher, trusted: true });
    expect(hp(room, 'vic')).toBeLessThan(hp0);
  });

  it('a report arriving after the shell swept past still pays the drawn body', () => {
    const { room, vic } = pair();
    room.wireIds.set('vic', 7);
    room.widToId.set(7, 'vic');
    const drawn = { x: vic.x, y: vic.y, z: vic.z + 4 };
    const hp0 = hp(room, 'vic');
    // Shell flies the drawn line with NO report yet - the live sweep
    // misses the wire capsule by 4m and keeps flying (the whiff shape:
    // close-range pops beat a 20Hz report + uplink to the read window).
    room.projectiles.spawn('sh', WeaponType.BoltLauncher,
      { x: -30, y: 31.4, z: drawn.z }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
    step(room, 6); // ~0.3s - shell just past x=0, still live
    expect(hp(room, 'vic')).toBe(hp0);
    // Now the swept-hit report lands: retroactive check of the shell's
    // real flight path detonates it at the drawn spot.
    room.messages.moves.handlePosition('sh', {
      type: 'position',
      position: { x: -30, y: 31, z: 0 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
      seq: 1, aim: { wid: 7, x: drawn.x, y: drawn.y, z: drawn.z },
    });
    expect(hp(room, 'vic')).toBeLessThan(hp0);
  });

  it('a forged late report outside slack still buys nothing', () => {
    const { room, vic } = pair();
    room.wireIds.set('vic', 7);
    room.widToId.set(7, 'vic');
    const drawn = { x: vic.x, y: vic.y, z: vic.z + 6.5 }; // outside 6m slack
    const hp0 = hp(room, 'vic');
    room.projectiles.spawn('sh', WeaponType.BoltLauncher,
      { x: -30, y: 31.4, z: drawn.z }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
    step(room, 6);
    room.messages.moves.handlePosition('sh', {
      type: 'position',
      position: { x: -30, y: 31, z: 0 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
      seq: 1, aim: { wid: 7, x: drawn.x, y: drawn.y, z: drawn.z },
    });
    step(room, 6);
    expect(hp(room, 'vic')).toBe(hp0);
  });

  it('the same blast without a report is an honest env refusal', () => {
    const { room, vic } = pair();
    const hp0 = hp(room, 'vic');
    const stats = Object.assign({}, getWeaponStats(WeaponType.GrenadeLauncher), { aoeRadius: 3 });
    const { blast } = (room.messages.combat as unknown as { blast: { processAOE(id: string, pos: Vec3, ex: unknown, st: unknown, o: unknown): void } });
    blast.processAOE('sh', { x: vic.x, y: vic.y, z: vic.z + 4 }, null, stats, { weapon: WeaponType.GrenadeLauncher, trusted: true });
    expect(hp(room, 'vic')).toBe(hp0);
  });
});

describe('scenario: WYSIWYG direct tier (painted verdict uplink)', () => {
  // The shooter's own sweep verdict rides the ghost report as `direct`.
  // A shell threading the WAKE band of the drawn capsule (outside the
  // inner direct radius) pays splash-tier without the bit and the
  // direct line with it - the server-flown arc's geometry is the worse
  // witness of what the shooter's screen showed.
  function wakeBandPair(): { room: ReturnType<typeof mkRoom>; vic: Vec3; hp0: number; dmg: () => number } {
    const room = mkRoom({ bots: 0 }, 'dm');
    room.players.addPlayer('sh');
    room.players.addPlayer('vic');
    // Victim high above the terrain: full wake scale, so the graze
    // envelope is live (grounded targets take body contact only).
    pin(room, 'sh', { x: -60, y: 60, z: 0 });
    pin(room, 'vic', { x: 0, y: 60, z: 0 });
    const vic = { x: 0, y: 60, z: 0 };
    const hp0 = hp(room, 'vic');
    return { room, vic, hp0, dmg: () => hp0 - hp(room, 'vic') };
  }

  function fireWakeBand(room: ReturnType<typeof mkRoom>): void {
    // 1.2m lateral of the capsule axis at ~0.5s of flight: inside the
    // wake envelope (~1.65m), outside the direct core (0.83m) - the
    // server geometry reads this as a graze either way.
    room.projectiles.spawn('sh', WeaponType.BoltLauncher,
      { x: -60, y: 60.4, z: 1.2 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
    step(room, 60);
  }

  it('a wake-band connect without the bit pays splash-tier', () => {
    const { room, hp0, dmg } = wakeBandPair();
    fireWakeBand(room);
    const lost = dmg();
    expect(lost).toBeGreaterThan(0); // the graze connects at all
    expect(lost).toBeLessThan(60); // splash tier - well under the ramped direct line (~100 at 0.5s)
    expect(hp(room, 'vic')).toBeLessThan(hp0);
  });

  it('the same connect with a painted direct pays the direct line', () => {
    const { room, vic, dmg } = wakeBandPair();
    room.players.getPlayer('sh')!.aimGhosts = new Map([['vic', { x: vic.x, y: vic.y, z: vic.z, at: wallNow(), direct: true }]]);
    fireWakeBand(room);
    expect(dmg()).toBeGreaterThan(90);
    expect(room.health?.get('ghostDirectUpgraded') ?? 0).toBeGreaterThan(0);
  });

  it('a painted direct WITHOUT the bit never upgrades (ray-pick reports stay geometric)', () => {
    const { room, vic, dmg } = wakeBandPair();
    room.players.getPlayer('sh')!.aimGhosts = new Map([['vic', { x: vic.x, y: vic.y, z: vic.z, at: wallNow(), direct: false }]]);
    fireWakeBand(room);
    expect(dmg()).toBeLessThan(60);
    expect(room.health?.get('ghostDirectUpgraded') ?? 0).toBe(0);
  });
});

describe('scenario: retroactive direct top-up (late report over splash)', () => {
  // The dominant real-ping shape: the shell pops as splash before the
  // painted-direct report can arrive (20Hz frame + uplink transit), so
  // neither the live sweep nor the still-flying retro test ever sees it.
  // The blast ledger carries the splash payment; a direct-bit report
  // whose terminal chord threads the drawn capsule pays the difference.

  function splashThenReport(directBit: boolean, blastShot?: string, reportShot = blastShot): { room: ReturnType<typeof mkRoom>; vic: Vec3; splashDmg: number; finalDmg: number; hits: { label?: string; shotId?: string }[] } {
    const { room, vic } = pair();
    room.wireIds.set('vic', 7);
    room.widToId.set(7, 'vic');
    const hp0 = hp(room, 'vic');
    const hits: { label?: string; shotId?: string }[] = [];
    const ledger = (room.messages.combat as unknown as { hitLedger: { applyHit: (...args: unknown[]) => void } }).hitLedger;
    const origApplyHit = ledger.applyHit;
    ledger.applyHit = (...args: unknown[]): void => {
      const opts = args[5] as { label?: string; shotId?: string } | undefined;
      hits.push({ label: opts?.label, shotId: opts?.shotId });
      Reflect.apply(origApplyHit, ledger, args);
    };
    // Blast pops 1.5m past the victim along +z at chest height - close
    // enough to splash, no body contact (the diverged-arc shape). The
    // terminal chord back along -z threads the victim's capsule dead
    // center: the shell really did fly through where the shooter painted.
    const blastPos = { x: vic.x, y: vic.y - 0.85, z: vic.z + 1.5 }; // capsule-center height (centerOff below eye)
    const vel = { x: 0, y: 0, z: 120 };
    const stats = getWeaponStats(WeaponType.BoltLauncher);
    const { blast } = (room.messages.combat as unknown as { blast: { processAOE(id: string, pos: Vec3, ex: unknown, st: unknown, o: unknown): void } });
    blast.processAOE('sh', blastPos, null, stats, { weapon: WeaponType.BoltLauncher, trusted: true, air: 0.5, vel, ...(blastShot === undefined ? {} : { shotId: blastShot }) });
    const splashDmg = hp0 - hp(room, 'vic');
    // The report lands ~90ms later: drawn spot = the victim's chest,
    // direct bit per the shooter's own sweep verdict.
    room.messages.moves.handlePosition('sh', {
      type: 'position',
      position: { x: -30, y: 31, z: 0 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
      seq: 1, aim: { wid: 7, x: vic.x, y: vic.y, z: vic.z, ...(directBit ? { d: 1 } : {}), ...(reportShot === undefined ? {} : { shot: reportShot }) },
    });
    return { room, vic, splashDmg, finalDmg: hp0 - hp(room, 'vic'), hits };
  }

  it('a direct-bit report over a threaded splash pays the tier difference', () => {
    const { room, splashDmg, finalDmg } = splashThenReport(true);
    expect(splashDmg).toBeGreaterThan(0); // splash landed partial first
    expect(splashDmg).toBeLessThan(40); // ...but only partial
    // Top-up: airtime-ramped direct at 0.5s far exceeds the splash partial.
    expect(finalDmg).toBeGreaterThan(splashDmg + 20);
    expect(room.health?.get('ghostTopUp') ?? 0).toBe(1);
  });


  it('a shot report upgrades only its own splash ledger entry', () => {
    const own = splashThenReport(true, 'shotA');
    expect(own.finalDmg).toBeGreaterThan(own.splashDmg + 20);
    expect(own.room.health?.get('ghostTopUp') ?? 0).toBe(1);
    expect(own.hits.find((h): boolean => h.label === 'Ghost top-up')?.shotId).toBe('shotA');

    const other = splashThenReport(true, 'shotB', 'shotA');
    expect(other.finalDmg).toBe(other.splashDmg);
    expect(other.room.health?.get('ghostTopUp') ?? 0).toBe(0);
  });

  it('the same splash without the bit keeps the partial', () => {
    const { room, splashDmg, finalDmg } = splashThenReport(false);
    expect(splashDmg).toBeGreaterThan(0);
    expect(finalDmg).toBe(splashDmg);
    expect(room.health?.get('ghostTopUp') ?? 0).toBe(0);
  });

  it('a forged bit over a blast that never threaded pays nothing extra', () => {
    const { room, vic } = pair();
    room.wireIds.set('vic', 7);
    room.widToId.set(7, 'vic');
    const hp0 = hp(room, 'vic');
    // Blast at the victim's feet splashes, but the terminal chord runs
    // STRAIGHT DOWN - it never threaded the chest capsule the report
    // paints. The bit can't upgrade a lob-at-the-feet.
    const stats = getWeaponStats(WeaponType.BoltLauncher);
    const { blast } = (room.messages.combat as unknown as { blast: { processAOE(id: string, pos: Vec3, ex: unknown, st: unknown, o: unknown): void } });
    blast.processAOE('sh', { x: vic.x + 2.5, y: vic.y - 1.2, z: vic.z }, null, stats, { weapon: WeaponType.BoltLauncher, trusted: true, air: 0.5, vel: { x: 0, y: -80, z: 0 } });
    const splashDmg = hp0 - hp(room, 'vic');
    room.messages.moves.handlePosition('sh', {
      type: 'position',
      position: { x: -30, y: 31, z: 0 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
      seq: 1, aim: { wid: 7, x: vic.x, y: vic.y, z: vic.z, d: 1 },
    });
    expect(splashDmg).toBeGreaterThan(0);
    expect(hp0 - hp(room, 'vic')).toBe(splashDmg);
    expect(room.health?.get('ghostTopUp') ?? 0).toBe(0);
  });
});

describe('scenario: timestamped paint verification', () => {
  // The srvAge-collapse family: at real ping the painted-hit report lands
  // long after the shell swept the victim, and the legacy retro test only
  // chords back 250ms from the LIVE shell - anything the shell swept
  // earlier is invisible to it (prod: painted contact rejected at pd
  // 8-48m). The paint stamp rewinds the live shell ballistically to the
  // exact paint epoch - no dependence on birth-lag accuracy, resend
  // queueing or clock convergence.
  function lateReport(withPt: boolean): { room: ReturnType<typeof mkRoom>; vic: Vec3; dmg: number } {
    const { room, vic } = pair();
    pin(room, 'sh', { x: -30, y: 40, z: 0 });
    pin(room, 'vic', { x: 0, y: 40, z: 0 });
    vic.y = 40;
    room.wireIds.set('vic', 7);
    room.widToId.set(7, 'vic');
    const hp0 = hp(room, 'vic');
    // Shell along +x through the DRAWN capsule line (z+4: lateral drift
    // shape - an honest 4m miss vs every wire-epoch capsule). It crosses
    // the victim's x at ~250ms of flight (30m at 120m/s); step until it
    // is 750ms old - 60m PAST the crossing, far beyond the legacy 250ms
    // back-chord.
    const drawnZ = vic.z + 4;
    room.projectiles.spawn('sh', WeaponType.BoltLauncher,
      { x: -30, y: 41.4, z: drawnZ }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
    step(room, 15);
    // The report stamps the paint moment 500ms back in wall time: the
    // rewind drops the live (750ms-age) shell exactly on its 250ms-age
    // spot - inside the painted capsule.
    room.messages.moves.handlePosition('sh', {
      type: 'position',
      position: { x: -30, y: 31, z: 0 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
      seq: 1, aim: { wid: 7, x: vic.x, y: vic.y, z: drawnZ, ...(withPt ? { pt: wallNow() - 500 } : {}) },
    });
    return { room, vic, dmg: hp0 - hp(room, 'vic') };
  }

  it('a paint-stamped report pays the hit the shell swept 500ms before arrival', () => {
    const { dmg } = lateReport(true);
    expect(dmg).toBeGreaterThan(0);
  });

  it('the same report without the stamp is beyond the legacy chord - an honest void', () => {
    const { dmg } = lateReport(false);
    expect(dmg).toBe(0);
  });

  it('a forged stamp before the shell existed credits nothing', () => {
    const { room, vic } = pair();
    pin(room, 'sh', { x: -30, y: 40, z: 0 });
    pin(room, 'vic', { x: 0, y: 40, z: 0 });
    vic.y = 40;
    room.wireIds.set('vic', 7);
    room.widToId.set(7, 'vic');
    const hp0 = hp(room, 'vic');
    const drawnZ = vic.z + 4;
    room.projectiles.spawn('sh', WeaponType.BoltLauncher,
      { x: -30, y: 41.4, z: drawnZ }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
    step(room, 15);
    // sincePaint (1.9s) exceeds the shell's age (0.75s) - the sanity gate
    // refuses the rewind outright rather than painting pre-birth geometry.
    room.messages.moves.handlePosition('sh', {
      type: 'position',
      position: { x: -30, y: 31, z: 0 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
      seq: 1, aim: { wid: 7, x: vic.x, y: vic.y, z: drawnZ, pt: wallNow() - 1900 },
    });
    expect(hp0 - hp(room, 'vic')).toBe(0);
  });
});

describe('scenario: painted connect inside slack', () => {
  it('strict-only for UNLABELED reports: a report naming no shot never widens the sweep', () => {
    const { room, vic } = pair();
    room.wireIds.set('vic', 7);
    room.widToId.set(7, 'vic');
    // Absolute-WYSIWYG (JP 2026-12-17) rescues shot-EXACT painted reports
    // unconditionally - cross-shot noise is impossible for them. An
    // unlabeled report carries no such proof: it could describe any shell
    // in the air, so strict geometry still refuses it and paintRefuse
    // measures that rejection cost.
    room.messages.moves.handlePosition('sh', {
      type: 'position',
      position: { x: -30, y: 31, z: 1.5 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
      seq: 1, aim: { wid: 7, x: vic.x, y: vic.y, z: vic.z },
    });
    const hp0 = hp(room, 'vic');
    room.projectiles.spawn('sh', WeaponType.BoltLauncher,
      { x: -30, y: 31.4, z: 1.5 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
    step(room, 40);
    expect(room.health.get('shot.paintedConnect') ?? 0).toBe(0);
    expect(hp(room, 'vic')).toBe(hp0);
  });

  it('unlabeled evidence skips a painted-only volley once, not once per shell', () => {
    const { room, vic } = pair();
    room.wireIds.set('vic', 7);
    room.widToId.set(7, 'vic');
    // Chaingun-rate fire leaves many exact-only shells in flight. The
    // unlabeled crosshair stream cannot validate any of them by design;
    // counting that once per shell multiplies a policy fact into a fake
    // hot-path explosion (prod botlab: 21k counts behind 499 shells).
    for (let i = 0; i < 4; i += 1) {
      room.projectiles.spawn('sh', WeaponType.BoltLauncher,
        { x: -30, y: 31.4, z: i * 0.3 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 },
        { shotId: `shot${i}`, paintedOnly: true });
    }
    room.messages.moves.handlePosition('sh', {
      type: 'position',
      position: { x: -30, y: 31, z: 0 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
      seq: 1, aim: { wid: 7, x: vic.x, y: vic.y, z: vic.z },
    });
    expect(room.health.get('shot.unlabeledEvidenceWithheld') ?? 0).toBe(1);
  });

  it('absolute-WYSIWYG: a shot-exact painted report rescues a diverged live arc', () => {
    const { room, vic } = pair();
    room.wireIds.set('vic', 7);
    room.widToId.set(7, 'vic');
    // The shell passes 4m lateral of the victim - strict geometry can
    // never connect. But the shot-exact report paints the victim at
    // their true position (inside the wire gate trivially): proof the
    // shooter's screen showed THIS shell connecting, so the divergence
    // is birth-reconstruction artifact and the hit must pay.
    room.messages.moves.handlePosition('sh', {
      type: 'position',
      position: { x: -30, y: 31, z: 0 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
      seq: 1, aim: { wid: 7, x: vic.x, y: vic.y, z: vic.z, shot: 'shotR' },
    });
    const hp0 = hp(room, 'vic');
    room.projectiles.spawn('sh', WeaponType.BoltLauncher,
      { x: -30, y: 31.4, z: vic.z + 4 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { shotId: 'shotR' });
    step(room, 40);
    expect(hp(room, 'vic')).toBeLessThan(hp0);
    expect(room.health.get('shot.paintRescueLive') ?? 0).toBeGreaterThan(0);
  });

  it('live validation anchors exact paints at the clock-independent victim epoch', () => {
    const { room, vic } = pair();
    const victim = room.players.getPlayer('vic')!;
    const start = wallNow();
    const fireWall = start - 300;
    const paintWall = fireWall + 200;
    const clockError = 60;
    // Correct epoch: paintWall, z=0. Legacy absolute-stamp epoch reads
    // 60ms newer, after the z=10 move, and must fail the victim gate.
    victim.position = { x: vic.x, y: vic.y, z: 10 };
    victim.velocity = { x: 0, y: 0, z: 3 };
    victim.history.length = 0;
    victim.history.push(
      { t: wallMs(fireWall), x: vic.x, y: vic.y, z: 0, vx: 0, vy: 0, vz: 3 },
      { t: wallMs(paintWall - 10), x: vic.x, y: vic.y, z: 0, vx: 0, vy: 0, vz: 3 },
      { t: wallMs(paintWall + 30), x: vic.x, y: vic.y, z: 10, vx: 0, vy: 0, vz: 3 },
      { t: wallMs(start), x: vic.x, y: vic.y, z: 10, vx: 0, vy: 0, vz: 3 },
    );
    const row = { at: wallMs(start), pt: paintWall + clockError, viewLagMs: 0, shot: 'shotC', direct: true, x: vic.x, y: vic.y, z: 0 };
    room.players.getPlayer('sh')!.aimGhosts = new Map([['vic', row]]);
    room.players.getPlayer('sh')!.aimGhostShots = new Map([['vic|shotC', row]]);
    const hp0 = hp(room, 'vic');
    room.projectiles.spawn('sh', WeaponType.BoltLauncher,
      { x: -30, y: 31.4, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 },
      { shotId: 'shotC', lagS: 0.3, fireAt: fireWall + clockError });
    step(room, 40);
    expect(hp(room, 'vic')).toBeLessThan(hp0);
    expect(room.health.get('shot.paintRescueLive') ?? 0).toBeGreaterThan(0);
  });

  it('a shot-exact report does not rescue a shell it did not name', () => {
    const { room, vic } = pair();
    room.wireIds.set('vic', 7);
    room.widToId.set(7, 'vic');
    // Same geometry as the rescue pin, but the shell's pull differs from
    // the report's shot - cross-shot inheritance stays refused or one
    // painted report would cash every shell in the air.
    room.messages.moves.handlePosition('sh', {
      type: 'position',
      position: { x: -30, y: 31, z: 0 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
      seq: 1, aim: { wid: 7, x: vic.x, y: vic.y, z: vic.z, shot: 'shotR' },
    });
    const hp0 = hp(room, 'vic');
    room.projectiles.spawn('sh', WeaponType.BoltLauncher,
      { x: -30, y: 31.4, z: vic.z + 4 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { shotId: 'shotX' });
    step(room, 40);
    expect(hp(room, 'vic')).toBe(hp0);
    expect(room.health.get('shot.paintRescueLive') ?? 0).toBe(0);
  });

  it('strict sweep still pays a true converged contact - the no-regression pin', () => {
    const { room, vic } = pair();
    room.wireIds.set('vic', 7);
    room.widToId.set(7, 'vic');
    const hp0 = hp(room, 'vic');
    // Shell flies straight at the victim's true position - strict geometry
    // connects with zero slack involved.
    room.projectiles.spawn('sh', WeaponType.BoltLauncher,
      { x: -30, y: 31.4, z: vic.z }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
    step(room, 40);
    expect(hp(room, 'vic')).toBeLessThan(hp0);
    expect(room.health.get('shot.payStrict') ?? 0).toBeGreaterThan(0);
  });
});

describe('scenario: graveyard corpse consumption', () => {
  it('a paid corpse is spent - repeated aim reports do not re-pay', () => {
    const { room, vic } = pair();
    room.wireIds.set('vic', 7);
    room.widToId.set(7, 'vic');
    const drawn = { x: vic.x, y: vic.y, z: vic.z + 4 };
    const hp0 = hp(room, 'vic');
    // Autocannon: zero splash - a lateral miss dies without a ledger
    // entry, so the corpse sits in the graveyard for the retro test.
    room.projectiles.spawn('sh', WeaponType.Autocannon,
      { x: -30, y: 31.4, z: drawn.z }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
    step(room, 4); // ~0.2s - shell ~20m past the victim lane, still live
    expect(hp(room, 'vic')).toBe(hp0);
    // Pop it on the terrain behind the victim (the production shape:
    // close-range terrain pops beat the report to death). directHitId
    // unset - the corpse enters the graveyard adjudicable.
    const {projs} = (room.projectiles as unknown as { projs: Map<number, { id: number; p: { pos: Vec3 } }> });
    const shell = [...projs.values()][0]!;
    (room.projectiles as unknown as { detonate(p: unknown, at: Vec3): void }).detonate(shell, Object.assign({}, shell.p.pos));
    // The aim stream re-reports the same painted victim every position
    // frame (~20Hz) - the report is not a one-shot event.
    const report = (seq: number): void => {
      room.messages.moves.handlePosition('sh', {
        type: 'position',
        position: { x: -30, y: 31, z: 0 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
        seq, aim: { wid: 7, x: drawn.x, y: drawn.y, z: drawn.z },
      });
    };
    report(1);
    const hpAfterFirst = hp(room, 'vic');
    expect(hpAfterFirst).toBeLessThan(hp0);
    report(2);
    report(3);
    expect(hp(room, 'vic')).toBe(hpAfterFirst);
  });

  it('a splash-paid Plasma corpse upgrades through the ledger instead of double-paying direct', () => {
    const { room, vic } = pair();
    room.wireIds.set('vic', 7);
    room.widToId.set(7, 'vic');
    const hp0 = hp(room, 'vic');
    room.projectiles.spawn('sh', WeaponType.PlasmaGun,
      { x: -30, y: 31.4, z: vic.z + 2 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { shotId: 'shotS' });
    const {projs} = (room.projectiles as unknown as { projs: Map<number, { id: number; p: { pos: Vec3; age: number } }> });
    const shell = [...projs.values()][0]!;
    shell.p.pos.x = vic.x;
    shell.p.pos.y = vic.y + 0.4;
    shell.p.pos.z = vic.z + 2;
    shell.p.age = 0.1;
    (room.projectiles as unknown as { detonate(p: unknown, at: Vec3): void }).detonate(shell, Object.assign({}, shell.p.pos));
    const afterSplash = hp(room, 'vic');
    expect(afterSplash).toBeLessThan(hp0);
    room.messages.moves.handlePosition('sh', {
      type: 'position',
      position: { x: -30, y: 31, z: 0 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
      seq: 1, aim: { wid: 7, x: vic.x, y: vic.y, z: vic.z + 2, d: 1, pt: wallNow() - 80, viewLagMs: 0, shot: 'shotS' },
    });
    expect(hp0 - hp(room, 'vic')).toBeCloseTo(14, 1);
  });
});

describe('scenario: longbow moving-victim exact evidence (prod terminal repro 2026-12-20)', () => {
  // Prod forensic: painted longbow hits going terminal - the arrow plants
  // on terrain death and the planted record was never a validation corpse,
  // leaving zero adjudication lanes (no live shell, empty graveyard, no
  // splash to upgrade). Pin the convicted shape: shell dead before the
  // evidence lands, the corpse lane must still pay.
  it('pays a painted hit whose arrow planted before the evidence arrived', () => {
    const { room, vic } = pair();
    room.wireIds.set('vic', 7);
    room.widToId.set(7, 'vic');
    const victim = room.players.getPlayer('vic')!;
    victim.velocity = { x: 0, y: 0, z: 16.5 };
    const now = wallNow();
    victim.history.length = 0;
    for (let i = 40; i >= 0; i -= 1) {
      const t = now - i * 50;
      victim.history.push({ t: wallMs(t), x: vic.x, y: vic.y, z: vic.z - (now - t) / 1000 * 16.5, vx: 0, vy: 0, vz: 16.5 });
    }
    const contactZ = vic.z;
    const hp0 = hp(room, 'vic');
    room.projectiles.spawn('sh', WeaponType.Longbow,
      { x: vic.x - 50, y: vic.y + 1.2, z: contactZ }, { x: 1, y: -0.008, z: 0 }, { x: 0, y: 0, z: 0 },
      { shotId: 'shotBow1', speedMult: 140 / 160 });
    // Step past the arrow's whole flight: it plants in terrain and leaves
    // the live sweep empty before the evidence lands.
    step(room, Math.round((50 / 140) * 20) + 10);
    expect([...(room.projectiles as unknown as { projs: Map<string, unknown> }).projs.values()].length).toBe(0);
    room.messages.moves.handlePosition('sh', {
      type: 'position',
      position: { x: vic.x - 50, y: vic.y, z: contactZ }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
      seq: 1, aim: { wid: 7, x: vic.x, y: vic.y, z: contactZ, d: 1, pt: wallNow() - 60, viewLagMs: 50, shot: 'shotBow1' },
    });
    step(room, 4);
    expect(hp(room, 'vic')).toBeLessThan(hp0);
    expect(room.health.get('shot.corpseDirectPay') ?? 0).toBeGreaterThan(0);
  });
});

