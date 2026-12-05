import { describe, it, expect } from 'vitest';
import { DemoRecorder } from '../demo/DemoRecorder.js';
import { serializeDemo, serializeDemoSmooth } from '../demo/demoWriter.js';
import { buildDemoFile } from '../demo/demoExtract.js';
import type { IPlayerDataProvider, IInputProvider } from '../demo/interfaces.js';

const mkPlayer = (): IPlayerDataProvider => ({
  posX: 0, posY: 0, posZ: 0, velX: 0, velY: 0, velZ: 0,
  yaw: 0, pitch: 0, weaponType: 0, health: 100, armor: 0,
});
const mkInput = (): IInputProvider => ({
  inputFlags: 0, mouseDeltaX: 0, mouseDeltaY: 0, jetpackFlags: 0, jetpackFuel: 0,
});

describe('serializeDemoSmooth', (): void => {
  it('produces byte-identical output to serializeDemo', async (): Promise<void> => {
    const r = new DemoRecorder(60, 60);
    r.start(mkPlayer(), mkInput());
    for (let i = 0; i < 100; i += 1) { r.update(1 / 60); }
    const file = buildDemoFile(r, 'x');
    const a = new Uint8Array(serializeDemo(file));
    const b = new Uint8Array(await serializeDemoSmooth(file));
    expect(b.length).toBe(a.length);
    expect(Buffer.from(b).equals(Buffer.from(a))).toBe(true);
  });
});

describe('crc32 slice-by-16', (): void => {
  // Reference: the classic byte-at-a-time implementation this replaced.
  // Stored vault/server clips carry checksums from it - the fast path
  // must match bit-for-bit or every legacy demo fails validation.
  const crc32Reference = (data: Uint8Array): number => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i += 1) {
      let c = i;
      for (let j = 0; j < 8; j += 1) { c = (c & 1) ? (0xED_B8_83_20 ^ (c >>> 1)) : (c >>> 1); }
      table[i] = c;
    }
    let crc = 0xFF_FF_FF_FF;
    for (const b of data) { crc = table[(crc ^ b) & 0xFF]! ^ (crc >>> 8); }
    return (crc ^ 0xFF_FF_FF_FF) >>> 0;
  };

  it('matches the byte-wise reference across lengths incl. unaligned tails', async (): Promise<void> => {
    const { crc32 } = await import('../demo/demoWriter.js');
    for (const len of [0, 1, 3, 15, 16, 17, 31, 32, 33, 63, 64, 1000, 65_536, 65_537]) {
      const buf = new Uint8Array(len);
      for (let i = 0; i < len; i += 1) { buf[i] = (i * 31 + len) & 0xFF; }
      expect(crc32(buf)).toBe(crc32Reference(buf));
    }
  });

  it('matches known CRC32 test vector for "123456789"', async (): Promise<void> => {
    const { crc32 } = await import('../demo/demoWriter.js');
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xCB_F4_39_26);
  });
});
