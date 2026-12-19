// Per-life remote observability: alive clocks, altitude/activity splits,
// and displacement-rate locomotion windows. Kept apart from entity ticking
// and scoreboard formatting so one module owns the lifecycle of these
// id-keyed caches.
import type { Terrain } from '../world/terrain.js';
import { aswBucket, type AswSplit } from '../ui/hud/scoreboard.js';

// Per-player alive clock - spawn/join stamps, cleared on death. The
// scoreboard polls it every frame, so dead→alive transitions in ANY
// source (wire events, tick isDead flips, offline bot respawns) reset it.
const aliveSince = new Map<string, number>();

/** HA/A/S/W/ST/I split of the CURRENT life - ms buckets, wiped on death
 *  exactly like aliveSince. Ski reads as grounded-and-skiing; airborne
 *  ski time counts as air (you can't ski without a surface). "high air"
 *  is >5m above terrain - jet climbs and big drops, not crest hops.
 *  "idle" is grounded under 1 m/s; "still" is grounded under 5. */
const asw = new Map<string, { ha: number; a: number; s: number; w: number; st: number; i: number }>();
// Clearance cache for the asw sampler - refreshed ~5Hz per remote.
const aswAlt = new Map<string, number>();
const aswAltT = new Map<string, number>();

// LOCOMOTION, not gait: a circling bot shows 80% ski and ~0 net travel.
// loco = displacement rate over 1s/5s/10s/15s windows - a bowl-circler
// reads ~0 at every window (loops fool a single 30s mark); a real
// transiting player stays high across all of them.
const locoRing = new Map<string, { x: number; z: number; t: number }[]>();
const LOCO_WINS = [1000, 2000, 5000, 10_000, 15_000];

/** feetY - terrain height, cached ~5Hz per id. Shared by wire remotes,
 *  local bots, and the local player - one sampler, one truth. */
export function aswAltFor(id: string, x: number, z: number, feetY: number, terrain: Terrain, dt: number): number {
  const gt = (aswAltT.get(id) ?? 0) - dt;
  if (gt <= 0) {
    aswAltT.set(id, 0.2);
    const tY = Math.max(terrain.getHeight(x, z), terrain.getRenderedHeight(x, z));
    const alt = feetY - tY;
    aswAlt.set(id, alt);
    return alt;
  }
  aswAltT.set(id, gt);
  return aswAlt.get(id) ?? 0;
}

export function aswAccrue(id: string, dead: boolean, alt: number, skiing: boolean, dt: number, speed = 0): void {
  if (dead) { asw.delete(id); return; }
  let e = asw.get(id);
  if (!e) { e = { ha: 0, a: 0, s: 0, w: 0, st: 0, i: 0 }; asw.set(id, e); }
  // alt = feetY - terrain height. >5m reads as high air (jet climb, big
  // drop); 0.8-5m is ordinary air (ski crest, hop, jump arc). Bucket
  // order/thresholds live in scoreboard.aswBucket - the feet gizmo reads
  // the same function, so ring color and column can never drift.
  e[aswBucket(alt, speed, skiing)] += dt;
}

export function aswStr(id: string): AswSplit | null {
  const e = asw.get(id);
  if (!e) {return null;}
  const t = e.ha + e.a + e.s + e.w + e.st + e.i;
  if (t <= 0) {return null;}
  const pct = (v: number): number => Math.round((v / t) * 100);
  return { ha: pct(e.ha), a: pct(e.a), s: pct(e.s), w: pct(e.w), st: pct(e.st), i: pct(e.i) };
}

export function aswIds(): IterableIterator<string> {
  return asw.keys();
}

export function locoNote(id: string, dead: boolean, x: number, z: number): void {
  const now = performance.now();
  if (dead) { locoRing.delete(id); return; }
  const ring = locoRing.get(id) ?? [];
  ring.push({ x, z, t: now });
  while (ring.length > 1 && now - ring[0].t > 16_000) {ring.shift();}
  locoRing.set(id, ring);
}

/** Per-window displacement rates (1/2/5/10/15s), '-' per unfilled window. */
export function locoVals(id: string): string[] {
  const ring = locoRing.get(id);
  if (!ring || ring.length < 2) {return [];}
  const now = performance.now();
  const cur = ring[ring.length - 1];
  return LOCO_WINS.map((win): string => {
    const cutoff = now - win;
    let anchor: { x: number; z: number; t: number } | undefined;
    for (let i = ring.length - 1; i >= 0; i -= 1) {
      if (ring[i].t <= cutoff) {anchor = ring[i]; break;}
    }
    if (!anchor || now - anchor.t < win * 0.5) {return '-';}
    const d = Math.hypot(cur.x - anchor.x, cur.z - anchor.z);
    return (d / ((now - anchor.t) / 1000)).toFixed(0);
  });
}

export const locoStr = (id: string): string => { const v = locoVals(id); return v.length > 0 ? v.join('/') : '-'; };

/** Seconds alive, or null while dead. A first-seen-alive id stamps now -
 * join-time is the closest observable the client has for pre-existing
 * players. */
export function aliveSecs(id: string, dead: boolean, now: number): number | null {
  if (dead) { aliveSince.delete(id); return null; }
  let at = aliveSince.get(id);
  if (at === undefined) { at = now; aliveSince.set(id, at); }
  return Math.floor((now - at) / 1000);
}

/** Entity removal is the last lifecycle edge a leaver emits; drop every
 *  id-keyed life cache there instead of waiting for a scoreboard pass. */
export function forgetRemoteLife(id: string): void {
  aliveSince.delete(id);
  asw.delete(id);
  aswAlt.delete(id);
  aswAltT.delete(id);
  locoRing.delete(id);
}

/** A leaver who quit alive never trips the death prune - evict ids the
 *  current pass didn't query or the maps hold every departed id forever. */
export function pruneRemoteLifeStats(live: Set<string>): void {
  for (const id of aliveSince.keys()) {
    if (!live.has(id)) {aliveSince.delete(id);}
  }
  for (const id of asw.keys()) {
    if (!live.has(id)) {asw.delete(id);}
  }
  for (const id of aswAltT.keys()) {
    if (!live.has(id)) {aswAltT.delete(id); aswAlt.delete(id);}
  }
  // locoRing's only other eviction is the death edge - a leaver who quit
  // ALIVE never ticks again, so without this the map grows one 16s ring
  // per departed id forever.
  for (const id of locoRing.keys()) {
    if (!live.has(id)) {locoRing.delete(id);}
  }
}
