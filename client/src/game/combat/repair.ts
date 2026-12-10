import * as THREE from 'three';

import { LightningBeam } from '../../effects/lightningBeam.js';
import { lgMuzzleAnchor } from '../lgAnchor.js';
import { REPAIR_RANGE, REPAIR_HEAL_PER_TICK, WeaponType } from '../../../../shared/weapons.js';
import { segSolidHit } from '../../../../shared/solidWorld.js';
import { Projectile } from '../../projectiles/Projectile.js';
import type { CombatDeps } from '../combat.js';
import type { FireEvent } from '../../entities/Player.js';
import type { Item } from '../deployables.js';

// Repair tool - the technician's sidearm. A short green beam that heals
// a friendly deployable per tick, overflow banking as armor (see
// REPAIR_* in shared/weapons). Same honest-hitscan shape as the LG:
// eye ray → terrain/solid clip → padded sphere pick on the item body.
// The heal claim carries only the item's wire id - the server re-derives
// range, LOS, team, heal amount, and pacing itself.
//
// Latch + bend contract is the heal beam's: once welded, the item holds
// at the wider REPAIR_HOLD_* pair until a wider miss (edge-hovering
// can't flicker the weld - server's repairLatch mirrors the same item),
// and the beam leaves the muzzle along the aim line then arcs onto the
// item body (quadratic bezier control at the ray's honest contact).

const _o = new THREE.Vector3();     // eye - the honest ray origin
const _d = new THREE.Vector3();
const _p = new THREE.Vector3();     // terrain march point
const _muzzle = new THREE.Vector3();

interface RepairState {
  beam: LightningBeam | null;
  lastFire: number;
  beamTo: THREE.Vector3;
  bend: THREE.Vector3;
  latched: boolean;
  latchItem: Item | null;
}

function repairTrace(deps: CombatDeps, cam: THREE.Camera, onlyItem?: Item): { hitT: number; item: Item | null } {
  _o.copy(cam.position);
  cam.getWorldDirection(_d);

  // Terrain: march the ray in 0.75m steps until it goes under the heightmap
  let hitT = REPAIR_RANGE;
  for (let d = 0.75; d <= REPAIR_RANGE; d += 0.75) {
    _p.copy(_o).addScaledVector(_d, d);
    if (_p.y < deps.lazyTerrain().getHeight(_p.x, _p.z)) { hitT = d; break; }
  }

  // Walls stop the weld - same rule as the LG (a beam through a base
  // would heal things the shooter can't see, and the server rejects it).
  if (Projectile.solidColliders.length > 0) {
    _p.copy(_o).addScaledVector(_d, hitT);
    const sh = segSolidHit(_o, _p, Projectile.solidColliders, undefined, deps.world.localTeam);
    if (sh) {hitT *= sh.t;}
  }

  const hit = deps.lazyDeployables?.().repairHit(_o, _d, hitT, onlyItem) ?? null;
  return { hitT: hit ? hit.t : hitT, item: hit?.item ?? null };
}

export function createRepair(deps: CombatDeps) {
  const st: RepairState = { beam: null, lastFire: 0, beamTo: new THREE.Vector3(), bend: new THREE.Vector3(), latched: false, latchItem: null };

  function muzzle(cam: THREE.Camera): void {
    // Same third-person rule as the LG: hidden viewmodel ≠ a muzzle - 
    // anchor the weld at the body model's barrel tip.
    const player = deps.lazyPlayer();
    if (player.thirdPerson && player.muzzleWorld(_muzzle)) {return;}
    if (!deps.lazyViewModel()?.muzzleAnchorWorld(WeaponType.Repair, cam, _muzzle)) {
      lgMuzzleAnchor(cam, _muzzle);
    }
  }

  /** Hysteresis trace - the heal beam's latch shape: a latched item
   *  re-tests at the wider HOLD pad/cone; only a wider miss drops it
   *  and runs a fresh acquire scan (which may re-latch anything). */
  function traceWeld(cam: THREE.Camera): { hitT: number; item: Item | null } {
    if (st.latchItem && !st.latchItem.dead) {
      const hold = repairTrace(deps, cam, st.latchItem);
      if (hold.item === st.latchItem) {return hold;}
      st.latchItem = null;
    } else {
      st.latchItem = null;
    }
    const res = repairTrace(deps, cam);
    if (res.item) {st.latchItem = res.item;}
    return res;
  }

  /** Aim-line control point for the mercy curve - where the honest ray
   *  lands without the item snap; the beam arcs from there to the body. */
  function bendPoint(hitT: number): void {
    st.bend.copy(_o).addScaledVector(_d, hitT);
  }

  function aimAt(hit: { hitT: number; item: Item | null }): void {
    if (hit.item) {
      // Cone-assist welds: the beam bends to the ITEM, not the ray point - 
      // tip stops short otherwise and the weld reads as a near-miss.
      st.beamTo.set(hit.item.pos.x, hit.item.pos.y + 0.7, hit.item.pos.z);
      bendPoint(hit.hitT);
    } else {
      st.beamTo.copy(_o).addScaledVector(_d, hit.hitT);
    }
    st.latched = hit.item !== null;
  }

  // One beam tick - heal + claim. The visual weld runs every frame in
  // updateBeamVisual (post-viewModel), same split as the LG.
  function repair(_e: FireEvent): void {
    const cam = deps.lazyCamera();
    if (!st.beam) {
      st.beam = new LightningBeam(deps.lazyScene(), {
        glow: 0x1F_BB_66, core: 0xDC_FF_E8, chain: 0x7D_FF_B8, hit: 0xAA_FF_CC, sparkTop: 0x66_FF_AA,
      });
    }
    st.lastFire = performance.now();
    const hit = traceWeld(cam);
    aimAt(hit);
    if (hit.item) {
      // Predicted heal - the deployHp echo lands the same number; an
      // unreachable claim just snaps back on the next broadcast.
      deps.lazyDeployables?.().healItem(hit.item, REPAIR_HEAL_PER_TICK);
      // No repair claim - the shotFired beam intent already resolves
      // this weld server-side (server picks the same padded-sphere hit).
      deps.lazyDamageNumbers().spawn(hit.item.pos, REPAIR_HEAL_PER_TICK, '#7dffb8', cam);
      deps.lazyHealthBarSystem().showRepair(hit.item);
    }
    muzzle(cam);
    st.beam.fire(_muzzle, st.beamTo, cam.position, hit.item === null ? 0 : 3, null, hit.item ? st.bend : null);
  }

  // Per-frame beam refresh - re-trace so the tip tracks the item (a
  // drone on the move) instead of staling between 100ms ticks.
  function updateBeamVisual(): void {
    if (!st.beam || st.lastFire <= 0) {return;}
    const cam = deps.lazyCamera();
    muzzle(cam);
    if (performance.now() - st.lastFire > 90) {
      // Released: the bolt is fading - weld it like the LG or the muzzle
      // end freezes mid-air while the viewmodel/camera moves on.
      if (st.beam.visible) {st.beam.weld(_muzzle, st.beamTo, cam.position, null, st.latched ? st.bend : null);}
      return;
    }
    const hit = traceWeld(cam);
    aimAt(hit);
    st.beam.fire(_muzzle, st.beamTo, cam.position, hit.item === null ? 0 : 3, null, hit.item ? st.bend : null);
  }

  // Beam fades ~90ms after the last tick - driven from updateProjectiles.
  function tickBeam(dt: number): void {
    if (!st.beam) {return;}
    st.beam.update(dt);
    if (st.lastFire > 0 && performance.now() - st.lastFire > 90) {st.lastFire = 0;}
  }

  return { repair, updateBeamVisual, tickBeam };
}
