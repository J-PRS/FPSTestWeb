import { describe, expect, it } from 'bun:test';
import { LogFileSink } from '../src/logger.ts';

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('log file sink', () => {
  it('batches nearby lines into one ordered async append', async () => {
    const chunks: string[] = [];
    const sink = new LogFileSink('x', async (_file, data): Promise<void> => { chunks.push(data); }, () => undefined, 5);
    sink.write('alpha');
    sink.write('beta');
    await wait(30);
    expect(chunks).toEqual(['alpha\nbeta\n']);
  });

  it('drains a partial batch that arrives while a write is in flight', async () => {
    const chunks: string[] = [];
    let release!: () => void;
    let first = true;
    const sink = new LogFileSink('x', async (_file, data): Promise<void> => {
      chunks.push(data);
      if (first) {
        first = false;
        await new Promise<void>((resolve) => { release = resolve; });
      }
    }, () => undefined, 5);
    for (let i = 0; i < 32; i += 1) {sink.write(`line${i}`);}
    sink.write('tail');
    release();
    await wait(30);
    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toContain('line0\n');
    expect(chunks[1]).toBe('tail\n');
  });

  it('bounds the backlog and reports dropped lines once space frees', async () => {
    const chunks: string[] = [];
    let release!: () => void;
    let first = true;
    const sink = new LogFileSink('x', async (_file, data): Promise<void> => {
      chunks.push(data);
      if (first) {
        first = false;
        await new Promise<void>((resolve) => { release = resolve; });
      }
    }, () => undefined, 5);
    for (let i = 0; i < 32; i += 1) {sink.write(`burst${i}`);}
    for (let i = 0; i < 512; i += 1) {sink.write(`queued${i}`);}
    sink.write('dropped-line');
    release();
    await wait(30);
    sink.write('after-space');
    await wait(30);
    expect(chunks).toHaveLength(3);
    expect(chunks[1]).toContain('queued511\n');
    expect(chunks[1]).not.toContain('dropped-line');
    expect(chunks[2]).toBe('[log] dropped 1 lines while the disk was behind\nafter-space\n');
  });

  it('writes immediate lines synchronously after their pending context', async () => {
    const asyncChunks: string[] = [];
    const syncChunks: string[] = [];
    const sink = new LogFileSink('x', async (_file, data): Promise<void> => { asyncChunks.push(data); }, (_file, data): void => { syncChunks.push(data); }, 50);
    sink.write('warning-context');
    sink.writeImmediate('fatal');
    expect(syncChunks).toEqual(['warning-context\nfatal\n']);
    await wait(70);
    expect(asyncChunks).toEqual([]);
  });

  it('uses the sync append for the process-exit flush', async () => {
    const asyncChunks: string[] = [];
    const syncChunks: string[] = [];
    const sink = new LogFileSink('x', async (_file, data): Promise<void> => { asyncChunks.push(data); }, (_file, data): void => { syncChunks.push(data); }, 50);
    sink.write('last');
    sink.flushForExit();
    expect(syncChunks).toEqual(['last\n']);
    await wait(70);
    expect(asyncChunks).toEqual([]);
  });
});
