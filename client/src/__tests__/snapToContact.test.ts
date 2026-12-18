import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { snapToContact } from '../game/net/trajProbe.js';
import type { Projectile } from '../projectiles/Projectile.js';

function fakeShell(): Projectile {
  return {
    pos: new THREE.Vector3(0, 0, 0),
    prevPos: new THREE.Vector3(0, 0, 0),
    hitPoint: new THREE.Vector3(),
    hitPointValid: false,
    rendered: new THREE.Vector3(4, 0, 0),
    renderOffset: new THREE.Vector3(4, 0, 0),
  } as unknown as Projectile;
}

describe('snapToContact death presentation', (): void => {
  it('ordinary deaths preserve rendered continuity into the fade', (): void => {
    const p = fakeShell();
    snapToContact(p, { x: 1, y: 0, z: 0 });
    expect(p.pos.x).toBe(1);
    expect(p.rendered.x).toBe(4);
    expect(p.renderOffset.length()).toBeCloseTo(3, 5);
  });

  it('player-hit deaths seat the visible corpse on wire truth immediately', (): void => {
    const p = fakeShell();
    snapToContact(p, { x: 1, y: 0, z: 0 }, true);
    expect(p.pos.x).toBe(1);
    expect(p.rendered.x).toBe(1);
    expect(p.renderOffset.length()).toBe(0);
    expect(p.hitPoint.x).toBe(1);
    expect(p.hitPointValid).toBe(true);
  });
});
