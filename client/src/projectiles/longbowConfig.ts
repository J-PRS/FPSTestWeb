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
  noExplosion: true, // gates the impact path itself - without this the arrow walked the full blast lane (dome, ring, bogus AOE claim)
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
  ribbonLanes: 2,
  ribbonCoreColor: 0x66_AA_FF, // ice-blue heart inside the white-cold body band
  ribbonWidth: 0.35,
  ribbonNoLod: true, // same class as autocannon: at 160m/s the streak IS the read - lod compression fades it to nothing within a second of flight
  ribbonKeepWidth: true, // the killer: billboard ribbons crush width by sin(view angle) and your own arrow flies straight down your sightline - sin 0 zeroed every width bump. Kinetic tracers keep full width at any angle. // full-draw streak - the width scale-by-draw means only committed shots pay this presence
  ribbonLife: 0.5,
  ribbonColor: 0x8A_94_9E,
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
  trailBaseSize: 0.09,
  trailSizeRange: 0.1,
  trailScaleMin: 0.5,
  trailScaleMax: 1.2,
  trailRampIn: 0.02,
  // Small bright dart - the shaft itself barely reads at speed; the
  // glow point is what the eye tracks.
  meshColor: 0x2E_2A_26, // dark steel-and-ash - embedded arrows are evidence, not beacons: subdued, you are not meant to pick them up
  meshType: 'arrow',
  meshScale: 2.4, // war-dart, not target arrow: realistic 1m proportions read minuscule against hundred-meter sightlines - 2.6m of shaft carries the vast-house scale (javelin-class silhouette)
  embeds: 12, // stuck arrows ride the terrain for seconds before shrinking out - a hit hillside should carry the evidence
  glowShell: false, // no shine - dark steel, embedded arrows are evidence not beacons
  glowColor: 0x8A_94_9E, // inert while glowShell is false - the type requires the fields
  glowOpacity: 0,
  glowScale: 1,
  terrainOffset: WEAPONS[50].hitMin,
  needsServerTracking: true,
  maxLifetime: WEAPONS[50].maxLifetime,
  trailMeshType: 'sphere',
};
