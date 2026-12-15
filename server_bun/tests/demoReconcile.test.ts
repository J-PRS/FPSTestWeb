import { describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DemoStorage } from '../src/DemoStorage.ts';

// Boot reconcile runs over demos/ on every server restart. Stream chunks are
// write-only match recordings, and cool-shot metadata lives in a bounded
// header - reading or indexing whole multi-megabyte bodies made restarts
// scale with the size of the recording archive.
describe('DemoStorage reconcile reads', () => {
  function demoBuffer(lifetime: number, desc = 'shot'): ArrayBuffer {
    const descBytes = new TextEncoder().encode(desc);
    const gvBytes = new TextEncoder().encode('test');
    const size = 1 + 4 + 2 + gvBytes.length + 8 + 4 + 4 * 4 + 2 + descBytes.length + 32 + 4;
    const buf = new ArrayBuffer(size);
    const v = new DataView(buf);
    let o = 0;
    v.setUint8(o, 0x44); o += 1;
    v.setInt32(o, 2, true); o += 4;
    v.setUint16(o, gvBytes.length, true); o += 2;
    new Uint8Array(buf, o, gvBytes.length).set(gvBytes); o += gvBytes.length;
    o += 8;
    v.setFloat32(o, 1, true); o += 4;
    o += 16;
    v.setUint16(o, descBytes.length, true); o += 2;
    new Uint8Array(buf, o, descBytes.length).set(descBytes); o += descBytes.length;
    o += 32;
    v.setFloat32(o, lifetime, true);
    return buf;
  }

  function demoFile(lifetime: number, fillerBytes: number): Buffer {
    return Buffer.concat([Buffer.from(demoBuffer(lifetime)), Buffer.alloc(fillerBytes)]);
  }

  it('reads only the bounded header prefix while preserving full fileSize metadata', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'demos-prefix-'));
    try {
      const file = demoFile(9.9, 256 * 1024);
      const path = join(dir, 'clip_orphan_9.9s.demo');
      writeFileSync(path, file);
      const store = new DemoStorage(dir);
      const readHeader = (store as unknown as {
        readDemoHeader(path: string): Promise<{ data: ArrayBuffer; fileSize: number }>;
      }).readDemoHeader.bind(store);

      const got = await readHeader(path);

      expect(got.fileSize).toBe(file.byteLength);
      expect(got.data.byteLength).toBeLessThan(file.byteLength);
      expect(got.data.byteLength).toBeLessThanOrEqual(132 * 1024);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('indexes orphan clips but never write-only stream chunks', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'demos-reconcile-'));
    try {
      writeFileSync(join(dir, 'clip_orphan_9.9s.demo'), demoFile(9.9, 1024));
      writeFileSync(join(dir, 'stream_session_0001.demo'), demoFile(9.9, 1024));
      const store = new DemoStorage(dir);
      await new Promise((resolve): void => { setTimeout(resolve, 20); });
      await (store as unknown as { reconcileIndex(): Promise<void> }).reconcileIndex();

      const rows = await store.listDemos();

      expect(rows.map((r): string => r.filename)).toEqual(['clip_orphan_9.9s.demo']);
      expect(rows[0]!.fileSize).toBeGreaterThan(1024);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
