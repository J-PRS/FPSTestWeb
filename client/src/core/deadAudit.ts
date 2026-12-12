// Live-scene object census - the "what shit is dead" instrument. Walks
// the real scene graph and counts every mounted object by probe tag /
// type, then cross-checks the classes that have logical owners (shells,
// replicas, pickups) so a dump row reads 'N mounted vs M live' instead of
// needing inference from fx counts. Runs in every build - the dump is
// the user's and the scene is the only truth that matters.
import type * as THREE from 'three';
import { registerDiag } from './fxDiag';

interface InspectWorld {
  projectiles?: { length: number };
  remotePlayers?: { size?: number; renderedCount?: number };
  nuggets?: unknown;
}

function tagOf(o: THREE.Object3D): string {
  // label before kind: fxMesh is one umbrella tag over a dozen effect
  // systems (terrainRing/debris/damageNumbers/...) - a growth verdict on
  // the umbrella can't name the leaking system, the label can.
  const dbg = o.userData?.dbg as { label?: string; kind?: string } | undefined;
  const probe = o.userData?.probe as { label?: string; kind?: string } | undefined;
  return (dbg?.label)
    || (probe?.label)
    || (dbg?.kind)
    || (probe?.kind)
    || (o.userData?.kind as string)
    || o.name
    || o.type;
}

export function censusScene(scene: THREE.Scene): Map<string, number> {
  const counts = new Map<string, number>();
  scene.traverse((o): void => {
    if (!(o as THREE.Mesh).isMesh && !(o as THREE.Line).isLine && !(o as THREE.Sprite).isSprite && !(o as THREE.Points).isPoints) {return;}
    const t = tagOf(o);
    counts.set(t, (counts.get(t) ?? 0) + 1);
    // Exemplar capture: a bucket that outgrows design scale names itself
    // by geometry/material/parentage - static analysis ran out on the
    // fxMesh umbrella once, never again. Overwritten each census: the
    // LATEST member is the useful lead, not the first-ever (which is
    // usually a design-static like terrainRing).
    {
      const mesh = o as THREE.Mesh;
      const geo = (mesh.geometry as { type?: string } | undefined)?.type ?? '?';
      const mat = (mesh.material as { type?: string } | undefined)?.type ?? '?';
      let chain = '';
      for (let p = o.parent, d = 0; p && d < 3; p = p.parent, d += 1) {chain += `${p.type}${p.name ? `(${p.name})` : ''}<`;}
      const pos = o.position;
      exemplars.set(t, `${o.type}/${geo}/${mat} @${Math.round(pos.x)},${Math.round(pos.y)},${Math.round(pos.z)} up:${chain || 'root'}`);
    }
  });
  return counts;
}
const exemplars = new Map<string, string>();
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
  return `<span class="dim">scene</span> <span style="color:${color}">${total} (${sign}/min)</span>${ 
    top ? ` <span class="dim">${top}</span>` : ''}`;
}

registerDiag('deadAudit', (): { deadAudit: string } => {
  const hook = (window as unknown as { __inspect?: { scene?: THREE.Scene; world?: InspectWorld } }).__inspect;
  const scene = hook?.scene ?? (window as unknown as { __test?: { scene?: THREE.Scene } }).__test?.scene;
  if (!scene) {return { deadAudit: 'no scene hook' };}
  const counts = censusScene(scene);
  const rows = [...counts.entries()].toSorted((a, b) => b[1] - a[1]);
  const total = rows.reduce((s, [, n]) => s + n, 0);
  const top = rows.slice(0, 14).map(([t, n]) => `${t}:${n}`).join(' ');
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
  return { deadAudit: `${total} objs | ${cross.join(' ')} | ${top}` };
});
