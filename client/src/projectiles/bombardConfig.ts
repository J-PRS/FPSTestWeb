import { KNOCKBACK_MULTIPLIER } from '../core/config.js';
import { WEAPONS } from '../../../shared/weapons.js';

import type { ProjectileConfig } from './types.js';

// Bombard - the heavy's siege slug. Same "giant iron ball" read as the
// cannon but bigger, and it NEVER detonates: the ball crumbles into rock
// shards on contact. The crumble runs the STANDARD 2m splash sphere
// (client-predicted, server-authoritative) but presents the shard burst
// instead of a blast dome - `crumbles` swaps the dome for debris on the
// normal explosion path.
export const BOMBARD_CONFIG: ProjectileConfig = {
  name: 'bombard',
  displayName: 'Bombard',
  weaponType: 35,
  speed: WEAPONS[35].speed,
  gravity: WEAPONS[35].gravity,
  explosionRadius: 0, // no blast dome - the ball comes apart as shards
  force: WEAPONS[35].knockbackForce,
  forceMode: 'push',
  bodyRadius: WEAPONS[35].bodyRadius,
  meshRampIn: false, // honest pop-in - same call as gonne, no scale swell on the siege slug
  meshFadeDelay: 0.05,
  meshFadeIn: 0.05,
  hitMin: WEAPONS[35].hitMin,
  hitMax: WEAPONS[35].hitMax,
  hitGrow: WEAPONS[35].hitGrow,
  forceMultiplier: KNOCKBACK_MULTIPLIER,
  aoeDamage: WEAPONS[35].aoeDamage,
  aoeRadius: WEAPONS[35].aoeRadius,
  crumbles: true,    // the ball bursts into rock shards instead of a dome
  wakeEmbers: true,   // see the proxy grow - the collider read IS the weapon skill
  vfx: 'kinetic',
  damageColor: '#ffcc88',
  // No trail - same contract as the cannonball: the joke IS the giant ball.
  ribbonTrail: false,
  trailColors: [],
  trailParticlesPerUnit: 0,
  trailLifeMin: 0,
  trailLifeMax: 0,
  trailSpread: 0,
  trailForwardSpread: 0,
  trailParticleGravity: 0,
  trailOpacity: 0,
  trailBaseSize: 0,
  trailSizeRange: 0,
  trailScaleMin: 0,
  trailScaleMax: 0,
  trailRampIn: 0,
  meshColor: 0x1D_1F_24, // near-black iron - reads heavier than the cannon's dark ball
  meshType: 'ball',
  litMesh: true,
  glowShell: false,
  glowColor: 0x00_00_00,
  glowOpacity: 0,
  terrainOffset: WEAPONS[35].hitMin,
  needsServerTracking: true,
  maxLifetime: WEAPONS[35].maxLifetime,
  trailMeshType: 'sphere',
  bounces: WEAPONS[35].terrainBounce === true,
  bounceSfx: 'hg_clang', // iron ball thunk on the single skip
  bounceRestitution: WEAPONS[35].bounceRestitution,
  bounceFriction: WEAPONS[35].bounceFriction,
  maxBounces: WEAPONS[35].maxBounces,
};
