import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { primePlayerGhosts } from '../game/combat/projectiles.js';

// THE zeroth-law regression test: shells must sweep the RENDERED victim
// position (what the shooter sees), never the un-led wire ghost. The
// wide-hit class of 2026-12-06 was exactly this divergence - shells
// connecting on invisible positions meters behind the drawn model. If
// primePlayerGhosts ever goes back to wire/ghost sampling, every visual
// hit lies again. Render leads wire by design (the anti-rubberband lead),
// so position and wirePosition differing is the NORMAL case the test
// must pin.

function fakeDeps(pos: { x: number; y: number; z: number }): never {
  const rp = {
    isDead: false,
    position: new THREE.Vector3(pos.x, pos.y, pos.z),
    armorClass: 'medium',
    renderDelayMs: 100,
  };
  return {
    world: {
      remotePlayers: new Map([['vic', rp]]),
    },
  } as never;
}

describe('primePlayerGhosts sweeps the rendered body', () => {
  it('the sweep map carries rp.position exactly', () => {
    const positions = new Map<string, THREE.Vector3>();
    const classes = new Map<string, string>();
    primePlayerGhosts(fakeDeps({ x: 10, y: 30, z: -5 }), positions, classes, 50);
    const swept = positions.get('vic');
    expect(swept).toBeDefined();
    expect(swept!.x).toBe(10);
    expect(swept!.y).toBe(30);
    expect(swept!.z).toBe(-5);
    expect(classes.get('vic')).toBe('medium');
  });

  it('repeated priming tracks the moving render, not a stale snapshot', () => {
    const deps = fakeDeps({ x: 0, y: 30, z: 0 });
    const positions = new Map<string, THREE.Vector3>();
    const classes = new Map<string, string>();
    primePlayerGhosts(deps, positions, classes, 50);
    // The victim renders forward as the lead slews - the sweep must follow.
    const rp = (deps as never as { world: { remotePlayers: Map<string, { position: THREE.Vector3 }> } }).world.remotePlayers.get('vic')!;
    rp.position.set(4, 30, 2);
    primePlayerGhosts(deps, positions, classes, 50);
    const swept = positions.get('vic')!;
    expect(swept.x).toBe(4);
    expect(swept.z).toBe(2);
  });
});
