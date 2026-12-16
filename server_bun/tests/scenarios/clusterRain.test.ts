import { test, expect } from 'bun:test';
import { mkRoom, step, freeze, watch } from './harness.ts';
import { WeaponType } from '../../../shared/weapons.ts';
import type { PlayerState, Vec3 } from '../../src/types.ts';

// Cluster bomb rain: the carrier's burst must birth REAL bomblet shells
// that fly, bounce, and pop on staggered fuses - not the retired instant
// ring of same-tick ground blasts. Pins the user's complaint: "explodes
// all bomblets on the same hit, should be mini-MIRV bouncing outward".
// Geometry mirrors a real shallow belt lob: the carrier lands 20m out,
// the rain skips downrange off the dirt in a fan.

type Room = ReturnType<typeof mkRoom>;
const botsOf = (room: Room): PlayerState[] =>
  [...room.players.getAllPlayers().values()].filter((p) => p.isBot);

interface Edge { type: string; projectileId?: string; ownerId?: string; weaponType?: number; position?: Vec3 }

interface ShellRec { weaponType: number; bounces?: number; p: { pos: Vec3; vel: Vec3; age: number } }

function flyRain(wt: number, seed = 1337, victimAt: Vec3 = { x: -15, y: 32, z: 0 }): {
  shooter: PlayerState; victim: PlayerState; bombletIds: string[]; deathTicks: number[]; deathPos: Vec3[];
  maxBounces: number; travel: number[];
} {
  const room = mkRoom({
    mode: 'tdm', bots: 2,
    bases: { alpha: { x: -300, y: 60, z: 0 }, bravo: { x: 300, y: 60, z: 0 } },
  }, 'tdm', seed);
  const [shooter, victim] = botsOf(room);
  freeze(room, shooter!.id, { x: -60, y: 32, z: 0 });
  freeze(room, victim!.id, victimAt);
  const w = watch(room) as { msgs: Edge[]; count: (t: string) => number };
  const bombletType = wt === WeaponType.MRVLauncher ? WeaponType.MRVBomblet : WeaponType.ClusterBomblet;
  room.projectiles.spawn(shooter!.id, wt, { x: -60, y: 34, z: 0 }, { x: 1, y: -0.15, z: 0 }, { x: 0, y: 0, z: 0 }, {});
  const deathTick = new Map<string, number>();
  const births = new Map<string, Vec3>();
  const lastPos = new Map<string, Vec3>();
  let maxBounces = 0;
  let seen = 0;
  for (let t = 0; t < 140; t += 1) {
    step(room, 1);
    for (const [id, rec] of (room.projectiles as unknown as { projs: Map<string, ShellRec> }).projs) {
      if (rec.weaponType !== bombletType) {continue;}
      if (!births.has(id)) {births.set(id, Object.assign({}, rec.p.pos));}
      lastPos.set(id, Object.assign({}, rec.p.pos));
      maxBounces = Math.max(maxBounces, rec.bounces ?? 0);
    }
    for (; seen < w.msgs.length; seen += 1) {
      const m = w.msgs[seen]!;
      if (m.type === 'projectileDestroyed') {deathTick.set(m.projectileId!, t);}
    }
  }
  const edges = w.msgs;
  const bombletIds = edges.filter((m) => m.type === 'projectileCreated' && m.weaponType === bombletType)
    .map((m) => m.projectileId!);
  const deaths = edges.filter((m) => m.type === 'projectileDestroyed' && bombletIds.includes(m.projectileId ?? ''));
  const travel = bombletIds.map((id) => {
    const b = births.get(id), d = lastPos.get(id);
    return b && d ? Math.hypot(d.x - b.x, d.z - b.z) : 0;
  });
  return {
    shooter: shooter!, victim: victim!, bombletIds,
    deathTicks: bombletIds.map((id) => deathTick.get(id) ?? -1),
    deathPos: deaths.map((m) => m.position!).filter(Boolean),
    maxBounces, travel,
  };
}

test('cluster carrier burst births real bomblet shells, not instant ring blasts', () => {
  const { bombletIds } = flyRain(WeaponType.ClusterBomb);
  expect(bombletIds.length).toBe(5); // stats.cluster.count
});

test('bomblets skip off the dirt - multiple bounces before the fuse', () => {
  const { maxBounces } = flyRain(WeaponType.ClusterBomb);
  expect(maxBounces).toBeGreaterThanOrEqual(2);
});

test('bomblets fly outward - deaths land meters downrange of the burst', () => {
  const { travel } = flyRain(WeaponType.ClusterBomb);
  expect(Math.max(...travel)).toBeGreaterThan(10);
});

test('bomblet deaths crackle across ticks instead of one simultaneous ring', () => {
  const { deathTicks } = flyRain(WeaponType.ClusterBomb);
  const died = deathTicks.filter((t) => t >= 0);
  expect(died.length).toBeGreaterThanOrEqual(4);
  expect(Math.max(...died) - Math.min(...died)).toBeGreaterThan(2);
});

test('death sites scatter over meters of ground, not one burst point', () => {
  const { deathPos } = flyRain(WeaponType.ClusterBomb);
  const xs = deathPos.map((p) => p.x), zs = deathPos.map((p) => p.z);
  const spread = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs));
  expect(spread).toBeGreaterThan(2);
});

test('the rain still pays damage - victim in the lane is hurt or dead', () => {
  const { victim } = flyRain(WeaponType.ClusterBomb);
  expect(victim.health).toBeLessThan(victim.maxHealth);
});

test('MRV airburst births real bomblet shells too', () => {
  const { bombletIds } = flyRain(WeaponType.MRVLauncher, 7331, { x: 500, y: 32, z: 0 });
  expect(bombletIds.length).toBe(6);
});

test('bomblet births do not re-dress the shooter as holding a bomblet', () => {
  const room = mkRoom({ mode: 'tdm', bots: 1 }, 'tdm', 99);
  const shooter = botsOf(room)[0]!;
  shooter.weapon = WeaponType.Chaingun;
  room.projectiles.spawnChild(shooter.id, WeaponType.ClusterBomblet, { x: 0, y: 40, z: 0 }, { x: 5, y: 5, z: 0 });
  expect(shooter.weapon).toBe(WeaponType.Chaingun);
});
