import { describe, expect, it } from 'vitest';
import { wtBadCause } from '../networking/tiers.js';

describe('wt lane quality policy', (): void => {
  it('ignores ordinary datagram loss and normal RTT', (): void => {
    expect(wtBadCause(4, 50)).toBeNull();
  });

  it('convicts sustained-loss level evidence', (): void => {
    expect(wtBadCause(10, 50)).toContain('tick loss');
  });

  it('convicts a starving reliable lane even without counted holes', (): void => {
    expect(wtBadCause(0, 500)).toContain('srvPing');
  });
});
