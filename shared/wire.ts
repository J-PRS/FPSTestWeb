/* oxlint-disable no-plusplus, no-useless-assignment -- byte-codec cursor idiom: u8[o++] = x /
 * d.getUint8(o++) is one dense line per byte field - what makes the codec
 * verifiable against the format table. Roundtrip-pinned by wire tests.
 * The useless-assignment waive is the same shape: every field line ends
 * with its width step (o += N) so the layout table stays uniform - the
 * final step is dead only until the next field lands. */

/**
 * Binary wire codec for the hot path (position up, tickUpdate down).
 *
 * Frame = [MAGIC][type][payload]. JSON remains for rare/reliable events
 * (join, hits, knockback, stateHash) - only the ~20Hz streams go binary.
 *
 * position:  28B  (vs ~140B JSON)
 * tickUpdate: 7B header + ~39B/player (vs ~150B/player JSON)
 *
 * Quantization: velocity i16 @0.1 m/s (max ±3276), yaw u16 over [0,2π),
 * pitch i16 over [-π,π], health u16, ping u8. Sub-cm/sub-degree precision - 
 * far below interp error.
 */

import { STATUS_MASK } from './status.js';
import { MAGIC, ENC, DEC, WIRE_BATCH, WIRE_SHOT, WIRE_POSITION, WIRE_INPUTMOVE, WIRE_JSON, WIRE_TICK, WIRE_TICK_V1, WIRE_TICK_V3, WIRE_TICK_V4, WIRE_TICK_V5, type WireVec3, type WireRot } from './wireCore.js';

// Codec families re-exported so every consumer keeps a single import
// surface - the format table is one versioned document even though the
// source is split across files. wireCore is a leaf; wireEv builds on it.
export { MAGIC, ENC, DEC, finiteVec, evScratch, isEvScratch } from './wireCore.js';
export * from './wireCore.js';
export type { WireVec3, WireRot } from './wireCore.js';
export * from './wireEv.js';

const snap = (): V4Snap => ({ wireId: -1, velX: 0, velY: 0, velZ: 0, yaw: 0, pitch: 0, hp: -1, armor: -1, flags: -1, sheepJet: -1, moveKeys: -1 });/** v4 = v3 records + per-field delta mask. Masked groups inherit the
 *  receiver's last-decoded value for that wireId; encode-side compares
 *  against last-ENCODED (not last-delivered) values, so a lost frame
 *  degrades to the staleness loss already tolerated, and periodic full
 *  records bound it. */



export interface WirePosition {
  type: 'position';
  position: WireVec3;
  rotation: WireRot;
  velocity: WireVec3;
  seq: number;
  /** Last inputMove seq the client consumed - anchors the server's
   *  divergence probe so in-flight inputs don't read as drift. Absent
   *  on old 30-byte frames. */
  inputSeq?: number;
  /** Held input state riding the volatile frame - the datagram-lane
   *  answer to inputMove: a superseding stream where a lost packet
   *  costs nothing because the next frame carries the same state.
   *  Trailing fields; absent on frames <37 bytes. */
  input?: { forward: number; right: number; jump: number; ski: number; jet: number; sprint?: number };
  /** Drawn-ghost report: the RENDERED position of the remote the crosshair
   *  is on (wid + xyz). Time-rewind can't express lateral DR drift - a
   *  ghost beside the wire path has no correct epoch - so the shooter
   *  sends the view itself; the server plausibility-gates it against the
   *  rewind window. Trailing 14B; absent on frames <51 bytes.
   *  `d` is the shooter's own sweep verdict (1 = painted a direct body
   *  hit) - it rides as a 15th tail byte, so frames carrying it are
   *  15B at the tail. WYSIWYG: the server can't reconstruct what the
   *  shooter's screen showed better than the shooter. In the 20/30B
   *  paint tails the final spare byte carries victim render staleness
   *  quantized to 4ms, so pt+viewLag names the exact wire epoch drawn. */
  aim?: { wid: number; x: number; y: number; z: number; d?: number; pt?: number; shot?: string; viewLagMs?: number };
  ping: number;
}

export interface WireTickPlayer {
  playerId: string;
  /** v3 numeric id - set on decode, 0 on v1/v2 frames. */
  wireId?: number;
  position: WireVec3;
  rotation: WireRot;
  velocity: WireVec3;
  health: number;
  isDead: boolean;
  ping?: number;
  ski: number;
  /** Status bitmask (STATUS_* bits from status.ts) - bits 4+. */
  status?: number;
  /** Sheep meter 0-100, bots only - how pedestrian the server thinks
   *  this bot is. Trailing byte; absent on older records. */
  sheep?: number;
  /** Held jet input (0/1) - rides sheep's bit 7 (sheep caps at 100, so
   *  the high bit was dead space) at zero bytes-per-record cost. Remote
   *  dead-reckon burns thrust on it; absent on older frames. */
  jet?: number;
  /** Held directional input, sign-quantized to -1/0/1: the v4 MOVEKEYS
   *  group carries 2 bits each (analog fractions clamp to full - the
   *  dead-reckoner needs the direction, not the magnitude). Inputs hold
   *  for seconds, so the group emits only on edges. */
  moveF?: number;
  moveR?: number;
  moveJump?: number;
  moveSprint?: number;
  /** Armor pool points (0-255 quantized byte) - rides the v4 HP_PING
   *  group as its 4th byte. Changes only on hits/plating/respawn, so
   *  the delta mask keeps it nearly free; enemy healthbars read it for
   *  the armor segment. Absent on v1/v3 frames (treat as unknown). */
  armor?: number;
}

export function isWireFrame(u8: Uint8Array): boolean {
  return u8.length >= 2 && u8[0] === MAGIC;
}

// Quantizers - shared by both encoders so position and tick records can
// never drift out of sync (each would silently decode differently).
function packVel(d: DataView, o: number, v: WireVec3): number {
  let off = o;
  d.setInt16(off, Math.round(v.x * 10), true); off += 2;
  d.setInt16(off, Math.round(v.y * 10), true); off += 2;
  d.setInt16(off, Math.round(v.z * 10), true); off += 2;
  return off;
}
function unpackVel(d: DataView, o: number, out: WireVec3): number {
  let off = o;
  out.x = d.getInt16(off, true) / 10; off += 2;
  out.y = d.getInt16(off, true) / 10; off += 2;
  out.z = d.getInt16(off, true) / 10; off += 2;
  return off;
}
function packRot(d: DataView, o: number, rot: WireRot): number {
  let off = o;
  const yaw2pi = ((rot.yaw % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
  d.setUint16(off, Math.round(yaw2pi * (65_535 / (Math.PI * 2))), true); off += 2;
  d.setInt16(off, Math.round(Math.max(-Math.PI, Math.min(Math.PI, rot.pitch)) * (32_767 / Math.PI)), true); off += 2;
  return off;
}
function unpackRot(d: DataView, o: number, out: WireRot): number {
  let off = o;
  out.yaw = d.getUint16(off, true) * ((Math.PI * 2) / 65_535); off += 2;
  out.pitch = d.getInt16(off, true) * (Math.PI / 32_767); off += 2;
  return off;
}

/** Input-held flags byte: jump 1, ski 2, jet 4, sprint 8 - additive bits,
 *  stale decoders ignore the high bit safely. */
function packInputFlags(input: { jump: number; ski: number; jet?: number; sprint?: number }): number {
  return (input.jump ? 1 : 0) | (input.ski ? 2 : 0) | (input.jet ? 4 : 0) | (input.sprint ? 8 : 0);
}

// ---- C→S position ----

export function encodePosition(pos: WireVec3, rot: WireRot, vel: WireVec3, seq: number, ping: number, ext?: { inputSeq?: number; input?: { forward: number; right: number; jump: number; ski: number; jet: number; sprint?: number }; aim?: { wid: number; x: number; y: number; z: number; d?: number; pt?: number; shot?: string; viewLagMs?: number } }): Uint8Array {
  const { inputSeq, input, aim } = ext ?? {};
  const aimLen = aim === undefined ? 0 : aimTailLen(aim);
  const buf = new ArrayBuffer(30 + (inputSeq === undefined ? 0 : 4) + (input === undefined ? 0 : 3) + aimLen);
  const d = new DataView(buf);
  let o = 0;
  d.setUint8(((o += 1) - 1), MAGIC);
  d.setUint8(((o += 1) - 1), WIRE_POSITION);
  d.setUint32(o, seq >>> 0, true); o += 4;
  d.setFloat32(o, pos.x, true); o += 4;
  d.setFloat32(o, pos.y, true); o += 4;
  d.setFloat32(o, pos.z, true); o += 4;
  o = packVel(d, o, vel);
  o = packRot(d, o, rot);
  d.setUint16(o, Math.min(65_535, Math.max(0, Math.round(ping))), true); o += 2;
  // Trailing inputSeq is optional - old 30-byte frames still decode.
  if (inputSeq !== undefined) { d.setUint32(o, inputSeq >>> 0, true); o += 4; }
  // Held input as a superseding stream: +3B, seq'd by inputSeq - the
  // seq gate drops stale applies, a dropped frame costs nothing.
  if (input !== undefined) {
    d.setInt8(((o += 1) - 1), Math.round(input.forward));
    d.setInt8(((o += 1) - 1), Math.round(input.right));
    d.setUint8(((o += 1) - 1), packInputFlags(input));
  }
  // Drawn-ghost tail: u16 wid + the rendered xyz the shooter sees - 14B,
  // only while a remote sits under the crosshair cone.
  if (aim !== undefined) {o = packAimTail(d, o, aim);}
  return new Uint8Array(buf, 0, o);
}

function aimTailLen(aim: { d?: number; pt?: number; shot?: string }): number {
  if (aim.pt !== undefined) {return aim.shot === undefined ? 20 : 30;}
  // Clock-bootstrap exact attribution: 25B = ghost14 + verdict byte +
  // 10B shot id. The size class is unowned by every legacy/paint combo,
  // so exact identity survives even before the server clock exists.
  if (aim.d !== undefined && aim.d !== 0) {return aim.shot === undefined ? 15 : 25;}
  return 14;
}

/** Drawn-ghost tail write: wid + the rendered xyz, then either the bare
 *  direct byte (legacy 15B) or the paint-stamp extension (20B). The pt
 *  stamp truncates to u32 ms - safe because consumers diff it against
 *  wallNow inside a 2s window, where modular arithmetic on the low 32
 *  bits is exact; noteGhost re-expands to full epoch at receive time. */
function packAimTail(d: DataView, oIn: number, aim: { wid: number; x: number; y: number; z: number; d?: number; pt?: number; shot?: string; viewLagMs?: number }): number {
  let o = oIn;
  d.setUint16(o, aim.wid & 0xFF_FF, true); o += 2;
  d.setFloat32(o, aim.x, true); o += 4;
  d.setFloat32(o, aim.y, true); o += 4;
  d.setFloat32(o, aim.z, true); o += 4;
  if (aim.pt !== undefined) {
    d.setUint8(((o += 1) - 1), (aim.d ?? 0) & 0xFF);
    d.setUint32(o, Math.round(aim.pt) >>> 0, true); o += 4;
    // Per-shell attribution: 10 ascii bytes, zero-padded. shotIds are
    // client-minted short base36 - longer ids truncate, which still
    // disambiguates the handful of shells one player has in flight.
    if (aim.shot !== undefined) {
      for (let i = 0; i < 10; i++) {
        d.setUint8(o + i, i < aim.shot.length ? aim.shot.charCodeAt(i) & 0x7F : 0);
      }
      o += 10;
    }
    // Spare tail byte, quantized to 4ms: the victim-render staleness at
    // the paint instant. pt says WHEN the paint happened; this says WHICH
    // wire epoch the shooter was looking at, so validation need not infer
    // render time from ping/jitter estimates.
    d.setUint8(((o += 1) - 1), Math.max(0, Math.min(255, Math.round((aim.viewLagMs ?? 0) / 4))));
  } else if (aim.d !== undefined && aim.d !== 0) {
    d.setUint8(((o += 1) - 1), aim.d & 0xFF);
    if (aim.shot !== undefined) {
      for (let i = 0; i < 10; i++) {
        d.setUint8(o + i, i < aim.shot.length ? aim.shot.charCodeAt(i) & 0x7F : 0);
      }
      o += 10;
    }
  }
  return o;
}

/** Reusable decode target - position reports are the hottest inbound
 *  message (~30Hz per player × every player), ~4 fresh objects each.
 *  All consumers copy field-wise inside the handler, so a per-socket
 *  slot is safe: the returned object aliases `into` until the next call. */
export function decodePosition(u8: Uint8Array, into?: WirePosition): WirePosition | null {
  if (u8.length < 30 || u8[0] !== MAGIC || u8[1] !== WIRE_POSITION) {return null;}
  const d = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let o = 2;
  const seq = d.getUint32(o, true); o += 4;
  const px = d.getFloat32(o, true); o += 4;
  const py = d.getFloat32(o, true); o += 4;
  const pz = d.getFloat32(o, true); o += 4;
  const msg = into ?? {
    type: 'position',
    position: { x: 0, y: 0, z: 0 },
    rotation: { yaw: 0, pitch: 0 },
    velocity: { x: 0, y: 0, z: 0 },
    seq: 0, ping: 0,
  } as WirePosition;
  o = unpackVel(d, o, msg.velocity);
  o = unpackRot(d, o, msg.rotation);
  const ping = d.getUint16(o, true); o += 2;
  // Optional tails in order: inputSeq(4) input(3) aim(14). aim is LAST,
  // so it anchors the parse from the frame end: the trailing 14 bytes
  // are the drawn-ghost report whenever what remains before them is a
  // valid inputSeq/input combo (mid sizes 0/3/4/7). Other lengths fall
  // through to the historical parse (unknown tails read as mid).
  decodePosTail(d, u8.length - 30, o, msg);
  if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz) ||
      !Number.isFinite(msg.velocity.x) || !Number.isFinite(msg.velocity.y) || !Number.isFinite(msg.velocity.z)) {return null;}
  // Same bounds as the JSON validator's validateBody - the binary lane
  // must refuse what the JSON lane refuses, and position is judge-mode
  // truth, so an absurd claim would become broadcast state.
  if (px * px + py * py + pz * pz > 8192 * 8192) {return null;}
  if (msg.velocity.x * msg.velocity.x + msg.velocity.y * msg.velocity.y + msg.velocity.z * msg.velocity.z > 1000 * 1000) {return null;}
  msg.position.x = px; msg.position.y = py; msg.position.z = pz;
  msg.seq = seq;
  msg.ping = ping;
  return msg;
}

/** Mid-section size given the total tail: the aim tail is 14B, or 15B
 *  when the direct-verdict byte rides. The 14 parse wins ties
 *  deliberately: tail 18 collides (aim14+inputSeq4 vs aim15+bare-input3),
 *  but the sender never emits input without inputSeq, so the aim15+mid3
 *  reading is a format ghost. */
function posTailMid(tail: number): number {
  const midSized = (n: number): boolean => n === 0 || n === 3 || n === 4 || n === 7;
  // The 20B paint tail owns its sizes outright: legacy frames (14/15B
  // aim) can never produce tails in {20,23,24,27}, so testing it first
  // steals nothing from the historical parse.
  // The 30B attribution tail (paint + 10B shot id) owns 30/33/34/37
  // outright: no legacy aim/mid combo reaches past 27.
  if (midSized(tail - 30)) {return tail - 30;}
  // The 25B bootstrap attribution tail owns 25/28/29/32 outright.
  if (midSized(tail - 25)) {return tail - 25;}
  if (midSized(tail - 20)) {return tail - 20;}
  if (midSized(tail - 14)) {return tail - 14;}
  if (midSized(tail - 15)) {return tail - 15;}
  return tail;
}

/** The drawn-ghost tail at `o`: u16 wid + xyz floats, plus the direct
 *  verdict byte when the tail is the extended 15B shape. */
function decodeTailShot(d: DataView, o: number): string | undefined {
  let chars = '';
  for (let i = 0; i < 10; i++) {
    const c = d.getUint8(o + i);
    if (c === 0) {break;}
    chars += String.fromCharCode(c);
  }
  return chars.length > 0 ? chars : undefined;
}

function decodeBootstrapAim(d: DataView, o: number, base: { wid: number; x: number; y: number; z: number }): WirePosition['aim'] {
  const shot = decodeTailShot(d, o + 15);
  if (shot === undefined) {return undefined;}
  const db = d.getUint8(o + 14);
  return { ...base, ...(db === 0 ? {} : { d: db }), shot };
}

function decodePaintAim(d: DataView, o: number, aimLen: number, base: { wid: number; x: number; y: number; z: number }): WirePosition['aim'] {
  const db = d.getUint8(o + 14);
  const pt = d.getUint32(o + 15, true);
  const shot = aimLen === 30 ? decodeTailShot(d, o + 19) : undefined;
  const viewLagMs = d.getUint8(o + (aimLen === 30 ? 29 : 19)) * 4;
  const lag = viewLagMs > 0 ? { viewLagMs } : {};
  const withPt = { ...base, ...(db === 0 ? {} : { d: db }), pt, ...lag };
  return shot === undefined ? withPt : { ...withPt, shot };
}

/** The drawn-ghost tail at `o`: u16 wid + xyz floats, plus the direct
 *  verdict byte when the tail is the extended 15B shape. */
function decodeAimTail(d: DataView, o: number, aimLen: number): WirePosition['aim'] {
  const wid = d.getUint16(o, true);
  const ax = d.getFloat32(o + 2, true), ay = d.getFloat32(o + 6, true), az = d.getFloat32(o + 10, true);
  if (!Number.isFinite(ax + ay + az)) {return undefined;}
  const base = { wid, x: ax, y: ay, z: az };
  if (aimLen === 25) {return decodeBootstrapAim(d, o, base);}
  if (aimLen === 20 || aimLen === 30) {return decodePaintAim(d, o, aimLen, base);}
  return aimLen === 15 && d.getUint8(o + 14) === 1 ? { ...base, d: 1 } : base;
}

/** Optional tails in order: inputSeq(4) input(3) aim(14/15). aim is LAST,
 *  so it anchors the parse from the frame end: the trailing bytes are the
 *  drawn-ghost report whenever what remains before them is a valid
 *  inputSeq/input combo (mid sizes 0/3/4/7). Other lengths fall through
 *  to the historical parse (unknown tails read as mid). */
function decodePosTail(d: DataView, tail: number, oIn: number, msg: WirePosition): void {
  let o = oIn;
  const mid = posTailMid(tail);
  msg.inputSeq = mid >= 4 ? d.getUint32(o, true) : undefined;
  o += mid >= 4 ? 4 : 0;
  if (mid === 3 || mid >= 7) {
    // The input slot recycles too - a frame without the tail must not
    // inherit a prior message's held bits.
    if (!msg.input) {msg.input = { forward: 0, right: 0, jump: 0, ski: 0, jet: 0 } as NonNullable<WirePosition['input']>;}
    msg.input.forward = d.getInt8(o); msg.input.right = d.getInt8(o + 1);
    msg.input.jump = (d.getUint8(o + 2) & 1) ? 1 : 0; msg.input.ski = (d.getUint8(o + 2) & 2) ? 1 : 0; msg.input.jet = (d.getUint8(o + 2) & 4) ? 1 : 0; msg.input.sprint = (d.getUint8(o + 2) & 8) ? 1 : 0;
    o += 3;
  } else {
    msg.input = undefined;
  }
  const aimLen = tail - mid;
  msg.aim = aimLen === 14 || aimLen === 15 || aimLen === 20 || aimLen === 25 || aimLen === 30 ? decodeAimTail(d, o, aimLen) : undefined;
}

// ---- C→S inputMove (binary) ----
// The edge-timed input journal's fast lane: same semantic as the JSON
// inputMove (edge + prev redundancy), minus the rotation the server
// never reads (yaw comes from position reports). Layout:
//   seq u32 | fwd i8 | right i8 | flags u8 | status u8 | ageMs u16
//   | hasPrev u8
//   [pseq u32 | pfwd i8 | pright i8 | pflags u8 | pstatus u8 | pageMs u16]
// ageMs = ms before send the edge fired - the sub-tick stamp the drain
// slices the tick window by. Legacy frames (8B edges, no age) still
// decode; their edges just carry no stamp.
export interface WireInputMove {
  type: 'inputMove';
  seq?: number;
  ageMs?: number;
  input: { forward: number; right: number; jump: number; ski: number; jet?: number; sprint?: number; status?: number };
  rotation: { yaw: number; pitch: number };
  prev?: { seq?: number; ageMs?: number; input: NonNullable<WireInputMove['input']>; rotation: { yaw: number; pitch: number } };
}

export interface InputEdge { seq?: number; ageMs?: number; input: NonNullable<WireInputMove['input']>; rotation: { yaw: number; pitch: number } }

function writeInputEdge(d: DataView, o: number, e: InputEdge): number {
  d.setUint32(o, (e.seq ?? 0) >>> 0, true);
  d.setInt8(o + 4, Math.round(e.input.forward));
  d.setInt8(o + 5, Math.round(e.input.right));
  d.setUint8(o + 6, packInputFlags(e.input));
  d.setUint8(o + 7, (e.input.status ?? 0) & 0xFF);
  d.setUint16(o + 8, Math.min(Math.max(Math.round(e.ageMs ?? 0), 0), 0xFF_FF), true);
  return o + 10;
}

export function encodeInputMove(seq: number, input: NonNullable<WireInputMove['input']>, prev?: InputEdge, curAgeMs = 0): Uint8Array {
  const buf = new ArrayBuffer(prev ? 23 : 13);
  const d = new DataView(buf);
  d.setUint8(0, MAGIC);
  d.setUint8(1, WIRE_INPUTMOVE);
  const end = writeInputEdge(d, 2, { seq, ageMs: curAgeMs, input, rotation: { yaw: 0, pitch: 0 } });
  if (prev) {
    d.setUint8(end, 1);
    writeInputEdge(d, end + 1, prev);
  } else {
    d.setUint8(end, 0);
  }
  return new Uint8Array(buf);
}

function readInputEdge(u8: Uint8Array, o: number, stamped: boolean): InputEdge | null {
  const stride = stamped ? 10 : 8;
  if (u8.byteLength < o + stride) {return null;}
  // Fixed-width little-endian reads by hand - the per-packet DataView
  // wrapper was pure allocation on a ~10Hz/player input lane.
  const seq = (u8[o]! | (u8[o + 1]! << 8) | (u8[o + 2]! << 16) | (u8[o + 3]! << 24)) >>> 0;
  const f = u8[o + 4]!, r = u8[o + 5]!;
  const forward = f < 128 ? f : f - 256;
  const right = r < 128 ? r : r - 256;
  const flags = u8[o + 6]!;
  const status = u8[o + 7]!;
  const e: InputEdge = { seq, rotation: { yaw: 0, pitch: 0 },
    input: { forward, right, jump: (flags & 1) ? 1 : 0, ski: (flags & 2) ? 1 : 0, jet: (flags & 4) ? 1 : 0, sprint: (flags & 8) ? 1 : 0, status } };
  if (stamped) {e.ageMs = u8[o + 8]! | (u8[o + 9]! << 8);}
  return e;
}

export function decodeInputMove(u8: Uint8Array): WireInputMove | null {
  if (u8.length < 11 || u8[0] !== MAGIC || u8[1] !== WIRE_INPUTMOVE) {return null;}
  // Frame shapes: stamped 13/23 bytes, legacy 11/19 - anything else is
  // not a well-formed inputMove.
  const stamped = u8.length === 13 || u8.length === 23;
  if (!stamped && u8.length !== 11 && u8.length !== 19) {return null;}
  const cur = readInputEdge(u8, 2, stamped);
  if (!cur || !Number.isFinite(cur.input.forward + cur.input.right)) {return null;}
  const msg: WireInputMove = { type: 'inputMove', seq: cur.seq, ageMs: cur.ageMs, input: cur.input, rotation: { yaw: 0, pitch: 0 } };
  const prevAt = stamped ? 13 : 11;
  const flagAt = stamped ? 12 : 10;
  if (u8.length > prevAt && u8[flagAt] === 1) {
    const prev = readInputEdge(u8, prevAt, stamped);
    if (prev) {msg.prev = prev;}
  }
  return msg;
}

// ---- C→S JSON-over-binary ----
// Any ClientMessage can ride the fast binary lane as framed JSON: combat
// claims (shotFired/aoeShot/deploy/...) get the position lane's transit
// instead of the JSON stream's - same validation, same ordering within
// the lane, ~50ms earlier arrival on WT. Decode returns the JSON text;
// the caller runs the normal parse+validate path on it.
export function encodeWireJson(text: string): Uint8Array {
  const bytes = ENC.encode(text);
  const out = new Uint8Array(2 + bytes.length);
  out[0] = MAGIC;
  out[1] = WIRE_JSON;
  out.set(bytes, 2);
  return out;
}

export function decodeWireJson(u8: Uint8Array): string | null {
  if (u8.length < 3 || u8[0] !== MAGIC || u8[1] !== WIRE_JSON) {return null;}
  try { return DEC.decode(u8.subarray(2)); }
  catch { return null; }
}

// ---- S→C tickUpdate ----

// Position quantization for tick records: i32 x POS_Q m steps - 
// sub-pixel on screen and self is never in the record set, so nothing
// reconciles against it. i16×0.04 saturated at ±1310m: skiers past that
// edge CLAMPED on the wire and read as parked at 1310.7 while the sim
// kept moving (the dunes z-freeze desync). i32 keeps the same precision
// with ±85Mm of range the world can't outgrow - the clamp below is now
// dead-capacity safety, not a reachable bound.
// 1mm grid - the int32 wire cost is identical at any quantum, and a 4cm
// grid vibrates straight-line motion at 20Hz: lateral noise folds into
// every interp segment regardless of network quality (2026-12-20).
const POS_Q = 0.001;
const packPos = (d: DataView, o: number, x: number, y: number, z: number): number => {
  let off = o;
  d.setInt32(off, Math.max(-2_147_483_648, Math.min(2_147_483_647, Math.round(x / POS_Q))), true); off += 4;
  d.setInt32(off, Math.max(-2_147_483_648, Math.min(2_147_483_647, Math.round(y / POS_Q))), true); off += 4;
  d.setInt32(off, Math.max(-2_147_483_648, Math.min(2_147_483_647, Math.round(z / POS_Q))), true); off += 4;
  return off;
};

/** Pre-encode one player's record - done ONCE per tick, shared across recipients. */
export function encodeTickPlayer(p: WireTickPlayer): Uint8Array {
  const id = ENC.encode(p.playerId);
  const buf = new ArrayBuffer(1 + id.length + 12 + 6 + 2 + 2 + 2 + 1 + 1 + 1);
  const u8 = new Uint8Array(buf);
  const d = new DataView(buf);
  let o = 0;
  u8[((o += 1) - 1)] = id.length;
  u8.set(id, o); o += id.length;
  o = packPos(d, o, p.position.x, p.position.y, p.position.z);
  o = packVel(d, o, p.velocity);
  o = packRot(d, o, p.rotation);
  // u8 clamped real hp at 255 - heavies/bots run 300+, which shipped as
  // 255 on the wire and desynced every StateHash check against truth.
  d.setUint16(o, Math.max(0, Math.min(65_535, Math.round(p.health))), true); o += 2;
  u8[((o += 1) - 1)] = p.ping === undefined ? 0 : Math.max(0, Math.min(255, Math.round(p.ping)));
  u8[((o += 1) - 1)] = (p.isDead ? 1 : 0) | (p.ski ? 2 : 0) | ((p.status ?? 0) & STATUS_MASK);
  // Always present - records are concatenated without lengths, so an
  // optional trailing byte would alias as the next record's idLen.
  u8[((o += 1) - 1)] = Math.max(0, Math.min(100, Math.round(p.sheep ?? 0))) | (p.jet ? 0x80 : 0);
  return new Uint8Array(buf, 0, o);
}

/** v3 record byte length - u16 wireId replaces the idLen+string prefix. */
export const TICK_PLAYER_V3_BYTES = 2 + 12 + 6 + 2 + 2 + 2 + 1 + 1 + 1;
/** Reusable encode target for hot paths (one per pooled record slot):
 *  the returned Uint8Array aliases `into.buf` until the next encode. */
interface V4Quant { velX: number; velY: number; velZ: number; yaw: number; pitch: number; hp: number; pingB: number; armorB: number; flags: number; sheepJet: number; moveKeys: number }
export interface TickEncodeScratch { buf: ArrayBuffer; u8: Uint8Array; d: DataView; q: V4Quant }
export function tickEncodeScratch(): TickEncodeScratch {
  // Sized for the largest record any encoder writes - v4's mask byte
  // pushes a full record to 30B (one over v3's fixed 29).
  // +1 mask byte +1 armor byte (armor rides the hpPing group since 2026-12-16)
  //  +1 moveKeys byte (directional input replication, 2026-12-20)
  const buf = new ArrayBuffer(TICK_PLAYER_V3_BYTES + 3);
  return { buf, u8: new Uint8Array(buf), d: new DataView(buf), q: { velX: 0, velY: 0, velZ: 0, yaw: 0, pitch: 0, hp: 0, pingB: 0, armorB: 0, flags: 0, sheepJet: 0, moveKeys: 0 } };
}

/** v3 record: u16 wireId replaces the idLen+string prefix (29B total). */
export function encodeTickPlayerV3(wireId: number, p: WireTickPlayer, into?: TickEncodeScratch): Uint8Array {
  const { buf, u8, d } = into ?? tickEncodeScratch();
  let o = 0;
  d.setUint16(o, wireId, true); o += 2;
  o = packPos(d, o, p.position.x, p.position.y, p.position.z);
  o = packVel(d, o, p.velocity);
  o = packRot(d, o, p.rotation);
  d.setUint16(o, Math.max(0, Math.min(65_535, Math.round(p.health))), true); o += 2;
  u8[((o += 1) - 1)] = p.ping === undefined ? 0 : Math.max(0, Math.min(255, Math.round(p.ping)));
  u8[((o += 1) - 1)] = (p.isDead ? 1 : 0) | (p.ski ? 2 : 0) | ((p.status ?? 0) & STATUS_MASK);
  u8[((o += 1) - 1)] = Math.max(0, Math.min(100, Math.round(p.sheep ?? 0))) | (p.jet ? 0x80 : 0);
  return new Uint8Array(buf, 0, o);
}

/** Header + concatenated player records. ackSeq is per-recipient (echo of
 *  the client's last-received pos seq); tickSeq is the SERVER's frame seq - 
 *  under an unordered transport receivers drop tickSeq <= lastTickSeq.
 *  inputAck is the tick-set confirm (Quantum-style): the highest inputMove
 *  seq the server has consumed for this recipient - the client prunes its
 *  input journal against it and detects a starving command stream.
 *  v5 adds byte15: the recipient's cumulative quiet-frame counter modulo
 *  256. Record-empty ticks may be intentionally unsent; the counter delta
 *  across a sequence hole proves how many missing seqs were quiet cadence,
 *  even if the heartbeat that first carried the proof was itself lost. */
/** Reusable frame target - each recipient has ONE arena because every
 *  transport consumes the bytes synchronously before the next encode for
 *  that recipient overwrites them. `view`/`viewLen` cache the sized
 *  subarray when the frame length repeats. Do NOT retain the returned
 *  view past the send call. */
export interface TickFrameScratch { buf: ArrayBuffer; u8: Uint8Array; d: DataView; view?: Uint8Array; viewLen?: number; viewBuf?: ArrayBuffer }
export function tickFrameScratch(cap = 2048): TickFrameScratch {
  const buf = new ArrayBuffer(cap);
  return { buf, u8: new Uint8Array(buf), d: new DataView(buf) };
}

export interface TickReseat { wireId: number; floorTick: number }

type TickFrameTarget = TickFrameScratch | { into?: TickFrameScratch; quiet?: number; reseats?: readonly TickReseat[] };

function resolveTickFrameTarget(target: TickFrameTarget | undefined): { into?: TickFrameScratch; quiet: number; reseats?: readonly TickReseat[] } {
  if (target === undefined) {return { quiet: 0 };}
  if ('buf' in target) {return { into: target, quiet: 0 };}
  return { into: target.into, quiet: target.quiet ?? 0, reseats: target.reseats };
}

function tickEncodeBuffer(total: number, into: TickFrameScratch | undefined): { u8: Uint8Array; d: DataView } {
  if (!into) {
    const buf = new ArrayBuffer(total);
    return { u8: new Uint8Array(buf), d: new DataView(buf) };
  }
  if (into.buf.byteLength < total) {
    // Grow to the next power-of-two above need - resize-once amortized.
    let cap = into.buf.byteLength;
    while (cap < total) {cap *= 2;}
    into.buf = new ArrayBuffer(cap);
    into.u8 = new Uint8Array(into.buf);
    into.d = new DataView(into.buf);
  }
  return { u8: into.u8, d: into.d };
}

function writeTickReseats(u8: Uint8Array, d: DataView, oIn: number, reseats: readonly TickReseat[] | undefined): void {
  if (reseats === undefined || reseats.length === 0) {return;}
  let o = oIn;
  u8[o++] = 0x52;
  u8[o++] = reseats.length & 0xFF;
  for (const r of reseats) {
    d.setUint16(o, r.wireId, true); o += 2;
    d.setUint32(o, r.floorTick >>> 0, true); o += 4;
  }
}

function tickEncodeView(total: number, u8: Uint8Array, into: TickFrameScratch | undefined): Uint8Array {
  if (!into) {return u8;}
  if (into.viewLen === total && into.viewBuf === into.buf) {return into.view!;}
  const view = u8.subarray(0, total);
  into.view = view; into.viewLen = total; into.viewBuf = into.buf;
  return view;
}

export function encodeTickFrame(ackSeq: number, tickSeq: number, inputAck: number, records: Uint8Array[], type: number = WIRE_TICK, target?: TickFrameTarget): Uint8Array {
  const { into, quiet, reseats } = resolveTickFrameTarget(target);
  const v5 = type === WIRE_TICK_V5;
  const header = v5 ? 16 : 15;
  const trailer = reseats !== undefined && reseats.length > 0 ? 2 + reseats.length * 6 : 0;
  let total = header + trailer;
  for (const r of records) {total += r.length;}
  const { u8, d } = tickEncodeBuffer(total, into);
  u8[0] = MAGIC;
  u8[1] = type;
  d.setUint32(2, ackSeq >>> 0, true);
  d.setUint32(6, tickSeq >>> 0, true);
  d.setUint32(10, inputAck >>> 0, true);
  u8[14] = records.length;
  if (v5) {u8[15] = quiet;}
  let o = header;
  for (const r of records) {
    u8.set(r, o);
    o += r.length;
  }
  // Optional trailing reseat floor table. Old readers stop after `count`
  // records and ignore it; new readers can order post-reseat records even
  // when the declared volatile edge loses the datagram race. 0x52='R'.
  writeTickReseats(u8, d, o, reseats);
  // Scratch encodes hand back a view into the arena (cap-sized u8), not
  // a fresh exact-fit array - senders must consume it before the next call.
  // Cache the sized view for the common steady-state case where consecutive
  // frames have the same byte length; the bytes still change every encode.
  return tickEncodeView(total, u8, into);
}

/** Reusable decode pool - pass the SAME object every call and slot
 *  entries are mutated in place instead of allocating ~4 objects per
 *  player per frame. The returned `updates` view aliases the pool and
 *  is only valid until the next decode: consumers must copy any field
 *  they retain. */
export interface TickDecodePool {
  slots: WireTickPlayer[];
  /** v3/v4 frames resolve numeric ids through the room roster the 'wireIds'
   *  JSON events maintain; unresolved ids decode with playerId ''. */
  resolveId?: (wireId: number) => string | undefined;
  /** v4 masked fields inherit per-wireId state decoded here - the SAME
   *  slots the updates view hands out, so retention stays on the pool's
   *  "valid until next decode" contract. Cleared by WireIdRoster on a
   *  fresh gameState. */
  byId?: Map<number, WireTickPlayer>;
}

function isTickKind(b: number): boolean {
  return b === WIRE_TICK || b === WIRE_TICK_V1 || b === WIRE_TICK_V3 || b === WIRE_TICK_V4 || b === WIRE_TICK_V5;
}

function tickHeaderLen(b: number): number {
  if (b === WIRE_TICK_V5) {return 16;}
  return isTickKind(b) ? 15 : 0;
}

function isV4TickKind(b: number): boolean {
  return b === WIRE_TICK_V4 || b === WIRE_TICK_V5;
}

function decodeTickReseats(u8: Uint8Array, d: DataView, oIn: number): TickReseat[] | undefined {
  if (oIn + 2 > u8.length || u8[oIn] !== 0x52) {return undefined;}
  const n = u8[oIn + 1]!;
  if (oIn + 2 + n * 6 > u8.length) {return undefined;}
  const out: TickReseat[] = [];
  let o = oIn + 2;
  for (let i = 0; i < n; i += 1) {
    out.push({ wireId: d.getUint16(o, true), floorTick: d.getUint32(o + 2, true) });
    o += 6;
  }
  return out;
}

export function decodeTickFrame(u8: Uint8Array, pool?: TickDecodePool): { ackSeq: number; tickSeq: number; inputAck: number; updates: WireTickPlayer[]; count: number; quiet: number; reseats?: TickReseat[] } | null {
  const header = tickHeaderLen(u8[1]!);
  if (u8.length < header || u8[0] !== MAGIC || header === 0) {return null;}
  const v5 = u8[1] === WIRE_TICK_V5;
  const d = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const ackSeq = d.getUint32(2, true);
  const tickSeq = d.getUint32(6, true);
  const inputAck = d.getUint32(10, true);
  const count = u8[14]!;
  const v1 = u8[1] === WIRE_TICK_V1;
  const v3 = u8[1] === WIRE_TICK_V3;
  const v4 = isV4TickKind(u8[1]!);
  const quiet = v5 ? u8[15]! : 0;
  // Minimum guaranteed bytes after the id - covers the whole record
  // minus the optional sheep byte (v1 f32 pos: 12+6+4+2+1+1, v2 i32
  // pos: 12+6+4+2+1+1 - coincidentally both 26).
  const tail = 26;
  const slots = pool ? pool.slots : [];
  // v4 records decode into their retained baseline objects in place - 
  // a frame that dies mid-way would leave half-applied state that later
  // deltas inherit. Track touched wireIds so a failure can evict them:
  // the corrupt frame degrades to a lost frame and heals on the next
  // full (~750ms) instead of poisoning every delta until then.
  const touched: number[] = [];
  const fail = (): null => {
    for (const id of touched) {pool?.byId?.delete(id);}
    return null;
  };
  let o = header;
  for (let i = 0; i < count; i += 1) {
    if (o >= u8.length) {return fail();}
    const head = resolveWireHead(d, u8, o, { v3, v4, tail }, pool);
    if (!head) {return fail();}
    const { o: oHead, wireId, playerId } = head;
    o = oHead;
    const { u, v4HadBase } = seatRecord(pool, slots, i, v4, wireId, touched);
    u.playerId = playerId;
    u.wireId = wireId;
    if (v4) {
      const mask = u8[((o += 1) - 1)]!;
      const o2 = decodeV4Groups(d, u8, o, u, mask);
      if (o2 < 0) {return fail();}
      o = o2;
      if (v4DropRow(u, mask, v4HadBase, pool, wireId)) {continue;}
      pool?.byId?.set(wireId, u);
      continue;
    }
    o = decodeLegacyPlayer(d, u8, o, u, v1);
  }
  // No slice: the pooled slots array outlives the frame - consumers loop
  // to `count` so a fresh updates[] per 30Hz frame stops being an alloc.
  // Optional reseat-floor trailer: 'R', count, then wireId+u32 floorTick.
  // Absent on old servers; malformed tails are ignored rather than
  // invalidating records already decoded cleanly.
  const reseats = decodeTickReseats(u8, d, o);
  return { ackSeq, tickSeq, inputAck, updates: slots, count, quiet, reseats };
}

/** v4 decodes into the per-wireId slot so masked groups inherit the
 *  last-decoded values (a fresh baseline zero-fills); flat slots stay
 *  for v1/v3 frames, pooled across frames to stop per-frame allocs. */
function seatRecord(pool: TickDecodePool | undefined, slots: WireTickPlayer[], i: number, v4: boolean, wireId: number, touched: number[]): { u: WireTickPlayer; v4HadBase: boolean } {
  const blank = (): WireTickPlayer => ({ playerId: '', position: { x: 0, y: 0, z: 0 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 }, health: 0, isDead: false } as WireTickPlayer);
  if (v4) {
    touched.push(wireId); // any mutation below reaches the baseline
    const base = pool?.byId?.get(wireId);
    const u = base ?? blank();
    slots[i] = u;
    return { u, v4HadBase: base !== undefined };
  }
  let u = slots[i] as WireTickPlayer | undefined;
  if (!u) {
    u = blank();
    slots[i] = u;
  }
  return { u, v4HadBase: false };
}

/** Record head by version: v3/v4 carry a u16 wireId resolved through
 *  the roster, legacy frames a length-prefixed string id. Bounds-checks
 *  the fixed record minimum (v3 29B, v4 15B - variable-length records
 *  check each present group again as it decodes). Null = truncated. */
function resolveWireHead(d: DataView, u8: Uint8Array, oIn: number, fmt: { v3: boolean; v4: boolean; tail: number }, pool: TickDecodePool | undefined): { o: number; wireId: number; playerId: string } | null {
  const { v3, v4, tail } = fmt;
  let o = oIn;
  if (v3) {
    if (o + 29 > u8.length) {return null;}
    const wireId = d.getUint16(o, true); o += 2;
    return { o, wireId, playerId: pool?.resolveId?.(wireId) ?? '' };
  }
  if (v4) {
    if (o + 15 > u8.length) {return null;}
    const wireId = d.getUint16(o, true); o += 2;
    return { o, wireId, playerId: pool?.resolveId?.(wireId) ?? '' };
  }
  const idLen = u8[((o += 1) - 1)]!;
  if (o + idLen + tail > u8.length) {return null;}
  const playerId = DEC.decode(u8.subarray(o, o + idLen)); o += idLen;
  return { o, wireId: 0, playerId };
}

/** v4 row eviction, two cases, both drop via the empty-id convention:
 *  a masked delta without a decode baseline is undecodable (inherited
 *  fields would read as zeros until the next forced-full ~750ms), and
 *  hp0+alive violates the encoder's wire-row invariant so it can only
 *  be corruption - left alone it persists FOREVER since hp is masked
 *  out of every delta until it changes. Dropping the poisoned baseline
 *  means later deltas self-drop and the next periodic full reseeds. */
function v4DropRow(u: WireTickPlayer, mask: number, v4HadBase: boolean, pool: TickDecodePool | undefined, wireId: number): boolean {
  if (!v4HadBase && (mask & V4_MASK_FULL) !== V4_MASK_FULL) {
    u.playerId = '';
    return true;
  }
  if (u.health === 0 && !u.isDead) {
    pool?.byId?.delete(wireId);
    u.playerId = '';
    return true;
  }
  return false;
}

/** The MOVEKEYS tail group: directional keys sign-decode through the
 *  same enum the encoder quantized. Own function so the group table in
 *  decodeV4Groups stays flat. */
function decodeMoveKeysGroup(_d: DataView, u8: Uint8Array, oIn: number, u: WireTickPlayer, mask: number): number {
  let o = oIn;
  if ((mask & V4_MASK_MOVEKEYS) === 0) {return o;}
  if (o + 1 > u8.length) {return -1;}
  const keys = u8[((o += 1) - 1)]!;
  u.moveF = bits2sign(keys & 3);
  u.moveR = bits2sign((keys >> 2) & 3);
  u.moveJump = (keys & 0x10) === 0 ? 0 : 1;
  u.moveSprint = (keys & 0x20) === 0 ? 0 : 1;
  return o;
}

/** v4 masked groups in wire order: pos is always present (i32xq x3),
 *  then VEL/ROT/HP_PING/FLAGS_SHEEP per mask bit, each bounds-checked as
 *  it decodes - a truncated frame must die, not read past the buffer.
 *  Returns the new cursor or -1 on truncation. */
function decodeV4Groups(d: DataView, u8: Uint8Array, oIn: number, u: WireTickPlayer, mask: number): number {
  let o = oIn;
  if (o + 12 > u8.length) {return -1;}
  u.position.x = d.getInt32(o, true) * POS_Q; o += 4;
  u.position.y = d.getInt32(o, true) * POS_Q; o += 4;
  u.position.z = d.getInt32(o, true) * POS_Q; o += 4;
  if (mask & V4_MASK_VEL) {
    if (o + 6 > u8.length) {return -1;}
    o = unpackVel(d, o, u.velocity);
  }
  if (mask & V4_MASK_ROT) {
    if (o + 4 > u8.length) {return -1;}
    o = unpackRot(d, o, u.rotation);
  }
  if (mask & V4_MASK_HP_PING) {
    if (o + 4 > u8.length) {return -1;}
    u.health = d.getUint16(o, true); o += 2;
    const pingRaw = u8[((o += 1) - 1)]!;
    u.ping = pingRaw > 0 ? pingRaw : undefined;
    u.armor = u8[((o += 1) - 1)]!;
  }
  if (mask & V4_MASK_FLAGS_SHEEP) {
    if (o + 2 > u8.length) {return -1;}
    const flags = u8[((o += 1) - 1)]!;
    const sheep = u8[((o += 1) - 1)]!;
    u.isDead = (flags & 1) !== 0;
    u.ski = (flags & 2) === 0 ? 0 : 1;
    u.status = flags & STATUS_MASK;
    u.jet = (sheep & 0x80) === 0 ? 0 : 1;
    u.sheep = (sheep & 0x7F) > 0 ? sheep & 0x7F : undefined;
  }
  return decodeMoveKeysGroup(d, u8, o, u, mask);
}

/** v1/v3 fixed-layout record tail: pos (f32 or i32xq) + vel + rot +
 *  health + ping + flags, plus v1's optional trailing sheep byte.
 *  Bounds were guaranteed by the 26-byte tail check at record start. */
function decodeLegacyPlayer(d: DataView, u8: Uint8Array, oIn: number, u: WireTickPlayer, v1: boolean): number {
  let o = oIn;
  if (v1) {
    u.position.x = d.getFloat32(o, true); o += 4;
    u.position.y = d.getFloat32(o, true); o += 4;
    u.position.z = d.getFloat32(o, true); o += 4;
  } else {
    u.position.x = d.getInt32(o, true) * POS_Q; o += 4;
    u.position.y = d.getInt32(o, true) * POS_Q; o += 4;
    u.position.z = d.getInt32(o, true) * POS_Q; o += 4;
  }
  o = unpackVel(d, o, u.velocity);
  o = unpackRot(d, o, u.rotation);
  u.health = d.getUint16(o, true); o += 2;
  const pingRaw = u8[((o += 1) - 1)]!;
  const flags = u8[((o += 1) - 1)]!;
  const sheep = o < u8.length ? u8[((o += 1) - 1)]! : 0;
  u.isDead = (flags & 1) !== 0;
  u.ping = pingRaw > 0 ? pingRaw : undefined;
  u.ski = (flags & 2) === 0 ? 0 : 1;
  u.status = flags & STATUS_MASK;
  u.jet = (sheep & 0x80) === 0 ? 0 : 1;
  u.sheep = (sheep & 0x7F) > 0 ? sheep & 0x7F : undefined;
  return o;
}

/** Receiver-side v3 roster: feed every JSON message through feed() and
 *  pass `pool` to decodeTickFrame - handles the gameState snapshot and
 *  'wireIds' deltas in one place (probes, netbot, replay tools). */
export class WireIdRoster {
  readonly ids = new Map<number, string>();
  readonly pool: TickDecodePool = { slots: [], byId: new Map(), resolveId: (id): string | undefined => this.ids.get(id) };
  feed(m: { type?: string; add?: Record<number, string>; wireIds?: Record<number, string> }): void {
    if (m.type === 'wireIds' && m.add) {
      for (const [id, pid] of Object.entries(m.add)) {
        const n = Number(id);
        // Re-seat without remove still retires the prior baseline.
        if (this.ids.has(n)) {this.pool.byId?.delete(n);}
        this.ids.set(n, pid);
      }
      // A retired id's decode baseline dies with it - a later reissue
      // must seat a fresh full record, never inherit the old owner's.
      for (const id of (m as { remove?: number[] }).remove ?? []) {this.pool.byId?.delete(Number(id));}
    } else if (m.type === 'gameState') {
      this.ids.clear();
      // Fresh epoch: masked deltas must not inherit fields a previous
      // room's wireId left decoded (a reassigned id would inherit stale
      // health/vel until its next change).
      this.pool.byId?.clear();
      if (m.wireIds) {for (const [id, pid] of Object.entries(m.wireIds)) {this.ids.set(Number(id), pid);}}
    }
  }
}

/** tickSeq → server time: frames run at CONFIG.tickRate (20Hz = 50ms).
 *  Snapshot timelines must be stamped with this, not packet-arrival
 *  wall time - arrival stamps fold transport jitter into the render
 *  position itself (the rubberband source). */
export const SERVER_TICK_MS = 50;
/** One sim quantum in seconds - server stepAll loops and client replays
 *  must agree or every edge/replay drifts one quantum per miss. */
export const SIM_TICK_DT = SERVER_TICK_MS / 1000;

/** Combat noise ring TTL - server `noises` and the client senses mirror
 *  must agree or offline bots hear less than online ones. */
export const NOISE_TTL_MS = 2000;

/** v4 record delta mask bits (position is unconditional - a record only
 *  exists when its carrier moved enough to matter, and pos is the load-
 *  bearing field interp can never inherit). */
export const V4_MASK_VEL = 0x02;
export const V4_MASK_ROT = 0x04;
export const V4_MASK_HP_PING = 0x08;
export const V4_MASK_FLAGS_SHEEP = 0x10;
/** Directional input keys - own group because inputs hold for seconds:
 *  the byte costs nothing while a key is held, emitting only on edges. */
export const V4_MASK_MOVEKEYS = 0x20;
/** All groups present - the encoder's "fresh" record carries every bit,
 *  which is also the ONLY record a baseline-less decoder may accept. */
export const V4_MASK_FULL = V4_MASK_VEL | V4_MASK_ROT | V4_MASK_HP_PING | V4_MASK_FLAGS_SHEEP | V4_MASK_MOVEKEYS;

/** Basis depth: each encode masks against the state from this many
 *  encodes ago, so a field that changed once rides the wire K times - 
 *  a dropped datagram (or short burst) self-heals on the next frame
 *  instead of waiting on the forced full. Per-client acked baselines
 *  would be tighter still, but cost an encode per recipient; this
 *  shared K-basis buys most of the same loss resilience for free. */
export const V4_BASIS_DEPTH = 3;

interface V4Snap {
  wireId: number;
  velX: number; velY: number; velZ: number;
  yaw: number; pitch: number;
  hp: number; armor: number; flags: number; sheepJet: number; moveKeys: number;
}

/** Encoder-side retained state per record slot - a ring of the last
 *  V4_BASIS_DEPTH wire-QUANTIZED states, so the mask decision matches
 *  what the receiver will have, not the pre-quantization floats.
 *  `wireId` detects slot reuse: a reassigned wireId forces a full
 *  record. ringPos always points at the oldest slot (next to retire). */
export interface V4Last {
  ringPos: number;
  slots: V4Snap[];
}
export function v4Last(): V4Last {
  return { ringPos: 0, slots: Array.from({ length: V4_BASIS_DEPTH }, snap) };
}

/** v4 record: wireId(2) + mask(1) + pos(12, i32×3) + present groups.
 *  Full record = 31B, minimum delta = 15B. */
export function encodeTickPlayerV4(wireId: number, p: WireTickPlayer, into: TickEncodeScratch, last: V4Last, forceFull: boolean): Uint8Array {
  const { buf, u8, d } = into;
  // Quantize first - the mask compares wire values, so sub-LSB wiggle
  // doesn't churn bytes for nothing.
  const q = quantV4(p, into.q);
  const { velX, velY, velZ, yaw, pitch, hp, pingB, armorB, flags, sheepJet, moveKeys } = q;
  const basis = last.slots[last.ringPos]!;
  const fresh = forceFull || basis.wireId !== wireId || basis.hp < 0;
  const mask = v4Mask(fresh, basis, q);
  let o = 0;
  d.setUint16(o, wireId, true); o += 2;
  u8[((o += 1) - 1)] = mask;
  o = packPos(d, o, p.position.x, p.position.y, p.position.z);
  if (mask & V4_MASK_VEL) { d.setInt16(o, velX, true); o += 2; d.setInt16(o, velY, true); o += 2; d.setInt16(o, velZ, true); o += 2; }
  if (mask & V4_MASK_ROT) { d.setUint16(o, yaw, true); o += 2; d.setInt16(o, pitch, true); o += 2; }
  if (mask & V4_MASK_HP_PING) { d.setUint16(o, hp, true); o += 2; u8[((o += 1) - 1)] = pingB; u8[((o += 1) - 1)] = armorB; }
  if (mask & V4_MASK_FLAGS_SHEEP) { u8[((o += 1) - 1)] = flags; u8[((o += 1) - 1)] = sheepJet; }
  if (mask & V4_MASK_MOVEKEYS) { u8[((o += 1) - 1)] = moveKeys; }
  seedV4Basis(last, basis, wireId, q, fresh);
  last.ringPos = (last.ringPos + 1) % last.slots.length;
  return new Uint8Array(buf, 0, o);
}

/** flags and sheepJet share the group: one byte each, splitting buys
 *  1B at the cost of another mask bit. */
function v4SimMask(fresh: boolean, basis: V4Last['slots'][number], q: V4Quant): number {
  let mask = 0;
  if (fresh || basis.velX !== q.velX || basis.velY !== q.velY || basis.velZ !== q.velZ) {mask |= V4_MASK_VEL;}
  if (fresh || basis.yaw !== q.yaw || basis.pitch !== q.pitch) {mask |= V4_MASK_ROT;}
  return mask;
}
function v4MetaMask(fresh: boolean, basis: V4Last['slots'][number], q: V4Quant): number {
  let mask = 0;
  if (fresh || basis.hp !== q.hp || basis.armor !== q.armorB) {mask |= V4_MASK_HP_PING;}
  if (fresh || basis.flags !== q.flags || basis.sheepJet !== q.sheepJet) {mask |= V4_MASK_FLAGS_SHEEP;}
  if (fresh || basis.moveKeys !== q.moveKeys) {mask |= V4_MASK_MOVEKEYS;}
  return mask;
}
function v4Mask(fresh: boolean, basis: V4Last['slots'][number], q: V4Quant): number {
  return v4SimMask(fresh, basis, q) | v4MetaMask(fresh, basis, q);
}

/** Sign to 2-bit wire enum: 0 neutral, 1 positive, 2 negative - analog
 *  fractions clamp to their sign; the dead-reckoner consumes direction. */
function sign2bits(v: number): number {
  if (v > 0.25) {return 1;}
  if (v < -0.25) {return 2;}
  return 0;
}
function bits2sign(b: number): number {
  if (b === 1) {return 1;}
  if (b === 2) {return -1;}
  return 0;
}

/** Sign-quantized directional keys byte: fwd/right 2 bits each, jump and
 *  sprint one bit. Dead rows zero the keys like every other held-input
 *  channel (corpse-no-channels). */
function quantMoveKeys(p: WireTickPlayer): number {
  if (p.isDead) {return 0;}
  return sign2bits(p.moveF ?? 0) | (sign2bits(p.moveR ?? 0) << 2) | (p.moveJump ? 0x10 : 0) | (p.moveSprint ? 0x20 : 0);
}

/** Quantize to wire resolution first - the mask compares wire values,
 *  so sub-LSB wiggle doesn't churn bytes for nothing. */
function quantV4(p: WireTickPlayer, out: V4Quant): V4Quant {
  out.velX = Math.round(p.velocity.x * 10); out.velY = Math.round(p.velocity.y * 10); out.velZ = Math.round(p.velocity.z * 10);
  out.yaw = Math.round(((p.rotation.yaw % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2) * (65_535 / (Math.PI * 2)));
  out.pitch = Math.round(Math.max(-Math.PI, Math.min(Math.PI, p.rotation.pitch)) * (32_767 / Math.PI));
  out.hp = Math.max(0, Math.min(65_535, Math.round(p.health)));
  out.pingB = p.ping === undefined ? 0 : Math.max(0, Math.min(255, Math.round(p.ping)));
  out.armorB = Math.max(0, Math.min(255, Math.round(p.armor ?? 0)));
  out.flags = (p.isDead ? 1 : 0) | (p.ski ? 2 : 0) | ((p.status ?? 0) & STATUS_MASK);
  out.sheepJet = Math.max(0, Math.min(100, Math.round(p.sheep ?? 0))) | (p.jet ? 0x80 : 0);
  out.moveKeys = quantMoveKeys(p);
  return out;
}

/** A fresh basis reseeds every slot so subsequent deltas mask against
 *  THIS state - the K-send redundancy window starts clean, not against
 *  whatever the retired owner's history still held. */
function seedV4Basis(last: V4Last, basis: V4Last['slots'][number], wireId: number, q: V4Quant, fresh: boolean): void {
  if (fresh) {
    for (const s of last.slots) {
      s.wireId = wireId; s.velX = q.velX; s.velY = q.velY; s.velZ = q.velZ;
      s.yaw = q.yaw; s.pitch = q.pitch; s.hp = q.hp; s.armor = q.armorB; s.flags = q.flags; s.sheepJet = q.sheepJet; s.moveKeys = q.moveKeys;
    }
    return;
  }
  basis.wireId = wireId; basis.velX = q.velX; basis.velY = q.velY; basis.velZ = q.velZ;
  basis.yaw = q.yaw; basis.pitch = q.pitch; basis.hp = q.hp; basis.armor = q.armorB; basis.flags = q.flags; basis.sheepJet = q.sheepJet; basis.moveKeys = q.moveKeys;
}

/** Far-tier sparse variant: strip VEL|ROT groups from an encoded v4
 *  record. Masked-out groups emit the receiver's retained slot values,
 *  so a >600m speck keeps dead-reckoning its last-seen velocity instead
 *  of paying 10B/record for a refresh it can't resolve on screen anyway
 *  (15-20B vs 25-30B). Never substitute on force sends - knockback
 *  extrapolation needs the vel. Writes into `into` like the encoders. */
export function sparseV4Record(rec: Uint8Array, into: TickEncodeScratch): Uint8Array {
  const mask = rec[2]! & ~(V4_MASK_VEL | V4_MASK_ROT);
  const { u8: out } = into;
  out[0] = rec[0]!; out[1] = rec[1]!; out[2] = mask;
  out.set(rec.subarray(3, 15), 3); // wireId u16 + mask + pos i32×3
  let i = 15, o = 15;
  if (rec[2]! & V4_MASK_VEL) {i += 6;}
  if (rec[2]! & V4_MASK_ROT) {i += 4;}
  if (rec[2]! & V4_MASK_HP_PING) {out.set(rec.subarray(i, i + 4), o); o += 4; i += 4;}
  if (rec[2]! & V4_MASK_FLAGS_SHEEP) {out.set(rec.subarray(i, i + 2), o); o += 2; i += 2;}
  if (rec[2]! & V4_MASK_MOVEKEYS) {out.set(rec.subarray(i, i + 1), o); o += 1;}
  return out.subarray(0, o);
}


/** Batch container: one frame per tick carries every ball segment - 
 *  ~250 tiny reliable frames/s at 25 balls become ≤20/s. *//** Per-conn tick coalescing: everything a socket earns in one tick
 *  (tick frame + in-tick events) ships as ONE send - u16 len-prefixed
 *  subframes. Cuts socket-write syscalls ~3-4× under combat. *//** Mid-flight bounce keyframe: the authority shell reflected off dirt -
 *  replicas reseat to the exact post-bounce state instead of amplifying
 *  initial-condition noise across the remaining ricochets. Fixed 42B. */
export function encodeBatch(frames: Uint8Array[], into?: Uint8Array): Uint8Array {
  let n = 2;
  for (const f of frames) {n += 2 + f.length;}
  // `into` callers pass a send-consumed-synchronously scratch - the view
  // is overwritten by the next batch, so it's only safe where the send
  // copies at call time (uWS does).
  const out = into && into.byteLength >= n ? into.subarray(0, n) : new Uint8Array(n);
  out[0] = MAGIC; out[1] = WIRE_BATCH;
  let o = 2;
  // u16le by hand - a DataView wrapper per batched send was pure allocation.
  for (const f of frames) {
    out[o] = f.length & 0xFF; out[o + 1] = f.length >>> 8; o += 2;
    out.set(f, o); o += f.length;
  }
  return out;
}

/** Iterate a batch's len-prefixed subframes - each is a complete wire
 *  frame; a truncated tail just ends the walk (subframe zeroed). */
export function* iterBatch(u8: Uint8Array): Generator<Uint8Array> {
  const d = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let o = 2;
  while (o + 2 <= u8.length) {
    const n = d.getUint16(o, true); o += 2;
    if (o + n > u8.length) {return;}
    yield u8.subarray(o, o + n);
    o += n;
  }
}
/** jump / jetpack: `{ type, position }` - 14B vs ~85B JSON. */
export function encodePosClaim(kind: number, pos: WireVec3): Uint8Array {
  const buf = new ArrayBuffer(14);
  const u8 = new Uint8Array(buf);
  const d = new DataView(buf);
  u8[0] = MAGIC; u8[1] = kind;
  d.setFloat32(2, pos.x, true); d.setFloat32(6, pos.y, true); d.setFloat32(10, pos.z, true);
  return u8;
}

export function decodePosClaim(u8: Uint8Array, kind: number): { position: WireVec3 } | null {
  if (u8.length < 14 || u8[0] !== MAGIC || u8[1] !== kind) {return null;}
  const d = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const x = d.getFloat32(2, true), y = d.getFloat32(6, true), z = d.getFloat32(10, true);
  if (!Number.isFinite(x + y + z)) {return null;}
  return { position: { x, y, z } };
}

type ShotWire = { weaponType: number; pos?: WireVec3; dir?: WireVec3; vel?: WireVec3; shotId?: string; fireAt?: number; drawMs?: number; shotSeq?: number };

function writeShotVec(d: DataView, o: number, v: WireVec3): number {
  d.setFloat32(o, v.x, true); d.setFloat32(o + 4, v.y, true); d.setFloat32(o + 8, v.z, true);
  return o + 12;
}

function shotByteLength(s: ShotWire, sid: Uint8Array | null): number {
  return 12 + (s.pos ? 12 : 0) + (s.dir ? 12 : 0) + (sid ? 1 + sid.length : 0) + (s.vel ? 12 : 0) + (s.drawMs === undefined ? 0 : 4) + (s.shotSeq === undefined ? 0 : 4);
}

function shotFlags(s: ShotWire, sid: Uint8Array | null): number {
  return (s.pos ? 1 : 0) | (s.dir ? 2 : 0) | (sid ? 4 : 0) | (s.vel ? 8 : 0) | (s.drawMs === undefined ? 0 : 16) | (s.shotSeq === undefined ? 0 : 32);
}

/** shotFired: weaponType u8 + presence flags + optional pos/dir/shotId
 *  + fireAt f64 (0 = absent). Field PRESENCE is semantic (a bare intent's absent dir
 *  must not spawn a shell) - flags mirror the JSON message exactly.
 *  ~12-49B vs ~190B JSON. */
export function encodeShot(s: ShotWire): Uint8Array {
  const sid = s.shotId ? ENC.encode(s.shotId) : null;
  const buf = new ArrayBuffer(shotByteLength(s, sid));
  const u8 = new Uint8Array(buf);
  const d = new DataView(buf);
  u8[0] = MAGIC; u8[1] = WIRE_SHOT;
  u8[2] = s.weaponType & 0xFF;
  u8[3] = shotFlags(s, sid);
  let o = 4;
  if (s.pos) {o = writeShotVec(d, o, s.pos);}
  if (s.dir) {o = writeShotVec(d, o, s.dir);}
  if (sid) {u8[o] = sid.length; u8.set(sid, o + 1); o += 1 + sid.length;}
  d.setFloat64(o, s.fireAt ?? 0, true); o += 8;
  // Owner-velocity inheritance rides last: flag-bit extensibility means
  // a legacy decoder stops at fireAt and never misreads the frame.
  if (s.vel) {o = writeShotVec(d, o, s.vel);}
  // Charge-draw truth rides last for the same rolling-compat reason: old
  // decoders stop before it, new ones use it instead of cross-lane timing.
  if (s.drawMs !== undefined) {d.setFloat32(o, s.drawMs, true); o += 4;}
  // Per-weapon causal claim order rides last. Volatile delivery may reorder
  // shots; the server uses this only to hold a future claim for its missing
  // predecessor, never as payment proof by itself.
  if (s.shotSeq !== undefined) {d.setUint32(o, s.shotSeq >>> 0, true);}
  return u8;
}

function readShotVec(d: DataView, u8: Uint8Array, o: number): { v: WireVec3; next: number } | null {
  if (o + 12 > u8.length) {return null;}
  const x = d.getFloat32(o, true), y = d.getFloat32(o + 4, true), z = d.getFloat32(o + 8, true);
  return Number.isFinite(x + y + z) ? { v: { x, y, z }, next: o + 12 } : null;
}

function readFlagShotVec(d: DataView, u8: Uint8Array, o: number, flags: number, bit: number): { v?: WireVec3; next: number } | null {
  if ((flags & bit) === 0) {return { next: o };}
  const hit = readShotVec(d, u8, o);
  return hit ? { v: hit.v, next: hit.next } : null;
}

function readShotId(u8: Uint8Array, o: number): { v: string; next: number } | null {
  if (o + 1 > u8.length) {return null;}
  const n = u8[o]!;
  if (o + 1 + n > u8.length) {return null;}
  return { v: DEC.decode(u8.subarray(o + 1, o + 1 + n)), next: o + 1 + n };
}

function isShotFrame(u8: Uint8Array): boolean {
  return u8.length >= 12 && u8[0] === MAGIC && u8[1] === WIRE_SHOT;
}

/** Optional trailing fields after the mandatory fireAt stamp. A truncated
 *  optional vector makes every later offset unknowable, so parsing stops
 *  there while keeping the already-valid base claim. */
function readShotTail(d: DataView, u8: Uint8Array, o: number, flags: number, r: ShotWire): void {
  let at = o;
  if (flags & 8) {
    const vel = readShotVec(d, u8, at);
    if (!vel) {return;}
    r.vel = vel.v; at = vel.next;
  }
  if ((flags & 16) && at + 4 <= u8.length) {
    const drawMs = d.getFloat32(at, true);
    if (Number.isFinite(drawMs)) {r.drawMs = drawMs;}
    at += 4;
  }
  if ((flags & 32) && at + 4 <= u8.length) {
    const shotSeq = d.getUint32(at, true);
    if (shotSeq > 0) {r.shotSeq = shotSeq;}
  }
}

export function decodeShot(u8: Uint8Array): ShotWire | null {
  if (!isShotFrame(u8)) {return null;}
  const d = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const flags = u8[3]!;
  let o = 4;
  const r: ShotWire = { weaponType: u8[2]! };
  const pos = readFlagShotVec(d, u8, o, flags, 1);
  if (!pos) {return null;}
  if (pos.v) {r.pos = pos.v;}
  o = pos.next;
  const dir = readFlagShotVec(d, u8, o, flags, 2);
  if (!dir) {return null;}
  if (dir.v) {r.dir = dir.v;}
  o = dir.next;
  if (flags & 4) {
    const sid = readShotId(u8, o);
    if (!sid) {return null;}
    r.shotId = sid.v; o = sid.next;
  }
  if (o + 8 > u8.length) {return null;}
  const fireAt = d.getFloat64(o, true);
  if (!Number.isFinite(fireAt)) {return null;}
  // 0 is the absence sentinel: pre-sync clients have no server-clock stamp,
  // while a real epoch-milliseconds stamp is never exactly zero. Treating the
  // sentinel as a stamp clamped every unsynced claim to now-3s and starved
  // time-based ammo regen.
  if (fireAt !== 0) {r.fireAt = fireAt;}
  readShotTail(d, u8, o + 8, flags, r);
  return r;
}

