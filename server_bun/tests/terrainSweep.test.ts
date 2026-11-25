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
    const hit = sweepHeightfield(FLAT, 10, 50, 10, 10, -10, 10);
    expect(hit).not.toBeNull();
    expect(hit!.y).toBeCloseTo(0, 1);
  });
  it('horizontal above the surface misses', () => {
    expect(sweepHeightfield(FLAT, 0, 30, 0, 60, 30, 60)).toBeNull();
  });
  it('deterministic - repeated sweeps are bit-identical', () => {
    const a = sweepHeightfield(FLAT, 3.3, 40, 7.7, 33.3, -20, 44.1);
    const b = sweepHeightfield(FLAT, 3.3, 40, 7.7, 33.3, -20, 44.1);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
});

describe('sweepVoxels', () => {
  it('straight down hits the floor at wy=20', () => {
    const hit = sweepVoxels(slabVoxels(), 8, 40, 8, 8, 0, 8);
    expect(hit).not.toBeNull();
    expect(hit!.y).toBeCloseTo(20, 0);
  });
  it('horizontal into the wall hits its face near x=20', () => {
    const hit = sweepVoxels(slabVoxels(), 8, 26, 8, 40, 26, 8);
    expect(hit).not.toBeNull();
    expect(hit!.x).toBeGreaterThan(18);
    expect(hit!.x).toBeLessThan(21);
  });
  it('open air horizontal misses', () => {
    expect(sweepVoxels(slabVoxels(), 4, 40, 4, 16, 40, 16)).toBeNull();
  });
  it('embedded start reports t=0', () => {
    const hit = sweepVoxels(slabVoxels(), 8, 10, 8, 8, 40, 8);
    expect(hit).not.toBeNull();
    expect(hit!.t).toBe(0);
  });
});
