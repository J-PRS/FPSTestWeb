// Regression: the stall watchdog's outer reconnect kills in-flight dials,
// but a killed dial's underlying lane can still complete seconds later
// (worker spawn + QUIC handshake outliving the manager's patience). Before
// the generation guard its callbacks adopted the zombie as THE session
// while the replacement lane was also live: two parallel lanes feeding one
// seq space, duplicate joins fighting for the seat, session rejections,
// ghost players (the 2026-12-18 connect storm: Connected x2, session
// rejected x2, three identities in 10s).
import { describe, it, expect, vi, afterEach } from 'vitest';
import { NetworkManager } from '../networking/NetworkManager.js';

/* oxlint-disable typescript/no-explicit-any -- driving private lifecycle for a regression test */

type Cfg = {
  onConnect?: () => void;
  onDisconnect?: (code?: number, reason?: string) => void;
  onMessage?: (data: string, at?: number) => void;
};

function mkLane() {
  const lane = {
    cfg: undefined as unknown as Cfg,
    tier: 'ws',
    ownsPing: false,
    probe: { lastRxAt: 0 },
    open: false,
    connect: vi.fn(),
    disconnect: vi.fn((): void => { lane.open = false; }),
    connected: (): boolean => lane.open,
    send: vi.fn((): boolean => lane.open),
  };
  return lane;
}

describe('connect generation guard', (): void => {
  afterEach((): void => { vi.useRealTimers(); });

  it('a superseded dial that still opens is closed, never adopted', (): void => {
    vi.useFakeTimers();
    const lanes: ReturnType<typeof mkLane>[] = [];
    const factory = (cfg: Cfg): unknown => {
      const lane = mkLane();
      lane.cfg = cfg;
      lanes.push(lane);
      return lane;
    };

    const nm = new NetworkManager();
    nm.setPlayerId('tester-local');
    void nm.connect('ws://x', factory as never).catch((): void => { return; });

    // Watchdog kills the stalled first dial and dials a replacement.
    vi.advanceTimersByTime(11_000);
    expect(lanes.length).toBe(2);

    // The zombie handshake completes late - it must close itself and
    // must NOT flip the manager's connected state or send anything.
    lanes[0]!.open = true;
    lanes[0]!.cfg.onConnect!();
    expect(lanes[0]!.disconnect).toHaveBeenCalled();
    expect((nm as any).connected).toBe(false);

    // The replacement lane connects normally and IS adopted.
    lanes[1]!.open = true;
    lanes[1]!.cfg.onConnect!();
    expect((nm as any).connected).toBe(true);
    nm.disconnect();
  });

  it('stale-lane traffic never reaches the wire pump', (): void => {
    vi.useFakeTimers();
    const lanes: ReturnType<typeof mkLane>[] = [];
    const factory = (cfg: Cfg): unknown => {
      const lane = mkLane();
      lane.cfg = cfg;
      lanes.push(lane);
      return lane;
    };

    const nm = new NetworkManager();
    nm.setPlayerId('tester-local');
    void nm.connect('ws://x', factory as never).catch((): void => { return; });
    vi.advanceTimersByTime(11_000);
    expect(lanes.length).toBe(2);

    // Both lanes open - zombie first, then the replacement.
    lanes[0]!.open = true;
    lanes[0]!.cfg.onConnect!();
    lanes[1]!.open = true;
    lanes[1]!.cfg.onConnect!();

    const seen: unknown[] = [];
    vi.spyOn((nm as any).wireIn, 'message').mockImplementation((d: unknown): void => { seen.push(d); });
    lanes[0]!.cfg.onMessage?.('{"type":"ping","timestamp":1}');
    expect(seen.length).toBe(0); // zombie lane traffic dropped
    lanes[1]!.cfg.onMessage?.('{"type":"ping","timestamp":1}');
    expect(seen.length).toBe(1); // live lane traffic flows
    nm.disconnect();
  });

  it('a stale lane disconnect is not a session drop', (): void => {
    vi.useFakeTimers();
    const lanes: ReturnType<typeof mkLane>[] = [];
    const factory = (cfg: Cfg): unknown => {
      const lane = mkLane();
      lane.cfg = cfg;
      lanes.push(lane);
      return lane;
    };

    const nm = new NetworkManager();
    nm.setPlayerId('tester-local');
    void nm.connect('ws://x', factory as never).catch((): void => { return; });
    vi.advanceTimersByTime(11_000);

    lanes[1]!.open = true;
    lanes[1]!.cfg.onConnect!();
    expect((nm as any).connected).toBe(true);

    // The zombie lane's close must not tear down the live session's
    // connected flag - pre-guard this was the phantom-close flap.
    lanes[0]!.cfg.onDisconnect?.(1001, 'stale');
    expect((nm as any).connected).toBe(true);
    nm.disconnect();
  });
});
