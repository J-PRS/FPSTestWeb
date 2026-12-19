// Replay durability policy and journal metadata for ConnectionManager.
// Kept apart from socket lifecycle so the rules that decide what may be
// dropped, replayed, expired, or attributed stay readable as one contract.
import { decodeWireJson, WIRE_JSON, WIRE_TICK, WIRE_TICK_V1, WIRE_TICK_V3, WIRE_TICK_V4, WIRE_TICK_V5, WIRE_PROJSPAWN, WIRE_PROJGONE, WIRE_PROJBOUNCE, WIRE_HIT, WIRE_KILL, WIRE_JUMP, WIRE_JETPACK, WIRE_SHOT, WIRE_E_JUMP, WIRE_E_JET, WIRE_E_LANDED, WIRE_E_SHOT, WIRE_E_KNOCK } from '../../shared/wire.ts';

/** Transient cues -- a muzzle flash, a jump, a knockback shove. A reclaiming
 *  socket replays the journal after possibly seconds of grace; a stale cue
 *  replays as a phantom effect, while skipping it costs nothing because the
 *  reclaim's gameState reseeds every truth these could feed. State events
 *  (joins, kills, flag/deploy/pickup edges, chat) always replay -- they carry
 *  durable fact a snapshot gap would lose. */
export const VOLATILE_TYPES = new Set([
  'playerShot', 'jump', 'jetpack', 'knockback', 'playerHit',
  'projectileCreated', 'projectileDestroyed', 'claimAck',
]);

/** Periodic single-recipient echoes -- journaled, each one burns a slot of
 *  the fixed 1024-frame replay window for a truth only one player needs.
 *  At a full roster (~2Hz echo each) they'd churn the whole window in
 *  ~8-16s and evict broadcast truth (kills, flag edges, chat) a reclaimer
 *  actually misses. A dead socket can't consume them anyway: gameState
 *  reseeds health on reclaim, and live echoes self-repeat at 2Hz. */
// stateHash joins the periodic-echo ban for a second reason: replaying
// a seconds-old hash against a replica that kept moving reads as a
// phantom desync + a spurious heal request, and the probe self-repeats
// every 2s -- nothing a reclaim needs journaled. ping/pong too: each
// replayed ping earns a client pong (a reclaim burst tripped the
// rate limiter) and a stale echo would poison the transit EMA.
// gameState too: it's the largest frame type and a reclaimer's stale
// copy is always superseded by the fresh one sent right after replay --
// journaling it spends roster-sized replay bytes for nothing. uplinkStall
// is likewise a diagnosis of the DEAD lane only: replaying it after the
// reclaim rebuild manufactures a second, false rebuild nudge. intel and
// the roster/snapshot frames are superseding world pictures: the reclaim's
// fresh worldState is the only copy that can be true, so replaying a
// seconds-old one is pure visual pollution.
export const NO_JOURNAL_TYPES = new Set(['yourHealth', 'yourCharge', 'yourAmmo', 'stateHash', 'ping', 'pong', 'srvPing', 'gameState', 'uplinkStall', 'intel', 'projRoster', 'snapshot', 'ballRoster', 'crawlRoster', 'pickupRoster', 'deployRoster']);
export const VOLATILE_TTL_MS = 3000;
/** Binary edges whose loss cannot be papered over by a later periodic
 *  state echo. Projectile keyframes intentionally stay absent: they are
 *  superseding refresh state, while spawn/gone/hit are causal facts. */
export const holdsCriticalBinary = (kind: number | undefined): boolean =>
  kind === WIRE_PROJSPAWN || kind === WIRE_PROJGONE || kind === WIRE_HIT;
const tickBinaryKind = (kind: number | undefined): boolean =>
  kind === WIRE_TICK || kind === WIRE_TICK_V1 || kind === WIRE_TICK_V3 || kind === WIRE_TICK_V4 || kind === WIRE_TICK_V5;
/** Frames worth preserving when a drowned socket's ordered batch is held.
 *  Ticks and keyframes are superseding refresh state: replaying a hundred
 *  stale copies after a 5s blackout would manufacture the rubberband the
 *  hold exists to prevent. Durable JSON/binary facts stay in order. */
export const holdsOutboxFrame = (frame: Uint8Array): boolean => {
  if (tickBinaryKind(frame[1]) || frame[1] === WIRE_PROJBOUNCE) {return false;}
  if (frame[1] !== WIRE_JSON) {return true;}
  const type = /"type":"([^"]+)/.exec(decodeWireJson(frame) ?? '')?.[1];
  return type === undefined || (type !== 'stateHash' && !VOLATILE_TYPES.has(type));
};
/** Cosmetic lines -- notices, chat, warns. Their truth (scores, roster,
 *  gates) reseeds through the reclaim's gameState; the text itself is
 *  presentation, and replaying it re-fires banners + TTS from a dead
 *  tab's past. A short window still catches a brief flap's missed frag
 *  line, an F5 doesn't dump the stale feed. Kill/deploy/flag edges stay
 *  durable -- killCounts ride their deltas with no snapshot echo. */
export const COSMETIC_TTL = new Map<string, number>([['matchNotice', 15_000], ['chat', 15_000], ['serverWarn', 15_000]]);
/** Broadcast JSON whose loss is undesirable but not world-truth critical.
 *  Everything outside this set and outside VOLATILE_TYPES is a durable
 *  lifecycle/edge fact and must drain-or-close rather than silently vanish. */
export const NONCRITICAL_BROADCAST_JSON = new Set(['matchNotice', 'chat', 'serverWarn', 'stateHash']);
export type JournalEntry = { seq: number; data: string | Uint8Array; only?: string; exclude?: string; volatile?: boolean; ttl?: number; at: number; kind?: string };
export type JournalTombstone = Omit<JournalEntry, 'data'>;

const JOURNAL_BIN_KIND: Record<number, string> = {
  [WIRE_PROJSPAWN]: 'projspawn', [WIRE_PROJGONE]: 'projgone', [WIRE_PROJBOUNCE]: 'projbounce',
  [WIRE_HIT]: 'hit', [WIRE_KILL]: 'kill', [WIRE_JUMP]: 'jump', [WIRE_JETPACK]: 'jetpack', [WIRE_SHOT]: 'shot',
  [WIRE_E_JUMP]: 'ejump', [WIRE_E_JET]: 'ejet', [WIRE_E_LANDED]: 'elanded', [WIRE_E_SHOT]: 'eshot', [WIRE_E_KNOCK]: 'knockback',
};
export const journalBinKind = (tag: number | undefined): string => JOURNAL_BIN_KIND[tag ?? -1] ?? `bin${tag ?? '?'}`;
export const journalKindKey = (e: Pick<JournalEntry, 'kind' | 'volatile' | 'ttl'>): string => {
  const kind = (e.kind ?? 'unknown').replaceAll(':', '.');
  let lane = 'd';
  if (e.volatile === true) {lane = 'v';}
  else if (e.ttl !== undefined) {lane = 'c';}
  return `${lane}.${kind}`;
};
export const journalExpired = (e: Pick<JournalEntry, 'ttl' | 'at'>, now: number): boolean =>
  e.ttl !== undefined && now - e.at > e.ttl;
