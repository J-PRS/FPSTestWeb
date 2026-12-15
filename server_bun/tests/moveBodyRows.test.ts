import { describe, expect, it } from 'bun:test';

import { resolveMapSpec } from '../../shared/mapSpec.ts';
import { Room } from '../src/Room.ts';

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
});
