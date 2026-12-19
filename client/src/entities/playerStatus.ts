import type * as THREE from 'three';

import { STATUS } from '../../../shared/status.js';
import { SHIELD_DMG_PER_ENERGY } from './player/skills.js';
import {type ShieldBubble, makeContouredShield, makeShieldBubble} from '../effects/shieldBubble.js';
import { makeContouredCloak } from '../effects/cloakShell.js';

// Toggle-status family - cloak/shield/mend flags + the wire status byte
// + the third-person shield bubble + spectator ghost-flight. Split from
// Player.ts: owns the flags and their setters; the host keeps everything
// they reach (energy, model visibility, pending inputs, hooks).
export interface StatusHost {
  isDead: boolean;
  thirdPerson: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  energy: number;
  scene: THREE.Scene;
  model: { setVisible(v: boolean): void; setGhost?(on: boolean): void; object3D: THREE.Object3D | null } | null;
  skills: { forceShieldOff(): void; reset(): void };
  input: { firePending: boolean; jetPending: boolean };
  onCloak: ((on: boolean) => void) | null;
  onShield: ((on: boolean) => void) | null;
  onMend: ((on: boolean) => void) | null;
  onSpectate: ((on: boolean) => void) | null;
}

export class PlayerStatus {
  cloaked = false;
  smokeCloaked = false;
  shielded = false;
  mending = false;
  spectating = false;

  // Third-person bubble - lazily built so a non-shield slot costs nothing.
  shieldBubble: ShieldBubble | null = null;
  // Mend glow - same aura remotes see (RemoteAuras 'mend'), so healing
  // reads on your own body in third person, not just to everyone else.
  mendBubble: ShieldBubble | null = null;
  // Cloak scanline shell - same contoured family, third person only.
  cloakShell: ShieldBubble | null = null;
  /** Model roots the contoured shells were built on - a GLB swap strands
   *  them (see tickBubble's rebuild). */
  private shieldRoot: object | null = null;
  private cloakRoot: object | null = null;
  private mendRoot: object | null = null;

  constructor(private h: StatusHost) {}

  // All toggle states collapse into the wire status byte - one place
  // computes it so a new channel never forgets its wire bit.
  bits(): number {
    return (this.cloaked ? STATUS.CLOAK : 0)
         | (this.shielded ? STATUS.SHIELD : 0)
         | (this.mending ? STATUS.MEND : 0);
  }

  setCloaked(on: boolean): void {
    if (this.cloaked === on) {return;}
    this.cloaked = on;
    this.paintCloak();
  }

  /** Server-granted smoke cloak: same visuals as the toggle, but never the
   *  claim bit, so it can't start an energy drain. */
  setSmokeCloaked(on: boolean): void {
    if (this.smokeCloaked === on) {return;}
    this.smokeCloaked = on;
    this.paintCloak();
  }

  private paintCloak(): void {
    const {h} = this;
    const on = this.cloaked || this.smokeCloaked;
    // Own body never vanishes for its owner - cloak ghosts it like the
    // FP viewmodel does; invisibility is only what ENEMIES get on the
    // wire (RemotePlayer cloakHidden path).
    h.model?.setVisible(h.thirdPerson && !h.isDead && !this.spectating);
    h.model?.setGhost?.(on);
    if (on && !this.cloakShell) {
      const root = h.model?.object3D;
      this.cloakShell = root ? makeContouredCloak(root) : null;
      this.cloakRoot = root ?? null;
    }
    this.syncBubbleVisibility(); // an active mend must not glow an invisible body
    h.onCloak?.(on);
  }

  setShielded(on: boolean): void {
    const {h} = this;
    if (this.shielded === on) {return;}
    this.shielded = on;
    if (on && !this.shieldBubble) {
      const root = h.model?.object3D;
      this.shieldBubble = (root ? makeContouredShield(root) : null) ?? makeShieldBubble(h.scene);
      this.shieldRoot = this.shieldBubble && root ? root : null;
    }
    // Own bubble only renders in third person - in first person it would
    // swallow the camera; the gun shell + vignette are the FP read instead.
    this.syncBubbleVisibility();
    h.onShield?.(on);
  }

  syncBubbleVisibility(): void {
    if (this.shieldBubble) {this.shieldBubble.mesh.visible = this.shielded && this.h.thirdPerson;}
    const cloakOn = this.cloaked || this.smokeCloaked;
    if (this.mendBubble) {this.mendBubble.mesh.visible = this.mending && this.h.thirdPerson && !cloakOn;}
    if (this.cloakShell) {this.cloakShell.mesh.visible = cloakOn && this.h.thirdPerson;}
  }

  setMending(on: boolean): void {
    if (this.mending === on) {return;}
    this.mending = on;
    if (on && !this.mendBubble) {
      // Contoured shell - healing should read ON the body like the FP
      // gun shell does, not as a bubble standing around it. Sphere is
      // the pre-model-load fallback only.
      const root = this.h.model?.object3D;
      this.mendBubble = (root ? makeContouredShield(root, 0x3F_DD_6F) : null)
        ?? makeShieldBubble(this.h.scene, 1.6, 0x3F_DD_6F);
      this.mendRoot = root ?? null;
    }
    this.syncBubbleVisibility();
    this.h.onMend?.(on);
  }

  /** Contoured clones ride the model's skinned meshes - a class/tier GLB
   *  swap carries them out of the scene with the corpse while the
   *  ShaderMaterial leaks undisposed (same disease as the remote-aura
   *  setShield x117 conviction). Rebuild the frame the root goes stale. */
  private refreshShell(kind: 'shield' | 'mend'): void {
    const isMend = kind === 'mend';
    const bubble = isMend ? this.mendBubble : this.shieldBubble;
    if (!bubble) {return;}
    const root = this.h.model?.object3D ?? null;
    const tracked = isMend ? this.mendRoot : this.shieldRoot;
    if (!root || !tracked || root === tracked) {return;}
    const color = isMend ? 0x3F_DD_6F : 0x3F_A8_DD;
    const vis = bubble.mesh.visible;
    bubble.dispose();
    const rebuilt = makeContouredShield(root, color)
      ?? makeShieldBubble(this.h.scene, isMend ? 1.6 : 2.2, color);
    rebuilt.mesh.visible = vis;
    if (isMend) {this.mendBubble = rebuilt; this.mendRoot = root;}
    else {this.shieldBubble = rebuilt; this.shieldRoot = root;}
  }

  /** Bubble follows the body and keeps fading while up. */
  tickBubble(dt: number): void {
    this.refreshShell('shield');
    this.refreshShell('mend');
    // Cloak shell rebuild on GLB swap - same stranded-clone disease.
    if (this.cloakShell) {
      const root = this.h.model?.object3D ?? null;
      if (root && this.cloakRoot && root !== this.cloakRoot) {
        const vis = this.cloakShell.mesh.visible;
        this.cloakShell.dispose();
        this.cloakShell = makeContouredCloak(root);
        this.cloakRoot = root;
        if (this.cloakShell) {this.cloakShell.mesh.visible = vis;}
      }
      this.cloakShell?.update(dt);
    }
    if (this.shieldBubble) {
      this.shieldBubble.update(dt);
      if (this.shielded) {this.shieldBubble.mesh.position.set(this.h.pos.x, this.h.pos.y - 0.6, this.h.pos.z);}
    }
    if (this.mendBubble) {
      this.mendBubble.update(dt);
      if (this.mending) {this.mendBubble.mesh.position.set(this.h.pos.x, this.h.pos.y - 0.5, this.h.pos.z);}
    }
  }

  /** Inbound damage while the bubble is up burns energy (10 dmg = 1 energy)
   *  instead of health. Returns the health damage that still gets through - 
   *  zero while the tank holds. */
  absorbShieldDamage(dmg: number): number {
    const {h} = this;
    if (!this.shielded) {return dmg;}
    h.energy = Math.max(0, h.energy - dmg / SHIELD_DMG_PER_ENERGY);
    this.shieldBubble?.flash();
    if (h.energy <= 0) {
      h.skills.forceShieldOff();
      return 0; // popped exactly on empty - the breaking hit is still soaked
    }
    return 0;
  }

  toggleSpectator(): void {
    const {h} = this;
    if (h.isDead) {return;} // dead already gives you this cam
    this.spectating = !this.spectating;
    // Land mid-toggle-off in the air and the body floats - drop the ghost's
    // drift so gravity owns the fall again. Also drop any fire/jet clicks
    // queued while ghosted so they don't discharge on the way out.
    if (!this.spectating) {
      h.vel.set(0, 0, 0);
      h.input.firePending = false;
      h.input.jetPending = false;
    }
    h.model?.setVisible(!this.spectating && h.thirdPerson && !h.isDead);
    h.onSpectate?.(this.spectating);
  }
}
