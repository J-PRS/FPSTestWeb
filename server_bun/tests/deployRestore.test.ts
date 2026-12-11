import { test, expect } from 'bun:test';
import { RoomDeployables } from '../src/RoomDeployables.ts';

const fakeRoom = { name: 't', mode: 'headhunt', broadcast: (): void => undefined, rng: (): number => 0.5 } as never;

test('restore re-seats player rows with ids intact, skips base rows, bumps counter', (): void => {
  const rd = new RoomDeployables(fakeRoom);
  // Constructor-seeded base asset survives the restore.
  rd.seedBase([{ kind: 'baseTurret', pos: { x: 0, y: 0, z: 0 }, team: 'alpha' }]);
  const baseIds = [...rd.items.keys()];
  rd.restore([
    { id: 40, owner: 'player_x', kind: 'turret', pos: { x: 1, y: 2, z: 3 }, hp: 100, armor: 5, team: 'bravo' },
    { id: 41, owner: 'base:alpha', kind: 'baseTurret', pos: { x: 9, y: 9, z: 9 }, hp: 100, armor: 0, team: 'alpha' },
  ] as never);
  const d40 = rd.items.get(40);
  expect(d40?.owner).toBe('player_x');
  expect(d40?.pos).toEqual({ x: 1, y: 2, z: 3 });
  expect(d40?.hp).toBe(100);
  // The base row must NOT overwrite/mint - id 41 stays absent (fresh base seeds keep their own low ids).
  expect(rd.items.get(41)).toBeUndefined();
  for (const id of baseIds) {expect(rd.items.has(id)).toBe(true);}
  // Counter pushed past the restored max: a fresh spawn must mint 42+.
  const minted = (rd as unknown as { nextId: number }).nextId; expect(minted).toBeGreaterThanOrEqual(41); expect(rd.items.has(minted)).toBe(false);
});
