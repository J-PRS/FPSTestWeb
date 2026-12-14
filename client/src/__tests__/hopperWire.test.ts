// Hopper entity in wire-driven mode: hopFrom -> ballistic integration ->
// terrain landing, then landAt re-seating. This is the replica path remote
// clients ride - the brain never runs here, the wire arc must integrate
// identically to the server side (same heightfield + gravity).
import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';
import { Hopper } from '../entities/Hopper.js';
import { DeployAdopter } from '../game/deployAdopt.js';
import type { Item } from '../game/deployables.js';
import { GRAVITY } from '../core/config.js';

vi.mock('../core/sfx.js', () => ({
  at: (): void => { return; }, shotAt: (): void => { return; }, init: (): void => { return; },
  hitMarker: (): void => { return; }, playerHurt: (): void => { return; }, shieldHit: (): void => { return; },
  killConfirm: (): void => { return; }, flagCue: (): void => { return; }, matchHorn: (): void => { return; },
  land: (): void => { return; },
}));


const flatTerrain = {
  getHeight: (): number => 0,
  getNormal: (): THREE.Vector3 => new THREE.Vector3(0, 1, 0),
} as never;

function makeHopper(): Hopper {
  const scene = new THREE.Scene();
  return new Hopper(scene, flatTerrain, new THREE.Vector3(0, 0.6, 0));
}

describe('hopper adoption wire hooks', (): void => {
  it('a locally planted hopper exposes hop/land hooks for server events', (): void => {
    const h = makeHopper();
    const items: Item[] = [];
    const adopter = new DeployAdopter({
      lazyNetworkManager: (): { isConnected: () => boolean } => ({ isConnected: (): boolean => true }),
    } as never, {} as never, items, {
      foesFor: (): never[] => [],
      killItem: (): void => { return; },
    });
    adopter.adoptHopper(h);
    const item = items.at(-1)!;
    expect(item.hop).toBeTypeOf('function');
    expect(item.land).toBeTypeOf('function');
    item.hop!({ x: 0, y: 0.6, z: 0 }, { x: 12, y: 16, z: 0 });
    expect(h.planted).toBe(false);
    item.update(0.1);
    expect(h.pos.x).toBeGreaterThan(0); // connected replicas integrate the wire arc locally
    item.land!({ x: 8, y: 0.6, z: 0 });
    expect(h.planted).toBe(true);
    expect(h.pos.x).toBe(8);
  });
});

describe('hopper wire replica', (): void => {
  it('hopFrom integrates the ballistic arc and lands on the terrain', (): void => {
    const h = makeHopper();
    // a server-style solved hop: 20m east over 1.6s fixed flight time
    const T = 1.6;
    const dx = 20;
    const vx = dx / T;
    const vy = (0 + 0.5 * Math.abs(GRAVITY) * T * T) / T; // flat dy=0 solve
    h.unfoldDone();
    h.hopFrom({ x: 0, y: 0.6, z: 0 }, { x: vx, y: vy, z: 0 });
    expect(h.planted).toBe(false);
    // integrate - the entity should land within a frame or two of the
    // solved flight time, near x=20
    let landedAt = -1;
    for (let i = 0; i < 200; i += 1) {
      h.update(1 / 60);
      if (h.planted && landedAt < 0) {landedAt = i / 60; break;}
    }
    expect(landedAt).toBeGreaterThan(0);
    expect(Math.abs(landedAt - T)).toBeLessThan(0.15);
    expect(h.pos.x).toBeGreaterThan(15);
    expect(h.pos.x).toBeLessThan(25);
    expect(h.vel.length()).toBe(0);
  });

  it('landAt snaps to the server truth and re-plants mid-flight', (): void => {
    const h = makeHopper();
    h.unfoldDone();
    h.hopFrom({ x: 0, y: 0.6, z: 0 }, { x: 12, y: 16, z: 0 });
    for (let i = 0; i < 30; i += 1) {h.update(1 / 60);}
    expect(h.planted).toBe(false);
    // server says it actually landed at x=8 - the replica snaps there
    h.landAt({ x: 8, y: 0.6, z: 0 });
    expect(h.planted).toBe(true);
    expect(h.pos.x).toBe(8);
    expect(h.vel.length()).toBe(0);
  });

  it('brainDriven mode skips local integration - the brain owns position', (): void => {
    const h = makeHopper();
    h.brainDriven = true;
    h.unfoldDone();
    h.hopFrom({ x: 0, y: 0.6, z: 0 }, { x: 12, y: 16, z: 0 });
    const x0 = h.pos.x;
    h.update(1 / 60);
    expect(h.pos.x).toBe(x0); // no local integration - external brain writes pos
  });
});
