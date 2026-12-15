/* oxlint-disable typescript/no-explicit-any -- test pokes watchdog internals deliberately */
import { describe, it, expect, vi } from 'vitest';
import { NetworkManager } from '../networking/NetworkManager.js';

// The 2026-12-15 field pattern: a flapping wt lane lets occasional stale
// traffic through while the server starves. Position acks resetting the
// quiet-nudge counter meant the lane-rebuild escalation never reached 3
// (permanent "nudge 1" in logs). Proof of life is input consumption
// ADVANCING - anything less is noise.

function mkStalled(): any {
  const nm = new NetworkManager() as any;
  nm.connected = true;
  nm.ws = { connected: (): boolean => true, disconnect: (): void => {} }; // isConnected() reads the transport too
  nm.lastBinaryTxAt = Date.now() - 10_000; // quiet branch (silent > 2.5s)
  nm.lastUrl = 'ws://test';
  nm.connect = vi.fn().mockResolvedValue(undefined);
  return nm;
}

describe('uplink stall watchdog', () => {
  it('stale position acks do NOT reset the quiet-nudge counter', () => {
    const nm = mkStalled();
    nm.onUplinkStall();
    nm.onUplinkStall();
    expect(nm.stallQuietNudges).toBe(2);
    nm.ackPositionSeq(42); // flap noise - must not heal suspicion
    expect(nm.stallQuietNudges).toBe(2);
  });

  it('advancing input consumption DOES reset the counter - proof of life', () => {
    const nm = mkStalled();
    nm.onUplinkStall();
    nm.onUplinkStall();
    expect(nm.stallQuietNudges).toBe(2);
    nm.ackInputs(7);
    expect(nm.stallQuietNudges).toBe(0);
  });

  it('a repeated/non-advancing inputAck is not proof of life', () => {
    const nm = mkStalled();
    nm.ackInputs(7); // establish high-watermark
    nm.onUplinkStall();
    nm.onUplinkStall();
    expect(nm.stallQuietNudges).toBe(2);
    nm.ackInputs(7); // same seq again - re-emission, not consumption
    expect(nm.stallQuietNudges).toBe(2);
  });

  it('flapping lane: third nudge rebuilds even with position acks interleaved', () => {
    const nm = mkStalled();
    nm.onUplinkStall();
    nm.ackPositionSeq(1);
    nm.onUplinkStall();
    nm.ackPositionSeq(2);
    nm.onUplinkStall();
    expect(nm.connect).toHaveBeenCalled();
  });
});
