// Hornet viewmodel geometry - extracted from weaponsGeoBallistic under
// sizeWatch before it ever landed there. Same cluster, same kit.
import * as THREE from 'three';
import { bodyMat, darkMat, mkTube, mkBore } from './weaponKit.js';

// Hornet - the light frame's infiltrator launcher, v2 (2026-12). The
// silhouette is a revolver, not a tube gun: the barrel axis drum hangs
// low-forward with six visible chambers, and the slim barrel emerges
// from the TOP chamber exactly like a real revolver - mechanically
// literate, so the ring of chamber mouths reads as a hive from the
// wielder's rear view instead of the v1's sideways cartoon eyeballs
// (v1 archived in weaponsGeoArchive). The amber uplink blister stays:
// this gun shoots a trigger signal, not a fuse.
export function mkHornet(): THREE.Group {
const hornet = new THREE.Group();
// Drum geometry constants - everything keys off these so the barrel
// alignment is arithmetic, not eyeballing.
const drumY = -0.055, drumZ = 0.02, drumR = 0.1, ringR = 0.062;
// Six-chamber cylinder, axis along the barrel. Chamber mouths are dark
// holes ringing both faces - the bee-hive read, one cell per round in
// the mag (ammoCap 6 IS this drum).
const drumMat = new THREE.MeshLambertMaterial({ color: 0x2A_2E_33, emissive: 0x0B_0C_0E });
const drum = new THREE.Mesh(new THREE.CylinderGeometry(drumR, drumR, 0.11, 12), drumMat);
drum.rotation.x = Math.PI / 2;
drum.position.set(0, drumY, drumZ);
hornet.add(drum);
const cellMat = new THREE.MeshLambertMaterial({ color: 0x14_16_18 });
for (let i = 0; i < 6; i += 1) {
  const a = (i / 6) * Math.PI * 2 + Math.PI / 2; // chamber 0 dead on top - the barrel's cell
  const cell = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.13, 8), cellMat);
  cell.rotation.x = Math.PI / 2;
  cell.position.set(Math.cos(a) * ringR, drumY + Math.sin(a) * ringR, drumZ);
  hornet.add(cell);
}
// Hub pin through the drum face
const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.13, 8), bodyMat);
hub.rotation.x = Math.PI / 2;
hub.position.set(0, drumY, drumZ);
hornet.add(hub);
// Slim barrel emerging from the top chamber: the top cell sits at
// drumY + ringR ~= 0.007, so the tube centerline rides y 0.007 - the
// revolver alignment is the whole read. Penlight-slim this time: half
// the v1 radius, long enough to overhang the drum well past the frame.
const barrelY = drumY + ringR;
const barrel = mkTube(0.045, 0.05, 0.3, -0.19, bodyMat, 3);
barrel.position.y = barrelY;
hornet.add(barrel);
const collar = mkTube(0.062, 0.058, 0.05, -0.36, darkMat); // muzzle collar
collar.position.y = barrelY;
hornet.add(collar);
const bore = mkBore(0.038, -0.388);
bore.position.y = barrelY;
hornet.add(bore);
// Frame spine: the rail the barrel screws into, bridging drum to
// receiver - keeps the drum visually SUPPORTED instead of floating.
const spine = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, 0.34), bodyMat);
spine.position.set(0, barrelY - 0.01, 0.06);
hornet.add(spine);
// Compact receiver slab behind the drum, slimmed so the drum keeps a
// shadow line against it instead of merging into one blob.
const recv = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.1, 0.14), bodyMat);
recv.position.set(0, -0.04, 0.18);
hornet.add(recv);
// Amber detonator blister on the receiver top - unchanged from v1, it
// was the one element that already read exactly right.
const blisterMat = new THREE.MeshBasicMaterial({ color: 0xFF_AA_22 });
const blister = new THREE.Mesh(new THREE.SphereGeometry(0.028, 8, 6), blisterMat);
blister.position.set(0, 0.025, 0.18);
hornet.add(blister);
const blisterBase = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.02, 0.07), darkMat);
blisterBase.position.set(0, 0.012, 0.18);
hornet.add(blisterBase);
// Stubby stock + grip - cut-down infiltrator stance
const stock = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.08, 0.12), darkMat);
stock.position.set(0, -0.07, 0.3);
hornet.add(stock);
const grip = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.09, 0.05), darkMat);
grip.position.set(0, -0.14, 0.08);
grip.rotation.x = 0.3;
hornet.add(grip);
hornet.visible = false;
return hornet;
}
