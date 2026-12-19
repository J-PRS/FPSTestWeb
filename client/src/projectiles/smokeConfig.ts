import { makeProjectileConfig } from './makeConfig.js';
import { WeaponType } from '../../../shared/weapons.js';

// Smoke bomb: contact/fuse pop with no blast damage. The visible payload is
// the persistent smoke volume; the server separately grants the friendly cloak.
export const SMOKE_CONFIG = makeProjectileConfig(WeaponType.SmokeBomb, {
  name: 'smoke',
  displayName: 'Smoke Bomb',
  damageColor: '#9aa4a8',
  vfx: 'smoke',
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
  meshColor: 0x2E_32_34,
  meshType: 'ball',
  glowShell: false,
  meshRampIn: true,
  meshRampInDuration: 0.05,
  meshStartScale: 0.2,
  needsServerTracking: true,
  trailMeshType: 'sphere',
});
