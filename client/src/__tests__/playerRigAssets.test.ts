import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { getAtlasGeometry, getVariantClips, stashAtlasGeometry, variantClips } from '../entities/playerRigAssets.ts';
import { isLeakRetained } from '../core/leakWatch.js';

describe('playerRigAssets', (): void => {
  it('caches renamed variant clips once per variant', (): void => {
    const track = new THREE.VectorKeyframeTrack('scout.position', [0], [0, 0, 0]);
    const raw = new THREE.AnimationClip('idle', 1, [track]);

    const first = variantClips('vitest_rig', [raw], true);
    const second = variantClips('vitest_rig', [raw], true);

    expect(first[0]).not.toBe(raw);
    expect(first[0]!.tracks[0]!.name).toBe('vitest_rig.position');
    expect(second).toBe(first);
    expect(getVariantClips('vitest_rig')).toBe(first);
  });

  it('stores atlas geometry by variant as identity-marked cache ownership', (): void => {
    const geo = new THREE.BufferGeometry();
    stashAtlasGeometry('vitest_atlas', geo);
    expect(getAtlasGeometry('vitest_atlas')).toBe(geo);
    expect(isLeakRetained(geo)).toBe(true);
    expect(isLeakRetained(geo.clone())).toBe(false);
  });
});
