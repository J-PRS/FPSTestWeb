/** Debug hit-pair visualizer (backquote overlay mode): every wire hit
 *  spawns wireframe markers at the victim and the hitting shell's corpse,
 *  joined by a thick line - holds 1s, fades over 200ms, then gone. The
 *  point is victimhit truth you can SEE: how far the shell really died
 *  from the victim it paid. */

import * as THREE from 'three';
import { markLeakRetained } from '../core/leakWatch.js';

const HOLD_S = 1;
const FADE_S = 0.2;
const MAX_PAIRS = 24;

interface HitPair {
  group: THREE.Group;
  mats: THREE.Material[];
  age: number;
}

const pairs: HitPair[] = [];
let sceneRef: THREE.Scene | null = null;

const vicGeo = new THREE.SphereGeometry(0.9, 10, 8);
const shellGeo = new THREE.SphereGeometry(0.55, 8, 6);
const cylGeo = new THREE.CylinderGeometry(0.09, 0.09, 1, 6, 1, true);
for (const g of [vicGeo, shellGeo, cylGeo]) {markLeakRetained(g, true);}

function makeMat(color: number): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({ color, wireframe: true, transparent: true, depthTest: false });
}

export function spawnHitPair(scene: THREE.Scene, victim: THREE.Vector3, shell: THREE.Vector3 | null): void {
  sceneRef = scene;
  if (pairs.length >= MAX_PAIRS) {
    const oldest = pairs.shift()!;
    scene.remove(oldest.group);
    // The age-expiry path disposes - eviction must too, or combat hit
    // rates churn the cap into a steady material leak (leakWatch probe12:
    // x157 orphaned in 3min of debug-overlay bot combat).
    for (const m of oldest.mats) {m.dispose();}
  }
  const group = new THREE.Group();
  const mats: THREE.Material[] = [];
  const vicMat = makeMat(0xFF_33_44);
  mats.push(vicMat);
  const vicMesh = new THREE.Mesh(vicGeo, vicMat);
  vicMesh.position.copy(victim);
  group.add(vicMesh);
  if (shell) {
    const shellMat = makeMat(0xFF_CC_22);
    mats.push(shellMat);
    const shellMesh = new THREE.Mesh(shellGeo, shellMat);
    shellMesh.position.copy(shell);
    group.add(shellMesh);
    // Thick line: a unit cylinder stretched/oriented between the centers.
    const lineMat = makeMat(0x66_FF_EE);
    mats.push(lineMat);
    const line = new THREE.Mesh(cylGeo, lineMat);
    const mid = victim.clone().add(shell).multiplyScalar(0.5);
    const span = victim.clone().sub(shell);
    const len = span.length();
    line.position.copy(mid);
    line.scale.set(1, Math.max(len, 0.001), 1);
    line.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), span.normalize());
    group.add(line);
  }
  group.renderOrder = 999;
  scene.add(group);
  pairs.push({ group, mats, age: 0 });
}

export function updateHitViz(dt: number): void {
  if (!sceneRef) {return;}
  for (let i = pairs.length - 1; i >= 0; i -= 1) {
    const p = pairs[i]!;
    p.age += dt;
    if (p.age > HOLD_S + FADE_S) {
      sceneRef.remove(p.group);
      for (const m of p.mats) {m.dispose();}
      pairs.splice(i, 1);
      continue;
    }
    if (p.age > HOLD_S) {
      const opacity = 1 - (p.age - HOLD_S) / FADE_S;
      for (const m of p.mats) {(m as THREE.MeshBasicMaterial).opacity = opacity;}
    }
  }
}
