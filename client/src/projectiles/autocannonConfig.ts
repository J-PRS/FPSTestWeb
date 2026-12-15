import * as THREE from 'three';

import { WEAPONS } from '../../../shared/weapons.js';

import type { ProjectileConfig } from './types.js';

export const AUTOCANNON_CONFIG: ProjectileConfig = {
  name: 'autocannon',
  displayName: 'Autocannon',
  weaponType: 48,
  speed: WEAPONS[48].speed,
  gravity: WEAPONS[48].gravity,
  explosionRadius: 0,
  force: 0,
  forceMode: 'push',
  bodyRadius: WEAPONS[48].bodyRadius,
  hitMin: WEAPONS[48].hitMin,
  hitMax: WEAPONS[48].hitMax, // tight proxy cap - slugs get a small wake, not the 8m shell drag
  hitGrow: WEAPONS[48].hitGrow,
  maxLifetime: WEAPONS[48].maxLifetime,
  forceMultiplier: 0,
  aoeDamage: 1.5, // unused (aoeRadius 0, noExplosion) - kept at 1/10 of rocket AOE for consistency
  aoeRadius: 0,
  damageColor: '#ff8844',
  trailColors: [
    new THREE.Color(1, 0.7, 0.4),
    new THREE.Color(1, 0.5, 0.2),
    new THREE.Color(0.9, 0.3, 0.08),
  ],
  // No particle trail - the bright bolt mesh IS the tracer. At 250 m/s this
  // config would otherwise spawn ~1000 individual Mesh+Material trail particles
  // per second (one draw call each, plus bloom pass), which tanks the framerate.
  trailParticlesPerUnit: 0,
  trailLifeMin: 0,
  trailLifeMax: 0,
  trailSpread: 0,
  trailForwardSpread: 0,
  trailParticleGravity: 0,
  trailOpacity: 0.6,
  trailBaseSize: 0.04,
  trailSizeRange: 0.03,
  trailScaleMin: 0.3,
  trailScaleMax: 1,
  trailRampIn: 0,
  meshColor: 0xFF_88_44,
  meshType: 'rocket',
  meshScale: 1.425, // visual-only shrink: 1.9 read oversized against the fat 0.7 ribbon; hitbox unchanged (bodyRadius stays 0.3)
  noShadow: true,
  // Wake cone available but off for now - flip glowShell to render the
  // same hitbox-coupled collar disc/bolt wear.
  glowShell: false,
  glowShape: 'wakeCone',
  glowColor: 0xFF_88_44,
  glowOpacity: 0.6,
  glowScale: 0.8,
  meshRampIn: true,
  // Same spawn trick as plasma - at 250 m/s a full-size bolt at the
  // muzzle covers the crosshair on frame one; grow 10% → full over 0.1s.
  meshRampInDuration: 0.1,
  meshStartScale: 0.1,
  terrainOffset: 0.05,
  needsServerTracking: true,
  noExplosion: true,
  // 30mm strafe impact: chunky dirt geyser, no explosion pop, no pock decal.
  dirtKick: true,
  trailMeshType: 'sphere',
  // Very short thin ribbon = tracer streak. Cheap (one draw call per lane)
  // unlike the particle trail, which cost ~1000 draw calls/sec.
  ribbonTrail: true,
  ribbonLanes: 1,
  ribbonWidth: 0.875,
  ribbonKeepWidth: true,
  ribbonLife: 0.055,
  // Streak grows in behind the slug - lifetime ramp 0→full over 0.2s,
  // so the tracer extends in length as the bolt pulls away. Width is
  // full from the first frame.
  ribbonRampIn: 0.2,
  ribbonColor: 0xFF_66_33,
  // Distance-LOD opt-out: at 250 m/s the shell crosses the 150m lod fade
  // in 0.6s, so the compression read as the trail shrinking mid-flight.
  // The fat short streak IS this shell's visibility - keep it full length.
  ribbonNoLod: true,
};