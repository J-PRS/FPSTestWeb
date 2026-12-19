import * as THREE from 'three';
import { nextTargetId } from './targetIds.js';
import { getGlowTexture } from '../effects/glowTexture.js';
import { unfoldDone as bodyUnfoldDone, tickUnfold, damageDeploy, healDeploy } from './deployBody.js';
import type { Terrain } from '../world/terrain.js';
import { DEPLOY_ITEMS } from '../../../shared/deployItems.js';
import { markLeakMaterialRetained, markLeakRetained } from '../core/leakWatch.js';

// Inventory station platform - the Tribes refit deck: step on slow, get
// rooted for the channel, come out with the banked loadout applied. A
// flat step-upon plate with an amber trim ring (the healing station owns
// green) and four holo posts that flare while someone channels.
// Server owns the refit logic entirely - this class is the visual body.
// Rare enough (cap 1/player) that plain meshes beat a part pool.

const _plateMat = new THREE.MeshLambertMaterial({ color: 0x4A_42_38 });
const _darkMat = new THREE.MeshLambertMaterial({ color: 0x24_20_1C });
const _trimMat = new THREE.MeshBasicMaterial({ color: 0xFF_AA_33 });
const _postMat = new THREE.MeshBasicMaterial({
  color: 0xFF_CC_66, transparent: true, opacity: 0.55,
  blending: THREE.AdditiveBlending, depthWrite: false,
});
const _geoPlate = new THREE.CylinderGeometry(1.2, 1.35, 0.3, 8);
// Anchor pillar: a fat tube sunk deep under the deck. Stations seat on
// whatever the pod found - slope noise can leave the plate edge floating
// over a dip, and a bare plate hovering over sand read as broken in live
// play (2026-12-16). The pillar reaches down through any reasonable seat
// error so the kit always reads as a post sunk in the ground. It scales
// in with the unfold, so the thrown pod stays a compact puck.
const _geoPillar = new THREE.CylinderGeometry(0.95, 1.1, 3, 8);
// Pivot at the TOP rim: scaling y grows the tube downward from the plate
// instead of stretching it around its center (a center-scaled pillar
// hovers mid-air half the unfold - the exact artifact it exists to kill).
_geoPillar.translate(0, -1.5, 0);
const _geoTrim = new THREE.TorusGeometry(1.1, 0.07, 6, 8);
const _geoPost = new THREE.BoxGeometry(0.1, 1.4, 0.1);
const _geoStep = new THREE.BoxGeometry(0.5, 0.12, 0.28);
for (const g of [_geoPlate, _geoTrim, _geoPost, _geoStep, _geoPillar]) {markLeakRetained(g, true);}
for (const m of [_plateMat, _darkMat, _trimMat, _postMat]) {markLeakMaterialRetained(m, true);}

export class DeployInvstation {
  readonly id: number;
  readonly candId: string;
  readonly pos = new THREE.Vector3();
  readonly vel = new THREE.Vector3(); // bolted down - knockback no-ops
  dead = false;
  health = DEPLOY_ITEMS.invstation.hp;
  maxHealth = DEPLOY_ITEMS.invstation.hp;
  armor = 0;

  readonly group = new THREE.Group();
  private readonly trim: THREE.Mesh;
  private pillar!: THREE.Mesh;
  /** Seconds since seating - update() never ticks during pod flight
   *  (the pod path only calls tickUnfold), so this count starts at the
   *  landing beat for throws and replicas alike. The anchor pillar grows
   *  down on it: compact puck in the air, post sunk in the ground at
   *  rest (user 2026-12-16). */
  private seatT = 0;
  private readonly posts: THREE.Mesh[] = [];
  private readonly glow: THREE.Sprite;
  private animT = Math.random() * 10;
  /** Channel flare 0..1 - the wire/local path drives active, the visual
   *  eases toward it: posts brighten and the deck pulse quickens while
   *  a body is rooted on the plate. */
  private channel = 0;
  private channelActive = false;
  unfoldT = 0;
  private readonly scene: THREE.Scene;

  constructor(scene: THREE.Scene, terrain: Terrain, pos: THREE.Vector3) {
    this.scene = scene;
    this.id = nextTargetId();
    this.candId = `dep:${this.id}`;
    this.pos.copy(pos);
    // Seat at the HIGHEST terrain under the footprint, not the center:
    // a center-only snap buries the uphill half of the deck on any slope
    // (live screenshot 2026-12-19 - trim ring under the sand). The ring
    // radius matches the plate's bottom flare; the pillar below exists
    // to swallow exactly the downhill gap this seat height leaves.
    let bg = terrain.getHeight(pos.x, pos.z);
    for (let i = 0; i < 8; i += 1) {
      const a = (i / 8) * Math.PI * 2;
      const h = terrain.getHeight(pos.x + Math.cos(a) * 1.3, pos.z + Math.sin(a) * 1.3);
      if (Number.isFinite(h) && h > bg) {bg = h;}
    }
    if (Number.isFinite(bg)) {this.pos.y = bg;}

    const plate = new THREE.Mesh(_geoPlate, _plateMat);
    plate.position.y = 0.15;
    plate.castShadow = true;
    this.group.add(plate);
    // Pillar hangs from the plate underside: pivot at its top so it only
    // ever grows downward - plate-center at group origin, reaching 3m.
    const pillar = new THREE.Mesh(_geoPillar, _darkMat);
    pillar.castShadow = true;
    // Compact until the first seated update() grows it - the mesh default
    // scale 1 is the full 3m post, and pod flight never ticks update(),
    // so without this the column visibly rides the throw (user 2026-12-19).
    pillar.scale.y = 0.02;
    this.group.add(pillar);
    this.pillar = pillar;
    this.trim = new THREE.Mesh(_geoTrim, _trimMat);
    this.trim.rotation.x = Math.PI / 2;
    this.trim.position.y = 0.31;
    this.group.add(this.trim);
    // Entry step lip - the "small platform you step on" read.
    const step = new THREE.Mesh(_geoStep, _darkMat);
    step.position.set(0, 0.06, 1.35);
    this.group.add(step);
    for (let i = 0; i < 4; i += 1) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      const post = new THREE.Mesh(_geoPost, _postMat);
      post.position.set(Math.cos(a) * 0.95, 0.9, Math.sin(a) * 0.95);
      this.group.add(post);
      this.posts.push(post);
    }
    this.glow = new THREE.Sprite(new THREE.SpriteMaterial({
      map: getGlowTexture(), color: 0xFF_AA_33, transparent: true,
      blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.4,
    }));
    this.glow.scale.setScalar(1.2);
    this.glow.position.y = 0.6;
    this.group.add(this.glow);

    this.group.position.copy(this.pos);
    scene.add(this.group);
  }

  /** Unfold beat while the thrown pod is airborne - same contract as
   *  DeployStation so the pod path treats every seated kit identically. */
  tickUnfold(dt: number): void { tickUnfold(this, dt); }

  unfoldDone(): void { bodyUnfoldDone(this); }

  /** Channel open/closed - invUse/invBreak/invDone on the wire, or the
   *  offline mirror. Purely visual: the posts say someone is inside. */
  setChannel(active: boolean): void { this.channelActive = active; }

  update(dt: number): void {
    if (this.dead) {return;}
    tickUnfold(this, dt);
    this.animT += dt;
    this.channel += ((this.channelActive ? 1 : 0) - this.channel) * Math.min(1, dt * 6);
    const pulse = Math.sin(this.animT * (2 + this.channel * 5)) * 0.5 + 0.5;
    this.seatT += dt;
    // The anchor pillar is the grounding, not part of the channel show:
    // compact in flight, growing down over the first half second after
    // seating, fat enough to read as a sunk post over any seat gap.
    this.pillar.scale.y = Math.max(0.02, Math.min(1, this.seatT / 0.5));
    const orbit = this.animT * 3.2 * this.channel;
    for (let i = 0; i < this.posts.length; i += 1) {
      const a = (i / this.posts.length) * Math.PI * 2 + Math.PI / 4 + orbit;
      const post = this.posts[i];
      post.position.x = Math.cos(a) * 0.95;
      post.position.z = Math.sin(a) * 0.95;
      post.scale.y = 0.08 + this.channel * (1.4 + pulse * 0.2);
      // Center-pivot box: keep the base planted on the deck as it grows.
      post.position.y = 0.3 + 0.7 * post.scale.y;
    }
    this.trim.scale.setScalar(1 + pulse * 0.04 + this.channel * 0.08);
    this.glow.material.opacity = 0.3 + pulse * 0.15 + this.channel * 0.5;
    this.glow.scale.setScalar(1.1 + this.channel * 0.9);
  }

  takeDamage(dmg: number): void { damageDeploy(this, dmg); }
  heal(amt: number): void { healDeploy(this, amt); }

  dispose(scene: THREE.Scene): void {
    (scene ?? this.scene).remove(this.group);
    // Geometries/materials are module-shared - nothing per-instance to
    // dispose except the sprite's material (unique per station).
    this.glow.material.dispose();
  }
}
