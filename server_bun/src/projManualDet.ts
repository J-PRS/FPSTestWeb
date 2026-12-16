// Manual-detonation cluster (Hornet): charges carry no fuse - they sit
// armed until the owner's reload intent pops them all at once. Extracted
// from RoomProjectiles under sizeWatch; same sibling shape as
// projContact.ts - the room projectiles instance arrives as `r`.
import type { RoomProjectiles, LiveProj } from './RoomProjectiles.ts';
import type { Vec3 } from './types.ts';
import { WeaponType } from '../../shared/weapons.ts';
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
