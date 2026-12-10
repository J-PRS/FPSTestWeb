/* Regression pin for the echo re-anchor splice fix: shift() must translate
 * committed samples + the commit anchor rigidly instead of clearing the
 * strip - the unconditional clear destroyed disc/bolt trails every 400ms
 * reseat (JP: "trail resets every few meters"). */
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';

import { RibbonTrail } from '../effects/RibbonTrail.js';

describe('RibbonTrail.shift - echo splice translation', (): void => {
  it('translates ring samples and the commit anchor instead of clearing', (): void => {
    const rt = RibbonTrail.acquire(new THREE.Scene(), { color: 0xFF_FF_FF, width: 0.2, life: 1 });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const inner = rt as any;
    // Seed three committed samples by hand - bypasses batch ownership.
    inner.head = 2;
    inner.count = 3;
    inner.px[0] = 0; inner.py[0] = 10; inner.pz[0] = 0;
    inner.px[1] = 1; inner.py[1] = 10; inner.pz[1] = 0;
    inner.px[2] = 2; inner.py[2] = 10; inner.pz[2] = 0;
    inner._lx = 2; inner._ly = 10; inner._lz = 0;
    rt.shift(0.5, -0.25, 1);
    expect(inner.count).toBe(3); // strip survives - no clear
    expect(inner.px[0]).toBeCloseTo(0.5);
    expect(inner.py[1]).toBeCloseTo(9.75);
    expect(inner.pz[2]).toBeCloseTo(1);
    expect(inner._lx).toBeCloseTo(2.5);
    expect(inner._lz).toBeCloseTo(1);
    rt.dispose?.();
  });
});
