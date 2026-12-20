import { WEAPONS } from '../../../shared/weapons.js';
import { ACCURACY_MAX, ACCURACY_NORMALIZATION } from '../core/config.js';
export type { ProjectileConfig } from './types.js';
export { Projectile } from './Projectile.js';
export { BOLT_CONFIG } from './boltConfig.js';
export { DISC_CONFIG, BELT_DISC_CONFIG, BELT_DISC_PUSH_CONFIG } from './discConfig.js';
export { GRENADE_CONFIG } from './grenadeConfig.js';
export { CHAINGUN_CONFIG } from './chaingunConfig.js';
export { AUTOCANNON_CONFIG } from './autocannonConfig.js';
export { MORTAR_CONFIG, HOWITZER_CONFIG } from './mortarConfig.js';
export { GL_CONFIG } from './glConfig.js';
export { FLAK_CONFIG } from './flakConfig.js';
export { PLASMA_CONFIG } from './plasmaConfig.js';
export { PLASMAGUN_CONFIG } from './plasmagunConfig.js';
export { SPRINKLER_CONFIG } from './sprinklerConfig.js';
export { REMOTE_RAILGUN_CONFIG } from './remotergunConfig.js';
export { RAILGUN_CONFIG } from './railgunConfig.js';
export { LIGHTNING_CONFIG } from './lightningConfig.js';
export { SHOTGUN_CONFIG } from './shotgunConfig.js';
export { CANNON_CONFIG } from './cannonConfig.js';
export { RKT_CONFIG } from './rocketLauncherConfig.js';
export { PISTOL_CONFIG } from './pistolConfig.js';
export { REVOLVER_CONFIG } from './revolverConfig.js';
export { BLASTER_CONFIG } from './blasterConfig.js';
export { STICKY_CONFIG, BELT_STICKY_CONFIG } from './stickyConfig.js';
export { HORNET_CONFIG } from './hornetConfig.js';
export { CLUSTER_CONFIG, BOMBLET_CONFIG, JAVELIN_CONFIG, IMPACT_CONFIG, HOOK_CONFIG, CHAIN_CONFIG } from './beltConfigs.js';
export { ARMORNADE_CONFIG } from './armornadeConfig.js';
export { MRV_CONFIG, MRV_BOMBLET_CONFIG } from './mrvConfig.js';
export { PROXY_CONFIG } from './proxyConfig.js';
export { SATCHEL_CONFIG } from './satchelConfig.js';
export { HEALNADE_CONFIG } from './healnadeConfig.js';
export { CONC_CONFIG } from './concConfig.js';
export { EMP_CONFIG } from './empConfig.js';
export { SMOKE_CONFIG } from './smokeConfig.js';
export { BOMBARD_CONFIG } from './bombardConfig.js';
export { STONE_CONFIG } from './stoneConfig.js';
export { GONNE_CONFIG } from './gonneConfig.js';
export { BASILISK_CONFIG } from './basiliskConfig.js';
export { ROCKET_CONFIG } from './rocketConfig.js';
export { FAST_DISC_CONFIG } from './fastDiscConfig.js';
export { REPAIR_CONFIG } from './repairConfig.js';
export { SHOCKLANCE_CONFIG } from './shocklanceConfig.js';
export { HEALBEAM_CONFIG } from './healbeamConfig.js';




export { WEAPON_CONFIGS, getProjectileConfig, getProjectileConfigByName } from './configLookup.js';

/** Unified accuracy formula: 1-10 scale, direct hits = max */
export function computeAccuracy(accRaw: number, directHit: boolean): number {
  let acc = 1 + (ACCURACY_MAX - 1) * Math.max(0, 1 - accRaw / ACCURACY_NORMALIZATION);
  if (directHit) {acc = ACCURACY_MAX;}
  return acc;
}

/** Hidden refire multiplier on shot score: slow deliberate weapons earn
 *  their number per trigger pull, spam cadence pays for it (plasma's
 *  ~0.1s interval ≈ ×0.1). Floor keeps the fastest weapons scoring. */
export function shotScore(acc: number, dist: number, air: number, weaponType: number): number {
  const interval = WEAPONS[weaponType]?.fireInterval ?? 1;
  return Math.round(acc * dist * air * Math.max(0.1, interval));
}
