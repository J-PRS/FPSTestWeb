// Shock-pattern replication: pooled ShaderMaterial+SpriteMaterial objects
// cycling through scene/out/dispose - the exact lifecycle leakWatch
// misreads in production (allocShock x384 false orphans vs conservation
// proof of ~16 undisposed). If subclass disposal fails to deregister,
// the instrument cries wolf precisely where pooling is heaviest.
import { describe, it, expect, beforeEach } from 'vitest';
import * as THREE from 'three';
import { installLeakWatch, leakCensus, resetLeakWatch, scanLeakWatchNow } from '../core/leakWatch.js';

describe('leakWatch subclass disposal', () => {
  beforeEach(() => { resetLeakWatch(); });

  it('disposing a ShaderMaterial deregisters it', () => {
    const scene = new THREE.Scene();
    installLeakWatch(scene);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.ShaderMaterial());
    scene.add(mesh);
    const before = leakCensus().tracked;
    (mesh.material as THREE.Material).dispose();
    expect(leakCensus().tracked).toBe(before - 1);
  });

  it('disposing a SpriteMaterial deregisters it', () => {
    const scene = new THREE.Scene();
    installLeakWatch(scene);
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial());
    scene.add(sprite);
    const before = leakCensus().tracked;
    (sprite.material as THREE.Material).dispose();
    expect(leakCensus().tracked).toBe(before - 1);
  });

  it('the full shock lifecycle: create, reuse-cycle, drop-dispose - orphans stay bounded', () => {
    const scene = new THREE.Scene();
    installLeakWatch(scene);
    interface Sw { mesh: THREE.Mesh; mat: THREE.ShaderMaterial; core: THREE.Sprite; coreMat: THREE.SpriteMaterial }
    const pool: Sw[] = [];
    const GEO = new THREE.SphereGeometry(); // shared, like production GEO_SHOCK
    const make = (): Sw => {
      const mat = new THREE.ShaderMaterial();
      const mesh = new THREE.Mesh(GEO, mat);
      const coreMat = new THREE.SpriteMaterial();
      const core = new THREE.Sprite(coreMat);
      scene.add(mesh); scene.add(core);
      return { mesh, mat, core, coreMat };
    };
    const kill = (sw: Sw): void => {
      scene.remove(sw.mesh); scene.remove(sw.core);
      if (pool.length >= 16) { sw.mat.dispose(); sw.coreMat.dispose(); } else { pool.push(sw); }
    };
    // Simulate 200 shock cycles with burst overlap like probe combat.
    const live: Sw[] = [];
    for (let round = 0; round < 10; round += 1) {
      for (let b = 0; b < 30; b += 1) { const sw = pool.pop() ?? make(); live.push(sw); if (!sw.mesh.parent) { scene.add(sw.mesh); scene.add(sw.core); } }
      while (live.length > 0) { kill(live.pop()!); }
    }
    scanLeakWatchNow();
    scanLeakWatchNow();
    scanLeakWatchNow();
    const c = leakCensus();
    const byKind = new Map<string, number>();
    for (const t of c.topSites) { byKind.set(t.kind, (byKind.get(t.kind) ?? 0) + t.orphans); }
    console.log('shock-sim census: tracked', c.tracked, 'orphansNow', c.orphansNow, 'convicted', c.convicted, 'matOrphans', byKind.get('material'), 'geoOrphans', byKind.get('geometry'));
    // Pool noise caps at 16 objects x2 materials (+2 shared geometries x textures)
    expect(c.orphansNow).toBeLessThanOrEqual(40);
  });
});
