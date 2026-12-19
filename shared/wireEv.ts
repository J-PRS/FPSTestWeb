/* oxlint-disable no-plusplus, no-useless-assignment -- byte-codec cursor idiom:
 * one dense line per byte field - what makes the codec verifiable against the
 * format table. Roundtrip-pinned by wire tests. */

/** S->C event relay codecs: hit/knock/kill/shot/proj family - the
 *  wireId+pos frames decoded through the normal message() dispatch.
 *  Split from wire.ts when the codec outgrew the file cap; format-table
 *  comments move with their frames. */

import { MAGIC, ENC, DEC, evScratch, WIRE_BALLBATCH, WIRE_BALLSEG, WIRE_E_KNOCK, WIRE_E_SHOT, WIRE_HIT, WIRE_KILL, WIRE_PROJBOUNCE, WIRE_PROJGONE, WIRE_PROJSPAWN, type WireVec3 } from './wireCore.js';

/** S→C playerHit - the hot combat event (~160B JSON → ~20B). Ids are
 *  room wireIds (u16); shooterWid 0 = 'environment'. Presence flags
 *  cover armor/shotId/gd - the same optional fields the JSON carries. */
export interface WireHit { targetWid: number; shooterWid: number; damage: number; health: number; armor?: number; seq?: number; shotId?: string; gd?: number; lane?: string; serverMs?: number; weapon?: number; br?: number }
/** lane byte enum - which validation lane paid the hit. 0 absent. */
const LANE_ID: Record<string, number> = { body: 1, wake: 2, splash: 3, topup: 4 };
const LANE_NAME = ['', 'body', 'wake', 'splash', 'topup'];

function hitLen(h: WireHit, sid: Uint8Array | null, laneByte: number): number {
  return 15 + (h.armor === undefined ? 0 : 4) + (h.seq === undefined ? 0 : 4) + (sid ? 1 + sid.length : 0) + (h.gd === undefined ? 0 : 4) + (laneByte ? 1 : 0) + (h.serverMs === undefined ? 0 : 4) + (h.weapon === undefined ? 0 : 1) + (h.br === undefined ? 0 : 4);
}

function hitFlags(h: WireHit, sid: Uint8Array | null, laneByte: number): number {
  return (h.armor === undefined ? 0 : 1) | (h.seq === undefined ? 0 : 2) | (sid ? 4 : 0) | (h.gd === undefined ? 0 : 8) | (laneByte ? 16 : 0) | (h.serverMs === undefined ? 0 : 32) | (h.weapon === undefined ? 0 : 64) | (h.br === undefined ? 0 : 128);
}

function writeHitTail(dv: DataView, u8: Uint8Array, h: WireHit, sid: Uint8Array | null, laneByte: number): void {
  const b = u8.byteOffset;
  let o = 15;
  if (h.armor !== undefined) {dv.setFloat32(b + o, h.armor, true); o += 4;}
  if (h.seq !== undefined) {dv.setUint32(b + o, h.seq >>> 0, true); o += 4;}
  if (sid) {u8[o] = sid.length; u8.set(sid, o + 1); o += 1 + sid.length;}
  if (h.gd !== undefined) {dv.setFloat32(b + o, h.gd, true); o += 4;}
  if (laneByte) {u8[o] = laneByte; o += 1;}
  if (h.serverMs !== undefined) {dv.setUint32(b + o, h.serverMs >>> 0, true); o += 4;}
  if (h.weapon !== undefined) {u8[o] = h.weapon & 0xFF; o += 1;}
  if (h.br !== undefined) {dv.setFloat32(b + o, h.br, true);}
}

export function encodeHit(h: WireHit): Uint8Array {
  const sid = h.shotId ? ENC.encode(h.shotId) : null;
  const laneByte = h.lane === undefined ? 0 : (LANE_ID[h.lane] ?? 0);
  const len = hitLen(h, sid, laneByte);
  const { u8, dv } = evScratch(len);
  const b = u8.byteOffset;
  u8[0] = MAGIC; u8[1] = WIRE_HIT;
  dv.setUint16(b + 2, h.targetWid, true); dv.setUint16(b + 4, h.shooterWid, true);
  dv.setFloat32(b + 6, h.damage, true); dv.setFloat32(b + 10, h.health, true);
  u8[14] = hitFlags(h, sid, laneByte);
  writeHitTail(dv, u8, h, sid, laneByte);
  return u8.subarray(0, len);
}

function hitOptF32(d: DataView, u8: Uint8Array, oIn: number, on: boolean): { v?: number; o: number } | null {
  if (!on) {return { o: oIn };}
  if (oIn + 4 > u8.length) {return null;}
  return { v: d.getFloat32(oIn, true), o: oIn + 4 };
}

function hitOptU32(d: DataView, u8: Uint8Array, oIn: number, on: boolean): { v?: number; o: number } | null {
  if (!on) {return { o: oIn };}
  if (oIn + 4 > u8.length) {return null;}
  return { v: d.getUint32(oIn, true), o: oIn + 4 };
}

function hitOptShot(u8: Uint8Array, oIn: number, on: boolean): { v?: string; o: number } | null {
  if (!on) {return { o: oIn };}
  if (oIn + 1 > u8.length) {return null;}
  const n = u8[oIn]!;
  if (oIn + 1 + n > u8.length) {return null;}
  return { v: DEC.decode(u8.subarray(oIn + 1, oIn + 1 + n)), o: oIn + 1 + n };
}

function hitOptLane(u8: Uint8Array, oIn: number, on: boolean): { v?: string; o: number } | null {
  if (!on) {return { o: oIn };}
  if (oIn + 1 > u8.length) {return null;}
  const ln = u8[oIn]!;
  return { v: ln > 0 && ln < LANE_NAME.length ? LANE_NAME[ln] : undefined, o: oIn + 1 };
}

function hitOptU8(u8: Uint8Array, oIn: number, on: boolean): { v?: number; o: number } | null {
  if (!on) {return { o: oIn };}
  if (oIn + 1 > u8.length) {return null;}
  return { v: u8[oIn], o: oIn + 1 };
}

export function decodeHit(u8: Uint8Array): WireHit | null {
  if (u8.length < 15 || u8[0] !== MAGIC || u8[1] !== WIRE_HIT) {return null;}
  const d = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const flags = u8[14]!;
  const r: WireHit = {
    targetWid: d.getUint16(2, true), shooterWid: d.getUint16(4, true),
    damage: d.getFloat32(6, true), health: d.getFloat32(10, true),
  };
  if (!Number.isFinite(r.damage + r.health)) {return null;}
  const armor = hitOptF32(d, u8, 15, (flags & 1) !== 0); if (!armor) {return null;}
  const seq = hitOptU32(d, u8, armor.o, (flags & 2) !== 0); if (!seq) {return null;}
  const shotId = hitOptShot(u8, seq.o, (flags & 4) !== 0); if (!shotId) {return null;}
  const gd = hitOptF32(d, u8, shotId.o, (flags & 8) !== 0); if (!gd) {return null;}
  const lane = hitOptLane(u8, gd.o, (flags & 16) !== 0); if (!lane) {return null;}
  const serverMs = hitOptU32(d, u8, lane.o, (flags & 32) !== 0); if (!serverMs) {return null;}
  const weapon = hitOptU8(u8, serverMs.o, (flags & 64) !== 0); if (!weapon) {return null;}
  const br = hitOptF32(d, u8, weapon.o, (flags & 128) !== 0); if (!br) {return null;}
  r.armor = armor.v; r.seq = seq.v; r.shotId = shotId.v;
  r.gd = gd.v; r.lane = lane.v; r.serverMs = serverMs.v;
  if (weapon.v !== undefined) {r.weapon = weapon.v;}
  if (br.v !== undefined) {r.br = br.v;}
  return r;
}

// ---- S→C binary event relays (the wireId+pos family - same pattern as
// WIRE_HIT, decoded through the normal message() dispatch) ----


/** jump / jetpack relay (+ landed carries a f32 impact trailing the pos). */
export function encodeWidPos(kind: number, wid: number, pos: WireVec3, extra?: number): Uint8Array {
  const len = extra === undefined ? 16 : 20;
  const { u8, dv } = evScratch(len);
  const b = u8.byteOffset;
  u8[0] = MAGIC; u8[1] = kind;
  dv.setUint16(b + 2, wid, true);
  dv.setFloat32(b + 4, pos.x, true); dv.setFloat32(b + 8, pos.y, true); dv.setFloat32(b + 12, pos.z, true);
  if (extra !== undefined) {dv.setFloat32(b + 16, extra, true);}
  return u8.subarray(0, len);
}

export function decodeWidPos(u8: Uint8Array, kind: number): { wid: number; pos: WireVec3; extra?: number } | null {
  if (u8.length < 16 || u8[0] !== MAGIC || u8[1] !== kind) {return null;}
  const d = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const x = d.getFloat32(4, true), y = d.getFloat32(8, true), z = d.getFloat32(12, true);
  if (!Number.isFinite(x + y + z)) {return null;}
  const r: { wid: number; pos: WireVec3; extra?: number } = { wid: d.getUint16(2, true), pos: { x, y, z } };
  if (u8.length >= 20) {
    const extra = d.getFloat32(16, true);
    if (Number.isFinite(extra)) {r.extra = extra;}
  }
  return r;
}

/** playerShot cosmetic relay - pos/dir presence flags mirror the JSON. */
export function encodeShotEv(wid: number, weaponType: number | undefined, pos?: WireVec3, dir?: WireVec3): Uint8Array {
  const len = 6 + (pos ? 12 : 0) + (dir ? 12 : 0);
  const { u8, dv } = evScratch(len);
  const b = u8.byteOffset;
  u8[0] = MAGIC; u8[1] = WIRE_E_SHOT;
  dv.setUint16(b + 2, wid, true);
  u8[4] = (weaponType ?? 0xFF) & 0xFF;
  u8[5] = (pos ? 1 : 0) | (dir ? 2 : 0);
  let o = 6;
  if (pos) {dv.setFloat32(b + o, pos.x, true); dv.setFloat32(b + o + 4, pos.y, true); dv.setFloat32(b + o + 8, pos.z, true); o += 12;}
  if (dir) {dv.setFloat32(b + o, dir.x, true); dv.setFloat32(b + o + 4, dir.y, true); dv.setFloat32(b + o + 8, dir.z, true); o += 12;}
  return u8.subarray(0, len);
}

export function decodeShotEv(u8: Uint8Array): { wid: number; weaponType?: number; pos?: WireVec3; dir?: WireVec3 } | null {
  if (u8.length < 6 || u8[0] !== MAGIC || u8[1] !== WIRE_E_SHOT) {return null;}
  const d = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const [, , , , wtB, flags = 0] = u8;
  const r: { wid: number; weaponType?: number; pos?: WireVec3; dir?: WireVec3 } = { wid: d.getUint16(2, true) };
  if (wtB !== 0xFF) {r.weaponType = wtB;}
  let o = 6;
  if (flags & 1) {
    if (o + 12 > u8.length) {return null;}
    const x = d.getFloat32(o, true), y = d.getFloat32(o + 4, true), z = d.getFloat32(o + 8, true);
    if (!Number.isFinite(x + y + z)) {return null;}
    r.pos = { x, y, z }; o += 12;
  }
  if (flags & 2) {
    if (o + 12 > u8.length) {return null;}
    const x = d.getFloat32(o, true), y = d.getFloat32(o + 4, true), z = d.getFloat32(o + 8, true);
    if (!Number.isFinite(x + y + z)) {return null;}
    r.dir = { x, y, z };
  }
  return r;
}

/** knockback - victim-only send: wid + pos + force + pull/yank flags. */
export function encodeKnock(wid: number, pos: WireVec3, force: number, pull?: boolean, yank?: boolean, serverMs?: number): Uint8Array {
  const len = serverMs === undefined ? 21 : 25;
  const { u8, dv } = evScratch(len);
  const b = u8.byteOffset;
  u8[0] = MAGIC; u8[1] = WIRE_E_KNOCK;
  dv.setUint16(b + 2, wid, true);
  dv.setFloat32(b + 4, pos.x, true); dv.setFloat32(b + 8, pos.y, true); dv.setFloat32(b + 12, pos.z, true);
  dv.setFloat32(b + 16, force, true);
  u8[20] = (pull ? 1 : 0) | (yank ? 2 : 0);
  if (serverMs !== undefined) {dv.setUint32(b + 21, serverMs >>> 0, true);}
  return u8.subarray(0, len);
}

export function decodeKnock(u8: Uint8Array): { wid: number; pos: WireVec3; force: number; pull?: boolean; yank?: boolean; serverMs?: number } | null {
  if (u8.length < 21 || u8[0] !== MAGIC || u8[1] !== WIRE_E_KNOCK) {return null;}
  const d = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const x = d.getFloat32(4, true), y = d.getFloat32(8, true), z = d.getFloat32(12, true);
  const force = d.getFloat32(16, true);
  if (!Number.isFinite(x + y + z + force)) {return null;}
  const flags = u8[20]!;
  const serverMs = u8.length >= 25 ? d.getUint32(21, true) : undefined;
  return { wid: d.getUint16(2, true), pos: { x, y, z }, force, ...(flags & 1 ? { pull: true } : {}), ...(flags & 2 ? { yank: true } : {}), ...(serverMs === undefined ? {} : { serverMs }) };
}

export interface WireKill { shooterWid: number; targetWid: number; weapon?: number; streak?: number; air?: number; steal?: boolean; direct?: boolean; at?: { x: number; y: number; z: number }; serverMs?: number }

/** playerKill - durable journal event: shooter/target wireIds + optional
 *  weapon (0xFF = none), streak u16, air f32, steal bit. */
function killLen(k: WireKill): number {
  return 8 + (k.streak === undefined ? 0 : 2) + (k.air === undefined ? 0 : 4) + (k.at === undefined ? 0 : 12) + (k.serverMs === undefined ? 0 : 4);
}

function killFlags(k: WireKill): number {
  return (k.streak === undefined ? 0 : 1) | (k.air === undefined ? 0 : 2) | (k.steal ? 4 : 0) | (k.at === undefined ? 0 : 8) | (k.direct ? 16 : 0) | (k.serverMs === undefined ? 0 : 32);
}

function writeKillTail(dv: DataView, u8: Uint8Array, k: WireKill): void {
  const b = u8.byteOffset;
  let o = 8;
  if (k.streak !== undefined) {dv.setUint16(b + o, k.streak, true); o += 2;}
  if (k.air !== undefined) {dv.setFloat32(b + o, k.air, true); o += 4;}
  if (k.at !== undefined) {
    dv.setFloat32(b + o, k.at.x, true); dv.setFloat32(b + o + 4, k.at.y, true); dv.setFloat32(b + o + 8, k.at.z, true);
    o += 12;
  }
  if (k.serverMs !== undefined) {dv.setUint32(b + o, k.serverMs >>> 0, true);}
}

export function encodeKill(k: WireKill): Uint8Array {
  const len = killLen(k);
  const { u8, dv } = evScratch(len);
  const b = u8.byteOffset;
  u8[0] = MAGIC; u8[1] = WIRE_KILL;
  dv.setUint16(b + 2, k.shooterWid, true); dv.setUint16(b + 4, k.targetWid, true);
  u8[6] = (k.weapon ?? 0xFF) & 0xFF;
  u8[7] = killFlags(k);
  writeKillTail(dv, u8, k);
  return u8.subarray(0, len);
}

export function decodeKill(u8: Uint8Array): WireKill | null {
  if (u8.length < 8 || u8[0] !== MAGIC || u8[1] !== WIRE_KILL) {return null;}
  const d = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const [, , , , , , weaponByte = 0xFF, flags = 0] = u8;
  const r: WireKill = {
    shooterWid: d.getUint16(2, true), targetWid: d.getUint16(4, true),
  };
  if (flags & 16) {r.direct = true;}
  if (weaponByte !== 0xFF) {r.weapon = weaponByte;}
  return decodeKillExt(d, u8, flags, r) ? r : null;
}

/** Flag-gated trailing sections: bit 1 streak u16, bit 2 airtime f32,
 *  bit 4 steal marker, bit 8 kill position 3xf32. Each bounds-checked
 *  before read - a truncated frame is a null, never a partial. */
function decodeKillExt(d: DataView, u8: Uint8Array, flags: number, r: WireKill): boolean {
  let o = 8;
  if (flags & 1) {if (o + 2 > u8.length) {return false;} r.streak = d.getUint16(o, true); o += 2;}
  if (flags & 2) {if (o + 4 > u8.length) {return false;} const air = d.getFloat32(o, true); if (!Number.isFinite(air)) {return false;} r.air = air; o += 4;}
  if (flags & 4) {r.steal = true;}
  if (flags & 8) {
    if (o + 12 > u8.length) {return false;}
    const at = { x: d.getFloat32(o, true), y: d.getFloat32(o + 4, true), z: d.getFloat32(o + 8, true) };
    if (!Number.isFinite(at.x + at.y + at.z)) {return false;}
    r.at = at;
    o += 12;
  }
  if (flags & 32) {if (o + 4 > u8.length) {return false;} r.serverMs = d.getUint32(o, true);}
  return true;
}

export interface WireProjSpawn {
  projId: number;          // numeric tail of 'sp-N'
  ownerWireId: number;     // room wireId - receiver resolves via its roster
  weaponType: number;
  pellet: number | undefined;
  age: number;             // server shell age (lagS) at emit
  t: number;               // server wall ms - client computes transit via clockOffset
  position: WireVec3;
  velocity: WireVec3;
  shotId: string | undefined; // owner's bind nonce - meaningless to others
  /** Shell variant (PROJVAR_*): a spawn-time modifier the replica must
   *  show - e.g. a chambered spear's charged trail. Trailing byte so
   *  old readers round-trip clean (fizzle set the precedent). */
  variant?: number;
  /** Owner's bloom counter AFTER this shot's tick - the authority's
   *  truth the client re-locks to when its predicted count skewed
   *  (dropped/expired claims). Trailing uint32, same trailing-extension
   *  contract as variant: old readers stop before it, new readers on
   *  old servers see undefined. Meaningless for non-owners. */
  bloomSeq?: number;
}

export function encodeProjSpawn(s: WireProjSpawn): Uint8Array {
  const sid = s.shotId === undefined ? null : ENC.encode(s.shotId);
  // variant without a shotId still needs the sid-length byte (0) or the
  // trailing variant reads as a 1-char nonce - keep the layout aligned.
  // Trailing slots are positional: bloomSeq sits after the variant byte,
  // variant after the sid-length byte - a present later field forces its
  // earlier slots to exist (zeroed) or the frame misaligns.
  const needSidLen = sid || s.variant !== undefined || s.bloomSeq !== undefined;
  const needVariant = s.variant !== undefined || s.bloomSeq !== undefined;
  const len = 46 + (needSidLen ? 1 + (sid?.length ?? 0) : 0) + (needVariant ? 1 : 0) + (s.bloomSeq === undefined ? 0 : 4);
  const { u8, dv } = evScratch(len);
  const b = u8.byteOffset;
  let o = 0;
  u8[o++] = MAGIC; u8[o++] = WIRE_PROJSPAWN;
  dv.setUint32(b + o, s.projId >>> 0, true); o += 4;
  dv.setUint16(b + o, s.ownerWireId, true); o += 2;
  u8[o++] = s.weaponType & 0xFF;
  u8[o++] = s.pellet === undefined ? 0xFF : s.pellet & 0xFF;
  dv.setFloat32(b + o, s.age, true); o += 4;
  dv.setFloat64(b + o, s.t, true); o += 8;
  dv.setFloat32(b + o, s.position.x, true); dv.setFloat32(b + o + 4, s.position.y, true); dv.setFloat32(b + o + 8, s.position.z, true); o += 12;
  dv.setFloat32(b + o, s.velocity.x, true); dv.setFloat32(b + o + 4, s.velocity.y, true); dv.setFloat32(b + o + 8, s.velocity.z, true); o += 12;
  writeProjTrail(u8, dv, b, o, s, sid);
  return u8.subarray(0, len);
}

/** Trailing extension slots, positional: sid-length byte first (0 when
 *  a later field forces the slot), then the variant byte, then the
 *  bloomSeq uint32 - a present later field forces its earlier slots to
 *  exist (zeroed) or the frame misaligns. Same trailing-extension
 *  contract as fizzle: old readers stop before it, new readers on old
 *  servers see undefined. */
function writeProjTrail(u8: Uint8Array, dv: DataView, b: number, oIn: number, s: WireProjSpawn, sid: Uint8Array | null): void {
  let o = oIn;
  const needSidLen = sid || s.variant !== undefined || s.bloomSeq !== undefined;
  const needVariant = s.variant !== undefined || s.bloomSeq !== undefined;
  if (sid) { u8[o++] = sid.length; u8.set(sid, o); o += sid.length; }
  else if (needSidLen) {u8[o++] = 0;}
  if (s.variant !== undefined) {u8[o++] = s.variant & 0xFF;}
  else if (needVariant) {u8[o++] = 0;}
  if (s.bloomSeq !== undefined) {
    dv.setUint32(b + o, s.bloomSeq >>> 0, true);
  }
}

export function decodeProjSpawn(u8: Uint8Array): WireProjSpawn | null {
  if (u8.length < 46 || u8[0] !== MAGIC || u8[1] !== WIRE_PROJSPAWN) {return null;}
  const d = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let o = 2;
  const projId = d.getUint32(o, true); o += 4;
  const ownerWireId = d.getUint16(o, true); o += 2;
  const weaponType = d.getUint8(o++);
  const pelletB = d.getUint8(o++);
  const age = d.getFloat32(o, true); o += 4;
  const t = d.getFloat64(o, true); o += 8;
  const position = { x: d.getFloat32(o, true), y: d.getFloat32(o + 4, true), z: d.getFloat32(o + 8, true) }; o += 12;
  const velocity = { x: d.getFloat32(o, true), y: d.getFloat32(o + 4, true), z: d.getFloat32(o + 8, true) }; o += 12;
  let shotId: string | undefined;
  if (o < u8.length) {
    const n = d.getUint8(o++);
    if (o + n > u8.length) {return null;}
    shotId = DEC.decode(u8.subarray(o, o + n)); o += n;
  }
  const variant = o < u8.length ? d.getUint8(o) : undefined;
  if (variant !== undefined) {o += 1;}
  const bloomSeq = o + 4 <= u8.length ? d.getUint32(o, true) : undefined;
  if (!Number.isFinite(age + t) ||
      !Number.isFinite(position.x + position.y + position.z) ||
      !Number.isFinite(velocity.x + velocity.y + velocity.z)) {return null;}
  return { projId, ownerWireId, weaponType, pellet: pelletB === 0xFF ? undefined : pelletB, age, t, position, velocity, shotId, variant, bloomSeq };
}

export interface WireProjGone {
  projId: number;
  age: number;
  position: WireVec3;
  shotId: string | undefined;
  /** Chambered fizzle: the shell faded on a refire - remove it without
   *  blast VFX/audio, damage, or chain pops. Trailing byte so old
   *  readers (and fuzz seeds) round-trip clean. */
  fizzle?: boolean;
  /** Planted corpse (stats.plants): the authority left the shell's body
   *  reclaimable at this contact - replicas embed instead of popping.
   *  Trailing cause byte 2; old readers see a normal despawn, which is
   *  the honest fallback (vanish) anyway. */
  planted?: boolean;
  /** Body contact (vs terrain) - trailing flags byte bit0 after the
   *  cause byte. Diagnostics only: lets trajDiv split server-truth
   *  body contacts from world contacts honestly. */
  hit?: boolean;
  /** Swept contact fraction inside the server integration step (0=start,
   *  1=end). Terminal truth is otherwise only tick-boundary truth: victim
   *  forensics cannot reconstruct the exact hit epoch from a corpse that
   *  names where but not when contact happened. Positional trailing slots
   *  mean a contactT frame also carries the cause/flags bytes. */
  contactT?: number;
  /** Absolute milliseconds before the terminal tick/spawn batch end at
   *  which contact happened. contactT is a fraction of a variable-length
   *  measured step, so exact victim epochs need this back-offset too. */
  contactBackMs?: number;
}

function projGoneTailPlan(g: WireProjGone): { cause: number; needCause: boolean; needFlags: boolean; len: number } {
  let cause = 0;
  if (g.fizzle) {cause = 1;} else if (g.planted) {cause = 2;}
  const needCause = cause !== 0 || g.hit !== undefined || g.contactT !== undefined || g.contactBackMs !== undefined;
  const needFlags = g.hit !== undefined || g.contactT !== undefined || g.contactBackMs !== undefined;
  return { cause, needCause, needFlags, len: (needCause ? 1 : 0) + (needFlags ? 1 : 0) + (g.contactT === undefined ? 0 : 4) + (g.contactBackMs === undefined ? 0 : 4) };
}

export function encodeProjGone(g: WireProjGone): Uint8Array {
  const sid = g.shotId === undefined ? null : ENC.encode(g.shotId);
  const tail = projGoneTailPlan(g);
  const len = 22 + (sid ? 1 + sid.length : 0) + tail.len;
  const { u8, dv } = evScratch(len);
  const b = u8.byteOffset;
  let o = 0;
  u8[o++] = MAGIC; u8[o++] = WIRE_PROJGONE;
  dv.setUint32(b + o, g.projId >>> 0, true); o += 4;
  dv.setFloat32(b + o, g.age, true); o += 4;
  dv.setFloat32(b + o, g.position.x, true); dv.setFloat32(b + o + 4, g.position.y, true); dv.setFloat32(b + o + 8, g.position.z, true); o += 12;
  if (sid) { u8[o] = sid.length; o += 1; u8.set(sid, o); o += sid.length; }
  if (tail.needCause) { u8[o] = tail.cause; o += 1; }
  if (tail.needFlags) { u8[o] = g.hit ? 1 : 0; o += 1; }
  if (g.contactT !== undefined) {dv.setFloat32(b + o, g.contactT, true); o += 4;}
  if (g.contactBackMs !== undefined) {dv.setFloat32(b + o, g.contactBackMs, true);}
  return u8.subarray(0, len);
}

function tailByte(d: DataView, u8: Uint8Array, o: number): number {
  return o < u8.length ? d.getUint8(o) : 0;
}

function decodeProjGoneTail(d: DataView, u8: Uint8Array, start: number): { fizzle: boolean; planted: boolean; hit: true | undefined; contactT: number | undefined; contactBackMs: number | undefined } {
  let o = start;
  const cause = tailByte(d, u8, o); o += Number(o < u8.length);
  const flags = tailByte(d, u8, o); o += Number(o < u8.length);
  let contactT: number | undefined;
  let contactBackMs: number | undefined;
  if (o + 4 <= u8.length) {contactT = d.getFloat32(o, true); o += 4;}
  if (o + 4 <= u8.length) {contactBackMs = d.getFloat32(o, true);}
  if (contactT !== undefined && (!Number.isFinite(contactT) || contactT < 0 || contactT > 1)) {contactT = undefined;}
  if (contactBackMs !== undefined && (!Number.isFinite(contactBackMs) || contactBackMs < 0 || contactBackMs > 5000)) {contactBackMs = undefined;}
  return { fizzle: cause === 1, planted: cause === 2, hit: (flags & 1) !== 0 || undefined, contactT, contactBackMs };
}

export function decodeProjGone(u8: Uint8Array): WireProjGone | null {
  if (u8.length < 22 || u8[0] !== MAGIC || u8[1] !== WIRE_PROJGONE) {return null;}
  const d = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let o = 2;
  const projId = d.getUint32(o, true); o += 4;
  const age = d.getFloat32(o, true); o += 4;
  const position = { x: d.getFloat32(o, true), y: d.getFloat32(o + 4, true), z: d.getFloat32(o + 8, true) }; o += 12;
  let shotId: string | undefined;
  if (o < u8.length) {
    const n = d.getUint8(o++);
    if (o + n > u8.length) {return null;}
    shotId = DEC.decode(u8.subarray(o, o + n)); o += n;
  }
  if (!Number.isFinite(age) || !Number.isFinite(position.x + position.y + position.z)) {return null;}
  return { projId, age, position, shotId, ...decodeProjGoneTail(d, u8, o) };
}

export interface WireProjBounce {
  projId: number;
  age: number;             // server shell age AT the bounce contact
  t: number;               // server wall ms - client derives epoch via clockOffset
  position: WireVec3;      // post-depenetration position (one radius off the surface)
  velocity: WireVec3;      // post-reflection velocity - all scale/fuse adjustments applied
}

export function encodeProjBounce(bnc: WireProjBounce): Uint8Array {
  const len = 42;
  const { u8, dv } = evScratch(len);
  const b = u8.byteOffset;
  let o = 0;
  u8[o++] = MAGIC; u8[o++] = WIRE_PROJBOUNCE;
  dv.setUint32(b + o, bnc.projId >>> 0, true); o += 4;
  dv.setFloat32(b + o, bnc.age, true); o += 4;
  dv.setFloat64(b + o, bnc.t, true); o += 8;
  dv.setFloat32(b + o, bnc.position.x, true); dv.setFloat32(b + o + 4, bnc.position.y, true); dv.setFloat32(b + o + 8, bnc.position.z, true); o += 12;
  dv.setFloat32(b + o, bnc.velocity.x, true); dv.setFloat32(b + o + 4, bnc.velocity.y, true); dv.setFloat32(b + o + 8, bnc.velocity.z, true); o += 12;
  return u8.subarray(0, len);
}

export function decodeProjBounce(u8: Uint8Array): WireProjBounce | null {
  if (u8.length < 42 || u8[0] !== MAGIC || u8[1] !== WIRE_PROJBOUNCE) {return null;}
  const d = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let o = 2;
  const projId = d.getUint32(o, true); o += 4;
  const age = d.getFloat32(o, true); o += 4;
  const t = d.getFloat64(o, true); o += 8;
  const position = { x: d.getFloat32(o, true), y: d.getFloat32(o + 4, true), z: d.getFloat32(o + 8, true) }; o += 12;
  const velocity = { x: d.getFloat32(o, true), y: d.getFloat32(o + 4, true), z: d.getFloat32(o + 8, true) }; o += 12;
  if (!Number.isFinite(age + t) ||
      !Number.isFinite(position.x + position.y + position.z) ||
      !Number.isFinite(velocity.x + velocity.y + velocity.z)) {return null;}
  return { projId, age, t, position, velocity };
}


export function encodeBallBatch(segs: Uint8Array[]): Uint8Array {
  let n = 4; // magic + kind + count
  for (const s of segs) {n += s.byteLength;}
  const out = new Uint8Array(n);
  const d = new DataView(out.buffer);
  d.setUint8(0, MAGIC); d.setUint8(1, WIRE_BALLBATCH); d.setUint16(2, segs.length, true);
  let o = 4;
  for (const s of segs) { out.set(s, o); o += s.byteLength; }
  return out;
}

/** Parse one batch member at `off`; consumed = seg's own wire length. */
// ---- S→C ballSegment (highest-rate event: every bounce/heartbeat) ----

const SEG_KINDS = ['bounce', 'lunge', 'enrage', 'stall', 'teleport', 'spawn', 'knockback', 'hit', 'segment'] as const;
const segKindIdx = new Map<string, number>(SEG_KINDS.map((k, i) => [k, i]));

export interface WireBallSegment {
  id: number;
  kind: string;
  position: WireVec3;
  velocity: WireVec3;
  enraged: boolean;
  targetId: string | null;
  tp: WireVec3 | null;
  et: number;     // enrageTimer, seconds
  slowT: number;  // stall timer, seconds
  damp: boolean;  // dampNextBounce
  t: number;      // server sim time
}

/** ~46B fixed + optional fields vs ~140B+ JSON. */
export function encodeBallSegment(s: WireBallSegment): Uint8Array {
  const idBytes = s.targetId === null ? null : ENC.encode(s.targetId);
  const buf = new ArrayBuffer(56 + (idBytes ? 1 + idBytes.length : 0));
  const u8 = new Uint8Array(buf);
  const d = new DataView(buf);
  let o = 0;
  d.setUint8(((o += 1) - 1), MAGIC);
  d.setUint8(((o += 1) - 1), WIRE_BALLSEG);
  d.setUint32(o, s.id >>> 0, true); o += 4;
  d.setUint8(((o += 1) - 1), segKindIdx.get(s.kind) ?? 0);
  d.setFloat32(o, s.t, true); o += 4;
  d.setFloat32(o, s.position.x, true); o += 4;
  d.setFloat32(o, s.position.y, true); o += 4;
  d.setFloat32(o, s.position.z, true); o += 4;
  d.setFloat32(o, s.velocity.x, true); o += 4;
  d.setFloat32(o, s.velocity.y, true); o += 4;
  d.setFloat32(o, s.velocity.z, true); o += 4;
  d.setUint8(((o += 1) - 1),
    (s.enraged ? 1 : 0) | (s.damp ? 2 : 0) | (s.tp ? 4 : 0) | (idBytes ? 8 : 0));
  // Float32, not tenths: the client replays the pull with these timers and
  // ±0.05s of quantization error compounds into meters of divergence at
  // bounces - the last mid-leg mismatch after grid-locking.
  d.setFloat32(o, s.et, true); o += 4;
  d.setFloat32(o, s.slowT, true); o += 4;
  if (s.tp) {
    d.setFloat32(o, s.tp.x, true); o += 4;
    d.setFloat32(o, s.tp.y, true); o += 4;
    d.setFloat32(o, s.tp.z, true); o += 4;
  }
  if (idBytes) {
    d.setUint8(((o += 1) - 1), idBytes.length);
    u8.set(idBytes, o); o += idBytes.length;
  }
  return new Uint8Array(buf, 0, o);
}

export function decodeBallSegment(u8: Uint8Array): WireBallSegment | null {
  return decodeBallSegmentAt(u8, 0)?.seg ?? null;
}

export function decodeBallSegmentAt(u8: Uint8Array, off: number): { seg: WireBallSegment; next: number } | null {
  if (u8.length - off < 44 || u8[off] !== MAGIC || u8[off + 1] !== WIRE_BALLSEG) {return null;}
  const d = new DataView(u8.buffer, u8.byteOffset + off, u8.byteLength - off);
  let o = 2;
  const id = d.getUint32(o, true); o += 4;
  const kind = SEG_KINDS[d.getUint8(((o += 1) - 1))] ?? 'bounce';
  const t = d.getFloat32(o, true); o += 4;
  const position = { x: d.getFloat32(o, true), y: d.getFloat32(o + 4, true), z: d.getFloat32(o + 8, true) }; o += 12;
  const velocity = { x: d.getFloat32(o, true), y: d.getFloat32(o + 4, true), z: d.getFloat32(o + 8, true) }; o += 12;
  const flags = d.getUint8(((o += 1) - 1));
  const et = d.getFloat32(o, true); o += 4;
  const slowT = d.getFloat32(o, true); o += 4;
  let tp: WireVec3 | null = null;
  if (flags & 4) {
    if (o + 12 > u8.byteLength - off) {return null;}
    tp = { x: d.getFloat32(o, true), y: d.getFloat32(o + 4, true), z: d.getFloat32(o + 8, true) }; o += 12;
  }
  let targetId: string | null = null;
  if (flags & 8) {
    if (o >= u8.byteLength - off) {return null;}
    const idLen = d.getUint8(((o += 1) - 1));
    if (o + idLen > u8.byteLength - off) {return null;}
    targetId = DEC.decode(u8.subarray(off + o, off + o + idLen));
    o += idLen;
  }
  // Same contract as decodePosition: a NaN/Inf vector or timer poisons
  // the replay sim - refuse the segment, don't sanitize it downstream.
  if (!Number.isFinite(position.x + position.y + position.z) ||
      !Number.isFinite(velocity.x + velocity.y + velocity.z) ||
      !Number.isFinite(t + et + slowT) ||
      (tp !== null && !Number.isFinite(tp.x + tp.y + tp.z))) {return null;}
  return {
    seg: {
      id, kind, position, velocity,
      enraged: (flags & 1) !== 0,
      damp: (flags & 2) !== 0,
      targetId, tp, et, slowT, t,
    },
    next: off + o,
  };
}

/** Batch frame → every member segment. Truncated members end the walk. */
export function decodeBallBatch(u8: Uint8Array): WireBallSegment[] {
  if (u8.length < 4 || u8[0] !== MAGIC || u8[1] !== WIRE_BALLBATCH) {return [];}
  const count = new DataView(u8.buffer, u8.byteOffset, u8.byteLength).getUint16(2, true);
  const out: WireBallSegment[] = [];
  let o = 4;
  for (let i = 0; i < count; i++) {
    const r = decodeBallSegmentAt(u8, o);
    if (!r) {break;}
    out.push(r.seg); o = r.next;
  }
  return out;
}

/** Single-or-batch: every segment a ball-lane frame carries. */
export function decodeBallAny(u8: Uint8Array): WireBallSegment[] {
  if (u8[1] === WIRE_BALLBATCH) {return decodeBallBatch(u8);}
  const s = decodeBallSegment(u8);
  return s ? [s] : [];
}

