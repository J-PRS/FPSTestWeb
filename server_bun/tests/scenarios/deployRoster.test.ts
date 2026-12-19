import { describe, it, expect } from 'bun:test';
import { mkRoom, pin, firstPlayer } from './harness.ts';

// The deploy worldState replay rides resync + the snapshot heal. As
// per-row deploySpawn edges it could only ADD replicas - a client that
// missed a deployGone (reconnect blackout, alt-tab) kept the stranded
// replica forever and the deploy hash lane warned across every check
// (live evidence 2026-12-18: #54/#55 stranded, persistent across 12
// checks, 5 objReq heals unable to converge). The replay is now ONE
// membership-complete deployRoster frame, same shape as pickupRoster,
// so the client reconcile can reap what the server no longer lists.
describe('scenario: deploy roster replay', () => {
  it('worldState emits one deployRoster frame carrying full rows', () => {
    const room = mkRoom({}, 'dm');
    const deploySim = room.sims.find((s) => s.name === 'deploy');
    expect(deploySim, 'dm must register the deploy sim').toBeDefined();
    const frames = deploySim!.worldState!();
    expect(frames.length).toBe(1);
    expect(frames[0]!.type).toBe('deployRoster');
    const {rows} = (frames[0] as { rows: { id: number; owner: string; kind: string; pos: unknown; hp?: number }[] });
    expect(Array.isArray(rows)).toBe(true);
    // Rows carry the reconcile fields the client hash lane compares -
    // dropping hp/owner/kind would reseat hollow replicas.
    for (const r of rows) {
      expect(typeof r.id).toBe('number');
      expect(typeof r.owner).toBe('string');
      expect(typeof r.kind).toBe('string');
      expect(r.pos).toBeDefined();
    }
    // And the rows are exactly the sim's own snapshot - membership-
    // complete, or the client-side reap would cull live gear.
    expect(rows.length).toBe(room.deployables.snapshot().length);
  });

  it('a planted deployable appears in the roster rows', () => {
    const room = mkRoom({ bots: 1 }, 'dm');
    const p = firstPlayer(room);
    pin(room, p.id, { x: 0, y: 31, z: 0 });
    const before = room.deployables.snapshot().length;
    // Plant through the same path a claim takes; the roster must list it
    // or a rejoined client never sees the gear.
    room.deployables.handleDeploy(p.id, 'mine', { x: 5, y: 31, z: 5 });
    const rows = room.deployables.snapshot();
    expect(rows.length).toBe(before + 1);
    const mine = rows.find((r) => r.owner === p.id);
    expect(mine).toBeDefined();
    expect(mine!.kind).toBe('mine');
  });
});
