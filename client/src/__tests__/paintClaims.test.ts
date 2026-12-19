import { describe, it, expect, vi } from 'vitest';
import { NetworkManager } from '../networking/NetworkManager.js';

type TestNm = Pick<NetworkManager, 'sendPosition'> & {
  isConnected(): boolean;
  sendBinary(data: Uint8Array): void;
  sendSideChannels(now: number): void;
  sweepLedgers(now: number): void;
  ws?: { sendReliableBinary?(data: Uint8Array): boolean; connected(): boolean };
};

const stillArgs = (): [
  { x: number; y: number; z: number },
  { yaw: number; pitch: number },
  { x: number; y: number; z: number },
] => [{ x: 1, y: 2, z: 3 }, { yaw: 0, pitch: 0 }, { x: 0, y: 0, z: 0 }];

describe('painted-hit claim uplink', (): void => {
  it('uses the 20Hz evidence lane and marks only actual sends', (): void => {
    vi.useFakeTimers();
    try {
      const nm = new NetworkManager() as unknown as TestNm;
      let sent = 0;
      nm.isConnected = (): boolean => true;
      nm.sendBinary = (): void => { sent += 1; };
      nm.sendSideChannels = (): void => { return; };
      nm.sweepLedgers = (): void => { return; };
      const [pos, rot, vel] = stillArgs();
      const aim = { wid: 2, x: 4, y: 5, z: 6, shot: 'pull-1', d: 1 };

      expect(nm.sendPosition(pos, rot, vel)).toBe(true);
      vi.advanceTimersByTime(16);
      expect(nm.sendPosition(pos, rot, vel)).toBe(false); // parked heartbeat remains throttled
      vi.advanceTimersByTime(34);
      const claim = { sent: 0 };
      expect(nm.sendPosition(pos, rot, vel, aim, claim)).toBe(true);
      expect(claim.sent).toBe(1);
      const nextClaim = { sent: 0 };
      vi.advanceTimersByTime(16);
      expect(nm.sendPosition(pos, rot, vel, aim, nextClaim)).toBe(false);
      expect(nextClaim.sent).toBe(0); // throttled consideration is not a send
      vi.advanceTimersByTime(34);
      expect(nm.sendPosition(pos, rot, vel, aim, nextClaim)).toBe(true);
      expect(nextClaim.sent).toBe(1);
      expect(sent).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('dual-paths every transmission of exact paint evidence onto the reliable lane', (): void => {
    vi.useFakeTimers();
    try {
      const nm = new NetworkManager() as unknown as TestNm;
      let unreliable = 0;
      let reliable = 0;
      nm.isConnected = (): boolean => true;
      nm.sendBinary = (): void => { unreliable += 1; };
      nm.sendSideChannels = (): void => { return; };
      nm.sweepLedgers = (): void => { return; };
      nm.ws = { connected: (): boolean => true, sendReliableBinary: (): boolean => { reliable += 1; return true; } };
      const [pos, rot, vel] = stillArgs();
      const aim = { wid: 2, x: 4, y: 5, z: 6, shot: 'pull-1', d: 1 };
      const claim = { sent: 0 };
      expect(nm.sendPosition(pos, rot, vel, aim, claim)).toBe(true);
      expect(unreliable).toBe(1);
      expect(reliable).toBe(1);
      vi.advanceTimersByTime(50);
      expect(nm.sendPosition(pos, rot, vel, aim, claim)).toBe(true);
      expect(unreliable).toBe(2);
      expect(reliable).toBe(2); // every redundant report keeps ordered delivery
    } finally {
      vi.useRealTimers();
    }
  });
});
