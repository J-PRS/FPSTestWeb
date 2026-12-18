import type * as THREE from "three";
import { Mesh, MeshBasicMaterial } from 'three';

// Shared by every depth twin ever built - invisible, writes depth only.
// One module-level instance: it carries no per-mesh state to vary.
let depthTwinMat: MeshBasicMaterial | null = null;
import { makeShieldMaterial } from '../effects/shieldBubble.js';
import { makeCloakShellMaterial } from '../effects/cloakShell.js';
import type { ViewModel } from './ViewModel.js';

// First-person surface FX - cloak ghosting (flat alpha fade of the gun
// PLUS the animated scanline shell - effects/cloakShell.ts - cloned over
// the active weapon, same transform-pairing trick as the shield shells)
// and the shield/mend hex-fresnel field crawling over the gun.

export function ghostify(v: ViewModel, m: THREE.Material): void {
    // Shared-palette materials (bodyMat/darkMat serve every weapon) may
    // already be in the set - a second capture would store the faded
    // 0.3 as the restore value and stick them translucent forever.
    if (v.ghostMats.some((g): boolean => g.m === m)) {return;}
    const cloakOp = Math.min(m.opacity, m.transparent ? 0.25 : 0.3);
    v.ghostMats.push({ m, opacity: m.opacity, transparent: m.transparent, depthWrite: m.depthWrite, cloakOp });
    // Opacity stays put here - updateShieldShells drives it down over the
    // 500ms transition. depthWrite OFF, deliberately: self-occlusion is the
    // depth twin's job (buildCloakShell). The twin writes depth in the
    // opaque pass, which is order-independent - so transparent re-sorting
    // can't flicker the way skin depth-writes did, and the innards stay
    // occluded the way xray-alphablend never managed. Both bugs, one mechanism.
    m.transparent = true;
    m.depthWrite = false;
    // `transparent` is a shader define - post-compile flips are inert until
    // the program rebuilds (three.js #23866).
    m.needsUpdate = true;
  }

/** Clone the active weapon into a scanline shell. Parented INTO the source
 *  group (not beside it) so a weapon swap's visibility flip takes the shell
 *  down with it - the sibling-parent version left the old gun's mesh hanging
 *  over the new one. Root transform resets to identity: as a child of src it
 *  already inherits src's transform, carrying the clone copy would double it. */
function buildCloakShell(v: ViewModel): void {
    const src = v.weapons.get(v.activeWeapon);
    if (!src) {return;}
    const mat = makeCloakShellMaterial();
    const shell = src.clone(true);
    shell.traverse((o): void => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh) {mesh.material = mat;}
    });
    shell.position.set(0, 0, 0);
    shell.quaternion.identity();
    shell.scale.set(1, 1, 1);
    // srcKids BEFORE the shell enters src's subtree - the pair matching is
    // positional, and a traverse that meets the shell itself misaligns it.
    const srcKids: THREE.Object3D[] = []; src.traverse((o): void => {srcKids.push(o);});
    src.add(shell);
    const pairs: [THREE.Object3D, THREE.Object3D][] = [];
    let i = 0;
    shell.traverse((o): void => {if (i > 0) {pairs.push([o, srcKids[i]!]);} i += 1;});
    // Depth twins: an invisible colorWrite:false copy of every gun mesh,
    // childed identity onto its shell node so the pairing above carries it
    // for free. The twin renders in the OPAQUE pass (always before
    // transparent) and writes the outermost surface depth; the alpha-faded
    // skin then depth-tests against it, so per pixel only the nearest
    // surface can shade - interior mechanisms and backfaces lose the test
    // behind your own skin. That IS "transparency applied to the whole
    // layer": self-occlusion decided by depth, not by draw order. Added
    // AFTER the pairing traversal - twin nodes would misalign the index
    // matching, and as identity children they need no pairs of their own.
    // polygonOffset pushes the twin's depth a hair FARTHER than the skin's:
    // two draw calls of the same triangles do not produce bit-identical
    // depth (shader compilers reorder fp math per pass - the equality test
    // is a knife-edge, which was the dirty z-fight shimmer). Bias the twin
    // back and the skin always passes strictly in front of its own depth,
    // while interior geometry - much farther than one depth unit - still
    // fails. The proven fix from the Unity ghost-shader trenches.
    depthTwinMat ??= new MeshBasicMaterial({
      colorWrite: false, depthWrite: true,
      polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
    });
    const shellMeshes: THREE.Mesh[] = [];
    shell.traverse((o): void => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh) {shellMeshes.push(mesh);}
    });
    for (const sm of shellMeshes) {
      const twin = new Mesh(sm.geometry, depthTwinMat);
      twin.raycast = (): void => undefined;
      sm.add(twin);
    }
    shell.userData.pairs = pairs;
    shell.userData.mat = mat;
    shell.userData.weaponKey = v.activeWeapon;
    v.cloakShells.push(shell);
  }

function cloakShellOff(v: ViewModel): void {
    for (const s of v.cloakShells) {
      s.parent?.remove(s);
      // One shared cloak material per shell group - geometry is the
      // weapon's own, only the material is ours to dispose.
      (s.userData.mat as THREE.Material | undefined)?.dispose();
    }
    v.cloakShells = [];
  }

export function setGhost(v: ViewModel, on: boolean): void {
    // Transitions are driven, not snapped: the edge only retargets cloakT
    // and updateShieldShells walks opacity toward it over CLOAK_FADE_S.
    // Materials restore when the fade bottoms out, never on the edge itself.
    v.cloakTarget = on ? 1 : 0;
    if (!on || v.ghostMats.length > 0) {return;} // idempotent ON - resyncs re-fire onCloak(true)
    const seen = new Set<THREE.Material>();
    v.group.traverse((o): void => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) {return;}
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        if (!m || seen.has(m)) {continue;}
        seen.add(m);
        ghostify(v, m);
      }
    });
    // The animated half: a scanline-shell clone of the active weapon, one
    // cloak material shared by every mesh so a single uTime drives it.
    buildCloakShell(v);
  }

// Energy shield, first-person read: the same hex+fresnel field that wraps
// the third-person bubble crawls over the gun's surface - the player who
// raised it sees the charge on their own weapon. shellColor/shieldShells
// state stays on ViewModel - the switch envelope re-wraps mid-dip.

export function setShield(v: ViewModel, on: boolean, color = 0x66_CC_FF): void {
    if (!on) {
      for (const s of v.shieldShells) {
        s.parent?.remove(s);
        // Shell meshes carry a fresh makeShieldMaterial each (created in the
        // on-branch below) - geometry is shared with the source weapon and
        // must NOT be disposed, but the materials must die with the shell.
        // Removal without disposal was the setShield leakWatch conviction.
        s.traverse((o): void => {
          const m = o as THREE.Mesh;
          if (m.isMesh) {(m.material as THREE.Material).dispose();}
        });
      }
      v.shieldShells = [];
      return;
    }
    if (v.shieldShells.length > 0) {return;}
    v.shellColor = color;
    const src = v.weapons.get(v.activeWeapon);
    if (!src) {return;}
    const shell = src.clone(true);
    shell.traverse((o): void => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {m.material = makeShieldMaterial(color);}
    });
    shell.scale.setScalar(1.06);
    src.parent?.add(shell);
    // Animated weapons (chaingun barrel spin, etc.) transform the
    // ORIGINAL's children - the clone is a frozen snapshot. Pair each
    // shell node with its source once (traverse order is identical on a
    // clone(true)); updateShieldShells then just copies transforms - no
    // per-frame traversal or allocation.
    const srcKids: THREE.Object3D[] = []; src.traverse((o): void => {srcKids.push(o);});
    const pairs: [THREE.Object3D, THREE.Object3D][] = [];
    let i = 0;
    shell.traverse((o): void => {if (i > 0) {pairs.push([o, srcKids[i]!]);} i += 1;});
    shell.userData.pairs = pairs;
    v.shieldShells.push(shell);
  }
/** Tick the field animation on the gun shells (called from update). */
export function updateShieldShells(v: ViewModel, dt: number): void {
    for (const s of v.shieldShells) {
      const pairs = s.userData.pairs as [THREE.Object3D, THREE.Object3D][] | undefined;
      if (pairs) {
        for (const [shellNode, srcNode] of pairs) {
          shellNode.position.copy(srcNode.position);
          shellNode.quaternion.copy(srcNode.quaternion);
          shellNode.scale.copy(srcNode.scale);
        }
      }
      s.traverse((o): void => {
        const m = (o as THREE.Mesh).material as THREE.ShaderMaterial;
        if (m?.uniforms?.uTime) {m.uniforms.uTime.value += dt;}
      });
    }
    // Cloak transition driver. cloakT walks toward cloakTarget over
    // CLOAK_FADE_S and EVERYTHING reads it: gun alpha, shell alpha, and
    // the bottom-out restore. smoothstep because linear fades read
    // mechanical (VFX timing canon) - fast attack, soft settle both ways.
    if (v.ghostMats.length > 0) {
      const dir = v.cloakTarget - v.cloakT;
      if (dir !== 0) {
        v.cloakT = Math.max(0, Math.min(1, v.cloakT + Math.sign(dir) * dt / CLOAK_FADE_S));
      }
      const t = v.cloakT * v.cloakT * (3 - 2 * v.cloakT);
      // Weapon swapped mid-cloak: the shell belongs to the gun it was cloned
      // from. Rebuild it over whatever is in hand now - the alpha fade already
      // covers every weapon (the cloak-on traverse walks hidden groups too).
      // Not while fading OUT - that shell is dying anyway, rebuilding is churn.
      if (v.cloakTarget === 1 && (v.cloakShells.length === 0 || v.cloakShells[0]!.userData.weaponKey !== v.activeWeapon)) {
        cloakShellOff(v);
        buildCloakShell(v);
      }
      // Fire-reveal honesty, first-person read: inside the SHOOT_REVEAL_S
      // window enemies see you FULLY - so the gun in your hands re-solidifies.
      // The same predicate bots aim with; the gun is the telltale. A fast
      // blend (not a snap) keeps it readable instead of strobe.
      const revealed = (v.revealNow?.() ?? false) ? 1 : 0;
      v.revealBlend += (revealed - v.revealBlend) * Math.min(dt * 10, 1);
      for (const g of v.ghostMats) {
        const base = g.opacity + (g.cloakOp - g.opacity) * t;
        g.m.opacity = base + (g.opacity - base) * v.revealBlend;
      }
      // Bottom-out: the fade finished reversing - restore originals for real.
      if (v.cloakTarget === 0 && v.cloakT === 0) {
        for (const g of v.ghostMats) {
          g.m.opacity = g.opacity;
          g.m.transparent = g.transparent;
          g.m.depthWrite = g.depthWrite;
          g.m.needsUpdate = true;
        }
        v.ghostMats = [];
        v.revealBlend = 0;
        cloakShellOff(v);
      }
    }
    for (const s of v.cloakShells) {
      const pairs = s.userData.pairs as [THREE.Object3D, THREE.Object3D][] | undefined;
      if (pairs) {
        for (const [shellNode, srcNode] of pairs) {
          shellNode.position.copy(srcNode.position);
          shellNode.quaternion.copy(srcNode.quaternion);
          shellNode.scale.copy(srcNode.scale);
        }
      }
      const m = s.userData.mat as THREE.ShaderMaterial | undefined;
      if (m?.uniforms) {
        if (m.uniforms.uTime) {m.uniforms.uTime.value += dt;}
        // The shell breathes in/out with the same eased transition value.
        // Reveal dims it to 65%: the field visibly strains while your own
        // fire punches through - shell power is the second telltale.
        const tt = v.cloakT * v.cloakT * (3 - 2 * v.cloakT);
        if (m.uniforms.uCloakT) {m.uniforms.uCloakT.value = tt * (1 - v.revealBlend * 0.35);}
      }
    }
  }

const CLOAK_FADE_S = 0.5;

