import type * as THREE from 'three';
import { BELT_MAX } from '../../../../shared/weapons.js';
import type { ArmorClass } from '../../../../shared/botClasses.js';

// Inventory station channel state - the Tribes refit deck's client half.
// Cooperative rooting: the server pins the move shadow and owns the
// refit; the client zeroes input and snaps the body back for the wire
// window so honest play doesn't fight the shadow. A cheating client that
// moves anyway just forfeits the refit server-side, so nothing here
// needs to be cheat-proof. Extracted from Player.ts - the file is over
// its size pin; the delegates there stay one line each.

/** Structural slice of Player the station logic touches - keeps this
 *  module out of the Player import cycle. */
export interface StationHost {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  health: number;
  readonly maxHealth: number;
  energy: number;
  readonly energyCap: number;
  beltCharges: number;
  loadedShell?: number;
  readonly ammoPool: { clear(): void };
  readonly input: { clearAll(): void };
  applyPendingClass(c?: ArmorClass): void;
  applyPendingPerk(): void;
  applyPendingSkill(): void;
  applyPendingMelee(): void;
  onStationRoot: ((on: boolean) => void) | null;
}

export class StationRefit {
  /** Pin the server rooted us at - while the freeze holds, input is
   *  zeroed and the body snaps back each frame. */
  pinPos: { x: number; y: number; z: number } | null = null;
  private freezeUntil = 0;
  private freezeDurMs = 1;
  private rootedPrev = false;

  constructor(private host: StationHost) {}

  /** invUse on the wire: root in place for the channel. */
  freeze(pos: { x: number; y: number; z: number }, durS: number): void {
    const h = this.host;
    this.pinPos = { x: pos.x, y: pos.y, z: pos.z };
    this.freezeDurMs = durS * 1000;
    this.freezeUntil = performance.now() + this.freezeDurMs;
    h.pos.set(pos.x, pos.y, pos.z);
    h.vel.set(0, 0, 0);
    h.input.clearAll(); // held keys must not queue intent for the release frame
  }

  /** invBreak on the wire: blast/death interruption - release early. */
  release(): void {
    this.pinPos = null;
    this.freezeUntil = 0;
  }

  /** True while rooted - fire/draw paths that care can read it. */
  get rooted(): boolean {
    return this.pinPos !== null && performance.now() < this.freezeUntil;
  }

  /** Remaining channel fraction, 1 at root-in down to 0 at completion -
   *  the HUD ring's collapse driver. 0 when not rooted. */
  get channelFrac(): number {
    if (!this.rooted) {return 0;}
    return Math.max(0, (this.freezeUntil - performance.now()) / this.freezeDurMs);
  }

  /** invDone on the wire: the server's refit landed - wear the banked
   *  picks and refill. Same armory install as the respawn path minus the
   *  fresh-life fields (health is NOT refilled - the healing station owns
   *  that job, and the wire hp echo owns the chassis-delta truth). The
   *  stale prev-health baseline is deliberate: a chassis-down clamp
   *  reads as one honest hurt flash. */
  applyRefit(cls: ArmorClass): void {
    const h = this.host;
    h.applyPendingClass(cls);
    h.applyPendingPerk();
    h.applyPendingSkill();
    h.applyPendingMelee();
    h.health = Math.min(h.health, h.maxHealth);
    h.beltCharges = BELT_MAX;
    h.ammoPool.clear(); // absent cell reads full - the refill IS the clear
    h.energy = h.energyCap;
    h.loadedShell = undefined; // a chambered shell does not survive the re-fit
    this.release();
  }

  /** Per-frame gate inside Player.update: zero the stick while rooted,
   *  fire the HUD edge on transitions, snap the body back post-step.
   *  The freeze lapses on its own clock - invDone/invBreak just end it
   *  early, so a lost wire edge can't strand the player frozen forever.
   *  Returns the post-step pin so the caller re-pins pos/vel, or null. */
  gateInput(input: { forward: number; right: number; jumpHeld: boolean; skiHeld: boolean; moveX: number; moveZ: number }): { x: number; y: number; z: number } | null {
    const {rooted} = this;
    if (rooted !== this.rootedPrev) {
      this.rootedPrev = rooted;
      this.host.onStationRoot?.(rooted);
    }
    if (this.pinPos && !rooted) {this.pinPos = null;}
    if (!rooted) {return null;}
    input.forward = 0; input.right = 0;
    input.jumpHeld = false;
    input.skiHeld = false;
    input.moveX = 0; input.moveZ = 0;
    return this.pinPos;
  }
}
