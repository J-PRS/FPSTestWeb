import * as THREE from 'three';

import {
  KNOCKBACK_MULTIPLIER,
} from '../core/config.js';
import { WEAPONS, AOE_VFX_SCALE } from '../../../shared/weapons.js';

import type { ProjectileConfig } from './types.js';

// Hornet: the light frame's infiltrator launcher. Small fast arced
// charges that glue on contact and pop 1.5s after attaching - one stick
// is a mosquito bite, the weapon is the victim-grouped chain: shells
// stuck on one victim merge into a single amplified blast. Visually the
// charge reads as a wasp-waisted dart: dark body, hot amber sting-light
// that quickens on the fuse. Smaller and meaner than the sticky bomb -
// this is a knife, not a grenade.
export const HORNET_CONFIG: ProjectileConfig = {
  name: 'hornet',
  displayName: 'Hornet',
  weaponType: 49,
  speed: WEAPONS[49].speed,
  gravity: WEAPONS[49].gravity,
  explosionRadius: WEAPONS[49].aoeRadius * AOE_VFX_SCALE,
  force: WEAPONS[49].knockbackForce,
  forceMode: 'push',
  bodyRadius: WEAPONS[49].bodyRadius,
  hitMin: WEAPONS[49].hitMin,
  hitMax: WEAPONS[49].hitMax,
  hitGrow: WEAPONS[49].hitGrow,
  forceMultiplier: KNOCKBACK_MULTIPLIER,
  aoeDamage: WEAPONS[49].aoeDamage,
  aoeRadius: WEAPONS[49].aoeRadius,
  damageColor: '#ffbb33',
  // Sparse hot embers - the dart is small and fast; a fat trail would
  // out-read the payload. The fuse fizz shares the sticky's spark logic.
  trailColors: [
    new THREE.Color(1, 0.8, 0.35),
    new THREE.Color(1, 0.55, 0.12),
    new THREE.Color(0.9, 0.3, 0.06),
    new THREE.Color(0.45, 0.15, 0.05),
    new THREE.Color(0.2, 0.08, 0.04),
  ],
  trailParticlesPerUnit: 2,
  trailLifeMin: 0.1,
  trailLifeMax: 0.3,
  trailSpread: 0.25,
  trailForwardSpread: 0.2,
  trailParticleGravity: 0.5,
  trailOpacity: 0.8,
  trailBaseSize: 0.08,
  trailSizeRange: 0.16,
  trailScaleMin: 0.5,
  trailScaleMax: 1.4,
  trailRampIn: 0.03,
  ribbonTrail: true,
  ribbonLanes: 1,
  ribbonWidth: 0.14, // a thin sting-line - the dart is the read, not the streak
  ribbonLife: 0.2,
  ribbonColor: 0xFF_AA_22,
  // Near-black dart + hot amber armed-light: smaller shell than the
  // sticky bomb, same "live ordnance" pulse that quickens on the fuse.
  meshColor: 0x2A_24_18,
  meshType: 'ball',
  glowShell: true,
  glowColor: 0xFF_BB_22,
  glowOpacity: 0.7,
  glowScale: 1.3,
  glowPulse: { hz: 2, depth: 0.6, fuseRamp: true },
  meshRampIn: true,
  meshRampInDuration: 0.05,
  meshStartScale: 0.3,
  terrainOffset: WEAPONS[49].hitMin,
  needsServerTracking: true,
  maxLifetime: WEAPONS[49].maxLifetime,
  trailMeshType: 'sphere',
  sticks: true,
};
