import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { PlayerModel } from '../entities/PlayerModel.ts';
import { pendingHeavy } from '../game/bootWarmup.ts';

describe('PlayerModel load veil gate', (): void => {
  it('counts one hold across overlapping/reentrant loads', async (): Promise<void> => {
    const initial = pendingHeavy.n;
    const pm = new PlayerModel(new THREE.Scene(), 'scout');
    const finishes: (() => void)[] = [];
    (pm as unknown as { loadInner: () => Promise<void> }).loadInner = (): Promise<void> => new Promise((resolve): void => { finishes.push(resolve); });

    try {
      const first = pm.load();
      const second = pm.load();
      expect(pendingHeavy.n).toBe(initial + 1);
      for (const finish of finishes) {finish();}
      await Promise.all([first, second]);
    } finally {
      pm.dispose();
      expect(pendingHeavy.n).toBe(initial);
    }
  });
});
