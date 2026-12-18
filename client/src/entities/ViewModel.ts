import * as THREE from 'three';
import { tickLongbow, tickLongbowPose } from './viewmodel/vmLongbowTick.ts';
import { WeaponType, vmTypeOf, getWeaponStats } from '../../../shared/weapons.js';
import { buildWeaponMeshes, buildHandAndFlash, SPIN_WEAPONS } from './viewmodel/weaponsGeo.js';
import { darkMat } from './viewmodel/weaponKit.js';
import { javelinGeometry,teraflintGeometry,TERAFLINT_MATERIAL } from '../effects/projectileVisuals.js';
import { getProjectileConfig } from '../projectiles/index.js';
import { muzzleZFor } from './viewmodel/weaponVisual.js';
import * as vm from './vmGhost.js';
import { kickF, stepKickSpring } from './vmKick.js';
import { VmEnvelopes } from './vmEnvelopes.js';
import { VmBaked } from './vmBaked.js';
import { mergeWeaponStatics } from './viewmodel/vmMerge.js';
import { Logger } from '../core/Logger.js';
import { GAME_ASPECT } from '../core/renderer.js';
import { BLOOM_LAYER, EMIT_GAIN } from '../core/config.js';
// Timing constants live with the envelopes - re-export so Player/fire.ts
// keep importing them from the file they already know.
export { THROW_RELEASE, THROW_TOTAL, SIDEARM_DRAW_TIME, SWING_CONTACT_T, SWING_STRIKE_T } from './vmEnvelopes.js';

// Port of Assets/Scripts/WeaponSway.cs (Unity FPS_Test) - mouse-lag sway,
// velocity offset, perlin-ish bob, and landing dip.
const SWAY_AMOUNT = 0.02;
const SWAY_MAX = 0.03;
const VEL_AMOUNT = 0.004;
const VEL_MAX = 0.04;
const BOB_SPEED = 4;
const BOB_HEIGHT = 0.006;
const FALL_THRESHOLD = 10;
const FALL_MULT = 0.004;
const FALL_MAX = 0.08;

const REST_POS = new THREE.Vector3(0.25, -0.28, -0.45);
const yieldFrame = (): Promise<void> => new Promise((r): void => { setTimeout(r, 0); });

/** Builder-baked geometry constants for the bolt bow - kept on the
 *  weapon group's userData so the tick can re-solve the string pose
 *  without importing the builder module. */
interface BowGeom {
  armZ: number; camDist: number; camR: number;
  latchZ: number; latchY: number; firedZ: number;
}

const THROW_DIP_Y = -0.22;
const THROW_DIP_Z = 0.06;
const THROW_DIP_ROT = -0.12; // slight muzzle-down tilt, gun stays level-ish
const THROW_DIP_ROLL = 0.18; // rolls outward, weapon tips to the right

const SWITCH_DIP_Y = -0.34;
const SWITCH_DIP_ROT = -0.35; // muzzle tips down as it holsters

// Manual-det inactive pose: shallow on purpose - the gun drops just
// enough to read INACTIVE while staying inside the viewport, muzzle
// tipping down. The full holster dip would sink it past the frustum
// floor (rest y already sits near the bottom edge at this depth).
const EMPTY_DIP_Y = -0.03;
const EMPTY_DIP_Z = 0.05; // pulls toward the camera - bigger in frame, not sunk
const EMPTY_DIP_ROT = -0.3;
const LB_CANT_Y = -0.1; // undrawn bow rides low, out of the ski sightline
const LB_DRAW_Y = 0.12;  // drawn bow rises so the nock/arrow line sits in frame - watching the arrow come back IS the draw feedback
const LB_DRAW_X = -0.09; // and slides toward center, same reason
const LB_CANT_ROLL = -0.27; // outward cant - the bow leans AWAY from the screen center, keeping the ski sightline clean. ~15.5deg idle, ~29deg at full draw (the 1+raise*0.9 commitment deepening)
const LB_SNAP_ROCK = 0.52; // rad of bow-body roll per unit sway - 30deg peak forward pitch at full draw (user 2026-12-17: pushing it theatrical to find the ceiling - 15 read too small)

const PUNCH_X = 0.18;    // gun swings right
const PUNCH_Y = -0.3;    // and deep - nearly holstered, not a recoil
const PUNCH_Z = 0.06;
const PUNCH_ROLL = 0.5;
const PUNCH_ROT = -0.35; // muzzle tips DOWN (negative like switch) - butt-up sweep, never recoil-up
const THRUST_Z = -0.21;  // the lance jabs ~21cm - nearly half the gun length
const THRUST_Y = -0.015;
const THRUST_ROT = -0.05; // slight nose-down drive - tip stays on the aim line
// The melee swing HOLSTERS the gun (the envelope hides it) instead of
// dipping it - a group dip would drag the hammer with it, and the
// hammer's poses are authored in group-rest space.
const SWING_DIP_Y = -0.34;  // sidearm-style holster dip while the hammer swings
const SWING_DIP_ROT = -0.35; // muzzle tips down - same lower→raise read as a swap

export class ViewModel {
  readonly group: THREE.Group;
  // Keyed by WeaponType - the array order used to collide with the enum
  // (Chaingun=3 showed the mortar mesh, Railgun=9 indexed past the end).
  weapons = new Map<number, THREE.Group>(); // public - envelopes swap visibility
  // Empty node parked at each weapon's muzzle - world position IS the
  // attachment point for beam VFX, so the bolt tracks sway/kick exactly.
  private muzzleNodes = new Map<number, THREE.Object3D>();
  // Muzzle Z per weapon (model space) - lives in weaponVisual.ts so the
  // flash sits AT the bore; read through muzzleZFor()/muzzleZ().
  /** Per-weapon rotary spin clusters (chaingun/autocannon) - keyed by
   *  weaponType. Public - VmBaked reseats the chaingun bake's pivot. */
  spinGroups = new Map<number, THREE.Group>();
  /** The ACTIVE weapon's spin cluster - all spin consumers read through
   *  here; a holstered rotary's barrels stay put. */
  get chainBarrels(): THREE.Group | null { return this.spinGroups.get(this.activeWeapon) ?? null; }
  // Bore axis in the SPIN NODE's local space - procedural barrels run
  // along -Z, but an adopted bake node carries Blender's export axes, so
  // a blind rotation.z cartwheels the triad. Computed at adoption.
  spinAxis = new THREE.Vector3(0, 0, -1); // public - VmBaked recomputes bore axes
  spinVel = 0;
  /** Sliding-barrel kick (howitzer): slideKickT counts 1→0, slideRef is
   *  the 'slide' child of the active weapon (set in vmKick). */
  slideKickT = 0;
  slideDwellT = 0; // seconds held at full recoil travel before ride-out
  slideRef: THREE.Object3D | null = null;
  // spinVel cap lives in vmKick.ts (SPIN_MAX) - it owns the spool.
  activeWeapon = 0; // public - the switch envelope rewrites it at the dip
  private timer = 0;
  private aimBlend = 0;
  private kickAmount = 0;
  kickVel = 0;       // spring velocity - impulse IN, overshoot settle
  kickX = 0;         // sideways kick - flak/melee shudder
  kickRoll = 0;      // per-shot roll - alternating twist reads as torque
  kickDecay = 12;    // per-weapon spring rate
  kickAmp = 1;       // per-weapon muzzle-rise multiplier
  kickBack = 1;      // per-weapon backward-shove multiplier (kickZ scale)
  flashLifeScale = 1;
  flashLightI = 5; // peak intensity of the current pop - set per weapon in kickF
  fistGroup: THREE.Group; // public - the punch envelope flies it
  hammerGroup: THREE.Group; // public - the swing envelope flies it
  // Bow-pose position trail: the group position LERPS toward its target,
  // so zeroing the bow terms in the target does not un-displace the group
  // now - it un-displaces it over ~100ms, dragging the hammer (a group
  // child) mid-swing. The lerp is linear, so the bow share of the filtered
  // position is the filtered bow share: track it with the same weight and
  // subtract it from the hammer. Exact, no tuning. (Hornet emptyDip is the
  // same bug class at a fraction of the size - not worth the channel.)
  private bowTrailX = 0;
  private bowTrailY = 0;
  private baseRotX = 0.04;
  private baseRotZ = 0;
  flashMesh: THREE.Mesh;  // public - the switch envelope re-parks it
  flashMesh2: THREE.Mesh;
  flashMat: THREE.MeshBasicMaterial;
  flashLight: THREE.PointLight;
  flashBaseS = 1;
  flashBaseS2 = 1;
  flashT = 0;
  private static readonly FLASH_LIFE = 0.07; // 1-2 frames feel; >0.15 reads as flamethrower
  private lastFrameYVel = 0;
  private lastFrameVel = new THREE.Vector3();
  private tmpDir = new THREE.Vector3();
  private tmpQuat = new THREE.Quaternion();

  private readonly vmCam: THREE.PerspectiveCamera;

  constructor(camera: THREE.PerspectiveCamera) {
    this.vmCam = camera;
    this.group = new THREE.Group();

    const built = buildWeaponMeshes(this.group, muzzleZFor);
    this.weapons = built.weapons;
    this.muzzleNodes = built.muzzleNodes;
    this.spinGroups = built.spinGroups;
    // Vertex AO is NOT baked here: the bake is 16 raycasts/vertex against an
    // unindexed merged mesh (~1-4s across all weapons), and weapons that end
    // up GLB-swapped discard the result entirely. loadBakedWeapons bakes AO
    // only on weapons whose bake fetch misses - i.e. the ones that actually
    // stay procedural.
    // Streamed weapon AO/GLB bake is fire-and-forget and already
    // amortized (~100ms chunks per weapon via yieldFrame) - safe past
    // the veil; gating it turned a background stream into a serial
    // TTS blocker (~4-5s). Keep the mark, skip pendingHeavy.
    this.baked.load().finally((): void => {
      performance.mark('load:vmBakedDone');
      // P1 pilot: collapse each weapon's static decoration into per-material
      // merged meshes - after bake adoption so adopted (already-merged) GLB
      // structure is what gets walked, and procedural fallbacks merge too.
      // One weapon per macrotask: the whole synchronous merge measured as an
      // ~86ms post-veil hitch even though the bake stream itself is amortized.
      const seen = new Set<THREE.Group>();
      void (async (): Promise<void> => {
        let saved = 0;
        for (const g of this.weapons.values()) {
          if (seen.has(g)) {continue;}
          seen.add(g);
          try { saved += mergeWeaponStatics(g); } catch { /* a weapon that can't merge stays loose */ }
          await yieldFrame();
        }
        performance.mark('load:vmMergeDone');
        Logger.info(`[vmmerge] static-part merge saved ~${saved} vm meshes`);
      })().catch((): void => undefined);
    }).catch((): void => {});

    const hf = buildHandAndFlash(this.group);
    this.fistGroup = hf.fistGroup;
    this.hammerGroup = hf.hammerGroup;
    this.flashMat = hf.flashMat;
    this.flashMesh = hf.flashMesh;
    this.flashMesh2 = hf.flashMesh2;
    // Muzzle light - the half of a retro flash nobody draws: for ~60ms
    // the shot actually LIGHTS the gun and hands. Position is synced to
    // the quad each frame so it still rides the per-weapon muzzle park.
    this.flashLight = new THREE.PointLight(0xFF_FF_FF, 0, 2.2, 2);
    // visible stays TRUE forever - intensity 0 already reads as off, and
    // toggling visibility changes the scene light COUNT, which is a
    // program-key dimension: every first shot recompiled the entire
    // vmScene in the new light configuration (the first-fight hitch).
    // Parent to the always-visible vm group, not the flash quad: an
    // invisible ancestor removes the light from program-key light counts.
    this.group.add(this.flashLight);

    // Bottom-right, mostly centered - Quake guns sit low and fat
    this.group.scale.setScalar(0.8);
    this.group.position.set(this.restX(), REST_POS.y, REST_POS.z);
    this.group.rotation.y = 0.05;
    this.group.rotation.x = this.baseRotX;

    camera.add(this.group);
  }

  // Camera-space muzzle offset for an ARBITRARY weapon - same math as
  // getMuzzleOffset but not tied to whichever weapon is active (the beam
  // keeps welding to the LG emitter during the holster dip).
  muzzleViewPos(wt: number, out: THREE.Vector3): boolean {
    const n = this.muzzleNodes.get(wt);
    if (!n) {return false;}
    n.getWorldPosition(out);
    this.vmCam.worldToLocal(out);
    return true;
  }

  // World-space point where a muzzle node actually RENDERS on screen.
  // The gun draws through vmCam (FOV 55) while the world renders through
  // the main camera (FOV 90) - a raw camera-space offset lands on the
  // wrong ray, which is why the beam visibly detached from the gun tip.
  // Project through vmCam to NDC (the pixel the emitter occupies), then
  // unproject through the main camera → a world point on the main cam's
  // ray through that exact pixel. Anchor and emitter can never disagree.
  muzzleAnchorWorld(wt: number, cam: THREE.Camera, out: THREE.Vector3): boolean {
    // vmCam's quaternion is only synced inside renderFrame - mid-update it
    // still holds LAST frame's rotation, so fast turns leave the anchor a
    // frame behind the rendered gun. Sync it here to this frame's truth.
    this.vmCam.quaternion.copy(cam.quaternion);
    this.vmCam.updateMatrixWorld();
    if (!this.muzzleViewPos(wt, out)) {return false;}
    out.applyMatrix4(this.vmCam.projectionMatrix); // view space → NDC
    cam.updateMatrixWorld();
    out.unproject(cam); // NDC → world along the main camera's ray
    return true;
  }

  /** Same round-trip for a live NODE (e.g. the LG emitter ball): syncs
   *  vmCam to this frame's camera FIRST, then reads the node's world
   *  transform - reading it before the sync bakes last frame's rotation
   *  into the position and the anchor detaches under fast turns. */
  anchorNodeWorld(node: THREE.Object3D, cam: THREE.Camera, out: THREE.Vector3): boolean {
    this.vmCam.quaternion.copy(cam.quaternion);
    this.vmCam.updateMatrixWorld();
    node.getWorldPosition(out); // ancestors recompute under the FRESH vmCam
    this.vmCam.worldToLocal(out);
    out.applyMatrix4(this.vmCam.projectionMatrix);
    cam.updateMatrixWorld();
    out.unproject(cam);
    return true;
  }

  /** Same round-trip for an arbitrary vm-space point (e.g. the emitter
   *  ball's world position): renders where the point sits on screen
   *  through vmCam, then back out through the main camera's ray. */
  anchorWorldPoint(vmWorld: THREE.Vector3, cam: THREE.Camera, out: THREE.Vector3): boolean {
    this.vmCam.quaternion.copy(cam.quaternion);
    this.vmCam.updateMatrixWorld();
    out.copy(this.vmCam.worldToLocal(vmWorld));
    out.applyMatrix4(this.vmCam.projectionMatrix);
    cam.updateMatrixWorld();
    out.unproject(cam);
    return true;
  }

  // Per-weapon fire feel: [decay, sideways jitter, flashColor, flashScale, flashLife, rise]
  // Same spring everywhere - only the impulse shape changes per weapon,
  // the Quake approach: one damped oscillator, re-triggered per shot.
  // `rise` scales muzzle-up pitch + back-thrust so weapons differ in
  // character, not just shove depth (mortar heaves, pistol snaps).
  kick(strength = 1): void {
    kickF(this, strength);
    if (SPIN_WEAPONS.has(this.activeWeapon)) {this.startBarrelKick();}
    if (this.activeWeapon === WeaponType.Disc || this.activeWeapon === WeaponType.Implodisc || this.activeWeapon === WeaponType.FastDiscLauncher) {
      // Spinfusor fake: the chambered disc IS the projectile - it's gone
      // the instant the shot breaks. The NEXT disc slides forward out of
      // the breech into the slit during the refire gap.
      if (!this.discAmmo) {this.discAmmo = this.weapons.get(this.activeWeapon)?.getObjectByName('discAmmo') ?? null;}
      if (this.discAmmo) { this.discAmmo.visible = false; this.discT = 0; }
    }
    if (vmTypeOf(this.activeWeapon) === WeaponType.BoltLauncher) {
      // Crossbow fake: the chambered bolt is the projectile - gone the
      // instant the shot breaks; the drum indexes one station and the
      // next bolt feeds up into the channel during the refire gap.
      this.initBowParts();
      const p = this.bowParts;
      if (p?.bolt) { p.bolt.visible = false; this.bowT = 0; }
      if (p?.drum) {p.drum.rotation.x += Math.PI / 4;} // 8 stations
    }
  }

  private bowParts: {
    bolt: THREE.Object3D | null; drum: THREE.Object3D | null;
    string: THREE.Object3D | null; armL: THREE.Object3D | null; armR: THREE.Object3D | null;
    strL: THREE.Object3D | null; strR: THREE.Object3D | null;
    geom: BowGeom | null;
  } | null = null;
  private bowT = -1; // <0 idle; >=0 s since the shot ejected the chambered bolt
  private static readonly BOW_HIDE = 0.05;
  private static readonly BOW_SLIDE = 0.4;  // drum→channel feed travel
  private static readonly BOW_DRAW = 1;   // slow re-cock after the snap
  private static readonly UP_Y = new THREE.Vector3(0, 1, 0);
  private strA = new THREE.Vector3();
  private strB = new THREE.Vector3();
  private strD = new THREE.Vector3();
  /** Chambered-spear prop (stats.loadable): the rammed shell sits in
   *  the BoltLauncher's bolt groove, blade past the prod. It parents to
   *  the weapon group so swap envelopes hide/reveal it with the gun -
   *  a chamber survives a holster and the spear is there on swap-back. */
  private loadedSpearProp: THREE.Mesh | null = null;
  private loadedTipProp: THREE.Mesh | null = null;
  setLoadedSpear(visible: boolean, shellWt?: number): void {
    // Which prop the press arms depends on the shell: javelin rams the
    // BoltLauncher's groove, impact sticks on the longbow's arrow tip.
    // Legacy callers pass no shell - the javelin was the first chamber.
    const tip = shellWt !== undefined && getWeaponStats(shellWt)?.loadable?.tip === true;
    if (visible && tip) {
      if (!this.loadedTipProp) {
        const host = this.weapons.get(WeaponType.Longbow);
        const inner = host?.getObjectByName('bowArrowInner');
        if (!inner) {return;}
        // Parents INTO the arrow's scaled inner group so the nade rides
        // the nock per-frame for free. Inner scale is 0.52 - radii and
        // offsets below are pre-divided for it. Apex sits at z -0.97 in
        // inner units: the ball swallows the bodkin, tip poking through.
        // Same read as the thrown nade: hot emissive core + additive
        // corona on the bloom layer (the thrown one's glow shell) - a
        // lone emissive ball shades but never halos, which is why the
        // chambered prop read dead next to the live throw.
        // Same object as the thrown shell: the shared teraflint bake
        // (crust plates over hot core) scaled to the vm ball - recolors
        // and reshapes land in one place for all three reads. Palette
        // still drives the corona halo off the shell's config.
        const tipCfg = shellWt === undefined ? undefined : getProjectileConfig(shellWt);
        const glowCol = tipCfg?.glowColor ?? 0x44_FF_EE;
        const m = new THREE.Mesh(teraflintGeometry(), TERAFLINT_MATERIAL);
        m.scale.setScalar(0.4); // bake radius 0.25 -> vm ball 0.1 inner units
        m.position.set(0, 0, -0.9);
        m.layers.enable(BLOOM_LAYER);
        const corona = new THREE.Mesh(
          new THREE.SphereGeometry(0.16, 12, 10),
          new THREE.MeshBasicMaterial({ color: new THREE.Color(glowCol).multiplyScalar(EMIT_GAIN), transparent: true, opacity: 0.28, depthWrite: false, blending: THREE.AdditiveBlending, fog: false })
        );
        corona.layers.enable(BLOOM_LAYER);
        m.add(corona);
        inner.add(m);
        this.loadedTipProp = m;
      }
      if (this.loadedTipProp) {this.loadedTipProp.visible = true;}
      return;
    }
    if (!visible && this.loadedTipProp) {this.loadedTipProp.visible = false;}
    if (visible && !tip && !this.loadedSpearProp) {
      const host = this.weapons.get(WeaponType.BoltLauncher);
      if (!host) {return;}
      const m = new THREE.Mesh(javelinGeometry(), darkMat);
      m.rotation.y = Math.PI;   // geo apex rides +Z; flip so the blade pokes past the prod
      m.scale.setScalar(0.4);   // vm props aren't to scale - this reads oversized, not clownish
      m.position.set(0, 0.02, -0.8); // deep in the groove but the head clears the prod
      host.add(m);
      this.loadedSpearProp = m;
    }
    if (this.loadedSpearProp) {this.loadedSpearProp.visible = visible && !tip;}
  }

  /** The kick+punch share of this frame's group transform - public so
   *  gunlab's inspect anchor (parked outside vm.group) can ride it. */
  readonly kickDeltaPos = new THREE.Vector3();
  kickDeltaRotX = 0;
  kickDeltaRotZ = 0;
  /** Full pose delta from rest (sway/bob/fall/kick/dips/punch), measured
   *  AFTER the group writes - external consumers (gunlab inspect anchor)
   *  mirror this so detached copies of the weapon do everything the
   *  viewmodel does, not just recoil. */
  readonly poseDeltaPos = new THREE.Vector3();
  poseDeltaRotX = 0;
  poseDeltaRotZ = 0;

  /** Horizontal rest offset scaled by the visible crop - the world
   *  renders a canonical 16:9 frame and the window center-crops it
   *  (GAME_ASPECT), so a portrait window only shows the middle ~26% of
   *  the frame horizontally: the gun's fixed camera-space x leaves the
   *  view entirely. Scaling x by the visible fraction keeps the same
   *  screen position; wide windows (>=16:9) are untouched. */
  private restX(): number {
    const winAspect = window.innerWidth / window.innerHeight;
    return REST_POS.x * Math.min(1, winAspect / GAME_ASPECT);
  }

  private discAmmo: THREE.Object3D | null = null;
  private discT = -1; // <0 idle; >=0 ms since the shot ejected the chambered disc
  private static readonly DISC_HIDE = 0.06;  // blink gap before the reload slide
  // ~75% of DISC_RATE (1.0s) total - a lazy feed reads as machinery, and
  // a fast snap would be invisible behind the kick anyway.
  private static readonly DISC_SLIDE = 0.69; // breech→slit travel
  private static readonly DISC_BACK = 0.2;   // park depth inside the breech

  // Chaingun per-shot tell: knock the TOP barrel (the one feeding) back a
  // beat, spring it home before the next round. At full spin it's ~mush -
  // a barrel holds top for ~50ms - but it reads during spin-up.
  private barrelKickIdx = -1;
  private barrelKickT = 0;
  private startBarrelKick(): void {
    if (!this.chainBarrels) {return;}
    const phi = -((this.chainBarrels.userData.spin as number | undefined) ?? 0); // rotateOnAxis runs about local -Z
    let bi = -1, by = -Infinity;
    this.chainBarrels.children.forEach((c, i): void => {
      if (!c.userData.barrel) {return;}
      const y = c.position.x * Math.sin(phi) + c.position.y * Math.cos(phi);
      if (y > by) { by = y; bi = i; }
    });
    this.barrelKickIdx = bi;
    this.barrelKickT = 0.08;
  }

  /** Camera-space muzzle OFFSET of the active weapon (gun sway/kick/bob
   *  included, camera rotation STRIPPED OUT). The gun group is a child of
   *  vmCam, so a raw getWorldPosition bakes vmCam's rotation into the
   *  result - and vmCam's quaternion is only refreshed inside renderFrame,
   *  which makes it one frame stale to any caller in the update pass.
   *  worldToLocal cancels whatever rotation it carries, yielding the true
   *  local offset; callers rotate by the CURRENT main-camera quaternion
   *  and add the camera position. False for model-less weapons. */
  getMuzzleOffset(out: THREE.Vector3): boolean {
    const n = this.muzzleNodes.get(this.activeWeapon);
    if (!n) {return false;}
    n.getWorldPosition(out);
    this.vmCam.worldToLocal(out); // strip stale camera rotation → pure offset
    return true;
  }

  /** Dip-cycle family (throw/switch/punch envelopes) - own file
   *  (vmEnvelopes.ts); the public triggers stay as delegates. */
  private env = new VmEnvelopes(this);
  private baked = new VmBaked(this);
  muzzleZ(wt: number): number { return muzzleZFor(wt); }

  /** Re-park a weapon's muzzle node on a model feature (e.g. the LG's
   *  emitter ball) so every consumer of the node - beam anchor, flash -
   *  tracks the authored geometry instead of the tuned constant. */
  parkMuzzleAt(wt: number, worldPos: THREE.Vector3): boolean {
    const n = this.muzzleNodes.get(wt);
    if (!n?.parent) {return false;}
    n.parent.updateWorldMatrix(true, false);
    n.position.copy(n.parent.worldToLocal(worldPos.clone()));
    return true;
  }

  /** Flash park point in GROUP space - the muzzle NODE's real position
   *  plus a small forward push past the bore face. z-only parking left
   *  the quads on the group axis (x=0,y=0): for guns whose bore sits
   *  off-axis the flash rendered buried inside the body, never visible. */
  muzzleGroupPos(wt: number, out: THREE.Vector3): boolean {
    const n = this.muzzleNodes.get(wt);
    if (!n) {return false;}
    n.updateWorldMatrix(true, false);
    n.getWorldPosition(out);
    this.group.worldToLocal(out); // strip camera - pure group-space point
    out.z -= 0.04; // proud of the bore face - a flush quad occludes/z-fights
    return true;
  }

  startThrow(timeScale = 1): void {
    this.env.startThrow(timeScale);
  }

  startThrowAt(elapsed: number, timeScale = 1): void {
    this.env.startThrowAt(elapsed, timeScale);
  }

  cancelThrow(): void {
    this.env.cancelThrow();
  }

  draw(): void {
    this.env.draw();
  }

  // Cloak ghosting - flat alpha fade on the gun materials PLUS an animated
  // scanline shell cloned over the active weapon (effects/cloakShell.ts).
  // Length-nonzero doubles as the "cloaked" flag for VmBaked.
  ghostMats: // public - VmBaked joins bakes mid-cloak
   { m: THREE.Material; opacity: number; transparent: boolean; depthWrite: boolean; cloakOp: number }[] = [];
  cloakShells: THREE.Object3D[] = []; // userData.pairs/src + shared .mat
  // Shoot-reveal probe - main.ts wires it to shootRevealed(lastFireAt) so
  // the FP gun re-solidifies exactly while enemies can see it.
  revealNow: (() => boolean) | null = null;
  revealBlend = 0; // smoothed 0..1 - the reveal overlay eases instead of strobing
  // Cloak on/off is a driven transition, not an edge: setGhost retargets
  // cloakTarget, updateShieldShells walks cloakT toward it over 500ms.
  cloakT = 0;
  cloakTarget = 0;

  ghostify(m: THREE.Material): void { vm.ghostify(this, m); } // public - VmBaked
  setGhost(on: boolean): void { vm.setGhost(this, on); }
  // Energy shield, first-person read: the same hex+fresnel field that wraps
  // the third-person bubble crawls over the gun's surface.
  shieldShells: THREE.Object3D[] = []; // public - switch envelope re-wraps
  shellColor = 0x66_CC_FF;
  setShield(on: boolean, color = 0x66_CC_FF): void { vm.setShield(this, on, color); }
  // Medkit reuses the gun shell - same field, green read.
  setMend(on: boolean): void { vm.setShield(this, on, 0x3F_DD_6F); }
  /** Tick the field animation on the gun shells (called from update). */
  updateShieldShells(dt: number): void { vm.updateShieldShells(this, dt); }

  punch(landed = false): void {
    this.env.punch(landed);
  }

  /** Forward jab - the shocklance's discharge pose; bolt times to the apex. */
  thrust(): void {
    this.env.thrust();
  }

  /** Hammer swing - the melee prop chops down-left through the crosshair
   *  while the gun is holstered. */
  swing(landed = false): void {
    this.env.swing(landed);
  }

  /** True while the live swing is the mirrored backswing - fire.ts reads
   *  this right after swing() to flip the smear tilt with the hammer. */
  get swingMirrored(): boolean { return this.env.swingMirrored; }

  switchWeapon(index: number): void {
    this.env.switchWeapon(index);
  }

  /** Magazine reload dip - durS is the reload's whole length, the raise
   *  lands exactly when the mag is ready (vmEnvelopes owns the shape). */
  /** Manual-det dry-mag pose target (0..1) - set per-frame by the game
   *  loop from the ammo pool; lerped in update(). 1 = fully empty. */
  emptyDipTarget = 0;
  private emptyDip = 0;
  /** Longbow draw state - set per-frame by the game loop from the
   *  player's banked draw: -1 idle (bow rides canted/low), 0..1 the
   *  charge fraction while held. Presentation only - the server owns
   *  what the charge actually pays. */
  bowCharge = -1;
  /** True while a cancel reverse is playing (the probe's positive fraction
   *  comes from the uncock stamp, not a live bank) - the pose lowers the
   *  bow WHILE the string reverses, the mirror of raise-and-draw. */
  bowUncocking = false;
  lbRaise = 0;
  lbChargeVis = 0; // visual copy of the draw: on loose the real charge dies in one frame, but a 1-frame string jump is invisible - the snap needs a few frames of fast travel to read as a SNAP
  lbPrevProbe = -1;  // last frame's bowCharge - loose-edge detection in vmLongbowTick
  lbSnapT = 0;       // seconds since the loose edge, 0 = not snapping - drives the limb buzz
  lbSnapAmp = 0;     // charge the loose happened at - scales the buzz
  lbSway = 0;        // whole-bow rock computed in vmLongbowTick - the release throws the bow forward then it rebounds, slower than the limb buzz
  lbUncockVis = -1;  // uncock theater: captured charge level while the lower-then-hide-then-undraw sequence runs, -1 = no theater
  lbHold = 0; // post-loose pose hold: the bow stays up through the string snap, THEN lowers - lowering concurrent with the snap read as the whole shot deflating

  startReload(durS: number): void {
    this.env.startReload(durS);
  }

  update(
    dt: number,
    lookDeltaX: number, // radians turned this frame (yaw)
    lookDeltaY: number, // radians turned this frame (pitch)
    playerVel: THREE.Vector3,
    camera: THREE.PerspectiveCamera,
    firing = false
  ): void {
    // Firing steadies the gun: lateral velocity sway and walk-bob damp
    // toward zero while the trigger's hot, so strafing under fire stops
    // waddling the weapon side to side.
    this.aimBlend += ((firing ? 1 : 0) - this.aimBlend) * Math.min(dt * 10, 1);
    const hold = 1 - this.aimBlend * 0.85;
    // tmpQuat is the inverse camera rotation - shared by sway and landing-dip
    // world->camera-space conversions
    camera.getWorldQuaternion(this.tmpQuat).invert();
    // Mouse sway - weapon lags behind look direction
    let moveX = THREE.MathUtils.clamp(-lookDeltaX * SWAY_AMOUNT * 60, -SWAY_MAX, SWAY_MAX);
    let moveY = THREE.MathUtils.clamp(-lookDeltaY * SWAY_AMOUNT * 60 - playerVel.y / 5000, -SWAY_MAX, SWAY_MAX);

    // World velocity offset in camera space (moving forward dips the gun)
    this.tmpDir.copy(playerVel).multiplyScalar(VEL_AMOUNT);
    const len = Math.min(this.tmpDir.length(), VEL_MAX);
    this.tmpDir.normalize().multiplyScalar(len);
    this.tmpDir.applyQuaternion(this.tmpQuat); // world -> camera local
    // forward motion converts to slight downward push
    const fwdToVert = Math.max(0, this.tmpDir.z * -1); // -z is forward
    moveX -= this.tmpDir.x * hold;
    moveY -= this.tmpDir.y - fwdToVert;

    // Cheap perlin-ish bob (layered sines, close enough at this amplitude)
    this.timer += BOB_SPEED * dt;
    const bobX = (Math.sin(this.timer) * 0.6 + Math.sin(this.timer * 1.73) * 0.4) * BOB_HEIGHT * hold;
    const bobY = (Math.cos(this.timer * 0.87) * 0.6 + Math.cos(this.timer * 1.31) * 0.4) * BOB_HEIGHT * hold;

    // Landing dip - big downward vel changes kick the gun
    let fallX = 0, fallY = 0, fallZ = 0;
    const velJump = playerVel.y - this.lastFrameYVel;
    if (velJump >= FALL_THRESHOLD) {
      this.tmpDir.copy(this.lastFrameVel).normalize().multiplyScalar(
        Math.min(velJump * FALL_MULT, FALL_MAX)
      ).applyQuaternion(this.tmpQuat);
      fallX = this.tmpDir.x; fallY = this.tmpDir.y; fallZ = this.tmpDir.z;
    }

    // Substep the recoil spring so low-FPS frames can't destabilize it.
    this.kickAmount = stepKickSpring(this.kickAmount, this, dt);
    this.kickX *= Math.exp(-dt * this.kickDecay * 1.4); // jitter settles faster than the shove
    const kickZ = this.kickAmount * 0.55 * this.kickBack;
    const kickY = this.kickAmount * 0.12 * (this.kickAmp < 0 ? -1 : 1); // amp sign carries the vertical direction too - a negative-amp weapon (longbow's dead-release) jerks DOWN bodily, not nose-down-drift-up
    const { dip, switchDip, punch, thrust, swing, reload } = this.env.tick(dt);
    // The reload dip rides the switch pose constants - lower down, back
    // when ready is the same read as a holster/draw cycle.
    // Manual-det empty pose: a dry Hornet sits half-lowered until the
    // detonation press - the gun reads INACTIVE without leaving the
    // viewport, which is the whole "your charges are armed, the trigger
    // is the reload key" tell. External target, lerped here.
    this.emptyDip += (this.emptyDipTarget - this.emptyDip) * Math.min(dt * 8, 1);
    // Longbow carry pose: undrawn the bow rides low and canted out of
    // the sightline (Hanzo's carry - at ski speed the frame real estate
    // is the cost). Starting a draw swings it up into frame over
    // ~150ms, so the draw state is peripheral-vision readable.
    const isLb = vmTypeOf(this.activeWeapon) === WeaponType.Longbow;
    tickLongbowPose(this, dt, isLb);
    // Cant is a HOLD style, not a carry pose: traditional/instinctive
    // archers keep the same cant through the draw (consistency IS the
    // form), it even deepens a touch at full commitment. Only the
    // vertical lift fades - that one was the carry pose.
    // Hammer poses are authored in group-rest space - but hammerGroup
    // rides this.group, so every bow carry/draw contribution on the
    // group transform warps the melee chop angle. Fade them out over
    // the swing: the bow straightens as it holsters, and the chop is
    // the same arc for every weapon in the game.
    // Step, not fade: rotation writes are instant, so a stepped mask un-cants
    // the frame in one frame instead of unrolling it under the hammer during
    // the load. The bow is already dropping offscreen - the snap is invisible.
    const meleeMask = swing > 0 ? 0 : 1;
    const lbLift = isLb ? (1 - this.lbRaise) * meleeMask : 0;
    const lbCant = isLb ? (1 + this.lbRaise * 0.9) * meleeMask : 0;
    const lbDrawM = isLb ? this.lbRaise * meleeMask : 0;
    const lowDip = Math.max(switchDip, reload);
    const totalDip = Math.max(dip, lowDip);

    const target = this.tmpDir.set(
      this.restX() + moveX + bobX + fallX + this.kickX * this.kickAmount + punch * PUNCH_X + lbDrawM * LB_DRAW_X,
      REST_POS.y + moveY + bobY + fallY + kickY + dip * THROW_DIP_Y + lowDip * SWITCH_DIP_Y + this.emptyDip * EMPTY_DIP_Y + punch * PUNCH_Y + thrust * THRUST_Y + lbLift * LB_CANT_Y + lbDrawM * LB_DRAW_Y,
      REST_POS.z + fallZ + kickZ + dip * THROW_DIP_Z + this.emptyDip * EMPTY_DIP_Z + punch * PUNCH_Z + thrust * THRUST_Z
    );
    // Kick contribution isolated for inspect consumers: the recoil is
    // written into vm.group's transform, but gunlab's inspect anchor
    // parks the weapon OUTSIDE vm.group - copy the delta onto the anchor.
    this.kickDeltaPos.set(this.kickX * this.kickAmount + punch * PUNCH_X,
      kickY + punch * PUNCH_Y + thrust * THRUST_Y, kickZ + punch * PUNCH_Z + thrust * THRUST_Z);
    this.kickDeltaRotX = this.kickAmount * 0.7 * this.kickAmp + punch * PUNCH_ROT + thrust * THRUST_ROT;
    this.kickDeltaRotZ = punch * PUNCH_ROLL + this.kickRoll * this.kickAmount;
    // Snap fast to the kicked pose so the punch is actually visible
    const posK = Math.min(dt * 20, 1);
    this.group.position.lerp(target, posK);
    // Same filter, bow terms only - linearity makes this the exact bow
    // share of the group's filtered position.
    this.bowTrailX += (lbDrawM * LB_DRAW_X - this.bowTrailX) * posK;
    this.bowTrailY += (lbLift * LB_CANT_Y + lbDrawM * LB_DRAW_Y - this.bowTrailY) * posK;
    // Muzzle rise is the readable half of a kick - pitch up hard
    // (×0.55, was 0.28 → ~10° at full strength, mortar/cannon more)
    this.group.rotation.x = this.baseRotX + this.kickAmount * 0.7 * this.kickAmp + dip * THROW_DIP_ROT + lowDip * SWITCH_DIP_ROT + this.emptyDip * EMPTY_DIP_ROT + punch * PUNCH_ROT + thrust * THRUST_ROT + (isLb ? this.lbSway * LB_SNAP_ROCK : 0);
    this.group.rotation.z = this.baseRotZ + totalDip * THROW_DIP_ROLL + punch * PUNCH_ROLL
      + this.kickRoll * this.kickAmount + lbCant * LB_CANT_ROLL;
    // Post-write truth: lerped position and instant rotations resolve to
    // the group's actual transform - that delta IS the pose.
    this.poseDeltaPos.copy(this.group.position);
    this.poseDeltaPos.x -= this.restX(); this.poseDeltaPos.y -= REST_POS.y; this.poseDeltaPos.z -= REST_POS.z;
    this.poseDeltaRotX = this.group.rotation.x - this.baseRotX;
    this.poseDeltaRotZ = this.group.rotation.z - this.baseRotZ;

    this.tickMeleeHolster(swing, isLb);

    this.tickChainBarrels(dt);
    this.tickBarrelSlide(dt);
    this.tickDiscAmmo(dt);
    this.tickBow(dt);
    tickLongbow(this);

    // Flash decay - sqrt curve: bright spike, fast falloff. The two quads
    // grow/shrink in opposite directions (Effekseer's recipe - mirrored
    // envelopes read as an event, identical ones read flat), and the
    // muzzle light dies on the same curve. The light is parented to the
    // stable vm group for light-count stability, so it follows the quad's
    // muzzle park explicitly.
    this.flashLight.position.copy(this.flashMesh.position);
    if (this.flashT > 0) {
      this.flashT -= dt;
      const k = Math.max(this.flashT / (ViewModel.FLASH_LIFE * this.flashLifeScale), 0);
      this.flashMat.opacity = Math.sqrt(k);
      this.flashLight.intensity = this.flashLightI * k;
      this.flashMesh.scale.setScalar(this.flashBaseS * (1 + (1 - k) * 0.9));
      this.flashMesh2.scale.setScalar(this.flashBaseS2 * (0.4 + k * 0.6));
      if (this.flashT <= 0) {
        this.flashMesh.visible = false;
        this.flashMesh2.visible = false;
      }
    }

    // Shell/twin sync runs LAST: the copy must read this frame's final
    // sway/bob/swing transforms, not pre-write ones. Up top the pairing
    // rendered one frame stale - on a perpetually swaying viewmodel that
    // is a constant skin-vs-depth-twin misalignment: the z-fight flicker.
    this.updateShieldShells(dt);
    this.lastFrameYVel = playerVel.y;
    this.lastFrameVel.copy(playerVel);
  }

  /** Sliding barrel (howitzer): kick snaps it in ~40ms, then it rides
   *  back out on the fireInterval-ish clock - artillery recoil travel. */
  private tickBarrelSlide(dt: number): void {
    const s = this.slideRef;
    if (!s || this.slideKickT <= 0) {
      if (s) {s.position.z = s.userData.baseZ as number; this.slideRef = null;}
      return;
    }
    // Hold the slam: dwell ~0.3s at full travel so the retract registers,
    // then the slow hydraulic ride-out (0.3/s) on the reload clock.
    if (this.slideDwellT > 0) {
      this.slideDwellT -= dt;
      s.position.z = (s.userData.baseZ as number) + 0.78;
      return;
    }
    this.slideKickT = Math.max(0, this.slideKickT - dt * 0.3);
    const k = this.slideKickT;
    s.position.z = (s.userData.baseZ as number) + k * k * 0.78; // rides back until the muzzle rings nearly kiss the receiver
  }

  /** Chaingun cluster tick - spin decay (~0.7s coast after firing stops)
   *  plus the per-barrel recoil spring: the knocked barrel rides back on
   *  its own short envelope, independent of the whole-gun kick. */
  /** Melee swing holster - the dip rides the WEAPON's own transform,
   *  not this.group: hammerGroup is a group child, so a group-level
   *  dip would drag the hammer's swipe off the crosshair with the gun.
   *  Also un-drags the hammer by the bow pose's filtered position
   *  trail - see bowTrailX/Y. */
  private tickMeleeHolster(swing: number, isLb: boolean): void {
    const curWeapon = this.weapons.get(this.activeWeapon);
    if (curWeapon) {
      const base = curWeapon.userData as { baseY?: number; baseRotX?: number; baseX?: number };
      if (base.baseY === undefined) { base.baseY = curWeapon.position.y; base.baseRotX = curWeapon.rotation.x; base.baseX = curWeapon.position.x; }
      // The bow is TALL and already rides the right edge: a small push
      // right plus the deep drop walks it fully offscreen, no big travel
      // needed. This is the weapon-local channel precisely so the deep
      // dip can scale per weapon without ever touching the hammer arc.
      if (isLb) {
        curWeapon.position.x = (base.baseX ?? 0) + swing * 0.65;
        curWeapon.position.y = base.baseY + swing * SWING_DIP_Y * 2.4;
        curWeapon.rotation.x = (base.baseRotX ?? 0) + swing * SWING_DIP_ROT * 1.9;
      } else {
        curWeapon.position.y = base.baseY + swing * SWING_DIP_Y;
        curWeapon.rotation.x = (base.baseRotX ?? 0) + swing * SWING_DIP_ROT;
      }
    }
    // The envelope rewrites the hammer's position every frame the swing
    // is live (swing > 0 exactly covers that), so subtracting the trail
    // here can never accumulate on the parked prop.
    if (swing > 0) {
      // Mirrored backswing: the envelope's camera-space mirror already
      // negates the group's drag once, so the un-drag correction flips
      // sign - subtracting again would double the bow share instead of
      // removing it. y has no mirror, it corrects the same way always.
      const sign = this.env.swingMirrored ? -1 : 1;
      this.hammerGroup.position.x -= this.bowTrailX * sign;
      this.hammerGroup.position.y -= this.bowTrailY;
    }
  }

  private tickChainBarrels(dt: number): void {
    if (this.chainBarrels && this.spinVel > 0) {
      this.chainBarrels.rotateOnAxis(this.spinAxis, this.spinVel * dt);
      this.chainBarrels.userData.spin = ((this.chainBarrels.userData.spin as number | undefined) ?? 0) + this.spinVel * dt;
      this.spinVel *= Math.exp(-dt * 4);
      if (this.spinVel < 0.5) {this.spinVel = 0;}
    }
    if (this.barrelKickIdx < 0 || !this.chainBarrels) {return;}
    const b = this.chainBarrels.children[this.barrelKickIdx];
    if (!b) { this.barrelKickIdx = -1; return; }
    this.barrelKickT = Math.max(0, this.barrelKickT - dt);
    const k = this.barrelKickT / 0.08;
    b.position.z = b.userData.baseZ - k * k * 0.06; // squared: snap out, settle home
    if (this.barrelKickT <= 0) { b.position.z = b.userData.baseZ; this.barrelKickIdx = -1; }
  }

  /** Disc rechamber: hidden during the blink gap, then the next disc
   *  slides forward out of the breech into the slit, spinning - ease-out
   *  cubic so it seats with a snap rather than a drift. */
  private tickDiscAmmo(dt: number): void {
    if (this.discT < 0 || !this.discAmmo) {return;}
    this.discT += dt;
    if (this.discT < ViewModel.DISC_HIDE) {return;}
    this.discAmmo.visible = true;
    const k = Math.min((this.discT - ViewModel.DISC_HIDE) / ViewModel.DISC_SLIDE, 1);
    const e = 1 - (1 - k) * (1 - k) * (1 - k);
    this.discAmmo.position.z = ViewModel.DISC_BACK * (1 - e);
    // Rim (r 0.115) is wider than the body apothem (~0.10) - a full-size
    // disc parked deep would leak cyan through the flanks. Spawn it small
    // inside the breech and grow as it slides; the clip is hidden anyway.
    this.discAmmo.scale.setScalar(0.55 + 0.45 * e);
    if (k >= 1) {
      this.discAmmo.position.z = 0;
      this.discAmmo.scale.setScalar(1);
      this.discT = -1;
    }
  }

  /** Crossbow flex + feed. Limbs ride the whole-gun kick spring for free:
   *  releasing tension closes them ~25% of their sweep then the spring
   *  settles them back - a bow's limbs snap forward on release, not back.
   *  Rest pose holds the string DRAWN at the latch; the shot snaps the
   *  vertex forward to the neutral cam line, then the reload window
   *  re-cocks it. String legs re-stretch cam→latch every frame so they
   *  stay glued to the rotating arms. */
  private initBowParts(): void {
    if (this.bowParts) {return;}
    const w = this.weapons.get(WeaponType.BoltLauncher);
    this.bowParts = w ? {
      bolt: w.getObjectByName('bowBolt') ?? null,
      drum: w.getObjectByName('bowDrum') ?? null,
      string: w.getObjectByName('bowString') ?? null,
      armL: w.getObjectByName('armL') ?? null,
      armR: w.getObjectByName('armR') ?? null,
      strL: w.getObjectByName('strLegL') ?? null,
      strR: w.getObjectByName('strLegR') ?? null,
      geom: (w.userData.bowGeom as BowGeom | undefined) ?? null,
    } : null;
  }

  private tickBow(dt: number): void {
    // Legs must be solved from frame one - init used to happen on first
    // fire, leaving the cylinders as unit rods through the model.
    this.initBowParts();
    const p = this.bowParts;
    if (!p) {return;}
    const flex = this.kickAmount;
    let latchOff = -flex * 0.05;
    if (this.bowT >= 0) {
      // Draw cycle: release snaps the limb tips forward almost instantly
      // (~10ms - a released bow jumps, it does not ease), then the reload
      // window slowly re-cocks them to the drawn pose - reads like the
      // string being pulled back, not a spring settling. The string
      // vertex jumps to the neutral cam line then eases back to the latch.
      const snap = Math.min(this.bowT / 0.01, 1);
      const draw = Math.min(Math.max((this.bowT - 0.01) / ViewModel.BOW_DRAW, 0), 1);
      // T is the travel limit: release moves drawn (θ≈109°) → neutral
      // (θ≈90°); a larger factor swings tips PAST perpendicular and the
      // cam/string line goes wrong. f_min ≈ 1.57/1.9.
      const f = 1 - 0.17 * snap * (1 - draw);
      if (p.armL) {p.armL.rotation.y = (p.armL.userData.baseRot ?? 1.9) * f;}
      if (p.armR) {p.armR.rotation.y = (p.armR.userData.baseRot ?? -1.9) * f;}
      latchOff = (this.bowParts?.geom ? this.bowParts.geom.firedZ - this.bowParts.geom.latchZ : -0.27) * snap * (1 - draw);
    } else {
      if (p.armL) {p.armL.rotation.y = (p.armL.userData.baseRot ?? 1.9) * (1 - flex * 0.17);}
      if (p.armR) {p.armR.rotation.y = (p.armR.userData.baseRot ?? -1.9) * (1 - flex * 0.17);}
    }
    if (p.string) {p.string.position.z = latchOff;}
    this.solveBowLegs(p, latchOff);
    this.tickBowBolt(dt, p);
  }

  /** Dynamic string legs: cam breech-side rim → latch vertex, re-solved
   *  per frame in bow space so the legs track the rotating arms. */
  private solveBowLegs(p: NonNullable<typeof this.bowParts>, latchOff: number): void {
    const g = p.geom;
    if (!g) {return;}
    for (const [leg, arm, side] of [[p.strL, p.armL, -1], [p.strR, p.armR, 1]] as const) {
      if (!leg || !arm) {continue;}
      const th = arm.rotation.y;
      const cx = side * 0.07 + (-Math.sin(th)) * g.camDist;
      const cz = g.armZ + (-Math.cos(th)) * g.camDist;
      // attach = cam center pulled camR toward the breech (+z)
      this.strA.set(cx, 0, cz + g.camR);
      this.strB.set(0, g.latchY, g.latchZ + latchOff);
      this.strD.subVectors(this.strB, this.strA);
      const len = this.strD.length();
      if (len > 1e-6) {
        leg.position.copy(this.strA).addScaledVector(this.strD, 0.5);
        leg.scale.set(1, len, 1);
        leg.quaternion.setFromUnitVectors(ViewModel.UP_Y, this.strD.multiplyScalar(1 / len));
      }
    }
  }

  /** Longbow draw cycle. Unlike the crossbow's fire-triggered snap this
   *  is continuous state: the string vertex tracks bowCharge (server-
   *  measured draw, client-clock presentation), the limbs flex forward
   *  as tension builds, and the nocked arrow rides the vertex. Release
   *  needs no snap envelope - a loosed string jumping straight back to
   *  the rest line in one frame IS what a released bow looks like. */
  lbParts: {
    armU: THREE.Object3D | null; armD: THREE.Object3D | null;
    strU: THREE.Object3D | null; strD: THREE.Object3D | null;
    string: THREE.Object3D | null; arrow: THREE.Object3D | null; arrowGlow: THREE.Object3D | null; arrowGlowHalo: THREE.Object3D | null;
    geom: { armY: number; sweep: number; camDist: number; camR: number; nockY: number; nockX?: number; nockZ0: number; drawMax: number; hookZ?: number } | null;
  } | null = null;


  /** Bolt re-chamber: slides forward out of the drum feed on an eased
   *  curve, then bowT keeps counting so the limb/string re-cock finishes
   *  instead of popping back when the bolt seats. */
  private tickBowBolt(dt: number, p: NonNullable<typeof this.bowParts>): void {
    if (this.bowT < 0 || !p.bolt) {return;}
    this.bowT += dt;
    if (this.bowT < ViewModel.BOW_HIDE) {return;}
    p.bolt.visible = true;
    const k = Math.min((this.bowT - ViewModel.BOW_HIDE) / ViewModel.BOW_SLIDE, 1);
    const e = 1 - (1 - k) * (1 - k) * (1 - k);
    p.bolt.position.z = 0.18 * (1 - e); // slides forward out of the drum feed
    if (k >= 1) {p.bolt.position.z = 0;}
    // bolt re-chambers before the draw cycle ends - keep bowT counting
    // so the limb/string re-cock finishes instead of popping back.
    if (this.bowT > 0.08 + ViewModel.BOW_DRAW) {this.bowT = -1;}
  }
}
