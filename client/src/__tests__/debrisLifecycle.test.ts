/* oxlint-disable no-console */
// Debris geometry lifecycle: every baked geometry must be disposed
// exactly once across the full shard lifecycle. The count-delta can be
// masked by double-dispose; the uuid-exact open set cannot. A leak here
// is the soak-warning class: geometry convicted at BallDebris.allocShard.
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { BallDebris, PlayerDebris } from '../effects/debris.js';
import { gibFlow, gibBake, gibOpenByOwner } from '../effects/gibFlow.js';
import { bakeDeathParts, buildGibParts } from '../entities/playerGibs.js';
import type { Terrain } from '../world/terrain.js';

const flatTerrain = { getHeight: (): number => -100, getHeightVisual: (): number => -100 } as unknown as Terrain;

function snap() {
  return { baked: gibFlow.baked, disposed: gibFlow.disposed, over: gibFlow.overDisposed, spawned: gibFlow.spawned, instDisposed: gibFlow.instanceDisposed };
}

/** Run the debris to death: step until the dead flag or the cap. */
function runToDeath(d: BallDebris | PlayerDebris, cap = 4000): void {
  for (let i = 0; i < cap && !d.dead; i += 1) {d.update(0.05);}
}

function makeGibRig(mixed: boolean): THREE.Group {
  const pos: number[] = [];
  const si: number[] = [];
  const sw: number[] = [];
  for (let t = 0; t < 6; t += 1) {
    for (let c = 0; c < 3; c += 1) {
      pos.push(c, t, 0);
      const bone = mixed && t >= 3 ? 1 : 0;
      si.push(bone, 0, 0, 0);
      sw.push(1, 0, 0, 0);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  geo.setAttribute('skinIndex', new THREE.BufferAttribute(new Uint16Array(si), 4));
  geo.setAttribute('skinWeight', new THREE.BufferAttribute(new Float32Array(sw), 4));
  const mesh = new THREE.SkinnedMesh(geo, new THREE.MeshBasicMaterial());
  const b0 = new THREE.Bone();
  const b1 = new THREE.Bone();
  mesh.add(b0, b1);
  mesh.bind(new THREE.Skeleton([b0, b1]));
  const root = new THREE.Group();
  root.add(mesh);
  return root;
}

function makeSoftGibRig(): { root: THREE.Group; mesh: THREE.SkinnedMesh } {
  const pos: number[] = [];
  const si: number[] = [];
  const sw: number[] = [];
  for (let t = 0; t < 6; t += 1) {
    for (let c = 0; c < 3; c += 1) {
      pos.push(c, t, c * 0.2);
      const bone = t >= 3 ? 1 : 0;
      si.push(bone, 1 - bone, 0, 0);
      sw.push(0.75, 0.25, 0, 0);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  geo.setAttribute('skinIndex', new THREE.BufferAttribute(new Uint16Array(si), 4));
  geo.setAttribute('skinWeight', new THREE.BufferAttribute(new Float32Array(sw), 4));
  const mesh = new THREE.SkinnedMesh(geo, new THREE.MeshBasicMaterial());
  const b0 = new THREE.Bone();
  const b1 = new THREE.Bone();
  b1.position.set(0.3, 0.8, 0.1);
  mesh.add(b0, b1);
  mesh.bind(new THREE.Skeleton([b0, b1]));
  b0.rotation.z = 0.35;
  b1.rotation.y = 0.7;
  mesh.position.set(4, 5, 6);
  const root = new THREE.Group();
  root.add(mesh);
  root.updateMatrixWorld(true);
  return { root, mesh };
}

describe('debris geometry lifecycle', () => {

  it('skinned gib baking matches applyBoneTransform exactly', () => {
    const { root, mesh } = makeSoftGibRig();
    const parts = buildGibParts(root)!.filter((p) => p.rigid === undefined);
    expect(parts.length).toBeGreaterThan(0);
    const baked = bakeDeathParts(root, parts);
    const pos = mesh.geometry.getAttribute('position');
    const v = new THREE.Vector3();
    for (let pi = 0; pi < parts.length; pi += 1) {
      const part = parts[pi]!;
      const out = baked[pi]!;
      const order = [...new Set(part.indices)];
      const attr = out.geo.getAttribute('position');
      for (let u = 0; u < order.length; u += 1) {
        const vi = order[u]!;
        v.fromBufferAttribute(pos, vi);
        mesh.applyBoneTransform(vi, v);
        v.applyMatrix4(mesh.matrixWorld);
        expect(attr.getX(u) + out.pos.x).toBeCloseTo(v.x, 4);
        expect(attr.getY(u) + out.pos.y).toBeCloseTo(v.y, 4);
        expect(attr.getZ(u) + out.pos.z).toBeCloseTo(v.z, 4);
      }
      out.geo.dispose();
    }
  });

  it('bakeDeathParts accounts exactly one bake per emitted rigid or skinned part', () => {
    for (const mixed of [false, true]) {
      const root = makeGibRig(mixed);
      const parts = buildGibParts(root)!;
      expect(parts.length).toBeGreaterThan(0);
      const pre = gibFlow.baked;
      const baked = bakeDeathParts(root, parts);
      expect(gibFlow.baked - pre).toBe(baked.length);
      for (const p of baked) {p.geo.dispose();}
    }
  });

  it('BallDebris rock: every instanced kill fully disposes the instance', () => {
    const scene = new THREE.Scene();
    const pre = snap();
    const d = new BallDebris(scene, flatTerrain, { x: 0, y: 50, z: 0 }, new THREE.Color(0x88_99_AA), 1, { bodyRadius: 0.5, kind: 'rock' });
    runToDeath(d);
    expect(d.dead).toBe(true);
    d.dispose();
    const post = snap();
    expect(post.instDisposed - pre.instDisposed).toBe(post.spawned - pre.spawned);
    // instanced rock bakes only the ghost geometry - it must close exactly
    expect(post.baked - pre.baked).toBe(post.disposed - pre.disposed);
    expect(post.over).toBe(pre.over);
  });

  it('PlayerDebris with baked parts: every part geo disposed exactly once', () => {
    const scene = new THREE.Scene();
    const parts = Array.from({ length: 8 }, () => ({
      geo: new THREE.TetrahedronGeometry(0.2, 0),
      pos: new THREE.Vector3(Math.random(), Math.random(), Math.random()),
    }));
    const uuids = parts.map((p) => p.geo.uuid);
    const disposed = new Map<string, number>();
    for (const p of parts) {
      const orig = p.geo.dispose.bind(p.geo);
      p.geo.dispose = () => { disposed.set(p.geo.uuid, (disposed.get(p.geo.uuid) ?? 0) + 1); orig(); };
    }
    const d = new PlayerDebris(scene, flatTerrain, { x: 0, y: 50, z: 0 }, new THREE.Color(0x44_66_FF), { parts });
    runToDeath(d);
    expect(d.dead).toBe(true);
    d.dispose();
    for (const u of uuids) {
      expect(disposed.get(u), `part ${u} dispose count`).toBe(1);
    }
  });

  it('shared shardGeos: borrowed geometry never disposed by shards', () => {
    const scene = new THREE.Scene();
    const borrowed = [new THREE.TetrahedronGeometry(0.3, 0), new THREE.IcosahedronGeometry(0.3, 0)];
    let disposeCount = 0;
    for (const g of borrowed) {
      const orig = g.dispose.bind(g);
      g.dispose = () => { disposeCount += 1; orig(); };
    }
    const d = new BallDebris(scene, flatTerrain, { x: 0, y: 50, z: 0 }, new THREE.Color(0x88_99_AA), 1, { shardGeos: borrowed });
    runToDeath(d);
    expect(d.dead).toBe(true);
    d.dispose();
    expect(disposeCount).toBe(0);
  });

  it('hidden-tab abort disposes owned baked parts instead of stranding them', () => {
    const scene = new THREE.Scene();
    const parts = Array.from({ length: 4 }, () => ({
      geo: new THREE.TetrahedronGeometry(0.2, 0),
      pos: new THREE.Vector3(),
    }));
    const beforeTagged = gibOpenByOwner().testHiddenPart ?? 0;
    for (const p of parts) {gibBake(p.geo.uuid, 'testHiddenPart');}
    expect(gibOpenByOwner().testHiddenPart).toBe(beforeTagged + parts.length);
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    try {
      const d = new PlayerDebris(scene, flatTerrain, { x: 0, y: 50, z: 0 }, new THREE.Color(0x44_66_FF), { parts });
      expect(d.dead).toBe(true);
      d.dispose();
      expect(gibOpenByOwner().testHiddenPart ?? 0).toBe(beforeTagged);
    } finally {
      Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    }
  });

  it('gibFlow open set returns to zero after a parts kill settles', () => {
    const scene = new THREE.Scene();
    const pre = snap();
    const parts = Array.from({ length: 6 }, () => ({
      geo: new THREE.TetrahedronGeometry(0.2, 0),
      pos: new THREE.Vector3(),
    }));
    // parts are baked outside the debris - count them as bakeDeathParts does
    const beforeTagged = gibOpenByOwner().testPart ?? 0;
    for (const p of parts) {gibBake(p.geo.uuid, 'testPart');}
    expect(gibOpenByOwner().testPart).toBe(beforeTagged + parts.length);
    const d = new PlayerDebris(scene, flatTerrain, { x: 0, y: 50, z: 0 }, new THREE.Color(0x44_66_FF), { parts });
    runToDeath(d);
    d.dispose();
    const post = snap();
    expect(post.over).toBe(pre.over);
    expect(gibOpenByOwner().testPart ?? 0).toBe(beforeTagged);
  });
});
