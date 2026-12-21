// Authoring ping (dev hosts, LeftAlt): raycast from the crosshair like a
// weapon shot - terrain by heightfield march, structures by mesh raycast -
// drop a temporary wireframe sphere at the hit and POST the world coords
// to /dev/pinglog (logs/pings.log), so "put the flag at ping N" is a
// direct read into a map spec.
import * as THREE from 'three';
import { Logger } from '../core/Logger.js';
import { urlParams } from '../core/params.js';
import { sampleHeightVisual, getActiveTerrain } from '../world/heightmap.js';
import { pingHulls } from './deploySolids.js';
import { DEPLOY_ITEMS } from '../../../shared/deployItems.js';
import { structureSegHit, liveSpecList } from './structureSpecs.js';
import { structureColliders } from '../../../shared/ballCollide.js';

/** Ray vs one rotated OBB - world ray transformed into the box frame
 *  (inverse of the kitColliders composition), then slab test. Returns
 *  entry distance or null. */
function rayObb(origin: THREE.Vector3, dir: THREE.Vector3, c: { cx: number; cy: number; cz: number; hx: number; hy: number; hz: number; cos: number; sin: number }, maxDist: number): number | null {
  // World→local: lx = wx·cos - wz·sin, lz = wx·sin + wz·cos (transpose of
  // the local→world axes in kitColliders). Y untouched - rotY-only boxes.
  const ox = origin.x - c.cx, oy = origin.y - c.cy, oz = origin.z - c.cz;
  const lox = ox * c.cos - oz * c.sin, loz = ox * c.sin + oz * c.cos;
  const ldx = dir.x * c.cos - dir.z * c.sin, ldz = dir.x * c.sin + dir.z * c.cos;
  let t0 = 0, t1 = maxDist;
  for (const [o, d, h] of [[lox, ldx, c.hx], [oy, dir.y, c.hy], [loz, ldz, c.hz]] as const) {
    if (Math.abs(d) < 1e-9) {
      if (o < -h || o > h) {return null;}
      continue;
    }
    let ta = (-h - o) / d, tb = (h - o) / d;
    if (ta > tb) {[ta, tb] = [tb, ta];}
    t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
    if (t0 > t1) {return null;}
  }
  return t0 > 0 && t0 < maxDist ? t0 : null;
}

/** Which authored piece the ray hits first - per-spec collider expansion
 *  (same rows shells sweep), so the ping can name 'genhouse' or 'tower'
 *  instead of a bare 'structure'. Cost is trivial at ping rate. */
function raySpecList(origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number): { dist: number; label: string } | null {
  let best: { dist: number; label: string } | null = null;
  for (const spec of liveSpecList()) {
    const label = spec.kind === 'kit' ? (spec.piece ?? 'kit') : spec.kind;
    for (const c of structureColliders([spec])) {
      const t = rayObb(origin, dir, c, best?.dist ?? maxDist);
      if (t !== null) {best = { dist: t, label };}
    }
  }
  return best;
}

/** Ray vs the deployable body AABBs (the exact boxes shells detonate on -
 * axis-aligned, colR halfwidth, pos.y..pos.y+colH). Nearest entry distance
 * wins; the hit point is where the ray crosses the box surface. */
function rayDeployables(origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number): { point: THREE.Vector3; dist: number; kind: string } | null {
  let best: { point: THREE.Vector3; dist: number; kind: string } | null = null;
  for (const h of pingHulls) {
    const def = DEPLOY_ITEMS[h.kind];
    const r = def.colR ?? def.bodyR, hh = def.colH ?? def.bodyH;
    const minX = h.x - r, maxX = h.x + r;
    const minY = h.y, maxY = h.y + hh;
    const minZ = h.z - r, maxZ = h.z + r;
    let t0 = 0, t1 = maxDist;
    let ok = true;
    for (const [o, d, mn, mx] of [[origin.x, dir.x, minX, maxX], [origin.y, dir.y, minY, maxY], [origin.z, dir.z, minZ, maxZ]] as const) {
      if (Math.abs(d) < 1e-9) {
        if (o < mn || o > mx) {ok = false; break;}
        continue;
      }
      let ta = (mn - o) / d, tb = (mx - o) / d;
      if (ta > tb) {[ta, tb] = [tb, ta];}
      t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
      if (t0 > t1) {ok = false; break;}
    }
    if (!ok || t0 <= 0 || t0 >= maxDist) {continue;}
    if (!best || t0 < best.dist) {
      best = { point: origin.clone().addScaledVector(dir, t0), dist: t0, kind: h.kind };
    }
  }
  return best;
}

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
  // Structure truth is the COLLISION world, not the visual meshes: shells
  // sweep the same SolidWorld rows (structureSegHit), so the ping now
  // reports exactly what a projectile would hit - the mesh raycast used
  // to miss the fat hulls and 'hit' decorative trim with no collision.
  const segEnd = origin.clone().addScaledVector(dir, 1500);
  const segPos = new THREE.Vector3(), segN = new THREE.Vector3();
  const triHit = structureSegHit(origin, segEnd, segPos, segN)
    ? { point: segPos.clone(), dist: segPos.distanceTo(origin) }
    : null;
  // Per-piece ray gives the identity label; the tri sweep catches the
  // ported-mesh interiors no OBB row covers. Nearer of the two wins.
  const specHit = raySpecList(origin, dir, triHit?.dist ?? 1500);
  const structHit = ((): { point: THREE.Vector3; dist: number; label: string } | null => {
    if (specHit && (!triHit || specHit.dist <= triHit.dist)) {
      return { point: origin.clone().addScaledVector(dir, specHit.dist), dist: specHit.dist, label: specHit.label };
    }
    if (triHit) {return { ...triHit, label: 'mesh' };}
    return null;
  })();
  const depHit = rayDeployables(origin, dir, structHit ? structHit.dist : 1500);
  const terraHit = marchTerrain(origin, dir, Math.min(structHit?.dist ?? 1500, depHit?.dist ?? 1500));
  let hit: { point: THREE.Vector3; dist: number; what: string } | null = null;
  const nearest = Math.min(structHit?.dist ?? Infinity, depHit?.dist ?? Infinity, terraHit?.dist ?? Infinity);
  if (depHit && depHit.dist === nearest) {
    hit = { ...depHit, what: `deployable:${depHit.kind}` };
  } else if (structHit && structHit.dist === nearest) {
    hit = { point: structHit.point, dist: structHit.dist, what: `structure:${structHit.label}` };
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
