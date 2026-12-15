// Hornet viewmodel geometry - extracted from weaponsGeoBallistic under
// sizeWatch before it ever landed there. Same cluster, same kit.
import * as THREE from 'three';
import { bodyMat, darkMat, mkTube, mkBore } from './weaponKit.js';

// Hornet - the light frame's infiltrator launcher. Not a sticky clone:
// a slim penlight tube slung over a big exposed six-chamber cylinder -
// the mag IS the cluster, and the fat drum is the whole silhouette. The
// amber uplink blister on top is the manual-detonation read: this gun
// shoots a trigger signal, not a fuse.
export function mkHornet(): THREE.Group {
const hornet = new THREE.Group();
// Slim launch tube - penlight next to the sticky's sewer pipe
hornet.add(mkTube(0.09, 0.1, 0.3, -0.12, bodyMat));
hornet.add(mkTube(0.11, 0.105, 0.05, -0.31, darkMat)); // muzzle collar
hornet.add(mkBore(0.075, -0.338));
// Exposed six-chamber cylinder, axis across the gun, riding HIGH so the
// whole drum crowns the receiver - half revolver, half bee hive. Each
// chamber mouth is a visible tube ring on the drum's front face.
const drumMat = new THREE.MeshLambertMaterial({ color: 0x2A_2E_33, emissive: 0x0B_0C_0E });
const drum = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.1, 12), drumMat);
drum.rotation.z = Math.PI / 2;
drum.position.set(0, 0.02, -0.02);
hornet.add(drum);
const cellMat = new THREE.MeshLambertMaterial({ color: 0x14_16_18 });
for (let i = 0; i < 6; i += 1) {
  const a = (i / 6) * Math.PI * 2;
  const cell = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.104, 8), cellMat);
  cell.rotation.z = Math.PI / 2;
  cell.position.set(0, 0.02 + Math.sin(a) * 0.082, -0.02 + Math.cos(a) * 0.082);
  hornet.add(cell);
}
// Drum hub pin
const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.028, 0.13, 8), bodyMat);
hub.rotation.z = Math.PI / 2;
hub.position.copy(drum.position);
hornet.add(hub);
// Compact receiver slab behind the drum - light frame, light hardware
const recv = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.13, 0.16), bodyMat);
recv.position.set(0, -0.02, 0.15);
hornet.add(recv);
// Amber detonator blister on top of the receiver - the uplink that
// fires the stick swarm on the reload press. Glowing even at rest:
// the one silhouette element no other gun carries.
const blisterMat = new THREE.MeshBasicMaterial({ color: 0xFF_AA_22 });
const blister = new THREE.Mesh(new THREE.SphereGeometry(0.028, 8, 6), blisterMat);
blister.position.set(0, 0.065, 0.15);
hornet.add(blister);
const blisterBase = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.025, 0.08), darkMat);
blisterBase.position.set(0, 0.048, 0.15);
hornet.add(blisterBase);
// Stubby stock + grip - cut-down infiltrator stance
const stock = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.08, 0.12), darkMat);
stock.position.set(0, -0.05, 0.28);
hornet.add(stock);
const grip = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.09, 0.05), darkMat);
grip.position.set(0, -0.13, 0.05);
grip.rotation.x = 0.3;
hornet.add(grip);
hornet.visible = false;
return hornet;
}
