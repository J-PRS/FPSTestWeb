/* oxlint-disable no-plusplus -- byte-codec cursor idiom: u8[o++] = x is one
 * dense line per byte field - what makes the codec verifiable against the
 * format table. */

/** Leaf primitives of the binary wire codec: the frame constants, the
 *  text coders, the shared vector shapes, and the outbound event-ring
 *  scratch. Both wire.ts (tick/position family) and wireEv.ts (event
 *  relays) build on these - keeping them in one leaf avoids the import
 *  cycle a wire<->wireEv split would otherwise create. */

export const MAGIC = 0x54; // 'T'

export const ENC = new TextEncoder();
export const DEC = new TextDecoder();

export interface WireVec3 { x: number; y: number; z: number }
export interface WireRot { yaw: number; pitch: number }

/** NaN/Inf in a decoded vector poisons whatever sim consumes it -
 *  one guard every wire-consumer funnel calls before trusting xyz. */
export function finiteVec(v: { x: number; y: number; z: number }): boolean {
  return Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

/** Outbound event-frame ring: encoders write through a shared DataView
 *  into the next slot, return a sized subarray view. A frame stays valid
 *  until EV_SLOTS further encodes (~10+ ticks of headroom at real event
 *  rates) - the collect path consumes at tick-end flush, immediate sends
 *  at ws.send(). Anything retained longer (the reclaim journal, segment
 *  queues) MUST copy - that's one slice() per journaled event instead
 *  of a buffer+view+DataView alloc per encode. len > EV_SLOT falls back
 *  to a normal alloc, so callers never branch. */
const EV_SLOTS = 128;
const EV_SLOT = 256;
const evBuf = new ArrayBuffer(EV_SLOTS * EV_SLOT);
const evDv = new DataView(evBuf);
const evViews: Uint8Array[] = [];
for (let i = 0; i < EV_SLOTS; i += 1) {evViews.push(new Uint8Array(evBuf, i * EV_SLOT, EV_SLOT));}
let evAt = 0;

/** True when `u8` is a view into the shared ring - any sink that RETAINS
 *  the frame past the next evScratch() call must copy. Queued outbox
 *  frames are the hazard: >128 distinct encodes before flush wraps the
 *  ring and rewrites the queued bytes into a different event. */
export function isEvScratch(u8: Uint8Array): boolean {
  return u8.buffer === evBuf;
}

export function evScratch(len: number): { u8: Uint8Array; dv: DataView } {
  if (len > EV_SLOT) {
    const buf = new ArrayBuffer(len);
    return { u8: new Uint8Array(buf), dv: new DataView(buf) };
  }
  const u8 = evViews[evAt]!;
  evAt = (evAt + 1) % EV_SLOTS;
  return { u8, dv: evDv };
}

// Frame-type tags - one versioned format table; values are frozen so
// recorded .rec captures keep playing. Families import what they encode.
export const WIRE_POSITION = 0x01;
export const WIRE_INPUTMOVE = 0x08;
export const WIRE_JSON = 0x09; // raw JSON bytes riding the binary lane
export const WIRE_TICK = 0x04; // v2: positions are i16-quantized (POS_Q)
export const WIRE_TICK_V1 = 0x02; // legacy f32 positions - decode-only,
export const WIRE_TICK_V3 = 0x06;
export const WIRE_TICK_V4 = 0x07;
export const WIRE_TICK_V5 = 0x1B;
export const WIRE_BALLSEG = 0x03;
export const WIRE_BALLBATCH = 0x0A; // 0x04/0x05 are tick-family tags - lane routers treat them as tickUpdate
export const WIRE_PROJSPAWN = 0x0B;
export const WIRE_PROJGONE = 0x0C;
export const WIRE_BATCH = 0x0D;
export const WIRE_PROJBOUNCE = 0x1A;
export const WIRE_JUMP = 0x0E;
export const WIRE_JETPACK = 0x0F;
export const WIRE_SHOT = 0x10;
export const WIRE_HIT = 0x13;
export const WIRE_E_JUMP = 0x14;
export const WIRE_E_JET = 0x15;
export const WIRE_E_LANDED = 0x16;
export const WIRE_E_SHOT = 0x17;
export const WIRE_E_KNOCK = 0x18;
export const WIRE_KILL = 0x19;
