// The wire's desync checksum: an order-insensitive FNV-1a over player
// state, shared by server (TickLoop) and client (stateDebug). Wire
// validation uses computeWireStateHash: positions and continuously
// regenerating health are excluded there because each recipient applies
// those echo lanes at a different causally delayed time. Only membership
// and liveness are edge-state facts a point-in-time hash can compare
// honestly. computeStateHash keeps positions+health for deterministic
// replay/test harnesses.

/** Every hashed wire field declares its sync channel - how the client's value
 *  reaches parity with the server's:
 *
 *    edge - reliable atomic events (liveness). Rare and discrete; exact
 *           comparison - a missed edge event IS the desync we want.
 *    echo - server-owned continuous state the client NEVER predicts
 *           (health). Snapshot diffs tolerate echo lag in bucket units,
 *           but a point-in-time aggregate hash cannot compare it honestly
 *           across unordered tick/reliable lanes, so echo state stays out
 *           of the wire hash.
 *
 *  Positions are sim-channel state and stay out for the same reason:
 *  one global aggregate cannot name the tick each recipient had causally
 *  applied when a delayed hash arrives.
 */
import type { WorldKindDecl } from './worldModel.ts';
export type SyncChannel = 'sim' | 'edge' | 'echo';
export type WireHashField = 'health' | 'isDead';

export const FIELD_CHANNELS: Record<WireHashField, SyncChannel> = {
  health: 'echo',
  isDead: 'edge',
};

/** Echo granularity - 4hp buckets: above max heal-rate × echo interval
 *  (regen ~8hp/s at ~2Hz echoes ⇒ ≤4hp of lag), far below the smallest
 *  real hit. */
const ECHO_QUANTUM = 4;

export interface HashablePlayer {
  x: number; y: number; z: number;
  health: number;
  isDead: boolean;
}

function computePlayerHash(players: Iterable<[string, HashablePlayer]>, includePosition: boolean, includeHealth: boolean): string {
  // Sum of per-player FNVs - addition is commutative, so roster order
  // (which differs across a reconnect) can't alias. A single rolling
  // hash over [A,B] vs [B,A] would read the same players as different
  // state, the exact false-positive this check exists to avoid.
  let h = 0;
  for (const [id, p] of players) {
    let ph = 0x81_1C_9D_C5;
    for (let i = 0; i < id.length; i += 1) {
      ph ^= id.charCodeAt(i); ph = Math.imul(ph, 0x01_00_01_93) >>> 0;
    }
    if (includePosition) {
      for (const v of [Math.round(p.x), Math.round(p.y), Math.round(p.z)]) {
        ph ^= v & 0xFF_FF; ph = Math.imul(ph, 0x01_00_01_93) >>> 0;
      }
    }
    const vals = [p.isDead ? 1 : 0];
    if (includeHealth) {
      // The wire carries health as a u16 - the replica can only ever hold
      // Math.round(truth). Hash the wire value on both ends or a float hp
      // straddling a bucket edge (35.9 room vs 36 wire) desyncs forever.
      vals.unshift(Math.floor(Math.round(p.health) / ECHO_QUANTUM));
    }
    for (const v of vals) {
      ph ^= v & 0xFF_FF; ph = Math.imul(ph, 0x01_00_01_93) >>> 0;
    }
    h = (h + ph) >>> 0;
  }
  return h.toString(16);
}

/** Full deterministic player hash for replay/test harnesses. */
export function computeStateHash(players: Iterable<[string, HashablePlayer]>): string {
  return computePlayerHash(players, true, true);
}

/** Rolling-deploy compatibility: the first wire hash still included
 *  quantized health. Keep emitting it for clients already loaded while a
 *  server/client pair rolls out; new clients prefer the causal hash. */
export function computeLegacyWireStateHash(players: Iterable<[string, HashablePlayer]>): string {
  return computePlayerHash(players, false, true);
}

/** The wire validation hash: causally comparable edge state only. */
export function computeWireStateHash(players: Iterable<[string, HashablePlayer]>): string {
  return computePlayerHash(players, false, false);
}

/* ── Replica hashes - generated from the world model ──────────────────
 * Every non-player kind hashes identity + the lifecycle fields it
 * declares in shared/worldModel.ts (`kind.fields`). One mixer walks the
 * declaration, so adding a hashed field is a one-line declaration - 
 * five near-identical bodies used to re-declare the same list and any
 * skew between them was a silent phantom-desync. The player lane keeps
 * its own hasher above: its hash shape (quantized sim/echo channels)
 * isn't the declared `fields` list. */


function mixValue(ph: number, v: unknown): number {
  let h = ph;
  // null/undefined and '' mix identically (separator only) - an unset
  // edge field and an empty one must not read as different state.
  if (v == null) { h ^= 0xFF; return Math.imul(h, 0x01_00_01_93) >>> 0; }
  if (typeof v === 'number') { h ^= v & 0xFF_FF; return Math.imul(h, 0x01_00_01_93) >>> 0; }
  if (typeof v === 'boolean') { h ^= v ? 1 : 0; return Math.imul(h, 0x01_00_01_93) >>> 0; }
  // vec3-ish truth positions mix as quantized decimeters, not the string
  // fallback (a raw object stringifies as '[object Object]' - every entry
  // identical, the field contributing nothing). Decimeters: above wire
  // f32 slop (~8mm at 100m) and mirror-settle noise, far below the
  // meter-scale displacements this hash exists to catch.
  if (typeof v === 'object') {
    const o = v as { x?: unknown; y?: unknown; z?: unknown };
    if (typeof o.x === 'number' && typeof o.y === 'number' && typeof o.z === 'number') {
      for (const c of [o.x, o.y, o.z]) {
        h ^= Math.round(c * 10) | 0; h = Math.imul(h, 0x01_00_01_93) >>> 0;
      }
      h ^= 0xFF; return Math.imul(h, 0x01_00_01_93) >>> 0;
    }
  }
  const s = String(v);
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i); h = Math.imul(h, 0x01_00_01_93) >>> 0;
  }
  // Field separator - concatenated strings alone can't tell
  // ('chase','r') from ('cha','ser').
  h ^= 0xFF; return Math.imul(h, 0x01_00_01_93) >>> 0;
}

/** Identity + declared lifecycle fields, per kind. Hash inputs ride
 *  edge events or the seeded spawn - wire latency can't phantom them;
 *  a stranded/stale replica is exactly what surfaces. Echo-channel
 *  fields (hp) stay OUT of `fields` by declaration, so nothing lagged
 *  is ever hashed. Same commutative FNV-sum so roster order can't
 *  alias. */
export function replicaHash(kind: WorldKindDecl, replicas: Iterable<[number | string, Record<string, unknown>]>): string {
  let h = 0;
  for (const [id, r] of replicas) {
    let ph = 0x81_1C_9D_C5;
    ph = mixValue(ph, id);
    for (const f of kind.fields) {ph = mixValue(ph, r[f.name]);}
    h = (h + ph) >>> 0;
  }
  return h.toString(16);
}
