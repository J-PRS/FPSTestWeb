import * as THREE from 'three';
import { bodyMat, darkMat, brassMat, mkTube, mkBore, mkLoft, mkAnnulus, profCircle, profOct, rotRing } from './weaponKit.js';

// Autocannon - the chaingun's heavy-frame brother. Same rotary-machine
// architecture (the spin cluster IS the weapon family's tell) but every
// proportion pushed heavier: FOUR fat barrels on a wider cluster, a long
// octagonal breech, and a big ammo drum slung underneath - the drum is
// the silhouette read that separates it from the chaingun at a glance.
// Returns the barrels group separately: the cluster animates (spin +
// per-barrel recoil knock) and can't fold into merged geometry.
export function mkAutocannon(): { g: THREE.Group; barrels: THREE.Group } {
const ac = new THREE.Group();
const acBarrels = new THREE.Group();
// The bake pipeline treats "barrels" as a kept-separate node - it's the
// only viewmodel part that animates, so it can't fold into the merged mesh.
acBarrels.name = 'barrels';
const AC_BARRELS = 4;
const CLUSTER_R = 0.115;
for (let i = 0; i < AC_BARRELS; i += 1) {
  const a = (i / AC_BARRELS) * Math.PI * 2; // one barrel at exact top at rest - the flash parks on the feed position
  const dx = Math.cos(a) * CLUSTER_R, dy = Math.sin(a) * CLUSTER_R;
  // FAT long barrels - barely any taper; an autocannon barrel is a pipe,
  // not a dart. 8-seg chunky like the chaingun.
  const barrel = mkLoft([
    { z: -0.14, ring: rotRing(profCircle(0.085, 8), a), dx, dy },
    { z: -0.4, ring: rotRing(profCircle(0.08, 8), a), dx, dy },
    { z: -0.95, ring: rotRing(profCircle(0.075, 8), a), dx, dy },
  ], bodyMat, false); // open ends - throat + breech collar cap both
  // Per-barrel fire recoil - kick() knocks the TOP barrel back a beat.
  // baseZ restores it; `barrel` tag skips the collar/studs sharing the group.
  barrel.userData.barrel = true;
  barrel.userData.baseZ = barrel.position.z;
  acBarrels.add(barrel);
  // Dark steel muzzle collar + recessed bore - heavier than the
  // chaingun's brass, this gun is gunmetal-and-brass the other way round.
  const throat = mkAnnulus(rotRing(profCircle(0.084, 8), a), rotRing(profCircle(0.05, 8), a), -0.95, -0.99, darkMat);
  throat.position.set(dx, dy, 0);
  acBarrels.add(throat);
  // Muzzle brake ring - a fat collar a hand's width back from the muzzle;
  // reads as a ringed barrel in silhouette, the autocannon's barrel tell.
  const brake = mkAnnulus(rotRing(profCircle(0.1, 8), a), rotRing(profCircle(0.078, 8), a), -0.82, -0.88, brassMat);
  brake.position.set(dx, dy, 0);
  acBarrels.add(brake);
  const plug = mkBore(0.05, -0.985);
  plug.rotation.y = Math.PI;
  plug.position.x = dx; plug.position.y = dy;
  acBarrels.add(plug);
}
ac.add(acBarrels);
// Breech bearing - bigger collar than the chaingun's, VISIBLE and spinning
// with the barrels.
const acCollar = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.21, 0.11, 12), darkMat);
acCollar.rotation.x = Math.PI / 2;
acCollar.position.z = -0.13;
acBarrels.add(acCollar);
for (let i = 0; i < AC_BARRELS * 2; i += 1) {
  const a = (i / (AC_BARRELS * 2)) * Math.PI * 2;
  const stud = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.035, 0.035), bodyMat);
  stud.position.set(Math.cos(a) * 0.18, Math.sin(a) * 0.18, -0.16);
  acBarrels.add(stud);
}
// Brass center axle - the rotor shaft; spins WITH the cluster, visible
// between the barrels through the gaps.
acBarrels.add(mkTube(0.08, 0.08, 0.6, -0.45, brassMat));
// Dark mouth behind the cluster between the barrels.
ac.add(mkBore(CLUSTER_R + 0.085, -0.185));
// Breech housing - LONG octagonal receiver, not the chaingun's stubby
// round tail. The oct profile reads as machined heavy steel: flat sides,
// hard edges, a gun that was bolted together not turned.
ac.add(mkLoft([
  { z: 0.3, ring: profOct(0.12, 0.12, 0.02) },
  { z: 0.1, ring: profOct(0.16, 0.16, 0.02) },
  { z: -0.1, ring: profOct(0.165, 0.165, 0.02) },
], bodyMat));
// Top rail rib - a brass spine along the receiver roof, another
// silhouette separator from the chaingun's bare tail.
const rib = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.03, 0.36), brassMat);
rib.position.set(0, 0.17, 0.1);
ac.add(rib);
// THE ammo drum - the big read. A fat drum slung under the breech, feed
// chute rising into the receiver. Heavy weapon = visible ammunition.
const drum = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.09, 12), darkMat);
drum.rotation.z = Math.PI / 2;
drum.position.set(0, -0.19, 0.05);
ac.add(drum);
// Drum caps - brass end plates, the bright accent low in frame.
for (const sx of [-1, 1]) {
  const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.012, 12), brassMat);
  cap.rotation.z = Math.PI / 2;
  cap.position.set(sx * 0.052, -0.19, 0.05);
  ac.add(cap);
}
// Feed chute - the belt channel climbing from drum to receiver.
const chute = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.12, 0.07), bodyMat);
chute.position.set(0, -0.1, 0.05);
chute.rotation.x = 0.2;
ac.add(chute);
// Shell eject port - small dark slot on the right flank.
const port = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.05, 0.1), darkMat);
port.position.set(0.16, 0, 0.05);
ac.add(port);
// Pull back toward the shoulder like the chaingun - the heavier breech
// needs it more; the drum and cluster own the frame.
ac.position.z = 0.18;
ac.visible = false;
return { g: ac, barrels: acBarrels };
}
