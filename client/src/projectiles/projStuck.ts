import * as THREE from 'three';
import { endMeshFade, releaseProjectileInstance, syncProjectileInstance, syncProjectileInstanceColor } from '../effects/projectileVisuals.js';
import type { ProjectileConfig } from './types.js';
import { bindToVictim, resolveBinding, type BoneBinding } from './stickRig.js';
import type { Targetable } from '../entities/balls.js';

/**
 * ProjStuck - the planted-shell family: sticky glue attachment (rides a
 * live victim at a fixed offset) and the javelin-style embed corpse
 * (holds at the swept contact point, then shrinks away). Both are
 * "motion off, fuse still burning" states layered over the same shell.
 */

const _velDir = new THREE.Vector3();
const _shaftPt = new THREE.Vector3();
const _FORWARD = new THREE.Vector3(0, 0, 1);
export const EMBED_DEPTH = 0.4;
const EMBED_SHRINK_TIME = 0.25;
// Reclaim anim: white-hot flash on the instance (color can only burn
// brighter), then the ghost carries the transparency fade - instanced
// materials can't go per-instance transparent.
const HARVEST_FLASH = 0.1;
const HARVEST_FADE = 0.4;
const _flashCol = new THREE.Color();

export interface StuckHost {
  pos: THREE.Vector3;
  prevPos: THREE.Vector3;
  vel: THREE.Vector3;
  rendered: THREE.Vector3;
  renderOffset: THREE.Vector3;
  hitPoint: THREE.Vector3;
  hitPointValid: boolean;
  hitBall: Targetable | null;
  hitPlayerId: string | null;
  hitBolt: unknown;
  /** Terrain/solid swept contact - obstacle/dome pops leave it false so
   *  a spear never plants in mid-air. */
  worldContact: boolean;
  readonly config: ProjectileConfig;
  age: number;
  lastDt: number;
  exploded: boolean;
  stuck: boolean;
  mesh: THREE.Mesh;
  scene: THREE.Scene;
  glowMesh: THREE.Mesh | null;
  updateMesh(): void;
  explode(): void;
  terrainHeightAt(x: number, z: number): number | null;
  popClass?: string;
  fuseTtl(): number | undefined;
  /** Seconds since arming (-1 while unarmed - sticks arm on contact). */
  fuseAge(): number;
  /** Flight-corpse artifact cleanup - frees the blob-shadow slot so the
   *  planted shell stops casting the frozen last-flight-frame shadow. */
  releaseShadow?(): void;
}


/** Constant buried length at ANY impact angle, any terrain - see the
 *  inline notes. Mutates h.pos along dir; no-op without a terrain channel. */
function solveBurial(h: StuckHost, dir: THREE.Vector3): void {
  // Constant buried length at ANY impact angle: on flat ground the
  // flight-line slide already exposes the same shaft length for every
  // angle (tip depth and crossing distance both scale with sin of the
  // impact angle) - the inconsistency is terrain height VARYING along
  // the shaft's horizontal span, worst for grazing hits that span
  // meters of dirt. Solve the plant so the surface crossing sits
  // exactly EMBED_DEPTH behind the tip: scan the shaft for the
  // buried-to-exposed transition, shift along the flight line by the
  // error, iterate. Fixed-point converges in 2-3 passes on smooth
  // terrain; the 0.8m total-shift cap keeps wall hits (structures
  // share the hitPoint channel) from sliding to nonsense.
  let shifted = 0;
  for (let iter = 0; iter < 6; iter += 1) {
    let xCross = -1;
    let noTerrain = false;
    let tipBuried = false;
    for (let x = 0; x <= 1.21; x += 0.1) {
      _shaftPt.copy(h.pos).addScaledVector(dir, -x);
      const g = h.terrainHeightAt(_shaftPt.x, _shaftPt.z);
      if (g === null) {noTerrain = true; break;} // no terrain channel - leave the flight-line plant as-is
      const buried = _shaftPt.y < g;
      if (x === 0) {tipBuried = buried;}
      else if (tipBuried && !buried) {xCross = x - 0.05; break;} // transition midpoint - 5cm accuracy is plenty for dirt
    }
    if (noTerrain) {break;}
    if (!tipBuried) {
      // Graze-hover: the slide carried the tip off downhill dirt and
      // NOTHING is buried - the flat-lying-arrow artifact. Drive the
      // shaft deeper along its own line until the tip is underground,
      // then the crossing solve below takes over.
      // 0.4 cap, not more: over a crest/dropoff forward NEVER buries
      // (the dirt ends along the flight line) - driving on just slides
      // the corpse off the contact it actually hit. Beyond the cap the
      // shallow crest stick is the honest read.
      if (shifted >= 0.4) {break;}
      h.pos.addScaledVector(dir, 0.2);
      shifted += 0.2;
      continue;
    }
    if (xCross < 0) {xCross = 1.2;} // buried past the scan window (terrain rises along the span) - over-sunk, pull back
    // xCross IS the buried shaft length - positive error means
    // under-buried, push deeper along the flight line (into the dirt).
    const err = EMBED_DEPTH - xCross;
    if (Math.abs(err) < 0.03) {break;}
    const step = Math.max(-0.4, Math.min(0.4, err));
    if (Math.abs(shifted + step) > 1) {break;}
    h.pos.addScaledVector(dir, step);
    shifted += step;
  }
}


/** Finite-difference terrain normal at (x,z) - null without a terrain
 *  channel (structure hits never cut off: solids get the plant). */
function groundNormalAt(h: StuckHost, x: number, z: number): THREE.Vector3 | null {
  const e = 0.4;
  const hx0 = h.terrainHeightAt(x - e, z);
  const hx1 = h.terrainHeightAt(x + e, z);
  const hz0 = h.terrainHeightAt(x, z - e);
  const hz1 = h.terrainHeightAt(x, z + e);
  if (hx0 === null || hx1 === null || hz0 === null || hz1 === null) {return null;}
  return new THREE.Vector3(-(hx1 - hx0) / (2 * e), 1, -(hz1 - hz0) / (2 * e)).normalize();
}

export class ProjStuck {
  // Embed (javelin): world hit planted the shell - it holds at the
  // contact point for config.embeds seconds, then shrinks away. Combat
  // already resolved via explode(); this is purely the visible corpse.
  embedded = false;
  private embedAge = 0;
  /** Flight dir at plant - the shaft runs tip→butt along -embedDir, so
   *  the reclaim sweep can test the whole shaft, not the buried tip. */
  readonly embedDir = new THREE.Vector3(0, 0, 1);

  // Stick attachment: a bomb glued to a victim rides it at a fixed
  // world-space offset (no victim-local frame - fine for spheres/capsules).
  private stuckTo: Targetable | null = null;
  private stuckPlayerId: string | null = null;
  private stuckMap: Map<string, THREE.Vector3> | null = null;
  private readonly stuckOffset = new THREE.Vector3();
  // Bone-true attachment: bound at stick time, ridden per frame. The
  // migration residual (err) decays over MIGRATE_S so the charge slides
  // from the raw capsule contact onto the mesh surface instead of
  // snapping - see stickRig.ts for why.
  private binding: BoneBinding | null = null;
  private readonly migrateErr = new THREE.Vector3();
  private migrateT = 1; // 1 = migration done
  private rebindT = 0; // countdown to the next bind retry while unbound
  // Stick-time flight direction, kept for rebind rays - hitPoint itself
  // is overwritten with the ride position every frame, so it can't
  // reconstruct the line the shell arrived on.
  private readonly stickDir = new THREE.Vector3();
  /** Age at first contact - arming moment. Stays set if the bomb later
   *  unglues (victim died): once armed it stays armed. */
  armAge: number | undefined;

  /** Public read for manual-detonation prediction: the victim this bomb
   *  glued to (null for terrain/world sticks) - the client's detonation
   *  echo groups same-victim shells exactly like the server's merge. */
  get victimId(): string | null { return this.stuckPlayerId; }

  constructor(private h: StuckHost) {}

  /** Plant the bomb at a contact point - motion and sweeps stop, the
   *  fuse doesn't. With a victim it tracks; without one it just hangs. */
  stickAt(p: THREE.Vector3, ball?: Targetable, playerId?: string,
          remotePlayers?: Map<string, THREE.Vector3>): void {
    const {h} = this;
    const flightDir = h.vel.clone(); // zeroed below - the skinned ray walks back along this line
    this.stickDir.copy(flightDir);
    h.stuck = true;
    h.pos.copy(p);
    h.prevPos.copy(p);
    h.vel.set(0, 0, 0);
    // Contact is a hard stop: any leftover spawn/muzzle splice would
    // otherwise keep the bomb floating off the victim while it rides.
    h.renderOffset.set(0, 0, 0);
    h.rendered.copy(p);
    this.stuckTo = ball ?? null;
    this.stuckPlayerId = playerId ?? null;
    this.stuckMap = remotePlayers ?? null;
    const anchor = ball ? ball.pos : (playerId && remotePlayers?.get(playerId));
    if (anchor) {this.stuckOffset.copy(p).sub(anchor);}
    // Bone binding: player victims only - balls are spheres, their
    // pivot-offset ride is already exact. vel hasn't been read since
    // the hard stop, but hitDir-of-travel is recoverable from the
    // swept contact line either way; zero-length falls back inside.
    this.binding = null;
    this.migrateT = 1;
    if (playerId && !ball) {
      this.binding = bindToVictim(playerId, p, flightDir);
      if (this.binding) {
        this.migrateErr.copy(this.binding.err);
        this.migrateT = 0;
      }
    }
    // Arming is a contact event - the fuse and the armed-light ramp both
    // start here, so flight time doesn't burn the 3s down.
    this.armAge ??= h.age;
    h.updateMesh();
  }

  // Stuck-bomb tick. No physics, no collision - only the fuse timer. A
  // bomb glued to a live mover RIDES it (world-space offset from
  // contact) - freezing in place while the victim jets away reads as a
  // miss, not a hit. Returns true while still glued (caller returns).
  tickStuck(): boolean {
    const {h} = this;
    let anchor = null;
    if (this.stuckTo) {anchor = this.stuckTo.dead ? null : this.stuckTo.pos;}
    else if (this.stuckPlayerId) {anchor = this.stuckMap?.get(this.stuckPlayerId) ?? null;}
    if (this.stuckTo || this.stuckPlayerId) {
      if (anchor) {
        // A failed bind never retried was the floater factory: the
        // raycast at stick time runs in truth coordinates while the
        // visible mesh is interpolated (a meter or more apart on a
        // skiing victim), so the ray missed and the shell rode the
        // capsule offset in truth space - permanently off the visible
        // body. Rebind until it lands: the victim mesh converges toward
        // truth within a few frames, and the current shell position is
        // passed as the contact so the migration residual starts near
        // zero instead of snapping. Throttled - a raycast per stuck
        // shell per frame is needless heat.
        if (!this.binding && this.stuckPlayerId) {
          this.rebindT -= h.lastDt ?? 0.016;
          if (this.rebindT <= 0) {
            this.rebindT = 0.1;
            this.binding = bindToVictim(this.stuckPlayerId, h.pos, this.stickDir);
            if (this.binding) {
              this.migrateErr.copy(this.binding.err);
              this.migrateT = 0;
            }
          }
        }
        if (this.binding) {
          // Bone ride: the charge tracks the animated mesh surface, not
          // the collision capsule - plus the decaying migration error
          // that slides it the last centimeters into place. MIGRATE_S
          // is short enough to read as settling, not sliding.
          const MIGRATE_S = 0.2;
          resolveBinding(this.binding, h.pos);
          if (this.migrateT < 1) {
            this.migrateT = Math.min(1, this.migrateT + (h.lastDt ?? 0.016) / MIGRATE_S);
            const k = 1 - this.migrateT;
            h.pos.addScaledVector(this.migrateErr, k * k);
          }
        } else {
          h.pos.copy(anchor).add(this.stuckOffset);
        }
        h.prevPos.copy(h.pos);
        h.rendered.copy(h.pos); // mesh rides the victim too - contact zeroed the splice
        h.hitPoint.copy(h.pos); // blast follows the ride, not the contact point
      } else {
        // Victim died/despawned under the bomb - it lets go and falls.
        h.stuck = false;
        this.stuckTo = null;
        this.stuckPlayerId = null;
        this.binding = null;
      }
    }
    if (!h.stuck) {return false;} // dropped - fall through into physics with zero velocity
    if (h.fuseTtl() && h.fuseAge() >= h.fuseTtl()!) {h.popClass = 'stuck-fuse'; h.explode();}
    else {h.updateMesh();}
    return true;
  }

  /** Explode-time embed check: world-hit + embeds config + no victim - 
   *  plants the shell as a planted corpse. Returns true when handled. */
  tryEmbed(): boolean {
    const {h} = this;
    if (h.config.embeds === undefined || !h.hitPointValid || !h.worldContact
        || h.hitBall || h.hitPlayerId || h.hitBolt) {return false;}
    this.embedded = true;
    this.embedAge = 0;
    this.embedDir.copy(h.vel).normalize();
    // Tip-origin mesh: slide only a little along the flight line - the
    // head buries, ~1.6m of tail stays visibly planted in the dirt.
    // hitPoint itself stays at the swept contact - the impact decal
    // and blast position still read from it.
    h.pos.copy(h.hitPoint);
    if (h.vel.lengthSq() > 0.01) {
      _velDir.copy(h.vel).normalize();
      // Grazing-angle cutoff: below ~27deg off the surface the burial
      // geometry has no honest answer - the shaft can only lie flat on
      // the dirt, which reads as a dropped prop, not a hit. Real arrows
      // skip or shatter at those angles; the impact sparks/decal already
      // fired, so the corpse simply never plants. (dot with the surface
      // normal: -1 is perpendicular, 0 is parallel.)
      const gn = groundNormalAt(h, h.hitPoint.x, h.hitPoint.z);
      if (gn !== null) {
        const cosImpact = -(_velDir.x * gn.x + _velDir.y * gn.y + _velDir.z * gn.z);
        if (cosImpact < 0.45) {this.embedded = false; return false;}
      }
      h.pos.addScaledVector(_velDir, EMBED_DEPTH);
      h.mesh.quaternion.setFromUnitVectors(_FORWARD, _velDir);
      solveBurial(h, _velDir);
    }
    h.prevPos.copy(h.pos);
    // vel kept: the impact effect reads it this same frame to orient
    // the flash + kick sparks back along the shot line.
    h.mesh.position.copy(h.pos);
    // meshScale, not 1: updateProjectileMesh is the only other writer and
    // it scales by config every flight frame. Whether a planting shell
    // gets one last updateMesh AFTER this embed (impact ordering within
    // the frame) decided the final instance scale - the mixed big/small
    // planted arrows. Pin the corpse at the config scale so the race
    // cannot decide anything.
    h.mesh.scale.setScalar(h.config.meshScale ?? 1);
    // A shell embedding inside its spawn fade-in would keep the cloned
    // near-zero-opacity material forever - embedded shells never run the
    // updateMesh fade progression. End the fade so the pool renders the
    // corpse opaque, then sync (the sync skips fading shells by design).
    endMeshFade(h.mesh);
    syncProjectileInstance(h.mesh);
    if (h.glowMesh) { releaseProjectileInstance(h.glowMesh); h.glowMesh = null; }
    // The blob shadow froze at the final flight frame's render pos -
    // 1-2.7m behind the plant at speed, and a planted shell has no
    // business shadowing the dirt it's inside anyway.
    h.releaseShadow?.();
    return true;
  }

  /** Retire path: the fade ghost is scene-owned - without this it
   *  outlives the corpse and hangs in the air forever. */
  dispose(): void {
    if (!this.ghost) {return;}
    this.h.scene.remove(this.ghost);
    (this.ghost.material as THREE.Material).dispose();
    this.ghost = null;
  }

  /** Reclaimed by its owner (server edge or the offline mirror): flash
   *  white then fade to transparent - reads as "picked up", never to be
   *  confused with the shrink-away expiry. Returns true only on the edge
   *  so callers can pay once - embedded stays true through the fade, and
   *  a per-frame pay loop rings the chime N times for one corpse. */
  harvest(): boolean {
    if (!this.embedded || this.harvestAge >= 0) {return false;}
    this.harvestAge = 0;
    return true;
  }
  private harvestAge = -1;
  private ghost: THREE.Mesh | null = null;

  // Planted shell: hold full size for the embed window, then shrink away.
  tickEmbedded(dt: number): boolean { // true while the corpse is still planted
    const {h} = this;
    this.embedAge += dt;
    if (this.harvestAge >= 0) {
      this.harvestAge += dt;
      if (this.harvestAge < HARVEST_FLASH) {
        // Tint = base shell color brightened - raw scalar writes would
        // wash the hue to white (and were dead writes before instanced
        // tints existed).
        syncProjectileInstanceColor(h.mesh, _flashCol.setHex(h.config.meshColor).multiplyScalar(1 + 4 * (this.harvestAge / HARVEST_FLASH)));
      } else if (this.ghost) {
        const fade = 1 - (this.harvestAge - HARVEST_FLASH) / HARVEST_FADE;
        if (fade <= 0) {
          h.scene.remove(this.ghost); (this.ghost.material as THREE.Material).dispose(); this.ghost = null;
          return false; // caller removes the mesh
        }
        (this.ghost.material as THREE.MeshBasicMaterial).opacity = fade;
      } else {
        // Swap the instance for a fading ghost: kill the instance (scale
        // 0 + tint reset) and paint a real transparent material over it.
        h.mesh.scale.setScalar(0); syncProjectileInstance(h.mesh);
        syncProjectileInstanceColor(h.mesh, _flashCol.setHex(h.config.meshColor));
        this.ghost = new THREE.Mesh(h.mesh.geometry, new THREE.MeshBasicMaterial({ color: 0xFF_F6_D8, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
        this.ghost.position.copy(h.pos); this.ghost.quaternion.copy(h.mesh.quaternion); this.ghost.scale.setScalar(h.config.meshScale ?? 1); // mesh itself was just scale-zeroed for the instance kill
        h.scene.add(this.ghost);
      }
      return true;
    }
    const shrink = (this.embedAge - h.config.embeds!) / EMBED_SHRINK_TIME;
    if (shrink >= 1) {return false;} // caller removes the mesh
    if (shrink > 0) { h.mesh.scale.setScalar((1 - shrink) * (h.config.meshScale ?? 1)); syncProjectileInstance(h.mesh); }
    return true;
  }
}
