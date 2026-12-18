import * as THREE from 'three';

import { GRAVITY, BLOOM_LAYER, EMIT_GAIN } from '../core/config.js';
import { glitch } from '../core/fxDiag.js';
import { hitRadiusAt } from '../../../shared/combat.js';
import { idSeed, jitteredTtl, getWeaponStats, PROJVAR_LOADED, PROJVAR_TIPPED, tipSourceWeapon } from '../../../shared/weapons.js';
import { getProjectileConfig } from './configLookup.js';

import type { Targetable } from '../entities/balls.js';

import type { Terrain } from '../world/terrain.js';
import type { ProjectileConfig } from './types.js';

import { RibbonTrail } from '../effects/RibbonTrail.js';
import { RailSpiral } from '../effects/railSpiral.js';

import { QuarksTrail } from '../effects/vfx.js';
import { urlParams } from '../core/params.js';
import { ShellJerkProbe, shellObs, noteRenderOffset } from './shellObs.js';
import { TrailDriver } from '../effects/vfxRuntime.js';
import { buildProjectileMeshes, updateProjectileMesh, releaseProjectileInstance, syncProjectileInstance, rampInScale, teraflintGeometry, TERAFLINT_MATERIAL } from '../effects/projectileVisuals.js';
import { tickRemote } from './projRemote.js';
import type { ColliderIndex } from '../../../shared/solidWorld.js';
import type { StructureCollider } from '../../../shared/ballSim.js';
import { ProjCollide } from './projCollide.js';
import { EmberWake } from './wakeEmbers.js';
import { waterDomeDrag, type WaterDome } from '../../../shared/deployItems.js';
import { ballGhostPos } from './sweep.js';
import { ProjStuck } from './projStuck.js';
import { drawRope, ROPE_REEL_S } from './projRope.js';
import { getShadows } from '../entities/swarms.js';
import { debugOverlaysOn } from '../ui/hud/indicators.js';
const BEAM_WT = new Set([12, 26, 30, 38]); // Lightning/Repair/HealBeam/Shocklance - intent beams, not shells

const _rayDir = new THREE.Vector3();

/** Backstop fuse - see the age check in updateAlive. */
const ABSOLUTE_TTL_S = 10;
/** Collision catch-up is rate-limited, not burst-repaid: a hitch otherwise
 *  turns its own shell backlog into the next frame's CPU spike. Two cells
 *  per frame still repays wall backlog quickly while the ballistic render
 *  projection keeps free flight visually exact. */
const MAX_CELLS_PER_FRAME = 2;
/** Trail emission hold-off in METERS of travel from birth - spatial, not
 *  seconds: the hold keeps ribbons/droplets out of the muzzle near zone,
 *  and a time hold scales with speed (0.1s = 40 bare meters on a 400m/s
 *  railgun slug). */
const TRAIL_HOLD_M_DEFAULT = 2;
const TRAIL_HOLD_M2_DEFAULT = TRAIL_HOLD_M_DEFAULT * TRAIL_HOLD_M_DEFAULT;
/** Death shrink-out: the shell collapses to a point at the contact over
 *  this window instead of popping out of existence in one frame. */
const DEATH_FADE_S = 0.12;

/** C6 interpolation trail: how far behind the estimated server present
 *  a wire-driven replica renders. Must cover the one-way keyframe
 *  transit plus jitter margin - updated from the measured ping in the
 *  net layer, floored so localhost still interpolates (a zero delay
 *  re-exposes the extrapolation window). */
// 0.35 > 2x the 0.15s bounce-weapon keyframe cadence: the render target
// then always sits inside a CLOSED keyframe pair, never at the hard wall -
// at 0.2 the target rode the wall constantly, freezing until each keyframe
// arrival then stepping (the abysmal jerky-trail class JP saw live).
export let wireInterpDelaySec = 0.35;
export function setWireInterpDelay(sec: number): void {
  wireInterpDelaySec = Math.min(0.5, Math.max(0.08, sec));
}


/**
 * Projectile: client-authoritative hitscan-like projectile with swept collision.
 *
 * Per-frame movement advances the projectile by `vel * dt`. After each move, a
 * swept check is performed against terrain, balls, and remote players. The
 * sweep steps from the previous position to the new position to avoid tunneling
 * through fast-moving targets.
 *
 * Hit detection uses two concentric thresholds:
 *  1. Core (direct hit): distance <= target radius + projectile body radius.
 *     This is the "real" collision and always takes precedence over a wake
 *     hit when encountered within the same sweep.
 *  2. Wake (proxy hit): distance <= target radius + expanding hit radius.
 *     The hit radius grows over the projectile's lifetime (see `hitRadius`),
 *     giving a wider, forgiving hitbox for near misses.
 *
 * Wake hit logic:
 *  - The projectile stores the minimum distance it has ever seen to each target
 *    in `wakeBallDistances` / `wakePlayerDistances`. These maps persist across
 *    frames for the life of the projectile.
 *  - A wake hit is meant to trigger when the projectile has passed the target
 *    and is moving away (distance increasing from the recorded minimum).
 *  - However, because the minimum is stored across frames, a moving target can
 *    leave a stale minimum. If the projectile re-approaches the target while
 *    still outside the core, the old check `d > prevMin` would fire a wake
 *    hit prematurely, before the projectile could reach the core.
 *  - To prevent this, `passedCenter` is recomputed each sweep. It is set when
 *    the current step is farther than the immediately previous step, meaning
 *    the projectile has passed the closest point of this sweep. Wake hits are
 *    only allowed once `d > prevMin` AND `passedCenter` is true.
 *
 * On impact, the projectile records `hitBall`, `directHit`, `hitAccuracy`, etc.,
 * marks itself `exploded`, and the visual effect is handled elsewhere.
 *
 * Trail visuals live in vfx.ts (QuarksTrail) - the batched particle path.
 * (Not a bug: `hitRadius` starts at `hitMin`=0 by design - it's the expanding
 *  WAKE threshold, not the direct-hit radius, and a fresh projectile must not
 *  whack its own shooter. Core hits use the constant `bodyRadius`.)
 */
// Anything swept-collidable that ISN'T a damageable target - currently
// turretter bolts. prevPos = start-of-frame pos so the check is
// segment-vs-segment (both objects moved this frame).
export interface SweepObstacle {
  readonly pos: THREE.Vector3;
  readonly prevPos: THREE.Vector3;
  readonly radius: number;
  /** Optional filter - shield domes let friendly shells sail through.
   *  Presence ALSO overrides the noExplosion guard (a field eats hitscan
   *  slugs too); obstacles without a predicate keep the old behavior. */
  blocks?(p: Projectile): boolean;
  /** Called when this obstacle wins the interception (dome flare). */
  onBlocked?(p: Projectile): void;
}

export class Projectile {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  dead = false;
  exploded = false;
  /** Body-hit blast deferred - local contact suppressed the fake blast;
   *  the wire 'gone' handler paints the authority's real one instead. */
  ghostBodyPop = false;
  /** Which replica pop path ended the shell - carried onto the self-shove
   *  stamp so a kb-pop-div row names the divergence class (painted
   *  contact where the server shell flew on). */
  popClass?: string;
  hitBolt: SweepObstacle | null = null; // mid-air interception - combat turns this into a cookoff blast
  // Pierce (config.pierce): bodies already paid (pid or ball/creature id)
  // plus the drain queue projectiles.ts pays through the impact pipeline.
  pierced = new Set<string | number>();
  pierceQueue: { playerId?: string; ball?: Targetable }[] = [];
  age = 0;
  spawnedThisFrame = true; // skip first update so projectile renders at spawn pos before moving
  isRemote = false; // true for server-authoritative/demo projectiles
  hitBall: Targetable | null = null; // balls AND crawlers - any shootable target
  hitPlayerId: string | null = null;
  // remote player hit tracking. Assigning a real id reseeds the fuse
  // cache - a jittered ttl computed pre-bind used a random seed, not the
  // server's idSeed(id), and a stale random fuse can pop a replica a
  // full jitter-window off its authority.
  private _serverProjectileId: string | null = null;
  /** Replica age when the create echo bound - -1 if never bound (the
   *  echo was late/lost; traj-outlier rows read this: an unbound
   *  replica flies its own spawn arc, no re-anchor ever ran). */
  boundAtAge = -1;
  /** Spawned on the server's rewind-epoch mirror (fire.ts) - the trajDiv
   *  audit tags whether a divergent shell had the mirror state. */
  mirrored = false;
  get serverProjectileId(): string | null {return this._serverProjectileId;}
  set serverProjectileId(v: string | null) {
    if (v !== this._serverProjectileId) {this.ttl = undefined;}
    this._serverProjectileId = v;
  }
  /** Client-minted nonce sent with the spawn claim and echoed on every
   *  claim naming this shell - binds claims before/independent of the
   *  serverProjectileId round-trip. */
  shotId: string | null = null;
  /** Burst fans bind server echoes by `${pullId}#${pelletIdx}` - the key
   *  under which this pellet sits in registry.byFanSlot, so death and
   *  destroy cleanup can drop it. Single shells leave it unset. */
  fanSlot: string | null = null;
  /** The pull's wire nonce for fan pellets - the id every pellet's fate,
   *  reject and damage echo actually rides (fanSlot dies on bind, this
   *  must outlive it). Null on single shells: shotId IS the pull id. */
  pullShotId: string | null = null;
  /** Predicted bloom draw (counter, raw aim, cone radius, launch vel) -
   *  the echo's dir lets the bind solver recover which seed the server
   *  actually drew, so a dropped claim's counter skew self-heals on the
   *  next bound shell instead of waiting for a reclaim reseat. */
  bloomDraw: { seq: number; base: THREE.Vector3; radius: number; vel0: THREE.Vector3 } | null = null;
  /** Whose shell this is - kill attribution for local-authority shots
   *  (offline GameBots; null = the local player). */
  shooterId: string | null = null;
  /** Shooter's team - team-filtered solids (shield gates) let this shell
   *  through when it matches theirs. null = teamless/unresolvable. */
  shooterTeam: string | null = null;
  /** Local-player sweep override: offline bot shells include the local
   *  player as a hittable body - they're the only projectiles whose
   *  shooter ISN'T the local player, so self-hits can't happen. Returns
   *  the live local pos each frame, or null to skip. */
  sweepLocal: (() => THREE.Vector3 | null) | null = null;
  /** Local player's armor class - the body sweep needs its capsule. */
  localClass: (() => string | undefined) | null = null;
  demoProjectileId = 0; // demo recording tracking ID
  /** Cool-shot clip already fired (local-sweep hit) - the wire-confirmed
   *  fallback in net/players.ts reads this so a shell never clips twice. */
  coolShotFired = false;
  /** Demo bounce checkpoint hook - set by the lane that owns this shell's
   *  recording (local demoProjectileId vs remote serverId map). Fires after
   *  a successful terrain bounce so the recorded arc re-seats on the
   *  post-bounce state; without it the clip's terminal edges sit off the
   *  pure ballistic arc and validators flag honest shells as diverging. */
  onDemoBounce?: (pos: THREE.Vector3, vel: THREE.Vector3, normal: THREE.Vector3) => void;
  hitAccuracy = 0; // actual center-to-center dist at moment of hit
  hitAge = 0; // projectile age at hit (airtime)
  hitDistance = 0; // travel distance from shot origin
  directHit = false; // true = hit with core hitbox, false = expanding wake hitbox
  /** Momentum perk: direct-damage bonus stamped at spawn when the launch
   *  speed was capped down (orig/cap, max 2). 1 = no trade. */
  directBonus = 1;
  minHitDist = 0; // minimum distance during sweep (for accurate accuracy)
  // Contact bookkeeping - read/written by projCollide (the impact-policy family).
  hitX = 0; hitY = 0; hitZ = 0; hitT = 1;
  lastDt = 0; // dt of the running update - hitAge backs off to swept contact
  bouncesTaken = 0;
  readonly hitPoint = new THREE.Vector3(); // exact sweep intersection (set by sweepTerrain)
  hitPointValid = false;
  /** Terrain/solid swept this step - obstacle/dome pops leave it false
   *  so an embed corpse never plants in mid-air. */
  worldContact = false;
  explosionProcessed = false;
  // Sticky: froze to a surface - physics off, fuse still burning. The
  // blast is what hurts people, not the glue point.
  stuck = false;
  /** Wire-driven bounce pilot (C5 slice): the server owns every bounce
   *  outcome, so this shell ignores terrain contact entirely - free
   *  flight is bit-exact both ends, and each server bounce keyframe
   *  reseats the arc. Never self-bounce: a near-grazing reflection the
   *  client decides differently is terminal chaos, while a transit of
   *  terrain clip before the keyframe lands is transient. Set per-weapon
   *  at creation in authority rooms only (offline keeps self-bounce). */
  wireDriven = false;
  // C6 render-in-the-past: wire-driven replicas never extrapolate. Every
  // keyframe (birth echo + each bounce) lands in kfBuf stamped on the
  // shell's OWN timeline plus the local wall-arrival; each frame renders
  // exact history - the newest keyframe at or before the render target
  // age, ballistically extended. The target trails the estimated server
  // present by wireInterpDelaySec, so any bounce the authority already
  // committed arrives before the target age reaches it - chaos never
  // enters the render, and no clock estimate is involved anywhere (ages
  // on the shell timeline, arrivals on local wall).
  readonly kfBuf: { age: number; x: number; y: number; z: number; vx: number; vy: number; vz: number; arrivalWall: number }[] = [];
  /** Set when the destroy edge lands before the render target reaches
   *  the death age - interpolation clamps there and explodes exactly at
   *  the authority's contact point instead of teleporting forward. */
  wireDeath: { age: number; x: number; y: number; z: number } | null = null;
  /** Belt-sticky combo: this bomb was caught mid-flight by a same-owner
   *  shell and rides it dead-center (Painkiller: grenade on the stake).
   *  Physics + collision off; pos/vel shadow the host; when the host
   *  dies this pops at its contact point. Trails keep emitting from the
   *  same point - the "combined trail" is the two ribbons overlapping. */
  host: Projectile | null = null;
  // Embed (javelin) + sticky glue - the planted-shell family lives in
  // projStuck.ts behind the StuckHost surface.
  glue = new ProjStuck(this); // public-ish: projCollide calls stickAt

  // Ray-burst (remote railgun): at rayBurst.delay the slug discharges a
  // hitscan beam down its velocity line - implemented as one giant swept
  // step so terrain/target/obstacle collision applies to the beam itself.
  // Terminal: hit or miss, the slug is spent at the end of the segment.
  rayFired = false;
  private rayDone = false;
  private readonly rayFrom = new THREE.Vector3();
  /** Visual/sfx hook - fired once at discharge with (beam origin, end). */
  onRayBurst: ((from: THREE.Vector3, to: THREE.Vector3) => void) | null = null;
  /** One-shot death edge - fires on the first explode() call, including
   *  local fuse/terrain deaths the server never announces. */
  onExploded: (() => void) | null = null;

  readonly config: ProjectileConfig;
  /** This shot's effective fuse - config.maxLifetime spread by ttlJitter,
   *  seeded by the server id when we know it (remote replicas pop in sync
   *  with the server's detonation; local shots fall back to a random roll
   *  since their fuse is cosmetic - the destroy edge is authoritative). */
  private ttl: number | undefined;
  // Random tumble axis for 'ball' projectiles - fixed per shot
  private readonly tumbleX = Math.random() * 2 - 1;
  private readonly tumbleY = Math.random() * 2 - 1;
  private readonly tumbleZ = Math.random() * 2 - 1;

  // Wake hit tracking: only trigger when distance increases (projectile passed target)
  // (public: the sweep functions in sweep.ts read/write them)
  readonly wakeBallDistances = new Map<Targetable, number>(); // target -> min distance seen
  readonly wakePlayerDistances = new Map<string, number>(); // playerId -> min distance seen

  // Wake-proxy radius - shared/combat.ts so the server's hit-claim
  // validation computes the exact same number from the reported airtime.
  get hitRadius(): number {
    return hitRadiusAt(this.config.weaponType, this.age);
  }

  /** Map-structure colliders - set once per map load alongside
   *  Ball.colliders so shells and balls bounce off the same geometry. */
  static solidColliders: readonly StructureCollider[] = [];
  static solidIndex: ColliderIndex | null = null;
  /** Planted deployable hulls - the Deployables array by reference, so
   *  shells detonate on contact instead of phasing through a generator
   *  and popping on the wall behind it (server sweeps the same set). */
  static dynColliders: readonly StructureCollider[] = [];
  /** Live watersphere domes - the Deployables array by reference (same
   *  pattern as dynColliders); the server applies the identical drag in
   *  RoomProjectiles.tick so predicted and replica arcs stay honest. */
  static waterDomes: readonly WaterDome[] = [];

  get explosionRadius(): number { return this.config.explosionRadius; }
  get force(): number { return this.config.force; }
  get forceMode(): 'push' | 'pull' { return this.config.forceMode; }

  /** Effective fuse for THIS shell: config.maxLifetime spread by
   *  ttlJitter, seeded from serverProjectileId when the server link has
   *  landed (remote replicas assign it right after construction) so both
   *  ends pop at the same age; pending local shots seed randomly - their
   *  fuse is cosmetic, the server's destroy edge is authoritative anyway. */
  fuseTtl(): number | undefined {
    if (this.ttl !== undefined) {return this.ttl || undefined;}
    const ml = this.config.maxLifetime;
    if (!ml) {return undefined;}
    const j = this.config.ttlJitter ?? 0;
    if (!j) { this.ttl = ml; return ml; }
    const seed = this.serverProjectileId ? idSeed(this.serverProjectileId) : Math.trunc(Math.random() * 4_294_967_296);
    this.ttl = jitteredTtl({ maxLifetime: ml, ttlJitter: j }, seed);
    return this.ttl;
  }

  scene: THREE.Scene;  // public - collide/stuck families remove planted meshes
  mesh: THREE.Mesh;
  glowMesh: THREE.Mesh | null = null;
  readonly prevPos: THREE.Vector3; // start-of-frame pos - sweeps step prevPos→pos
  readonly shotOrigin: THREE.Vector3;
  /** What the renderer draws: pos + renderOffset. Netcode can seed
   *  renderOffset so a remote shell visibly leaves the shooter's rendered
   *  muzzle, then blends onto the true simmed path (~100ms decay) - sim
   *  truth stays in pos, so trails, sweeps and hit points never lie. */
  readonly rendered: THREE.Vector3 = new THREE.Vector3();
  readonly renderOffset: THREE.Vector3 = new THREE.Vector3();
  /** Velocity at spawn - the server's claim validator checks claimed
   *  reach against origin velocity, and gravity/drag mutate `vel`, so
   *  the launch vector lives separately for the client-side re-check. */
  readonly launchVel: THREE.Vector3;
  /** Construction wall-time - mirrors the server's spawnAt for the
   *  shared claim legality check's age-vs-airtime gate. */
  readonly spawnedAtMs: number;

  // Particle trail - quarks-batched.
  private trail: QuarksTrail;
  // Rope dart: a unit cylinder stretched thrower→dart every frame -
  // taut by construction; sag would be a lie.
  ropeMesh: THREE.Mesh | null = null; // public for projRope host extraction
  // F1 debug: hitbox (config.radius, red) + wake proxy (hitRadius, orange -
  // grows with age, rescaled every updateMesh). Scene-level, not mesh
  // children - the shell mesh is instanced and can't carry them.
  private dbgCore: THREE.Mesh | null = null;
  private dbgWake: THREE.Mesh | null = null;
  // Ember collider shell (wakeEmbers configs) - scene-level like the
  // debug shells: the ball mesh is instanced and can't carry children.
  private embers: EmberWake | null = null;
  private projectileRemoved = false;
  /** Death-fade clock (-1 = alive/embedded) + the scale captured at
   *  explode() so the shrink starts from the drawn size, not a re-derivation. */
  private deadAge = -1;
  private explodedAge = 0;
  /** Diagnostic truth for zombie censuses: total `age` includes legitimate
   *  pre-explosion flight, so only time since the death edge can verdict
   *  a stuck corpse. -1 while the shell is still live. */
  get explodedAgeS(): number { return this.exploded ? this.explodedAge : -1; }
  private readonly jerkProbe = new ShellJerkProbe();
  private readonly deathScaleBase = new THREE.Vector3();
  private readonly deathGlowBase = new THREE.Vector3();
  private disposed = false;
  // Blob-shadow owner handles (SwarmSlotOwner) - the sliver replaces the
  // old half-rate shadow-map cast that lagged 1-1.5m behind at speed.
  swarmSlot = -1;
  shadowSlot = -1;
  private ribbons: (RibbonTrail | RailSpiral)[] = [];
  // Runtime-owned emit/jump decisions for every trail layer (P1) -
  // pos discontinuities need no caller teleport(): the driver cuts all
  // layers when its own last-sample says the host jumped.
  private driver!: TrailDriver;

  constructor(scene: THREE.Scene, origin: THREE.Vector3, dir: THREE.Vector3, playerVel: THREE.Vector3, config: ProjectileConfig) {
    this.scene = scene;
    this.config = config;
    this.pos = origin.clone();
    this.prevPos = origin.clone();
    this.shotOrigin = origin.clone();
    this.rendered.copy(origin);
    // Player-velocity inheritance (Tribes Ascend style) - per-weapon via
    // config.inherit (0 on RemoteRailgun: the rail fires down this line)
    this.vel = dir.clone().normalize().multiplyScalar(config.speed).addScaledVector(playerVel, config.inherit ?? 0.5);
    this.launchVel = this.vel.clone();
    this.spawnedAtMs = performance.now();

    const v = buildProjectileMeshes(scene, config, this.pos);
    this.mesh = v.mesh;
    this.glowMesh = v.glowMesh;

    this.trail = new QuarksTrail({
      config,
      pos: this.rendered, vel: this.vel,
      // Emission lead measures travel from sim truth, never the drawn
      // (renderOffset-blended) anchor - see effects/trailLead.ts.
      travelPos: this.pos,
      age: (): number => this.age,
    });

    this.ribbons = v.ribbons;
    // Q2 coil rides the same ribbons list: the driver push()es it the
    // frame travel once, and it internally re-samples onto its helix.
    if (config.railSpiral) {this.ribbons.push(new RailSpiral(scene, config));}
    if (config.wakeEmbers) {this.embers = new EmberWake(scene);}
    this.initDriver();
  }

  /** Wire variant (PROJVAR_*): spawn-time modifier the replica must
   *  render - a chambered spear (loadable) draws the rail corkscrew at
   *  a minuscule radius: the tight coil reads as launcher-charged, not
   *  thrown. Own predicted shells call this straight from spawn. */
  variant = 0;
  /** Tipped shell (PROJVAR_TIPPED): the impact nade physically riding the
   *  arrowhead - scene-owned follower like `embers`, positioned at the
   *  tip in updateMesh, disposed in removeProjectileMesh. Same build as
   *  the viewmodel prop: hot core + additive corona on the bloom layer. */
  tipProp: THREE.Mesh | null = null;
  applyVariant(v: number): void {
    this.variant = v;
    if (v === PROJVAR_LOADED) {
      const spiral = new RailSpiral(this.scene, this.config, 0.12, 3.5);
      // driver.add() binds follow like a ctor ribbon; falling back to a
      // raw push keeps a pre-driver path sane.
      if (this.driver) {this.driver.add(spiral);} else {this.ribbons.push(spiral);}
    }
    if (v === PROJVAR_TIPPED) {
      // Same object as the thrown shell: the shared teraflint bake
      // scaled down to arrowhead size. Corona halo still keyed off the
      // tip shell's configured glow.
      const tipCfg = getProjectileConfig(tipSourceWeapon(this.config.weaponType) ?? -1);
      const glowCol = tipCfg?.glowColor ?? 0x44_FF_EE;
      const core = new THREE.Mesh(teraflintGeometry(), TERAFLINT_MATERIAL);
      core.scale.setScalar(0.56); // bake radius 0.25 -> flight ball 0.14
      core.userData.restScale = 0.56; // death shrink multiplies k onto this, not onto 1
      core.layers.enable(BLOOM_LAYER);
      const corona = new THREE.Mesh(
        new THREE.SphereGeometry(0.24, 10, 8),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(glowCol).multiplyScalar(EMIT_GAIN), transparent: true, opacity: 0.28, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }),
      );
      corona.layers.enable(BLOOM_LAYER);
      core.add(corona);
      this.scene.add(core);
      this.tipProp = core;
      // Warhead read: the railgun coil in the payload's cyan - a plain
      // arrow keeps its thin ice tracer, a tipped one reads as ordnance.
      const spiral = new RailSpiral(this.scene, { ...this.config, ribbonColor: glowCol }, 0.55, 8, this.config.ribbonLife ?? 0.5);
      if (this.driver) {this.driver.add(spiral);} else {this.ribbons.push(spiral);}
    }
  }

  private initDriver(): void {
    this.driver = new TrailDriver(
      { pos: this.rendered, vel: this.vel,
        // trailHoldM holds ALL trail layers (ribbon + droplets) for the
        // first meters of travel - `last` still tracks pos, so resume is streak-free.
        emitting: (): boolean => !this.exploded && this.pos.distanceToSquared(this.shotOrigin) >= (this.config.trailHoldM === undefined ? TRAIL_HOLD_M2_DEFAULT : this.config.trailHoldM * this.config.trailHoldM) },
      [this.trail],
      this.ribbons,
    );
    // Owner context on the shared ribbon warn - a jumpcut otherwise
    // names only the config tag, not WHICH shell/host teleported.
    for (const r of this.ribbons) {
      // RailSpiral wraps its ribbon - the hint must land on the inner
      // RibbonTrail or coil jumpcuts stay anonymous (the 170m ping-pong
      // repro only named the tag, never the shell).
      let rb: RibbonTrail | null = null;
      if (r instanceof RibbonTrail) {rb = r;}
      else if (r instanceof RailSpiral) {rb = r.ribbon;}
      if (rb) {
        rb.jumpHint = () => ({ pid: this.demoProjectileId || this.shotId || '?',
          age: Number(this.age.toFixed(2)), rem: this.isRemote ? 1 : 0,
          pos: `${Math.round(this.pos.x)},${Math.round(this.pos.y)},${Math.round(this.pos.z)}` });
      }
    }
  }

  /** Impact policy (bounce/fuse/intercept/target record) - projCollide.ts. */
  collide = new ProjCollide(this);
  solids(): readonly StructureCollider[] { return Projectile.solidColliders; }
  solidIdx(): ColliderIndex | null { return Projectile.solidIndex; }
  dynSolids(): readonly StructureCollider[] { return Projectile.dynColliders; }

  // Swept collision math lives in sweep.ts (SweepHost) - the checks are
  // free functions so they're testable without a scene-bound projectile.

  private _terrainRef: Terrain | null = null;
  /** Rendered-terrain height oracle for corpse planting - the visual
   *  sweep's own heightfield, not the authority-matching one. */
  terrainHeightAt(x: number, z: number): number | null {
    return this._terrainRef ? this._terrainRef.getHeight(x, z) : null;
  }
  update(dt: number, terrain: Terrain, balls?: Targetable[], remotePlayers?: Map<string, THREE.Vector3>, obstacles?: SweepObstacle[], playerClasses?: Map<string, string>): void {
    if (this.dead) {return;}
    this._terrainRef = terrain;

    // Converge the splice at ≤10% of flight speed for ordinary reseats,
    // but cap the blend at 250ms: an uncapped big correction otherwise
    // outlives the shell and reads as a ghost arc hundreds of meters off
    // truth. Large corrections are already visible; delaying truth is worse.
    const offsetLen = this.renderOffset.length();
    if (offsetLen > 0) {
      const tau = Math.min(offsetLen / Math.max(this.vel.length() * 0.1, 1), 0.25);
      this.renderOffset.multiplyScalar(Math.exp(-dt / tau));
      if (this.renderOffset.lengthSq() < 1e-8) {this.renderOffset.set(0, 0, 0);}
    }

    // First frame: just render at spawn position, don't apply physics yet
    if (this.spawnedThisFrame) {
      this.spawnedThisFrame = false;
      this.updateMesh();
      return;
    }


    if (!this.exploded) {this.updateAlive(dt, terrain, balls, remotePlayers, obstacles, playerClasses);}

    // Cell-stepped shells render the sub-cell remainder ballistically
    // (ballNet's rem pattern) - pos sits on the last 50ms grid boundary;
    // the fraction between it and the next step draws the arc, not a
    // 20Hz staircase. cellAcc stays 0 for replicas - same formula.
    this.computeRendered();
    // Skip freshly-stuck shells too: the glue freeze IS a full-stop
    // discontinuity by design - counting it as a jerk convicts physics.
    if (!this.exploded && !this.stuck) {
      const rl = this.renderOffset.length();
      const clr = this._terrainRef ? this.rendered.y - this._terrainRef.getHeight(this.rendered.x, this.rendered.z) : 99;
      this.jerkProbe.sample({ sx: this.pos.x, sy: this.pos.y, sz: this.pos.z, rx: this.rendered.x, ry: this.rendered.y, rz: this.rendered.z, dt, wt: this.config.weaponType ?? -1, offLen: rl, own: !this.isRemote, bouncy: this.config.bounces === true, age: this.age, clearance: clr, bouncesTaken: this.bouncesTaken });
    }

    this.tickRayBurst();

    if (this.glue.embedded && !this.glue.tickEmbedded(dt)) {this.removeProjectileMesh();}
    else if (this.exploded && !this.projectileRemoved && this.deadAge >= 0) {
      this.deadAge += dt;
      // Death-snap continuity decay: snapToContact re-seeds the offset
      // so the mesh never teleports at death; converge it into the blast
      // point across the shrink-out instead. The tighter time cap makes
      // even a large contact correction finish inside the 120ms fade.
      const dOffLen = this.renderOffset.length();
      if (dOffLen > 0) {
        const dTau = Math.min(dOffLen / Math.max(this.vel.length() * 0.1, 1), DEATH_FADE_S / 3);
        this.renderOffset.multiplyScalar(Math.exp(-dt / dTau));
        if (this.renderOffset.lengthSq() < 1e-8) {this.renderOffset.set(0, 0, 0);}
      }
      const k = 1 - this.deadAge / DEATH_FADE_S;
      if (k <= 0) {this.removeProjectileMesh();}
      else {
        this.mesh.scale.copy(this.deathScaleBase).multiplyScalar(k);
        if (this.glowMesh) {this.glowMesh.scale.copy(this.deathGlowBase).multiplyScalar(k);}
        // The tip nade's rest scale is 1, so it shrinks on k directly -
        // a frozen ball hanging over a shrinking arrow reads as a bug.
        if (this.tipProp) {this.tipProp.scale.setScalar(k * (this.tipProp.userData.restScale ?? 1));}
        syncProjectileInstance(this.mesh);
        syncProjectileInstance(this.glowMesh);
      }
    }
    for (const r of this.ribbons) {r.update(dt);}
    this.trail.update(dt);
    this.tickRope(dt);

    if (this.settled()) {this.dead = true;}
    // Zombie watchdog: settled() waits on trail/ribbon/rope/mesh-release
    // edges that can strand (a glitched trail never empties, a rope recall
    // never resolves) - the object then iterates forever with the mesh
    // frozen mid-air (prod probe 2026-12-09: ~17% of remote shells in
    // exploded-but-never-dead state). Embedded plants are intentional
    // residents - everything else outlives its welcome in seconds.
    else if (this.exploded && !this.glue.embedded) {
      this.explodedAge += dt;
      if (this.explodedAge > 10) {this.dead = true; shellObs.watchdogKills += 1;}
    }
  }

  // Teleport the projectile forward along its velocity without physics steps -
  // used to compensate remote-spawn latency so it appears where it really is.
  // Ballistic, not linear: at 100-300ms latency leads gravity moves a shell
  // decimeters-to-meters, and leaving vy un-aged restarted every replica on
  // a too-flat arc (the along-track death-divergence class).
  advanceBy(seconds: number): void {
    this.prevPos.copy(this.pos);
    this.pos.addScaledVector(this.vel, seconds);
    if (this.config.gravity) {
      this.pos.y += 0.5 * GRAVITY * seconds * seconds;
      this.vel.y += GRAVITY * seconds;
    }
    this.age += seconds;
    // The jump lands on an exact epoch, not on the old fixed-cell phase -
    // carrying a stale remainder would run every later cell that far early.
    this.cellAcc = 0;
    // The jump reads as a discontinuity to the trail driver - it cuts
    // every layer on its next tick, no caller declaration needed.
    this.rendered.copy(this.pos).add(this.renderOffset);
    if (this.mesh) { this.mesh.position.copy(this.rendered); syncProjectileInstance(this.mesh); }
  }

  /** Ray-burst discharge: the rest of this frame's travel is the beam -
   *  prevPos stays at the discharge point so the swept segment covers the
   *  whole ray. Applies to remote replicas too: delay/direction/range are
   *  all deterministic from spawn state, like bounces. The jump reads as
   *  a discontinuity to the trail driver, which cuts every layer itself. */
  private tickRayDischarge(): void {
    if (this.config.rayBurst && !this.rayFired && this.age >= this.config.rayBurst.delay) {
      this.rayFired = true;
      this.rayFrom.copy(this.pos);
      _rayDir.copy(this.vel).normalize();
      this.prevPos.copy(this.pos);
      this.pos.addScaledVector(_rayDir, this.config.rayBurst.range);
    }
  }

  // Physics + collision + visuals for a live (non-exploded) projectile
  /** C6: render exact wire history - the newest keyframe at or before
   *  the trailing target age, ballistically extended. Never extrapolates
   *  past committed authority history, so a bounce the client doesn't
   *  know about yet is never rendered wrong (the old reseat jerk class).
   *  shortcut: closed-form gravity only, no drag/watersphere - bounce
   *  shells fly seconds of flat arc per segment where drag is noise;
   *  upgrade to stepped integration if a drag-heavy weapon goes
   *  wireDriven. */
  /** C6 monotone clamp: the render target never retreats - keyframe
   *  handoff jitter would otherwise skip the shell backward along its
   *  own path for a frame (the arrival-estimate regression class). */
  private wireTargetLast = -1;
  private wireInterpEngaged = false;
  private wireFrameWall = 0;
  private wireWallDtLast = 0.016;

  private interpWire(): void {
    const now = performance.now();
    const buf = this.kfBuf;
    const newest = buf[buf.length - 1];
    // arrivalWall is transit-compensated at push time, so this estimate
    // is continuous ACROSS keyframe handoffs: a fresh keyframe agrees
    // with the extrapolated older one up to jitter, which the monotone
    // clamp below absorbs instead of rendering.
    const estServerAge = newest.age + (now - newest.arrivalWall) / 1000;
    let target = estServerAge - wireInterpDelaySec;
    // Hard wall: NEVER render the open segment (flight newer than the
    // newest arrived keyframe). A bounce inside it may already have
    // happened server-side - rendering it is extrapolation, and the
    // keyframe that corrects it rewrites visible history (the segment-
    // switch step class). Periodic keyframes are ballistic-consistent,
    // so closed-segment rendering is continuous everywhere; when jitter
    // pins the target at the wall the shell momentarily lags further
    // instead of stepping - lag reads as nothing, steps read as jerks.
    if (target > newest.age) {target = newest.age;}
    if (this.wireDeath && target >= this.wireDeath.age) {target = this.wireDeath.age;}
    // Rate clamp: the target may never advance faster than wall-clock.
    // The server-age estimate lurches when keyframes ride reliable-lane
    // queue jitter (a late keyframe pair skips the estimate forward by
    // the jitter) - clamping advancement turns every estimate error
    // into harmless extra trail lag instead of a visible position step
    // (the 59m interpStepPeak class). Backward motion is blocked
    // entirely: exact history never retreats.
    if (this.wireTargetLast >= 0) {
      const wallDt = this.wireFrameWall > 0 ? Math.min((now - this.wireFrameWall) / 1000, 0.5) : 0.05;
      this.wireWallDtLast = wallDt;
      if (target > this.wireTargetLast + wallDt) {target = this.wireTargetLast + wallDt;}
      if (target < this.wireTargetLast) {target = this.wireTargetLast;}
    }
    this.wireFrameWall = now;
    this.wireTargetLast = target;
    let kf = buf[0];
    for (let i = buf.length - 1; i >= 0; i -= 1) {
      if (buf[i].age <= target) {kf = buf[i]; break;}
    }
    const ext = Math.max(0, target - kf.age);
    const g = this.config.gravity ? GRAVITY : 0;
    this.prevPos.copy(this.pos);
    this.pos.set(
      kf.x + kf.vx * ext,
      kf.y + kf.vy * ext + 0.5 * g * ext * ext,
      kf.z + kf.vz * ext,
    );
    this.vel.set(kf.vx, kf.vy + g * ext, kf.vz);
    this.age = target;
    shellObs.interpShells = (shellObs.interpShells ?? 0) + (this.wireInterpEngaged ? 0 : 1);
    this.wireInterpEngaged = true;
    const stepLen = Math.hypot(this.pos.x - this.prevPos.x, this.pos.y - this.prevPos.y, this.pos.z - this.prevPos.z);
    if (stepLen > (shellObs.interpStepPeak ?? 0)) {shellObs.interpStepPeak = Math.round(stepLen * 100) / 100;}
    // Rate-normalized: a legit frame advances speed x wallDt - the ratio
    // is 1 for continuous flight regardless of frame time; spikes are
    // true discontinuities. (Raw stepLen scales with loafed frames -
    // the 41m 'peak' was a fast shell in a slow frame, not a step.)
    const wallDtF = Math.max(this.wireWallDtLast, 0.001);
    const spdN = Math.max(this.vel.length(), 1);
    const ratio = stepLen / (spdN * wallDtF);
    if (ratio > (shellObs.interpRatioPeak ?? 0)) {shellObs.interpRatioPeak = Math.round(ratio * 100) / 100;}
    if (ratio > 2 && stepLen > 1 && shellObs.interpSteps.length < 40) {
      shellObs.interpSteps.push(`s${Math.round(stepLen)} ext${ext.toFixed(2)} tgt${target.toFixed(2)} kfA${kf.age.toFixed(2)} nwA${newest.age.toFixed(2)} bl${buf.length} ages${buf.slice(-5).map((k) => k.age.toFixed(1)).join(',')}`);
    }
    if (this.wireDeath && target >= this.wireDeath.age && !this.exploded) {
      // End of history: the ballistic extension IS the contact point at
      // the death age, but the wire stamp is exact - seat it.
      this.pos.set(this.wireDeath.x, this.wireDeath.y, this.wireDeath.z);
      this.popClass = 'wire';
      this.explode();
    }
  }

  private updateAlive(dt: number, terrain: Terrain, balls?: Targetable[], remotePlayers?: Map<string, THREE.Vector3>, obstacles?: SweepObstacle[], playerClasses?: Map<string, string>): void {
    // Riding a host shell: dead-center on its path, no own physics or
    // collision. Host death pops us at ITS contact point - the rider is
    // the payload the shell was carrying.
    if (this.host) {
      const h = this.host;
      if (h.dead || h.exploded) {
        this.host = null;
        this.pos.copy(h.hitPointValid ? h.hitPoint : h.pos);
        this.prevPos.copy(this.pos);
        this.popClass = 'host-pop';
        this.explode();
        return;
      }
      this.prevPos.copy(h.prevPos);
      this.pos.copy(h.pos);
      this.vel.copy(h.vel);
      this.lastDt = dt;
      this.age += dt;
      this.computeRendered();
      this.updateMesh();
      return;
    }
    this.tickArmedFx();

    // Stuck bomb: planted on a surface, ticking down to fuse. Age is the
    // fuse clock (fuseAge = age - armAge) - it advances wall-clock here,
    // the cell grid only owns physics+collision while the shell flies.
    if (this.stuck) {
      this.age += dt; this.lastDt = dt;
      if (this.glue.tickStuck()) {
        // tickStuck re-seats pos on the victim BEFORE the outer render
        // sample - drawing inside it would use last frame's rendered pos
        // and leave a moving victim's bomb trailing one frame behind.
        if (!this.exploded) {
          this.computeRendered();
          this.updateMesh();
        }
        return;
      }
    }

    // Remote (server-authoritative/demo) replicas skip predicted
    // collision (tickRemote instead) - but they still step on the 50ms
    // grid: frame-sized sub-segments resolve bounces/contacts at a
    // different phase than the authority's tick, which was the remote
    // half of the trajDiv tail (self:0 outliers).
    if (this.isRemote) {
      // Replicas get WALL dt (the server shell doesn't starve when our
      // frames loaf); the 2s ceiling only bounds pathological backlog.
      if (this.stepCells(dt, terrain, undefined, remotePlayers, obstacles, playerClasses)) {return;}
      this.computeRendered();
      // Mesh rides the rendered sim here too - without it the body froze
      // at spawn while only the trail moved (trails sample sim pos), so
      // slow-mesh shells (belt lobs, demo replicas) rendered invisible.
      this.updateMesh();
      return;
    }

    // Predicted shells step physics+collision on the SERVER's fixed 50ms
    // cell grid - frame-sized sub-segments were the trajDiv tail: every
    // bounce/contacts resolved at a different phase point than the tick
    // grid the authority sweeps. The sub-cell remainder renders
    // ballistically (the ballNet rem pattern) so motion stays smooth.
    // Wall-dt feed: the server shell doesn't starve under our jank. The
    // 2s ceiling only bounds pathological backlog.
    if (this.stepCells(dt, terrain, balls, remotePlayers, obstacles, playerClasses)) {
      // stepFrame true = contact this cell: sync the mesh to the
      // CONTACT before the death path freezes it. Without this the
      // body/wireframe died at the PREVIOUS frame's sync (2-4m back
      // along the arc at bombard speeds) - the "shell never reaches
      // the victim" wireframe gap while the hit correctly credits at
      // the body. hitPoint, not pos: pos sits at end-of-cell up to a
      // 50ms step PAST the contact - snapping to it would teleport
      // the shell through the victim instead.
      if (this.hitPointValid && !this.glue.embedded) {
        // Embedded shells are the exception: tryEmbed already seats pos at
        // hitPoint before sliding the shaft EMBED_DEPTH along the flight
        // line (and solveBurial refines it) - reseating here used to
        // clobber the plant back to the bare surface contact in the same
        // frame, which is why planted arrows never buried consistently.
        this.pos.copy(this.hitPoint);
        this.prevPos.copy(this.hitPoint);
      }
      this.computeRendered();
      this.updateMesh();
      return;
    }
    this.computeRendered();
    this.updateMesh();
    // Trail emission is driver-owned: updateVfx samples this.pos once the
    // frame settles and decides emit-vs-jump for every layer.
  }

  /** Remainder of the current 50ms cell - rendered pos = pos + vel*rem.
   *  Leftover catch-up stays here instead of forcing every owed cell into
   *  one frame: the ballistic render projection already covers it, so a
   *  hitch cannot multiply collision work into the next hitch. */
  private cellAcc = 0;

  /** Fixed-cell physics+collision, rate-limited per render frame. True
   *  means a cell ended the shell. */
  private stepCells(dt: number, terrain: Terrain, balls: Targetable[] | undefined, remotePlayers: Map<string, THREE.Vector3> | undefined, obstacles: SweepObstacle[] | undefined, playerClasses: Map<string, string> | undefined): boolean {
    this.cellAcc = Math.min(this.cellAcc + dt, 2);
    let cells = 0;
    while (this.cellAcc >= 0.05 && cells < MAX_CELLS_PER_FRAME) {
      cells += 1;
      this.cellAcc -= 0.05;
      if (this.stepFrame(0.05, terrain, balls, remotePlayers, obstacles, playerClasses)) {return true;}
    }
    return false;
  }

  /** Wire-echo re-anchor: the server spawned this shell at its rewind
   *  origin with shadow-velocity inherit - the claim's live pos/vel
   *  differ by ~a transit of motion (and drift further on flat flyers).
   *  Take the authority's spawn state projected forward by this shell's
   *  own age - spawn clocks agree within a transit - and fold the
   *  positional splice into renderOffset so the mesh doesn't pop. */
  /** Echo state is valid AT stateAge (the post-fast-forward epoch the
   *  server stamped) - the replica projects only the delta to its own
   *  age, never the full age, or the fast-forward window double-counts
   *  (and with it every bounce the swept ff resolved inside it). */
  reanchorTo(pos: { x: number; y: number; z: number }, vel: { x: number; y: number; z: number }, stateAge: number, targetAge: number, cause: 'echo' | 'keyframe' = 'keyframe'): void {
    const delta = Math.max(0, targetAge - stateAge);
    Projectile._reanchorOld.copy(this.rendered);
    const simX = this.pos.x; const simY = this.pos.y; const simZ = this.pos.z;
    this.pos.set(pos.x, pos.y, pos.z).addScaledVector(Projectile._reanchorV.set(vel.x, vel.y, vel.z), delta);
    if (this.config.gravity) {this.pos.y += 0.5 * GRAVITY * delta * delta;}
    this.prevPos.copy(this.pos);
    this.vel.copy(Projectile._reanchorV);
    // The echo vel is valid AT stateAge - the same delta the position
    // projected must age the velocity too, or the shell restarts with a
    // stale vy (gravity·delta too high) and overshoots the server's arc
    // downrange: the pure along-track death-divergence class (bombard/
    // cannon 2-7m splices on 200-400ms echo projections).
    if (this.config.gravity) {this.vel.y += GRAVITY * delta;}
    // Clock sync: the splice trusts the authority's spawn state verbatim -
    // the age rides with it or the two timelines diverge ~transit every bind.
    this.age = targetAge;
    // pos is now exact at targetAge. Keeping the previous sub-cell
    // remainder would make the next fixed cell fire that far too early,
    // a systematic 0-50ms forward lead after every echo/keyframe reseat.
    this.cellAcc = 0;
    this.jerkProbe.noteAuthorityReseat(this.age);
    this.computeRendered();
    this.renderOffset.add(Projectile._reanchorOld).sub(this.rendered);
    noteRenderOffset(cause, this.renderOffset.length());
    this.computeRendered();
    // pos just re-anchored on the wire truth - the offset splices the
    // MESH, but ribbons sample sim pos. Small corrections (the 400ms
    // reseat metronome, sub-meter to a few meters) shift the ribbon
    // strip rigidly instead of clearing it - the old unconditional
    // clear destroyed every disc/bolt trail 2.5x per second mid-flight.
    // Past 8m the correction is a genuine jump: keep the full teleport.
    const sdx = this.pos.x - simX;
    const sdy = this.pos.y - simY;
    const sdz = this.pos.z - simZ;
    // Along-track vs lateral: a correction along the flight direction
    // slides the strip along its own axis - invisible on a fast flat
    // shell, so splice it at ANY size. Only the lateral component kinks
    // the strip; past 8m lateral the jump is genuine and the trail wipes.
    // The fixed 8m total-magnitude threshold wiped longbow ribbons every
    // 400ms reseat: at 160m/s the metronome's along-track drift alone
    // exceeds 8m in 50ms.
    const vlen = this.vel.length();
    let along = 0;
    if (vlen > 0.01) {along = (sdx * this.vel.x + sdy * this.vel.y + sdz * this.vel.z) / vlen;}
    const inv = vlen > 0.01 ? 1 / vlen : 0;
    const latx = sdx - along * this.vel.x * inv;
    const laty = sdy - along * this.vel.y * inv;
    const latz = sdz - along * this.vel.z * inv;
    const lat2 = latx * latx + laty * laty + latz * latz;
    if (this.driver && lat2 < 64) {
      this.driver.splice(sdx, sdy, sdz);
    } else {
      this.noteTeleport();
    }
  }

  /** Caller-driven pos teleport (wire snap, reanchor): clears every
   *  trail layer's samples so the jump isn't smeared - or warned on.
   *  Undeclared jumps still trip the driver's own guard. */
  noteTeleport(): void { this.driver?.teleport(); }
  private static readonly _reanchorOld = new THREE.Vector3();
  private static readonly _reanchorV = new THREE.Vector3();

  private computeRendered(): void {
    this.rendered.copy(this.pos).addScaledVector(this.vel, this.cellAcc);
    if (this.cellAcc > 0 && this.config.gravity) {this.rendered.y += 0.5 * GRAVITY * this.cellAcc * this.cellAcc;}
    this.rendered.add(this.renderOffset);
  }

  /** One sim step (one server cell for predicted shells, one frame for
   *  replicas): integrate, fuse, discharge, sweep. True on explode/dead. */
  private stepFrame(dt: number, terrain: Terrain, balls?: Targetable[], remotePlayers?: Map<string, THREE.Vector3>, obstacles?: SweepObstacle[], playerClasses?: Map<string, string>): boolean {
    this.prevPos.copy(this.pos);
    this.lastDt = dt;
    this.age += dt;

    // Absolute backstop: fuseless configs (bolt/disc/chaingun fly-until-
    // contact) or a remote replica whose destroy edge never arrived used
    // to leave immortal shells drifting - simming 10k-particle trails
    // 90km below the world at 2300m/s. Any reasonable shot is long dead
    // by 10s (a 250m/s chaingun slug covers ~2.5km).
    if (this.age >= ABSOLUTE_TTL_S) {
      this.popClass = 'ttl';
      this.explode();
      return true;
    }

    // hitPoint is per-step: a stale value from a previous bounce would
    // teleport the explosion back to the last terrain contact (the
    // "explosion in the wrong spot" bug on fuse/ball/player kills)
    this.hitPointValid = false;
    this.worldContact = false;
    if (this.config.gravity) {this.vel.y += GRAVITY * dt;}
    this.pos.addScaledVector(this.vel, dt);
    // Watersphere drag - same post-integration pass the server runs in
    // RoomProjectiles.tick: this step flew full speed, next step is slower.
    if (!this.stuck && Projectile.waterDomes.length > 0) {waterDomeDrag(this.pos, this.vel, Projectile.waterDomes, dt);}
    if (this.fuseExpired()) {return true;}

    this.tickRayDischarge();

    if (this.isRemote) {
      return this.tickRemote(terrain, remotePlayers, playerClasses);
    }
    return this.checkCollisions(terrain, balls, remotePlayers, obstacles, playerClasses);
  }

  /** Fuse burn + overdue/fuseless diagnostics - true when the cell ends
   *  the shell. Sticky ordnance is inert in flight (fuseAge -1) - a bomb
   *  that never attaches gets a failsafe triple-fuse so it can't drift
   *  forever. */
  private fuseExpired(): boolean {
    const ttl = this.fuseTtl();
    const fa = this.fuseAge();
    if (ttl && ((fa >= 0 && fa >= ttl) || (fa < 0 && this.age >= ttl * 3))) {
      this.popClass = 'fuse';
      this.explode();
      return true;
    }
    // A live shell this far past its fuse means the pop path itself failed
    // (stale ttl, armed gate, stuck early-return) - name it in the dump.
    if (ttl && !this.overdueFlagged && this.age > ttl * 2) {
      this.overdueFlagged = true;
      glitch('proj-overdue', { cfg: this.config.name, age: Number(this.age.toFixed(2)), ttl, fa, remote: this.isRemote, stuck: this.stuck, wt: this.config.weaponType });
    }
    // Fuseless shells (missing maxLifetime - the BOLT_CONFIG fallback on an
    // unknown weaponType is exactly this) fly to the 10s backstop; flag
    // them early so an immortal replica names itself instead of streaking.
    // Beam-intent weapons (repair/healbeam/lightning/shocklance) carry no
    // fuse by design - their replicas are long-lived beam visuals, not
    // stray shells; counting them drowns the real fuseless class in noise.
    const beamish = this.config.weaponType !== undefined && BEAM_WT.has(this.config.weaponType);
    if (!ttl && !beamish && !this.overdueFlagged && this.age > 4) {
      this.overdueFlagged = true;
      glitch('proj-fuseless', { cfg: this.config.name, age: Number(this.age.toFixed(2)), remote: this.isRemote, wt: this.config.weaponType });
    }
    return false;
  }

  // Discharge aftermath: beam visual fires once with the resolved
  // endpoint (swept hitPoint on a hit, range cap on a miss), then the
  // slug detonates there. Called from update() so early returns inside
  // updateAlive can't skip it.
  private tickRayBurst(): void {
    if (!this.rayFired || this.rayDone) {return;}
    this.rayDone = true;
    this.onRayBurst?.(this.rayFrom, this.hitPointValid ? this.hitPoint : this.pos);
    if (!this.exploded) {this.explode();}
  }

  // Remote replicas skip claim collisions - terrain + the cosmetic body
  // pop live in tickRemote (server owns damage on every hit).
  private tickRemote(terrain: Terrain, remotePlayers?: Map<string, THREE.Vector3>, playerClasses?: Map<string, string>): boolean { return tickRemote(this, terrain, remotePlayers, playerClasses); }

  // Runs all swept collision checks; returns true if the projectile hit
  // something and exploded (records hit target + accuracy data).
  private checkCollisions(terrain: Terrain, balls?: Targetable[], remotePlayers?: Map<string, THREE.Vector3>, obstacles?: SweepObstacle[], playerClasses?: Map<string, string>): boolean {
    return this.collide.checkCollisions(terrain, balls, remotePlayers, obstacles, playerClasses, ballGhostPos);
  }

  /** Plant the bomb at a contact point - the glue family owns the state. */
  stickAt(p: THREE.Vector3, ball?: Targetable, playerId?: string,
          remotePlayers?: Map<string, THREE.Vector3>): void {
    this.glue.stickAt(p, ball, playerId, remotePlayers);
  }

  get armed(): boolean {
    return this.config.armTime === undefined || this.age >= this.config.armTime;
  }

  /** Body-contact gate - separate from the terrain/bounce arming: the GL
   *  skips off dirt for a second yet pops on a body at any age. */
  get bodiesLive(): boolean {
    const ba = this.config.bodyArmTime ?? this.config.armTime;
    return ba === undefined || this.age >= ba;
  }

  /** First dirt contact starts a short cook-off: clamp this shell's fuse
   *  to now+sec. Min-clamped so later skips don't extend the deadline;
   *  mirrors the server's projContact ttl clamp. */
  clampFuse(sec: number): void {
    this.ttl = Math.min(this.fuseTtl() ?? Infinity, this.fuseAge() + sec);
  }

  /** Fuse clock - for sticky ordnance the fuse starts at ATTACH, not
   *  spawn: a lobbed bomb midair is inert (no fuse burn, no armed-light
   *  ramp). -1 = not armed yet; everything else just reads `age`. */
  fuseAge(): number {
    if (!this.config.sticks) {return this.age;}
    return this.glue.armAge === undefined ? -1 : this.age - this.glue.armAge;
  }

  // Arming tell - the moment a fused shell cooks off it picks up a hot
  // streak, so "this one can hurt you" reads at a glance instead of
  // requiring fuse math. Lives in `ribbons` so trail push/stop/pooling
  // treat it exactly like a launcher-attached ribbon.
  private armedFxDone = false;
  private overdueFlagged = false;
  private tickArmedFx(): void {
    if (this.armedFxDone || !this.armed || this.config.armTime === undefined) {return;}
    this.armedFxDone = true;
    const armed = RibbonTrail.acquire(this.scene, {
      color: 0xFF_BB_33, width: 0.22, life: 0.5, billboard: true, tag: `arm:${this.config.name}`,
    });
    // driver.add binds the same follow + rides the driver's worldpos
    // push/jump-clear path - driver.ribbons IS this.ribbons (ctor arg).
    this.driver.add(armed);
  }

  // GL/flak shells always bounce; a mortar only bounces while unarmed -
  // once armed it's impact-fused like any other shell.
  get canBounce(): boolean {
    return Boolean(this.config.bounces) && (this.config.armTime === undefined || !this.armed);
  }

  // Contact point along this frame's sweep + its parametric position
  // (0=prevPos, 1=pos). Hit distance/airtime come from here, not the
  // already-integrated end-of-frame pos - a fast shell could overshoot the
  // target by meters inside one frame and inflate the hit score/claim.
  hitAt(x: number, y: number, z: number, t: number): void {
    this.hitX = x; this.hitY = y; this.hitZ = z; this.hitT = t;
    // Also the detonation point - combat renders the blast at hitPoint when
    // valid, so target hits (not just terrain) explode at contact, not at
    // the overshot end-of-frame position.
    this.hitPoint.set(x, y, z);
    this.hitPointValid = true;
  }

  // Mesh scale ramp-in is opt-in per projectile config. Duration is capped
  // at 40% of maxLifetime so short-lived shells still reach full size.


  /** Blob/sliver shadow emission - extracted from updateMesh for complexity. */
  private tickShadow(): void {
    const shadows = this.config.noShadow ? null : getShadows();
    if (!shadows) {return;}
    if (this.shadowSlot < 0) {this.shadowSlot = shadows.alloc(this);}
    const r = Math.max(this.config.bodyRadius, 0.15);
    // Sliver along the ground track while it's heading somewhere; a
    // vertical hang (lob peak, straight-up shot) reads better as a blob.
    const hs = this.vel.x * this.vel.x + this.vel.z * this.vel.z;
    if (hs > 25) {
      shadows.setSliver(this, Projectile._renderPos, Math.atan2(-this.vel.z, this.vel.x), r * 2.5, r * 1.3, 0.4);
    } else {
      shadows.set(this, Projectile._renderPos, r * 1.6, 0.4);
    }
  }

  /** Ember wake shell tick - extracted from updateMesh for complexity. */
  private tickEmbers(): void {
    const fadeK = this.deadAge >= 0 ? Math.max(1 - this.deadAge / DEATH_FADE_S, 0) : 1;
    // max() with the wake hitbox: proxy-family shells wear their
    // inflating trigger bubble as the ember shell - the collider read IS
    // the weapon skill. hitMax-0 shells are unaffected (hitRadius 0).
    const meshR = Math.max(this.config.bodyRadius * (this.config.meshScale ?? 1) * rampInScale(this.config, this.age), this.hitRadius);
    this.embers!.update(this.lastDt, Projectile._renderPos, meshR, fadeK);
  }

  releaseShadow(): void {
    if (this.shadowSlot >= 0) {getShadows()?.free(this); this.shadowSlot = -1;}
  }

  updateMesh(): void {
    Projectile._renderPos.copy(this.rendered);
    // Wire-driven shells ignore terrain in the SIM but must not visually
    // dive under it during the keyframe transit - clamp the render pos to
    // skim the surface. Sim state is untouched: the reseat snap stays exact.
    if (this.wireDriven && this._terrainRef) {
      const groundY = this._terrainRef.getHeight(Projectile._renderPos.x, Projectile._renderPos.z) + 0.15;
      if (Projectile._renderPos.y < groundY) {Projectile._renderPos.y = groundY;}
    }
    updateProjectileMesh(this.mesh, this.glowMesh, Projectile._renderPos, this.vel,
      this.config, this.age, this.hitRadius,
      { x: this.tumbleX, y: this.tumbleY, z: this.tumbleZ }, this.lastDt, this.fuseAge());
    this.tickShadow();
    // Ember shell rides the mesh's own visual radius - body x meshScale x
    // the spawn ramp-in - so the halo is exactly the ball you see, no
    // bigger (sprite centers sit ON the surface).
    if (this.embers) {this.tickEmbers();}
    // Tipped nade rides the arrowhead: half the ~1.7m shaft forward of
    // center mass, along velocity. Near-zero speed (spawn frame) parks
    // it at center - one frame of it is invisible anyway.
    if (this.tipProp) {
      const tipDir = Projectile._tipDir.copy(this.vel);
      const spd = tipDir.length();
      if (spd > 1) {
        tipDir.multiplyScalar(((this.config.meshScale ?? 1) * 0.5) / spd);
        this.tipProp.position.copy(Projectile._renderPos).add(tipDir);
      } else {
        this.tipProp.position.copy(Projectile._renderPos);
      }
    }
    // F1 is a runtime toggle - create lazily (shells predating the key
    // still show), hide when it's off, spawn nothing in normal play.
    if (urlParams.debug || debugOverlaysOn()) {
      if (!this.dbgCore) {
        const mk = (color: number): THREE.Mesh => {
          const m = new THREE.Mesh(new THREE.SphereGeometry(1, 8, 6), new THREE.MeshBasicMaterial({ color, wireframe: true }));
          this.scene.add(m);
          return m;
        };
        this.dbgCore = mk(0xFF_44_44);
        this.dbgWake = mk(0xFF_AA_22);
        this.dbgCore.scale.setScalar(getWeaponStats(this.config.weaponType).bodyRadius);
      }
      this.dbgCore.visible = true;
      this.dbgCore.position.copy(Projectile._renderPos);
      this.dbgWake!.visible = true;
      this.dbgWake!.position.copy(Projectile._renderPos);
      this.dbgWake!.scale.setScalar(this.hitRadius);
    } else if (this.dbgCore) {
      this.dbgCore.visible = false;
      this.dbgWake!.visible = false;
    }
  }

  private static readonly _renderPos = new THREE.Vector3();
  private static readonly _tipDir = new THREE.Vector3();

  removeProjectileMesh(): void {
    if (this.projectileRemoved) {return;}
    if (this.shadowSlot >= 0) {getShadows()?.free(this);}
    this.glue.dispose(); // retire the harvest ghost too - it's scene-owned
    releaseProjectileInstance(this.mesh);
    // mat/glowMat are cache-shared - never dispose
    if (this.glowMesh) {
      releaseProjectileInstance(this.glowMesh);
    }
    for (const m of [this.dbgCore, this.dbgWake]) {
      if (m) {this.scene.remove(m); m.geometry.dispose(); (m.material as THREE.Material).dispose();}
    }
    this.embers?.dispose(this.scene);
    this.embers = null;
    if (this.tipProp) {
      this.scene.remove(this.tipProp);
      this.tipProp.geometry.dispose();
      (this.tipProp.material as THREE.Material).dispose();
      const corona = this.tipProp.children[0] as THREE.Mesh | undefined;
      if (corona) {corona.geometry.dispose(); (corona.material as THREE.Material).dispose();}
      this.tipProp = null;
    }
    this.projectileRemoved = true;
  }

  /** Diagnostics row - trail + ribbon state for the Alt+Q dump. */
  dbg(): { trail: Record<string, unknown> | null; ribbons: ReturnType<RibbonTrail['dbg']>[] } {
    return {
      trail: this.trail instanceof QuarksTrail ? this.trail.diag() : null,
      ribbons: this.ribbons.map(r => r.dbg()),
    };
  }

  /** Rope dart's far end after connect - the terrain anchor point, or
   *  the reeled victim's live position (the caller repoints it per frame
   *  on body hits). null = in flight, rope end is `rendered`. */
  ropeTo: THREE.Vector3 | null = null;
  /** Remaining reel window - the rope stays drawn through the pull. */
  ropeT = 0;
  /** Attached rope's shrink-only visual length (-1 = not yet measured). */
  public ropeLen = -1;
  /** Connect hold: the line stays attached to its anchor for the yank window. */
  public ropeHold = false;
  /** Finish reel: the free end walks from ropeFree back to the thrower. */
  public ropeRecall = false;
  public readonly ropeFree = new THREE.Vector3();
  public readonly ropeReelFrom = new THREE.Vector3();
  public readonly ropeFromPos = new THREE.Vector3();
  public ropeMax = 0;
  public ropeReelT = 0;
  /** True while the rope should draw: live flight OR inside the reel. */
  get ropeActive(): boolean { return !this.exploded || this.ropeHold || this.ropeRecall; }

  /** Rope dart: caller passes the thrower's CURRENT chest pos each frame
   *  (local player for own darts, replica pos for remote throws). The
   *  line is drawn taut - slack in flight would read as a disconnect. */
  setRope(from: THREE.Vector3, camPos?: THREE.Vector3): void {
    drawRope(this, from, camPos);
  }

  hideRope(): void { if (this.ropeMesh) {this.ropeMesh.visible = false;} }

  /** Embedded shells outlive their trails - the planted corpse IS the
   *  effect, so death waits on the mesh removal too. A hooked rope holds
   *  the shell alive through its reel window the same way. */
  private settled(): boolean {
    return this.exploded && this.trail.empty && this.ribbons.every((r): boolean => r.done)
      && !this.ropeHold && !this.ropeRecall && this.projectileRemoved;
  }

  /** Reel window countdown - the rope outlives the dart by design. */
  private tickRope(dt: number): void {
    if (this.ropeHold) {
      this.ropeT -= dt;
      if (this.ropeT <= 0) {this.startRecall();}
    } else if (this.ropeRecall) {
      // Constant-time reel: the free end lerps anchor→thrower over
      // ROPE_REEL_S regardless of span - a 400m miss retracts as fast
      // as a 20m one, so the line never lingers behind a moving thrower.
      this.ropeReelT += dt;
      const k = Math.min(1, this.ropeReelT / ROPE_REEL_S);
      this.ropeFree.lerpVectors(this.ropeReelFrom, this.ropeFromPos, k);
      // The dart head IS the rope's free end - it rides home too. Pos and
      // rendered follow so trails/mesh/sync agree; a whiffed dart that
      // stays frozen mid-air reads as "disappeared", not "reeled in".
      this.pos.copy(this.ropeFree);
      this.rendered.copy(this.ropeFree);
      this.cellAcc = 0; // rendered = pos + vel*rem - a stale cell remainder would leave the dart head meters off the rope end
      if (!this.projectileRemoved) {
        this.mesh.position.copy(this.ropeFree);
        syncProjectileInstance(this.mesh);
        if (this.glowMesh) {this.glowMesh.position.copy(this.ropeFree); syncProjectileInstance(this.glowMesh);}
      }
      if (k >= 1) {this.ropeRecall = false; this.ropeTo = null; this.hideRope(); this.removeProjectileMesh();}
    }
  }

  startRecall(): void {
    this.ropeHold = false; this.ropeRecall = true; this.ropeReelT = 0;
    this.ropeReelFrom.copy(this.ropeTo ?? this.pos);
    this.ropeFree.copy(this.ropeReelFrom);
  }

  explode(): void {
    if (this.exploded) {return;}
    this.exploded = true;
    // Remote replicas name their pop path for the kb-pop-div census -
    // untagged explode sites collapse to 'other' so the count is honest.
    if (this.isRemote && !this.popClass) {this.popClass = 'other';}
    // A connect holds the line on its anchor for the yank window, then every
    // hook finishes the same way: the free end reels back to the thrower.
    if (this.config.hook) {
      const hit = this.hitPlayerId || this.hitPointValid;
      // Whiff leaves hitPoint unwritten - anchoring there anyway reeled the
      // line back from the world origin instead of where the dart died.
      this.ropeTo = hit ? (this.hitPlayerId ? this.pos : this.hitPoint).clone() : null;
      this.ropeLen = -1; this.ropeMax = 0;
      if (hit) {this.ropeHold = true; this.ropeT = 0.55;}
      else {this.startRecall();}
    } else {this.hideRope();}
    const hook = this.onExploded;
    this.onExploded = null;
    hook?.();
    for (const r of this.ribbons) {r.stop();}
    // Embed-capable shells plant on world hits - no target, a swept
    // contact point to sit at. Fuse pops in mid-air still vanish normally.
    if (this.glue.tryEmbed()) {return;}
    // Shrink-out, not an instant despawn: update() collapses the captured
    // scale to zero over DEATH_FADE_S, then releases the instance slots.
    // A whiffed hook skips it - the dart head rides the recall home at full
    // size and the reel's end releases the mesh there instead.
    if (!this.ropeRecall) {
      this.deadAge = 0;
      this.deathScaleBase.copy(this.mesh.scale);
      if (this.glowMesh) {this.deathGlowBase.copy(this.glowMesh.scale);}
    }
  }

  dispose(): void {
    if (this.disposed) {return;}
    if (this.ropeMesh) { this.scene.remove(this.ropeMesh); this.ropeMesh = null; }
    this.removeProjectileMesh();
    this.driver.release();
    for (const r of this.ribbons) {r.dispose();}
    this.trail.dispose();
    this.disposed = true;
    // Mark dead so a mass-dispose (demo teardown) can't leave a live object
    // updating - update loops key off `dead`, not `disposed`.
    this.dead = true;
  }
}
