// Longbow viewmodel geometry - the powered compound war bow. No arms
// in this game, so the bow is a self-operating machine: machined riser,
// recurve limbs on cam wheels, and a powered string that draws itself.
// The draw state is the whole weapon read - the string vertex pulls
// back with the charge and the limbs flex, so the parts are named for
// ViewModel.tickLongbow to solve every frame. Vertical bow plane
// (limbs sweep up/down in YZ), unlike the bolt crossbow's horizontal T.
import * as THREE from 'three';
import { bodyMat, darkMat, brassMat, mkLoft, profOct, tubePath } from './weaponKit.js';

// Riser spine runs Y; the arrow shelf sits at y=0 pointing -Z (forward).
// Limbs pivot at the riser ends and sweep forward/up in the YZ plane -
// rotation.x is the flex axis, exactly like the crossbow arms use .y.
const ARM_Y = 0.26;   // pivot height of each limb root above/below grip
const ARM_SWEEP = 0.62; // resting forward lean off vertical (rad about X) - recurve lean
const ARM_LEN = 0.34;  // limb length root to cam
const CAM_R = 0.055;

function bowArm(bow: THREE.Group, side: number): void {
  // side +1 = upper limb, -1 = lower. The arm group pivots at the riser
  // end; rotation.x flexes the limb forward/back for the draw cycle.
  const arm = new THREE.Group();
  arm.name = side > 0 ? 'armU' : 'armD';
  arm.userData.baseRot = -side * ARM_SWEEP; // forward lean, mirrored
  arm.rotation.x = -side * ARM_SWEEP;
  arm.position.set(0, side * ARM_Y, -0.02);
  // Limb: leaf-spring plate extending along local -Y... built along -z
  // like the crossbow limbs then rotated into the vertical plane by the
  // arm group's x-rotation - same loft, same read, no new primitives.
  const limb = mkLoft([
    { z: 0, ring: profOct(0.06, 0.02, 0.008) },
    { z: -0.14, ring: profOct(0.05, 0.016, 0.006), dx: side * 0.012 },
    { z: -0.26, ring: profOct(0.042, 0.014, 0.005) },
    { z: -ARM_LEN, ring: profOct(0.048, 0.02, 0.007) },
  ], bodyMat);
  limb.rotation.x = side * Math.PI / 2; // loft z-axis -> vertical plane
  arm.add(limb);
  // Cam wheel at the tip - vertical discs this time (the string wraps
  // them in the bow plane). Brass hub + dark wheel, same kit language.
  // Limb extends along side*y in arm-local space (loft rotated vertical);
  // the cam rides the pure-axis tip position - no trig, no drift.
  const camTip = side * (ARM_LEN + 0.015);
  const cam = new THREE.Mesh(new THREE.CylinderGeometry(CAM_R, CAM_R, 0.024, 10), darkMat);
  cam.rotation.z = Math.PI / 2;
  cam.position.set(0, camTip, 0);
  arm.add(cam);
  const camRing = new THREE.Mesh(new THREE.TorusGeometry(CAM_R, 0.009, 6, 12), brassMat);
  camRing.rotation.y = Math.PI / 2;
  camRing.position.copy(cam.position);
  arm.add(camRing);
  bow.add(arm);
}

export function mkLongbow(): THREE.Group {
  const bow = new THREE.Group();
  // Riser - the machined spine. Tapered oct loft along Y built as a
  // z-loft rotated vertical: fat at the grip, slimming toward the limb
  // pockets. The powered-bow read is mechanical, not organic: this is
  // a machined strut with cable guards, not a wooden bow.
  const riser = mkLoft([
    { z: 0.3, ring: profOct(0.055, 0.045, 0.01) },
    { z: 0.1, ring: profOct(0.065, 0.05, 0.012) },
    { z: -0.05, ring: profOct(0.07, 0.055, 0.012) }, // grip swell
    { z: -0.2, ring: profOct(0.05, 0.042, 0.01) },
    { z: -0.32, ring: profOct(0.04, 0.035, 0.008) },
  ], bodyMat);
  riser.rotation.x = Math.PI / 2; // z-loft -> vertical spine
  bow.add(riser);
  // Grip wrap - dark band at the hand station.
  const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.045, 0.12, 8), darkMat);
  grip.position.set(0, -0.02, 0.01);
  bow.add(grip);
  // Arrow shelf - the horizontal rest the nocked arrow rides. Juts
  // forward from grip height; the arrow lies along -Z on top of it.
  const shelf = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.015, 0.3), darkMat);
  shelf.position.set(0, 0.045, -0.12);
  bow.add(shelf);
  // Cable guard struts - powered-compound tell: thin rails from riser
  // toward each limb root, same language as the crossbow's guard rail.
  for (const side of [-1, 1]) {
    bow.add(tubePath([
      [0.02, 0, 0.02, 0.007],
      [0.02, side * ARM_Y * 0.6, -0.01, 0.007],
      [0.02, side * ARM_Y, -0.02, 0.007],
    ], 0.007, darkMat, 4));
    // Limb pocket boss at each riser end - the pivot the arm flexes on.
    const boss = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.06, 6), darkMat);
    boss.rotation.z = Math.PI / 2;
    boss.position.set(0, side * ARM_Y, -0.02);
    bow.add(boss);
  }
  for (const side of [-1, 1]) {bowArm(bow, side);}
  // String - dynamic legs re-solved per frame by tickLongbow, exactly
  // the crossbow contract: two thin cylinders cam -> vertex, plus the
  // knot group whose z carries the draw. Names match the solver table.
  const strutMat = new THREE.MeshBasicMaterial({ color: 0x18_1A_1C });
  const stringG = new THREE.Group();
  stringG.name = 'bowString';
  const knot = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.025, 0.025), darkMat);
  knot.position.set(0, 0.05, 0);
  stringG.add(knot);
  bow.add(stringG);
  for (const side of [-1, 1]) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.005, 0.005, 1, 5), strutMat);
    leg.name = side > 0 ? 'strLegU' : 'strLegD';
    // Bake the REST pose into the geometry - tickLongbow re-solves per
    // frame in first person, but third-person mounts and gunlab never
    // tick, so an unposed leg stays a unit placeholder cylinder forever
    // (same lesson as the crossbow's strLeg bake).
    const a = ARM_SWEEP;
    const camY = side * (ARM_Y + (ARM_LEN + 0.015) * Math.cos(a));
    const camZ = -0.02 - (ARM_LEN + 0.015) * Math.sin(a);
    const nock = { x: 0, y: 0.05, z: -0.02 };
    const dx = nock.x, dy = nock.y - camY, dz = nock.z - camZ;
    const len = Math.hypot(dx, dy, dz);
    const rimT = 1 - CAM_R / len; // leg ends camR short of the nock - wrapped, not spearing
    // x is uniformly zero - the string lives in the bow's pure YZ plane.
    const end = { x: 0, y: camY + dy * rimT, z: camZ + dz * rimT };
    leg.position.set((end.x + nock.x) / 2, (end.y + nock.y) / 2, (end.z + nock.z) / 2);
    leg.scale.y = len * rimT;
    leg.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0),
      new THREE.Vector3(nock.x - end.x, nock.y - end.y, nock.z - end.z).normalize());
    bow.add(leg);
  }
  // Geometry constants the tick needs - vertical-plane variant of the
  // crossbow's bowGeom: pivot height, sweep, cam reach, nock station.
  bow.userData.bowGeomV = {
    armY: ARM_Y, sweep: ARM_SWEEP, camDist: ARM_LEN + 0.015, camR: CAM_R,
    nockY: 0.05, nockZ0: -0.02, drawMax: 0.3,
  };
  // The nocked arrow - visible only while a draw is banked (tickLongbow
  // owns visibility). Bright thin shaft, broadhead tip, fin plates.
  const arrowG = new THREE.Group();
  arrowG.name = 'bowArrow';
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.5, 6), darkMat);
  shaft.rotation.x = Math.PI / 2;
  shaft.position.set(0, 0.05, -0.1);
  arrowG.add(shaft);
  const tip = new THREE.Mesh(new THREE.ConeGeometry(0.016, 0.05, 4),
    new THREE.MeshBasicMaterial({ color: 0xCC_EE_FF }));
  tip.rotation.x = -Math.PI / 2;
  tip.position.set(0, 0.05, -0.37);
  arrowG.add(tip);
  for (let i = 0; i < 3; i += 1) {
    const a = (i / 3) * Math.PI * 2;
    const fin = new THREE.Mesh(new THREE.BoxGeometry(0.003, 0.024, 0.045), bodyMat);
    fin.position.set(Math.cos(a) * 0.02, 0.05 + Math.sin(a) * 0.02, 0.13);
    fin.rotation.z = a;
    arrowG.add(fin);
  }
  arrowG.visible = false;
  bow.add(arrowG);
  return bow;
}
