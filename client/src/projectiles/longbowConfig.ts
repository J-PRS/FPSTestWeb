import * as THREE from 'three';

import { KNOCKBACK_MULTIPLIER } from '../core/config.js';
import { WEAPONS } from '../../../shared/weapons.js';

import type { ProjectileConfig } from './types.js';

// Longbow - the powered war bow's heavy arrow. Kinetic kill only: no
// blast dome, ever - the arrow IS the damage. Visually a thin bright
// tracer-streak: at 60-160 m/s the eye needs the line, not the shaft.
// The charge scales speed and damage server-side; the client shell is
// the same hull either way, so nothing here knows the draw.
export const LONGBOW_CONFIG: ProjectileConfig = {
  name: 'longbow',
  displayName: 'Longbow',
  weaponType: 50,
  speed: WEAPONS[50].speed,
  gravity: WEAPONS[50].gravity,
  explosionRadius: 0, // kinetic only - contact is a puncture, not a pop
  force: WEAPONS[50].knockbackForce,
  forceMode: 'push',
  bodyRadius: WEAPONS[50].bodyRadius,
  meshRampIn: false,
  meshFadeDelay: 0.05,
  meshFadeIn: 0.05,
  hitMin: WEAPONS[50].hitMin,
  hitMax: WEAPONS[50].hitMax,
  hitGrow: WEAPONS[50].hitGrow,
  forceMultiplier: KNOCKBACK_MULTIPLIER,
  aoeDamage: WEAPONS[50].aoeDamage,
  aoeRadius: WEAPONS[50].aoeRadius,
  vfx: 'kinetic',
  damageColor: '#ddeeff',
  // Thin cold tracer - a drawn bowshot reads as a line of light, sparse
  // embers behind it. Low charge lobs read dimmer only by being slower.
  ribbonTrail: true,
  ribbonLanes: 1,
  ribbonWidth: 0.09,
  ribbonLife: 0.28,
  ribbonColor: 0xCC_EE_FF,
  trailColors: [
    new THREE.Color(0.85, 0.95, 1),
    new THREE.Color(0.6, 0.8, 1),
    new THREE.Color(0.35, 0.5, 0.8),
    new THREE.Color(0.2, 0.3, 0.5),
    new THREE.Color(0.1, 0.15, 0.3),
  ],
  trailParticlesPerUnit: 1.5,
  trailLifeMin: 0.08,
  trailLifeMax: 0.22,
  trailSpread: 0.12,
  trailForwardSpread: 0.15,
  trailParticleGravity: 0.3,
  trailOpacity: 0.75,
  trailBaseSize: 0.06,
  trailSizeRange: 0.1,
  trailScaleMin: 0.5,
  trailScaleMax: 1.2,
  trailRampIn: 0.02,
  // Small bright dart - the shaft itself barely reads at speed; the
  // glow point is what the eye tracks.
  meshColor: 0xE8_F4_FF,
  meshType: 'ball',
  glowShell: true,
  glowColor: 0xAA_DD_FF,
  glowOpacity: 0.6,
  glowScale: 1.4,
  terrainOffset: WEAPONS[50].hitMin,
  needsServerTracking: true,
  maxLifetime: WEAPONS[50].maxLifetime,
  trailMeshType: 'sphere',
};
