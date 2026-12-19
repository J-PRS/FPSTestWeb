// Observer-side weapon-fire visuals: beam/lance/melee paint helpers
// extracted from net/projectiles.ts (file-size ratchet). Pure visual
// leaf functions - no netcode lifecycle logic lives here.

import * as THREE from 'three';

import { Explosion } from '../../effects/explosion.js';
import { swingSwipe } from '../../effects/swingTrails.js';
import { MELEE_RANGE, EXPLOSION_VFX_RADIUS, LG_RANGE, LG_BOUNCE_RANGE } from '../../core/config.js';
import { WeaponType, getWeaponStats, LANCE_RANGE } from '../../../../shared/weapons.js';
import type { NetCtx } from './ctx.js';
import type { NetDeps } from '../netHandlers.js';
import { kineticHitFx } from '../combat/impact.js';
import { Projectile } from '../../projectiles/Projectile.js';
import { zapBuzz } from '../combat/lightning.js';
import type { WaterDome } from '../../../../shared/deployItems.js';

const _bP = new THREE.Vector3(); // lightning bounce-march scratch
const _lgStart = new THREE.Vector3();

// Lightning terrain bounce, observer side: ground stop → arc to the
// nearest remote player within LG_BOUNCE_RANGE of the contact (any
// angle), else the observed bolt terminates at the contact like the
// shooter's does. Cosmetic - the server's pick is the truth.
// Beam start is the shooter's rendered muzzle when it's sane (the wire
// origin is the server eye position; a beam issuing from the chest reads
// detached in third person). The contact march stays on the aim line -
// only the drawn start moves.
/** First dome crossing along a normalized ray, meters - copy of the
 *  math in lightningTrace.waterTrace / beamSweep.waterStop (third
 *  caller: hoist to shared/ if it ever drifts). */
function paintWaterStop(origin: THREE.Vector3, dir: THREE.Vector3, maxT: number): { t: number; dome: WaterDome } | null {
  let best: { t: number; dome: WaterDome } | null = null;
  for (const dome of Projectile.waterDomes) {
    const dx = origin.x - dome.x, dy = origin.y - dome.y, dz = origin.z - dome.z;
    const c = dx * dx + dy * dy + dz * dz - dome.r * dome.r;
    if (c < 0) {return { t: 0, dome };}
    const b = 2 * (dx * dir.x + dy * dir.y + dz * dir.z);
    const disc = b * b - 4 * c;
    if (disc < 0) {continue;}
    const t = (-b - Math.sqrt(disc)) / 2;
    if (t < 0 || t > maxT) {continue;}
    if (origin.y + dir.y * t < dome.y) {continue;}
    if (!best || t < best.t) {best = { t, dome };}
  }
  return best;
}

export function paintLgBeam(deps: NetCtx['deps'], ownerId: string, origin: THREE.Vector3, dir: THREE.Vector3): void {
  const shooter = deps.world.remotePlayers.get(ownerId);
  const start = shooter?.model?.muzzleWorld(_lgStart)
    && _lgStart.distanceToSquared(origin) < 4 ? _lgStart : origin;
  const terr = deps.lazyTerrain();
  // The discharge rule reads the same for observers: the bolt dies at
  // the dome surface and the volume crackles.
  const water = paintWaterStop(origin, dir, LG_RANGE);
  const cap = water ? Math.max(water.t, 0.5) : LG_RANGE;
  for (let d = 1.5; d <= cap; d += 1.5) {
    _bP.copy(origin).addScaledVector(dir, d);
    if (_bP.y < terr.getHeight(_bP.x, _bP.z)) {
      deps.lazyEffects().spawnBeam(start, _bP, 0x8F_DC_FF, 0.12);
      let bestD2 = LG_BOUNCE_RANGE * LG_BOUNCE_RANGE;
      let hit: THREE.Vector3 | null = null;
      for (const rp of deps.world.remotePlayers.values()) {
        if (rp.isDead) {continue;}
        const d2 = _bP.distanceToSquared(rp.pos) - 0.5; // capsule slack
        if (d2 < bestD2) { bestD2 = d2; hit = rp.pos; }
      }
      if (hit) {deps.lazyEffects().spawnBeam(_bP, hit, 0x8F_DC_FF, 0.12);}
      return;
    }
  }
  if (water) {
    _bP.copy(origin).addScaledVector(dir, cap);
    deps.lazyEffects().spawnBeam(start, _bP, 0x8F_DC_FF, 0.12);
    zapBuzz(deps.lazyEffects(), water.dome);
    return;
  }
  deps.lazyEffects().spawnBeam(start, origin.clone().addScaledVector(dir, LG_RANGE), 0x8F_DC_FF, 0.12);
}

// Shocklance zap, observer side: three colored rods fanning the honest
// stop (terrain march like the shooter's own trace) + the layered arc
// burst only when it lands - same "air shots stay invisible" rule.
const LANCE_STRAND_COLORS = [0xA0_50_FF, 0x40_70_FF, 0xFF_C0_50] as const;
const _lanceUp = new THREE.Vector3();
const _lanceSide = new THREE.Vector3();
const _lanceTip = new THREE.Vector3();
export function paintLanceBolt(deps: NetCtx['deps'], origin: THREE.Vector3, dir: THREE.Vector3): void {
  const terr = deps.lazyTerrain();
  let d = LANCE_RANGE;
  for (let m = 1.5; m <= LANCE_RANGE; m += 1.5) {
    _bP.copy(origin).addScaledVector(dir, m);
    if (_bP.y < terr.getHeight(_bP.x, _bP.z)) { d = m; break; }
  }
  _bP.copy(origin).addScaledVector(dir, d);
  // Fan the strand tips around the contact - same storm read as the
  // shooter's triple-beam, at rod-Flash cost.
  _lanceUp.set(0, 1, 0);
  if (Math.abs(dir.y) > 0.7) {_lanceUp.set(1, 0, 0);}
  _lanceSide.crossVectors(dir, _lanceUp).normalize();
  _lanceUp.crossVectors(_lanceSide, dir).normalize();
  for (let i = 0; i < LANCE_STRAND_COLORS.length; i += 1) {
    const fan = i - 1; // -1, 0, +1
    // On a whiff each strand bleeds out at a different depth (0.62/0.78/
    // 0.94 of the stop) - ragged along the SAME tight line: the stagger
    // sells dissipation without the fan reading as a scattergun.
    const reach = d < LANCE_RANGE ? d : d * (0.62 + i * 0.16);
    _lanceTip.copy(origin).addScaledVector(dir, reach)
      .addScaledVector(_lanceSide, fan * 0.4)
      .addScaledVector(_lanceUp, fan * 0.18);
    deps.lazyEffects().spawnBeam(origin, _lanceTip, LANCE_STRAND_COLORS[i]!);
  }
  deps.world.explosions.push(new Explosion(
    // Landed: center on the true contact. Whiff: pop at the farthest
    // strand's end - the charge's last reach before it crackles out.
    deps.lazyScene(), d < LANCE_RANGE ? _bP : _lanceTip, true, 0, terr,
    (d < LANCE_RANGE ? 5.5 : 2.4) / EXPLOSION_VFX_RADIUS,
    d < LANCE_RANGE ? 0xB0_60_FF : 0x90_50_FF, 'arc',
  ));
}

// Melee swings carry a fake velocity (it's a swing marker, not a shell)
// - painting the generic projectile would fly a rocket out of a fist.
export function meleeFlash(deps: NetDeps, origin: THREE.Vector3, dirV: THREE.Vector3): void {
  const hit = origin.clone().addScaledVector(dirV.normalize(), MELEE_RANGE * 0.7);
  deps.world.explosions.push(new Explosion(
    deps.lazyScene(), hit, true, 0, deps.lazyTerrain(),
    (getWeaponStats(WeaponType.Melee).aoeRadius * 0.7) / EXPLOSION_VFX_RADIUS, 0xAA_DD_FF, 'punch',
  ));
  // Enemy swings get the slash arc too - the streak is what makes a
  // punch readable at range (there's no arm animation to read).
  swingSwipe(deps.lazyScene(), origin, dirV);
}

type Pos3 = { x: number; y: number; z: number };

/** ghostBodyPop repaint - identical for remote replicas and MY shell:
 *  a body-hit shell suppressed its predicted blast, so the wire owns
 *  the real detonation and paints it at the stamped contact point. */
export function ghostBodyBlast(deps: NetDeps, p: Projectile, position: Pos3): void {
  const at = new THREE.Vector3(position.x, position.y, position.z);
  if (p.config.noExplosion) {
    // noExplosion shells never painted a dome to suppress - the wire
    // point owes the same kinetic pop their contact path draws.
    kineticHitFx(deps, p, at);
    return;
  }
  deps.world.explosions.push(new Explosion(
    deps.lazyScene(), at, true, p.age, deps.lazyTerrain(),
    p.explosionRadius / EXPLOSION_VFX_RADIUS, p.config.damageColor, p.config.vfx));
  // blastFx records every other blast here - without it the wire
  // knockback echo finds no blast and warns + paints a phantom boom.
  deps.explosionTracker.addExplosion(at, p.force, p.shooterId ?? deps.lazyNetworkManager().getLocalPlayerId());
}
