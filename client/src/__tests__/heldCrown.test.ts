import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { HeldCrown } from '../entities/heldCrown.js';
import { decomposeTokens, tokenTier } from '../../../shared/pickups.js';
import { EMIT_GAIN } from '../core/config.js';

// Beam shafts take the lerp-only tier color (no EMIT_GAIN - that's what
// kept them off the lightsaber look); the core/glow ride the boosted emit.
const shaftColor = (tierColor: number): THREE.Color =>
  new THREE.Color(tierColor).lerp(new THREE.Color(0xFF_FF_FF), 0.33);

// HeldCrown turns a held number into the orbiting denomination pile +
// beam. Since the instanced-pool rewrite, coins are slots in shared
// batches, not meshes - the tests read the coin records + instanceColor
// data, pinning the same behavior the mesh version had: count matches
// decomposeTokens, beams take their own tier colors, scales follow the
// denomination, same-value set() is a no-op.
interface CoinRec {
  batch: { beam: THREE.InstancedMesh };
  slot: number;
  tierScale: number;
}
const coins = (c: HeldCrown): CoinRec[] => (c as unknown as { coins: CoinRec[] }).coins;
const coinCount = (c: HeldCrown): number => coins(c).length;

function beamColors(c: HeldCrown): THREE.Color[] {
  return coins(c).map((coin): THREE.Color => {
    const attr = coin.batch.beam.instanceColor!;
    return new THREE.Color(attr.getX(coin.slot), attr.getY(coin.slot), attr.getZ(coin.slot));
  });
}

function expectColorClose(actual: THREE.Color, expected: THREE.Color): void {
  expect(actual.r).toBeCloseTo(expected.r, 3);
  expect(actual.g).toBeCloseTo(expected.g, 3);
  expect(actual.b).toBeCloseTo(expected.b, 3);
}

describe('HeldCrown', () => {
  it('hides on zero and shows on first held', () => {
    const scene = new THREE.Scene();
    const c = new HeldCrown(scene);
    c.set(0);
    expect(c.group.visible).toBe(false);
    c.set(10);
    expect(c.group.visible).toBe(true);
  });

  it('decomposes held into one coin per denomination', () => {
    const scene = new THREE.Scene();
    const c = new HeldCrown(scene);
    c.set(10); // 9 + 1 → blue + white
    expect(coinCount(c)).toBe(2);
    c.set(40); // 27 + 9 + 3 + 1 → one of each
    expect(coinCount(c)).toBe(4);
  });

  it('every coin gets its own tier-colored beacon', () => {
    const scene = new THREE.Scene();
    const c = new HeldCrown(scene);
    c.set(30); // 27 + 3 → one purple shaft + one green shaft
    const colors = beamColors(c);
    expect(colors.length).toBe(2);
    expectColorClose(colors[0]!, shaftColor(tokenTier(27).color));
    expectColorClose(colors[1]!, shaftColor(tokenTier(3).color));
  });

  it('two purples count as two purples - total value, not top tier', () => {
    const scene = new THREE.Scene();
    const c = new HeldCrown(scene);
    c.set(54); // 27 + 27 → two purple coins, not one
    expect(coinCount(c)).toBe(2);
    expect(coins(c).every((m) => m.tierScale === tokenTier(27).scale)).toBe(true);
    const colors = beamColors(c);
    expectColorClose(colors[0]!, shaftColor(tokenTier(27).color));
    expectColorClose(colors[1]!, shaftColor(tokenTier(27).color));
  });

  it('coin scale follows the denomination tier', () => {
    const scene = new THREE.Scene();
    const c = new HeldCrown(scene);
    c.set(40); // vals order: 27, 9, 3, 1
    expect(coins(c)[0]!.tierScale).toBeCloseTo(tokenTier(27).scale);
    expect(coins(c)[3]!.tierScale).toBeCloseTo(tokenTier(1).scale);
  });

  it('same held value does not rebuild the ring', () => {
    const scene = new THREE.Scene();
    const c = new HeldCrown(scene);
    c.set(10);
    const before = [...coins(c)];
    c.set(10);
    expect(coins(c)).toEqual(before); // identity, not just count
  });

  it('pathological hoards cap the coin count', () => {
    const scene = new THREE.Scene();
    const c = new HeldCrown(scene);
    c.set(1_000_000); // greedy decompose = 17 coins → capped at 8
    expect(coinCount(c)).toBe(8);
    expect(decomposeTokens(1_000_000).length).toBeGreaterThan(8);
  });

  it('follow parks the ring above the feet, always upright', () => {
    const scene = new THREE.Scene();
    const c = new HeldCrown(scene);
    c.set(10);
    c.follow(new THREE.Vector3(5, 10, 7), 2.2);
    expect(c.group.position.y).toBeCloseTo(10 + 2.2 + 0.45);
    expect(c.group.rotation.x).toBe(0); // scene-rooted - never inherits body pitch/roll
    expect(c.group.rotation.z).toBe(0);
  });

  it('clearing held hides the crown and empties the ring', () => {
    const scene = new THREE.Scene();
    const c = new HeldCrown(scene);
    c.set(10);
    c.set(0);
    expect(c.group.visible).toBe(false);
    expect(coinCount(c)).toBe(0);
  });

  it('emit color carries the EMIT_GAIN push for the bloom core', () => {
    const scene = new THREE.Scene();
    const c = new HeldCrown(scene);
    c.set(27);
    const emit = (c as unknown as { coins: { emit: { r: number; g: number; b: number } }[] }).coins[0]!.emit;
    const expected = shaftColor(tokenTier(27).color).multiplyScalar(EMIT_GAIN);
    expect(emit.r).toBeCloseTo(expected.r, 3);
    expect(emit.g).toBeCloseTo(expected.g, 3);
    expect(emit.b).toBeCloseTo(expected.b, 3);
  });
});
