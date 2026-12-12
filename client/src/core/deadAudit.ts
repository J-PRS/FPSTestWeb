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
  return (o.userData?.dbg?.kind as string)
    || (o.userData?.probe?.kind as string)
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
  });
  return counts;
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
