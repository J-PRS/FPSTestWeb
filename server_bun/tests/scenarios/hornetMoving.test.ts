import { describe, it, expect } from 'bun:test';
import { mkRoom, freeze, pin, twoPlayers, step } from './harness.ts';
import { WeaponType } from '../../../shared/weapons.ts';
import { wallNow } from '../../src/wallClock.ts';

// The frozen-victim hornet tests pin half the design. This one convicts
// or clears the live-play failure the 2026-12-15 dumps showed: blast
// positions strung out along the victim's ski line, victim paying N
// separate small bites instead of ONE merged amp blast. Suspect: the
// server-side victim-stick registration on a moving victim - if the
// sweep misses the moving capsule the shell sticks to the WORLD along
// the victim's path and the merge never has anything to group.

const fire = (room: unknown, id: string, pos: { x: number; y: number; z: number }): void => {
  (room as { messages: { handleMessage: (a: string, b: unknown) => void } }).messages.handleMessage(id, {
    type: 'shotFired', dir: { x: 1, y: 0, z: 0 }, pos,
    weaponType: WeaponType.Hornet,
  } as never);
};

const detonate = (room: unknown, id: string): void => {
  (room as { messages: { handleMessage: (a: string, b: unknown) => void } }).messages.handleMessage(id, {
    type: 'reload', weaponType: WeaponType.Hornet,
  } as never);
};

describe('scenario: hornet vs a moving victim', () => {
  it('sticks register on a victim skiing at 15 m/s and merge into one blast', () => {
    const room = mkRoom({ bots: 2 }, 'dm');
    const [a, b] = twoPlayers(room);
    freeze(room, a.id, { x: 0, y: 61.1, z: 0 });
    freeze(room, b.id, { x: 20, y: 62, z: 0 });
    room.players.getPlayer(a.id)!.armorClass = 'light';
    const pb = room.players.getPlayer(b.id)!;
    pb.maxHealth = 500;
    pb.health = 500;
    const hp = pb.health;

    // Victim skis +x at 15 m/s = 0.75m per 50ms tick. The shooter is
    // behind, firing flat along the ski line - a 120 m/s shell closes
    // the 105 m/s gap in a few ticks. Re-pin each tick: teleport-pinning
    // is the harsher version of smooth motion (no interpolation help),
    // so a pass here is conservative.
    const ski = (ticks: number): void => {
      for (let t = 0; t < ticks; t += 1) {
        const p = room.players.getPlayer(b.id)!;
        pin(room, b.id, { x: p.position.x + 0.75, y: p.position.y, z: p.position.z });
        step(room, 1);
      }
    };

    for (let i = 0; i < 3; i += 1) {
      const pa = room.players.getPlayer(a.id)!;
      const pshooter = room.players.getPlayer(b.id)!;
      fire(room, a.id, { x: pa.position.x, y: 61.1, z: 0 });
      void pshooter;
      ski(6); // 0.3s - past the 0.25s refire
    }
    ski(6); // let the last shell reach the victim

    // Diagnostic core: how many live hornet shells actually glued to
    // the victim vs froze into the world along the ski line?
    const projs = [...(room as unknown as { projectiles: { projs: Map<string, { stuck?: { playerId?: string }; weaponType: number }> } }).projectiles.projs.values()]
      .filter((p) => p.weaponType === WeaponType.Hornet);
    const glued = projs.filter((p) => p.stuck?.playerId === b.id).length;
    const worldStuck = projs.filter((p) => p.stuck && !p.stuck.playerId).length;
    console.log(`hornet-moving: live=${projs.length} glued=${glued} worldStuck=${worldStuck}`);

    detonate(room, a.id);
    step(room, 10);
    const paid = hp - pb.health;
    console.log(`hornet-moving: paid=${paid}`);
    // The merge design: 3 victim sticks = 180 flat. Un-merged solo pops
    // at best band down from 20 each - and if they stuck to the world
    // behind the victim, next to nothing.
    expect(glued).toBeGreaterThanOrEqual(2);
    expect(paid).toBeGreaterThan(100);
  });

  it('sticks register on a victim crossing PERPENDICULAR at ski speed', () => {
    const room = mkRoom({ bots: 2 }, 'dm');
    const [a, b] = twoPlayers(room);
    freeze(room, a.id, { x: 0, y: 61.1, z: 0 });
    // Victim crosses the firing line at z=20 moving in +x at 15 m/s
    // while the shooter fires down +z - the harshest contact geometry:
    // the capsule crossing window at 6m/tick shell speed is a fraction
    // of a tick, where a swept-segment miss means no stick at all.
    freeze(room, b.id, { x: -15, y: 62, z: 20 });
    room.players.getPlayer(a.id)!.armorClass = 'light';
    const pb = room.players.getPlayer(b.id)!;
    pb.maxHealth = 500;
    pb.health = 500;
    room.bots.quiet.add(b.id);

    const cross = (ticks: number): void => {
      for (let t = 0; t < ticks; t += 1) {
        const p = room.players.getPlayer(b.id)!;
        pin(room, b.id, { x: p.position.x + 0.75, y: p.position.y, z: p.position.z });
        step(room, 1);
      }
    };

    // Fire down +z at the crossing line; time the shots so the victim
    // is near the line when shells arrive (shell covers 20m in ~3-4 ticks).
    for (let i = 0; i < 4; i += 1) {
      (room as { messages: { handleMessage: (x: string, y: unknown) => void } }).messages.handleMessage(a.id, {
        type: 'shotFired', dir: { x: 0, y: 0, z: 1 }, pos: { x: 0, y: 61.1, z: 0 },
        weaponType: WeaponType.Hornet,
      } as never);
      cross(5);
    }
    cross(8);

    const projs = [...(room as unknown as { projectiles: { projs: Map<string, { stuck?: { playerId?: string }; weaponType: number }> } }).projectiles.projs.values()]
      .filter((p) => p.weaponType === WeaponType.Hornet);
    const glued = projs.filter((p) => p.stuck?.playerId === b.id).length;
    console.log(`hornet-cross: live=${projs.length} glued=${glued}`);
    // Not a hard floor - even ONE perpendicular stick proves the swept
    // path can register; zero convicts the tunneling geometry.
    expect(glued).toBeGreaterThan(0);
  });

});

describe('scenario: hornet stick through the painted retro lane', () => {
  // The live-play shape the 2026-12-15 counters convicted: birth
  // reconstruction diverges the server arc from the painted one, so the
  // strict sweep almost never connects on victims - the painted-hit
  // retro test (ghostLateTry) is where victim contact actually arrives.
  // The gate there excluded stick weapons outright and latePay
  // detonated instead of attaching, so live victim-sticks starved:
  // victim took a stray ~24 contact blast, the shell was consumed, and
  // the merge never had anything to group. Pin: a painted contact on a
  // diverged arc ATTACHES the shell (no contact damage), and the manual
  // detonation pays afterwards.
  const setupDiverged = (report: boolean): {
    room: unknown; vicId: string; hp0: number;
    vic: { x: number; y: number; z: number };
    projs: () => Array<{ stuck?: { playerId?: string }; weaponType: number }>;
    hp: () => number;
  } => {
    const room = mkRoom({ bots: 0 }, 'dm') as Parameters<typeof pin>[0];
    room.players.addPlayer('sh');
    room.players.addPlayer('vic');
    pin(room, 'sh', { x: -30, y: 31, z: 0 });
    pin(room, 'vic', { x: 0, y: 31, z: 0 });
    const pb = room.players.getPlayer('vic')!;
    pb.maxHealth = 500;
    pb.health = 500;
    room.wireIds.set('vic', 7);
    room.widToId.set(7, 'vic');
    // Shell flies the z=4 lane - 4m lateral of every wire-epoch capsule,
    // so the strict sweep can NEVER connect. The painted ghost sits on
    // that lane: exactly what the shooter's screen showed.
    const drawnZ = 4;
    room.projectiles.spawn('sh', WeaponType.Hornet,
      { x: -20, y: 31.4, z: drawnZ }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
    // ~0.17s to the victim plane at 120 m/s. Stamp the paint at the
    // crossing moment, then let the shell fly past before the report
    // lands - the retro shape: contact already happened when the uplink
    // frame arrives.
    step(room, 3);
    const paintStamp = wallNow();
    step(room, 2);
    if (report) {
      room.messages.moves.handlePosition('sh', {
        type: 'position',
        position: { x: -30, y: 31, z: 0 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
        seq: 1, aim: { wid: 7, x: 0, y: 31, z: drawnZ, pt: paintStamp },
      });
    }
    return {
      room, vicId: 'vic', hp0: 500, vic: { x: 0, y: 31, z: 0 },
      projs: () => [...(room as unknown as { projectiles: { projs: Map<string, { stuck?: { playerId?: string }; weaponType: number }> } }).projectiles.projs.values()]
        .filter((p) => p.weaponType === WeaponType.Hornet),
      hp: () => room.players.getPlayer('vic')!.health,
    };
  };

  it('a painted victim contact ATTACHES the shell instead of detonating it', () => {
    const { room, projs, hp } = setupDiverged(true);
    const glued = projs().filter((p) => p.stuck?.playerId === 'vic').length;
    console.log(`hornet-retro: glued=${glued} hpAfterStick=${hp()}`);
    expect(glued).toBe(1);
    // The old bug paid a contact blast (~24) at attach time. The stick
    // is inert by design - damage waits for the manual detonation.
    expect(hp()).toBe(500);
    (room as { messages: { handleMessage: (x: string, y: unknown) => void } }).messages.handleMessage('sh', {
      type: 'reload', weaponType: WeaponType.Hornet,
    } as never);
    step(room as never, 10);
    console.log(`hornet-retro: paid=${500 - hp()}`);
    // The stuck victim measures at live truth regardless of how the
    // blast/rewind geometry diverged: solo pop = the documented mosquito
    // bite, directDamage x inner band = 20 x 0.75 exactly. Anything less
    // means the victim dodged their own charge into a falloff band.
    expect(500 - hp()).toBe(15);
  });

  it('the same flight WITHOUT the paint report never sticks - the lane pin', () => {
    const { room, projs } = setupDiverged(false);
    step(room as never, 6);
    const glued = projs().filter((p) => p.stuck?.playerId === 'vic').length;
    expect(glued).toBe(0);
  });
});
