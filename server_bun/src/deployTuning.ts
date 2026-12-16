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
// Pin tolerance - blast knockback (the counterplay) carries a body well
// past this; the band only absorbs report jitter while frozen.
export const INV_PIN_TOL2 = 1.5 * 1.5;
// Grace before the pin-forfeiture check arms: the client freeze needs a
// wire round-trip to land, and an honest body keeps sliding meanwhile -
// at ski speed even 50ms of transit drifts past the 1.5m pin tolerance,
// so without the grace every fast pass broke the channel before it
// started (the 2026-12-16 'never catches' live report - sim pins pass
// because their latency is zero). Blast counterplay is unaffected: a
// shove during the grace still reads as distance once it arms.
export const INV_GRACE_MS = 400;
// Step-on vertical band measured at the FEET, not the eye-position wire
// coordinates: a medium standing on the low deck has its eye ~2.45m above
// the station origin, outside the old 2.2m 3D trigger sphere even when
// perfectly centered. The band is generous enough for the deck lip and
// shallow terrain, tight enough that flying overhead doesn't count.
// Both measured against the plate TOP. MIN is the magnet reach, not a step-up measure: real terrain dips
// around the seat point, so a walk-up body's feet commonly sit 0.3-0.9m
// BELOW the plate base - the 2026-12-16 live scan log showed a body
// parked at planar 1.9 inside the ring rejected forever on dy(-0.77),
// the never-fires root cause at last. The kiosk pull-in lifts you onto
// the plate by design (the pin is the plate top), so a deep reach is
// free; the floor only keeps a deck on a tower from grabbing bodies in
// the canyon underneath. MAX stays tight: flying overhead is not a
// step-on.
export const INV_STEP_MIN_DY = -1.75;
export const INV_STEP_MAX_DY = 1.45;
