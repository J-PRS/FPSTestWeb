/** Deployable tuning aliases: one-line reads of the DEPLOY_ITEMS table
 *  shared by the owner (RoomDeployables) and the per-kind tick logic
 *  (deployTicks) - the leaf position is what keeps their import graph
 *  acyclic. */
import { DEPLOY_ITEMS } from '../../shared/deployItems.ts';

export const TURRET_RANGE = DEPLOY_ITEMS.turret.range!;
export const TURRET_FIRE_INTERVAL = DEPLOY_ITEMS.turret.fireInterval!;
export const TURRET_DAMAGE = DEPLOY_ITEMS.turret.damage!;
export const TURRET_UNFOLD_S = DEPLOY_ITEMS.turret.armS!;
export const MINE_ARM_S = DEPLOY_ITEMS.mine.armS!;
export const MINE_TRIGGER_DIST = DEPLOY_ITEMS.mine.triggerDist!;
export const MINE_BLAST_RADIUS = DEPLOY_ITEMS.mine.blastRadius!;
export const MINE_DAMAGE = DEPLOY_ITEMS.mine.blastDamage!;
export const MINE_KNOCKBACK = DEPLOY_ITEMS.mine.knockback!;
export const DRONE_RANGE = DEPLOY_ITEMS.drone.range!;
export const DRONE_FIRE_INTERVAL = DEPLOY_ITEMS.drone.fireInterval!;
export const DRONE_DAMAGE = DEPLOY_ITEMS.drone.damage!;
export const DRONE_HOVER_UP = DEPLOY_ITEMS.drone.hoverUp!;
export const STATION_RANGE = DEPLOY_ITEMS.station.range!;
export const STATION_HP_RATE = DEPLOY_ITEMS.station.healRate!;
export const STATION_HEAL_CD = DEPLOY_ITEMS.station.fireInterval!;
export const HOPPER_RANGE = DEPLOY_ITEMS.hopper.range!;
export const HOPPER_FIRE_INTERVAL = DEPLOY_ITEMS.hopper.fireInterval!;
export const HOPPER_DAMAGE = DEPLOY_ITEMS.hopper.damage!;
export const HOPPER_BLAST_RADIUS = DEPLOY_ITEMS.hopper.blastRadius!;
export const HOPPER_KNOCKBACK = DEPLOY_ITEMS.hopper.knockback!;
export const HOPPER_BOLT_SPEED = DEPLOY_ITEMS.hopper.projSpeed!;
export const HOPPER_RELAUNCH = DEPLOY_ITEMS.hopper.relaunchRange!;
export const HOPPER_MIN_DWELL = DEPLOY_ITEMS.hopper.minDwell!;
export const HOPPER_HOP_T = DEPLOY_ITEMS.hopper.hopT!;

export const INV_TRIGGER_DIST = DEPLOY_ITEMS.invstation.triggerDist!;
// Channel length - the Tribes root-in-place cost. Long enough to be a
// commitment in a fight, short enough that a safe base visit is a beat.
export const INV_USE_MS = 2500;
// Per-player reuse cooldown after a completed refit - without it a body
// parked on the deck re-tops ammo+belt every channel for free.
export const INV_REUSE_MS = 8000;
// Step-on speed gate: the platform serves bodies stepping onto it, not
// skiers clipping the ring at mach - a fly-through root would read as a
// bug, and the freeze snap at speed is exactly that. 15 m/s admits every
// class's WALK (ground caps: heavy 8, medium 11, light 14 - the 6 m/s gate
// that preceded this outlawed walking itself, so the trigger could never
// fire organically) while still excluding real ski speed.
export const INV_TRIGGER_SPEED2 = 15 * 15;
// Pin tolerance - blast knockback (the counterplay) carries a body well
// past this; the band only absorbs report jitter while frozen.
export const INV_PIN_TOL2 = 1.5 * 1.5;
// Step-on vertical band measured at the FEET, not the eye-position wire
// coordinates: a medium standing on the low deck has its eye ~2.45m above
// the station origin, outside the old 2.2m 3D trigger sphere even when
// perfectly centered. The band is generous enough for the deck lip and
// shallow terrain, tight enough that flying overhead doesn't count.
export const INV_STEP_MIN_DY = -0.6;
export const INV_STEP_MAX_DY = 1.4;
