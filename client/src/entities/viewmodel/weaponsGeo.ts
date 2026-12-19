import * as THREE from 'three';
import { setTreeFrozen } from './vmMerge.js';
import { WeaponType } from '../../../../shared/weapons.js';
import { getMuzzleFlashTexture } from '../../effects/glowTexture.js';
import { mkPlasmaCannon, mkPlasmaGun, mkSprinkler, mkRailgun, mkLightningGun, mkShocklance, mkHealBeam } from './weaponsGeoEnergy.js';
import { mkPistol, mkRevolver, mkRepair, mkBlaster } from './weaponsGeoSidearm.js';
import { mkAutocannon } from './weaponsGeoAutocannon.js';
import { mkBolt, mkDisc, mkChaingun, mkMortar, mkGrenadeLauncher, mkSticky, mkFlak, mkShotgun, mkCannon, mkRpg, mkMrv, mkBombard, mkGonne, mkBasilisk, mkRocketLauncher, mkHowitzer, mkFastDisc } from './weaponsGeoBallistic.js';
import { mkHornet } from './weaponsGeoHornet.js';
import { mkLongbow } from './weaponsGeoLongbow.js';
import { bodyMat } from './weaponKit.js';
import { bakeVertexAO } from '../../effects/vertexAO.js';
import { assetUrl } from '../../core/assetUrl.js';
import { Logger } from '../../core/Logger.js';
import { mkGltfLoader, loadGlbOrMain } from '../../gltfLoad.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';

// Procedural weapon geometry - every viewmodel gun built from primitives.
// Extracted from ViewModel's constructor; returns the built maps so the
// class keeps no build-time locals. Energy weapons and sidearms live in
// their own builder files; this file keeps the ballistic launchers and
// the assembly table.
/** Rotary-spin weapons - the barrels cluster animates on the spool.
 *  Both ends of the spin plumbing (fire spool-up, barrel kick, mesh
 *  build) key off this set. */
export const SPIN_WEAPONS: ReadonlySet<number> = new Set([WeaponType.Chaingun, WeaponType.Autocannon]);

export interface WeaponMeshes {
  weapons: Map<number, THREE.Group>;
  muzzleNodes: Map<number, THREE.Object3D>;
  /** Per-weapon spin clusters keyed by weaponType - the active weapon's
   *  group is the one that spins; shared spin state would rotate a
   *  holstered gun's barrels. */
  spinGroups: Map<number, THREE.Group>;
}

export const MODEL_BUILDERS: [number, () => THREE.Group][] = [
  [WeaponType.BoltLauncher, mkBolt],
  [WeaponType.Disc, mkDisc],
  [WeaponType.GrenadeLauncher, mkGrenadeLauncher],
  [WeaponType.Flak, mkFlak],
  [WeaponType.Mortar, mkMortar],
  [WeaponType.PlasmaCannon, mkPlasmaCannon],
  [WeaponType.PlasmaGun, mkPlasmaGun],
  [WeaponType.Sprinkler, mkSprinkler],
  [WeaponType.Railgun, mkRailgun],
  [WeaponType.Lightning, mkLightningGun],
  [WeaponType.Shotgun, mkShotgun],
  [WeaponType.Cannon, mkCannon],
  [WeaponType.MissileLauncher, mkRpg],
  [WeaponType.RocketLauncher, mkRocketLauncher],
  [WeaponType.Pistol, mkPistol],
  [WeaponType.Revolver, mkRevolver],
  [WeaponType.Sticky, mkSticky],
  [WeaponType.Hornet, mkHornet],
  [WeaponType.Repair, mkRepair],
  [WeaponType.MRVLauncher, mkMrv],
  [WeaponType.Bombard, mkBombard],
  [WeaponType.Gonne, mkGonne],
  [WeaponType.Basilisk, mkBasilisk],
  [WeaponType.Howitzer, mkHowitzer],
  [WeaponType.FastDiscLauncher, mkFastDisc],
  [WeaponType.Shocklance, mkShocklance],
  [WeaponType.Blaster, mkBlaster],
  [WeaponType.HealBeam, mkHealBeam],
  [WeaponType.Longbow, mkLongbow],
];

export function buildWeaponMeshes(parent: THREE.Group, muzzleZ: (wt: number) => number): WeaponMeshes {
  const weapons = new Map<number, THREE.Group>();
  const muzzleNodes = new Map<number, THREE.Object3D>();
  // The rotary guns need their barrels group back; Implodisc reuses the
  // Disc group - neither can live in the plain builder table.
  const chain = mkChaingun();
  const auto = mkAutocannon();
  const models: [number, THREE.Group][] = MODEL_BUILDERS.map(([wt, mk]): [number, THREE.Group<THREE.Object3DEventMap>] => [wt, mk()]);
  models.push([WeaponType.Chaingun, chain.g]);
  models.push([WeaponType.Autocannon, auto.g]);
  for (const [wt, g] of models) {
    weapons.set(wt, g);
    // Built hidden - freeze matrix compose until the first arm unfreezes
    // (vmEnvelopes swap edge). ~30 parts x ~20 weapons of invisible
    // compose per frame otherwise.
    setTreeFrozen(g, true);
    parent.add(g);
    const mz = new THREE.Object3D();
    // muzzleZ is GROUP-space (the flash parks on it raw) - divide out the
    // model scale so the node lands on the same group-space z.
    mz.position.z = muzzleZ(wt) / g.scale.z;
    // Rotary guns fire from the TOP barrel - the cluster indexes a barrel
    // to TDC each shot, so the flash rides the top of the cluster.
    if (wt === WeaponType.Chaingun) {mz.position.y = 0.088;}
    if (wt === WeaponType.Autocannon) {mz.position.y = 0.115;}
    g.add(mz);
    muzzleNodes.set(wt, mz);
  }
  weapons.set(WeaponType.Implodisc, weapons.get(WeaponType.Disc)!);
  const pullMz = new THREE.Object3D();
  pullMz.position.z = muzzleZ(WeaponType.Implodisc);
  weapons.get(WeaponType.Disc)!.add(pullMz);
  muzzleNodes.set(WeaponType.Implodisc, pullMz);
  const spinGroups = new Map<number, THREE.Group>([
    [WeaponType.Chaingun, chain.barrels],
    [WeaponType.Autocannon, auto.barrels],
  ]);
  return { weapons, muzzleNodes, spinGroups };
}

export interface HandFlash {
  fistGroup: THREE.Group;
  hammerGroup: THREE.Group;
  flashMat: THREE.MeshBasicMaterial;
  flashMesh: THREE.Mesh;
  flashMesh2: THREE.Mesh;
}

// Fist flight path (group-local space): off-screen bottom-left → jab center
export const FIST_OFF = new THREE.Vector3(-0.42, -0.34, -0.5);
export const FIST_JAB = new THREE.Vector3(-0.02, -0.14, -0.62);
// Rest pose - the punch env sweeps rotation.z through the chop and must
// know where to land back.
export const FIST_ROT = new THREE.Euler(0.15, 0.25, -0.1);

// Warhammer swing path (viewmodel-group space). The HANDLE leads, the way
// a sabre cut does: the hilt sweeps right→left across the frame and the
// head is DRAGGED behind it (overlapping action - the base of the chain
// moves, the far end lags), then whips through last. That lag is what
// makes a rigid prop read as a swing instead of a slide.
//
// The entry is handle-first: the grip sits close to the camera in the
// lower right with the head still off-frame, so the swing comes in from
// the right the way a hand sweeps across the view. The head enters from
// the right edge a beat later and is dragged down-left into the
// crosshair, where the whip lands it.
//
// Euler is (pitch, yaw, roll) with the head on the local -Z: pitch
// positive lifts the head (it hangs above the grip), yaw negative puts
// it right of the hand.
export const HAMMER_ENTER = new THREE.Vector3(-0.01, 0.18, 0.15);
export const HAMMER_COCK = new THREE.Vector3(-0.03, 0.16, 0.15);
export const HAMMER_CONTACT = new THREE.Vector3(-0.37, 0.18, 0.13);
export const HAMMER_EXIT = new THREE.Vector3(-0.51, 0.06, 0.13);
export const HAMMER_ROT_ENTER = new THREE.Euler(0.53, -0.8, 0.15);
export const HAMMER_ROT_COCK = new THREE.Euler(0.81, -0.55, 0.1);
export const HAMMER_ROT_CONTACT = new THREE.Euler(0.21, -0.18, -0.35);
export const HAMMER_ROT_EXIT = new THREE.Euler(-0.25, 0.43, -0.55);

// Maul swing - the two-hand overhead chop, authored for the upright
// mount (head +Y, see the loader). The GRIP stays compact near centre
// the way two hands on a handle do; the HEAD owns the arc - cocked up
// and back over the shoulder, driven down through the crosshair, then
// carried low-forward on the follow-through. Positive pitch tips the
// head back toward the camera (the cock), negative drives it forward
// and down through the strike.
export const MAUL_ENTER = new THREE.Vector3(0.1, -0.12, 0.16);
export const MAUL_COCK = new THREE.Vector3(0.13, -0.04, 0.2);
export const MAUL_CONTACT = new THREE.Vector3(0, 0, 0.16);
export const MAUL_EXIT = new THREE.Vector3(-0.06, -0.26, 0.13);
export const MAUL_ROT_ENTER = new THREE.Euler(0.15, -0.45, 0.1);
export const MAUL_ROT_COCK = new THREE.Euler(0.5, -0.55, 0.25);
export const MAUL_ROT_CONTACT = new THREE.Euler(-0.7, 0.05, -0.1);
export const MAUL_ROT_EXIT = new THREE.Euler(-1.1, 0.3, -0.35);

/** The flavor the next swing should show - written by syncMeleeProp's
 *  callers (the swing site in fire.ts), read by the async prop loaders
 *  so a prop that arrives mid-game lands with the right visibility. */
let _meleePropFlavor = 'mace';

/** Melee flavor picker visual: exactly one sibling prop inside the
 *  swing group is visible. The props only ever render during a swing,
 *  so syncing at swing time is the whole sync surface - no per-frame
 *  cost, no stale-prop window. */
export function syncMeleeProp(group: THREE.Group, flavor: string): void {
  _meleePropFlavor = flavor;
  for (const child of group.children) {
    if (!child.name.startsWith('melee-')) {continue;}
    child.visible = child.name === `melee-${flavor}`;
  }
}

export function buildHandAndFlash(parent: THREE.Group): HandFlash {
// Muzzle flash - single billboard quad at the bore, additive, ~70ms.
// Random roll each shot keeps it from looking identical.
const flashMat = new THREE.MeshBasicMaterial({
  map: getMuzzleFlashTexture(), // starburst alpha - kills the square edge
  color: 0xFF_C8_66,
  transparent: true,
  opacity: 0,
  blending: THREE.AdditiveBlending,
  depthWrite: false,
});
const flashMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.22, 0.22), flashMat);
flashMesh.position.set(0, 0, -0.42); // just past the bore
flashMesh.visible = false;
parent.add(flashMesh);
// Second quad at 45° - crossed pair reads as a star-burst, not a square
const flashMesh2 = new THREE.Mesh(new THREE.PlaneGeometry(0.16, 0.16), flashMat);
flashMesh2.position.set(0, 0, -0.42);
flashMesh2.rotation.z = Math.PI / 4;
flashMesh2.visible = false;
parent.add(flashMesh2);

// Off-hand fist for melee - chunky glove: palm block + knuckle row.
// Parked off-screen bottom-left until punch() jabs it across the frame.
const fistGroup = new THREE.Group();
const gloveMat = new THREE.MeshLambertMaterial({ color: 0x3A_3D_42, emissive: 0x11_12_14 });
const knuckleMat = new THREE.MeshLambertMaterial({ color: 0x8A_4A_3A, emissive: 0x20_10_0C });
const palm = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.09, 0.14), gloveMat);
fistGroup.add(palm);
for (let i = 0; i < 4; i += 1) {
  const k = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.03, 0.03), knuckleMat);
  k.position.set(-0.036 + i * 0.024, 0.03, -0.07);
  fistGroup.add(k);
}
const wrist = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.05, 0.1, 6), gloveMat);
wrist.rotation.x = Math.PI / 2;
wrist.position.set(0, -0.02, 0.11);
fistGroup.add(wrist);
fistGroup.position.copy(FIST_OFF);
fistGroup.rotation.copy(FIST_ROT);
fistGroup.visible = false;
parent.add(fistGroup);

// Authored mace - the melee swing prop. The export ships grip-forward
// along -Z with a one-metre reach, so the swing env can keep flying the
// same HAMMER_* grip poses without a corrective child transform.
const hammerGroup = new THREE.Group();
const adoptMeleeProp = async (prop: THREE.Object3D, flavor: string): Promise<void> => {
  const replaced = new Set<THREE.Material>();
  prop.traverse((o): void => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) {return;}
    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {replaced.add(m);}
    mesh.material = bodyMat;
  });
  // The authored materials are fully replaced by the viewmodel body
  // material; without disposal they are write-only.
  for (const m of replaced) {m.dispose();}
  await bakeVertexAO(prop as THREE.Group);
  prop.name = `melee-${flavor}`;
  // Flavor props stack as siblings inside the flown group - exactly one
  // is visible at a time (syncMeleeProp), so the swing envelope flies
  // them as a unit without knowing which pick is live.
  prop.visible = flavor === 'mace';
  hammerGroup.add(prop);
  syncMeleeProp(hammerGroup, _meleePropFlavor);
};
void loadGlbOrMain(mkGltfLoader(), assetUrl('/assets/models/mace.glb')).then(async (gltf): Promise<void> => {
  await adoptMeleeProp(gltf.scene, 'mace');
}).catch((error): void => {
  Logger.warn('mace viewmodel load failed', error);
});
// The dagger - first melee flavor (spec 2026-12-16). Same grip-forward
// -Z contract as the mace, baked into the obj at export time.
void new OBJLoader().loadAsync(assetUrl('/assets/models/dagger.obj')).then(async (obj): Promise<void> => {
  // Mount offset: the 0.55m blade reads lower than the one-metre mace
  // through the shared swing poses - ride it higher so the tip lands
  // nearer screen centre mid-swipe. Per-flavor mount table when the
  // next flavor needs its own pose correction.
  obj.position.y = 0.08;
  await adoptMeleeProp(obj, 'dagger');
}).catch((error): void => {
  Logger.warn('dagger viewmodel load failed', error);
});
// The maul - heavy flavor (spec 2026-12-16). NOT the mace's grip-forward
// -Z contract: a two-hand maul is held near-vertical, head up, handle
// down toward the body - head-first -Z read as a one-handed gavel tap.
// Mount rotates the head to +Y (slightly forward) and pulls the 2m
// prop to 1.6m so the full silhouette stays on screen.
void new OBJLoader().loadAsync(assetUrl('/assets/models/maul.obj')).then(async (obj): Promise<void> => {
  obj.rotation.x = 1.1;
  obj.scale.setScalar(0.8);
  await adoptMeleeProp(obj, 'maul');
}).catch((error): void => {
  Logger.warn('maul viewmodel load failed', error);
});

hammerGroup.position.copy(HAMMER_ENTER);
hammerGroup.rotation.copy(HAMMER_ROT_ENTER);
hammerGroup.visible = false;
parent.add(hammerGroup);
  return { fistGroup, hammerGroup, flashMat, flashMesh, flashMesh2 };
}
