import * as THREE from 'three';
import { KNOCKBACK_MULTIPLIER } from '../core/config.js';
import { WEAPONS } from '../../../shared/weapons.js';

import type { ProjectileConfig } from './types.js';

// Stone - the belt's pure skillshot: a literal fist-sized rock. No explosive
// payload, no trail tech - the joke IS the rock. Shares the Bombard's
// crumble contract: shatters into shards on any contact instead of a blast
// dome (`crumbles` swaps the dome for debris on the standard impact path).
export const STONE_CONFIG: ProjectileConfig = {
  name: 'stone',
  displayName: 'Stone',
  weaponType: 47,
  speed: WEAPONS[47].speed,
  gravity: WEAPONS[47].gravity,
  explosionRadius: 0, // no blast dome - the rock comes apart as shards
  force: WEAPONS[47].knockbackForce,
  forceMode: 'push',
  bodyRadius: WEAPONS[47].bodyRadius,
  hitMin: WEAPONS[47].hitMin,
  hitMax: WEAPONS[47].hitMax,
  hitGrow: WEAPONS[47].hitGrow,
  forceMultiplier: KNOCKBACK_MULTIPLIER,
  aoeDamage: WEAPONS[47].aoeDamage,
  aoeRadius: WEAPONS[47].aoeRadius,
  crumbles: true,    // the rock bursts into shards instead of a dome
  vfx: 'kinetic',
  damageColor: '#cccccc',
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
  meshColor: 0x5E_5A_50, // dark granite - the vertex speckle shades it per-facet
  meshType: 'rock',
  // Vertex-colored lit stone: the 'rock' mesh carries per-facet value
  // noise in its colors + flat fracture-plane normals - reads as broken
  // granite, not a billiard ball. Mild emissive keeps the silhouette
  // alive in shadow, same contract as the iron shells.
  bodyMaterial: new THREE.MeshPhongMaterial({
    color: 0x5E_5A_50, vertexColors: true,
    specular: 0x22_20_1E, shininess: 8,
    emissive: new THREE.Color(0x5E_5A_50).multiplyScalar(0.08),
  }),
  litMesh: true,
  glowShell: false,
  glowColor: 0x00_00_00,
  glowOpacity: 0,
  terrainOffset: WEAPONS[47].hitMin,
  needsServerTracking: true,
  maxLifetime: WEAPONS[47].maxLifetime,
  trailMeshType: 'sphere',
  bounces: false,
  bounceRestitution: 0,
  bounceFriction: 0,
  maxBounces: 0,
};
