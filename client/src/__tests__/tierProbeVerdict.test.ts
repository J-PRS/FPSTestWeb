import { afterEach, describe, expect, it, vi } from 'vitest';
// vi.mock hoists above these imports - the mock factory only reads
// probeState at call time, so declaration order below stays honest.
import { connectGameTransport, unbenchTiers } from '../networking/tiers.js';
import { WebSocketConnection } from '../networking/WebSocketConnection.js';

// The probe/verdict split convicted by restartheal: a probe that never
// reached the server (fetch refused - server down) is NOT a WT verdict.
// It must neither cache the miss nor settle the generation on the WS
// floor - the floor's private retry loop would own the whole down-window
// and the probe would never re-run, pinning the client to WS long after
// a healthy WT tier came back.

const probeState = { unreachable: false, transport: null as unknown, calls: 0 };

vi.mock('../networking/tiersWebTransport.js', () => ({
  tryWebTransport: vi.fn(async (): Promise<unknown> => {
    probeState.calls += 1;
    return probeState.transport;
  }),
  wtProbeUnreachable: (): boolean => probeState.unreachable,
}));

const config = { url: 'ws://x/ws' } as never;

describe('wt probe verdict discrimination', (): void => {
  afterEach((): void => {
    probeState.unreachable = false;
    probeState.transport = null;
    probeState.calls = 0;
    unbenchTiers();
  });

  it('an unreachable probe throws instead of settling on the WS floor', async (): Promise<void> => {
    probeState.unreachable = true;           // fetch never completed - server down
    probeState.transport = null;
    await expect(connectGameTransport(config)).rejects.toThrow(/unreachable/);
  });

  it('an unreachable probe does not cache the miss - the next attempt probes again', async (): Promise<void> => {
    probeState.unreachable = true;
    await expect(connectGameTransport(config)).rejects.toThrow(/unreachable/);
    expect(probeState.calls).toBe(1);
    await expect(connectGameTransport(config)).rejects.toThrow(/unreachable/);
    expect(probeState.calls).toBe(2);        // not skipped by a miss cache
  });

  it('a reached-but-negative verdict settles on WS and caches the miss', async (): Promise<void> => {
    probeState.unreachable = false;          // server answered; WT genuinely absent/failed
    probeState.transport = null;
    const t = await connectGameTransport(config);
    expect(t).toBeInstanceOf(WebSocketConnection);
    expect(probeState.calls).toBe(1);
    const t2 = await connectGameTransport(config);
    expect(t2).toBeInstanceOf(WebSocketConnection);
    expect(probeState.calls).toBe(1);        // second attempt skipped the probe (cache hot)
  });

  it('a successful probe arms the WT transport', async (): Promise<void> => {
    probeState.unreachable = false;
    probeState.transport = { tier: 'wt', connect: (): void => {}, send: (): boolean => true, connected: (): boolean => true, disconnect: (): void => {} };
    const t = await connectGameTransport(config);
    expect(t.tier).toBe('wt');
  });
});
