import { describe, expect, it } from 'bun:test';
import { TickFanout } from '../src/tickRecords.ts';

type FanoutStatics = typeof TickFanout & {
  CELL_OFFSETS: Int8Array;
  CELL_SPAN: number;
  CELL: number;
  NEAR_CELL_SQ: number;
};

// Candidate-cell static pruning is a geometry proof, not a gameplay
// shortcut: for every recipient position inside the center cell, an
// omitted offset's center must always fail the engagement-circle test.
// Center distance is piecewise linear in the recipient's cell-local
// coordinates, so extrema live at these edges/center samples.
const SAMPLES = [0, 0.25, 0.5, 0.75, 0.999999];

function offsetCanPass(stat: FanoutStatics, dx: number, dz: number): boolean {
  for (const ux of SAMPLES) {
    for (const uz of SAMPLES) {
      const dxc = (dx + 0.5 - ux) * stat.CELL;
      const dzc = (dz + 0.5 - uz) * stat.CELL;
      if (dxc * dxc + dzc * dzc <= stat.NEAR_CELL_SQ) {return true;}
    }
  }
  return false;
}

describe('tick fanout candidate cell offsets', () => {
  it('omit exactly the offsets that can never enter the engagement circle', () => {
    const stat = TickFanout as unknown as FanoutStatics;
    const included = new Set<number>();
    for (let i = 0; i < stat.CELL_OFFSETS.length; i += 2) {
      const dx = stat.CELL_OFFSETS[i]!;
      const dz = stat.CELL_OFFSETS[i + 1]!;
      expect(included.has((dx + 8) * 16 + dz + 8)).toBe(false);
      included.add((dx + 8) * 16 + dz + 8);
    }

    for (let dx = -stat.CELL_SPAN; dx <= stat.CELL_SPAN; dx += 1) {
      for (let dz = -stat.CELL_SPAN; dz <= stat.CELL_SPAN; dz += 1) {
        expect(included.has((dx + 8) * 16 + dz + 8)).toBe(offsetCanPass(stat, dx, dz));
      }
    }
  });
});
