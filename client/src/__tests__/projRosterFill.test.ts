import { describe, it, expect, vi } from 'vitest';
import { wireProjRoster } from '../game/net/projRoster.js';
import type { NetCtx } from '../game/net/ctx.js';

// projRoster spawn-back: the heartbeat diff must fill-request exactly the
// roster-live shells with no replica anywhere client-side (remote map or
// own-shell registry), never spam re-asks inside the cooldown, and keep
// the teardown half intact. This is the close of the invisible-shell
// replication gap - a regression here re-opens shells the server holds
// live never rendering.

function mk(ownIds: string[] = []): {
  ctx: NetCtx;
  remote: Map<string, never>;
  sent: string[][];
  killed: string[];
  fireRoster: (ids: string[]) => void;
} {
  const remote = new Map();
  const sent: string[][] = [];
  const killed: string[] = [];
  let handler: ((ids: string[]) => void) | undefined;
  const networkManager = {
    sendProjRosterReq: vi.fn((ids: string[]): void => { sent.push(ids); }),
  };
  Object.defineProperty(networkManager, 'onProjRoster', {
    set(h: (ids: string[]) => void): void { handler = h; },
    get(): undefined { return undefined; },
  });
  const ctx = {
    deps: {
      world: {
        projectileRegistry: { byId: new Map(ownIds.map((id) => [id, {}])) },
      },
    },
    networkManager,
  } as unknown as NetCtx;
  const kill = (_deps: unknown, replica: { dead?: boolean } | undefined): void => {
    if (replica) {killed.push('k');}
  };
  wireProjRoster(ctx, remote, kill as never);
  return {
    ctx, remote: remote as never, sent, killed,
    fireRoster: (ids: string[]): void => { handler?.(ids); },
  };
}

describe('projRoster spawn-back fill', (): void => {
  it('requests roster-live shells that have no replica anywhere', (): void => {
    const h = mk();
    h.fireRoster(['sp-1', 'sp-2']);
    expect(h.sent).toEqual([['sp-1', 'sp-2']]);
  });

  it('never requests shells present in the remote map or the own registry', (): void => {
    const h = mk(['sp-own']);
    h.remote.set('sp-1', { dead: false } as never);
    h.fireRoster(['sp-1', 'sp-own', 'sp-2']);
    expect(h.sent).toEqual([['sp-2']]);
  });

  it('suppresses re-asks inside the cooldown and re-asks after it', (): void => {
    const h = mk();
    h.fireRoster(['sp-1']);
    h.fireRoster(['sp-1']); // heartbeat 2s later, fill answer not materialized yet
    expect(h.sent.length).toBe(1);
    vi.spyOn(performance, 'now').mockReturnValue(performance.timeOrigin + 99_999);
    h.fireRoster(['sp-1']);
    expect(h.sent.length).toBe(2);
    vi.restoreAllMocks();
  });

  it('stops requesting once the fill answer built the replica', (): void => {
    const h = mk();
    h.fireRoster(['sp-1']);
    h.remote.set('sp-1', { dead: false } as never); // fill landed
    vi.spyOn(performance, 'now').mockReturnValue(performance.timeOrigin + 99_999);
    h.fireRoster(['sp-1']);
    expect(h.sent.length).toBe(1);
    vi.restoreAllMocks();
  });

  it('teardown half intact: absent from two consecutive rosters kills the replica', (): void => {
    const h = mk();
    h.remote.set('sp-9', { dead: false } as never);
    h.fireRoster([]); // first absence - grace covers the spawn-in-transit race
    h.fireRoster([]);
    expect(h.killed.length).toBe(1);
  });

  it('dead purge-disposed entries drop without a kill call', (): void => {
    const h = mk();
    h.remote.set('sp-9', { dead: true } as never);
    h.fireRoster([]);
    h.fireRoster([]);
    expect(h.killed.length).toBe(0);
    expect(h.remote.has('sp-9')).toBe(false);
  });

  it('caps one request at 32 ids', (): void => {
    const h = mk();
    const ids = Array.from({ length: 40 }, (_, i) => `sp-${i}`);
    h.fireRoster(ids);
    expect(h.sent[0]!.length).toBe(32);
  });
});
