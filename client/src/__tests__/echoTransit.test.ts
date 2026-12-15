import { beforeEach, describe, expect, it } from 'vitest';
import { echoTransit, exactEchoTransit } from '../game/net/trajProbe.js';

beforeEach((): void => {
  echoTransit.seconds = -1;
  echoTransit.n = 0;
});

describe('exactEchoTransit', (): void => {
  it('does not let a stale startup echo poison clean shells', (): void => {
    expect(exactEchoTransit(1.5)).toBeCloseTo(1.5);
    expect(exactEchoTransit(0.02)).toBeCloseTo(0.02);
    expect(exactEchoTransit(0.014)).toBeCloseTo(0.014);
    expect(echoTransit.seconds).toBeCloseTo(0.014);
    expect(echoTransit.n).toBe(3);
  });

  it('clamps impossible negative elapsed time without carrying it forward', (): void => {
    expect(exactEchoTransit(-0.2)).toBe(0);
    expect(exactEchoTransit(0.03)).toBeCloseTo(0.03);
  });
});
