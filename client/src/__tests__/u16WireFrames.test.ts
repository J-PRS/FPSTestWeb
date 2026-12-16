import { describe, expect, it } from 'vitest';
import { drainU16WireFrames } from '../../../shared/u16WireFrames.js';
import { MAGIC, WIRE_POSITION } from '../../../shared/wireCore.js';

function frame(payload: number[]): Uint8Array {
  const out = new Uint8Array(2 + payload.length);
  out[0] = payload.length & 0xFF;
  out[1] = payload.length >> 8;
  out.set(payload, 2);
  return out;
}

const pos = (): number[] => [MAGIC, WIRE_POSITION, 7, 8];

describe('u16 wire frame drain', (): void => {
  it('parses concatenated valid frames', (): void => {
    const a = frame(pos());
    const b = frame(pos());
    const bytes = new Uint8Array(a.length + b.length);
    bytes.set(a); bytes.set(b, a.length);
    const got: number[][] = [];
    const out = drainU16WireFrames(bytes, (f): void => { got.push([...f]); });
    expect(got).toEqual([pos(), pos()]);
    expect(out.rest.length).toBe(0);
    expect(out.dropped).toBe(0);
  });

  it('keeps an incomplete plausible frame', (): void => {
    const a = frame(pos());
    const out = drainU16WireFrames(a.subarray(0, 4), (): void => undefined);
    expect(out.rest.length).toBe(4);
    expect(out.dropped).toBe(0);
  });

  it('resynchronizes after inserted garbage instead of wedging forever', (): void => {
    const good = frame(pos());
    const bytes = new Uint8Array(3 + good.length);
    bytes.set([0, 0, 0]);
    bytes.set(good, 3);
    const got: number[][] = [];
    const out = drainU16WireFrames(bytes, (f): void => { got.push([...f]); });
    expect(got).toEqual([pos()]);
    expect(out.rest.length).toBe(0);
    expect(out.dropped).toBeGreaterThan(0);
  });

  it('rejects an impossible huge length before waiting for it', (): void => {
    const bytes = new Uint8Array([0xFF, 0xFF, MAGIC, WIRE_POSITION, ...frame(pos())]);
    const got: number[][] = [];
    const out = drainU16WireFrames(bytes, (f): void => { got.push([...f]); });
    expect(got).toEqual([pos()]);
    expect(out.dropped).toBeGreaterThan(0);
  });
});
