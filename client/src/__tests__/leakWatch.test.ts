// leakWatch characterization: the ledger convicts retained-off-scene
// resources, clears clean disposals and re-entered pooled objects, and
// the growth verdict separates leaks from steady-state pool noise.
import { describe, it, expect, beforeEach } from 'vitest';
import * as THREE from 'three';
import { installLeakWatch, isLeakRetained, leakCensus, leakScanIntervalMs, markLeakPooled, markLeakRetained, registerLeakWatchScene, releaseLeakResource, resetLeakWatch, retainLeakResource, scanLeakWatchNow } from '../core/leakWatch.js';
import { markProbe } from '../core/fxDiag.js';
import { PlayerCollider } from '../entities/playerCollider.js';

describe('leakWatch', () => {
  beforeEach(() => {
    resetLeakWatch();
  });

  it('tracks geometry/material/texture of objects added to the scene', () => {
    const scene = new THREE.Scene();
    installLeakWatch(scene);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    scene.add(mesh);
    const c = leakCensus();
    expect(c.tracked).toBeGreaterThanOrEqual(2); // geometry + material
    expect(c.orphansNow).toBe(0);
  });

  it('disposed resources leave the ledger cleanly', () => {
    const scene = new THREE.Scene();
    installLeakWatch(scene);
    const geo = new THREE.BoxGeometry();
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial());
    scene.add(mesh);
    const before = leakCensus().tracked;
    geo.dispose();
    expect(leakCensus().tracked).toBe(before - 1);
  });

  it('off-scene undisposed resources accumulate orphan scans', () => {
    const scene = new THREE.Scene();
    installLeakWatch(scene);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    scene.add(mesh);
    scene.remove(mesh);
    scanLeakWatchNow();
    scanLeakWatchNow();
    scanLeakWatchNow();
    const c = leakCensus();
    expect(c.orphansNow).toBeGreaterThanOrEqual(2);
    expect(c.convicted).toBeGreaterThanOrEqual(2);
    expect(c.history.at(-1)?.convicted).toBeGreaterThanOrEqual(2);
  });

  it('re-entering the scene clears the orphan count (pool reuse pattern)', () => {
    const scene = new THREE.Scene();
    installLeakWatch(scene);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    scene.add(mesh);
    scene.remove(mesh);
    scanLeakWatchNow();
    scanLeakWatchNow();
    scene.add(mesh);
    scanLeakWatchNow();
    expect(leakCensus().convicted).toBe(0);
  });

  it('orphan sites are named in the census', () => {
    const scene = new THREE.Scene();
    installLeakWatch(scene);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    markProbe(mesh, { kind: 'fxMesh', label: 'leakTestPart' });
    scene.add(mesh);
    scene.remove(mesh);
    scanLeakWatchNow();
    const c = leakCensus();
    expect(c.topSites.length).toBeGreaterThan(0);
    expect(c.topSites[0].orphans).toBeGreaterThan(0);
    expect(c.orphanExamples?.[0]?.carrier).toContain('Mesh');
    expect(c.orphanExamples?.[0]?.carrier).toContain('leakTestPart');
    expect(c.orphanExamples?.[0]?.scans).toBeGreaterThan(0);
  });

  it('explicit pool ownership parks off-scene resources outside the orphan census', () => {
    const scene = new THREE.Scene();
    installLeakWatch(scene);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    scene.add(mesh);
    scene.remove(mesh);
    scanLeakWatchNow();
    expect(leakCensus().orphansNow).toBeGreaterThanOrEqual(2);
    markLeakPooled(mesh, true);
    scanLeakWatchNow();
    expect(leakCensus().orphansNow).toBe(0);
    markLeakPooled(mesh, false);
    scanLeakWatchNow();
    expect(leakCensus().orphansNow).toBeGreaterThanOrEqual(2);
  });

  it('retention marks on a resource itself cover cache-owned geometry', () => {
    const scene = new THREE.Scene();
    installLeakWatch(scene);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    scene.add(mesh);
    scene.remove(mesh);
    scanLeakWatchNow();
    expect(leakCensus().orphansNow).toBe(2);
    markLeakRetained(mesh.geometry, true);
    scanLeakWatchNow();
    expect(leakCensus().orphansNow).toBe(1);
  });

  it('retention marks on a detached root cover resources carried by its children', () => {
    const scene = new THREE.Scene();
    installLeakWatch(scene);
    const root = new THREE.Group();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    root.add(mesh);
    scene.add(root);
    scene.remove(root);
    scanLeakWatchNow();
    expect(leakCensus().orphansNow).toBeGreaterThanOrEqual(2);
    markLeakRetained(root, true);
    scanLeakWatchNow();
    expect(leakCensus().orphansNow).toBe(0);
  });
});

describe('leakWatch probe cadence', () => {
  it('override clamps inside the production interval', () => {
    const loc = window.location as unknown as { search: string };
    try {
      loc.search = '?leakscan=5';
      expect(leakScanIntervalMs()).toBe(5000);
      loc.search = '?leakscan=0.1';
      expect(leakScanIntervalMs()).toBe(1000);
      loc.search = '?leakscan=99';
      expect(leakScanIntervalMs()).toBe(20_000);
      loc.search = '';
      expect(leakScanIntervalMs()).toBe(20_000);
    } finally {
      loc.search = '';
    }
  });
});

describe('leakWatch ownership carriers', () => {
  beforeEach(() => {
    resetLeakWatch();
  });

  it('resource replacement drops the stale carrier and registers the replacement', () => {
    const scene = new THREE.Scene();
    installLeakWatch(scene);
    const oldGeo = new THREE.BoxGeometry();
    const mesh = new THREE.Mesh(oldGeo, new THREE.MeshBasicMaterial());
    scene.add(mesh);
    scanLeakWatchNow();
    expect(leakCensus().tracked).toBe(2);

    mesh.geometry = new THREE.BoxGeometry();
    scanLeakWatchNow();
    expect(leakCensus().tracked).toBe(3);
    expect(leakCensus().orphansNow).toBe(1); // the old geo, not the live carrier mesh

    oldGeo.dispose();
    scanLeakWatchNow();
    expect(leakCensus().orphansNow).toBe(0);
  });

  it('refcounted retention covers overlapping off-mesh ownership', () => {
    const scene = new THREE.Scene();
    installLeakWatch(scene);
    const oldMat = new THREE.MeshBasicMaterial();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), oldMat);
    scene.add(mesh);
    scanLeakWatchNow();

    mesh.material = new THREE.MeshBasicMaterial();
    scanLeakWatchNow();
    expect(leakCensus().orphansNow).toBe(1);

    retainLeakResource(oldMat);
    retainLeakResource(oldMat);
    scanLeakWatchNow();
    expect(leakCensus().orphansNow).toBe(0);
    releaseLeakResource(oldMat);
    scanLeakWatchNow();
    expect(leakCensus().orphansNow).toBe(0);
    releaseLeakResource(oldMat);
    scanLeakWatchNow();
    expect(leakCensus().orphansNow).toBe(1);
  });

  it('marking an off-scene root registers its subtree as owned retention', () => {
    const scene = new THREE.Scene();
    installLeakWatch(scene);
    const root = new THREE.Group();
    root.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()));

    markLeakRetained(root, true);
    scanLeakWatchNow();
    expect(leakCensus().tracked).toBeGreaterThanOrEqual(2);
    expect(leakCensus().orphansNow).toBe(0);

    markLeakRetained(root, false);
    scanLeakWatchNow();
    expect(leakCensus().orphansNow).toBeGreaterThanOrEqual(2);
  });

  it('retention is identity-based and does not propagate into clones', () => {
    const root = new THREE.Group();
    root.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()));
    markLeakRetained(root, true);
    const clonedRoot = root.clone();
    expect(isLeakRetained(root)).toBe(true);
    expect(isLeakRetained(clonedRoot)).toBe(false);

    const mesh = root.children[0] as THREE.Mesh;
    markLeakRetained(mesh.geometry, true);
    expect(isLeakRetained(mesh.geometry.clone())).toBe(false);
  });

  it('shared resources follow every known carrier, not only the first one', () => {
    const scene = new THREE.Scene();
    installLeakWatch(scene);
    const geo = new THREE.BoxGeometry();
    const loose = new THREE.Mesh(geo, new THREE.MeshBasicMaterial());
    scene.add(loose);
    scene.remove(loose);
    scanLeakWatchNow();
    expect(leakCensus().orphansNow).toBeGreaterThanOrEqual(2);

    const pooledRoot = new THREE.Group();
    pooledRoot.add(new THREE.Mesh(geo, loose.material as THREE.Material));
    markLeakRetained(pooledRoot, true);
    scanLeakWatchNow();
    expect(leakCensus().orphansNow).toBe(0);
  });

  it('death-detached collider gizmos count as owned until reuse or dispose', () => {
    const scene = new THREE.Scene();
    installLeakWatch(scene);
    const model = new THREE.Group();
    scene.add(model);
    const collider = new PlayerCollider();
    collider.attach(model, 1, 0);
    scanLeakWatchNow();
    expect(leakCensus().orphansNow).toBe(0);

    collider.remove(model); // death: parentless, but PlayerCollider retains it for respawn
    scanLeakWatchNow();
    expect(leakCensus().orphansNow).toBe(0);

    collider.reattach(model);
    scanLeakWatchNow();
    expect(leakCensus().orphansNow).toBe(0);

    collider.remove(model);
    collider.dispose();
    scanLeakWatchNow();
    expect(leakCensus().orphansNow).toBe(0);
  });

  it('auxiliary render scenes count as live ownership before and after attachment', () => {
    const scene = new THREE.Scene();
    const overlay = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera();
    overlay.add(camera);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    camera.add(mesh);

    installLeakWatch(scene);
    registerLeakWatchScene(overlay);
    scanLeakWatchNow();
    expect(leakCensus().tracked).toBeGreaterThanOrEqual(2);
    expect(leakCensus().orphansNow).toBe(0);

    camera.remove(mesh);
    scanLeakWatchNow();
    expect(leakCensus().orphansNow).toBeGreaterThanOrEqual(2);
  });
});
