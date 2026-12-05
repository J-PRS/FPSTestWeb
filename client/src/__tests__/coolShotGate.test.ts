import { describe, expect, it, vi } from 'vitest';
import { CoolShotManager, type CoolShotDeps } from '../demo/coolShots.js';

// The toast fill-bar needs layout APIs jsdom lacks - the gate under test
// doesn't care about the feed.
vi.mock('../ui/shotFeed.js', (): object => ({
  feedShot: (): void => undefined,
  feedShotPending: (): object => ({ extend: (): void => undefined, done: (): void => undefined, discard: (): void => undefined }),
}));

// Stub host: recording on, clock frozen unless the hit passes hitTime.
function host(): { deps: CoolShotDeps; mgr: CoolShotManager; pending: () => number } {
  const deps: CoolShotDeps = {
    recorder: (): never => ({ duration: 1e6 }) as never,
    isRecording: (): boolean => true,
    setStatus: (): void => undefined,
    playDemoData: (): void => undefined,
    downloadDemoFile: (): void => undefined,
    timestampStr: (): string => 't',
  };
  const mgr = new CoolShotManager(deps);
  const pending = (): number => (mgr as unknown as { pendingClips: unknown[] }).pendingClips.length;
  return { deps, mgr, pending };
}

// Hits spaced 20s apart so no chain-merge swallows them into one clip.
function hit(mgr: CoolShotManager, n: number, age: number, dist: number): void {
  mgr.onHit(age, 0.2, 5, 5, n * 20 + age, { weapon: 'w', distance: dist, score: 1 });
}

describe('coolshot dynamic gate', (): void => {
  it('warmup hits all pass - no honest bar yet', (): void => {
    const { mgr, pending } = host();
    for (let i = 0; i < 8; i += 1) {hit(mgr, i, 0.5, 20);}
    expect(pending()).toBe(8);
  });

  it('post-warmup a median hit is rejected, an above-median hit passes', (): void => {
    const { mgr, pending } = host();
    for (let i = 0; i < 8; i += 1) {hit(mgr, i, 0.5, 20);}
    const base = pending();
    hit(mgr, 9, 0.5, 20);  // exactly median in both - not above either
    expect(pending()).toBe(base);
    hit(mgr, 10, 1.2, 20); // above median airtime
    expect(pending()).toBe(base + 1);
  });

  it('distance alone can qualify a short-airtime hit', (): void => {
    const { mgr, pending } = host();
    for (let i = 0; i < 8; i += 1) {hit(mgr, i, 1, 20);}
    const base = pending();
    hit(mgr, 9, 0.5, 20);  // below median air, median dist - rejected
    expect(pending()).toBe(base);
    hit(mgr, 10, 0.5, 80); // below median air but way past median dist
    expect(pending()).toBe(base + 1);
  });

  it('clearPending re-baselines the gate for a new session', (): void => {
    const { mgr, pending } = host();
    for (let i = 0; i < 8; i += 1) {hit(mgr, i, 3, 200);}
    const base = pending();
    hit(mgr, 9, 0.5, 20); // mediocre vs the hot session - rejected
    expect(pending()).toBe(base);
    mgr.clearPending();
    // Fresh session: warmup passes everything again, even a weak hit.
    hit(mgr, 10, 0.5, 20);
    expect(pending()).toBe(1);
  });
});
