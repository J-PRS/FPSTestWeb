import { describe, expect, it, beforeEach, afterEach } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { hmParseBin, type Heightfield } from '../../shared/heightfield.ts';
import { centerMetrics, scoreCenter, pickArenaCenter, ringSpawns, ringShapeOf, roamSpec, arenaCenterOf, ringAtCenter } from '../src/arenaRoam.ts';
import { MatchClock, type MatchHost } from '../src/roomMatch.ts';
import { simNow } from '../src/simClock.ts';
import type { SpawnPoint } from '../../shared/mapSpec.ts';
import type { ServerMessage } from '../../shared/protocol.ts';

// Arena roam scorer + picker + restart wiring. Calibration anchors are
// measured rimrock grid points (provenance: _tools/devin_scratch/
// arenascan.ts grid scan, 2026-12-08): the authored arena (0,0) is the
// known-playable reference, (350,450) the peak class the design rejects.

const spec = JSON.parse(readFileSync(join(import.meta.dir, '..', '..', 'maps', 'headhunt.json'), 'utf8')) as { terrain: string; heightScale?: number; spawns: SpawnPoint[] };
const rimrock = hmParseBin(new Uint8Array(readFileSync(join(import.meta.dir, '..', '..', 'maps', spec.terrain))), spec.heightScale ?? 1);
const flat: Heightfield = { size: 4, data: new Uint8Array(16).fill(60), stride: 1 };

/** Hoisted out of test bodies - the && chain trips no-conditional-in-test. */
function isRelocateNotice(m: { type: string }): boolean {
  return m.type === 'matchNotice' && 'text' in m && String((m as { text?: unknown }).text).includes('Arena relocated');
}

function lcg(seed = 42): () => number {
  let s = seed >>> 0 || 1;
  return () => { s = (s * 1_664_525 + 1_013_904_223) >>> 0; return s / 0x1_00_00_00_00; };
}

describe('arenaRoam scorer', () => {
  it('flat featureless terrain scores zero - boring must never win', () => {
    expect(scoreCenter(centerMetrics(flat, 0, 0))).toBeLessThan(0.01);
  });

  it('bowl terrain outscores the authored arena, peaks are vetoed', () => {
    const authored = scoreCenter(centerMetrics(rimrock, 0, 0));
    const bowl = scoreCenter(centerMetrics(rimrock, 150, -350));   // measured bowl=18.8
    const peak = scoreCenter(centerMetrics(rimrock, 350, 450));    // measured bowl=-28.7
    const jagged = scoreCenter(centerMetrics(rimrock, -450, -550)); // measured rough 0.71
    expect(bowl).toBeGreaterThan(authored);
    expect(peak).toBeLessThan(1);
    expect(jagged).toBeLessThan(1);
  });
});

describe('arenaRoam picker', () => {
  it('is deterministic under a seeded stream', () => {
    const a = pickArenaCenter(rimrock, lcg(7), []);
    const b = pickArenaCenter(rimrock, lcg(7), []);
    expect(a).not.toBeNull();
    expect(a!.x).toBe(b!.x);
    expect(a!.z).toBe(b!.z);
    expect(a!.score).toBe(b!.score);
  });

  it('memory exclusion keeps consecutive picks apart', () => {
    const rng = lcg(11);
    const mem: { x: number; z: number }[] = [];
    for (let round = 0; round < 6; round += 1) {
      const pick = pickArenaCenter(rimrock, rng, mem);
      expect(pick).not.toBeNull();
      for (const m of mem) {
        expect(Math.hypot(m.x - pick!.x, m.z - pick!.z)).toBeGreaterThanOrEqual(260);
      }
      mem.push(pick!);
      if (mem.length > 3) {mem.shift();}
    }
  });

  it('returns null on featureless terrain - the authored ring stays', () => {
    expect(pickArenaCenter(flat, lcg(3), [])).toBeNull();
  });
});

describe('arenaRoam ring generation', () => {
  it('regenerates the authored shape: count, ring radius, disc radius', () => {
    const shape = ringShapeOf(spec.spawns);
    expect(shape.count).toBe(8);
    expect(shape.ringR).toBeCloseTo(110, 0);
    expect(shape.discR).toBeCloseTo(34, 0);
    const ring = ringSpawns(100, -200, shape.count, shape.discR, lcg(5), shape.ringR);
    expect(ring.length).toBe(8);
    for (const s of ring) {
      expect(Math.hypot(s.x - 100, s.z - (-200))).toBeCloseTo(110, 0);
      expect(s.r).toBe(34);
      expect(s.y).toBe(0); // spawnPicker lifts onto live terrain
    }
  });
});

describe('roamSpec gates', () => {
  const authoredSpawns = spec.spawns;
  const baseTarget = { spawns: authoredSpawns, terrain: spec.terrain, structures: [] as unknown[] };
  const mkRoom = () => ({ spec: baseTarget, field: rimrock, rng: lcg(13) });

  beforeEach(() => { process.env.FPS_ARENA_ROAM = '1'; });
  afterEach(() => { delete process.env.FPS_ARENA_ROAM; });

  it('env off keeps the authored layout', () => {
    delete process.env.FPS_ARENA_ROAM;
    expect(roamSpec(mkRoom(), baseTarget)).toBeNull();
  });

  it('happy path returns a copy with a regenerated ring - original untouched', () => {
    const out = roamSpec(mkRoom(), baseTarget);
    expect(out).not.toBeNull();
    expect(out!.spawns).not.toBe(authoredSpawns);
    // Original spec object unmutated - the catalog cache shares it.
    expect(Math.hypot(authoredSpawns[0]!.x - -110, authoredSpawns[0]!.z)).toBeLessThan(1);
    // The new ring moved: not centered on the authored origin ring.
    const cx = out!.spawns!.reduce((a, s) => a + s.x, 0) / out!.spawns!.length;
    const cz = out!.spawns!.reduce((a, s) => a + s.z, 0) / out!.spawns!.length;
    expect(Math.hypot(cx, cz)).toBeGreaterThan(50);
  });

  it('structures present = no roam (bases cannot move with the ring)', () => {
    expect(roamSpec(mkRoom(), Object.assign({}, baseTarget, { structures: [{ x: 0 }] }))).toBeNull();
  });

  it('team-keyed spawns = no roam', () => {
    expect(roamSpec(mkRoom(), Object.assign({}, baseTarget, { teamSpawns: { alpha: [] } }))).toBeNull();
  });

  it('terrain swap = no roam (metrics are only valid on the live field)', () => {
    expect(roamSpec(mkRoom(), Object.assign({}, baseTarget, { terrain: 'other.bin' }))).toBeNull();
  });

  it('only rimrock rooms roam - other terrains keep their authored ring', () => {
    const other = { spec: Object.assign({}, baseTarget, { terrain: 'escalade.bin' }), field: rimrock, rng: lcg(13) };
    expect(roamSpec(other, Object.assign({}, baseTarget, { terrain: 'escalade.bin' }))).toBeNull();
  });

  it('no heightfield = no roam', () => {
    const room = mkRoom();
    expect(roamSpec(Object.assign({}, room, { field: null }), baseTarget)).toBeNull();
  });

  it('sparse rings under 4 discs stay authored', () => {
    expect(roamSpec(mkRoom(), Object.assign({}, baseTarget, { spawns: authoredSpawns.slice(0, 3) }))).toBeNull();
  });
});

describe('arenaRoam match lifecycle', () => {
  it('a match end with roam on hands applySpec a relocated ring', () => {
    process.env.FPS_ARENA_ROAM = '1';
    try {
      const room = { spec: { spawns: spec.spawns, terrain: spec.terrain, structures: [] as unknown[] }, field: rimrock, rng: lcg(17) };
      const applied: SpawnPoint[][] = [];
      const sent: ServerMessage[] = [];
      const host: MatchHost = {
        room: 't', mode: 'headhunt',
        modeSpec: { label: 'HH', teams: true, ffa: false, flags: false, gems: false, winAt: 5, timeLimitS: 600, ptsPlayerKill: 1, ptsCreatureKill: 0 },
        scores: { alpha: 3, bravo: 1 },
        ffaScores: new Map(),
        getHumanCount: () => 1,
        matchPlayers: () => [],
        broadcast: (m) => sent.push(m),
        endCleanup: () => {},
        // The factory wiring under test: rotate then roam the replay.
        rotate: () => {
          const roamed = roamSpec(room, room.spec);
          if (roamed) {
            sent.push({ type: 'matchNotice', text: 'Arena relocated - new ground this round' } as ServerMessage);
            return roamed as never;
          }
          return null;
        },
        applySpec: (s) => applied.push((s as { spawns: SpawnPoint[] }).spawns),
      };
      const clock = new MatchClock(host);
      clock.forceEnd();
      clock.tick(simNow() + 15_001); // intermission lapses -> startNext
      expect(applied.length).toBe(1);
      // The applied ring is not the authored one.
      const ring = applied[0]!;
      expect(ring.length).toBe(8);
      const cx = ring.reduce((a, s) => a + s.x, 0) / ring.length;
      const cz = ring.reduce((a, s) => a + s.z, 0) / ring.length;
      expect(Math.hypot(cx, cz)).toBeGreaterThan(50);
      // And players hear about it.
      expect(sent.some(isRelocateNotice)).toBe(true);
    } finally {
      delete process.env.FPS_ARENA_ROAM;
    }
  });
});

describe('arena center restart round-trip', () => {
  const authoredSpawns = spec.spawns;
  const baseTarget = { spawns: authoredSpawns, terrain: spec.terrain, structures: [] as unknown[] };

  beforeEach(() => { process.env.FPS_ARENA_ROAM = '1'; });
  afterEach(() => { delete process.env.FPS_ARENA_ROAM; });

  it('roam -> export center -> ringAtCenter rebuilds the same arena', () => {
    const room = { spec: baseTarget, field: rimrock, rng: lcg(13) };
    const roamed = roamSpec(room, baseTarget);
    expect(roamed).not.toBeNull();
    // The handoff blob's center is the last roam pick.
    const center = arenaCenterOf(room);
    expect(center).toBeDefined();
    // Restore path: a freshly minted room (authored spec) re-centers.
    const restored = ringAtCenter(baseTarget, center!, lcg(99));
    expect(restored).not.toBeNull();
    const rcx = restored!.spawns!.reduce((a, s) => a + s.x, 0) / restored!.spawns!.length;
    const rcz = restored!.spawns!.reduce((a, s) => a + s.z, 0) / restored!.spawns!.length;
    // Ring centroid lands on the roamed center, not the authored origin.
    expect(Math.hypot(rcx - center!.x, rcz - center!.z)).toBeLessThan(1);
    expect(Math.hypot(rcx, rcz)).toBeGreaterThan(50);
    // And the shape survives: same count, same ring radius.
    expect(restored!.spawns!.length).toBe(roamed!.spawns!.length);
    for (const sp of restored!.spawns!) {
      expect(Math.hypot(sp.x - center!.x, sp.z - center!.z)).toBeCloseTo(110, 0);
    }
  });

  it('ringAtCenter honors the roam shape gates', () => {
    expect(ringAtCenter({ spawns: authoredSpawns.slice(0, 2), terrain: spec.terrain }, { x: 1, z: 1 }, lcg(1))).toBeNull();
    expect(ringAtCenter(Object.assign({}, baseTarget, { structures: [{ x: 0 }] }), { x: 1, z: 1 }, lcg(1))).toBeNull();
    expect(ringAtCenter(Object.assign({}, baseTarget, { teamSpawns: {} }), { x: 1, z: 1 }, lcg(1))).toBeNull();
  });

  it('unroamed rooms export no center - authored layout restores untouched', () => {
    expect(arenaCenterOf({ spec: baseTarget, field: rimrock, rng: lcg(3) })).toBeUndefined();
  });
});
