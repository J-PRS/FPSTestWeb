import { afterEach, describe, expect, it, vi } from 'vitest';
import { benchTier, unbenchTiers } from '../networking/tiers.js';

describe('wt tier bench escalation', (): void => {
  afterEach((): void => { vi.useRealTimers(); unbenchTiers(); });

  it('keeps the first failure bench long but doubles repeated flaps', (): void => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    expect(benchTier('wt', 120_000) - 10_000).toBe(120_000);
    expect(benchTier('wt', 120_000) - 10_000).toBe(240_000);
    expect(benchTier('wt', 120_000) - 10_000).toBe(240_000);
  });
});
