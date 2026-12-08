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

