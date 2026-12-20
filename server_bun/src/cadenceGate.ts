/** Fire cadence gate: the spam/cadence law for simmed weapon fire. Two
 *  tiers: a flat rolling-second flood bound (20/s any weapon), then the
 *  per-weapon interval window. Extracted from CombatHandler 2026-12-20
 *  (size watch) - behavior identical. */
import { WEAPON_FIRE_INTERVAL_S, type WeaponType } from '../../shared/weapons.ts';
import type { ShotMsg } from './shotOrder.ts';

export interface CadenceDeps {
  reject: (playerId: string, kind: string, reason: string, targetId?: string, weaponType?: number, shotId?: string) => void;
}

interface FireWindow {
  start: number;
  count: number;
  lastTs: number | undefined;
  arr: { t: number; id?: string }[];
  violations: number;
}

export class CadenceGate {
  private simmedFireTimes = new Map<string, number[]>();
  private fireWindows = new Map<string, FireWindow>();

  constructor(private deps: CadenceDeps) {}

  /** True when the claim may proceed. Judges the DECLARED fire instant
   *  (fireAt, client server-clock estimate), never arrival time: a
   *  stall-and-drain link delivers seconds of legit-paced shots in one
   *  burst, and arrival judging rejected every one of them (2026-11-20
   *  report, ping>1200ms jitter spikes). fireAt clamps into [now-3s, now]
   *  - a constant or deep-past stamp still crowds the same window and
   *  rejects, and the 20/s flood gate stays the spam bound. */
  admit(playerId: string, msg: ShotMsg, now: number): boolean {
    const recent = (this.simmedFireTimes.get(playerId) ?? []).filter((t): boolean => now - t < 1000);
    if (recent.length >= 20) { this.deps.reject(playerId, 'Shot', 'fire rate (flood)', undefined, msg.weaponType, msg.shotId); return false; }
    recent.push(now);
    this.simmedFireTimes.set(playerId, recent);
    // Per-weapon cadence law - the flat 20/s flood gate alone lets a
    // mortar (2.0s interval) claim ~13 simmed shells/sec. Rolling-second
    // bound per `${playerId}:${weaponType}`; 0.85x interval slack absorbs
    // input bunching under loss, so legit burst catch-up passes.
    const interval = msg.weaponType === undefined ? undefined : WEAPON_FIRE_INTERVAL_S[msg.weaponType as WeaponType];
    if (interval !== undefined) {
      const key = `${playerId}:${msg.weaponType}`;
      const win = this.fireWindows.get(key) ?? { start: now, count: 0, lastTs: undefined, arr: [] as { t: number; id?: string }[], violations: 0 };
      this.fireWindows.set(key, win);
      const t = typeof msg.fireAt === 'number' && Number.isFinite(msg.fireAt)
        ? Math.min(Math.max(msg.fireAt, now - 3000), now)
        : now;
      win.arr = win.arr.filter((v): boolean => t - v.t < 1000 && v.t <= t);
      // A resend/wire-dup of an already-judged claim re-enters this gate
      // (noteShot only stamps spawned shells) - the same shotId must
      // count once or a retry burst inflates the window into self-rejects.
      // fireAt is the second dedupe key: a multi-lane dup whose id didn't
      // survive the lane still collapses onto its twin instead of
      // double-counting the pull. Distinct pulls never share a
      // millisecond-stamped trigger instant in practice - the fire
      // interval is two orders of magnitude wider.
      // Stamped claims only: an unstamped claim's t is the arrival-now
      // fallback, not a trigger instant - collapsing on it merged every
      // distinct pull of a same-ms delivery burst into one window entry
      // and blinded the cadence gate entirely.
      const stamped = typeof msg.fireAt === 'number' && Number.isFinite(msg.fireAt);
      if (!win.arr.some((v): boolean => (msg.shotId !== undefined && v.id === msg.shotId) || (stamped && Math.abs(v.t - t) < 1))) {
        win.arr.push({ t, id: msg.shotId });
      }
      if (win.arr.length >= Math.ceil(1000 / (interval * 850)) + 2) {
        win.violations += 1;
        // Name the colliding claims in the reject - a dup-minted pull and a
        // genuinely-fast trigger read identically without the shotIds.
        const ids = win.arr.slice(-6).map((v): string => v.id ?? '?').join(',');
        this.deps.reject(playerId, 'Shot', `fire rate (cadence: ${win.arr.length}/s ids=${ids})`, undefined, msg.weaponType, msg.shotId);
        return false;
      }
    }
    return true;
  }

  dropPlayer(playerId: string): void {
    this.simmedFireTimes.delete(playerId);
    // Map deletion mid-iteration is specified-safe in JS.
    for (const key of this.fireWindows.keys()) {
      if (key.startsWith(`${playerId}:`)) {this.fireWindows.delete(key);}
    }
  }
}
