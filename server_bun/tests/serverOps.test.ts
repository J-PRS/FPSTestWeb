import { expect, test } from 'bun:test';
import { clientStatsRollup } from '../src/serverOps.ts';
import type { PlayerState } from '../src/types.ts';
import { wallMs } from '../src/wallClock.ts';

function reporter(transport: 'wt' | 'ws', now: number, rows: { age: number; ping: number; loss: number; gap: number; starveMs?: number }[]): PlayerState {
  const last = rows.length > 0 ? rows[rows.length - 1]! : { ping: 0, loss: 0, gap: 0, starveMs: 0 };
  return {
    transport,
    clientStats: {
      fps: 0, jsMs: 0, ping: last.ping, loss: last.loss, jitter: 0,
      gap: last.gap, starveMs: last.starveMs ?? 0,
      at: wallMs(now),
      hist: rows.map((r) => ({ at: wallMs(now - r.age), ping: r.ping, loss: r.loss, gap: r.gap, starveMs: r.starveMs ?? 0 })),
    },
  } as PlayerState;
}

test('clientStats rollup preserves 90s spike history per transport', () => {
  const now = 1_000_000;
  const players = [
    reporter('wt', now, [
      { age: 100_000, ping: 900, loss: 99, gap: 99 },
      { age: 10_000, ping: 700, loss: 30, gap: 12, starveMs: 500 },
    ]),
    reporter('ws', now, [{ age: 10_000, ping: 710, loss: 0, gap: 2 }]),
  ];
  const roll = clientStatsRollup(players, wallMs(now));
  expect(roll).toBeDefined();
  const r = roll!;
  expect(r.histN).toBe(2);
  expect(r.histLossMax).toBe(30);
  expect(r.histPingMax).toBe(710);
  expect(r.histGapMax).toBe(12);
  expect(r.histStarveMsMax).toBe(500);
  expect(r.histWtLossMax).toBe(30);
  expect(r.histWsLossMax).toBe(0);
  expect(r.histWtGapMax).toBe(12);
  expect(r.histWsGapMax).toBe(2);
  expect(r.splitBuckets).toBe(1);
  expect(r.splitBothBad).toBe(1);
  expect(r.splitWtOnlyBad).toBe(0);
  expect(r.splitWorstWtLoss).toBe(30);
  expect(r.splitWorstWsLoss).toBe(0);
  expect(r.splitWorstAgeS).toBe(10);
});

test('clientStats rollup is absent without any reports', () => {
  expect(clientStatsRollup([], wallMs(1))).toBeUndefined();
});
