import type { GameStatePlayer } from '../../../shared/protocol.js';
import type { TeamId } from '../../../shared/teams.js';
import { WORLD_MODEL, declaredFieldNames } from '../../../shared/worldModel.js';

// Roster upsert fields + fresh-player defaults (optional fields default
// undefined). The field list comes from the player kind's wire declaration -
// every field the roster can carry is exactly spawn + update + roster, so a
// new declared field patches through here without a second list to update.
const ROSTER_FIELDS = declaredFieldNames(WORLD_MODEL['player']!, 'spawnFields', 'updateFields', 'rosterFields');
const ROSTER_DEFAULTS: Partial<RemotePlayerState> = {
  internalId: '',
  position: { x: 0, y: 500, z: 0 },
  rotation: { yaw: 0, pitch: 0 },
  velocity: { x: 0, y: 0, z: 0 },
  isDead: false,
  health: 100,
};

export interface RemotePlayerState {
  id: string;
  /** Chosen display name (cosmetic - ids are still the identity). */
  name?: string;
  internalId: string;
  position: { x: number; y: number; z: number };
  rotation: { yaw: number; pitch: number };
  velocity: { x: number; y: number; z: number };
  isDead: boolean;
  health: number;
  /** Armor pool from the tick stream (v4 HP_PING byte) - enemy bars read
   *  it live; undefined = never replicated (old frame formats). */
  armor?: number;
  ping?: number;
  ski?: number;
  /** Held jet input from the tick frame - remote DR burns thrust on it. */
  jet?: number;
  /** Held directional keys from the tick frame - remote DR accelerates
   *  along them instead of bleeding runners to a false stop mid-gap. */
  moveF?: number;
  moveR?: number;
  moveJump?: number;
  moveSprint?: number;
  /** Status bitmask - STATUS_* bits (shared/status.ts). */
  status?: number;
  team?: TeamId;
  /** Server-reported connect tier (join transport claim) - scoreboard NET.
   *  'ws+udp' composite when that session's udp lane is live. */
  transport?: string;
  /** Armor tier from playerJoined/gameState - remote model scale cue. */
  armorClass?: string;
  /** Server-known current weapon - draw the real gun before a shot edge. */
  weapon?: number;
  /** Server-side sheep meter (bots only) - how pedestrian this bot is. */
  sheep?: number;
  /** Wall-clock the position field last changed on the wire - the
   *  stateHash [sim]-pos audit gates on it: a stale record vs a fresh
   *  snapshot is wire starvation, not replica divergence. */
  posAt?: number;
  /** Headhunt held-token count - arrives via gameState row + playerHeld
   *  edges; undefined outside headhunt (no badge drawn). */
  held?: number;
  /** Server-declared stale feed - render ghosted, never hidden. */
  stale?: boolean;
  /** Room tick-ms of the lifecycle copy that last patched this row. */
  serverMs?: number;
}

/** gameState's authoritative roster - replaces, never merges (v3 ids
 *  and per-room state would alias across a merge). */
export function resetRemoteRoster(roster: Map<string, RemotePlayerState>, players: GameStatePlayer[] | undefined, localPlayerId: string): void {
  roster.clear();
  if (players) {for (const p of players) {
    if (p.id === localPlayerId) {continue;}
    roster.set(p.id, p);
  }}
}

// Vec fields merge component-wise - a NaN component from any edge
// (join/respawn/roster heal) would poison the stored row forever, so
// the whole vec drops rather than the player.
function mergeVecPatch(next: RemotePlayerState, patch: Partial<RemotePlayerState>): void {
  if (patch.position && Number.isFinite(patch.position.x + patch.position.y + patch.position.z)) { next.position.x = patch.position.x; next.position.y = patch.position.y; next.position.z = patch.position.z; next.posAt = Date.now(); }
  if (patch.rotation && Number.isFinite(patch.rotation.yaw + patch.rotation.pitch)) { next.rotation.yaw = patch.rotation.yaw; next.rotation.pitch = patch.rotation.pitch; }
  if (patch.velocity && Number.isFinite(patch.velocity.x + patch.velocity.y + patch.velocity.z)) { next.velocity.x = patch.velocity.x; next.velocity.y = patch.velocity.y; next.velocity.z = patch.velocity.z; }
}

// Upsert a remote player's roster entry, preserving fields the message
// doesn't carry: merge order is patch -> existing -> default, so partial
// updates (hit = health only) never stomp unrelated roster state.
//
// Owns CREATE too - call only from membership feeds (tickUpdate, joined,
// respawn, roster/snapshot heal). One-off edges (hit, kill, teamUpdate)
// must use patchRemotePlayer: minting on an edge leaves phantom roster
// entries when the edge outlives its member (sections 2.165/2.168).
export function upsertRemotePlayer(roster: Map<string, RemotePlayerState>, localPlayerId: string, playerId: string, patch: Partial<RemotePlayerState>): void {
  if (!playerId || playerId === localPlayerId) {return;}
  const existing = roster.get(playerId);
  // Mutate in place: a fresh object per player per tick was the
  // biggest steady-state allocation on the 20Hz wire path. Merge
  // order is unchanged - patch -> existing -> default.
  const next = existing ?? ({ id: playerId } as RemotePlayerState);
  if (!existing) {
    // Vec defaults are shared literals - clone or the first in-place
    // update corrupts every roster entry built after this one.
    next.position = Object.assign({}, ROSTER_DEFAULTS.position!);
    next.rotation = Object.assign({}, ROSTER_DEFAULTS.rotation!);
    next.velocity = Object.assign({}, ROSTER_DEFAULTS.velocity!);
  }
  for (const k of ROSTER_FIELDS) {
    // Vec fields are handled below - storing the patch ref would alias
    // the decode pool (a pooled slot tracks whichever player decoded
    // LAST), so they fill the entry's own sub-objects instead.
    if (k === 'position' || k === 'rotation' || k === 'velocity') {continue;}
    const key = k as keyof RemotePlayerState;
    (next as unknown as Record<string, unknown>)[k] = patch[key] ?? next[key] ?? ROSTER_DEFAULTS[key];
  }
  mergeVecPatch(next, patch);
  if (!existing) {roster.set(playerId, next);}
}

// Patch-in-place-or-drop for one-off edges - returns false when the
// roster holds no such member (edge for a departed/never-joined player),
// so callers can't manufacture phantom entries by accident.
export function patchRemotePlayer(roster: Map<string, RemotePlayerState>, localPlayerId: string, playerId: string, patch: Partial<RemotePlayerState>): boolean {
  if (!roster.has(playerId)) {return false;}
  upsertRemotePlayer(roster, localPlayerId, playerId, patch);
  return true;
}
