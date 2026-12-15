import { describe, expect, it } from 'bun:test';
import { BIN_KIND, wireMeterSnapshot, wireTx, wireTxBin } from '../src/wireMeter.ts';

describe('wire meter', () => {
  it('folds numeric binary metering into the historical bin:N snapshot', () => {
    const before = wireMeterSnapshot();
    wireTxBin('METER-BIN', 10, 7);
    wireTx('METER-BIN', 5, BIN_KIND[7]!);
    const after = wireMeterSnapshot();
    const key = BIN_KIND[7]!;
    expect((after.txByKind[key]?.b ?? 0) - (before.txByKind[key]?.b ?? 0)).toBe(15);
    expect((after.txByKind[key]?.f ?? 0) - (before.txByKind[key]?.f ?? 0)).toBe(2);
    expect(after.conns['METER-BIN']!.txB - (before.conns['METER-BIN']?.txB ?? 0)).toBe(15);
    expect(after.total.txB - before.total.txB).toBe(15);
  });
});
