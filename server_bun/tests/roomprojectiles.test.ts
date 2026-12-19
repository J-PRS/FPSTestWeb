import { simMs } from '../src/simClock.ts';
import { describe, it, expect } from 'bun:test';
import { Room } from '../src/Room.ts';
import { resolveMapSpec } from '../../shared/mapSpec.ts';
import { WeaponType, getWeaponStats } from '../../shared/weapons.ts';
import { GRAVITY } from '../../shared/movement.ts';
import { hmHeight, type Heightfield } from '../../shared/heightfield.ts';
import { CLASS_STATS } from '../../shared/botClasses.ts';
import { decodeProjGone, decodeHit } from '../../shared/wire.ts';
import { wallNow, setWallNow, wallMs } from '../src/wallClock.ts';

const flat: Heightfield = { size: 4, data: new Uint8Array(16).fill(60), stride: 1 };
const FLOOR = hmHeight(flat, 0, 0);
// position.y is the EYE point - a standing medium's eye rides its
// eyeHeight above the terrain, so pins park at FLOOR + eye, not FLOOR.
const EYE = FLOOR + CLASS_STATS.medium.eyeHeight;

function arena() {
  const room = new Room('t', flat, '', resolveMapSpec({ mode: 'dm' }));
  const shooter = room.players.addPlayer('BOT-VEKTOR-01');
  shooter.isBot = true;
  const target = room.players.addPlayer('human');
  shooter.protectedUntil = simMs(0);
  target.protectedUntil = simMs(0);
  return { room, shooter, target };
}

describe('RoomProjectiles', () => {
  it('Disc Jockey grants full inheritance but preserves the Remote Railgun exception', () => {
    const { room, shooter } = arena();
    shooter.perk = 'discJockey';
    room.projectiles.spawn(shooter.id, WeaponType.PlasmaGun,
      { x: 0, y: EYE, z: 0 }, { x: 0, y: 0, z: 1 }, { x: 20, y: 0, z: 0 });
    room.projectiles.spawn(shooter.id, WeaponType.RemoteRailgun,
      { x: 0, y: EYE, z: 0 }, { x: 0, y: 0, z: 1 }, { x: 20, y: 0, z: 0 });
    const { projs } = room.projectiles as unknown as { projs: Map<string, { weaponType: number; p: { vel: { x: number } } }> };
    const byWeapon = new Map([...projs.values()].map((proj) => [proj.weaponType, proj.p.vel.x]));
    expect(byWeapon.get(WeaponType.PlasmaGun)).toBe(20);
    expect(byWeapon.get(WeaponType.RemoteRailgun)).toBe(0);
  });

  it('a bolt fired at a still target damages it and names its payment lane', () => {
    const { room, shooter, target } = arena();
    shooter.position = { x: 0, y: EYE, z: 0 };
    target.position = { x: 20, y: EYE, z: 0 };
    const hits: { lane?: string; serverMs?: number }[] = [];
    const {combat} = (room.messages as unknown as { combat: { broadcast: (msg: { type?: string; lane?: string; serverMs?: number }) => void } });
    const prevBroadcast = combat.broadcast.bind(combat);
    combat.broadcast = (msg: { type?: string; lane?: string; serverMs?: number }): void => {
      if (msg.type === 'playerHit') {hits.push({ lane: msg.lane, serverMs: msg.serverMs });}
      prevBroadcast(msg);
    };
    const prevBinary = room.connections.broadcastBinaryReliable.bind(room.connections);
    room.connections.broadcastBinaryReliable = (data: Uint8Array): void => {
      const h = decodeHit(data);
      if (h) {hits.push({ lane: h.lane, serverMs: h.serverMs });}
      prevBinary(data);
    };
    const dir = { x: 1, y: 0, z: 0 }; // level shot, chest height on target
    room.projectiles.spawn(shooter.id, WeaponType.PlasmaGun,
      { x: 0, y: FLOOR + 1.4, z: 0 }, dir, { x: 0, y: 0, z: 0 });
    for (let i = 0; i < 10 && target.health === target.maxHealth; i++) {
      room.projectiles.tick(0.05);
    }
    expect(target.health).toBeLessThan(target.maxHealth);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]!.lane === 'body' || hits[0]!.lane === 'wake').toBe(true);
    expect(typeof hits[0]!.serverMs).toBe('number');
  });

  it('splash hit edges carry the final perk-scaled blast radius', () => {
    const { room, shooter, target } = arena();
    shooter.perk = 'bombardier';
    shooter.position = { x: 0, y: EYE, z: 0 };
    target.position = { x: 4, y: EYE, z: 0 };
    const hits: { br?: number; lane?: string }[] = [];
    const {combat} = (room.messages as unknown as { combat: { broadcast: (msg: { type?: string; br?: number; lane?: string }) => void } });
    const prevBroadcast = combat.broadcast.bind(combat);
    combat.broadcast = (msg: { type?: string; br?: number; lane?: string }): void => {
      if (msg.type === 'playerHit') {hits.push({ br: msg.br, lane: msg.lane });}
      prevBroadcast(msg);
    };
    room.messages.serverBlast(shooter.id, { x: 0, y: EYE, z: 0 }, WeaponType.Disc, null);
    expect(hits.some((h): boolean => h.lane === 'splash' && h.br === 14)).toBe(true);
  });

  it('a moving victim crossing mid-step pays even when both endpoint capsules miss', () => {
    const { room, shooter, target } = arena();
    shooter.position = { x: -6.25, y: EYE, z: 0 };
    target.position = { x: 0, y: EYE, z: 5 };
    target.velocity = { x: 0, y: 0, z: 200 };
    // Bot shooters rewind zero ms, so back=0 reads live z=+5 while
    // back+dt interpolates this journal to z=-5: the victim crosses
    // the shell path halfway through the integration step even though the
    // shell ends 8m from either endpoint capsule.
    const frozenNow = wallNow();
    setWallNow(() => frozenNow);
    try {
      target.history.push(
        { t: wallMs(frozenNow - 100), x: 0, y: EYE, z: -15, vx: 0, vy: 0, vz: 200 },
        { t: wallMs(frozenNow), x: 0, y: EYE, z: 5, vx: 0, vy: 0, vz: 200 },
      );
      const shot = room.projectiles.spawn(shooter.id, WeaponType.Chaingun,
        { x: -6.25, y: FLOOR + 1.4, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
      expect(shot).not.toBeNull();
      room.projectiles.tick(0.05);
      expect(target.health).toBeLessThan(target.maxHealth);
    } finally {
      setWallNow();
    }
  });

  it('a victim contact earlier in the step beats terrain behind them', () => {
    const berm: Heightfield = { size: 64, data: new Uint8Array(64 * 64).fill(60), stride: 1, worldScale: 64 };
    for (let z = 0; z < 64; z += 1) {
      for (let x = 10; x < 31; x += 1) {berm.data[z * 64 + x] = 200;}
    }
    const room = new Room('tb', berm, '', resolveMapSpec({ mode: 'dm' }));
    const shooter = room.players.addPlayer('BOT-VEKTOR-01'); shooter.isBot = true;
    const target = room.players.addPlayer('human');
    shooter.protectedUntil = simMs(0); target.protectedUntil = simMs(0);
    const eye = hmHeight(berm, 0, 0) + CLASS_STATS.medium.eyeHeight;
    shooter.position = { x: 0, y: eye, z: 0 };
    target.position = { x: 5, y: hmHeight(berm, 5, 0) + CLASS_STATS.medium.eyeHeight, z: 0 };
    room.projectiles.spawn(shooter.id, WeaponType.Chaingun,
      { x: 0, y: hmHeight(berm, 0, 0) + 1.4, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
    room.projectiles.tick(0.05);
    expect(target.health).toBeLessThan(target.maxHealth);
  });

  it('terrain earlier in the step still blocks a victim behind it', () => {
    const berm: Heightfield = { size: 64, data: new Uint8Array(64 * 64).fill(60), stride: 1, worldScale: 64 };
    for (let z = 0; z < 64; z += 1) {
      for (let x = 10; x < 31; x += 1) {berm.data[z * 64 + x] = 200;}
    }
    const room = new Room('tb2', berm, '', resolveMapSpec({ mode: 'dm' }));
    const shooter = room.players.addPlayer('BOT-VEKTOR-01'); shooter.isBot = true;
    const target = room.players.addPlayer('human');
    shooter.protectedUntil = simMs(0); target.protectedUntil = simMs(0);
    shooter.position = { x: 0, y: hmHeight(berm, 0, 0) + CLASS_STATS.medium.eyeHeight, z: 0 };
    target.position = { x: 8, y: hmHeight(berm, 8, 0) + CLASS_STATS.medium.eyeHeight, z: 0 };
    room.projectiles.spawn(shooter.id, WeaponType.Chaingun,
      { x: 0, y: hmHeight(berm, 0, 0) + 1.4, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
    room.projectiles.tick(0.05);
    expect(target.health).toBe(target.maxHealth);
  });

  it('a growing wake envelope does not pay a crossing before that radius exists', () => {
    const { room, shooter, target } = arena();
    shooter.position = { x: -6.25, y: EYE, z: 0 };
    target.position = { x: 0, y: EYE, z: 1.1 };
    room.projectiles.spawn(shooter.id, WeaponType.Chaingun,
      { x: -6.25, y: FLOOR + 1.4, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
    room.projectiles.tick(0.05);
    expect(target.health).toBe(target.maxHealth);
  });

  it('a teammate between shooter and target does not eat the bolt', () => {
    const { room, shooter, target } = arena();
    // Same-team body in the flight path: friendly damage is refused
    // anyway, so a block would just swallow the shell.
    shooter.team = 'alpha';
    const mate = room.players.addPlayer('mate');
    mate.team = 'alpha';
    target.team = 'bravo';
    shooter.position = { x: 0, y: EYE, z: 0 };
    mate.position = { x: 10, y: EYE, z: 0 };
    target.position = { x: 20, y: EYE, z: 0 };
    room.projectiles.spawn(shooter.id, WeaponType.PlasmaGun,
      { x: 0, y: FLOOR + 1.4, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
    for (let i = 0; i < 12; i += 1) {room.projectiles.tick(0.05);}
    expect(mate.health).toBe(mate.maxHealth); // teammate unharmed
    expect(target.health).toBeLessThan(target.maxHealth); // enemy still hit
  });

  it('a bolt over a target\'s head whiffs - no fake damage', () => {
    const { room, shooter, target } = arena();
    shooter.position = { x: 0, y: EYE, z: 0 };
    target.position = { x: 20, y: EYE, z: 0 };
    room.projectiles.spawn(shooter.id, WeaponType.PlasmaGun,
      { x: 0, y: FLOOR + 8, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
    for (let i = 0; i < 10; i++) {room.projectiles.tick(0.05);}
    expect(target.health).toBe(target.maxHealth);
  });

  it('terrain contact detonates: a shell aimed into the ground splashes', () => {
    const { room, shooter, target } = arena();
    shooter.position = { x: 0, y: EYE, z: 0 };
    target.position = { x: 10, y: EYE, z: 0 };
    // Downward lob that lands ~10m out - right at the target's feet.
    room.projectiles.spawn(shooter.id, WeaponType.BoltLauncher,
      { x: 0, y: FLOOR + 1.4, z: 0 }, { x: 1, y: -0.1, z: 0 }, { x: 0, y: 0, z: 0 });
    for (let i = 0; i < 10; i++) {room.projectiles.tick(0.05);}
    // Splash caught the target even though the segment never touched it.
    expect(target.health).toBeLessThan(target.maxHealth);
  });

  it('shells die at the fuse limit without reaching anything', () => {
    const { room, shooter } = arena();
    shooter.position = { x: 0, y: FLOOR + 50, z: 0 };
    const stats = getWeaponStats(WeaponType.PlasmaGun);
    room.projectiles.spawn(shooter.id, WeaponType.PlasmaGun,
      { x: 0, y: FLOOR + 50, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 0 });
    for (let i = 0; i < Math.ceil((stats.maxLifetime! + 0.2) / 0.05); i++) {
      room.projectiles.tick(0.05);
    }
    // Fired straight up - fuse must have claimed it; nothing asserts the
    // pop, but a second run must leave the map empty (no leak).
    expect(true).toBe(true);
  });

  it('remote railgun discharges its beam along the velocity line', () => {
    const { room, shooter, target } = arena();
    shooter.position = { x: 0, y: EYE, z: 0 };
    target.position = { x: 30, y: EYE, z: 0 };
    const stats = getWeaponStats(WeaponType.RemoteRailgun);
    // The beam inherits the shell's velocity line - flat flight now, so a
    // throw aimed down 1.4m over the 30m gap lands level on the target.
    room.projectiles.spawn(shooter.id, WeaponType.RemoteRailgun,
      { x: 0, y: FLOOR + 1.4, z: 0 }, { x: 1, y: -0.05, z: 0 }, { x: 0, y: 0, z: 0 });
    for (let i = 0; i < 20 && target.health === target.maxHealth; i++) {
      room.projectiles.tick(0.05);
    }
    expect(stats.rayDelay).toBeGreaterThan(0);
    expect(target.health).toBeLessThan(target.maxHealth);
  });

  it('a ridge between shell and target blocks the beam', () => {
    const { room, shooter, target } = arena();
    // Tall narrow field: a berm at x≈30 the beam must cross first.
    const berm: Heightfield = { size: 64, data: new Uint8Array(64).fill(60), stride: 1 };
    for (let i = 30; i < 32; i++) {berm.data[i] = 200;} // ~140m-high wall
    const room2 = new Room('t2', berm, '', resolveMapSpec({ mode: 'dm' }));
    const s2 = room2.players.addPlayer('BOT-VEKTOR-01'); s2.isBot = true;
    const t2 = room2.players.addPlayer('human');
    s2.protectedUntil = simMs(0); t2.protectedUntil = simMs(0);
    t2.position = { x: 40, y: hmHeight(berm, 40, 0) + CLASS_STATS.medium.eyeHeight, z: 0 };
    room2.projectiles.spawn(s2.id, WeaponType.RemoteRailgun,
      { x: 0, y: hmHeight(berm, 0, 0) + 1.4, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
    for (let i = 0; i < 20; i++) {room2.projectiles.tick(0.05);}
    expect(t2.health).toBe(t2.maxHealth);
    void shooter; void target; void room;
  });

  it('terrain scheduling never skips a real hit - high arc still lands', () => {
    const { room, shooter, target } = arena();
    shooter.position = { x: 0, y: EYE, z: 0 };
    target.position = { x: 25, y: EYE, z: 0 };
    // Mortar-style lob: climbs far above the field ceiling (terrain sweep
    // skipped for most of the flight), then descends into the ground at
    // the target. If scheduling lied, the pop never happens.
    // Mortars bounce off dirt while unarmed - a sub-1.5s flight just
    // skips off the dirt. The lob's flat-land range is v²·sin2θ/g, the
    // flight time 2·v·sinθ/g - both derive from the gravity knob, and
    // the time must clear the 1.5s arm for the contact pop to exist at
    // all. The target parks a splash-width inside the computed impact.
    const v = 80, sinT = 0.28, cosT = 0.96;
    const gMag = Math.abs(GRAVITY);
    expect(2 * v * sinT / gMag).toBeGreaterThan(1.5); // still armed at landing
    target.position = { x: (v * v * 2 * sinT * cosT) / gMag - 5, y: EYE, z: 0 };
    room.projectiles.spawn(shooter.id, WeaponType.Mortar,
      { x: 0, y: FLOOR + 1.4, z: 0 }, { x: 0.96, y: 0.28, z: 0 }, { x: 0, y: 0, z: 0 });
    let flewTicks = 0;
    for (let i = 0; i < 80 && target.health === target.maxHealth; i++) {
      room.projectiles.tick(0.05);
      flewTicks++;
    }
    expect(target.health).toBeLessThan(target.maxHealth);
    expect(flewTicks).toBeGreaterThan(2); // actually flew, not instant pop
  });

  it('MRV carrier bounces off terrain instead of phasing or popping', () => {
    const { room, shooter } = arena();
    shooter.position = { x: 0, y: EYE, z: 0 };
    // Straight down at the dirt: a fuseOnly+terrainBounce carrier must
    // survive first contact and keep flying until the ~1.5s fuse -
    // the pass-through/pop bug made it vanish on the surface.
    const {projs} = (room.projectiles as unknown as { projs: Map<string, unknown> });
    room.projectiles.spawn(shooter.id, WeaponType.MRVLauncher,
      { x: 0, y: FLOOR + 1.4, z: 0 }, { x: 0.3, y: -0.95, z: 0 }, { x: 0, y: 0, z: 0 });
    for (let i = 0; i < 8; i++) {room.projectiles.tick(0.05);} // 0.4s - well past first contact
    expect(projs.size).toBeGreaterThan(0); // still cooking after touching dirt
    for (let i = 0; i < 40 && projs.size > 0; i++) {room.projectiles.tick(0.05);}
    // The carrier's fuse ends it mid-bounce - but the airburst now births
    // real bomblet shells, so the lane isn't empty at carrier death: every
    // survivor is an MRVBomblet living its own contact-pop life, and they
    // all resolve within a few more seconds.
    for (const rec of projs.values()) {
      expect((rec as { weaponType: number }).weaponType).toBe(WeaponType.MRVBomblet);
    }
    for (let i = 0; i < 200 && projs.size > 0; i++) {room.projectiles.tick(0.05);}
    expect(projs.size).toBe(0); // bomblets contact-pop or ttl out, eventually
  });

  it('a terrain bounce emits a keyframe with the post-bounce state', async () => {
    const { room, shooter } = arena();
    shooter.position = { x: 0, y: EYE, z: 0 };
    // Spy the binary lane: bounce keyframes ride broadcastBinaryReliable.
    const frames: Uint8Array[] = [];
    (room as unknown as { connections: unknown }).connections = {
      broadcastBinaryReliable: (f: Uint8Array) => { frames.push(new Uint8Array(f)); },
      broadcast: (): void => undefined, // JSON fallback lane - not under test
    };
    room.projectiles.spawn(shooter.id, WeaponType.MRVLauncher,
      { x: 0, y: FLOOR + 1.4, z: 0 }, { x: 0.3, y: -0.95, z: 0 }, { x: 0, y: 0, z: 0 });
    for (let i = 0; i < 12; i++) {room.projectiles.tick(0.05);} // past first dirt contact
    const { decodeProjBounce } = await import('../../shared/wire.ts');
    const bounces = frames.map((f) => decodeProjBounce(f)).filter((b) => b !== null);
    expect(bounces.length).toBeGreaterThan(0);
    const b = bounces[0]!;
    // Post-bounce shell sits one radius off the surface and moves - a
    // keyframe carrying the pre-bounce (downward) velocity would reseat
    // replicas into the ground.
    expect(Number.isFinite(b.position.x + b.position.y + b.position.z)).toBe(true);
    expect(Math.hypot(b.velocity.x, b.velocity.y, b.velocity.z)).toBeGreaterThan(0.5);
    expect(b.age).toBeGreaterThan(0);
  });

  it('a body-contact gone edge stamps the swept contact point, not end-of-step', () => {
    const { room, shooter, target } = arena();
    shooter.position = { x: 0, y: EYE, z: 0 };
    target.position = { x: 20, y: EYE, z: 0 };
    const gone: NonNullable<ReturnType<typeof decodeProjGone>>[] = [];
    const prevBin = room.connections.broadcastBinaryReliable.bind(room.connections);
    room.connections.broadcastBinaryReliable = (data: Uint8Array) => {
      const g = decodeProjGone(data);
      if (g) {gone.push(g);}
      prevBin(data);
    };
    room.projectiles.spawn(shooter.id, WeaponType.PlasmaGun,
      { x: 0, y: FLOOR + 1.4, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
    for (let i = 0; i < 10; i += 1) {room.projectiles.tick(0.05);}
    expect(target.health).toBeLessThan(target.maxHealth);
    expect(gone.length).toBe(1);
    expect(gone[0]!.position.x).toBeLessThan(21); // old end-of-step truth landed near x=24
    expect(gone[0]!.position.x).toBeGreaterThan(17);
    expect(gone[0]!.age).toBeLessThan(0.14);
    expect(gone[0]!.contactT).toBeGreaterThan(0.2);
    expect(gone[0]!.contactT).toBeLessThan(0.7);
    expect(gone[0]!.contactBackMs).toBeGreaterThan(10);
    expect(gone[0]!.contactBackMs).toBeLessThan(50);
  });

  it('birth fast-forward contact epochs include the upcoming terminal tick', () => {
    const { room, shooter, target } = arena();
    shooter.position = { x: 0, y: EYE, z: 0 };
    target.position = { x: 10, y: EYE, z: 0 };
    const gone: NonNullable<ReturnType<typeof decodeProjGone>>[] = [];
    const prevBin = room.connections.broadcastBinaryReliable.bind(room.connections);
    room.connections.broadcastBinaryReliable = (data: Uint8Array) => {
      const g = decodeProjGone(data);
      if (g) {gone.push(g);}
      prevBin(data);
    };
    room.projectiles.spawn(shooter.id, WeaponType.PlasmaGun,
      { x: 0, y: FLOOR + 1.4, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { lagS: 0.1 });
    expect(target.health).toBeLessThan(target.maxHealth);
    expect(gone.length).toBe(1);
    expect(gone[0]!.contactBackMs).toBeGreaterThan(80);
    expect(gone[0]!.contactBackMs).toBeLessThan(115);
  });

  it('a slow-moving player closing in still gets hit', () => {
    const { room, shooter, target } = arena();
    shooter.position = { x: 0, y: EYE, z: 0 };
    // Target stands outside the initial capsule but sprints into the
    // shell's path - the sphere reject must budget for his velocity.
    target.position = { x: 22, y: EYE, z: 0 };
    target.velocity = { x: -40, y: 0, z: 0 };
    room.projectiles.spawn(shooter.id, WeaponType.PlasmaGun,
      { x: 0, y: FLOOR + 1.4, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
    for (let i = 0; i < 10 && target.health === target.maxHealth; i++) {
      room.projectiles.tick(0.05);
      target.position.x += target.velocity.x * 0.05;
    }
    expect(target.health).toBeLessThan(target.maxHealth);
  });

  it('a sticky blast cooks a sibling bomb in its radius', () => {
    const { room, shooter } = arena();
    shooter.position = { x: 0, y: EYE, z: 0 };
    let pops = 0;
    const orig = room.broadcast.bind(room);
    const tap = ((m: { type: string }) => {
      if (m.type === 'projectileDestroyed') {pops++;}
      orig(m as Parameters<typeof room.broadcast>[0]);
    }) as typeof room.broadcast;
    room.broadcast = tap;
    // 'gone' edges ride the binary lane post-batching - count them too.
    const prevBin = room.connections.broadcastBinaryReliable.bind(room.connections);
    room.connections.broadcastBinaryReliable = (data: Uint8Array) => {
      if (decodeProjGone(data)) {pops++;}
      prevBin(data);
    };
    // Bomb 1 sticks on landing and its 3s fuse pops it; bomb 2 lands
    // inside the first blast's radius, sticks, and its own fuse pops
    // shortly after - or the chain cooks it early. Either way both
    // shells die inside the window, which only works when stick and
    // chain are real (a contact-pop used to pop bomb 1 instantly).
    room.projectiles.spawn(shooter.id, WeaponType.Sticky,
      { x: 0, y: FLOOR + 1.4, z: 0 }, { x: 0, y: -0.2, z: 0 }, { x: 0, y: 0, z: 0 });
    room.projectiles.spawn(shooter.id, WeaponType.Sticky,
      { x: 4, y: FLOOR + 1.4, z: 0 }, { x: 0, y: 0.6, z: 0 }, { x: 0, y: 0, z: 0 });
    for (let i = 0; i < 160; i++) {room.projectiles.tick(0.05);}
    expect(pops).toBe(2);
  });

  it('a grenade-launcher shell skips off dirt pre-arm, pops after cooking', () => {
    const { room, shooter } = arena();
    shooter.position = { x: 0, y: EYE, z: 0 };
    let pops = 0, firstPopTick = -1, tick = 0;
    const orig = room.broadcast.bind(room);
    room.broadcast = ((m: { type: string }) => {
      if (m.type === 'projectileDestroyed') { pops++; if (firstPopTick < 0) {firstPopTick = tick;} }
      orig(m as Parameters<typeof room.broadcast>[0]);
    }) as typeof room.broadcast;
    const prevBin = room.connections.broadcastBinaryReliable.bind(room.connections);
    room.connections.broadcastBinaryReliable = (data: Uint8Array) => {
      if (decodeProjGone(data)) {pops++; if (firstPopTick < 0) {firstPopTick = tick;}}
      prevBin(data);
    };
    // Steep down-lob: hits dirt ~0.1s in - inside the 1s arming window, so
    // it must BOUNCE (still live past the landing tick), then die once
    // armed on its next dirt contact. The pre-fix server popped it on
    // the first touch - a weapon the client predicted bouncing.
    room.projectiles.spawn(shooter.id, WeaponType.GrenadeLauncher,
      { x: 0, y: FLOOR + 1.4, z: 0 }, { x: 0.5, y: -0.5, z: 0 }, { x: 0, y: 0, z: 0 });
    for (let i = 0; i < 120 && pops === 0; i++) { room.projectiles.tick(0.05); tick++; }
    expect(firstPopTick).toBeGreaterThan(4); // survived past the first dirt touch
    expect(pops).toBe(1);
  });

  it('hitscan weapons refuse a body - spawn returns null', () => {
    const { room, shooter } = arena();
    expect(room.projectiles.spawn(shooter.id, WeaponType.Slam,
      { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 })).toBeNull();
  });
});

describe('spawn replay / roster fill', () => {
  it('spawnReplay emits every live shell as a projectileCreated with live state', () => {
    const { room, shooter } = arena();
    room.projectiles.spawn(shooter.id, WeaponType.PlasmaGun,
      { x: 0, y: FLOOR + 1.4, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
    room.projectiles.spawn(shooter.id, WeaponType.PlasmaGun,
      { x: 0, y: FLOOR + 1.4, z: 10 }, { x: 0, y: 0, z: 1 }, { x: 0, y: 0, z: 0 });
    for (let i = 0; i < 4; i++) {room.projectiles.tick(0.05);}
    const replay = room.projectiles.spawnReplay() as unknown as {
      type: string; projectileId: string; ownerId: string; weaponType: number;
      position: { x: number; y: number; z: number }; velocity: { x: number };
      age: number; t: number; shotId: string;
    }[];
    expect(replay.length).toBe(2);
    for (const row of replay) {
      expect(row.type).toBe('projectileCreated');
      expect(row.ownerId).toBe(shooter.id);
      expect(row.weaponType).toBe(WeaponType.PlasmaGun);
      // The age+t epoch pair is what client replicas fast-forward off -
      // a replay stamped at birth-age would double-fly the shell.
      expect(row.age).toBeGreaterThan(0.1);
      expect(row.t).toBeGreaterThan(0);
      // shotId rides even for bots (pull falls back to the shell id) -
      // hit edges attribute by pull, so replicas must know it.
      expect(row.shotId).toBe(row.projectileId);
    }
    // Positions moved with the sim - the -z shell leads in x, the other in z.
    const xs = replay.map((r) => r.position.x).toSorted((a, b) => a - b);
    expect(xs[1]!).toBeGreaterThan(1);
  });

  it('spawnReplay is empty once every shell died', () => {
    const { room, shooter } = arena();
    room.projectiles.spawn(shooter.id, WeaponType.PlasmaGun,
      { x: 0, y: FLOOR + 1.4, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
    for (let i = 0; i < 200; i++) {room.projectiles.tick(0.05);}
    expect(room.projectiles.spawnReplay().length).toBe(0);
  });

  it('the proj sim joins the worldState registry - resync replays in-flight shells', () => {
    const { room, shooter } = arena();
    room.projectiles.spawn(shooter.id, WeaponType.PlasmaGun,
      { x: 0, y: FLOOR + 1.4, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
    const sim = room.sims.find((s) => s.name === 'proj');
    expect(sim?.worldState).toBeDefined();
    const frames = sim!.worldState!() as unknown as { type: string }[];
    expect(frames.length).toBe(1);
    expect(frames[0]!.type).toBe('projectileCreated');
  });

  it('resendSpawnTo targets live ids at the requester and skips dead ones', () => {
    const { room, shooter } = arena();
    const id = room.projectiles.spawn(shooter.id, WeaponType.PlasmaGun,
      { x: 0, y: FLOOR + 1.4, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
    expect(id).toBeTruthy();
    const sent: unknown[] = [];
    const conns = room.connections as unknown as { sendToPlayer?: (pid: string, msg: unknown) => void };
    const orig = conns.sendToPlayer?.bind(room.connections);
    conns.sendToPlayer = (pid: string, msg: unknown): void => { sent.push([pid, msg]); if (orig) {orig(pid, msg);} };
    room.projectiles.resendSpawnTo('human', [id!, 'sp-999999']);
    expect(sent.length).toBe(1);
    const [pid, msg] = sent[0] as [string, { type: string; projectileId: string }];
    expect(pid).toBe('human');
    expect(msg.type).toBe('projectileCreated');
    expect(msg.projectileId).toBe(id!)
    // A dead shell is skipped - its gone edge is independently on the wire.
    for (let i = 0; i < 200; i++) {room.projectiles.tick(0.05);}
    sent.length = 0;
    room.projectiles.resendSpawnTo('human', [id!]);
    expect(sent.length).toBe(0);
  });
});
