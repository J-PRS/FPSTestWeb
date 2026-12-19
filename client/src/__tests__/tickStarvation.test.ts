import { describe, expect, it, vi } from 'vitest';
import { NetworkManager } from '../networking/NetworkManager.js';

/* oxlint-disable typescript/no-explicit-any -- driving private watchdog state for a regression test */

describe('tick starvation recovery', (): void => {
  it('nacks while the tick lane is silent instead of waiting for the burst to end', async (): Promise<void> => {
    type Cfg = { onConnect?: () => void };
    let cfg: Cfg | undefined;
    let open = false;
    const sent: string[] = [];
    const transport = {
      tier: 'ws',
      ownsPing: false,
      probe: { lastRxAt: 0 },
      connect: vi.fn(),
      disconnect: vi.fn((): void => { open = false; }),
      connected: (): boolean => open,
      send: vi.fn((data: string | Uint8Array): boolean => {
        if (typeof data === 'string') {sent.push(data);}
        return open;
      }),
    };
    const intervalSpy = vi.spyOn(globalThis, 'setInterval');
    const nm = new NetworkManager();
    nm.setPlayerId('tester-local');
    const factory = (c: Cfg): unknown => { cfg = c; return transport; };
    const connecting = nm.connect('ws://x', factory as never);
    open = true;
    cfg!.onConnect!();
    await connecting;
    expect(intervalSpy.mock.calls.some((call): boolean => call[1] === 100)).toBe(true);
    intervalSpy.mockRestore();
    sent.length = 0;

    const { wireIn } = nm as any;
    wireIn.lastTickSeq = 100;
    wireIn.lastTickRxAt = Date.now();
    transport.probe.lastRxAt = Date.now();
    (nm as any).lastRxAt = Date.now();
    (nm as any).checkStall();
    expect(sent.some((s): boolean => s.includes('"type":"tickNack"'))).toBe(false);

    wireIn.lastTickRxAt = Date.now() - 500;
    (nm as any).checkStall();
    expect(sent.filter((s): boolean => s.includes('"type":"tickNack"')).length).toBe(1);
    (nm as any).checkStall();
    expect(sent.filter((s): boolean => s.includes('"type":"tickNack"')).length).toBe(1);
    nm.disconnect();
  });

  it('keeps a throttled hidden tab streaming position truth instead of going blind', async (): Promise<void> => {
    type Cfg = { onConnect?: () => void };
    let cfg: Cfg | undefined;
    let open = false;
    const binary: Uint8Array[] = [];
    const transport = {
      tier: 'ws',
      ownsPing: true,
      probe: { lastRxAt: Date.now() },
      connect: vi.fn(),
      disconnect: vi.fn((): void => { open = false; }),
      connected: (): boolean => open,
      send: vi.fn((data: string | Uint8Array): boolean => {
        if (data instanceof Uint8Array) {binary.push(data);}
        return open;
      }),
    };
    const nm = new NetworkManager();
    nm.setPlayerId('tester-local');
    const factory = (c: Cfg): unknown => { cfg = c; return transport; };
    const connecting = nm.connect('ws://x', factory as never);
    open = true;
    cfg!.onConnect!();
    await connecting;
    nm.hiddenMoveSource = () => ({
      position: { x: 1, y: 2, z: 3 },
      rotation: { yaw: 0.4, pitch: -0.2 },
      velocity: { x: 8, y: 0, z: 0 },
    });
    const desc = Object.getOwnPropertyDescriptor(document, 'hidden');
    Object.defineProperty(document, 'hidden', { configurable: true, get: (): boolean => true });
    try {
      (nm as any).checkStall();
      expect(binary.length).toBe(1);
    } finally {
      if (desc) {Object.defineProperty(document, 'hidden', desc);}
      nm.disconnect();
    }
  });
});
