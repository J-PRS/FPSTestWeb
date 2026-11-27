import { describe, expect, it } from 'vitest';
import { meshSurfaceNets } from '../maplab/voxels.js';
import type { VoxelGrid } from '../../../shared/voxSurface.js';

function sphereGrid(r: number, n: number, cell: number): VoxelGrid {
  const sdf = new Float32Array(n * n * n);
  const half = (n - 1) / 2;
  for (let z = 0; z < n; z += 1) {
    for (let y = 0; y < n; y += 1) {
      for (let x = 0; x < n; x += 1) {
        sdf[x + n * (y + n * z)] =
          Math.hypot((x - half) * cell, (y - half) * cell, (z - half) * cell) - r;
      }
    }
  }
  return { sdf, nx: n, ny: n, nz: n, cell, ox: -half * cell, oy: -half * cell, oz: -half * cell };
}

describe('meshSurfaceNets', () => {
  it('meshes a sphere closed around the origin with outward normals', () => {
    const m = meshSurfaceNets(sphereGrid(10, 24, 1.5));
    expect(m.verts).toBeGreaterThan(200);
    expect(m.tris).toBeGreaterThan(400);
    expect(m.indices.length % 3).toBe(0);
    // all verts near the sphere surface (within one cell of radius 10)
    let maxDev = 0;
    for (let i = 0; i < m.verts; i += 1) {
      const r = Math.hypot(m.positions[i * 3], m.positions[i * 3 + 1], m.positions[i * 3 + 2]);
      maxDev = Math.max(maxDev, Math.abs(r - 10));
    }
    expect(maxDev).toBeLessThan(2.5);
    // normals finite, unit-ish, outward (dot with position > 0)
    for (let i = 0; i < m.verts; i += 1) {
      const nx = m.normals[i * 3], ny = m.normals[i * 3 + 1], nz = m.normals[i * 3 + 2];
      expect(Number.isFinite(nx)).toBe(true);
      const len = Math.hypot(nx, ny, nz);
      expect(len).toBeGreaterThan(0.5);
      expect(len).toBeLessThan(1.5);
      const dot = nx * m.positions[i * 3] + ny * m.positions[i * 3 + 1] + nz * m.positions[i * 3 + 2];
      expect(dot).toBeGreaterThan(0);
    }
    // triangle windings agree with normals (geometric normal vs vertex normal)
    let agree = 0, total = 0;
    for (let t = 0; t < m.indices.length; t += 3) {
      const [i0, i1, i2] = [m.indices[t], m.indices[t + 1], m.indices[t + 2]];
      const ax = m.positions[i0 * 3], ay = m.positions[i0 * 3 + 1], az = m.positions[i0 * 3 + 2];
      const e1x = m.positions[i1 * 3] - ax, e1y = m.positions[i1 * 3 + 1] - ay, e1z = m.positions[i1 * 3 + 2] - az;
      const e2x = m.positions[i2 * 3] - ax, e2y = m.positions[i2 * 3 + 1] - ay, e2z = m.positions[i2 * 3 + 2] - az;
      const cx = e1y * e2z - e1z * e2y, cy = e1z * e2x - e1x * e2z, cz = e1x * e2y - e1y * e2x;
      const dot = cx * m.normals[i0 * 3] + cy * m.normals[i0 * 3 + 1] + cz * m.normals[i0 * 3 + 2];
      total += 1;
      if (dot >= 0) {agree += 1;}
    }
    expect(agree / total).toBeGreaterThan(0.95);
  });

  it('meshes a flat plane as a single-height sheet', () => {
    const n = 12, cell = 2;
    const sdf = new Float32Array(n * n * n);
    for (let z = 0; z < n; z += 1) {
      for (let y = 0; y < n; y += 1) {
        for (let x = 0; x < n; x += 1) {
          sdf[x + n * (y + n * z)] = (y - 5.5) * cell; // zero crossing at y lattice 5.5
        }
      }
    }
    const g: VoxelGrid = { sdf, nx: n, ny: n, nz: n, cell, ox: 0, oy: 0, oz: 0 };
    const m = meshSurfaceNets(g);
    expect(m.verts).toBeGreaterThan(50);
    for (let i = 0; i < m.verts; i += 1) {
      expect(Math.abs(m.positions[i * 3 + 1] - 11)).toBeLessThan(0.6);
      expect(m.normals[i * 3 + 1]).toBeGreaterThan(0.9); // up-facing
    }
  });

  it('empty solid region produces no geometry', () => {
    const sdf = new Float32Array(8 * 8 * 8).fill(5);
    const m = meshSurfaceNets({ sdf, nx: 8, ny: 8, nz: 8, cell: 1, ox: 0, oy: 0, oz: 0 });
    expect(m.verts).toBe(0);
    expect(m.tris).toBe(0);
  });
});
