import { describe, expect, it } from 'bun:test';

import { resolveMapSpec } from '../../shared/mapSpec.ts';
import { Room } from '../src/Room.ts';
import { RoomMoveSim } from '../src/RoomMoveSim.ts';
import type { Heightfield } from '../../shared/heightfield.ts';

describe('moveSim body rows', () => {
  it('refreshes reusable capsule rows instead of allocating one per body per tick', () => {
    const room = new Room('bodyrows', null, '', resolveMapSpec({ mode: 'dm' }));
    try {
      room.players.addPlayer('alpha');
      room.players.addPlayer('bravo');
      const source = room.moveSim.bodySource;
      expect(source).toBeDefined();

      const first = [...source!()];
      expect(first.map((row) => row.id).toSorted()).toEqual(['alpha', 'bravo']);
      const alpha = first.find((row) => row.id === 'alpha');
      expect(alpha).toBeDefined();

      room.players.getPlayer('alpha')!.position.x = 42;
      room.players.getPlayer('bravo')!.isDead = true;
      const second = [...source!()];
      expect(second.length).toBe(1);
      expect(second[0]).toBe(alpha);
      expect(second[0]!.x).toBe(42);
    } finally {
      room.dispose();
    }
  });

  it('small rosters use the flat body scan and still resolve contact', () => {
    const flat: Heightfield = { size: 2, data: new Uint8Array(4), stride: 1 };
    const sim = new RoomMoveSim(flat);
    sim.track('alpha', { x: 0, y: 1.8, z: 0 }, 0);
    sim.track('bravo', { x: 0.5, y: 1.8, z: 0 }, 0);
    sim.bodySource = () => [
      { id: 'alpha', x: 0, y: 1.8, z: 0, h: 1.8, mass: 80, r: 0.8, vx: 0, vz: 0 },
      { id: 'bravo', x: 0.5, y: 1.8, z: 0, h: 1.8, mass: 80, r: 0.8, vx: 0, vz: 0 },
    ];

    sim.tick(0.05);

    const { shadows } = sim as unknown as { shadows: Map<string, { sim: { bodiesNear?: unknown; state: { pos: { x: number } } } }> };
    expect(shadows.get('alpha')!.sim.bodiesNear).toBeUndefined();
    const { x: ax } = shadows.get('alpha')!.sim.state.pos;
    const { x: bx } = shadows.get('bravo')!.sim.state.pos;
    const dx = Math.abs(ax - bx);
    expect(dx).toBeGreaterThan(0.5);
  });
});
