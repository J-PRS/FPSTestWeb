import { MAGIC } from './wireCore.ts';

// The raw WT binary stream carries only volatile wire frames. A reliable
// stream should never insert or drop bytes, but the native interop has
// already proven otherwise in production; without a resync rule one torn
// length prefix wedges the carry parser forever. Frames are self-checking
// enough to skip garbage and find the next plausible boundary.
const MAX_FRAME_BYTES = 8192; // shortcut: ticks are ~1-2KB today, raise if a future room outgrows it
const MAX_WIRE_TYPE = 0x1F;

function plausibleHeader(carry: Uint8Array): boolean {
  if (carry.length < 4) {return true;} // not enough evidence yet
  const n = carry[0]! | (carry[1]! << 8);
  return n >= 2 && n <= MAX_FRAME_BYTES && carry[2] === MAGIC && carry[3]! > 0 && carry[3]! <= MAX_WIRE_TYPE;
}

/** Drain complete u16-framed wire payloads from `carry`, dropping garbage
 *  one byte at a time until a plausible [u16 length][MAGIC][type] header
 *  appears. Dropping is safe on this lane by design: only superseding
 *  movement/tick frames use it; discrete claims/events stay on the JSON
 *  reliable lane. */
export function drainU16WireFrames(carry: Uint8Array, emit: (frame: Uint8Array) => void): { rest: Uint8Array; dropped: number } {
  let rest = carry;
  let dropped = 0;
  for (;;) {
    if (rest.length < 4) {return { rest, dropped };}
    if (!plausibleHeader(rest)) {
      rest = rest.subarray(1);
      dropped += 1;
      continue;
    }
    const n = rest[0]! | (rest[1]! << 8);
    if (rest.length < 2 + n) {return { rest, dropped };}
    emit(rest.subarray(2, 2 + n));
    rest = rest.subarray(2 + n);
  }
}
