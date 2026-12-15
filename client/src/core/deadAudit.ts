// Live-scene object census - the "what shit is dead" instrument. Walks
// the real scene graph and counts every mounted object by probe tag /
// type, then cross-checks the classes that have logical owners (shells,
// replicas, pickups) so a dump row reads 'N mounted vs M live' instead of
// needing inference from fx counts. Runs in every build - the dump is
// the user's and the scene is the only truth that matters.
import * as THREE from 'three';
import { registerDiag } from './fxDiag';

interface InspectWorld {
  projectiles?: { length: number };
  remotePlayers?: { size?: number; renderedCount?: number };
  nuggets?: unknown;
}

function tagAt(o: THREE.Object3D): string | undefined {
  const dbg = o.userData?.dbg as { label?: string; kind?: string } | undefined;
  const probe = o.userData?.probe as { label?: string; kind?: string } | undefined;
  return (dbg?.label)
    || (probe?.label)
    || (dbg?.kind)
    || (probe?.kind)
    || (o.userData?.kind as string)
    || o.name
    || undefined;
}

function tagOf(o: THREE.Object3D): string {
  // label before kind: fxMesh is one umbrella tag over a dozen effect
  // systems (terrainRing/debris/damageNumbers/...) - a growth verdict on
  // the umbrella can't name the leaking system, the label can.
  // Ancestry walk: a system that tags its ROOT group accounts every
  // mesh inside it - tagging is impossible to forget piecemeal because
  // one line at the root covers the whole subtree.
  for (let n: THREE.Object3D | null = o; n; n = n.parent) {
    const t = tagAt(n);
    if (t) {return t;}
  }
  // InstancedMesh inherits type 'Mesh' - untagged pools (deployable
  // bodies, nugget parts) fell into the loose-Mesh bucket and read as
  // zombie growth when the census can't tell a pooled mesh from a
  // mounted one. Pool meshes are design-static content; loose meshes
  // are the leak surface. The split is what makes 'Mesh growth' mean
  // anything at all.
  if ((o as unknown as { isInstancedMesh?: boolean }).isInstancedMesh) {return 'instPoolUntagged';}
  return o.type;
}

function geoMat(o: THREE.Object3D): [string, string] {
  const mesh = o as THREE.Mesh;
  const geo = (mesh.geometry as { type?: string } | undefined)?.type ?? '?';
  const mat = (mesh.material as { type?: string } | undefined)?.type ?? '?';
  return [geo, mat];
}

const _worldPos = new THREE.Vector3();
function noteOriginSitter(o: THREE.Object3D, t: string, geo: string, mat: string): void {
  // Exempt: instanced pools (never positioned by design - instances
  // carry transforms) and TAGGED systems (a tagged batch mesh at origin
  // is accounted content - blobShadows/damageNumbers/etc are singleton
  // batch meshes with nothing to position). The signal is UNTAGGED
  // loose meshes at exact WORLD origin: every one is a suspect.
  // World, not local: a viewmodel cone at local 0,0,0 inside the gun
  // group is positioned-by-parent content - the zombie pattern is a
  // mesh whose WORLD seat never got set.
  if (!(o as THREE.Mesh).isMesh || t !== o.type) {return;}
  if ((o as unknown as { isInstancedMesh?: boolean }).isInstancedMesh) {return;}
  o.getWorldPosition(_worldPos);
  if (Math.abs(_worldPos.x) >= 1 || Math.abs(_worldPos.y) >= 1 || Math.abs(_worldPos.z) >= 1) {return;}
  originN += 1;
  originSig = `${o.type}/${geo}/${mat} tag:${t}${o.name ? ` name:${o.name}` : ''}`;
}

function censusOne(o: THREE.Object3D, counts: Map<string, number>): void {
  if (!(o as THREE.Mesh).isMesh && !(o as THREE.Line).isLine && !(o as THREE.Sprite).isSprite && !(o as THREE.Points).isPoints) {return;}
  const t = tagOf(o);
  counts.set(t, (counts.get(t) ?? 0) + 1);
  const [geo, mat] = geoMat(o);
  // World-origin sitters: no legitimate content renders at exactly
  // 0,0,0 - a mesh there is the never-positioned zombie pattern (the
  // Mesh bucket's growth exemplar read @0,0,0 in 11 of 17 combat
  // samples). Count + signature convict the source system outright.
  noteOriginSitter(o, t, geo, mat);
  // Exemplar capture: a bucket that outgrows design scale names itself
  // by geometry/material/parentage - static analysis ran out on the
  // fxMesh umbrella once, never again. Overwritten each census: the
  // LATEST member is the useful lead, not the first-ever (which is
  // usually a design-static like terrainRing).
  let chain = '';
  for (let p = o.parent, d = 0; p && d < 3; p = p.parent, d += 1) {chain += `${p.type}${p.name ? `(${p.name})` : ''}<`;}
  const pos = o.position;
  exemplars.set(t, `${o.type}/${geo}/${mat} @${Math.round(pos.x)},${Math.round(pos.y)},${Math.round(pos.z)} up:${chain || 'root'}`);
}

export function censusScene(scene: THREE.Scene): Map<string, number> {
  const counts = new Map<string, number>();
  originN = 0;
  originSig = '';
  scene.traverse((o): void => {censusOne(o, counts);});
  return counts;
}
const exemplars = new Map<string, string>();
let originN = 0;
let originSig = '';
/** Meshes sitting at world origin - count + identity of the latest. */
export function censusOrigin(): { n: number; sig: string } {
  return { n: originN, sig: originSig };
}
/** Identity of one object per bucket - the answer to "what IS that". */
export function censusExemplars(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [t, d] of exemplars) {out[t] = d;}
  return out;
}

// 1Hz HUD line: total mounted objects + the growth trend over the last
// minute + the fastest climbers. A leak reads as a positive /min number
// that never returns to zero; healthy churn oscillates around flat.
const leakRing: { t: number; total: number; counts: Map<string, number> }[] = [];
export function censusHudLine(scene: THREE.Scene): string {
  const counts = censusScene(scene);
  let total = 0;
  for (const n of counts.values()) {total += n;}
  const now = performance.now();
  leakRing.push({ t: now, total, counts });
  while (leakRing.length > 0 && now - leakRing[0]!.t > 62_000) {leakRing.shift();}
  const [base] = leakRing;
  let trend = 0;
  const climbers: [string, number][] = [];
  if (base && now - base.t > 30_000) {
    const scale = 60_000 / (now - base.t);
    trend = Math.round((total - base.total) * scale);
    for (const [tag, n] of counts) {
      const d = (n - (base.counts.get(tag) ?? 0)) * scale;
      if (d >= 3) {climbers.push([tag, Math.round(d)]);}
    }
    climbers.sort((a, b) => b[1] - a[1]);
  }
  const sign = trend > 0 ? `+${trend}` : `${trend}`;
  const top = climbers.slice(0, 3).map(([t2, d]) => `${t2}+${d}`).join(' ');
  let color = '#7ddf7d';
  if (trend > 20) {color = '#ff6b6b';}
  else if (trend > 5) {color = '#ffd166';}
  const org = originN > 0 ? ` <span style="color:${originN > 20 ? '#ff6b6b' : '#8a8a8a'}">org:${originN}</span>` : '';
  return `<span class="dim">scene</span> <span style="color:${color}">${total} (${sign}/min)</span>${ 
    top ? ` <span class="dim">${top}</span>` : ''}${org}`;
}

// Sub-bucket census: an untagged bucket holding thousands of objects is
// a population, not a thing - 'Mesh:8293' convicts nobody. Group each
// oversized bucket's members by geometry/material/root-parent so the
// leak names its own shape (3000x Sprite/SpriteMaterial under Scene
// reads as one system, not 3000 objects). Runs only in the verbose
// census - a second traverse over a big scene costs real ms.
function subKeyOf(o: THREE.Object3D): string {
  const [geo, mat] = geoMat(o);
  // Root parent identity: which top-level group the object hangs under
  // separates viewmodel debris from world debris from HUD debris.
  let root = o;
  while (root.parent && root.parent.type !== 'Scene') {root = root.parent;}
  const rootTag = root === o ? 'self' : (tagAt(root) ?? root.name ?? root.type);
  return `${geo}/${mat}@${rootTag}`;
}

function subExemplar(o: THREE.Object3D): string {
  let chain = '';
  for (let p = o.parent, d = 0; p && d < 2; p = p.parent, d += 1) {chain += `${p.type}${p.name ? `(${p.name})` : ''}<`;}
  const pos = o.position;
  return `@${Math.round(pos.x)},${Math.round(pos.y)},${Math.round(pos.z)} up:${chain || 'root'}`;
}

function subCensusOne(o: THREE.Object3D, bigTags: Set<string>, out: Map<string, Map<string, { n: number; ex: string }>>): void {
  if (!(o as THREE.Mesh).isMesh && !(o as THREE.Line).isLine && !(o as THREE.Sprite).isSprite && !(o as THREE.Points).isPoints) {return;}
  const t = tagOf(o);
  if (!bigTags.has(t)) {return;}
  let sub = out.get(t);
  if (!sub) {sub = new Map(); out.set(t, sub);}
  const key = subKeyOf(o);
  const hit = sub.get(key);
  if (hit) {hit.n += 1; return;}
  sub.set(key, { n: 1, ex: subExemplar(o) });
}

function subCensus(scene: THREE.Scene, bigTags: Set<string>): Map<string, Map<string, { n: number; ex: string }>> {
  const out = new Map<string, Map<string, { n: number; ex: string }>>();
  if (bigTags.size === 0) {return out;}
  scene.traverse((o): void => {subCensusOne(o, bigTags, out);});
  return out;
}

registerDiag('deadAudit', (): { deadAudit: string } => {
  const hook = (window as unknown as { __inspect?: { scene?: THREE.Scene; world?: InspectWorld } }).__inspect;
  const scene = hook?.scene ?? (window as unknown as { __test?: { scene?: THREE.Scene } }).__test?.scene;
  if (!scene) {return { deadAudit: 'no scene hook' };}
  const counts = censusScene(scene);
  const rows = [...counts.entries()].toSorted((a, b) => b[1] - a[1]);
  const total = rows.reduce((s, [, n]) => s + n, 0);
  const top = rows.slice(0, 14).map(([t, n]) => `${t}:${n}`).join(' ');
  // Populations past design scale get broken down - 100 loose meshes is
  // already beyond anything a healthy frame legitimately mounts.
  const big = new Set(rows.filter(([, n]) => n >= 100).map(([t]) => t));
  const subs = subCensus(scene, big);
  const subRows: string[] = [];
  for (const [t, sub] of subs) {
    const parts = [...sub.entries()].toSorted((a, b) => b[1].n - a[1].n).slice(0, 3)
      .map(([k, v]) => `${v.n}x${k}${v.ex}`).join(' ');
    subRows.push(`${t}[${parts}]`);
  }
  const subBit = subRows.length > 0 ? ` | sub ${subRows.join(' ')}` : '';
  // Cross-checks: classes with a logical truth the scene count must match.
  const cross: string[] = [];
  const w = hook?.world;
  if (w) {
    const shellMeshes = counts.get('projMesh') ?? counts.get('projectile') ?? 0;
    if (w.projectiles) {cross.push(`shells scene=${shellMeshes}/live=${w.projectiles.length}`);}
    if (w.remotePlayers) {
      const rpCount = typeof w.remotePlayers.size === 'number' ? w.remotePlayers.size : -1;
      cross.push(`remotes live=${rpCount}`);
    }
  }
  const orgBit = originN > 0 ? ` | org:${originN}(${originSig})` : '';
  return { deadAudit: `${total} objs | ${cross.join(' ')} | ${top}${orgBit}${subBit}` };
});
