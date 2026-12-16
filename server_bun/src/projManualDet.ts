// Manual-detonation cluster (Hornet): charges carry no fuse - they sit
// armed until the owner's reload intent pops them all at once. Extracted
// from RoomProjectiles under sizeWatch; same sibling shape as
// projContact.ts - the room projectiles instance arrives as `r`.
import type { RoomProjectiles, LiveProj } from './RoomProjectiles.ts';
import type { Vec3 } from './types.ts';
import { WeaponType, getWeaponStats } from '../../shared/weapons.ts';
import { AOE_BAND_SCALES } from '../../shared/combat.ts';

type Proj = LiveProj;

/** Expiry gate: manualDet stuck shells never blast on ttl - the safety
 *  cleanup window retires them silent, because a blast here would be
 *  the fuse the design deleted. Cooked shells still pop: a sibling
 *  blast cooking the charge IS a detonation, not an expiry. True when
 *  the shell was fizzled. */
export function manualDetFizzle(r: RoomProjectiles, proj: Proj, stats: Proj['stats'], at: Vec3): boolean {
  if (stats.manualDet !== true || !proj.stuck || proj.cooked === true) {return false;}
  r.projs.delete(proj.id);
  r.edgeGone(proj, at, proj.p.age, true);
  return true;
}

/** Victim-grouped chain (stickAmp): every same-weapon shell stuck on
 *  the same victim merges into this blast as one amplified shaped
 *  charge instead of popping individually. Damage-only scaling -
 *  radius/knockback stay at the single-charge envelope. Kill credit
 *  goes to the charge that detonated first; mixed-owner clusters are
 *  a pilot-acceptable edge. Returns undefined for a solo pop. */
export function victimMergeAbsorb(r: RoomProjectiles, proj: Proj): { dmgScale: number; at?: Vec3 } | undefined {
  if (proj.stats.stickAmp === undefined || !proj.stuck?.playerId) {return undefined;}
  const victim = proj.stuck.playerId;
  // Two passes: collecting then deleting mid-iteration would skip
  // entries the map hasn't visited yet - every sibling must die here
  // or it pops alone later for a second un-merged payment.
  const sibs: Proj[] = [];
  for (const sib of r.projs.values()) {
    if (sib.weaponType === proj.weaponType && sib.stuck?.playerId === victim) {sibs.push(sib);}
  }
  if (sibs.length === 0) {return undefined;}
  r.room.health?.set('wt49.merge', (r.room.health?.get('wt49.merge') ?? 0) + 1);
  r.room.health?.set('wt49.mergeN', (r.room.health?.get('wt49.mergeN') ?? 0) + sibs.length);
  for (const sib of sibs) {
    r.projs.delete(sib.id);
    r.edgeGone(sib, sib.p.pos, sib.contactAge ?? sib.p.age, false, false, false);
  }
  const n = sibs.length + 1;
  // Blast the victim's live position, not the stale attach point -
  // seconds of skiing is a long way from where the first charge stuck.
  const vp = r.room.players.getPlayer(victim);
  const at = vp && !vp.isDead ? { x: vp.position.x, y: vp.position.y, z: vp.position.z } : undefined;
  // Inner-band compensation: the blast centers on the victim's live
  // position, so the victim's own pivot sits at distance ~0 and the
  // banded falloff would skim 25% off the merged payment. Dividing by
  // the inner band makes the victim take the flat 20n^2 curve exactly
  // (the breakpoints are the design); bystanders inside the blast pay
  // the same scaled base through their own honest band.
  return { dmgScale: (n * (1 + proj.stats.stickAmp * (n - 1))) / AOE_BAND_SCALES[0]!, at };
}

/** Manual detonation (manualDet rows): the owner's reload intent pops
 *  every live charge of that weapon at once - stuck ones victim-merge
 *  inside detonate() (the first pop absorbs its same-victim siblings,
 *  so the loop must re-check survival instead of trusting its
 *  snapshot), and in-flight shells airburst where they are. */
export function detonateSticks(r: RoomProjectiles, ownerId: string, weaponType: number): void {
  const ids: string[] = [];
  for (const old of r.projs.values()) {
    if (old.ownerId === ownerId && old.weaponType === weaponType) {ids.push(old.id);}
  }
  if (weaponType === 49) {r.room.health?.set('wt49.detShells', (r.room.health?.get('wt49.detShells') ?? 0) + ids.length);}
  for (const id of ids) {
    const proj = r.projs.get(id);
    if (!proj) {continue;} // absorbed into a victim-merge by a sibling's pop
    if (weaponType === 49) {r.room.health?.set('wt49.detPops', (r.room.health?.get('wt49.detPops') ?? 0) + 1);}
    r.detonate(proj, proj.p.pos);
  }
}

/** Sticky cook-off chain: a sticky blast cooks every sibling in its
 *  radius - the cascade is the weapon's identity. A cook flag, never
 *  an age jump: jumping p.age to the fuse stamps the destroy edge with
 *  a synthetic epoch seconds ahead of every replica's honest clock
 *  (the wt18 traj-epoch class). sizeWatch extraction from
 *  RoomProjectiles - chain machinery belongs with the detonation
 *  cluster either way. */
export function stickyChain(r: RoomProjectiles, proj: Proj, at: Vec3): void {
  if (proj.weaponType !== WeaponType.Sticky) {return;}
  const r2 = proj.stats.aoeRadius * proj.stats.aoeRadius;
  for (const sib of r.projs.values()) {
    if (sib.weaponType !== WeaponType.Sticky) {continue;}
    const dx = sib.p.pos.x - at.x, dy = sib.p.pos.y - at.y, dz = sib.p.pos.z - at.z;
    if (dx * dx + dy * dy + dz * dz <= r2) {
      sib.cooked = true;
    }
  }
}

/** Cluster carriers (MRV, ClusterBomb): the burst spawns the bomblets
 *  as real sim shells - they fly, skip off terrain, and pay through
 *  their own detonate() wherever the fuse catches them. The retired
 *  instant-ring scattered same-tick blasts at fixed ground points,
 *  which is why the rain used to read as one bigger carrier pop.
 *  Scatter mirrors the client's offline spawnClusterBomblets: cone mode
 *  rides the carrier heading with 0.8x momentum inheritance; sphere mode
 *  (MRV) keeps full carrier velocity plus a uniform random kick. Wire
 *  replicas render the same rain - no client-side children online. */
export function spawnClusterRain(r: RoomProjectiles, proj: Proj, at: Vec3): void {
  if (!proj.stats.cluster) {return;}
  const sphere = proj.weaponType === WeaponType.MRVLauncher;
  const bomblet = sphere ? WeaponType.MRVBomblet : WeaponType.ClusterBomblet;
  const {rng} = r.room;
  // Cone axis = carrier heading (up when parked) - a forward-flying
  // shell rains its bomblets ALONG its arc, not a static fountain.
  const vlen = Math.hypot(proj.p.vel.x, proj.p.vel.y, proj.p.vel.z);
  let ax = 0, ay = 1, az = 0;
  if (vlen > 1) {ax = proj.p.vel.x / vlen; ay = proj.p.vel.y / vlen; az = proj.p.vel.z / vlen;}
  // Orthonormal frame around the axis: u perpendicular, v = axis x u.
  let ux = Math.abs(ax) < 0.9 ? 1 : 0, uy = 0, uz = Math.abs(ax) < 0.9 ? 0 : 1;
  const ud = ux * ax + uy * ay + uz * az;
  ux -= ax * ud; uy -= ay * ud; uz -= az * ud;
  const ul = Math.hypot(ux, uy, uz) || 1;
  ux /= ul; uy /= ul; uz /= ul;
  const vx = ay * uz - az * uy, vy = az * ux - ax * uz, vz = ax * uy - ay * ux;
  for (let i = 0; i < proj.stats.cluster.count; i += 1) {
    const yaw = rng() * Math.PI * 2;
    let dx: number, dy: number, dz: number;
    if (sphere) {
      // Uniform sphere: cos(tilt) uniform in [-1,1], not tilt uniform.
      const u = rng() * 2 - 1, sq = Math.sqrt(1 - u * u);
      dx = sq * Math.cos(yaw); dy = u; dz = sq * Math.sin(yaw);
    } else {
      const tilt = rng() * 1.2; // 0..1.2 rad off the axis (client spread)
      const st = Math.sin(tilt), ct = Math.cos(yaw) * st, sy = Math.sin(yaw) * st;
      const ct2 = Math.cos(tilt);
      dx = ax * ct2 + ux * sy + vx * ct;
      dy = ay * ct2 + uy * sy + vy * ct;
      dz = az * ct2 + uz * sy + vz * ct;
    }
    // Cone: scatter speed 9-15 + 0.8x carrier momentum. Sphere: full
    // carrier velocity + a 6-18 uniform kick (both mirror the client).
    let vel: Vec3;
    if (sphere) {
      const k = 6 + rng() * 12;
      vel = { x: proj.p.vel.x + dx * k, y: proj.p.vel.y + dy * k, z: proj.p.vel.z + dz * k };
    } else {
      const k = 9 + rng() * 6;
      vel = { x: dx * k + proj.p.vel.x * 0.8, y: dy * k + proj.p.vel.y * 0.8, z: dz * k + proj.p.vel.z * 0.8 };
    }
    const origin: Vec3 = { x: at.x, y: at.y, z: at.z };
    // Deterministic crackle: spread fuses evenly across the row's
    // ttlJitter band - the id-hash jitter clusters for sequential ids
    // and the whole rain used to pop inside one tick again.
    const j = proj.stats.maxLifetime ? (getWeaponStats(bomblet)?.ttlJitter ?? 0) : 0;
    const n = proj.stats.cluster.count;
    const ttlScale = n <= 1 ? 1 : (1 - j) + 2 * j * (i / (n - 1));
    r.spawnChild(proj.ownerId, bomblet, origin, vel, { ttlScale });
  }
}
