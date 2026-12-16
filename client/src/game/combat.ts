// Combat pipeline: weapon fire -> projectile spawn -> per-frame update ->
// impact handling (effects, AOE force, hit scoring, server/demo notifications).
// All shared game state arrives via CombatDeps (getters for late-init objects).

import type * as THREE from 'three';
import type { CombatDeps, CombatCtx } from './combat/types.js';
import type { Targetable } from '../entities/balls.js';
import { createFire, fadeChambered } from './combat/fire.js';
import type { WeaponDef } from '../weapons.js';
import type { FireEvent } from '../entities/Player.js';
import { createBlastForce } from './blastForce.js';
import { createLightning } from './combat/lightning.js';
import { createShocklance } from './combat/shocklance.js';
import { createRepair } from './combat/repair.js';
import { createHealBeam } from './combat/healbeam.js';
import { hitTargetLocal, onTargetDestroyed } from './combat/impact.js';
import { detonateManual as detonateManualImpl, processProjectileExplosion, slam, updateProjectiles } from './combat/projectiles.js';
import { WeaponType } from '../../../shared/weapons.js';
import { classCanFire } from '../../../shared/botClasses.js';
import { volatileVisualsSeated } from './net/resync.js';


export type { CombatDeps, CombatCtx, FireArgs, ExplosionArgs } from './combat/types.js';
// impact.ts reached in for the shared explosion pipeline - keep the old
// import path alive so the re-point is one line here, not churn there.
export { processProjectileExplosion, detonateManual } from './combat/projectiles.js';

export function createCombat(deps: CombatDeps) {

  // Push/pull force on player/creatures/nuggets/remotes + splash damage -
  // game/blastForce.ts. Built first: fire + lightning hooks take it.
  const blast = createBlastForce(deps, { onTargetDestroyed: (t, impulse, wt): void => onTargetDestroyed(c, t, impulse, wt) });
  const { applyExplosionForce, applyForceToRemotes, predictLocalShove, applyForceToPrey } = blast;

  // Trigger dispatch lives in combat/fire.ts - it fires whatever the
  // WeaponDef says (kick + projectile or pellet fan). 'beam' kinds route to
  // the lightning module, which owns its own tick/raycast loop.
  const fire = createFire(deps, { onTargetDestroyed: (t, impulse, wt): void => onTargetDestroyed(c, t, impulse, wt), applyForceToRemotes });
  const { onBelt } = fire;

  // Lightning gun (hitscan tick + beam visual + chain fork) lives in
  // combat/lightning.ts - hooks reach back into this module's shared blast
  // path so lgPop runs the identical explosion pipeline.
  const lg = createLightning(deps, {
    processExplosion: (a): void => processProjectileExplosion(c, a),
    onTargetDestroyed: (t, impulse, wt): void => onTargetDestroyed(c, t, impulse, wt),
    applyForceToRemotes,
  });
  const { lightning, updateBeamVisual } = lg;

  // Shocklance - melee-key pull-out zap (combat/shocklance.ts). Same
  // honest ray + beam fade, one shot per cycle, plasma palette.
  const lance = createShocklance(deps, {
    processExplosion: (a): void => processProjectileExplosion(c, a),
    onTargetDestroyed: (t, impulse, wt): void => onTargetDestroyed(c, t, impulse, wt),
    applyForceToRemotes,
  });

  // Repair tool - the technician's hold-out beam (combat/repair.ts).
  // Shares the LG's beam machinery, tinted weld-green.
  const rep = createRepair(deps);

  // Heal beam - the medic's pocket beam (combat/healbeam.ts). Same
  // honest ray as the LG, clinical cyan; heals the teammate it pins.
  const hb = createHealBeam(deps);

  const c: CombatCtx = {
    deps,
    applyExplosionForce,
    predictLocalShove,
    applyForceToPrey,
    lg: { tickBeam: (dt: number): void => { lg.tickBeam(dt); rep.tickBeam(dt); lance.tickBeam(dt); hb.tickBeam(dt); } },
    // Chaingun ramp state: targetId → last hit time + chain count.
    chainRamp: new Map(),
    processExplosion: (a): void => processProjectileExplosion(c, a),
  };


  return {
    onWeaponFire: (def: WeaponDef, e: FireEvent): void => {
      // Wake-rebase unseat window: the backlog is still draining and the
      // gameState seat hasn't landed - the client's own alive/dead truth
      // is provably incoherent in this window (field evidence: isDead
      // client=false server=true edge, shots rejected 'shooter dead' at
      // 721ms ping). A pull here either ghosts a shell into a world that
      // is about to be re-seated or spam-rejects server-side. Refuse -
      // the window is ~1s and ends at the seat.
      if (!volatileVisualsSeated()) {return;}
      // Class lock is the server's law, not just a loadout-menu filter -
      // any route that shouldered a gated weapon past the menu (gunlab,
      // stale persisted slot, sidearm) must refuse here too, or every
      // spawn + blast claim spam-rejects for the rest of the life.
      if (!deps.lazyPlayer().armory.kitLocked && !classCanFire(deps.lazyPlayer().appliedClass, def.weaponType)) {return;}
      // Hitscan kinds leave no projectile for observers - tell the server
      // so it can relay a cosmetic playerShot (muzzle audio/visual).
      if (def.kind === 'fan' || def.kind === 'beam') {
        deps.lazyNetworkManager()?.sendShotFired({
          weaponType: def.weaponType, dir: { x: e.dir.x, y: e.dir.y, z: e.dir.z },
          // The eye point the beam left from - the server uses the claim's
          // own origin (bounded to honest reach) instead of estimating.
          pos: { x: e.origin.x, y: e.origin.y, z: e.origin.z },
        });
      }
      if (def.kind === 'beam' || def.kind === 'fan') {fadeChambered(deps, def.weaponType);} // chambered: any pull fades the last shell
      if (def.kind === 'beam') {
        if (def.weaponType === WeaponType.Repair) {rep.repair(e);}
        else if (def.weaponType === WeaponType.Shocklance) {lance.lance(e);}
        else if (def.weaponType === WeaponType.HealBeam) {hb.heal(e);}
        else {lightning(e);}
      }
      else {fire.fireWeapon(def, e);}
    },
    // Belt/melee are attack intents too - same unseat refusal as the
    // trigger above, or a mid-drain swing/throw spam-rejects identically.
    onBelt: (...args: Parameters<typeof onBelt>): void => { if (volatileVisualsSeated()) {onBelt(...args);} },
    onMelee: (...args: Parameters<typeof fire.onMelee>): void => { if (volatileVisualsSeated()) {fire.onMelee(...args);} },
    onLightning: lightning,
    slam: (pos: THREE.Vector3, impactSpeed: number): void => slam(c, pos, impactSpeed),
    detonateManual: (wt: number): void => detonateManualImpl(c, wt),
    updateProjectiles: (dt: number, rawDt?: number): void => updateProjectiles(c, dt, rawDt),
    updateBeamVisual: (): void => { updateBeamVisual(); rep.updateBeamVisual(); hb.updateBeamVisual(); },
    hitTargetLocal: (t: Targetable, dmg: number, attackerId?: string): boolean => hitTargetLocal(c, t, dmg, attackerId),
  };
}
