// TrailDriver owns emitter motion continuity for runtime VFX: one
// central emit-vs-jump decision, ribbon follow binding, teleport/splice
// repair, and leaked-driver self-ejection. Kept apart from quarks system
// lifetime bookkeeping so each runtime contract stays navigable.
import * as THREE from 'three';

/** Runtime-owned emitter motion (VFX overhaul P1). A host registers ONE
 *  driver per trail pack; updateVfx samples the host's pos each frame and
 *  makes the only emit-vs-jump decision - a discontinuity (latency advance,
 *  ray-burst discharge, resync sweep) cuts ribbons + resyncs emitters here,
 *  so callers never declare teleports and a forgotten one can't streak. */
export interface TrailDriverHost {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  /** False while the host is dead/detonated - layers fade but stop emitting. */
  emitting?(): boolean;
  /** Extra gate for ribbon pushes only - a resting host shouldn't pile
   *  co-located samples while its dot emitters still sparkle. */
  ribbonEmitting?(): boolean;
  /** Host's jump policy: how far one tick's move can reach before it
   *  counts as a discontinuity. Default: ~3 frames of travel + 4m slack. */
  maxStep?(dt: number): number;
  /** Default true: emit on the jump frame (each layer's own cut swallows
   *  the deposit). False = suppress emit+push on discontinuity frames -
   *  correction-sweep hosts, where the sweep IS the motion to hide. */
  emitOnJump?: boolean;
}
export interface DriveLayer { emitSegment(dt?: number): void; teleport(): void }
// `follow` is the live-pos anchor RibbonTrail re-pins its head to - the
// driver binds it so the tip tracks the host between pushes instead of
// rendering one frame of travel behind.
export interface DriveRibbon { push(pos: THREE.Vector3, vel: THREE.Vector3): void; clear(): void; follow?: THREE.Vector3 | null; followManaged?: boolean }

const drivers = new Set<TrailDriver>();
export function trailDriverCount(): number { return drivers.size; }

export class TrailDriver {
  private readonly last = new THREE.Vector3(Number.NaN, 0, 0);
  private readonly ribbonEpochs = new WeakMap<object, number>();
  constructor(
    private readonly host: TrailDriverHost,
    private readonly emitters: DriveLayer[],
    private readonly ribbons: DriveRibbon[] = [],
  ) {
    for (const r of this.ribbons) {this.bindRibbon(r);}
    drivers.add(this);
  }

  private bindRibbon(r: DriveRibbon): void {
    r.follow = this.host.pos;
    r.followManaged = true;
    const epoch = (r as { acquireEpoch?: number }).acquireEpoch;
    if (epoch !== undefined) {this.ribbonEpochs.set(r, epoch);}
  }

  /** A probe can revive when the SAME pooled object is reissued before the
   *  leaked driver's next tick. The acquisition epoch still names the old
   *  checkout, so reuse never adopts the new owner's slot. */
  private deadRibbon(r: DriveRibbon): boolean {
    const probe = (r as { slotAlive?: () => boolean }).slotAlive;
    if (probe !== undefined && !probe.call(r)) {return true;}
    const epoch = (r as { acquireEpoch?: number }).acquireEpoch;
    const bound = this.ribbonEpochs.get(r);
    return epoch !== undefined && bound !== undefined && epoch !== bound;
  }
  release(): void { drivers.delete(this); }

  /** Declared teleport: the host re-anchored on purpose (wire-echo
   *  reanchor, rope reel) - clear ribbon samples + resync the jump
   *  baseline so the next tick reads it as fresh travel, not a
   *  discontinuity the central guard has to infer. */
  teleport(): void {
    for (const r of this.ribbons) {r.clear();}
    for (const e of this.emitters) {e.teleport();}
    this.last.copy(this.host.pos);
  }

  /** Echo re-anchor splice: the host corrected its sim position by a
   *  small delta mid-flight. Ribbons shift their whole strip rigidly
   *  (no visible reset - the old behavior cleared the trail every 400ms
   *  reseat); emitters only resync their travel baseline, which costs
   *  them nothing since already-emitted particles are world-space. */
  splice(dx: number, dy: number, dz: number): void {
    for (const r of this.ribbons) {
      (r as DriveRibbon & { shift?(x: number, y: number, z: number): void }).shift?.(dx, dy, dz);
    }
    for (const e of this.emitters) {e.teleport();}
    this.last.copy(this.host.pos);
  }

  /** Late-acquired ribbon joins the managed list - same follow bind and
   *  same worldpos push/jump-clear the ctor ribbons get. */
  add(r: DriveRibbon): void {
    this.bindRibbon(r);
    this.ribbons.push(r);
  }

  tick(dt: number): void {
    if (dt <= 0) {return;} // paused fx clock - pos is frozen, don't misread a seek as travel
    // Self-eject when every managed ribbon is a dead slot and there are no
    // emitters left to drive: an owner that abandons its driver (resync
    // mass-drop, un-disposed recreate) otherwise ticks forever, pushing
    // into reaped slots - the sentry zombiePushes flood (800+/sec live).
    if (this.abandoned()) {
      this.release();
      return;
    }
    const { pos, vel } = this.host;
    // First tick: the host may already have been advanced since the
    // emitters' previousWorldPos was synced (remote spawn's latency
    // lead). NaN reads as "no jump" and emits anyway - depositing a
    // spawn→advanced chord. Resync before the first emit instead.
    if (!Number.isFinite(this.last.x)) {
      for (const e of this.emitters) {e.teleport();}
      this.last.copy(pos);
    }
    // Same budget the old host-side backstop used: ~3 frames of legit
    // travel + slack - beyond that it's a discontinuity every layer cuts.
    const maxStep = this.host.maxStep?.(dt) ?? vel.length() * dt * 3 + 4;
    const jump = pos.distanceToSquared(this.last) > maxStep * maxStep;
    // A stopped host never emits across the gap, so the clear only destroys
    // history: a shell's death-snap (server contact vs replica pos, meters
    // of correction) used to wipe the entire visible trail the instant it
    // hit - exactly when the tail should be fading out.
    const emitting = this.host.emitting?.() ?? true;
    if (jump && emitting) {
      for (const r of this.ribbons) {r.clear();}
      for (const e of this.emitters) {e.teleport();}
    }
    if (this.shouldEmit(jump)) {this.emit(dt);}
    this.last.copy(pos);
  }

  // Self-eject test: every managed ribbon is a dead slot and there are no
  // emitters left to drive - an owner that abandons its driver otherwise
  // ticks forever, pushing into reaped slots.
  private abandoned(): boolean {
    // Every managed ribbon a dead slot = the owner's dispose ran (owner
    // dispose always pairs with driver release) or a purge mass-disposed
    // them - either way a still-ticking driver is leaked, and its
    // emitters only deposit noise at a frozen position. The emitters
    // non-empty exemption made this dead code for projectiles, whose
    // drivers always carry [trail]: they leaked forever (zombiesoak
    // 2026-12-14: pushes into pooled slots from live updateVfx ticks).
    return this.ribbons.length > 0 && this.ribbons.every((r) => {
      // No liveness probe = death unprovable - default alive: a wrong
      // eject kills live emission, a wrong keep only leaks a tick.
      return (r as { slotAlive?: () => boolean }).slotAlive !== undefined && this.deadRibbon(r);
    });
  }

  private shouldEmit(jump: boolean): boolean {
    if (!(this.host.emitting?.() ?? true)) {return false;}
    // Even on the jump frame layers emit by default - their own skipSeg/
    // jump-cut swallows the deposit; emitOnJump=false covers hosts whose
    // correction sweep IS the motion to hide.
    return !jump || this.host.emitOnJump !== false;
  }

  private emit(dt: number): void {
    const { pos, vel } = this.host;
    for (const e of this.emitters) {e.emitSegment(dt);}
    if (this.host.ribbonEmitting?.() ?? true) {
      for (const r of this.ribbons) {
        // Dead handles are dropped, never pushed (the ownership contract
        // from RibbonTrail, implemented once here instead of N owner
        // call sites): a shell whose coil/armed layer was reaped or
        // purge-disposed mid-flight keeps feeding its LIVE layers - the
        // all-dead self-eject can't cover partial death, and pushing the
        // dead slot is exactly the zombiePushes flood (online soak
        // 2026-12-14: proj:plasmagun/disc over the wire). No splice -
        // driver.ribbons IS the owner's array by design (driver.add
        // relies on the sharing); an unprobeable handle defaults alive.
        if ((r as { slotAlive?: () => boolean }).slotAlive !== undefined && this.deadRibbon(r)) {continue;}
        r.push(pos, vel);
      }
    }
  }
}

export function tickTrailDrivers(dt: number): void {
  for (const d of drivers) {d.tick(dt);}
}
