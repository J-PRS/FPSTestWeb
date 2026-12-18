import { describe, expect, it } from 'vitest';
import { writeSolidCols } from '../game/deploySolids.js';
import type { StructureCollider } from '../../../shared/ballCollide.js';

const item = (kind: 'turret' | 'invstation' | 'medkit', x: number, dead = false) => ({
  kind,
  dead,
  pos: { x, y: 10, z: 3 },
});

describe('dynamic deployable solid rows', () => {
  it('rewrites a replaced hull in place - no dead position survives as an invisible wall', () => {
    const out: StructureCollider[] = [];
    writeSolidCols([], [item('turret', 0)], out, []);
    expect(out).toHaveLength(1);
    const row = out[0]!;
    expect(row.cx).toBe(0);

    // Same live census as the first write: one remote hull out, one in.
    // Count-only change detection used to skip this rewrite entirely.
    writeSolidCols([], [item('turret', 30)], out, []);
    expect(out).toHaveLength(1);
    expect(out[0]).toBe(row); // pooled row, no per-tick collider churn
    expect(out[0]!.cx).toBe(30);
  });

  it('the medkit is hull-only: absent from the movement lane, present for shells', () => {
    const solid: StructureCollider[] = [];
    const hull: StructureCollider[] = [];
    writeSolidCols([], [item('medkit', 5)], solid, hull);
    expect(solid).toHaveLength(0);
    expect(hull).toHaveLength(1);
    // The hull reaches past the floating charge orb - a shot at the orb
    // must detonate, not phase through to the terrain behind.
    expect(hull[0]!.cy + hull[0]!.hy).toBeGreaterThanOrEqual(11.1); // y=10 base, orb top ~= 11.15
  });

  it('drops dead/non-solid deployables and truncates stale tail rows', () => {
    const out: StructureCollider[] = [];
    writeSolidCols([item('turret', 0), item('invstation', 8)], [], out, []);
    expect(out).toHaveLength(2);
    writeSolidCols([item('turret', 0, true), item('invstation', 8)], [], out, []);
    expect(out.map((c) => c.cx)).toEqual([8]);
  });
});
