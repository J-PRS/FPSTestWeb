import type * as THREE from 'three';

export interface ProjectileConfig {
  name: string; // unique identifier, e.g. 'rocket', 'disc'
  displayName: string;
  weaponType: number; // numeric ID for demo protocol (0=rocket, 1=disc)
  speed: number;
  /** Shooter-velocity inheritance fraction (default 0.5). 0 = the flight
   *  line is pure aim - must mirror WEAPONS[].inherit on the shared row. */
  inherit?: number;
  gravity: boolean; // world gravity bends the arc - never a custom value
  explosionRadius: number;
  force: number;
  forceMode: 'push' | 'pull';
  bodyRadius: number; // core hitbox for direct hits
  hitMin: number;
  hitMax: number;
  hitGrow: number;
  forceMultiplier: number;
  aoeDamage: number;
  aoeRadius: number;
  damageColor: string;
  trailColors: THREE.Color[];
  trailParticlesPerUnit: number;
  trailLifeMin: number;
  trailLifeMax: number;
  trailSpread: number;
  trailForwardSpread: number;
  trailParticleGravity: number;
  trailOpacity: number;
  trailBaseSize: number;
  trailSizeRange: number;
  trailScaleMin: number;
  trailScaleMax: number;
  trailRampIn: number;
  /** Particle-life ramp - emitted droplets live shorter near the muzzle,
   *  scaling toward full life over this many flight seconds (short tail
   *  up close, full tail far out). Same contract as meshRampInDuration. */
  trailLifeRampDuration?: number;
  trailLifeStartScale?: number; // default 0.25
  /** Emission hold-off - no droplets before the shell has traveled this
   *  many meters from its birth point. SPATIAL, never seconds: the hold
   *  exists to keep the trail out of the muzzle/camera near zone, and a
   *  time hold scales with speed (0.1s = 40m of bare flight on a 400m/s
   *  railgun slug). The emitter stays anchored meanwhile so resume
   *  doesn't streak. */
  trailHoldM?: number;
  meshColor: number;
  meshType: string;
  /** Lit body material (Phong + specular) instead of the flat unlit
   *  default - iron shells need shading to read as balls, not discs. */
  litMesh?: boolean; // 'rocket', 'disc' - Projectile class dispatches on this
  /** Body contact pays its hit and the shell KEEPS FLYING (javelin
   *  skewer) - mirrors the shared stats.pierce the server sweep reads. */
  pierce?: boolean;
  /** Explicit body material override (e.g. the viewmodel gun bodyMat) -
   *  wins over meshColor/litMesh; shared, never mutated. */
  bodyMaterial?: THREE.Material;
  glowShell: boolean;
  glowColor: number;
  glowOpacity: number;
  glowScale?: number; // override glow mesh size; defaults to hitRadius if not set
  /** Glow shell silhouette: 'sphere' = the classic proxy bubble;
   *  'wakeCone' = a vapor-cone (shock collar) - apex at the shell, flaring
   *  backward along -velocity, base radius still tracking hitRadius. */
  glowShape?: 'sphere' | 'wakeCone';
  /** Armed-light pulse - the glow shell breathes in scale (per-instance
   *  matrix, so it survives material sharing). `fuseRamp` quickens the
   *  blink as maxLifetime runs out - the classic "beeping faster" tell. */
  glowPulse?: { hz: number; depth: number; fuseRamp?: boolean };
  meshRampIn?: boolean; // default OFF - opt in per weapon
  meshRampInDuration?: number; // default 0.2s, capped at 40% of maxLifetime
  meshStartScale?: number; // default 0.2
  /** Opacity ramp-in, seconds - orthogonal to the scale ramp (combine,
   *  swap, or run either alone). During the window the shell draws as a
   *  standalone transparent mesh OUTSIDE the instanced pool (per-instance
   *  alpha doesn't exist), then joins the pool when opaque. A huge shell
   *  at the muzzle reads as charge-up instead of an opaque blob. */
  meshFadeIn?: number;
  meshFadeStart?: number; // starting opacity, default 0 - curve is fast-early either way
  /** Fully-invisible lead-in before the opacity ramp starts, seconds.
   *  At 80 m/s each 50ms is 4m of travel - the shell's first visible
   *  frame happens further out where it's small, and the muzzle flash
   *  owns the birth frames it never renders in. */
  meshFadeDelay?: number;
  /** Size multiplier on the body mesh after ramp-in - the shared 'rocket'
   *  geo is tuned for darts; heavy shells (mortar) bump this for a fat
   *  silo silhouette without forking the geometry. */
  meshScale?: number;
  /** Skip the per-frame blob-shadow sliver - bright energy bolts
   *  (autocannon) read wrong dragging a shadow. */
  noShadow?: boolean;
  terrainOffset: number;
  needsServerTracking: boolean;
  maxLifetime?: number; // 0 or undefined = no auto-explode; >0 auto-explodes after age reaches this (seconds)
  ttlJitter?: number; // per-shot fuse spread ±fraction, seeded from serverProjectileId so replicas agree
  trailMeshType?: 'sphere' | 'ring' | 'disc' | 'billboard'; // trail particle geometry; defaults to sphere
  noExplosion?: boolean; // true = hit produces no explosion/knockback (hitscan-style bullets)
  /** The shell's body IS the ammunition: on contact it bursts into rock
   *  shards (BallDebris) instead of drawing a blast dome - the bombard's
   *  crumble. The blast still runs the standard splash sphere; this only
   *  swaps the dome presentation for debris. */
  crumbles?: boolean;
  /** Heavy solid-shot impact feedback: terrain hits kick a chunky dirt
   *  geyser (clods + dust veil) instead of the bullet spark puff, and
   *  no round bullet-pock decal is stamped - the 30mm strafe read. */
  dirtKick?: boolean;
  /** Ember shell parked exactly on the live hitRadius (icosphere corners) -
   *  the collider's real-time size reads in play, not just in F1 debug. */
  wakeEmbers?: boolean;
  /** Ball shells that still detonate (cannon/gonne/basilisk): burst the
   *  shell into BallDebris shards ALONGSIDE the normal blast dome - the
   *  dome sells the charge, the shards sell the ball coming apart. */
  burstShards?: boolean;
  ribbonTrail?: boolean; // flat ribbon trail strip (single mesh, cheap) in addition to particles - ON by default; set false to opt out
  ribbonLanes?: number; // 1 = single strip; 3 = main band + 2 offset core lanes (default)
  ribbonWidth?: number;
  ribbonLife?: number;
  ribbonRampIn?: number; // emitter ramp-in seconds: the streak's effective life grows 0->full over this window, so the trail extends in length behind the shell; width is not ramped
  ribbonColor?: number;
  ribbonCoreColor?: number;
  /** Distance-LOD opt-out: the streak keeps full length+width at any
   *  range. For shells fast enough that the 150m lod compression kicks
   *  in within a fraction of a second and reads as a broken trail. */
  ribbonNoLod?: boolean;
  /** Quake-2 coil - a thin ribbon sub-sampled onto a helix around the
   *  flight path, layered over the straight core lanes (effects/railSpiral). */
  railSpiral?: boolean;
  bounces?: boolean; // bounce off terrain instead of exploding (grenade launcher); fuse still applies
  bounceSfx?: string; // /sfx/<name>.ogg ping played positionally on each bounce
  bounceRestitution?: number; // velocity kept along the terrain normal per bounce
  bounceFriction?: number; // tangential velocity kept per bounce
  maxBounces?: number; // die on the Nth terrain hit (flak shards); undefined = bounce until fuse
  firstBounceVelScale?: number; // |v| *= this on the FIRST terrain bounce only (shared WeaponStats.firstBounceVelScale)
  lodgeBounce?: number; // first terrain contact lodges the shell in place, pops this many seconds later (shared WeaponStats.lodgeBounce)
  fuseAfterBounce?: number; // first terrain bounce clamps the fuse to now+this many seconds (shared WeaponStats.fuseAfterBounce)
  armTime?: number; // T2 mortar arming delay: contacts before this age BOUNCE, after it they detonate
  bodyArmTime?: number; // bodies pop on contact at/after this age (defaults to armTime); 0 = GL: pops bodies at any age while still bouncing off dirt
  sticks?: boolean; // sticky launcher: on contact the bomb freezes in place and waits out its fuse; a detonation cooks off sibling sticks in radius
  rides?: boolean;  // belt sticky: while airborne a same-owner shell inside catch range swallows it dead-center; it rides to the host's contact point
  /** Cluster carrier - detonation spawns `count` VISUAL bomblets
   *  (BOMBLET_CONFIG) in a cone of half-angle `spread` (rad) around the
   *  carrier's heading. `fuse` caps bomblet lifetime - omit for
   *  contact-only bombs that must land before they pop (MRV rain).
   *  Damage is server-side via WeaponStats.cluster. */
  cluster?: { count: number; spread: number; fuse?: number;
    /** true = uniform sphere scatter + full carrier-velocity inherit
     *  (MRV rain). Absent = upward cone biased along the carrier heading. */
    sphere?: boolean };
  /** Carrier-specific bomblet look - MRVBomblet config etc. Absent = the
   *  belt's shared BOMBLET_CONFIG. */
  bomblet?: ProjectileConfig;
  /** Body contact doesn't detonate - the shell flies through players and
   *  creatures (MRV carrier: a direct hit would make it a fast mortar;
   *  the fuse airburst IS the attack). Terrain bounce + interception
   *  by bolts/fields still apply. */
  passThroughTargets?: boolean;

  /** Mid-flight hitscan discharge (remote railgun): at `delay` seconds the
   *  slug fires a beam along its velocity - implemented as one giant swept
   *  step so terrain/target/obstacle hits apply to the beam - then dies at
   *  the hit point or at `range` on a clean miss. Values come from the
   *  shared WEAPONS table (rayDelay/rayRange) so the server's reach check
   *  allows the jump. */
  rayBurst?: { delay: number; range: number };
  /** Impact VFX variant - the blast's silhouette, per weapon family:
   *  'energy' = ring+spikes, no smoke (disc/plasma); 'kinetic' = a hard
   *  strike (railgun slugs, javelin); 'concussion' = heavy HE, blacker
   *  smoke + dirt debris (mortar/cannon/warhead); 'arc' = electric pop
   *  (lightning); 'splash' = droplets + mist (sprinkler hose);
   *  'punch' = melee puff. Unset = the shared powder recipe. */
  vfx?: 'splash' | 'punch' | 'energy' | 'kinetic' | 'concussion' | 'arc' | 'bolt' | 'flak' | 'shellburst' | 'impact' | 'smoke';
  /** Ground ring spawns AT the AOE edge and thins+fades out instead of
   *  expanding past the damage line (the honest-read blast variant). */
  staticRing?: boolean;
  /** Terrain/structure hits: the shell stays planted at the contact point
   *  for N seconds, then shrinks away - a javelin quivering in the dirt.
   *  Combat resolution is unchanged (impact still reports immediately). */
  embeds?: number;
  /** Rope dart (Hook): contact is a reel, not a blast - body hits yank
   *  the victim toward the shooter, anything else yanks the shooter
   *  toward the anchor. Impact resolves the pull + rope FX itself. */
  hook?: boolean;
  /** Swinging chain (Chain): contact anchors a persistent rope on the
   *  owner - the movement sim owns the constraint until release. Impact
   *  just retires the dart quietly; the wire 'chain' edge draws it. */
  chain?: boolean;
}
