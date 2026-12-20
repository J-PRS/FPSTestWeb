// Every player.on* hook assignment - combat routes and the FX/sfx side
// effects for movement skills. Kept out of main.ts so the composition root
// reads as construction order, not a wall of lambdas.
import * as THREE from 'three';
import type { Player } from '../entities/Player.js';
import { BLINK_TIME } from '../entities/player/skills.js';
import { weaponDef } from '../weapons.js';
import { getWeaponStats, magReloadS } from '../../../shared/weapons.js';
import type { createCombat } from './combat.js';
import type { EffectsManager } from '../effects/effects.js';
import type { ViewModel } from '../entities/ViewModel.js';
import type { SpeedLines } from '../effects/speedLines.js';
import { Implosion } from '../effects/implosion.js';
import { Explosion } from '../effects/explosion.js';
import { EXPLOSION_VFX_RADIUS } from '../core/config.js';
import type { WorldState } from './worldState.js';
import type { Terrain } from '../world/terrain.js';
import * as sfx from '../core/sfx.js';
import { screenShake } from '../effects/screenShake.js';
import { edgeFeel } from '../effects/edgeFeel.js';

const _blinkDir = new THREE.Vector3(); // scratch for the blink FX handler

export interface PlayerHookCtx {
  player: Player;
  combat: ReturnType<typeof createCombat>;
  effects: EffectsManager;
  viewModel: ViewModel | undefined;
  speedLines: SpeedLines;
  world: WorldState;
  scene: THREE.Scene;
  terrain: Terrain;
  /** Held-weapon wire edge (roster `weapon`) - remotes draw the real
   *  gun instead of the stock prop. */
  sendHeld: (wt: number) => void;
  sendReload: (wt: number) => void;
  sendBowDraw: (wt: number) => void;
}

export function wirePlayerHooks(c: PlayerHookCtx): void {
  const { player, combat, effects, viewModel, speedLines, world, scene, terrain } = c;
  player.onWeaponFire = combat.onWeaponFire;
  player.onBowDraw = (wid): void => { c.sendBowDraw(weaponDef(wid).weaponType); };
  player.onBelt = combat.onBelt;
  // Magazine reload: this hook is the wire intent + the lower/raise dip
  // timed so the gun comes back exactly when the mag is ready. cycling=false
  // is a manual-det-only press - send it, but do not fake a mag cycle.
  player.onReload = (wt, cycling = true): void => {
    c.sendReload(wt);
    if (cycling) {viewModel?.startReload(magReloadS(wt));}
    // Manual-det rows: the press is the trigger pull - own live charges
    // pop NOW (LAN zero-ping pillar), the server's blast confirms.
    if (getWeaponStats(wt)?.manualDet === true) {combat.detonateManual(wt);}
  };
  player.onWarpThrow = (pos, vel): void => {
    effects.spawnImpact(pos, player.vel);
    // The hurl itself: streaks along the throw vector so the 45m/s
    // launch reads as a cast, not a dropped pebble.
    _blinkDir.copy(vel);
    if (_blinkDir.lengthSq() > 1e-4) {
      _blinkDir.normalize().multiplyScalar(8).add(pos);
      speedLines.surge(player.pos, _blinkDir, 0x44_FF_CC, 14);
    }
    speedLines.burst();
    edgeFeel.add(0.5);
    sfx.warpThrow();
  };
  player.onWarpFizzle = (pos): void => {
    // Half-scale implosion - same "space collapses" language as the
    // warp departure, sized down for an unclaimed anchor.
    world.implosions.push(new Implosion(scene, pos, 0, terrain));
    edgeFeel.add(0.25);
  };
  player.onWarpTick = (pos): void => effects.spawnWarpTrail(pos); // spark trail ON the beacon
  player.onWarp = (from, to): void => {
  // Warp sell, in three beats:
  //  1. DEPARTURE implosion - the space you vacated caves inward (the
  //     collapse reads as "torn out of the world", not "moved").
  //  2. CONDUIT beam + dense streak corridor along the path - the eye
  //     needs to see WHERE you went or the teleport reads as a cut.
  //  3. ARRIVAL discharge - a real blast at the landing anchor; it owns
  //     the bigger share of the FX budget.
  world.implosions.push(new Implosion(scene, from, 0, terrain));
  effects.spawnBeam(from, to, 0x44_FF_CC);
  speedLines.surge(from, to, 0x44_FF_CC, 22);
  world.explosions.push(new Explosion(
    scene, to, true, 0, terrain, 5.5 / EXPLOSION_VFX_RADIUS, 0x55_FF_AA, 'punch',
  ));
  effects.spawnBounce(to, player.vel);
  effects.spawnJetpack(to); // extra sparks at the landing anchor
  screenShake.blast(to, 5.5, player.pos);
  screenShake.add(0.3);
  edgeFeel.add(1); // headline teleport - the biggest edge beat in the kit
  sfx.warpJump(to);
  };
  player.onMelee = combat.onMelee;
  player.onWeaponSwitch = (i): void => {
    const wt = weaponDef(i).weaponType;
    viewModel?.switchWeapon(wt);
    // Chambered-spear prop follows the chamber's truth, not the swap:
    // respawn cleared loadedShell (dead shell dies with the body), so a
    // stale prop can't ride the new life's launcher; swap-back re-shows.
    viewModel?.setLoadedSpear(player.loadedShell !== undefined, player.loadedShell);
    sfx.equip();
    c.sendHeld(wt);
  };
  player.onJump = (pos): void => { effects.spawnJumpDust(pos); sfx.jump(); };
  player.onLand = (impactSpeed): void => {
    sfx.land(impactSpeed);
    // Hard arrivals kick real dirt - remotes already get spawnSlamDust off
    // the landed wire, the local body deserves the same read. Normal hops
    // stay clean: the ring only earns its keep past the T1 floor (~20).
    if (impactSpeed > 20) {
      effects.spawnSlamDust(player.pos, impactSpeed);
      screenShake.add(Math.min(0.3, impactSpeed / 250));
      edgeFeel.add(Math.min(0.5, impactSpeed / 200));
    }
  };
  player.onJetpack = (pos): void => effects.spawnJetpack(pos);
  player.onSki = (pos, vel): void => effects.spawnSkiDust(pos, vel);
  // Footstep dust - small radius (feet), speed drives the puff size so a
  // sprint kicks visibly more than a stroll. Wider spread while the burn
  // is live: the stream emitter reseeds its spec per call, so the radius
  // follows sprintBurning for free.
  player.onFootDust = (pos, vel): void => effects.spawnMoveDust(pos, vel, Math.hypot(vel.x, vel.z), player.skills.sprintBurning ? 0.95 : 0.5, true);
  // Sprint burn edges. Engage gets the juggernaut flare; release is just
  // a settling puff - the channel cuts often enough (key taps, dry tank,
  // every hop landing) that a full whoosh on the way out would spam.
  // Hop-landings re-engage the motor ~every jump, so the flare itself is
  // debounced; the dust kick on release is cheap enough to stay live.
  let sprintFlareAt = 0;
  player.onSprint = (on): void => {
    if (!on) {
      effects.spawnMoveDust(player.pos, player.vel, Math.hypot(player.vel.x, player.vel.z) * 0.5, 0.7, false);
      return;
    }
    const now = performance.now();
    if (now - sprintFlareAt < 700) {return;}
    sprintFlareAt = now;
    effects.spawnJumpDust(player.pos);
    const sp = Math.hypot(player.vel.x, player.vel.z);
    if (sp > 1) {
      _blinkDir.set(player.vel.x / sp * 8, 0, player.vel.z / sp * 8).add(player.pos);
      speedLines.surge(player.pos, _blinkDir, 0xFF_CC_88, 16);
    }
    speedLines.burst();
    screenShake.add(0.15);
    edgeFeel.add(0.5); // juggernaut launch - the channel's headline beat
    sfx.dash();
  };
  player.onBounce = (pos, dir): void => { effects.spawnBounce(pos, dir); speedLines.burst(); sfx.bounce(); };
  player.onBlink = (from, to): void => {
  // Tracer read, not a flashbang: the whole effect is streaks stamped
  // along the path. No beam rod (that's the hitscan flash shape) and no
  // implosion (that's warp's tear - its additive core sits inside the
  // camera at departure and blooms to white). Blink is a phase dash;
  // the streak corridor alone says WHERE you went.
  speedLines.surge(from, to, 0x44_AA_FF, 14);
  // A blocked warp can land on its origin: normalize of a zero vector is NaN.
  _blinkDir.subVectors(to, from);
  if (_blinkDir.lengthSq() > 1e-6) {_blinkDir.normalize();} else {_blinkDir.set(0, 1, 0);}
  effects.spawnBounce(from, _blinkDir);
  // Arrival lands on the blink clock, not the keypress - the pop, spark
  // burst and shake arrive WITH the body. Clones: the hook args and the
  // scratch dir are both reused.
  const arrive = to.clone();
  const arriveDir = _blinkDir.clone();
  window.setTimeout((): void => {
    effects.spawnImpact(arrive, arriveDir);
    effects.spawnBounce(arrive, arriveDir);
    speedLines.burst();
    screenShake.add(0.18);
    screenShake.blast(arrive, 3, player.pos);
    edgeFeel.add(0.7); // arrival lands WITH the body - the punch does too
  }, BLINK_TIME * 1000);
  screenShake.add(0.12);
  edgeFeel.add(0.45); // departure kick
  sfx.blink();
  };
  player.onDash = (pos, dir): void => {
  // White-hot streak line along the dash - reads as a boost, not a redirect
  // (bounce's cyan cone is the redirect cue; dash shares no shape language)
  _blinkDir.copy(dir).multiplyScalar(7).add(pos);
  speedLines.surge(pos, _blinkDir, 0xFF_F2_CC, 10);
  effects.spawnJumpDust(pos);
  edgeFeel.add(0.6);
  sfx.dash();
  };
  player.onSlam = (pos, impactSpeed): void => {
  combat.slam(pos, impactSpeed);
  speedLines.burst();
  effects.spawnJumpDust(pos);
  sfx.slam();
  };}
