// One world model - the C5 backbone. Every interactive entity kind
// declares itself ONCE here: which fields ride which sync channel
// (sim/edge/echo - same taxonomy as FIELD_CHANNELS) and which wire verbs
// carry its lifecycle. The spawn/gone/hash/diff surfaces are DERIVED
// from this declaration instead of hand-maintained in five places, so
// adding a field or a kind can't drift one lane out of sync with the
// rest - the Nth-copy-of-the-same-drift-bug class.
//
// Migration is incremental: a kind joins the table when its declaration
// is complete, and each consumer (hash diff, snapshot emit, spawn
// payload) moves onto the generated surface one at a time. 'ball' is
// the pilot - its edges and hash inputs already exist, so only the
// declaration is new.

import { sharedNow } from './env.ts';
import { WORLD_MODEL, type KindFieldDecl, type WorldKindDecl } from './worldModelKinds.ts';

export { WORLD_MODEL } from './worldModelKinds.ts';
export type { KindFieldDecl, WorldKindDecl } from './worldModelKinds.ts';
// the signal survives without the flood.
const warnOnceSeen = new Map<string, number>();

/** The emit-side field contract - one body for verbs, roster rows, and
 *  events. An emit that forgets a declared field used to sail out as
 *  null and the client diffs forever; null IS legit when the
 *  declaration names an `absent` sentinel, so only yell for
 *  undeclared-as-absent gaps, and never for explicit-null optionals. */
function emitFields(
  kind: WorldKindDecl,
  label: string,
  fields: KindFieldDecl[] | undefined,
  idField: string,
  vals: Record<string, unknown>,
  msg: Record<string, unknown>,
): void {
  for (const f of fields ?? []) {
    // The id field is declared for documentation but already written -
    // skip it or a vals-less emit would overwrite the id with null.
    if (f.name === idField) {continue;}
    if (!(f.name in vals)) {
      if (f.absent === undefined) {
        warnOnce(`${kind.kind}.${label}:${f.name}`, `[worldModel] ${kind.kind}.${label} emit missing declared field '${f.name}'`);
      }
    } else if (vals[f.name] != null && !wireOk(f.wire, vals[f.name])) {
      warnOnce(`${kind.kind}.${label}:${f.name}!t`, `[worldModel] ${kind.kind}.${label} emit field '${f.name}' wrong type (want ${f.wire})`);
    }
    msg[f.name] = vals[f.name] ?? f.absent ?? null;
  }
}



/** Build a lifecycle payload from the declared field list - the emitter
 *  supplies the values; the declared ORDER and field set own the wire
 *  shape, so a field can't drift into a message the client's handler
 *  never reads. Values absent from `vals` become the declared `absent`
 *  sentinel or null. */
export function verbPayload(
  kind: WorldKindDecl,
  verb: 'spawn' | 'update' | 'gone',
  idField: string,
  id: number | string,
  vals: Record<string, unknown>,
): Record<string, unknown> {
  let fields = kind.goneFields;
  if (verb === 'spawn') {fields = kind.spawnFields;}
  else if (verb === 'update') {fields = kind.updateFields;}
  const msg: Record<string, unknown> = { type: kind.verbs[verb], [idField]: id };
  emitFields(kind, kind.verbs[verb]!, fields, idField, vals, msg);
  return msg;
}
function warnOnce(key: string, text: string): void {
  const now = sharedNow();
  const last = warnOnceSeen.get(key);
  if (last !== undefined && now - last < WARN_ONCE_MS) {return;}
  warnOnceSeen.set(key, now);
  // oxlint-disable-next-line no-console
  console.warn(text);
}


/** Shape check for a declared wire type - presence alone can't catch a
 *  field that arrives as the wrong kind of value. */
function isVec3(v: unknown): boolean {
  const o = v as { x?: unknown; y?: unknown; z?: unknown } | null;
  return typeof o === 'object' && o !== null &&
    typeof o.x === 'number' && typeof o.y === 'number' && typeof o.z === 'number';
}

function isRot(v: unknown): boolean {
  const o = v as { yaw?: unknown; pitch?: unknown } | null;
  return typeof o === 'object' && o !== null &&
    typeof o.yaw === 'number' && typeof o.pitch === 'number';
}

function wireOk(wire: KindFieldDecl['wire'], v: unknown): boolean {
  switch (wire) {
    case 'num': { return typeof v === 'number' && Number.isFinite(v);
    }
    case 'str': { return typeof v === 'string';
    }
    case 'bool': { return typeof v === 'boolean';
    }
    case 'arr': { return Array.isArray(v);
    }
    case 'obj': { return typeof v === 'object' && v !== null;
    }
    case 'vec3': { return isVec3(v);
    }
    case 'rot': { return isRot(v);
    }
    default: { const _exhaustive: never = wire; return _exhaustive; }
}
}



/** One roster row - id plus each declared roster field in order. Same
 *  contract as verbPayload: the declared field set owns the wire shape. */
export function rosterRow(
  kind: WorldKindDecl,
  idField: string,
  id: number | string,
  vals: Record<string, unknown>,
): Record<string, unknown> {
  const row: Record<string, unknown> = { [idField]: id };
  emitFields(kind, 'roster', kind.rosterFields, idField, vals, row);
  return row;
}

/** Inverse of verbPayload for the consumer side: copy each declared
 *  field present on an inbound row into a patch - undefined keys mean
 *  "row didn't carry it, keep the stored value". Copying is the whole
 *  point: a declared field a consumer forgot to read can't drift the
 *  replica away from the wire again. Empty-string counts as absent
 *  (wire never carries it meaningfully); 0/false are real values. */
export function rowPatch(fields: KindFieldDecl[], row: Record<string, unknown>): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const f of fields) {
    const v = row[f.name];
    if (v === undefined || v === null || v === '') {continue;}
    patch[f.name] = v;
  }
  return patch;
}

/** Spawn-half convenience - most emits only need the spawn verb. */
export function spawnPayload(
  kind: WorldKindDecl,
  id: number | string,
  idField: string,
  vals: Record<string, unknown>,
): Record<string, unknown> {
  return verbPayload(kind, 'spawn', idField, id, vals);
}

/** One-off lifecycle notify payload - same contract as verbPayload but
 *  the field list lives under kind.events[type] (deployDown, deployUp). */
export function eventPayload(
  kind: WorldKindDecl,
  type: string,
  idField: string,
  id: number | string,
  vals: Record<string, unknown>,
): Record<string, unknown> {
  const fields = kind.events?.[type];
  const msg: Record<string, unknown> = { type, [idField]: id };
  emitFields(kind, type, fields, idField, vals, msg);
  return msg;
}

/** Which declared field list governs this verb. Flag-style kinds whose
 *  update verb IS the roster broadcast check rows against rosterFields -
 *  there is no per-row updateFields list. */
function resolveVerbFields(kind: WorldKindDecl, verb: string): KindFieldDecl[] | undefined {
  if (verb === 'spawn') {return kind.spawnFields;}
  if (verb === 'update') {return kind.updateFields ?? kind.rosterFields;}
  if (verb === 'gone') {return kind.goneFields;}
  if (verb === 'roster') {return kind.rosterFields;}
  return kind.events?.[verb];
}

type CheckRow = (fs: KindFieldDecl[] | undefined, m: Record<string, unknown>, tag: string) => void;

/** Row-wrapped verbs (tickUpdate's updates[], roster arrays) check each
 *  row - the fields live there, not at message level. Roster feeds pick
 *  the container for THEIR kind: gameState carries every roster, so a
 *  blind first-array pick would check ball rows against player fields. */
const ROSTER_ROWS: Record<string, string> = { ball: 'balls', creature: 'crawlers', flag: 'flags', node: 'nodes', player: 'players', pickup: 'pickups', deploy: 'deployables' };

/** A roster feed may carry several kinds (gameState ships them all) -
 *  sweep every declared container present, not just the caller's. */
function checkRosterPacket(kind: WorldKindDecl, msg: Record<string, unknown>, checkFields: CheckRow): void {
  for (const k of Object.values(WORLD_MODEL)) {
    if (!k.rosterFields || k === kind) {continue;}
    const extra = msg[ROSTER_ROWS[k.kind]!];
    if (Array.isArray(extra)) {
      for (const r of extra) {checkFields(k.rosterFields, r as Record<string, unknown>, `${k.kind} `);}
    }
  }
  const rows = ROSTER_ROWS[kind.kind] ? msg[ROSTER_ROWS[kind.kind]!] : undefined;
  if (Array.isArray(rows)) { for (const r of rows) {checkFields(kind.rosterFields, r as Record<string, unknown>, '');} }
  // The envelope's own fields - the roster containers get row-checked
  // above; this verifies the message-level payload (players[],
  // protocolVersion, map, scores, ...) carries its declared shape.
  if (kind.envelope) {checkFields(kind.envelope, msg, 'env:');}
}

/** Inbound half of the emit guard: a packet that drops a declared field
 *  warns once at dispatch - same contract as verbPayload's emit-side
 *  warn (absent sentinel or optional = fine). Fields the sender legit
 *  omits (`absent` declared) stay quiet. */
export function checkPacket(
  kind: WorldKindDecl,
  verb: 'spawn' | 'update' | 'gone' | (string & {}),
  msg: Record<string, unknown>,
): void {
  const fields = resolveVerbFields(kind, verb);
  const label = verb in kind.verbs ? (kind.verbs as Record<string, string>)[verb]! : verb;
  // One field-list check for every surface - rows, cross-kind roster
  // containers, and envelopes share the contract: absent-declared fields
  // may be missing, null is the wire's absent sentinel, anything else
  // must satisfy wireOk.
  const checkFields = (fs: KindFieldDecl[] | undefined, m: Record<string, unknown>, tag: string): void => {
    for (const f of fs ?? []) {
      if (!(f.name in m)) {
        if (f.absent === undefined) {
          warnOnce(`${kind.kind}.${label}:${tag}${f.name}`, `[worldModel] inbound ${kind.kind}.${label} ${tag}missing declared field '${f.name}'`);
        }
        continue;
      }
      if (m[f.name] != null && !wireOk(f.wire, m[f.name])) {
        warnOnce(`${kind.kind}.${label}:${tag}${f.name}!t`, `[worldModel] inbound ${kind.kind}.${label} ${tag}field '${f.name}' wrong type (want ${f.wire})`);
      }
    }
  };
  const check = (m: Record<string, unknown>): void => checkFields(fields, m, '');
  if (verb === 'roster') {
    checkRosterPacket(kind, msg, checkFields);
    return;
  }
  // Update envelopes (tickUpdate's ack/count keys) wrap the row list -
  // checked before the row branch since updates[] returns early.
  if (verb === 'update' && kind.updateEnvelope) {checkFields(kind.updateEnvelope, msg, 'env:');}
  const rows = msg.updates ?? msg.balls ?? msg.crawlers ?? msg.flags ?? msg.players;
  if (Array.isArray(rows)) { for (const r of rows) {check(r as Record<string, unknown>);} return; }
  check(msg);
}

/** Inbound intent declarations - client→server required fields per
 *  ClientMessage union member. Optional union fields are declared with
 *  `absent` for documentation; only a field with NO absent marker warns
 *  when missing, matching the emit-side contract. A hostile or buggy
 *  client that drops a required field warns once at dispatch instead of
 *  the handler reading `undefined.x` five frames later. */
export interface IntentFieldDecl { name: string; wire?: KindFieldDecl['wire']; absent?: unknown }
export const CLIENT_INTENTS: Record<string, IntentFieldDecl[]> = {
  join: [{ name: 'playerId', wire: 'str' }, { name: 'token', wire: 'str', absent: null }, { name: 'room', wire: 'str', absent: null }, { name: 'mode', wire: 'str', absent: null }, { name: 'perk', wire: 'str', absent: null }, { name: 'armorClass', wire: 'str', absent: null }, { name: 'skill', wire: 'str', absent: null }, { name: 'name', wire: 'str', absent: null }, { name: 'map', wire: 'str', absent: null }, { name: 'bots', wire: 'num', absent: null }, { name: 'unlisted', wire: 'bool', absent: null }, { name: 'noCreatures', wire: 'bool', absent: null }, { name: 'noBalls', wire: 'bool', absent: null }, { name: 'instagib', wire: 'bool', absent: null }, { name: 'gungame', wire: 'bool', absent: null }, { name: 'igun', wire: 'bool', absent: null }, { name: 'spawnHold', wire: 'bool', absent: null }, { name: 'transport', wire: 'str', absent: null }, { name: 'resumeSeq', wire: 'num', absent: null }],
  position: [{ name: 'position', wire: 'vec3' }, { name: 'rotation', wire: 'rot' }, { name: 'velocity', wire: 'vec3' }, { name: 'seq', wire: 'num', absent: null }, { name: 'inputSeq', wire: 'num', absent: null }, { name: 'ping', wire: 'num', absent: null }],
  teleport: [{ name: 'position', wire: 'vec3' }, { name: 'rotation', wire: 'rot' }, { name: 'velocity', wire: 'vec3' }],
  ping: [{ name: 'timestamp', wire: 'num' }],
  pong: [{ name: 'timestamp', wire: 'num' }],
  clientStats: [{ name: 'fps', wire: 'num' }, { name: 'jsMs', wire: 'num' }, { name: 'ping', wire: 'num' }, { name: 'loss', wire: 'num' }, { name: 'jitter', wire: 'num' }, { name: 'renderLagMs', wire: 'num', absent: null }, { name: 'renderLag', wire: 'obj', absent: null }, { name: 'gap', wire: 'num', absent: null }, { name: 'starve', wire: 'num', absent: null }, { name: 'starveMs', wire: 'num', absent: null }, { name: 'drainMsMax', wire: 'num', absent: null }],
  chat: [{ name: 'text', wire: 'str' }, { name: 'team', wire: 'bool', absent: null }, { name: 'vgs', wire: 'str', absent: null }],
  aoeShot: [{ name: 'position', wire: 'vec3' }, { name: 'weaponType', wire: 'num', absent: null }, { name: 'excludeTargetId', wire: 'str', absent: null }, { name: 'projectileId', wire: 'str', absent: null }, { name: 'airtime', wire: 'num', absent: null }, { name: 'power', wire: 'num', absent: null }, { name: 'directHit', wire: 'bool', absent: null }, { name: 'shotId', wire: 'str', absent: null }, { name: 'fireAt', wire: 'num', absent: null }],
  bowDraw: [{ name: 'weaponType', wire: 'num', absent: null }, { name: 'fireAt', wire: 'num', absent: null }],
  shotFired: [{ name: 'weaponType', wire: 'num', absent: null }, { name: 'dir', wire: 'vec3', absent: null }, { name: 'pos', wire: 'vec3', absent: null }, { name: 'vel', wire: 'vec3', absent: null }, { name: 'shotId', wire: 'str', absent: null }, { name: 'fireAt', wire: 'num', absent: null }, { name: 'drawMs', wire: 'num', absent: null }, { name: 'shotSeq', wire: 'num', absent: null }],
  jump: [{ name: 'position', wire: 'vec3' }],
  jetpack: [{ name: 'position', wire: 'vec3' }],
  inputMove: [{ name: 'input', wire: 'obj' }, { name: 'rotation', wire: 'rot' }, { name: 'seq', wire: 'num', absent: null }, { name: 'prev', wire: 'obj', absent: null }],
  projectileDestroy: [{ name: 'projectileId', wire: 'str' }, { name: 'shotId', wire: 'str', absent: null }],
  environmentDamage: [{ name: 'amount', wire: 'num' }, { name: 'attacker', wire: 'str', absent: null }, { name: 'claimSeq', wire: 'num', absent: null }],
  heal: [{ name: 'amount', wire: 'num' }, { name: 'claimSeq', wire: 'num', absent: null }],
  creatureHit: [{ name: 'id', wire: 'num' }, { name: 'damage', wire: 'num' }, { name: 'kx', wire: 'num', absent: null }, { name: 'ky', wire: 'num', absent: null }, { name: 'kz', wire: 'num', absent: null }, { name: 'claimSeq', wire: 'num', absent: null }],
  // crawlerHit carries no knockback - the crawler channel is melee-PvE
  // and the validator drops kx/ky/kz on purpose (see wire.ts).
  crawlerHit: [{ name: 'id', wire: 'num' }, { name: 'damage', wire: 'num' }, { name: 'claimSeq', wire: 'num', absent: null }],
  deploy: [{ name: 'kind', wire: 'str' }, { name: 'position', wire: 'vec3' }, { name: 'vel', wire: 'vec3', absent: null }, { name: 'claimSeq', wire: 'num', absent: null }],
  repair: [{ name: 'targetId', wire: 'num' }, { name: 'claimSeq', wire: 'num', absent: null }],
  skillUse: [{ name: 'claimSeq', wire: 'num', absent: null }],
  loadItem: [{ name: 'weaponType', wire: 'num' }],
  reload: [{ name: 'weaponType', wire: 'num' }],
  slam: [{ name: 'position', wire: 'vec3' }, { name: 'claimSeq', wire: 'num', absent: null }],
  respawn: [{ name: 'hold', wire: 'bool', absent: null }],
  ready: [],
  throwFlag: [],
  tickNack: [],
  snapshotRequest: [],
  projRosterReq: [{ name: 'ids', wire: 'arr' }],
  resync: [],
  classUpdate: [{ name: 'armorClass', wire: 'str' }],
  perkUpdate: [{ name: 'perk', wire: 'str' }, { name: 'perk2', wire: 'str', absent: null }, { name: 'melee', wire: 'str', absent: null }],
  kitUpdate: [{ name: 'kit', wire: 'arr' }],
  held: [{ name: 'weapon', wire: 'num' }],
  switchRoom: [{ name: 'room', wire: 'str', absent: null }, { name: 'mode', wire: 'str', absent: null }, { name: 'map', wire: 'str', absent: null }, { name: 'bots', wire: 'num', absent: null }, { name: 'unlisted', wire: 'bool', absent: null }, { name: 'noCreatures', wire: 'bool', absent: null }, { name: 'noBalls', wire: 'bool', absent: null }, { name: 'instagib', wire: 'bool', absent: null }, { name: 'gungame', wire: 'bool', absent: null }, { name: 'igun', wire: 'bool', absent: null }, { name: 'perkSlots', wire: 'num', absent: null }],
};

// Any warn here repeats per packet/emit - a hostile peer or a broken
// emit inside a per-entity loop would flood the log. Throttle per key so
const WARN_ONCE_MS = 5000;


/** Inbound twin of checkPacket: required intent fields missing from a
 *  client packet warn at dispatch. Message types with no declaration
 *  stay unchecked (e.g. a union member added before its intent lands). */
export function checkIntent(type: string, msg: Record<string, unknown>): void {
  const fields = CLIENT_INTENTS[type];
  if (!fields) {return;}
  for (const f of fields) {
    if (f.name in msg && f.wire && msg[f.name] != null && !wireOk(f.wire, msg[f.name])) {
      warnOnce(`${type}:${f.name}!t`, `[worldModel] inbound intent ${type} field '${f.name}' wrong type (want ${f.wire})`);
    }
    if (!(f.name in msg) && f.absent === undefined) {
      warnOnce(`${type}:${f.name}`, `[worldModel] inbound intent '${type}' missing required field '${f.name}'`);
    }
  }
}

/** Wire-verb → (kind, verb) index for inbound checking - the dispatcher
 *  looks a message type up here instead of mapping verbs by hand. */
const VERB_INDEX = new Map<string, { kind: WorldKindDecl; verb: string }>();
for (const k of Object.values(WORLD_MODEL)) {
  for (const v of ['spawn', 'update', 'gone', 'roster'] as const) {
    if (k.verbs[v]) {VERB_INDEX.set(k.verbs[v]!, { kind: k, verb: v });}
  }
  // Event notifies index under their own wire type, not a verb slot.
  for (const t of Object.keys(k.events ?? {})) {
    VERB_INDEX.set(t, { kind: k, verb: t });
  }
}
export function verbForType(type: string): { kind: WorldKindDecl; verb: string } | undefined {
  return VERB_INDEX.get(type);
}

/** The per-id field tuple a hash-miss diff carries for a kind - the
 *  ORDER comes from the declaration, so the server's emit and the
 *  client's diff can never disagree about which slot is which field. */
export function fieldNames(kind: WorldKindDecl): string[] {
  return kind.fields.map((f): string => f.name);
}

/** Union of a kind's declared field names across the given slots -
 *  consumers derive "every field this kind can carry" instead of
 *  re-listing them (the client player roster's patch list is exactly
 *  spawn ∪ update ∪ roster - a second hand-written list would drift). */
export function declaredFieldNames(
  kind: WorldKindDecl,
  ...slots: ('fields' | 'spawnFields' | 'updateFields' | 'rosterFields' | 'goneFields')[]
): string[] {
  const out: string[] = [];
  for (const s of slots) {
    for (const f of kind[s] ?? []) {
      if (!out.includes(f.name)) {out.push(f.name);}
    }
  }
  return out;
}

/** Quantized position key for replica-lane hashing - 0.5m buckets. Both
 *  ends feed the SAME key shape so wire-format float noise can't phantom
 *  a mismatch; healthy replicas snap bit-identical (serverRest/relaunch),
 *  so a persistent key diff is true positional desync. */
export function posKey(pos: { x: number; y: number; z: number }): string {
  return `${Math.round(pos.x * 2)},${Math.round(pos.y * 2)},${Math.round(pos.z * 2)}`;
}

/** Emit `fields` for every entity in a roster - id first, then each
 *  declared field in declaration order. The tuple's element type is the
 *  declared fields' types; callers cast to their wire slot. */
export function kindFields(kind: WorldKindDecl, roster: Iterable<{ id: number }>): unknown[][] {
  const decls = kind.fields;
  const out: unknown[][] = [];
  for (const e of roster) {
    const r = e as unknown as Record<string, unknown>;
    out.push([e.id, ...decls.map((d): object | null => r[d.name] ?? d.absent ?? null)]);
  }
  return out;
}

/** vec3-ish values compare at the hash's decimeter quantum - a strict
 *  !== on objects would diff every pair forever, and sub-quantum noise
 *  the hash itself ignores must not report as divergence either. */
function fieldValueEq(a: unknown, b: unknown): boolean {
  if (a === b) {return true;}
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {return false;}
  const va = a as { x?: unknown; y?: unknown; z?: unknown };
  const vb = b as { x?: unknown; y?: unknown; z?: unknown };
  if (typeof va.x !== 'number' || typeof va.y !== 'number' || typeof va.z !== 'number'
    || typeof vb.x !== 'number' || typeof vb.y !== 'number' || typeof vb.z !== 'number') {return false;}
  return Math.round(va.x * 10) === Math.round(vb.x * 10)
    && Math.round(va.y * 10) === Math.round(vb.y * 10)
    && Math.round(va.z * 10) === Math.round(vb.z * 10);
}

function fmtFieldVal(v: unknown): string {
  if (v !== null && typeof v === 'object') {
    const o = v as { x?: unknown; y?: unknown; z?: unknown };
    if (typeof o.x === 'number' && typeof o.y === 'number' && typeof o.z === 'number') {
      return `(${o.x.toFixed(1)},${o.y.toFixed(1)},${o.z.toFixed(1)})`;
    }
  }
  return String(v);
}

/** Client half of the hash-miss diff: compare the server's emitted field
 *  tuples against the local replica map by DECLARED field name - the
 *  same list the emit used, so a new hashed field diffs on both ends
 *  automatically. Returns descriptive strings (`#id:missing`,
 *  `#id:stranded`, `#id:field local/remote`). */
export function kindFieldDiffs(
  kind: WorldKindDecl,
  local: Map<number, Record<string, unknown>>,
  serverFields: readonly (readonly unknown[])[] | undefined,
): { diffs: string[]; keys: Set<string> } {
  const diffs: string[] = [];
  const keys = new Set<string>();
  if (!serverFields) {return { diffs, keys };}
  const seen = new Set<number>();
  for (const row of serverFields) {
    const id = row[0] as number;
    seen.add(id);
    const l = local.get(id);
    if (!l) { diffs.push(`#${id}:missing`); keys.add(`${id}:missing`); continue; }
    for (let i = 0; i < kind.fields.length; i += 1) {
      const f = kind.fields[i]!;
      const remote = row[i + 1];
      const lv = l[f.name] ?? f.absent ?? null;
      if (!fieldValueEq(lv, remote ?? f.absent ?? null)) {
        diffs.push(`#${id}:${f.name} ${fmtFieldVal(lv)}/${fmtFieldVal(remote ?? f.absent ?? null)}`);
        keys.add(`${id}:${f.name}`);
      }
    }
  }
  for (const id of local.keys()) {
    if (!seen.has(id)) { diffs.push(`#${id}:stranded`); keys.add(`${id}:stranded`); }
  }
  return { diffs, keys };
}
