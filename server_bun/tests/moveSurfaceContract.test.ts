import { describe, it, expect } from 'bun:test';
import { hmSurface, type Heightfield } from '../../shared/heightfield.ts';
import { VoxelMoveSurface, type VoxelGrid } from '../../shared/voxSurface.ts';
import type { MoveSurface, MoveState } from '../../shared/movement.ts';

// The move-surface CONTRACT - one behavioral suite every implementation must
// pass. Born from the voxel pilot: an abstraction with one implementation is
// a hope, not an interface. Heightfield and voxel surfaces both answer here,
// so a third (whatever it is) inherits the proof instead of the assumptions.

// zero-filled byte field = flat plane at height 0 (same fixture style as
// fieldSurface.test.ts - the byte→height scaling is hmParseBin's business)
function flatField(): Heightfield {
  const size = 64;
  return { size, data: new Uint8Array(size * size), stride: 1 } as unknown as Heightfield;
}

/** voxel lattice with a flat floor at wy=30 and a solid cube block */
function flatVoxels(): VoxelGrid {
  const nx = 32, ny = 24, nz = 32, cell = 2;
  const sdf = new Float32Array(nx * ny * nz);
  for (let z = 0; z < nz; z += 1) {
    for (let y = 0; y < ny; y += 1) {
      for (let x = 0; x < nx; x += 1) {
        const wy = y * cell;
        sdf[x + nx * (y + ny * z)] = wy - 30; // negative below 30 = solid
      }
    }
  }
  return { sdf, nx, ny, nz, cell, ox: 0, oy: 0, oz: 0 };
}

function contract(name: string, make: () => { surf: MoveSurface; groundY: number }): void {
  describe(`contract: ${name}`, () => {
    it('ground height is finite and correct on open flat ground', () => {
      const { surf, groundY } = make();
      const h = surf.getHeight(20, 20);
      expect(Number.isFinite(h)).toBe(true);
      expect(Math.abs(h - groundY)).toBeLessThan(1.5);
    });
    it('repeated queries are bit-identical - determinism is the netcode', () => {
      const { surf } = make();
      const a = surf.getHeight(23.7, 11.2, 100);
      const b = surf.getHeight(23.7, 11.2, 100);
      expect(a).toBe(b);
    });
    it('maxTop bounds the floor answer - nothing above reach counts', () => {
      const { surf, groundY } = make();
      const below = surf.getHeight(20, 20, groundY - 5);
      expect(below).toBeLessThanOrEqual(groundY);
    });
    it('normals are unit-length and up-facing on open flat ground', () => {
      const { surf } = make();
      const out = { x: 0, y: 0, z: 0 };
      surf.getNormal(20, 20, out);
      const len = Math.hypot(out.x, out.y, out.z);
      expect(len).toBeGreaterThan(0.9);
      expect(len).toBeLessThan(1.1);
      expect(out.y).toBeGreaterThan(0.9);
    });
    it('resolveBody leaves a penetrating body outside solid (or is absent)', () => {
      const { surf, groundY } = make();
      if (!surf.resolveBody) {return;} // plain heightfield: no solid layer
      const s: MoveState = {
        pos: { x: 20, y: groundY + 1.0, z: 20 }, // eye barely above floor: feet inside
        vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, onGround: false,
      };
      surf.resolveBody(s, 1.8);
      // after resolution the feet must be at or above the surface
      expect(s.pos.y - 1.8).toBeGreaterThanOrEqual(groundY - 0.5);
    });
  });
}

contract('heightfield', () => ({ surf: hmSurface(flatField()), groundY: 0 }));
contract('voxel', () => ({ surf: new VoxelMoveSurface(flatVoxels()), groundY: 30 }));
