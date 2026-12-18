/** Longbow viewmodel draw-cycle machinery - extracted from ViewModel
 *  purely for the file-size ceiling; the design notes live on each
 *  function. All functions take the vm and mutate its public longbow
 *  state (lbRaise/lbHold/lbChargeVis/lbParts). */
import * as THREE from 'three';
import type { ViewModel } from '../ViewModel.ts';
import { WeaponType } from '../../../../shared/weapons.js';

const UP_Y = new THREE.Vector3(0, 1, 0);
const strA = new THREE.Vector3();
const strB = new THREE.Vector3();
const strD = new THREE.Vector3();

  /** Charge-visual resolution, extracted for the complexity ceiling.
   *  Uncock theater (user 2026-12-16): the cancel used to relax the
   *  string CONCURRENT with the lower and pop the arrow at center-frame
   *  with nothing covering it. The sequence instead: string HOLDS drawn
   *  while the bow lowers, the arrow disappears once the bow is down
   *  where nobody is looking, and only then the string relaxes. It runs
   *  long on purpose - any redraw supersedes it instantly, the anim is
   *  reversible at every point. */
  function resolveChargeVis(vm: ViewModel, dt: number, uncocking: boolean): void {
    if (uncocking && vm.lbUncockVis < 0 && vm.lbChargeVis > 0.02) {vm.lbUncockVis = vm.lbChargeVis;} // edge capture
    if (!uncocking && vm.bowCharge >= 0) {
      vm.lbChargeVis = vm.bowCharge; // live draw - also the reversal path, supersedes the theater
      vm.lbUncockVis = -1;
    } else if (vm.lbUncockVis >= 0) {
      if (vm.lbRaise > 0.2) {
        vm.lbChargeVis = vm.lbUncockVis; // phase 1: lower the bow, string stays drawn
      } else {
        vm.lbUncockVis = Math.max(0, vm.lbUncockVis - dt * 5); // phase 3: string relaxes, arrow already gone
        vm.lbChargeVis = vm.lbUncockVis;
        if (vm.lbUncockVis <= 0) {vm.lbUncockVis = -1;} // theater complete
      }
    } else if (vm.bowCharge >= 0) {
      vm.lbChargeVis = vm.bowCharge; // cancel too weak to theater - just track the probe reverse
    } else {
      vm.lbChargeVis = Math.max(0, vm.lbChargeVis - dt * 30);
    }
  }

  /** Longbow carry/draw pose state: undrawn the bow rides low and
   *  canted; the draw swings it up into frame; on loose the pose HOLDS
   *  through the string snap (~90ms visual charge decay) and only then
   *  settles - lowering concurrent with the snap read as the shot
   *  deflating, the weak feel. Cant is a HOLD style: traditional
   *  archers keep it through the draw, it even deepens at full
   *  commitment. */
  export function tickLongbowPose(vm: ViewModel, dt: number, isLb: boolean): void {
    // Uncock is the mirror of the draw: raise-and-draw reverses into
    // lower-and-relax SIMULTANEOUSLY - holding the bow up while the
    // string comes forward read as a statue un-drawing.
    const uncocking = vm.bowUncocking;
    if (isLb && vm.bowCharge >= 0 && !uncocking) {vm.lbHold = 0.24;} else {vm.lbHold = Math.max(0, vm.lbHold - dt);}
    vm.lbRaise += ((isLb && !uncocking && (vm.bowCharge >= 0 || vm.lbHold > 0) ? 1 : 0) - vm.lbRaise) * Math.min(dt * 9, 1);
    // Loose-edge detection: the probe jumps from a HIGH positive straight
    // to -1 in one frame only on a real loose - a cancel reverse steps
    // down through the decay first, so it never qualifies. The amplitude
    // IS the charge it was loosed at: a tap gets a shiver, a full draw
    // gets the buzz.
    if (vm.bowCharge < 0 && vm.lbPrevProbe > 0.12) {
      vm.lbSnapT = 0.001;
      vm.lbSnapAmp = vm.lbPrevProbe;
    }
    vm.lbPrevProbe = vm.bowCharge;
    if (vm.lbSnapT > 0) {
      vm.lbSnapT += dt;
      if (vm.lbSnapT > 1.7) {vm.lbSnapT = 0;} // long settle: at 1.7s the slow tail is down to ~0.5deg - no visible pop when the window closes
    }
    // Whole-bow forward roll on loose (user 2026-12-17, googled archery
    // physics): the force line (arrow/nock) sits ABOVE the grip pivot, so
    // the limbs' forward snap torques the bow top toward the target -
    // inverted mirror of handgun muzzle rise. It is a one-directional
    // impulse absorbed by the wrist, NOT a free oscillation: fast pitch
    // in (~50ms), slow settle back. The Olympic tumble is a stabilizer
    // artifact; a gripped bow shows just this small forward pitch. The
    // old symmetric sine read as an invisible wobble. A small free
    // wobble rides on top - the grip is not a rigid stop.
    if (vm.lbSnapT > 0) {
      const t = vm.lbSnapT;
      // Sustain-then-settle (user 2026-12-17): archers do not snap the bow
      // back - the tilt HOLDS while the arrow flies (~150ms plateau, the
      // follow-through is part of the aim) then straightens leisurely,
      // still tilted well into the lower. Slow e^-2.2 tail, not the old
      // brisk e^-6.5 recovery.
      const roll = (1 - Math.exp(-t * 45)) * Math.exp(-Math.max(0, t - 0.15) * 2.2);
      const wob = Math.sin(t * 30) * Math.exp(-t * 9) * 0.3;
      vm.lbSway = -(roll + wob) * vm.lbSnapAmp; // negative x = top tips forward
    } else {
      vm.lbSway = 0;
    }
    // Snap speed: 30/s collapses a full draw in ~33ms (2 frames) - a
    // real string is gone in 15-20ms and the old 11/s read as a glide.
    // Constant rate = constant string travel speed, physically honest:
    // partial draws snap proportionally faster.
    resolveChargeVis(vm, dt, uncocking);
  }

  /** Progressive-bend deform + curl-aware tip for one limb. The blade
   *  vertices rotate about the pivot x-axis by theta = flex*t^2 (t =
   *  fractional distance out the blade) - root barely moves, outer
   *  third does the work, exactly how a real limb distributes curvature.
   *  Nub and string tip ride the SAME rotation math - rotations about
   *  one axis compose exactly, so nothing detaches mid-draw. Returns
   *  the bow-space tip anchor for the string solver. */
  function curlLimbTip(arm: THREE.Object3D, curl: { limb: THREE.Mesh; base: Float32Array; camDist: number; hookZ: number; side: number }, side: number, flex: number, armY: number): [number, number] {
    const phi = side * flex;
    const posA = (curl.limb.geometry.getAttribute('position') as THREE.BufferAttribute);
    const arr = posA.array as Float32Array, {base} = curl;
    for (let i = 0; i < arr.length; i += 3) {
      const bx = base[i]!, by = base[i + 1]!, bz = base[i + 2]!;
      const t = Math.min(Math.max(-bz / (curl.camDist - 0.01), 0), 1);
      const th = phi * t * t;
      const cs = Math.cos(th), sn = Math.sin(th);
      arr[i] = bx;
      arr[i + 1] = by * cs - bz * sn;
      arr[i + 2] = by * sn + bz * cs;
    }
    posA.needsUpdate = true;
    curl.limb.geometry.computeVertexNormals();
    const ty0 = side * curl.camDist, tz0 = curl.hookZ;
    const csT = Math.cos(phi), snT = Math.sin(phi);
    const ty1 = ty0 * csT - tz0 * snT, tz1 = ty0 * snT + tz0 * csT;
    const nub = arm.children.find((ch): boolean => ch.type === 'Mesh' && ch !== curl.limb);
    if (nub) {
      nub.position.set(0, ty1, tz1);
      nub.rotation.x = phi;
    }
    const phiA = arm.rotation.x;
    const csA = Math.cos(phiA), snA = Math.sin(phiA);
    return [side * armY + ty1 * csA - tz1 * snA, -0.02 + ty1 * snA + tz1 * csA];
  }

  function initLongbowParts(vm: ViewModel): void {
    if (vm.lbParts) {return;}
    const w = vm.weapons.get(WeaponType.Longbow);
    vm.lbParts = w ? {
      armU: w.getObjectByName('armU') ?? null,
      armD: w.getObjectByName('armD') ?? null,
      strU: w.getObjectByName('strLegU') ?? null,
      strD: w.getObjectByName('strLegD') ?? null,
      string: w.getObjectByName('bowString') ?? null,
      arrow: w.getObjectByName('bowArrow') ?? null,
      arrowGlow: w.getObjectByName('bowArrowGlow') ?? null,
      arrowGlowHalo: w.getObjectByName('bowArrowGlowHalo') ?? null,
      geom: (w.userData.bowGeomV as NonNullable<typeof vm.lbParts>['geom'] | undefined) ?? null,
    } : null;
  }

  /** Stacked additive ember: small core hottest, wide halo dimmer -
   *  the overlap blooms the center. Black adds nothing, so the ramp is
   *  pure color. Ice-blue charge heat, not fire - the bow's whole
   *  fiction is machined cold precision. */
  function tickGlowEmber(p: NonNullable<ViewModel['lbParts']>, c: number): void {
    if (!p.arrowGlow) {return;}
    const heat = c * c * c;
    ((p.arrowGlow as THREE.Mesh).material as THREE.MeshBasicMaterial).color.setRGB(heat * 0.45 * c, heat * 0.8 * c, heat * 1.2);
    if (p.arrowGlowHalo) {((p.arrowGlowHalo as THREE.Mesh).material as THREE.MeshBasicMaterial).color.setRGB(heat * 0.16 * c, heat * 0.3 * c, heat * 0.5);}
  }

  /** The nocked arrow's visibility + ride, extracted for the complexity
   *  ceiling. Visible only while drawn. Always-nocked was tried and read
   *  MORE jarring (user 2026-12-16): the re-nock pop 0.4s after every
   *  loose lands exactly when attention has moved on to the arrow's
   *  flight. The draw-start appearance is covered by the raise itself -
   *  the bow is still swinging up into frame, so nothing reads as a pop. */
  function tickArrow(vm: ViewModel, p: NonNullable<ViewModel['lbParts']>, g: NonNullable<ViewModel['lbParts']>['geom'], nockZ: number): void {
    if (!p.arrow) {return;}
    // The probe stays POSITIVE through a cancel's reverse, so bowCharge
    // alone kept the arrow visible into the undraw - it rode the string
    // forward back INTO the viewport and only popped at probe expiry
    // (user 2026-12-16). Live draw requires NOT uncocking; the theater
    // clause then holds the arrow through phase 1 (lowered out of frame,
    // string still drawn) and cuts it exactly at the threshold - BEFORE
    // any forward string motion exists to carry it back into view.
    p.arrow.visible = (vm.bowCharge >= 0 && !vm.bowUncocking)
      || (vm.lbUncockVis >= 0 && vm.lbRaise > 0.2);
    p.arrow.position.z = nockZ - 0.01;
    p.arrow.position.x = (g as { nockX?: number } | undefined)?.nockX ?? 0; // butt AT the string vertex - the shared geometry lands its tail exactly on the group origin, so the group rides a hair ahead of the knot and the nock reads clipped onto the string, not floating off it
  }

  export function tickLongbow(vm: ViewModel): void {
    // Bake adoption evicts the procedural pivots and replaces them with
    // GLB nodes - a cached reference gone parentless IS that eviction.
    // Rebind instead of rotating detached ghosts forever.
    if (vm.lbParts?.armU && !vm.lbParts.armU.parent) {vm.lbParts = null;}
    initLongbowParts(vm);
    const p = vm.lbParts;
    if (!p?.geom) {return;}
    const g = p.geom;
    const c = Math.max(vm.lbChargeVis, 0); // visual charge - on loose this decays over ~90ms instead of dying in a frame, so the snap-back reads as a snap
    // Limb flex: drawing pulls the cam tips back toward the shooter -
    // rotation.x magnitude shrinks from the rest sweep by the flex
    // travel. Full draw keeps most of the sweep (compound cams do the
    // work; the limbs read tense, not folded).
    // Progressive bend: the hinge rotation stays at REST sweep - real
    // limbs do not hinge, curvature distributes along the blade. The
    // draw flex lives in a per-frame vertex curl: theta grows with t^2
    // out the blade, so the root barely moves and the outer third does
    // most of the work - exactly how a real limb bends. Rotations are
    // all about the same x pivot axis so they compose exactly, and the
    // string tips + nubs are rotated by the same math: nothing detaches.
    const a = g.sweep;
    if (p.armU) {p.armU.rotation.x = -a;}
    if (p.armD) {p.armD.rotation.x = a;}
    // Limb vibration: after the loose the limbs oscillate with a decaying
    // ~9Hz buzz - the 'sways back and forth once' every archery reference
    // describes. The string legs ride the same tips through the solver,
    // so the string visibly shivers too. Scaled by the loosed charge.
    let flex = c * 0.55; // tip curl at full draw - distributed reads smaller than hinge, so more than the old rigid 0.3
    // Limb buzz: decay slowed 13 -> 7 so the snap rings through 2-3 visible
    // back-and-forths instead of dying after one (user 2026-12-16: more
    // rebound at the end), amplitude up half again for the same reason.
    if (vm.lbSnapT > 0) {flex += Math.sin(vm.lbSnapT * 55) * Math.exp(-vm.lbSnapT * 7) * 0.09 * vm.lbSnapAmp;}
    const nockZ = g.nockZ0 + g.drawMax * c;
    if (p.string) {p.string.position.z = nockZ;}
    tickArrow(vm, p, g, nockZ);
    // Bodkin heat: cubic ramp so the metal only embers near full draw -
    // dim ice at mid, bright blue-white at full commitment. Emissive on
    // the conformal shell, no bloom-pulse scale games.
    tickGlowEmber(p, c);
    // String legs: cam rim -> nock, re-solved per frame in bow space.
    // Arm pivot (0, +-armY, -0.02); cam at local (0, +-camDist, 0) swung
    // by rotation.x - the y/z resolve to pivot + (+-camDist*cos, -camDist*sin).
    for (const [leg, side] of [[p.strU, 1], [p.strD, -1]] as const) {
      if (!leg) {continue;}
      solveStringLeg(vm, leg, side, flex, nockZ);
    }
  }

  /** One string leg: curl-aware cam tip -> nock, stretched and oriented
   *  in bow space. Rim attach pulls the anchor camR along the leg so the
   *  string reads wrapped on the nub edge, not spearing its center. */
  function solveStringLeg(vm: ViewModel, leg: THREE.Object3D, side: number, flex: number, nockZ: number): void {
    const p = vm.lbParts!, g = p.geom!; // caller null-gates both
    const a = g.sweep;
    const arm = side > 0 ? p.armU : p.armD;
    const curl = arm?.userData.curl as { limb: THREE.Mesh; base: Float32Array; camDist: number; hookZ: number; side: number } | undefined;
    const h = g.hookZ ?? 0;
    let camY: number, camZ: number;
    if (arm && curl) {
      [camY, camZ] = curlLimbTip(arm, curl, side, flex, g.armY);
    } else {
      camY = side * (g.armY + g.camDist * Math.cos(a) + h * Math.sin(a));
      camZ = -0.02 - g.camDist * Math.sin(a) + h * Math.cos(a);
    }
    strA.set(0, camY, camZ);
    strB.set((g as { nockX?: number }).nockX ?? 0, g.nockY, nockZ);
    strD.subVectors(strB, strA);
    const full = strD.length();
    if (full < 1e-6) {return;}
    strA.addScaledVector(strD, g.camR / full);
    strD.subVectors(strB, strA);
    const len = strD.length();
    leg.position.copy(strA).addScaledVector(strD, 0.5);
    leg.scale.set(1, len, 1);
    leg.quaternion.setFromUnitVectors(UP_Y, strD.multiplyScalar(1 / len));
  }
