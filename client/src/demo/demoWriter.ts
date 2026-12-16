// Binary serializer for demo files.
// Uses DataView for efficient binary read/write.
// Format: magic(1) + version(4) + header fields + frames + events

import { DEMO_DEPLOY_KINDS, DEMO_PICKUP_KINDS, DEMO_SPECIES, type DemoFile } from './types.js';
import { getRunSeed } from './demoSeed.js';
import { BALL_VARIANT_HEALTH, BALL_VARIANT_SCALE } from '../../../shared/ballSim.js';

// CRC32 lookup table

// Writer half of the demo codec - record encoders + serialize(). The
// reader lives in demoReader.ts; record sizes are shared from here.
// Slice-by-16 tables: T0 is the classic byte table, Tn derived by one
// more table shift. Same CRC32 output bit-for-bit, but the hot loop eats
// 16 bytes per iteration (~4x faster than byte-at-a-time measured).
const crcTables = ((): Uint32Array[] => {
  const t0 = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let crc = i;
    for (let j = 0; j < 8; j += 1) {
      crc = (crc & 1) ? (0xED_B8_83_20 ^ (crc >>> 1)) : (crc >>> 1);
    }
    t0[i] = crc;
  }
  const tables: Uint32Array[] = [t0];
  for (let n = 1; n < 16; n += 1) {
    const prev = tables[n - 1]!;
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i += 1) {
      t[i] = (prev[i]! >>> 8) ^ t0[prev[i]! & 0xFF]!;
    }
    tables.push(t);
  }
  return tables;
})();
const crcTable = crcTables[0]!;

// Reads 4 bytes little-endian without a DataView - alignment-free.
function u32le(data: Uint8Array, p: number): number {
  return data[p]! | (data[p + 1]! << 8) | (data[p + 2]! << 16) | (data[p + 3]! << 24);
}

// Shared core: crc carries in/out un-complemented so the chunked smooth
// variant can pause mid-stream.
function crc32Range(data: Uint8Array, from: number, to: number, crcIn: number): number {
  let crc = crcIn;
  let p = from;
  const T = crcTables;
  while (p + 16 <= to) {
    crc ^= u32le(data, p);
    const d2 = u32le(data, p + 4);
    const d3 = u32le(data, p + 8);
    const d4 = u32le(data, p + 12);
    crc = T[15]![crc & 0xFF]! ^ T[14]![(crc >>> 8) & 0xFF]! ^ T[13]![(crc >>> 16) & 0xFF]! ^ T[12]![crc >>> 24]!
      ^ T[11]![d2 & 0xFF]! ^ T[10]![(d2 >>> 8) & 0xFF]! ^ T[9]![(d2 >>> 16) & 0xFF]! ^ T[8]![d2 >>> 24]!
      ^ T[7]![d3 & 0xFF]! ^ T[6]![(d3 >>> 8) & 0xFF]! ^ T[5]![(d3 >>> 16) & 0xFF]! ^ T[4]![d3 >>> 24]!
      ^ T[3]![d4 & 0xFF]! ^ T[2]![(d4 >>> 8) & 0xFF]! ^ T[1]![(d4 >>> 16) & 0xFF]! ^ T[0]![d4 >>> 24]!;
    p += 16;
  }
  while (p < to) {
    crc = crcTable[(crc ^ data[p]!) & 0xFF]! ^ (crc >>> 8);
    p += 1;
  }
  return crc;
}

export function crc32(data: Uint8Array): number {
  return (crc32Range(data, 0, data.length, 0xFF_FF_FF_FF) ^ 0xFF_FF_FF_FF) >>> 0;
}

/** Time-sliced crc32: the byte loop costs ~20ns/byte, so a 250KB clip is
 *  5ms+ of unbroken main-thread work - a frame hitch mid-match. Slice it
 *  into ~32KB chunks (~0.6ms each) and yield to the event loop between
 *  slices so rendering never loses a frame to a coolshot save. */
async function crc32Smooth(data: Uint8Array): Promise<number> {
  let crc = 0xFF_FF_FF_FF;
  const CHUNK = 32 * 1024;
  for (let i = 0; i < data.length; i += CHUNK) {
    const end = Math.min(i + CHUNK, data.length);
    crc = crc32Range(data, i, end, crc);
    if (end < data.length) {await new Promise((r): void => { setTimeout(r, 0); });}
  }
  return (crc ^ 0xFF_FF_FF_FF) >>> 0;
}

// Content-table fingerprint for the demo header (moved here from
// demoTables.ts to break the demoWriter <-> demoTables cycle: demoTables
// imports crc32 from this file, and this file previously imported
// demoTableHash back from demoTables). One-directional now.
export function demoTableHash(): number {
  const canonical = [
    DEMO_SPECIES.join(','),
    DEMO_DEPLOY_KINDS.join(','),
    DEMO_PICKUP_KINDS.join(','),
    BALL_VARIANT_SCALE.join(','),
    BALL_VARIANT_HEALTH.join(','),
  ].join('|');
  return crc32(new TextEncoder().encode(canonical));
}

// Write string: uint16 length + UTF-8 bytes
function writeString(view: DataView, pOffset: number, str: string): number {
  let offset = pOffset;
  const bytes = new TextEncoder().encode(str);
  view.setUint16(offset, bytes.length, true);
  offset += 2;
  for (const b of bytes) {
    view.setUint8(((offset += 1) - 1), b);
  }
  return offset;
}

// Frame size: 2 + 4 + 12 + 12 + 8 + 1 + 2 + 2 + 1 + 4 + 1 + 4 = 53 bytes
// (v8 appends u16 health + u16 armor). v4-7 read at 49, older at 48.
export const FRAME_SIZE = 53;
export const FRAME_SIZE_V7 = 49;
// Projectile event size: 1 + 4 + 12 + 12 + 2 + 1 + 12 + 2 + 1 + 12 + 1 = 60
// bytes (v6 appended targetType). v5 and older read at 59.
export const PROJECTILE_EVENT_SIZE = 60;
// Target event size: 1 + 4 + 12 + 12 + 2 + 1 + 4 + 1 + 12 = 49 bytes
export const TARGET_EVENT_SIZE = 49;
// Remote frame size: 4 + 2 + 12 + 12 + 4 + 4 + 1 + 7 = 46 bytes
// (v8 appends a 7-byte meta tail: team/hp/held/sheep/cls/status/wid).
// v7 and older read at 39.
export const REMOTE_FRAME_SIZE = 47;
export const REMOTE_FRAME_SIZE_V8 = 46;
export const REMOTE_FRAME_SIZE_V7 = 39;

// v5 trailer: tagged optional sections after remoteFrames - each is
// u8 tag + u32 payloadLen + payload. Unknown tags are skipped by the
// reader, so future sections slot in without a version bump.
export const SECTION_HMAP = 1;
export const SECTION_TOKEN = 2;
// Seek checkpoints: u32 count + f32 ascending timestamps. Versionless by
// design - old readers skip the tag, old files just seek from 0.
export const SECTION_SNAP = 3;
// Map look spec - JSON {fog, weather, atmosphere} so a clip replays the
// mission haze/sky it was recorded under (rimrock haze != caldera night).
export const SECTION_ATMO = 4;

function writeHmapSection(view: DataView, pOffset: number, hm: DemoFile['heightmap']): number {
  let offset = pOffset;
  if (!hm) {return offset;}
  view.setUint8(((offset += 1) - 1), SECTION_HMAP);
  const lenPos = offset; offset += 4;
  const start = offset;
  view.setUint16(offset, hm.gridN, true); offset += 2;
  view.setFloat32(offset, hm.heightScale, true); offset += 4;
  view.setFloat32(offset, hm.worldScale, true); offset += 4;
  view.setUint32(offset, hm.srcHash, true); offset += 4;
  view.setUint32(offset, hm.data.length, true); offset += 4;
  for (const b of hm.data) {view.setUint8(((offset += 1) - 1), b);}
  if (hm.corr && hm.corr.idx.length > 0) {
    view.setUint16(offset, hm.corr.grid, true); offset += 2;
    view.setUint32(offset, hm.corr.idx.length, true); offset += 4;
    for (let i = 0; i < hm.corr.idx.length; i += 1) {
      view.setUint32(offset, hm.corr.idx[i]!, true); offset += 4;
      view.setInt8(((offset += 1) - 1), hm.corr.delta[i]!);
    }
  }
  view.setUint32(lenPos, offset - start, true);
  return offset;
}

function writeFrames(view: DataView, pOffset: number, frames: DemoFile['frames']): number {
  let offset = pOffset;
  view.setUint32(offset, frames.length, true); offset += 4;
  for (const f of frames) {
    view.setUint16(offset, f.frameNumber, true); offset += 2;
    view.setFloat32(offset, f.timestamp, true); offset += 4;
    view.setFloat32(offset, f.posX, true); offset += 4;
    view.setFloat32(offset, f.posY, true); offset += 4;
    view.setFloat32(offset, f.posZ, true); offset += 4;
    view.setFloat32(offset, f.velX, true); offset += 4;
    view.setFloat32(offset, f.velY, true); offset += 4;
    view.setFloat32(offset, f.velZ, true); offset += 4;
    view.setFloat32(offset, f.yaw, true); offset += 4;
    view.setFloat32(offset, f.pitch, true); offset += 4;
    view.setUint8(((offset += 1) - 1), f.inputFlags);
    view.setInt16(offset, f.mouseDeltaX, true); offset += 2;
    view.setInt16(offset, f.mouseDeltaY, true); offset += 2;
    view.setUint8(((offset += 1) - 1), f.jetpackFlags);
    view.setFloat32(offset, f.jetpackFuel, true); offset += 4;
    view.setUint8(((offset += 1) - 1), f.weaponType);
    view.setUint16(offset, f.health, true); offset += 2;
    view.setUint16(offset, f.armor, true); offset += 2;
  }
  return offset;
}

function writeProjEvents(view: DataView, pOffset: number, events: DemoFile['projectileEvents']): number {
  let offset = pOffset;
  view.setUint32(offset, events.length, true); offset += 4;
  for (const e of events) {
    view.setUint8(((offset += 1) - 1), e.eventType);
    view.setFloat32(offset, e.timestamp, true); offset += 4;
    view.setFloat32(offset, e.posX, true); offset += 4;
    view.setFloat32(offset, e.posY, true); offset += 4;
    view.setFloat32(offset, e.posZ, true); offset += 4;
    view.setFloat32(offset, e.velX, true); offset += 4;
    view.setFloat32(offset, e.velY, true); offset += 4;
    view.setFloat32(offset, e.velZ, true); offset += 4;
    view.setUint16(offset, e.projectileId, true); offset += 2;
    view.setUint8(((offset += 1) - 1), e.weaponType);
    view.setFloat32(offset, e.surfaceNormalX, true); offset += 4;
    view.setFloat32(offset, e.surfaceNormalY, true); offset += 4;
    view.setFloat32(offset, e.surfaceNormalZ, true); offset += 4;
    view.setUint16(offset, e.targetId, true); offset += 2;
    view.setUint8(((offset += 1) - 1), e.targetType);
    view.setUint8(((offset += 1) - 1), e.hasPeakPosition ? 1 : 0);
    view.setFloat32(offset, e.peakPosX, true); offset += 4;
    view.setFloat32(offset, e.peakPosY, true); offset += 4;
    view.setFloat32(offset, e.peakPosZ, true); offset += 4;
  }
  return offset;
}

function writeTargetEvents(view: DataView, pOffset: number, events: DemoFile['targetEvents']): number {
  let offset = pOffset;
  view.setUint32(offset, events.length, true); offset += 4;
  for (const e of events) {
    view.setUint8(((offset += 1) - 1), e.eventType);
    view.setFloat32(offset, e.timestamp, true); offset += 4;
    view.setFloat32(offset, e.posX, true); offset += 4;
    view.setFloat32(offset, e.posY, true); offset += 4;
    view.setFloat32(offset, e.posZ, true); offset += 4;
    view.setFloat32(offset, e.velX, true); offset += 4;
    view.setFloat32(offset, e.velY, true); offset += 4;
    view.setFloat32(offset, e.velZ, true); offset += 4;
    view.setUint16(offset, e.targetId, true); offset += 2;
    view.setUint8(((offset += 1) - 1), e.targetType);
    view.setFloat32(offset, e.health, true); offset += 4;
    view.setUint8(((offset += 1) - 1), e.hasPeakPosition ? 1 : 0);
    view.setFloat32(offset, e.peakPosX, true); offset += 4;
    view.setFloat32(offset, e.peakPosY, true); offset += 4;
    view.setFloat32(offset, e.peakPosZ, true); offset += 4;
  }
  return offset;
}

function writeRemoteFrames(view: DataView, pOffset: number, frames: DemoFile['remoteFrames']): number {
  let offset = pOffset;
  view.setUint32(offset, frames.length, true); offset += 4;
  for (const f of frames) {
    view.setFloat32(offset, f.timestamp, true); offset += 4;
    view.setUint16(offset, f.rosterIdx, true); offset += 2;
    view.setFloat32(offset, f.posX, true); offset += 4;
    view.setFloat32(offset, f.posY, true); offset += 4;
    view.setFloat32(offset, f.posZ, true); offset += 4;
    view.setFloat32(offset, f.velX, true); offset += 4;
    view.setFloat32(offset, f.velY, true); offset += 4;
    view.setFloat32(offset, f.velZ, true); offset += 4;
    view.setFloat32(offset, f.yaw, true); offset += 4;
    view.setFloat32(offset, f.pitch, true); offset += 4;
    view.setUint8(((offset += 1) - 1), f.flags);
    // v8 meta tail - 0 encodes "absent" so unset lanes stay free.
    view.setUint8(((offset += 1) - 1), f.team ?? 0);
    view.setUint8(((offset += 1) - 1), f.hp ?? 0);
    view.setUint8(((offset += 1) - 1), f.held ?? 0);
    view.setUint8(((offset += 1) - 1), f.sheep ?? 0);
    view.setUint8(((offset += 1) - 1), f.cls ?? 0);
    view.setUint8(((offset += 1) - 1), f.status ?? 0);
    view.setUint8(((offset += 1) - 1), f.wid ?? 0);
    view.setUint8(((offset += 1) - 1), f.armor ?? 0); // v9 tail
  }
  return offset;
}


/** Everything except the checksum pass - synchronous and cheap (~0.5ms
 *  for a big clip: the frame writes are tight DataView stores and the
 *  hmap section is a memcpy). The crc loop is the expensive part and the
 *  two public serializers differ only in how they pay for it. */
function serializeBody(data: DemoFile): { buffer: ArrayBuffer; view: DataView; checksumOffset: number } {
    const sizing = demoBufferSize(data);
    const buffer = new ArrayBuffer(sizing.totalSize);
    const view = new DataView(buffer);
    let offset = 0;

    offset = writeDemoHeader(view, offset, data);
    offset = writeFrames(view, offset, data.frames);
    offset = writeProjEvents(view, offset, data.projectileEvents);
    offset = writeTargetEvents(view, offset, data.targetEvents);

    // Roster (u16 count + names)
    view.setUint16(offset, data.roster.length, true); offset += 2;
    for (const entry of data.roster) {
      offset = writeString(view, offset, entry.name);
    }

    offset = writeRemoteFrames(view, offset, data.remoteFrames);
    writeDemoTrailer(view, offset, buffer, data, sizing.atmoBytes, sizing.tokenBytes);

    const checksumOffset = 1 + 4 + 2 + sizing.gameVersionBytes.length + 8 + 4 + 4 + 4 + 4;
    return { buffer, view, checksumOffset };
  }

export function serializeDemo(data: DemoFile): ArrayBuffer {
    const { buffer, view, checksumOffset } = serializeBody(data);
    const dataAfterChecksum = new Uint8Array(buffer, checksumOffset + 4);
    view.setUint32(checksumOffset, crc32(dataAfterChecksum), true);
    return buffer;
  }

/** Frame-hitch-free serializer for the mid-match save path: same bytes
 *  as serializeDemo, but the multi-ms crc32 pass is time-sliced so no
 *  single frame pays it. The sync body stays - it measures sub-ms. */
export async function serializeDemoSmooth(data: DemoFile): Promise<ArrayBuffer> {
    const { buffer, view, checksumOffset } = serializeBody(data);
    const dataAfterChecksum = new Uint8Array(buffer, checksumOffset + 4);
    const checksum = await crc32Smooth(dataAfterChecksum);
    view.setUint32(checksumOffset, checksum, true);
    return buffer;
  }

/** Pre-encodes the variable-length fields and sums every section so the
 *  buffer can be allocated once, exactly. Returns the byte arrays the
 *  writer still needs (trailer payloads + gameVersion for checksumOffset). */
function demoBufferSize(data: DemoFile): { totalSize: number; gameVersionBytes: Uint8Array; atmoBytes: Uint8Array | null; tokenBytes: Uint8Array | null } {
    const headerSize = 1 + 4 + 2 + 0 + 8 + 4 + 4 + 4 + 4 + 4 + 2 + 0 + 12 + 8 + 12 + 4 + 2 + 0 + 2 + 0 + 2 + 0 + 4 + 4; // fixed + 5 strings + projectileLifetime + v6 tableHash + v7 runSeed
    const gameVersionBytes = new TextEncoder().encode(data.header.gameVersion);
    const descBytes = new TextEncoder().encode(data.header.description);
    const roomBytes = new TextEncoder().encode(data.header.room);
    const modeBytes = new TextEncoder().encode(data.header.mode);
    const playerNameBytes = new TextEncoder().encode(data.header.playerName);
    const totalHeaderSize = headerSize + gameVersionBytes.length + descBytes.length
      + roomBytes.length + modeBytes.length + playerNameBytes.length;
    const framesSize = 4 + data.frames.length * FRAME_SIZE; // uint32 frame count + frames
    const projEventsSize = 4 + data.projectileEvents.length * PROJECTILE_EVENT_SIZE;
    const targetEventsSize = 4 + data.targetEvents.length * TARGET_EVENT_SIZE;
    const rosterBytes = data.roster.map((r): number => 2 + new TextEncoder().encode(r.name).length);
    const rosterSize = 2 + rosterBytes.reduce((a, b): number => a + b, 0);
    const remoteFramesSize = 4 + data.remoteFrames.length * REMOTE_FRAME_SIZE;
    // v5 trailer: u8 section count + per-section tag/len/payload.
    const corrN = data.heightmap?.corr?.idx.length ?? 0;
    const hmapSize = data.heightmap ? 1 + 4 + 2 + 4 + 4 + 4 + 4 + data.heightmap.data.length + (corrN > 0 ? 2 + 4 + corrN * 5 : 0) : 0;
    const tokenBytes = data.matchToken ? new TextEncoder().encode(JSON.stringify(data.matchToken)) : null;
    const tokenSize = tokenBytes ? 1 + 4 + tokenBytes.length : 0;
    const snapCount = data.snapshots?.length ?? 0;
    const snapSize = snapCount > 0 ? 1 + 4 + 4 + snapCount * 4 : 0;
    const atmoBytes = data.atmo ? new TextEncoder().encode(JSON.stringify(data.atmo)) : null;
    const atmoSize = atmoBytes ? 1 + 4 + atmoBytes.length : 0;
    const trailerSize = 1 + hmapSize + tokenSize + snapSize + atmoSize;
    return { totalSize: totalHeaderSize + framesSize + projEventsSize + targetEventsSize + rosterSize + remoteFramesSize + trailerSize,
      gameVersionBytes, atmoBytes, tokenBytes };
  }

function writeDemoHeader(view: DataView, offset: number, data: DemoFile): number {
    let o = offset;

    view.setUint8(o, data.header.magic); o += 1;
    view.setInt32(o, data.header.formatVersion, true); o += 4;
    o = writeString(view, o, data.header.gameVersion);
    view.setFloat64(o, data.header.timestamp, true); o += 8;
    view.setFloat32(o, data.header.duration, true); o += 4;
    // Counts come from the arrays, not the header - a stale caller count
    // would otherwise serialize a clip the reader then rejects.
    view.setUint32(o, data.frames.length, true); o += 4;
    view.setUint32(o, data.projectileEvents.length, true); o += 4;
    view.setUint32(o, data.targetEvents.length, true); o += 4;
    view.setUint32(o, 0, true); o += 4; // checksum placeholder
    o = writeString(view, o, data.header.description);
    view.setFloat32(o, data.header.startPosX, true); o += 4;
    view.setFloat32(o, data.header.startPosY, true); o += 4;
    view.setFloat32(o, data.header.startPosZ, true); o += 4;
    view.setFloat32(o, data.header.startYaw, true); o += 4;
    view.setFloat32(o, data.header.startPitch, true); o += 4;
    view.setFloat32(o, data.header.startVelX, true); o += 4;
    view.setFloat32(o, data.header.startVelY, true); o += 4;
    view.setFloat32(o, data.header.startVelZ, true); o += 4;
    view.setFloat32(o, data.header.projectileLifetime, true); o += 4;
    o = writeString(view, o, data.header.room);
    o = writeString(view, o, data.header.mode);
    o = writeString(view, o, data.header.playerName);
    // Stamped at write time, not taken from the caller - the hash must
    // describe the tables the running build actually wrote ids against.
    view.setUint32(o, demoTableHash(), true); o += 4;
    // Run seed rides with the file - a verifier replays the whole dice
    // stream from it, so the header field is stamped at write time like
    // tableHash rather than trusting the caller's copy.
    view.setUint32(o, getRunSeed(), true); o += 4;
    return o;
  }

/** v5 trailer sections - u8 count, then tag+len+payload per section. */
function writeDemoTrailer(view: DataView, offset: number, buffer: ArrayBuffer, data: DemoFile, atmoBytes: Uint8Array | null, tokenBytes: Uint8Array | null): number {
    let o = offset;

    const snaps = data.snapshots ?? [];
    view.setUint8(o, (data.heightmap ? 1 : 0) + (tokenBytes ? 1 : 0) + (snaps.length > 0 ? 1 : 0) + (atmoBytes ? 1 : 0)); o += 1;
    o = writeHmapSection(view, o, data.heightmap);
    if (atmoBytes) {
      view.setUint8(o, SECTION_ATMO); o += 1;
      view.setUint32(o, atmoBytes.length, true); o += 4;
      new Uint8Array(buffer, o, atmoBytes.length).set(atmoBytes);
      o += atmoBytes.length;
    }
    if (tokenBytes) {
      view.setUint8(o, SECTION_TOKEN); o += 1;
      view.setUint32(o, tokenBytes.length, true); o += 4;
      new Uint8Array(buffer, o, tokenBytes.length).set(tokenBytes);
      o += tokenBytes.length;
    }
    if (snaps.length > 0) {
      view.setUint8(o, SECTION_SNAP); o += 1;
      view.setUint32(o, 4 + snaps.length * 4, true); o += 4;
      view.setUint32(o, snaps.length, true); o += 4;
      for (const t of snaps) {view.setFloat32(o, t, true); o += 4;}
    }
    return o;
  }
