// Authoring ping (dev hosts, LeftAlt): raycast from the crosshair like a
// weapon shot - terrain by heightfield march, structures by mesh raycast -
// drop a temporary wireframe sphere at the hit and POST the world coords
// to /dev/pinglog (logs/pings.log), so "put the flag at ping N" is a
// direct read into a map spec.
import * as THREE from 'three';
import { Logger } from '../core/Logger.js';
import { urlParams } from '../core/params.js';
import { sampleHeightVisual, getActiveTerrain } from '../world/heightmap.js';

const MARKER_TTL_MS = 30_000;

function marchTerrain(origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number): { point: THREE.Vector3; dist: number } | null {
  const p = new THREE.Vector3();
  let prevT = 0;
  let prevAbove = origin.y - sampleHeightVisual(origin.x, origin.z) > 0;
  for (let t = 1; t <= maxDist; t += 1) {
    p.copy(origin).addScaledVector(dir, t);
    const above = p.y - sampleHeightVisual(p.x, p.z) > 0;
    if (prevAbove && !above) {
      // refine the crossing between prevT and t
      let lo = prevT; let hi = t;
      for (let i = 0; i < 8; i += 1) {
        const mid = (lo + hi) / 2;
        p.copy(origin).addScaledVector(dir, mid);
        if (p.y - sampleHeightVisual(p.x, p.z) > 0) {lo = mid;} else {hi = mid;}
      }
      p.copy(origin).addScaledVector(dir, hi);
      return { point: p.clone(), dist: hi };
    }
    prevT = t; prevAbove = above;
  }
  return null;
}

export function authorPing(camera: THREE.Camera, scene: THREE.Scene): void {
  const origin = camera.getWorldPosition(new THREE.Vector3());
  const dir = camera.getWorldDirection(new THREE.Vector3());
  // Structure hit: only the mapStructures group is CPU-accurate raycastable
  // (terrain meshes displace in the vertex shader - the heightfield march
  // is their truthful query).
  const structs = scene.getObjectByName('mapStructures');
  let structHit: { point: THREE.Vector3; dist: number } | null = null;
  if (structs) {
    const ray = new THREE.Raycaster(origin, dir);
    const hits = ray.intersectObjects(structs.children, true)
      .filter((h): boolean => h.object.userData.authorPing !== true);
    if (hits.length > 0) {structHit = { point: hits[0]!.point.clone(), dist: hits[0]!.distance };}
  }
  const terraHit = marchTerrain(origin, dir, structHit ? structHit.dist : 1500);
  let hit: { point: THREE.Vector3; dist: number; what: string } | null = null;
  if (structHit && (!terraHit || structHit.dist < terraHit.dist)) {
    hit = { ...structHit, what: 'structure' };
  } else if (terraHit) {
    hit = { ...terraHit, what: 'terrain' };
  }
  if (!hit) {Logger.info('[ping] no hit - aim at terrain or a structure'); return;}

  const marker = new THREE.Mesh(
    new THREE.SphereGeometry(0.6, 10, 8),
    new THREE.MeshBasicMaterial({ color: 0xff_E3_6E, wireframe: true, depthTest: false, transparent: true, opacity: 0.9 }),
  );
  marker.userData.authorPing = true;
  marker.renderOrder = 999;
  marker.position.copy(hit.point);
  scene.add(marker);
  setTimeout((): void => {
    scene.remove(marker);
    marker.geometry.dispose();
    (marker.material as THREE.Material).dispose();
  }, MARKER_TTL_MS);

  const entry = {
    t: new Date().toISOString(),
    map: urlParams.get('map') ?? (getActiveTerrain().replace(/\.bin$/, '') || 'unknown'),
    x: +hit.point.x.toFixed(2), y: +hit.point.y.toFixed(2), z: +hit.point.z.toFixed(2),
    hit: hit.what, dist: +hit.dist.toFixed(1),
  };
  fetch('/dev/pinglog', { method: 'POST', body: JSON.stringify(entry) }).catch((): void => {});
  // Clipboard copy is the primary channel: paste the ping straight at the
  // agent instead of telling it to go read the log file.
  const line = `ping map=${entry.map} x=${entry.x} y=${entry.y} z=${entry.z} hit=${entry.hit}`;
  navigator.clipboard?.writeText(line).catch((): void => {});
  Logger.info(`[ping] copied: ${line}`);
}
