import { describe, expect, it } from 'vitest';
import { noteRenderSpike, renderSpikes } from '../game/loopPerf.ts';

describe('noteRenderSpike', (): void => {
  it('records full cache keys for mid-match compile-stall provenance', (): void => {
    const w = window as unknown as { __renderCompileKeys?: { at: number; key: string }[] };
    w.__renderCompileKeys = [];
    renderSpikes.length = 0;
    try {
      const oldProgram = { cacheKey: 'basic,old,hull' };
      const droppedProgram = { cacheKey: 'basic,released,transient' };
      noteRenderSpike(30, {
        programs: [oldProgram, { cacheKey: 'lambert,new,rim' }],
        memory: { geometries: 0, textures: 0 },
        render: { calls: 0, triangles: 0 },
      }, new Set([oldProgram, droppedProgram]), 0, 0);

      expect(w.__renderCompileKeys?.map((row): string => row.key)).toEqual(['lambert,new,rim']);
      expect(renderSpikes[0]?.['dProg']).toBe(1);
    } finally {
      delete w.__renderCompileKeys;
      renderSpikes.length = 0;
    }
  });
});
