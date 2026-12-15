// Hornet viewmodel geometry - extracted from weaponsGeoBallistic under
// sizeWatch before it ever landed there. Same cluster, same kit.
import * as THREE from 'three';
import { bodyMat, darkMat, mkTube, mkBore, mkAnnulus, profCircle } from './weaponKit.js';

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
const drumY = -0.045, drumZ = -0.06, drumR = 0.145, ringR = 0.098;
// Six-chamber cylinder, axis along the barrel. Chamber mouths are dark
// holes ringing both faces - the bee-hive read, one cell per round in
// the mag (ammoCap 6 IS this drum).
// Drum wears the shared kit metal - the v2 audit's black-hockey-puck
// problem was custom near-black mats killing every shading cue. Dark
// cell mouths on light metal ARE the hive read; no custom mat needed.
const drumMat = bodyMat;
const drum = new THREE.Mesh(new THREE.CylinderGeometry(drumR, drumR, 0.15, 12), drumMat);
drum.rotation.x = Math.PI / 2;
drum.position.set(0, drumY, drumZ);
hornet.add(drum);
const cellMat = new THREE.MeshLambertMaterial({ color: 0x0C_0E_10 });
for (let i = 0; i < 6; i += 1) {
  const a = (i / 6) * Math.PI * 2 + Math.PI / 2; // chamber 0 dead on top - the barrel's cell
  const cell = new THREE.Mesh(new THREE.CylinderGeometry(0.033, 0.033, 0.17, 8), cellMat);
  cell.rotation.x = Math.PI / 2;
  cell.position.set(Math.cos(a) * ringR, drumY + Math.sin(a) * ringR, drumZ);
  hornet.add(cell);
}
// Hub pin through the drum face
const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.15, 8), bodyMat);
hub.rotation.x = Math.PI / 2;
hub.position.set(0, drumY, drumZ);
hornet.add(hub);
// Slim barrel emerging from the top chamber: the top cell sits at
// drumY + ringR ~= 0.007, so the tube centerline rides y 0.007 - the
// revolver alignment is the whole read. Penlight-slim this time: half
// the v1 radius, long enough to overhang the drum well past the frame.
const barrelY = drumY + ringR;
// Plain standard tube - the rib interest comes from separate meshes
// lying ON the barrel skin, not a modulated profile (the loft ring
// winding baked weird AO; standard geometry bakes standard).
const barrel = mkTube(0.078, 0.082, 0.46, -0.19, bodyMat, 4);
barrel.position.y = barrelY;
hornet.add(barrel);
// Lengthwise ribs: 10 thin strips half-embedded in the barrel skin,
// mid-run between jacket and brake. More of them, thin, so they read
// as machined fluting instead of panel lines.
const ribMat = darkMat;
// Chunky flutes: 2x stock - the kit reads bold, thin strips read as panel
// lines. Sunk so the hex tip reaches r0.088: both rings (jacket 0.091,
// brake 0.096) swallow them whole, no cut end or poke-through anywhere.
// Ends land mid-span of jacket (-0.14..-0.18) and brake (-0.375..-0.425).
const ribGeo = new THREE.CylinderGeometry(0.014, 0.014, 0.24, 6); // hex prism - machined facet, not a rectangular strip
ribGeo.rotateX(Math.PI / 2); // axis along z once, shared by every rib
for (let i = 0; i < 8; i += 1) {
  const a = (i / 8) * Math.PI * 2 - Math.PI / 2; // edge-aligned: mkTube facet edges sit at -90 + k*45 deg
  const rib = new THREE.Mesh(ribGeo, ribMat);
  rib.position.set(Math.cos(a) * 0.074, barrelY + Math.sin(a) * 0.074, -0.277);
  hornet.add(rib);
}
// Machined steel accent, darker than bare aluminum: enough value
// contrast against the barrel to read as rings, not so bright it lifts
// the whole weapon (the first pass read as unpainted aluminum).
const steelMat = new THREE.MeshLambertMaterial({ color: 0x6E_76_7E, emissive: 0x1A_1C_1E });
// Ringed-barrel tell, same language as the autocannon: bright machined
// rings on the dark tube - one a hand's width back, one at the jacket.
const brake = mkAnnulus(profCircle(0.096, 8), profCircle(0.068, 8), -0.375, -0.425, steelMat);
brake.position.y = barrelY;
hornet.add(brake);
const jacket = mkTube(0.091, 0.091, 0.04, -0.16, steelMat);
jacket.position.y = barrelY;
hornet.add(jacket);
// No collar, no nozzle: the barrel ends flush INSIDE the brake ring,
// bore recessed at the ring's throat - the autocannon's muzzle exactly.
const bore = mkBore(0.06, -0.424);
bore.rotation.y = Math.PI; // face outward off the capped muzzle face
bore.position.y = barrelY;
hornet.add(bore);
// Amber detonator blister on the receiver top - unchanged from v1, it
// was the one element that already read exactly right.
const blisterMat = new THREE.MeshBasicMaterial({ color: 0xFF_AA_22 });
const blister = new THREE.Mesh(new THREE.SphereGeometry(0.03, 8, 6), blisterMat);
blister.position.set(0, 0.038, 0.15);
hornet.add(blister);
const blisterBase = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.015, 0.055), darkMat);
blisterBase.position.set(0, 0.02, 0.15);
hornet.add(blisterBase);
// Stubby stock + grip - cut-down infiltrator stance
const stock = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.07, 0.09), darkMat);
stock.position.set(0, -0.055, 0.245);
hornet.add(stock);
const grip = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.09, 0.05), darkMat);
grip.position.set(0, -0.14, 0.08);
grip.rotation.x = 0.3;
hornet.add(grip);
hornet.scale.setScalar(1.2); // same trick as the railgun - reads as ordnance, not a toy
hornet.position.z = 0.1;     // pull back toward the shoulder: the drum owns the frame
hornet.visible = false;
return hornet;
}
