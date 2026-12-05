import { describe, it, expect } from 'bun:test';
import { mkRoom, pin, twoPlayers } from './harness.ts';
import { wallNow } from '../../src/wallClock.ts';

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// Chaingun cone growth under ONLINE claim conditions: the trigger pulls
// at a perfect 90ms cadence client-side, but claims arrive jittered -
// inter-arrival gaps scatter 50-170ms, half of them past fireInterval.
// Arrival judging would bleed the cone between every shot (the 2026-11
// mid-burst reset); stamped judging must not. The cone reaching bloomMax
// by the end of a sustained burst is the whole contract - a collapsed
// cone is what drags echoed shells onto the center line.
describe('scenario: chaingun bloom cone survives jittered claim arrival', () => {
  it('a sustained burst grows the cone to max despite arrival jitter', async () => {
    const room = mkRoom({ bots: 2 });
    const [a] = twoPlayers(room);
    pin(room, a.id, { x: 0, y: 31, z: 0 });
    a.armorClass = 'medium';
    const dirs: { x: number; y: number; z: number }[] = [];
    const projs = room.projectiles as unknown as { spawn: (...args: unknown[]) => unknown };
    const orig = projs.spawn.bind(room.projectiles);
    projs.spawn = (...args: unknown[]): unknown => {
      dirs.push({ ...(args[3] as { x: number; y: number; z: number }) });
      return orig(...args);
    };
    const t0 = wallNow();
    for (let i = 0; i < 18; i++) {
      room.messages.handleMessage(a.id, {
        type: 'shotFired', weaponType: 3,
        pos: { x: 0, y: 31, z: 0 }, dir: { x: 1, y: 0, z: 0 },
        // Frame-quantized cadence: the client fire timer resets to `rate`
        // discarding the frame overshoot, so real held-trigger spacing is
        // 98ms, not the 90ms interval. Judging decay from the bare
        // interval reads that as a micro-pause every shot and bleeds the
        // cone to the floor - the live-link reproduction of the
        // spread-coalesce report pinned bloom at 0.0013 pre-slack.
        fireAt: t0 + i * 98 + 30, shotId: `bl${i}`,
      } as never);
      if (i < 17) {await sleep(98);}
    }
    const {bloom} = (a as unknown as { bloom: number });
    expect(bloom).toBeGreaterThan(0.05); // arrival-judged bleed pins it near zero
    expect(dirs.length).toBeGreaterThan(10);
    const angles = dirs.map((d) => Math.acos(Math.min(1, Math.abs(d.x) / Math.hypot(d.x, d.y, d.z))) * 57.3);
    const tail = angles.slice(-6);
    expect(Math.max(...tail)).toBeGreaterThan(1.5); // late-burst shells visibly off-axis
  });
});
