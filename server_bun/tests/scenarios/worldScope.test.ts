import { describe, it, expect } from 'bun:test';
import { mkRoom, step } from './harness.ts';

// world:'empty' modes (duel) must not pay for the ambient world - the
// 1v1 capacity audit measured a 2-seat room running a full CTF wildlife
// stack (encodeBallSegment alone was ~5% of a core). The creature sims
// still REGISTER (their worldState roster replay is the client-side
// replicas' only reaper - a hop ambient->duel must emit the empty
// rosters or the old room's wildlife ghosts forever); the capacity
// protection is that their tick never steps.
describe('scenario: world-scoped sims', () => {
  it('duel registers creature sims for the roster replay but never steps them', () => {
    const room = mkRoom({}, 'duel');
    const names = room.sims.map((s) => s.name);
    // balls/crawl register - the empty-roster reaper. pickups/deploy/
    // influence stay unregistered: gameState carries those inline, so
    // their join-time reconcile doesn't depend on sim replay frames.
    for (const keep of ['balls', 'crawl', 'bots', 'unbury', 'proj', 'move', 'health', 'ping']) {
      expect(names, `duel must keep '${keep}'`).toContain(keep);
    }
    for (const gone of ['pickups', 'deploy', 'influence']) {
      expect(names, `duel must not register '${gone}'`).not.toContain(gone);
    }
    expect(room.modeSpec?.world).toBe('empty');
    // The capacity contract: many ticks later the wildlife sims are
    // still untouched - registration is replay plumbing, not sim cost.
    step(room, 100);
    expect(room.ballSim.roster().length).toBe(0);
    expect(room.creatureSim.roster().length).toBe(0);
    // Stronger than empty rosters: the sim clocks never advanced at
    // all - a real tick would move simTime even with spawns stopped.
    expect(room.ballSim.simTime).toBe(0);
  });

  it('dm keeps the ambient sims - the flag is opt-out, not default', () => {
    const room = mkRoom({}, 'dm');
    const names = room.sims.map((s) => s.name);
    for (const keep of ['balls', 'crawl', 'pickups', 'deploy', 'influence']) {
      expect(names, `dm must register '${keep}'`).toContain(keep);
    }
  });
});
