// TransientArena - the single owner of every self-expiring visual object.
//
// The inversion this ends: historically each transient (scorch, explosion,
// splat, debris) owned its own lifecycle - born at a random call site,
// pushed into a world array, ticked by whatever lane remembered it,
// disposed by whoever remembered it. The contract was social, and every
// leak class in the field (frozen post-reseat generations, zombie rings,
// purge enumerations that missed systems for years) was a violation of it.
//
// Here the array itself is owned: whatever appears in a registered array
// is adopted, ticked, and structurally reaped at a wall-clock deadline no
// matter what its update() does or fails to do. A persistent transient is
// inexpressible - the worst a broken object can do is die on schedule.
//
// Failure containment, by design:
// - one throwing update() kills only itself, never its lane neighbors
//   (the prime suspect in the 2026-12-14 whole-generation freeze);
// - a wedged fx stage can't leave permanent trash: a wall-clock reaper
//   interval collects past-deadline entries even if tick() never runs;
// - scorchEarth() is THE purge - reseat/rebase can't be partial because
//   there is nothing left to enumerate.
import { ChildLogger } from '../core/Logger.js';

const log = new ChildLogger('FxArena');

export interface TransientFx {
  update(dt: number): void;
  dead: boolean;
  dispose(): void;
  /** Per-object backstop overriding the system's ttlMs (a cloud outlives a blast). */
  ttlMs?: number;
  /** False = exempt from the live cap (a cloud must not vanish mid-fade). */
  evictable?: boolean;
}

export interface ArenaSystem {
  name: string;
  arr: TransientFx[];
  /** Hard wall-clock lifetime in ms - a BACKSTOP past the design life, so
   *  healthy objects self-die first and the deadline only fires on broken
   *  ones. Generosity is free; precision is not the point. */
  ttlMs: number;
  /** Live ceiling - oldest entries are force-dead past it (blast overdraw). */
  cap?: number;
  /** Per-frame wall-ms budget across the system's entries: past it, custom
   *  ticks receive exhausted=true (debris slice one shard - aging continues,
   *  physics defers). The mass-kill spike guard the lane migration dropped:
   *  per-object slice caps alone still allowed N x 1.5ms in one frame. */
  msCap?: number;
  /** Custom per-entry update (explosion distance rule); default obj.update. */
  tick?: (obj: TransientFx, dt: number, cam: { x: number; y: number; z: number }, exhausted?: boolean) => void;
}

interface Meta {
  sys: ArenaSystem;
  deadline: number;
  threw: boolean;
}

const meta = new Map<TransientFx, Meta>();
const systems: ArenaSystem[] = [];
const adoptWarned = new Set<string>();

/** Register a world array as arena-owned. Idempotent per array. Callers
 *  keep pushing into the array exactly as before - the push IS the spawn. */
export function registerFxSystem(sys: ArenaSystem): void {
  if (systems.some((s) => s.arr === sys.arr)) { return; }
  systems.push(sys);
}

function adopt(sys: ArenaSystem, obj: TransientFx, now: number): void {
  meta.set(obj, { sys, deadline: now + (obj.ttlMs ?? sys.ttlMs), threw: false });
  if (!adoptWarned.has(sys.name)) {
    // First contact is always adoption (registration happens after some
    // spawns in boot order) - only worth one line per system, ever.
    adoptWarned.add(sys.name);
  }
}

/** Per-frame tick from the fx stage. One pass, one dt, no lanes: the
 *  rotation/wall-clock-compensation machinery existed only because tick
 *  ownership was scattered; ownership centralized makes it dead code. */
export function arenaTick(dt: number, cam: { x: number; y: number; z: number }): void {
  const now = performance.now();
  for (const sys of systems) {
    const { arr } = sys;
    if (sys.cap !== undefined) {
      let excess = arr.length - sys.cap;
      for (let i = 0; i < arr.length && excess > 0; i += 1) {
        if (arr[i]!.evictable === false) { continue; }
        arr[i]!.dead = true;
        excess -= 1;
      }
    }
    const pass = { sys, arr, dt, cam, now, sysT0: performance.now() };
    for (let i = arr.length - 1; i >= 0; i -= 1) {
      tickEntry(pass, i);
    }
  }
}

interface TickPass {
  sys: ArenaSystem; arr: TransientFx[]; dt: number;
  cam: { x: number; y: number; z: number }; now: number; sysT0: number;
}
function tickEntry(pass: TickPass, i: number): void {
  const { sys, arr, dt, cam, now } = pass;
  const obj = arr[i];
  if (!obj) { arr.splice(i, 1); return; }
  let m = meta.get(obj);
  if (!m) { adopt(sys, obj, now); m = meta.get(obj)!; }
  const expired = now >= m.deadline;
  if (!expired && !obj.dead) {
    try {
      const exhausted = sys.msCap !== undefined && performance.now() - pass.sysT0 > sys.msCap;
      if (sys.tick) { sys.tick(obj, dt, cam, exhausted); } else { obj.update(dt); }
    } catch (error) {
      if (!m.threw) {
        m.threw = true;
        log.warn(`update threw in ${sys.name} (${obj.constructor?.name ?? '?'}) - object killed, lane unaffected`, { err: String(error) });
      }
      obj.dead = true;
    }
  }
  if (expired || obj.dead) { reap(obj, arr, i); }
}

function reap(obj: TransientFx, arr: TransientFx[], idx: number): void {
  try { obj.dispose(); } catch { /* disposal must never take the pass down */ }
  arr.splice(idx, 1);
  meta.delete(obj);
}

/** THE generation-boundary purge: every registered system dies at once.
 *  Returns count for the resync log line. Partial purges are impossible
 *  because there is no enumeration to keep complete. */
export function scorchEarth(): number {
  let n = 0;
  for (const sys of systems) {
    for (const obj of sys.arr) {
      try { obj.dispose(); } catch { /* see reap */ }
      meta.delete(obj);
      n += 1;
    }
    sys.arr.length = 0;
  }
  return n;
}

/** Wedged-stage backstop: if the fx tick stops running entirely (the
 *  2026-12-14 post-reseat freeze shape), trash must still die. dispose()
 *  is mesh removal - safe off the frame on the same thread. 5s cadence
 *  is invisible next to the deadlines it backstops. The interval doubles
 *  as the wall-clock heartbeat for pooled systems (beams/particles/
 *  ribbons) whose aging is tick-driven: their sweeps register here so
 *  reaping never depends on the health of the thing being reaped. */
const sweepHooks: (() => void)[] = [];

/** Playback-legitimacy gate: during deliberate demo playback (playing or
 *  paused) frozen fx are the CONTENT - a paused frame's explosions and
 *  scorches must not be reaped out from under the viewer. Since every
 *  involuntary playback trigger is dead (the 2026-12-14 spacebar fix and
 *  the trigger audit), mode-based suppression cannot wedge silently: a
 *  paused mode IS a user watching a clip. In live play the gate is open
 *  and the reaper is unconditional. */
let playbackGate: (() => boolean) | null = null;
export function setReaperPlaybackGate(fn: () => boolean): void { playbackGate = fn; }

/** Register a wall-clock sweep for a pooled visual system. Runs every 5s
 *  regardless of frame-loop health - the structural answer to "the lane
 *  died and the pool froze mid-air". Keep the sweep O(live), never alloc. */
export function onWallClockSweep(fn: () => void): void {
  sweepHooks.push(fn);
}

/** The interval body, exported so tests can drive it deterministically -
 *  the timer wiring itself is trivially correct; the logic is what needs proof. */
export function wallClockSweepAll(): void {
  if (playbackGate?.()) { return; } // a paused frame is content, not trash
  const now = performance.now();
  // Adopt-before-reap: entries pushed into registered arrays are normally
  // adopted on their first arenaTick, but adoption must not depend on the
  // frame loop - in a wedged fx stage (fxTicks+0) the tick never runs and
  // this sweep is the ONLY thing that can ever see those entries. An
  // unadopted entry gets its deadline from now: the sweep is a backstop,
  // so the extra seconds of grace cost nothing against permanence.
  for (const sys of systems) {
    for (const obj of sys.arr) {
      if (!meta.has(obj)) { adopt(sys, obj, now); }
    }
  }
  for (const [obj, m] of meta) {
    if (now < m.deadline) { continue; }
    const idx = m.sys.arr.indexOf(obj);
    if (idx === -1) { meta.delete(obj); } else { reap(obj, m.sys.arr, idx); }
  }
  for (const hook of sweepHooks) {
    try { hook(); } catch { /* a broken sweep must not mute the others */ }
  }
}

// Armed at import, not first use: in the wedge shape the whole point is
// that registration/tick may never run, so nothing downstream of them may
// arm the backstop. An idle sweep over empty maps costs nothing.
setInterval(wallClockSweepAll, 5000);

/** Census readout for staleWatch/dumps: per-system live + tracked counts. */
export function arenaStats(): Record<string, { live: number; tracked: number }> {
  const out: Record<string, { live: number; tracked: number }> = {};
  for (const sys of systems) {
    let tracked = 0;
    for (const obj of sys.arr) { if (meta.has(obj)) { tracked += 1; } }
    out[sys.name] = { live: sys.arr.length, tracked };
  }
  return out;
}
