import { describe, expect, it } from 'bun:test';

import { NetClient } from '../../tools/netbot/netClient.ts';

describe('netclient server clock sync', (): void => {
  it('applies the server clk feedback like the browser client', (): void => {
    const nc = new NetClient('ws://unused', 'clocktest');
    nc.pingMs = 0;
    nc.onMessage({ type: 'ping', timestamp: Date.now(), clk: 29 });
    const before = (nc.serverNowMs() ?? 0) - Date.now();
    nc.onMessage({ type: 'ping', timestamp: Date.now(), clk: 100 });
    const after = (nc.serverNowMs() ?? 0) - Date.now();
    expect(after - before).toBeGreaterThan(55);
    expect(after - before).toBeLessThan(65);
  });
});
