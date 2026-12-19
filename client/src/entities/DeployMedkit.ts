import * as THREE from 'three';
import { nextTargetId } from './targetIds.js';
import { getGlowTexture } from '../effects/glowTexture.js';
import { tickUnfold, unfoldDone, healDeploy, damageDeploy } from './deployBody.js';
import type { Terrain } from '../world/terrain.js';
import { DEPLOY_ITEMS } from '../../../shared/deployItems.js';
import { markLeakMaterialRetained, markLeakRetained } from '../core/leakWatch.js';
import { BLOOM_LAYER } from '../core/config.js';

// Player-deployable medkit dock - the UT pickup-pad answer to the Healing
// Pad's slow regen: a low platform that materializes one floating charge
// at a time. The charge orb is the ordnance-family crust-on-core read
// (same canon as the teraflint impact nade) but the gaps are DELIBERATE:
// plus-shaped slots over an emissive green core, so the medical cross is
// negative space in the metal, visible from every axis. Dock + orb tilt
// to the terrain normal together (the group's quaternion already keys
// it), so the orb's spin/bob axis is simply local +Y.

const _metal = new THREE.MeshLambertMaterial({ color: 0x4A_55_62 });
const _dark = new THREE.MeshLambertMaterial({ color: 0x1C_22_29 });
const _boreMat = new THREE.MeshLambertMaterial({ color: 0x10_14_1A, side: THREE.BackSide }); // viewed from inside the shaft
const _geoBase = new THREE.CylinderGeometry(0.85, 1.05, 0.14, 8);
const _geoFin = new THREE.BoxGeometry(0.14, 0.06, 0.9);
const _geoRim = new THREE.CylinderGeometry(0.34, 0.46, 0.1, 8, 1, true); // open shell - a solid cap reads as a plug
const _geoRimCap = new THREE.RingGeometry(0.24, 0.34, 8);
const _geoBore = new THREE.CylinderGeometry(0.24, 0.24, 0.14, 12, 1, true);
const _geoEmitter = new THREE.CircleGeometry(0.22, 12);
for (const g of [_geoBase, _geoFin, _geoRim, _geoRimCap, _geoBore, _geoEmitter]) {markLeakRetained(g, true);}

const _coreMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0x36_FF_A0).multiplyScalar(1.6) });
const _crustMat = new THREE.MeshLambertMaterial({ color: 0x8A_95_A2, vertexColors: true });
for (const m of [_metal, _dark, _boreMat, _coreMat, _crustMat]) {markLeakMaterialRetained(m, true);}

const ORB_R = 0.2;
const ORB_HOVER = 0.95; // local +Y above the dock base - inside the grab sphere

/** Crusted orb with plus-shaped gaps: detail-2 icosphere faces are kept
 *  unless their centroid falls inside a plus slot. Face-plane coords:
 *  dominant axis picks the face of the implied cube, u/v are the other
 *  two components normalized onto it - |u|<w or |v|<w is a cross arm,
 *  centered on EVERY axis, so the plus reads from all six sides. Kept
 *  faces shrink-cap toward their centroid so slots have real width;
 *  no slab walls needed (the core is everywhere under the crust - the
 *  gaps are the point, not a leak). */
function plusCrustGeometry(): THREE.BufferGeometry {
  const src0 = new THREE.IcosahedronGeometry(ORB_R, 2); // non-indexed
  const src = src0.getAttribute('position');
  const top: number[] = [];
  const col: number[] = [];
  const v0 = new THREE.Vector3(); const v1 = new THREE.Vector3(); const v2 = new THREE.Vector3();
  const cen = new THREE.Vector3(); const tv = new THREE.Vector3();
  const W = 0.2; // plus-arm halfwidth in face-plane units - narrow enough
  // that metal covers most of the shell: (1-W)^2 of each cube face stays
  // crust, so the cross reads as glowing slots instead of green winning
  const inPlus = (x: number, y: number, z: number): boolean => {
    const ax = Math.abs(x); const ay = Math.abs(y); const az = Math.abs(z);
    const dom = Math.max(ax, ay, az);
    // Face-plane coords of the non-dominant axes, normalized to [-1,1].
    let u: number; let v: number;
    if (dom === ax) {u = y / dom; v = z / dom;}
    else if (dom === ay) {u = x / dom; v = z / dom;}
    else {u = x / dom; v = y / dom;}
    return Math.abs(u) < W || Math.abs(v) < W;
  };
  const pushTri = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, shade: number): void => {
    for (const v of [a, b, c]) {
      top.push(v.x, v.y, v.z);
      col.push(shade * 0.95, Number(shade), shade * 1.1); // pale medical steel
    }
  };
  const hash = (x: number, y: number, z: number): number => {
    const s = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43_758.547;
    return s - Math.floor(s);
  };
  const raw = new THREE.Vector3();
  for (let f = 0; f < src.count / 3; f += 1) {
    v0.fromBufferAttribute(src, f * 3); v1.fromBufferAttribute(src, f * 3 + 1); v2.fromBufferAttribute(src, f * 3 + 2);
    raw.copy(v0).add(v1).add(v2).divideScalar(3); // radius-scale centroid - the lerp anchor
    cen.copy(raw).normalize(); // unit direction - the plus-slot test
    if (inPlus(cen.x, cen.y, cen.z)) {continue;} // the cross is absence
    const h = hash(cen.x, cen.y, cen.z);
    // Hairline seams only: heavy shrink was the second green leak - each
    // plate retreated from its neighbors and the core flooded the gaps.
    const shrink = 0.95 + h * 0.03;
    const cap: THREE.Vector3[] = [];
    for (const vv of [v0, v1, v2]) {
      // Lerp toward the centroid in radius-scale space, then renormalize
      // onto the sphere so caps keep the curvature (same trick as the
      // teraflint crust - flat sinking reads as paper).
      cap.push(new THREE.Vector3().copy(raw).addScaledVector(tv.copy(vv).sub(raw), shrink).normalize().multiplyScalar(ORB_R));
    }
    pushTri(cap[0]!, cap[1]!, cap[2]!, 0.8 + h * 0.2);
  }
  src0.dispose();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(top), 3));
  geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(col), 3));
  geo.computeVertexNormals();
  return geo;
}
let _crustGeo: THREE.BufferGeometry | null = null;
function crustGeo(): THREE.BufferGeometry {
  if (!_crustGeo) { _crustGeo = plusCrustGeometry(); markLeakRetained(_crustGeo, true); }
  return _crustGeo;
}

export class DeployMedkit {
  readonly id: number;
  readonly candId: string;
  readonly pos = new THREE.Vector3();
  readonly vel = new THREE.Vector3(); // bolted down
  dead = false;
  health = DEPLOY_ITEMS.medkit.hp;
  maxHealth = DEPLOY_ITEMS.medkit.hp;
  armor = 0;

  readonly group = new THREE.Group();
  private orb = new THREE.Group();
  private orbCore: THREE.Mesh;
  private emitter!: THREE.Mesh; // assigned in ctor - the well's floor plate
  private glow: THREE.Sprite;
  private animT = 0;
  /** Charge state machine, mirrored off the server's economy: a consume
   *  empties the orb for chargeRegenS (then the next materializes), and
   *  left=0 never refills - the dock itself is about to vanish anyway. */
  private chargeT = Infinity; // countdown to materialize; -1 = charge present
  private orbK = 0; // grow-in scale 0..1
  unfoldT = 0;
  armed = false;

  constructor(scene: THREE.Scene, terrain: Terrain, pos: THREE.Vector3) {
    this.id = nextTargetId();
    this.candId = `dep:${this.id}`;
    this.pos.copy(pos);
    const bg = terrain.getHeight(pos.x, pos.z);
    if (Number.isFinite(bg)) {this.pos.y = bg;}

    this.group.add(new THREE.Mesh(_geoBase, _dark));
    for (let i = 0; i < 4; i += 1) {
      const fin = new THREE.Mesh(_geoFin, _metal);
      fin.rotation.y = (i / 4) * Math.PI * 2 + Math.PI / 4;
      fin.position.y = 0.06;
      fin.translateZ(0.55);
      this.group.add(fin);
    }
    // The charger is a recessed well, not a pedestal: a squat rim shell,
    // dark bore walls descending into the body, and the emitter plate
    // glowing green at the bottom - the orb materializes OUT of the hole,
    // so nothing sticks up to trip over. Not a literal hole (terrain never
    // shows through) - just enough shaft depth for the suspension of
    // disbelief. The rim must stay an open shell: a solid cylinder's top
    // cap buried the emitter and read as a flat plug.
    const rim = new THREE.Mesh(_geoRim, _metal);
    rim.position.y = 0.11;
    this.group.add(rim);
    const rimCap = new THREE.Mesh(_geoRimCap, _metal);
    rimCap.rotation.x = -Math.PI / 2;
    rimCap.position.y = 0.16;
    this.group.add(rimCap);
    const bore = new THREE.Mesh(_geoBore, _boreMat);
    bore.position.y = 0.09; // walls span 0.02..0.16 - the shaft the orb rises out of
    this.group.add(bore);
    this.emitter = new THREE.Mesh(_geoEmitter, _coreMat);
    this.emitter.rotation.x = -Math.PI / 2;
    this.emitter.position.y = 0.045; // the glow at the bottom of the shaft sells the depth
    this.emitter.layers.enable(BLOOM_LAYER);
    this.group.add(this.emitter);

    this.orbCore = new THREE.Mesh(new THREE.SphereGeometry(ORB_R * 0.7, 12, 10), _coreMat);
    this.orbCore.layers.enable(BLOOM_LAYER); // the melt IS the light source
    const crust = new THREE.Mesh(crustGeo(), _crustMat);
    this.orb.add(this.orbCore);
    this.orb.add(crust);
    this.orb.position.y = ORB_HOVER;
    this.orb.visible = false; // nothing materialized before the arm beat
    this.group.add(this.orb);

    this.glow = new THREE.Sprite(new THREE.SpriteMaterial({
      map: getGlowTexture(), color: 0x44_FF_AA, transparent: true,
      blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    this.glow.scale.setScalar(0.8);
    this.glow.position.y = ORB_HOVER;
    this.glow.visible = false;
    this.glow.layers.enable(BLOOM_LAYER);
    this.group.add(this.glow);

    this.group.position.copy(this.pos);
    this.group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), terrain.getNormal(pos.x, pos.z));
    scene.add(this.group);
  }

  /** Planted on a structure - tilt keys the structure surface, not the
   *  terrain underneath (same rule as the pad). */
  seatNormal(n: THREE.Vector3): void {
    this.group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), n);
  }

  /** A charge was consumed - wire (medkitUse) or the offline mirror.
   *  left=0 means dry: no refill, the dock itself despawns next. */
  use(_pid: string, left: number): void {
    this.orbK = 0;
    this.chargeT = left > 0 ? DEPLOY_ITEMS.medkit.chargeRegenS! : Infinity;
  }

  update(dt: number): void {
    if (this.dead) {return;}
    this.animT += dt;
    if (!this.armed && this.animT >= DEPLOY_ITEMS.medkit.armS!) {
      this.armed = true;
      this.chargeT = 0.001; // the first charge pops on the arm beat
    }
    if (this.chargeT >= 0 && Number.isFinite(this.chargeT)) {
      this.chargeT -= dt;
      if (this.chargeT <= 0) {this.chargeT = -1;}
    }
    const present = this.chargeT === -1;
    if (present) {this.orbK = Math.min(1, this.orbK + dt * 4);}
    this.orb.visible = present;
    this.glow.visible = present;
    if (present) {
      // Bob + spin on the socket axis (local +Y - the group's terrain
      // tilt carries it); the core breathes against the crust so the
      // plus slots pulse even at distance.
      const k = 0.3 + 0.7 * this.orbK;
      this.orb.scale.setScalar(k);
      this.orb.position.y = ORB_HOVER + Math.sin(this.animT * 1.7) * 0.06;
      this.orb.rotation.y += dt * 1.1;
      const pulse = Math.sin(this.animT * 3.4) * 0.5 + 0.5;
      this.orbCore.scale.setScalar(1 + pulse * 0.1);
      this.glow.material.opacity = (0.3 + pulse * 0.35) * this.orbK;
      this.glow.scale.setScalar((0.7 + pulse * 0.25) * k);
      this.glow.position.y = this.orb.position.y;
    }
  }

  /** Charge currently grabbable - the offline consume scan reads it. */
  chargeReady(): boolean {
    return this.armed && this.chargeT === -1;
  }

  tickUnfold(dt: number): void {
    tickUnfold(this, dt);
  }

  unfoldDone(): void {
    unfoldDone(this);
    // The server arm clock starts at the claim (seating), not the throw -
    // restart the local clock here or the orb materializes early by the
    // pod flight time and a touch in that window eats nothing.
    this.animT = 0;
    this.armed = false;
  }

  heal(n: number): void {
    healDeploy(this, n);
  }

  takeDamage(dmg: number): void {
    damageDeploy(this, dmg);
  }

  dispose(scene: THREE.Scene): void {
    scene.remove(this.group);
    this.glow.material.dispose();
    this.orbCore.geometry.dispose();
  }
}
