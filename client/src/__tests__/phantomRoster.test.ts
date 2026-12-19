import { describe, it, expect, vi, afterEach } from 'vitest';
import { sweepPhantomRosterEntries } from '../game/remotes.js';

// Phantom roster entries: a respawn/join edge that outlives its member
// (playerLeft lost, reseat journal replay) mints a row no server record
// ever refreshes again. The entity it spawns ticks forever at its last
// position - the floating overhead rings with no player beneath. Live
// entries always refresh posAt (moving: position records; static: the
// sub-second heal-fulls), so silence past the margin is proof of phantom.
const mkDeps = () => ({ logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() } }) as never;

const row = (posAt: number | undefined, isDead = false) => ({
  isDead, posAt, position: { x: 0, y: 0, z: 0 },
}) as never;

afterEach(() => { vi.useRealTimers(); });

describe('phantom roster sweep', () => {
  it('reaps alive entries silent past the margin', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const players = new Map([
      ['phantom', row(1_000_000 - 10_000)],
      ['live', row(1_000_000 - 500)],
    ]);
    sweepPhantomRosterEntries(mkDeps(), players as never);
    expect(players.has('phantom')).toBe(false);
    expect(players.has('live')).toBe(true);
  });

  it('spares dead rows and undefined posAt (corpses suppress records; gameState rows carry no posAt)', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const players = new Map([
      ['corpse', row(1_000_000 - 60_000, true)],
      ['reseated', row(undefined)],
    ]);
    sweepPhantomRosterEntries(mkDeps(), players as never);
    expect(players.has('corpse')).toBe(true);
    expect(players.has('reseated')).toBe(true);
  });

  it('scans at most once per 60 calls', () => {
    vi.useFakeTimers();
    vi.setSystemTime(2_000_000);
    const players = new Map([['p', row(1_900_000)]]);
    sweepPhantomRosterEntries(mkDeps(), players as never); // consumes the fresh scan slot
    const before = players.size;
    sweepPhantomRosterEntries(mkDeps(), players as never);
    expect(players.size).toBe(before); // cadence gate, not re-scanned
  });
});

// Witness-continuity pins (peerheal conviction): a grace-parked or
// veil-held seat is intentionally silent on the wire, and the server
// declares that silence with the stale bit. The sweep must not read
// declared silence as abandonment - that was the witness roster vanish.
// The scan cadence gate is module state shared across tests - 61 calls
// guarantee one real scan no matter what ran before.
const sweepOnce = (players: Map<string, never>) => {
  for (let i = 0; i < 61; i += 1) {sweepPhantomRosterEntries(mkDeps(), players as never);}
};
describe('stale-declared rows (server-owned silence)', () => {
  it('spares stale rows far past the plain phantom margin', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const staleRow = { ...row(1_000_000 - 30_000), stale: true } as never;
    const players = new Map([['parked', staleRow]]);
    sweepOnce(players as never);
    expect(players.has('parked')).toBe(true);
  });

  it('still bounds stale rows past the reclaim grace leash (lost playerLeft cannot ghost forever)', () => {
    vi.useFakeTimers();
    vi.setSystemTime(2_000_000);
    const staleRow = { ...row(2_000_000 - 71_000), stale: true } as never;
    const players = new Map([['abandoned', staleRow]]);
    sweepOnce(players as never);
    expect(players.has('abandoned')).toBe(false);
  });

  it('undeclared silence still reaps at the plain margin (phantom target preserved)', () => {
    vi.useFakeTimers();
    vi.setSystemTime(3_000_000);
    const players = new Map([
      ['phantom', row(3_000_000 - 5000)],
      ['parked', { ...row(3_000_000 - 5000), stale: true } as never],
    ]);
    sweepOnce(players as never);
    expect(players.has('phantom')).toBe(false);
    expect(players.has('parked')).toBe(true);
  });
});
