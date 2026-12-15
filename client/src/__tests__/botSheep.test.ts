import { describe, expect, it, vi } from 'vitest';
import { SheepMeter, type SheepBody } from '../game/bots/botSheep.js';
import type { Terrain } from '../world/terrain.js';

const terrain = { getHeight: (): number => 0 } as unknown as Terrain;
const body = (playerId: string, vx = 0): SheepBody => ({
  playerId,
  pos: { x: 0, y: 0, z: 0 },
  vel: { x: vx, y: 0, z: 0 },
  sheep: 100,
  sheepShown: 100,
});

describe('SheepMeter adapter', (): void => {
  it('interleaved bodies cannot contaminate each other through the reused sample row', (): void => {
    const meter = new SheepMeter({ warn: vi.fn() });
    const parked = body('a');
    const tribesing = body('b', 40);
    meter.advance(1);
    meter.tick(parked, 1, terrain);
    meter.tick(tribesing, 1, terrain, { jetting: true });
    expect(parked.sheep).toBe(100);
    expect(tribesing.sheep).toBe(70);
  });
});
