import * as THREE from 'three';
import { setTreeFrozen } from './viewmodel/vmMerge.js';
import { FIST_JAB, FIST_OFF, FIST_ROT, HAMMER_ENTER, HAMMER_COCK, HAMMER_CONTACT, HAMMER_EXIT, HAMMER_ROT_ENTER, HAMMER_ROT_COCK, HAMMER_ROT_CONTACT, HAMMER_ROT_EXIT, MAUL_ENTER, MAUL_COCK, MAUL_CONTACT, MAUL_EXIT, MAUL_ROT_ENTER, MAUL_ROT_COCK, MAUL_ROT_CONTACT, MAUL_ROT_EXIT } from './viewmodel/weaponsGeo.js';
import { MELEE_COOLDOWN } from '../core/config.js';
import { MELEE_FLAVORS, isMeleeFlavor } from '../../../shared/meleeFlavors.js';

// Animation envelopes - the three dip cycles (belt throw, weapon switch,
// melee punch) plus their trigger calls. Split out of ViewModel so that
// file stays pose composition; envelopes only know how to tick a [0..1]
// cycle and (for the switch) swap the live model at the bottom of the dip.

// Belt-item throw (Tribes-style build up): weapon dips, item releases
// mid-animation, weapon raises back. THROW_RELEASE is when the
// projectile should actually spawn.
export const THROW_RELEASE = 0.7; // Tribes Ascend belt-item build-up time
const THROW_LOWER_TIME = 0.18;
const THROW_RAISE_TIME = 0.25;
// Total throw cycle - Player gates primary fire on this: the gun is
// physically lowered, shooting mid-throw means firing through the hip.
export const THROW_TOTAL = THROW_RELEASE + THROW_RAISE_TIME + 0.05;

// Weapon switch: quick lower, swap model at the bottom, raise back up
const SWITCH_LOWER_TIME = 0.12;
const SWITCH_RAISE_TIME = 0.16;
// Sidearm hold-out gates its fire on the raise completing - a "pull it out
// and it's live" beat, same window the viewmodel spends drawing the gun.
export const SIDEARM_DRAW_TIME = SWITCH_LOWER_TIME + SWITCH_RAISE_TIME;

// Shocklance thrust: a fast forward jab - the bolt fires at the apex.
const THRUST_IN = 0.1;   // reach extension
const THRUST_HOLD = 0.07; // full extension - the zap lands here
const THRUST_OUT = 0.26; // retract
const THRUST_TOTAL = THRUST_IN + THRUST_HOLD + THRUST_OUT;

// Warhammer swing. The HANDLE leads: the grip sweeps right→left across
// the frame, the head DRAGS behind it (overlapping action - the base of
// the chain moves, the far end lags), then whips into the contact a
// beat later. That lag is what makes a rigid prop read as a swing
// instead of a slide: the head arrives at the crosshair last, and it is
// arriving fast.
//
// Phases: load (anticipation) → sweep (the handle leads) → whip (the
// head catches up - this is the impact) → hit-stop → follow-through.
// The gun is holstered for the whole swing - the hammer IS the melee,
// and two props in one frame read as clutter.
const SWING_LOAD = 0.055;  // the grip loads back-right, the head cocks over
const SWING_SWEEP = 0.05;  // the grip sweeps right→left
const SWING_WHIP = 0.028;  // the head whips the rest of the way in
const SWING_HIT_HOLD = 0.05;   // hit-stop - the head planted on the target
const SWING_WHIFF_HOLD = 0.018; // whiff snaps through
const SWING_OUT = 0.14;    // follow-through + exit
/** Seconds from the press to the contact frame - impact FX land here. */
export const SWING_CONTACT_T = SWING_LOAD + SWING_SWEEP + SWING_WHIP;
/** Seconds from the press to the strike - the whoosh goes with this. */
export const SWING_STRIKE_T = SWING_LOAD;
/** How much of the head's rotation the sweep covers - the rest is the whip. */
const SWING_HEAD_LAG = 0.35;

// Per-flavor swing specs - the pose keys and phase times one flavor
// flies. Mace/dagger share the horizontal sweep (the dagger is a prop
// swap, not a choreography change); the maul gets the overhead chop:
// longer load sells the wind-up, longer follow-through sells the whiff
// recovery. Damage still adjudicates at intent time - these times are
// presentation only until a flavor earns a server-side windup delay.
interface SwingSpec {
  pos: { enter: THREE.Vector3; cock: THREE.Vector3; contact: THREE.Vector3; exit: THREE.Vector3 };
  rot: { enter: THREE.Euler; cock: THREE.Euler; contact: THREE.Euler; exit: THREE.Euler };
  load: number; sweep: number; whip: number; out: number; headLag: number;
}
const MACE_SPEC: SwingSpec = {
  pos: { enter: HAMMER_ENTER, cock: HAMMER_COCK, contact: HAMMER_CONTACT, exit: HAMMER_EXIT },
  rot: { enter: HAMMER_ROT_ENTER, cock: HAMMER_ROT_COCK, contact: HAMMER_ROT_CONTACT, exit: HAMMER_ROT_EXIT },
  load: SWING_LOAD, sweep: SWING_SWEEP, whip: SWING_WHIP, out: SWING_OUT, headLag: SWING_HEAD_LAG,
};
const SWING_SPECS: Record<string, SwingSpec> = {
  maul: {
    pos: { enter: MAUL_ENTER, cock: MAUL_COCK, contact: MAUL_CONTACT, exit: MAUL_EXIT },
    rot: { enter: MAUL_ROT_ENTER, cock: MAUL_ROT_COCK, contact: MAUL_ROT_CONTACT, exit: MAUL_ROT_EXIT },
    load: 0.16, sweep: 0.08, whip: 0.05, out: 0.26, headLag: 0.3,
  },
};
function swingSpecFor(flavor: string): SwingSpec { return SWING_SPECS[flavor] ?? MACE_SPEC; }

/** FX timing per flavor - fire.ts delays the whoosh/impact to these. */
export function meleeSwingTimes(flavor: string): { strike: number; contact: number } {
  const s = swingSpecFor(flavor);
  return { strike: s.load, contact: s.load + s.sweep + s.whip };
}

// Magazine reload: lower quick, stay down for the duration, raise timed
// so the gun is back exactly when the mag is ready - the envelope is the
// reload's total length, not a fixed cycle.
const RELOAD_LOWER = 0.15;
const RELOAD_RAISE = 0.25;

// Melee punch: CoD-style - the weapon drops low/right like holstering while
// an off-hand fist jabs in from bottom-left. Fast in, impact hold, spring back.
const PUNCH_IN = 0.09;
const PUNCH_HOLD = 0.08;
// Confirmed hits dwell at apex - the "hit frame holds the pose" trick from
// melee game-feel: connect reads as planted, whiff snaps back. Visual only;
// it can't gate the damage path (that resolved already).
const PUNCH_HIT_HOLD = 0.15;
const PUNCH_OUT = 0.32;

export interface EnvHost {
  weapons: Map<number, THREE.Group>;
  /** Live weapon slot - the switch envelope rewrites it at the dip's bottom. */
  activeWeapon: number;
  flashMesh: THREE.Object3D;
  flashMesh2: THREE.Object3D;
  fistGroup: THREE.Object3D;
  hammerGroup: THREE.Object3D;
  /** Field-shell state the switch must re-wrap onto the new gun. */
  shieldShells: readonly THREE.Object3D[];
  shellColor: number;
  setShield(on: boolean, color?: number): void;
  /** Muzzle Z per weapon - the flash park moves with the swap. */
  muzzleZ(wt: number): number;
  /** Muzzle node's real position in group space - x/y included, since
   *  bores sit off-axis on most guns. */
  muzzleGroupPos(wt: number, out: THREE.Vector3): boolean;
}

const _flashPark = new THREE.Vector3();

export class VmEnvelopes {
  private switchT = -1;
  private pendingWeapon = -1;
  private throwT = -1;
  private throwScale = 1; // >1 stretches the wind-up - a satchel plant is deliberate
  private punchT = -1;
  private punchLanded = false;
  private thrustT = -1;
  private swingT = -1;
  private swingLanded = false;
  private swingSpec: SwingSpec = MACE_SPEC;
  /** True while the live swing is the mirrored backswing - the pose
   *  tick reads it, and fire.ts reads it to flip the smear tilt so the
   *  ribbon agrees with the hammer. */
  swingMirrored = false;
  private prevSwingMirrored = false;
  private lastSwingStartMs = -1e9;
  private reloadT = -1;
  private reloadDur = 0;

  constructor(private h: EnvHost) {}

  startThrow(timeScale = 1): void {
    this.throwT = 0;
    this.throwScale = timeScale;
  }

  /** Playback seek/cue entry - plant the envelope at the recorded point
   *  instead of replaying the wind-up from zero. */
  startThrowAt(elapsed: number, timeScale = 1): void {
    this.throwScale = timeScale;
    this.throwT = elapsed >= THROW_TOTAL * timeScale ? -1 : Math.max(0, elapsed);
  }

  cancelThrow(): void {
    this.throwT = -1;
    this.throwScale = 1;
  }

  // Spawn draw - jump straight to the throw envelope's raise segment so
  // the weapon reads "pulled out" on a fresh life instead of pop-in.
  draw(): void {
    this.throwT = THROW_RELEASE;
    this.throwScale = 1;
  }

  // Melee swing: sweeps the weapon aside instead of kicking - reads as a
  // punch, not a shot. No flash (melee isn't a discharge). `landed` runs
  // the connect variant - the apex hold stretches so the hit visibly STOPS
  // on the target instead of slicing through it.
  punch(landed = false): void {
    this.punchT = 0;
    this.punchLanded = landed;
    this.h.fistGroup.visible = true;
  }

  // Lower → swap model at the bottom → raise. Cosmetic only; firing isn't gated.
  switchWeapon(index: number): void {
    if (index === this.h.activeWeapon && this.switchT < 0) {
      // Same-weapon calls skip the dip - but the guard can't assume the
      // group is already shown: spawn arms activeWeapon=0 while every
      // model still sits built-hidden, so arming BoltLauncher (wt 0)
      // would leave it invisible until the first real swap.
      const cur = this.h.weapons.get(index);
      if (cur && !cur.visible) {cur.visible = true; setTreeFrozen(cur, false);}
      return;
    }
    this.pendingWeapon = index;
    if (this.switchT < 0) {this.switchT = 0;} // already lowering: just retarget
  }

  /** The forward jab - one-shot pull-out weapons (shocklance) time
   *  their discharge to the apex. */
  thrust(): void {
    this.thrustT = 0;
  }

  /** Seconds until the thrust reaches full extension - the caller fires
   *  the bolt at exactly this offset so the zap reads at the stab's end. */
  static readonly THRUST_APEX = THRUST_IN;

  /** The melee swing - warhammer chops across while the gun dips.
   *  `landed` stretches the connect dwell so the head visibly STOPS
   *  on the target instead of sweeping through it. */
  swing(landed = false, flavor = 'mace'): void {
    // Combo chaining (Vermintide/Dying Light style): a swing that follows
    // the previous one closely is the mirrored BACKSWING - the arm's
    // natural pendulum, so spam/held melee alternates sides. A fresh
    // opener always comes from the right. Window per the user's rule:
    // 30% grace past the melee cycle - perfect spam (one swing per
    // cooldown) always chains, a deliberate re-poke after a beat resets.
    // The cycle is the FLAVOR's cadence (Player.meleeCooldown scales
    // MELEE_COOLDOWN by interval/mace.interval the same way) - a fixed
    // mace window can never chain the maul's 1.8s refire, which left
    // every maul swing playing the same side instead of the X.
    const now = performance.now();
    const flavorInterval = isMeleeFlavor(flavor) ? MELEE_FLAVORS[flavor].interval : MELEE_FLAVORS.mace.interval;
    const cycleS = MELEE_COOLDOWN * (flavorInterval / MELEE_FLAVORS.mace.interval);
    const chained = now - this.lastSwingStartMs < cycleS * 1.3 * 1000;
    this.swingMirrored = chained ? !this.prevSwingMirrored : false;
    this.prevSwingMirrored = this.swingMirrored;
    this.lastSwingStartMs = now;
    this.swingT = 0;
    this.swingLanded = landed;
    this.swingSpec = swingSpecFor(flavor);
    this.h.hammerGroup.visible = true;
  }

  /** Magazine reload - durS is the reload's whole length; the raise is
   *  timed inside it so the gun is back exactly when the mag is ready. */
  startReload(durS: number): void {
    this.reloadT = 0;
    this.reloadDur = Math.max(durS, RELOAD_LOWER + RELOAD_RAISE);
  }

  /** Tick all envelopes, returning their scalars for the pose
   *  composition pass. */
  tick(dt: number): { dip: number; switchDip: number; punch: number; thrust: number; swing: number; reload: number } {
    return {
      dip: this.updateThrowDip(dt),
      switchDip: this.updateSwitchDip(dt),
      punch: this.updatePunchDip(dt),
      thrust: this.updateThrustDip(dt),
      swing: this.updateSwingDip(dt),
      reload: this.updateReloadDip(dt),
    };
  }

  // Reload envelope: quick lower, hold down for the body of the reload,
  // raise in the last RELOAD_RAISE seconds - the mag clicks in as the
  // gun comes back, not after.
  private updateReloadDip(dt: number): number {
    if (this.reloadT < 0) {return 0;}
    this.reloadT += dt;
    const t = this.reloadT;
    const dur = this.reloadDur;
    if (t >= dur) { this.reloadT = -1; return 0; }
    if (t < RELOAD_LOWER) {
      const u = t / RELOAD_LOWER;
      return u * u * (3 - 2 * u); // smoothstep in - a deliberate lower, not a drop
    }
    if (t < dur - RELOAD_RAISE) {return 1;}
    const u = (t - (dur - RELOAD_RAISE)) / RELOAD_RAISE;
    return 1 - u * u * (3 - 2 * u);
  }

  // Throw anim: quick lower, hold through release, spring back up
  private updateThrowDip(dt: number): number {
    if (this.throwT < 0) {return 0;}
    this.throwT += dt;
    const t = this.throwT / this.throwScale; // normalized - release lands at THROW_RELEASE*scale
    if (t >= THROW_TOTAL) {
      this.throwT = -1;
      return 0;
    }
    if (t < THROW_LOWER_TIME) {return t / THROW_LOWER_TIME;}
    if (t < THROW_RELEASE + 0.07) {return 1;}
    return Math.max(0, 1 - (t - THROW_RELEASE - 0.07) / THROW_RAISE_TIME);
  }

  // Weapon switch: lower, swap at the bottom, raise
  private updateSwitchDip(dt: number): number {
    if (this.switchT < 0) {return 0;}
    this.switchT += dt;
    const t = this.switchT;
    if (t < SWITCH_LOWER_TIME) {return t / SWITCH_LOWER_TIME;}
    // The show edge runs even when pending === active: a mid-dip retarget
    // to the already-active weapon skipped the swap entirely and left a
    // built-hidden model invisible forever (the invisible bolt launcher).
    if (this.pendingWeapon >= 0) {
      const swapped = this.pendingWeapon !== this.h.activeWeapon;
      if (swapped) {
        const prev = this.h.weapons.get(this.h.activeWeapon);
        if (prev) {prev.visible = false; setTreeFrozen(prev, true);}
        this.h.activeWeapon = this.pendingWeapon;
      }
      const next = this.h.weapons.get(this.h.activeWeapon);
      if (next) {next.visible = true; setTreeFrozen(next, false);}
      if (swapped) {
        // The field shell wraps the OLD gun's silhouette - re-wrap the new one.
        if (this.h.shieldShells.length > 0) { this.h.setShield(false); this.h.setShield(true, this.h.shellColor); }
        // Park the flash at the muzzle NODE - the old z-only park left the
        // quads on the group centerline, buried inside guns whose bore is
        // offset in x/y (plasma repeater's muzzle is off-center).
        if (this.h.muzzleGroupPos(this.h.activeWeapon, _flashPark)) {
          this.h.flashMesh.position.copy(_flashPark);
          this.h.flashMesh2.position.copy(_flashPark);
        } else {
          this.h.flashMesh.position.z = this.h.muzzleZ(this.h.activeWeapon);
          this.h.flashMesh2.position.z = this.h.flashMesh.position.z;
        }
      }
    }
    const dip = Math.max(0, 1 - (t - SWITCH_LOWER_TIME) / SWITCH_RAISE_TIME);
    if (dip <= 0) { this.switchT = -1; this.pendingWeapon = -1; }
    return dip;
  }

  // Thrust envelope: fast reach-out, brief apex dwell, retract - the
  // scalar is the extension 0→1→0 (ease-in on the jab, ease-out on the
  // return so the strike doesn't spring like a kick).
  private updateThrustDip(dt: number): number {
    if (this.thrustT < 0) {return 0;}
    this.thrustT += dt;
    const t = this.thrustT;
    if (t >= THRUST_TOTAL) { this.thrustT = -1; return 0; }
    if (t < THRUST_IN) {
      const u = t / THRUST_IN;
      return u * u * (3 - 2 * u); // smoothstep - accelerates into the lunge
    }
    if (t < THRUST_IN + THRUST_HOLD) {return 1;}
    const u = (t - THRUST_IN - THRUST_HOLD) / THRUST_OUT;
    return 1 - u * u * (3 - 2 * u);
  }

  // Hammer swing envelope: load → sweep → whip → hit-stop → follow-through.
  // Position and rotation run on SEPARATE clocks - the grip's path and
  // the head's rotation are interpolated independently, so the head can
  // lag the handle and then snap into the contact.
  private updateSwingDip(dt: number): number {
    const v = this.poseSwingDip(dt);
    // Mirror across the screen-vertical plane for the backswing. The pose
    // mirror of a rigid body is quaternion conjugation q'=(qx,-qy,-qz,qw)
    // - negating EULER components is not M*R*M under XYZ composition and
    // at the cock pose's -0.8 rad yaw it threw the head across the frame
    // instead of mirroring it. But rotation was never the off-center
    // problem: hammerGroup rides vm.group, whose origin sits ~0.25 right
    // of the crosshair at 0.8 scale, so a bare x-flip mirrors the arc
    // around that right-offset plane instead of the screen center and
    // the whole backswing plays compressed on the right half. Camera-
    // space mirror wants world x' = -world x: with world = px + ps*x
    // that makes local x' = -x - 2*px/ps. The parent's small sway
    // rotations are first-order noise against the exact math.
    if (this.swingMirrored && this.swingT >= 0) {
      const hg = this.h.hammerGroup;
      const { parent } = hg;
      const px = parent ? parent.position.x : 0;
      const ps = parent && parent.scale.x !== 0 ? parent.scale.x : 1;
      hg.position.x = -hg.position.x - 2 * px / ps;
      const { quaternion: q } = hg;
      q.set(q.x, -q.y, -q.z, q.w);
    }
    return v;
  }

  private poseSwingDip(dt: number): number {
    if (this.swingT < 0) {return 0;}
    this.swingT += dt;
    const spec = this.swingSpec;
    const hold = this.swingLanded ? SWING_HIT_HOLD : SWING_WHIFF_HOLD;
    const loadEnd = spec.load;
    const sweepEnd = loadEnd + spec.sweep;
    const whipEnd = sweepEnd + spec.whip;
    const holdEnd = whipEnd + hold;
    const total = holdEnd + spec.out;
    const t = this.swingT;
    const hg = this.h.hammerGroup;
    // The gun rides the swing scalar DOWN into a holster dip and back - 
    // same lower→action→raise the sidearm draw plays. It stays visible
    // the whole time; the dip carries it offscreen so the hammer owns
    // the frame, then it draws back up when the swing ends.
    if (t >= total) {
      this.swingT = -1;
      hg.visible = false;
      hg.position.copy(spec.pos.enter);
      hg.rotation.copy(spec.rot.enter);
      return 0;
    }
    if (t < loadEnd) {
      // Load: the grip pulls back and the head cocks over. The handle is
      // what the player sees coming in. The dip scalar rises with the
      // load - the gun lowers as the head cocks, not before.
      const u = t / spec.load;
      const e = u * u * (3 - 2 * u);
      hg.position.lerpVectors(spec.pos.enter, spec.pos.cock, e);
      hg.rotation.set(
        spec.rot.enter.x + (spec.rot.cock.x - spec.rot.enter.x) * e,
        spec.rot.enter.y + (spec.rot.cock.y - spec.rot.enter.y) * e,
        spec.rot.enter.z + (spec.rot.cock.z - spec.rot.enter.z) * e,
      );
      return e;
    }
    if (t < sweepEnd) {
      // The handle leads: the grip accelerates across while the head
      // only covers a fraction of its rotation - it is being dragged.
      const u = (t - loadEnd) / spec.sweep;
      const e = 1 - (1 - u) * (1 - u);
      hg.position.lerpVectors(spec.pos.cock, spec.pos.contact, e);
      const r = e * spec.headLag;
      hg.rotation.set(
        spec.rot.cock.x + (spec.rot.contact.x - spec.rot.cock.x) * r,
        spec.rot.cock.y + (spec.rot.contact.y - spec.rot.cock.y) * r,
        spec.rot.cock.z + (spec.rot.contact.z - spec.rot.cock.z) * r,
      );
      return 1;
    }
    if (t < whipEnd) {
      // The whip: the head snaps the rest of the way into the contact.
      // Fast in, hard stop - the impact frame.
      const u = (t - sweepEnd) / spec.whip;
      const e = 1 - (1 - u) * (1 - u) * (1 - u);
      const r = spec.headLag + (1 - spec.headLag) * e;
      hg.position.copy(spec.pos.contact);
      hg.rotation.set(
        spec.rot.cock.x + (spec.rot.contact.x - spec.rot.cock.x) * r,
        spec.rot.cock.y + (spec.rot.contact.y - spec.rot.cock.y) * r,
        spec.rot.cock.z + (spec.rot.contact.z - spec.rot.cock.z) * r,
      );
      return 1;
    }
    if (t < holdEnd) {
      // Hit-stop: the head is planted on the target.
      hg.position.copy(spec.pos.contact);
      hg.rotation.copy(spec.rot.contact);
      return 1;
    }
    // Follow-through: the head carries on past the target and out.
    // It keeps rotating (momentum) while the grip settles.
    const u = (t - holdEnd) / spec.out;
    const ep = u * u * (3 - 2 * u);
    const er = 1 - (1 - u) * (1 - u);
    hg.position.lerpVectors(spec.pos.contact, spec.pos.exit, ep);
    hg.rotation.set(
      spec.rot.contact.x + (spec.rot.exit.x - spec.rot.contact.x) * er,
      spec.rot.contact.y + (spec.rot.exit.y - spec.rot.contact.y) * er,
      spec.rot.contact.z + (spec.rot.exit.z - spec.rot.contact.z) * er,
    );
    return 1 - u;
  }

  // Punch swing envelope: snap in, brief apex hold, spring back out.
  // Also flies the fist - weapon envelope drives the gun, this moves the glove.
  private updatePunchDip(dt: number): number {
    if (this.punchT < 0) {return 0;}
    this.punchT += dt;
    const t = this.punchT;
    const hold = this.punchLanded ? PUNCH_HIT_HOLD : PUNCH_HOLD;
    const total = PUNCH_IN + hold + PUNCH_OUT;
    if (t >= total) {
      this.punchT = -1;
      this.h.fistGroup.visible = false;
      this.h.fistGroup.position.copy(FIST_OFF);
      this.h.fistGroup.rotation.copy(FIST_ROT);
      return 0;
    }
    // oxlint-disable-next-line init-declarations -- assigned later
    let env!: number;
    if (t < PUNCH_IN) {env = t / PUNCH_IN;}
    else if (t < PUNCH_IN + hold) {env = 1;}
    else {env = 1 - (t - PUNCH_IN - hold) / PUNCH_OUT;}
    // Fist leads: it jabs in on the weapon's way out and snaps back first
    let ft = Math.max(0, 1 - (t - PUNCH_IN - hold - 0.05) / 0.12);
    if (t < PUNCH_IN) {ft = t / PUNCH_IN;}
    else if (t < PUNCH_IN + hold + 0.05) {ft = 1;}
    const ease = 1 - (1 - ft) * (1 - ft); // ease-out - fast launch, lands hard
    this.h.fistGroup.position.lerpVectors(FIST_OFF, FIST_JAB, ease);
    // Chop roll - the warhammer cocks high (wound back) and follows
    // through low; without the roll the prop reads as a straight jab,
    // not a swing.
    this.h.fistGroup.rotation.z = FIST_ROT.z - 0.55 + ease * 0.95;
    return env;
  }
}
