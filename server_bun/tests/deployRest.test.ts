// shared/deployRest.ts contract - the ONE rest-resolution implementation
// consumed by the server (client pod adoption is the next mirror step).
import { describe, expect, it } from 'bun:test';
import { deployRestY, PLANT_FLOAT } from '../../shared/deployRest.ts';
import type { StructureCollider } from '../../shared/ballCollide.ts';
import type { Heightfield } from '../../shared/heightfield.ts';

// Uniform flat field: byte 51 -> 51*125/255 = exactly 25m everywhere.
const flat25 = (): Heightfield => ({
  size: 8,
  data: new Uint8Array(64).fill(51),
  stride: 1,
});

const box = (cx: number, cy: number, cz: number, hx: number, hy: number, hz: number): StructureCollider => ({
  cx, cy, cz, hx, hy, hz, cos: 1, sin: 0,
});

describe('deployRestY', (): void => {
  it('a claim within the snap band keeps its own y', (): void => {
    expect(deployRestY({ x: 0, y: 26, z: 0 }, [], flat25())).toBe(26);
  });

  it('a floating claim beyond PLANT_FLOAT is pulled to support', (): void => {
    expect(deployRestY({ x: 0, y: 25 + PLANT_FLOAT + 1, z: 0 }, [], flat25())).toBe(25);
  });

  it('a buried claim is lifted to support', (): void => {
    expect(deployRestY({ x: 0, y: 25 - PLANT_FLOAT - 1, z: 0 }, [], flat25())).toBe(25);
  });

  it('a claim inside a solid lifts to the collider top', (): void => {
    // box centered y=30 hy=5 -> top at 35; claim at y=30 is inside it
    expect(deployRestY({ x: 0, y: 30, z: 0 }, [box(0, 30, 0, 4, 5, 4)], flat25())).toBe(35);
  });

  it('a claim floating above a structure plants on its top via the support ray', (): void => {
    // ray down from y=50 hits the box top at 35 before the floor at 25
    expect(deployRestY({ x: 0, y: 50, z: 0 }, [box(0, 30, 0, 4, 5, 4)], flat25())).toBe(35);
  });
});
