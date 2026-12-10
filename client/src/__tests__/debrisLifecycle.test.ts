/* oxlint-disable no-console */
// Debris geometry lifecycle: every baked geometry must be disposed
// exactly once across the full shard lifecycle. The count-delta can be
// masked by double-dispose; the uuid-exact open set cannot. A leak here
// is the soak-warning class: geometry convicted at BallDebris.allocShard.
import { describe, it, expect, beforeEach } from 'vitest';
import * as THREE from 'three';
import { BallDebris, PlayerDebris } from '../effects/debris.js';
import { gibFlow, gibBake } from '../effects/gibFlow.js';
import type { Terrain } from '../world/terrain.js';

const flatTerrain = { getHeight: (): number => -100, getHeightVisual: (): number => -100 } as unknown as Terrain;

function snap() {
  return { baked: gibFlow.baked, disposed: gibFlow.disposed, over: gibFlow.overDisposed, spawned: gibFlow.spawned, instDisposed: gibFlow.instanceDisposed };
}

/** Run the debris to death: step until the dead flag or the cap. */
function runToDeath(d: BallDebris | PlayerDebris, cap = 4000): void {
  for (let i = 0; i < cap && !d.dead; i += 1) {d.update(0.05);}
}

describe('debris geometry lifecycle', () => {
  beforeEach(() => { document.hidden = false as never; });

  it('BallDebris rock: every instanced kill fully disposes the instance', () => {
    const scene = new THREE.Scene();
    const pre = snap();
    const d = new BallDebris(scene, flatTerrain, { x: 0, y: 50, z: 0 }, new THREE.Color(0x8899aa), 1, { bodyRadius: 0.5, kind: 'rock' });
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
    const d = new PlayerDebris(scene, flatTerrain, { x: 0, y: 50, z: 0 }, new THREE.Color(0x4466ff), { parts });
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
    const d = new BallDebris(scene, flatTerrain, { x: 0, y: 50, z: 0 }, new THREE.Color(0x8899aa), 1, { shardGeos: borrowed });
    runToDeath(d);
    expect(d.dead).toBe(true);
    d.dispose();
    expect(disposeCount).toBe(0);
  });

  it('gibFlow open set returns to zero after a parts kill settles', () => {
    const scene = new THREE.Scene();
    const pre = snap();
    const parts = Array.from({ length: 6 }, () => ({
      geo: new THREE.TetrahedronGeometry(0.2, 0),
      pos: new THREE.Vector3(),
    }));
    // parts are baked outside the debris - count them as bakeDeathParts does
    for (const p of parts) {gibBake(p.geo.uuid);}
    const d = new PlayerDebris(scene, flatTerrain, { x: 0, y: 50, z: 0 }, new THREE.Color(0x4466ff), { parts });
    runToDeath(d);
    d.dispose();
    const post = snap();
    expect(post.over).toBe(pre.over);
  });
});
