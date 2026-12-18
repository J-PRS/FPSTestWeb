// Longbow viewmodel geometry - the powered war bow, machined recurve.
// No arms in this game, so the bow is a self-operating machine: a wide
// machined riser, flat laminate limbs (the silhouette IS the read), and
// a powered string that draws itself. Design language after the Bocek/
// Hanzo references: WIDE flat limb blades carrying the shape, one chunky
// riser, zero clutter - no energy glow anywhere, it blinds and it is not
// the fiction. The draw state is solved per frame by ViewModel.tickLongbow.
import * as THREE from 'three';
import { bodyMat, darkMat, brassMat, mkLoft, profOct } from './weaponKit.js';

import { arrowGeometry } from '../../effects/projectileVisuals.js';
// Riser spine runs Y; the arrow shelf sits at y=0 pointing -Z (forward).
// Limbs pivot at the riser ends; rotation.x is the flex axis, same
// contract as the crossbow arms' .y. Forward is -Z, the string and the
// shooter live on the +Z side.
const ARM_Y = 0.28;    // pivot height of each limb root above/below grip
const ARM_SWEEP = -0.28; // NEGATIVE: limbs arc backward around the shooter - a strung bow's string tension cups the limbs toward the archer, belly in, and the string rides INSIDE the arc on the shooter side. Positive lean was the backwards-bow bug: rigid forward-swept blades with the string floating in front
const HOOK_Z = -0.016; // tip-nub forward offset in arm space - less hook than before: the recurve read survives but the string contact plane shifts back toward the shooter, buying real brace height
const ARM_LEN = 0.4;  // limb length root to string tip - long limbs, it is a LONGBOW
const TIP_R = 0.03;   // string-anchor nub radius (no cam wheels - clean recurve) - fat hex caps the string visibly wraps

function bowArm(bow: THREE.Group, side: number): void {
  const arm = new THREE.Group();
  arm.name = side > 0 ? 'armU' : 'armD';
  arm.userData.baseRot = -side * ARM_SWEEP;
  arm.rotation.x = -side * ARM_SWEEP;
  arm.position.set(0, side * ARM_Y, -0.02);
  // Limb: the wide flat laminate blade that IS the bow silhouette. Built
  // as a z-loft then rotated vertical (side*PI/2 about X). Sign note:
  // that rotation maps loft +dy BACKWARD on the upper limb but FORWARD
  // on the lower (mirrored rotation), so the recurve hook offsets carry
  // an explicit -side to hook forward on both.
  // Plate widths are x-span - the flat face reads edge-on from the side,
  // full-face from the shooter, exactly like a real recurve blade.
  // Bend distribution of a real limb: the root leaves the hinge nearly
  // straight (forward counter-dy cancels half the pivot sweep, so the
  // blade exits the barrel VERTICALLY instead of raking back), the
  // backward cup develops through the mid-blade, and the outer stations
  // are untouched - tips, nubs, and the whole string solver land exactly
  // where they were. dy sign note: +dy bows backward on the upper limb.
  const limb = mkLoft([
    { z: 0, ring: profOct(0.072, 0.026, 0.009) },                       // root - wide enough to read as a blade, slim enough the hinge stays lean
    { z: -0.13, ring: profOct(0.06, 0.021, 0.008), dy: -side * 0.018 },// counter-bend: root exits the hinge flat, not raked
    { z: -0.27, ring: profOct(0.046, 0.017, 0.007) },                   // taper - the cup develops from here out
    { z: -0.35, ring: profOct(0.034, 0.014, 0.006), dy: -side * 0.01 },// recurve onset
    { z: -ARM_LEN, ring: profOct(0.022, 0.012, 0.005), dy: -side * 0.026 }, // the hook - narrow tips, war-bow silhouette
  ], bodyMat);
  limb.rotation.x = side * Math.PI / 2;
  limb.position.z = 0.014; // rides back with the hex barrel - blade root stays buried in the joint instead of stepping ahead of it
  arm.add(limb);
  // Progressive-bend deform data: base positions snapshot for the
  // per-frame curl. Real limbs do not hinge - curvature distributes
  // along the blade with most of it in the outer half. The tick bends
  // vertices about the pivot by theta ~ t^2 (t = fractional distance
  // out the blade), so the root barely moves and the tip curls.
  limb.updateMatrixWorld(true);
  const posAttr = (limb.geometry as THREE.BufferGeometry).getAttribute('position') as THREE.BufferAttribute;
  arm.userData.curl = {
    limb, base: (posAttr.array as Float32Array).slice(),
    camDist: ARM_LEN + 0.01, hookZ: HOOK_Z, side,
  };
  // String tip anchor - a small machined nub, not a cam wheel. The
  // powered-compound fiction lives in the riser, not in spinning clutter.
  const tipY = side * (ARM_LEN + 0.01);
  const nub = new THREE.Mesh(new THREE.CylinderGeometry(TIP_R, TIP_R, 0.06, 6), brassMat); // symmetric - a taper mirrors wrong side-to-side
  nub.rotation.z = Math.PI / 2;
  nub.position.set(0, tipY, HOOK_Z); // same forward offset both sides: the lower limb's mirrored rotation already flips the hook into place
  arm.add(nub);
  bow.add(arm);
}

export function mkLongbow(): THREE.Group {
  const bow = new THREE.Group();
  // Riser - the machined spine. Wide and flat like the limbs, chunky at
  // the grip, with the upper half carrying a small forward sight bridge.
  // Riser - TWO pieces with a center-shot sight window between them:
  // the universal solution to the arrow pass (every modern recurve/
  // compound riser is cut away exactly here), not a tunnel bored through
  // solid metal. loft z negates into world y after the x-rotation, so the
  // window band -0.0325..-0.0675 lands at y 0.0325..0.0675 - the shaft
  // (y 0.05, r 0.011) passes through machined air. The shelf below is
  // the window floor and ties the halves back into one structure.
  const riserLo = mkLoft([
    { z: 0.285, ring: profOct(0.062, 0.054, 0.012) },   // pocket end - beefy where the limb loads in, slim only at the grip waist
    { z: 0.12, ring: profOct(0.048, 0.044, 0.01) },
    { z: -0.02, ring: profOct(0.048, 0.046, 0.011) }, // the grip IS the riser's own swell - no wrap primitive, a cylinder shrink-wrapped over a chamfered loft clips and mismatches by construction
    { z: -0.034, ring: profOct(0.046, 0.044, 0.011) },
    { z: -0.038, ring: profOct(0.042, 0.04, 0.01) },
  ], bodyMat);
  riserLo.rotation.x = Math.PI / 2;
  bow.add(riserLo);
  // Small notch at the pass (y 0.038..0.062): the shaft threads through
  // a keyhole, not a picture window - the riser reads as one piece.
  const riserHi = mkLoft([
    { z: -0.062, ring: profOct(0.04, 0.038, 0.01) },
    { z: -0.16, ring: profOct(0.042, 0.038, 0.009) },
    { z: -0.285, ring: profOct(0.06, 0.052, 0.011) },  // upper pocket - same taper, muscle at the joint
  ], bodyMat);
  riserHi.rotation.x = Math.PI / 2;
  bow.add(riserHi);
  // Window side rails - the notch is a channel cut THROUGH a plate, not
  // a severing: thin rails at x +-0.026 tie riserLo to riserHi so the
  // riser reads as one machined piece and the shaft runs the center
  // channel between them (inner faces +-0.022, shaft r ~0.005 - air).
  // ONE rail only: the window's outboard cheek. The left half stays
  // open - that side IS the notch, it is how the arrow gets in: a war
  // bow loads off the side of the hand, not through a closed tunnel.
  // The cheek IS riser material, same language: a lofted chamfered web
  // bridging the notch on the outboard half only, overlapping both riser
  // halves so it reads cast-in, never patched. Left half stays open -
  // the loading notch. z sections negate into y after the x-rotation:
  // -0.030..-0.070 lands y +0.030..+0.070, burying both notch edges.
  // Rings are exactly HALF the riser's interpolated section at each
  // station (width/2, same depth, dx = width/4 so the inner face lands
  // on the centerline) - the web reads as continuous riser material
  // with the left half machined away, not a shim glued in a gap.
  // Fit INSIDE the notch band exactly (z -0.038..-0.062 = the gap
  // between the riser halves) - overlapping into the halves clipped
  // through them and the interpenetration shaded as grime lines.
  const cheek = mkLoft([
    { z: -0.038, ring: profOct(0.028, 0.04, 0.007), dx: 0.007 }, // right two-thirds of the band: inner face x -0.007, outer flush with the riser edge - the left third is the arrow's lane
    { z: -0.05, ring: profOct(0.028, 0.039, 0.007), dx: 0.007 },
    { z: -0.062, ring: profOct(0.028, 0.038, 0.007), dx: 0.007 },
  ], bodyMat);
  cheek.rotation.x = Math.PI / 2;
  bow.add(cheek);
  // Limb joints - ONE fat hex barrel per pivot, axis across X, static in
  // the riser frame. The limb root disappears into it, so the flex joint
  // reads as a single machined hinge barrel, not a bolted-together kit.
  for (const side of [-1, 1]) {
    const hex = new THREE.Mesh(new THREE.CylinderGeometry(0.038, 0.038, 0.08, 6), brassMat);
    hex.rotation.z = Math.PI / 2;
    hex.position.set(0, side * ARM_Y, -0.002); // pulled back toward the riser mass - the body was peeking through behind the barrel // ON the pivot line - the blade root disappears into the barrel instead of poking past it
    bow.add(hex);
  }
  for (const side of [-1, 1]) {bowArm(bow, side);}
  // String - dynamic legs re-solved per frame by tickLongbow. Thin dark
  // cable, no glow. Rest pose baked for gunlab/third-person (legs never
  // tick there), same lesson as the crossbow.
  const strutMat = new THREE.MeshBasicMaterial({ color: 0x10_12_14 });
  const stringG = new THREE.Group();
  stringG.name = 'bowString';
  stringG.userData.vmKeep = true; // re-solved per frame - survives the baked swap
  const knot = new THREE.Mesh(new THREE.SphereGeometry(0.011, 8, 6), darkMat);
  knot.position.set(-0.012, 0.05, 0); // bead rides the nock off-center with the arrow // the serving bead: glues vertex + arrow butt + leg ends into one nock point, reads as wrapped string serving not hardware
  stringG.add(knot);
  bow.add(stringG);
  const camDistB = ARM_LEN + 0.01;
  const nockRest = -0.02 - camDistB * Math.sin(ARM_SWEEP) + HOOK_Z * Math.cos(ARM_SWEEP); // hookZ shifts the tip plane forward - the straight rest string lives AT that plane or the legs saw inward through the blades
  for (const side of [-1, 1]) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, 1, 5), strutMat);
    leg.name = side > 0 ? 'strLegU' : 'strLegD';
    const a = ARM_SWEEP;
    const tipY = side * (ARM_Y + camDistB * Math.cos(a));
    const tipZ = -0.02 - camDistB * Math.sin(a) + HOOK_Z * Math.cos(a); // solver-exact - the baked rest legs must agree with the tick at c=0 or one side saws through the blade
    const nock = { x: -0.012, y: 0.05, z: nockRest };
    const dy = nock.y - tipY, dz = nock.z - tipZ;
    const len = Math.hypot(dy, dz);
    // end anchors NEAR THE TIP (2% in - the string unwrapping off the
    // nub edge), not 98.5% toward the nock: the old fraction centered
    // each leg up at the nock so half its length overshot past center,
    // and the two overshoots crossed into the X the third-person bake
    // wore. First person never showed it - the tick re-solves legs.
    const end = { y: tipY + dy * 0.02, z: tipZ + dz * 0.02 };
    leg.position.set(nock.x / 2, (end.y + nock.y) / 2, (end.z + nock.z) / 2);
    leg.scale.y = len * 0.98;
    leg.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0),
      new THREE.Vector3(nock.x, nock.y - end.y, nock.z - end.z).normalize()); // legs angle a hair inboard in x now - the nock lane sits left of the centerline
    bow.add(leg);
  }
  // Solver constants - vertical-plane variant of the crossbow's bowGeom.
  bow.userData.bowGeomV = {
    armY: ARM_Y, sweep: ARM_SWEEP, camDist: camDistB, camR: TIP_R,
    nockY: 0.05, nockX: -0.012, nockZ0: nockRest, drawMax: 0.32, hookZ: HOOK_Z,
  };
  // The nocked arrow - visible only while a draw is banked. Dark war
  // arrow: steel shaft, somber broadhead, no glow anywhere.
  const arrowG = new THREE.Group();
  arrowG.name = 'bowArrow';
  arrowG.userData.vmKeep = true; // rides the string vertex per frame - survives the baked swap
  // THE shared arrow geometry - same silhouette as the flight mesh and
  // the terrain embeds, so nocked/flying/stuck can never diverge. Apex
  // faces +Z in geometry space; the vm's forward is -Z, hence the flip.
  // Butt lands on the group origin, which the tick rides on the nock.
  const inner = new THREE.Group();
  inner.name = 'bowArrowInner'; // lookup anchor for the tip-chamber prop - indexing children[] silently breaks if the build order shifts
  inner.scale.setScalar(0.52); // videogame proportion: at full draw the bodkin sits just ahead of the riser in frame - real-archery clearance reads like over-draw on a screen // war-arrow proportion: at full draw the bodkin lands just past the riser, not half a meter of shaft beyond it
  arrowG.add(inner);
  const arrowMesh = new THREE.Mesh(arrowGeometry(), darkMat);
  arrowMesh.rotation.y = Math.PI;
  arrowMesh.position.set(0, 0, -0.97); // shaft axis on the group origin - the nock height lives on the OUTER group, anything inside inner gets crushed by the 0.43 scale
  inner.add(arrowMesh);
  // Full-draw tell: a stacked additive ember at the bodkin-shoulder
  // junction, not a heated cone over the whole tip - a wide dim halo
  // disc with a smaller brighter core inside it; additive overlap makes
  // the center hottest, and bloom crowns it. Black = invisible under
  // additive, so the tick drives color straight (no opacity games).
  // Junction in inner space: flipped apex at -0.97, bodkin 0.1 long.
  const haloMat = new THREE.MeshBasicMaterial({
    color: 0x00_00_00, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const halo = new THREE.Mesh(new THREE.CircleGeometry(0.015, 12), haloMat); // bodkin widest ring r is 0.015 - the ember matches the swell exactly, a bigger disc floated off the metal (user 2026-12-16)
  halo.name = 'bowArrowGlowHalo';
  halo.position.set(0, 0, -0.872);
  inner.add(halo);
  const heatMat = new THREE.MeshBasicMaterial({
    color: 0x00_00_00, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const heat = new THREE.Mesh(new THREE.CircleGeometry(0.009, 10), heatMat); // same halo:heat ratio (~1.8) after the shrink - the bright core still nests inside
  heat.name = 'bowArrowGlow';
  heat.position.set(0, 0, -0.87); // a hair off the halo - no z-fight, additive union reads as one ember
  inner.add(heat);
  arrowG.position.set(-0.012, 0.05, 0); // the shaft rides the open LEFT third of the notch (cheek inner face x -0.007, shaft clears at -0.012) - a war bow runs the arrow beside the riser meat, not through it // nock height - carries the shaft through the keyhole notch band (y 0.038..0.062); never bake this into the scaled inner group
  arrowG.visible = false;
  bow.add(arrowG);
  bow.scale.setScalar(1.15); // war-bow presence without eating the frame
  bow.visible = false; // builder convention - every weapon is born hidden, the swap envelope unhides
  return bow;
}
