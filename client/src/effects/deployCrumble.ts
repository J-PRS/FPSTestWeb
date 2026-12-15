import * as THREE from 'three';
import type { Terrain } from '../world/terrain.js';
import { BallDebris } from './debris.js';
import { DEPLOY_ITEMS, type DeployKind } from '../../../shared/deployItems.js';

// Deployable death shatter - same read as the bombard ball: the item
// bursts into rock shards sized and shelled on its own body radius,
// colored after its hull. Literal mesh-part harvest is off the table:
// half the kinds are instanced pools (turret) or module-static geometry
// (jammer/pad/invstation), so the pieces don't exist as independent
// geometry to reuse - and the bombard proves nobody reads the difference
// at shatter speed. The impulse/inherit trio the player gib uses needs a
// killing-blow direction the wire doesn't carry, so the burst is radial.
const TINT: Partial<Record<DeployKind, number>> = {
  mine: 0x8A_5A_2A,        // the brown hull the fallback sphere already wears
  watersphere: 0x3E_77_88, // water-bleached metal
  shield: 0x55_77_99,      // projector + its dome's cool cast
  beacon: 0x66_55_88,      // emitter violet
};
const HULL = 0x5A_66_70;   // gunmetal default - most bodies already are

/** Burst one deployable into debris at its death site. Covers every
 *  kind uniformly - base assets never reach this (they drop to hulks
 *  via deployDown instead of leaving the roster). */
export function spawnDeployCrumble(
  scene: THREE.Scene, terrain: Terrain,
  list: BallDebris[], pos: { x: number; y: number; z: number },
  kind: DeployKind,
): void {
  const bodyR = DEPLOY_ITEMS[kind]?.bodyR ?? 0.5;
  // Scale rides body size: shard count and spread both grow, so a turret
  // bursts wide while a mine pops tight. bodyRadius shells the spawn so
  // frame 0's silhouette is the item, not a box of chunks.
  const scale = Math.min(2, Math.max(0.6, bodyR * 1.5));
  list.push(new BallDebris(
    scene, terrain, pos,
    new THREE.Color(TINT[kind] ?? HULL),
    scale,
    { bodyRadius: bodyR, kind: 'rock' },
  ));
}
