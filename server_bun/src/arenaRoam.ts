/**
 * Arena roam - per-round relocation of a map's spawn ring to a fresh,
 * feature-interesting spot on the same terrain. Standing rooms replay
 * one map forever; the ring IS the arena on structure-less specs
 * (headhunt-rimrock has nothing but spawns), so moving the ring is
 * map rotation without new content.
 *
 * Feature seeking, not flatness: ski gameplay wants relief. Calibrated
 * against a rimrock grid scan (_tools/devin_scratch/arenascan.ts):
 * the known-good current arena (0,0) scores bowl=8.0 relief=41
 * rough=0.63 spSlope=0.57 - rougher than flatland intuition, because
 * slope is speed. The bands below accept that arena and reject the
 * jagged-peak class (bowl -25, rough 0.7+, spawnSlope 0.86).
 */

import { hmHeight, hmNormal, type Heightfield } from '../../shared/heightfield.ts';
import type { SpawnPoint } from '../../shared/mapSpec.ts';
import { logger } from './logger.ts';

export interface CenterMetrics {
  /** mean(ring@ringR) - h(center): positive = depression (bowl), negative = peak. */
  bowl: number;
  /** max-min height inside the arena disc - overall energy of the area. */
  relief: number;
  /** mean slope magnitude across the disc - jaggedness of footing. */
  rough: number;
  /** mean slope at the ring spawn points themselves. */
  spawnSlope: number;
}

const RING_R = 110;   // spawn ring radius - matches the authored rimrock ring
const DISC_R = 34;    // per-spawn scatter radius - authored rimrock value
const SCAN_R = 150;   // metric scan extent around the candidate center

function slopeAt(f: Heightfield, x: number, z: number): number {
  const n = { x: 0, y: 0, z: 0 };
  hmNormal(f, x, z, n);
  return Math.hypot(n.x, n.z) / Math.max(0.001, n.y);
}

/** Terrain metrics at one candidate center - pure reads, no state. */
export function centerMetrics(f: Heightfield, cx: number, cz: number, ringR = RING_R): CenterMetrics {
  const h0 = hmHeight(f, cx, cz);
  let ringSum = 0;
  for (let i = 0; i < 16; i += 1) {
    const a = (i / 16) * Math.PI * 2;
    ringSum += hmHeight(f, cx + Math.cos(a) * ringR, cz + Math.sin(a) * ringR);
  }
  let mn = Infinity, mx = -Infinity, roughSum = 0, roughN = 0;
  for (let dx = -SCAN_R; dx <= SCAN_R; dx += 30) {
    for (let dz = -SCAN_R; dz <= SCAN_R; dz += 30) {
      if (dx * dx + dz * dz > SCAN_R * SCAN_R) {continue;}
      const h = hmHeight(f, cx + dx, cz + dz);
      if (h < mn) {mn = h;}
      if (h > mx) {mx = h;}
      roughSum += slopeAt(f, cx + dx, cz + dz);
      roughN += 1;
    }
  }
  let spSum = 0;
  for (let i = 0; i < 8; i += 1) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    spSum += slopeAt(f, cx + Math.cos(a) * ringR, cz + Math.sin(a) * ringR);
  }
  return { bowl: ringSum / 16 - h0, relief: mx - mn, rough: roughSum / roughN, spawnSlope: spSum / 8 };
}

/** 0..1 bell peaking at `peak` with width `width` - feature-band scoring. */
function band(v: number, peak: number, width: number): number {
  return Math.max(0, 1 - Math.abs(v - peak) / width);
}

/** Feature score for one center: rewards bowl character + relief energy,
 *  punishes jagged footing and cliffside spawn points. Peak spawns
 *  (negative bowl) collapse the bowl term by construction. */
export function scoreCenter(m: CenterMetrics): number {
  // Features PAY, everything else only vetoes: bowl character and relief
  // energy are the reward terms; roughness, spawn slope, and peak
  // geometry are multiplicative gates. The additive-flatness bug in the
  // first cut: a perfectly flat featureless field scored full roughness
  // AND slope marks (footing is great on flat!) - passing the floor with
  // zero terrain interest. Under gates, flat pays 0 + 0 = 0 no matter
  // how walkable it is.
  const bowlPay = band(m.bowl, 20, 20) * 4;       // ideal: a 15-25m depression
  const reliefPay = Math.min(1, Math.max(0, (m.relief - 30) / 50)) * 2; // saturates at 80m
  // Gates: full pay inside the playable band, zero at the degenerate end.
  // Calibrated so the authored rimrock arena (rough 0.63, spSlope 0.57 -
  // rougher than flatland intuition, slope is speed) passes at full pay.
  const roughGate = 1 - Math.min(1, Math.max(0, (m.rough - 0.65) / 0.25));
  const slopeGate = 1 - Math.min(1, Math.max(0, (m.spawnSlope - 0.6) / 0.25));
  // Peak gate: negative bowl = the ring sits on a cone's flanks - static
  // king-of-the-hill geometry, explicitly unwanted. Relief still scores
  // there (mountains are energetic and often smooth), so a zeroed bowl
  // term alone doesn't veto - multiply the total down instead.
  const peakGate = m.bowl >= 0 ? 1 : Math.max(0.15, 1 + m.bowl / 30);
  return (bowlPay + reliefPay) * roughGate * slopeGate * peakGate;
}

export interface ArenaPick {
  x: number;
  z: number;
  score: number;
  metrics: CenterMetrics;
}

/** Sample-and-pick: `tries` uniform candidates over the wrap domain,
 *  hard memory exclusion around recent centers (novelty is half the
 *  value - ping-ponging between two good spots reads as broken), best
 *  score wins. Returns null when even the best is bottom-shelf (a
 *  featureless map should keep its authored ring). */
export function pickArenaCenter(
  f: Heightfield,
  rng: () => number,
  memory: { x: number; z: number }[],
  opts: { tries?: number; margin?: number; minScore?: number; memoryDist?: number; ringR?: number } = {},
): ArenaPick | null {
  const ws = f.worldScale ?? 1500;
  const margin = opts.margin ?? 210; // ring+scan must stay inside the wrap
  const half = ws / 2 - margin;
  if (half <= 0) {return null;}
  const tries = opts.tries ?? 100; // 600-round sim: 60 tries fails 5.3% of rounds, 100 fails 0.5%
  const memDist = opts.memoryDist ?? 260;
  let best: ArenaPick | null = null;
  for (let i = 0; i < tries; i += 1) {
    const x = (rng() * 2 - 1) * half;
    const z = (rng() * 2 - 1) * half;
    if (memory.some((m): boolean => Math.hypot(m.x - x, m.z - z) < memDist)) {continue;}
    const metrics = centerMetrics(f, x, z, opts.ringR ?? RING_R);
    const score = scoreCenter(metrics);
    if (!best || score > best.score) {best = { x, z, score, metrics };}
  }
  if (!best || best.score < (opts.minScore ?? 3.5)) {return null;}
  return best;
}

/** Spawn ring around a picked center, count/disc derived from the spec's
 *  authored ring so non-rimrock specs keep their own density. y=0 -
 *  spawnPicker lifts anchors onto live terrain (buried anchors are its
 *  input contract, not a bug). */
export function ringSpawns(
  cx: number, cz: number,
  count: number, discR: number,
  rng: () => number,
  ringR = RING_R,
): SpawnPoint[] {
  const rot = rng() * Math.PI * 2; // random phase - the ring itself rotates round to round
  const out: SpawnPoint[] = [];
  for (let i = 0; i < count; i += 1) {
    const a = rot + (i / count) * Math.PI * 2;
    out.push({ x: cx + Math.cos(a) * ringR, y: 0, z: cz + Math.sin(a) * ringR, r: discR });
  }
  return out;
}

/** Ring parameters of an authored spec: mean center distance + mean disc
 *  radius, so the regenerated ring preserves the original's shape. */
export function ringShapeOf(spawns: SpawnPoint[]): { count: number; ringR: number; discR: number } {
  let mx = 0, mz = 0;
  for (const s of spawns) {mx += s.x; mz += s.z;}
  mx /= spawns.length; mz /= spawns.length;
  let rr = 0, dr = 0;
  for (const s of spawns) {rr += Math.hypot(s.x - mx, s.z - mz); dr += s.r ?? 0;}
  return {
    count: spawns.length,
    ringR: rr / spawns.length || RING_R,
    discR: dr / spawns.length || DISC_R,
  };
}

/** Per-room memory of recent centers - keyed by object identity so the
 *  factory stays out of the bookkeeping and a recycled room can't
 *  inherit a dead room's exclusions. */
const memories = new WeakMap<object, { x: number; z: number }[]>();

/** The center a room's ring currently orbits - the last roam pick, or
 *  undefined when the room still plays the authored layout. Exported for
 *  the restart handoff: seats ride the blob, the arena must ride with
 *  them or a dev-watch restart silently teleports respawns back to the
 *  map's center ring mid-match. */
export function arenaCenterOf(room: object): { x: number; z: number } | undefined {
  const mem = memories.get(room);
  return mem && mem.length > 0 ? mem[mem.length - 1] : undefined;
}

/** Rebuild a spec's ring at a KNOWN center - the restore twin of
 *  roamSpec: no picking, no memory, just the geometry. Shares roamSpec's
 *  shape gates so a spec that could never roam never gets re-centered
 *  either. Returns null when the spec doesn't qualify. */
export function ringAtCenter(
  target: Roamable['spec'],
  center: { x: number; z: number },
  rng: () => number,
): { spawns?: SpawnPoint[] } | null {
  const { spawns } = target;
  if (!spawns || spawns.length < 4) {return null;}
  if (target.teamSpawns) {return null;}
  if ((target.structures as unknown[] | undefined)?.length) {return null;}
  const shape = ringShapeOf(spawns);
  return Object.assign({}, target, { spawns: ringSpawns(center.x, center.z, shape.count, shape.discR, rng, shape.ringR) });
}

/** Seed one center into a room's exclusion memory - the restore path
 *  re-centers without roaming, and an unseeded memory lets the NEXT
 *  round's pick land right back on the spot everyone just played. */
export function seedArenaMemory(room: object, center: { x: number; z: number }): void {
  memories.set(room, [center]);
}

export interface Roamable {
  spec: { spawns?: SpawnPoint[]; teamSpawns?: unknown; structures?: unknown[]; terrain?: string };
  field: Heightfield | null;
  rng: () => number;
}

/** The match-restart hook: given the spec the room is about to replay,
 *  return a copy with its spawn ring regenerated around a freshly picked
 *  feature center - or null to keep the authored layout. Gates:
 *  - FPS_ARENA_ROAM env truthy (ops toggle, read per match end)
 *  - heightfield attached (no field = no metrics)
 *  - flat ring of 4+ spawn discs, no team-keyed spawns, no structures
 *    (bases/flags/generators can't move with the ring)
 *  - target terrain unchanged from the room's live field - metrics are
 *    only valid against the terrain they're sampled on
 */
const ROAM_TERRAINS: ReadonlySet<string> = new Set(['rimrock.bin']);

export function roamSpec(
  room: Roamable,
  target: Roamable['spec'],
): { spawns?: SpawnPoint[]; teamSpawns?: unknown; structures?: unknown[]; terrain?: string } | null {
  if (!process.env.FPS_ARENA_ROAM || process.env.FPS_ARENA_ROAM === '0') {return null;}
  // Opt-in per terrain: only the rimrock rooms roam until the rest are validated.
  if (!ROAM_TERRAINS.has(room.spec.terrain ?? '')) {return null;}
  if (!room.field) {return null;}
  const { spawns } = target;
  if (!spawns || spawns.length < 4) {return null;}
  if (target.teamSpawns) {return null;}
  if ((target.structures as unknown[] | undefined)?.length) {return null;}
  if (target.terrain !== room.spec.terrain) {return null;}
  const mem = memories.get(room) ?? [];
  const shape = ringShapeOf(spawns);
  const pick = pickArenaCenter(room.field, room.rng, mem);
  if (!pick) {return null;}
  mem.push(pick);
  if (mem.length > 3) {mem.shift();}
  memories.set(room, mem);
  logger.info('Arena roamed', {
    x: Math.round(pick.x), z: Math.round(pick.z), score: Number(pick.score.toFixed(2)),
    bowl: Number(pick.metrics.bowl.toFixed(1)), relief: Number(pick.metrics.relief.toFixed(0)),
  });
  return Object.assign({}, target, { spawns: ringSpawns(pick.x, pick.z, shape.count, shape.discR, room.rng, shape.ringR) });
}
