import { describe, expect, it } from 'vitest';
import { microYield } from '../utils/microYield.js';

describe('microYield', (): void => {
  it('settles every concurrent waiter in post order', async (): Promise<void> => {
    const order: number[] = [];
    await Promise.all([
      microYield().then((): void => { order.push(1); }),
      microYield().then((): void => { order.push(2); }),
      microYield().then((): void => { order.push(3); }),
    ]);
    expect(order).toEqual([1, 2, 3]);
  });

  it('keeps settling across sequential slices', async (): Promise<void> => {
    for (let i = 0; i < 8; i += 1) {await microYield();}
    expect(true).toBe(true);
  });
});
