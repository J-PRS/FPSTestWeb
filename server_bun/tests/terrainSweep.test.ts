import { describe, it, expect } from 'bun:test';
import { sweepHeightfield, sweepVoxels } from '../../shared/terrainSweep.ts';
import type { Heightfield } from '../../shared/heightfield.ts';
import type { VoxelGrid } from '../../shared/voxSurface.ts';

// Unified sweep behavior: straight-down hits at the surface height, grazing
// misses stay null, embedded starts report t=0 (voxel), determinism pinned.

const FLAT: Heightfield = { size: 64, data: new Uint8Array(64 * 64), stride: 1 } as unknown as Heightfield;

function slabVoxels(): VoxelGrid {
  // floor at wy=20 plus a solid wall box x∈[20,24] y∈[20,36] z∈[0,64]
  const nx = 24, ny = 24, nz = 24, cell = 2;
  const sdf = new Float32Array(nx * ny * nz);
  for (let z = 0; z < nz; z += 1) {
    for (let y = 0; y < ny; y += 1) {
      for (let x = 0; x < nx; x += 1) {
        const wx = x * cell, wy = y * cell;
        let s = wy - 20;
        const inWall = wx >= 20 && wx <= 24 && wy >= 20 ? -1 : 1;
        if (inWall < s) s = inWall;
        sdf[x + nx * (y + ny * z)] = s;
      }
    }
  }
  return { sdf, nx, ny, nz, cell, ox: 0, oy: 0, oz: 0 };
}

describe('sweepHeightfield', () => {
  it('straight down hits at the surface', () => {
    const hit = sweepHeightfield(FLAT, { x: 10, y: 50, z: 10 }, { x: 10, y: -10, z: 10 });
    expect(hit).not.toBeNull();
    expect(hit!.y).toBeCloseTo(0, 1);
  });
  it('horizontal above the surface misses', () => {
    expect(sweepHeightfield(FLAT, { x: 0, y: 30, z: 0 }, { x: 60, y: 30, z: 60 })).toBeNull();
  });
  it('deterministic - repeated sweeps are bit-identical', () => {
    const a = sweepHeightfield(FLAT, { x: 3.3, y: 40, z: 7.7 }, { x: 33.3, y: -20, z: 44.1 });
    const b = sweepHeightfield(FLAT, { x: 3.3, y: 40, z: 7.7 }, { x: 33.3, y: -20, z: 44.1 });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
});

describe('sweepVoxels', () => {
  it('straight down hits the floor at wy=20', () => {
    const hit = sweepVoxels(slabVoxels(), { x: 8, y: 40, z: 8 }, { x: 8, y: 0, z: 8 });
    expect(hit).not.toBeNull();
    expect(hit!.y).toBeCloseTo(20, 0);
  });
  it('horizontal into the wall hits its face near x=20', () => {
    const hit = sweepVoxels(slabVoxels(), { x: 8, y: 26, z: 8 }, { x: 40, y: 26, z: 8 });
    expect(hit).not.toBeNull();
    expect(hit!.x).toBeGreaterThan(18);
    expect(hit!.x).toBeLessThan(21);
  });
  it('open air horizontal misses', () => {
    expect(sweepVoxels(slabVoxels(), { x: 4, y: 40, z: 4 }, { x: 16, y: 40, z: 16 })).toBeNull();
  });
  it('embedded start reports t=0', () => {
    const hit = sweepVoxels(slabVoxels(), { x: 8, y: 10, z: 8 }, { x: 8, y: 40, z: 8 });
    expect(hit).not.toBeNull();
    expect(hit!.t).toBe(0);
  });
});
