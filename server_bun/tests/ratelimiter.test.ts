import { wallMs } from '../src/wallClock.ts';
import { describe, it, expect } from 'bun:test';
import { RateLimiter } from '../src/RateLimiter.ts';
import { WIRE_DEFAULT_LIMIT } from '../src/wire.ts';

// The limiter windows on ARRIVAL time, not drain time - a stalled-tick
// backlog would otherwise count one burst and eat legit reports. Pin the
// window rollover, the shared default bucket, and player teardown.

describe('RateLimiter', () => {
  const t0 = 1_000_000;

  it('chat runs T2 flood control: 4/5s trips a 10s mute', () => {
    const rl = new RateLimiter();
    // 'chat' limit: 4 per 5000ms → muteMs 10_000
    for (let i = 0; i < 4; i++) expect(rl.check('p', 'chat', wallMs(t0 + i))).toBe('ok');
    expect(rl.check('p', 'chat', wallMs(t0 + 4))).toBe('tripped');
    // Muted - not just over-count: the whole 10s window drops.
    expect(rl.check('p', 'chat', wallMs(t0 + 6_000))).toBe('muted');
    expect(rl.check('p', 'chat', wallMs(t0 + 10_003))).toBe('muted'); // armed at t0+4 → until t0+10004
    expect(rl.check('p', 'chat', wallMs(t0 + 10_004))).toBe('ok'); // mute lapsed
  });

  it('arrival time, not check time, owns the window - a late-drained backlog windows correctly', () => {
    const rl = new RateLimiter();
    // 30 inputMove reports that arrived across 2s, drained at once
    for (let i = 0; i < 20; i++) expect(rl.check('p', 'inputMove', wallMs(t0 + i * 50))).toBe('ok');
    // the reports sit in windows by their `at` stamps, not "now"
    expect(rl.check('p', 'inputMove', wallMs(t0 + 999))).toBe('ok');
  });

  it('unlisted types share the default bucket, not a free lane', () => {
    const rl = new RateLimiter();
    // 'ping' has no explicit limit → default 120/s, shared across types
    for (let i = 0; i < WIRE_DEFAULT_LIMIT.maxCount; i++) rl.check('p', 'ping', wallMs(t0));
    expect(rl.check('p', 'ping', wallMs(t0))).toBe('drop');
    expect(rl.check('p', 'clientStats', wallMs(t0))).toBe('drop'); // same bucket
  });

  it('limits are per-player - one flooder cannot starve a neighbor', () => {
    const rl = new RateLimiter();
    for (let i = 0; i < 4; i++) rl.check('flooder', 'chat', wallMs(t0));
    expect(rl.check('flooder', 'chat', wallMs(t0))).toBe('tripped');
    expect(rl.check('honest', 'chat', wallMs(t0))).toBe('ok');
  });

  it('removePlayer clears all buckets - a rejoin starts fresh', () => {
    const rl = new RateLimiter();
    for (let i = 0; i < 5; i++) rl.check('p', 'chat', wallMs(t0));
    expect(rl.check('p', 'chat', wallMs(t0))).toBe('muted');
    rl.removePlayer('p');
    expect(rl.check('p', 'chat', wallMs(t0))).toBe('ok');
  });

  it('honest 20Hz position traffic under WAN jitter never trips - clumps are transit noise, not flood', () => {
    const rl = new RateLimiter();
    // 10 simulated minutes of a 20Hz stream, each frame delayed uniform
    // [0, 300]ms - the harsh-WAN soak shape. Jitter redistributes
    // arrivals but the sustained rate stays 20/s, so nothing may drop.
    let seed = 42;
    const rnd = (): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    const arrivals: number[] = [];
    for (let i = 0; i < 12000; i += 1) {arrivals.push(i * 50 + rnd() * 300);}
    arrivals.sort((a, b) => a - b);
    let drops = 0;
    for (const a of arrivals) {
      if (rl.check('p', 'position', wallMs(t0 + a)) !== 'ok') {drops += 1;}
    }
    expect(drops).toBe(0);
  });

  it('a sustained flood still caps - bursts are free, abuse is not', () => {
    const rl = new RateLimiter();
    // 40/s sustained is double the honest rate: after the initial
    // bucket drains, most messages must drop.
    let drops = 0;
    for (let i = 0; i < 400; i += 1) {
      if (rl.check('p', 'position', wallMs(t0 + 10_000 + i * 25)) !== 'ok') {drops += 1;}
    }
    expect(drops).toBeGreaterThan(100);
  });
});
