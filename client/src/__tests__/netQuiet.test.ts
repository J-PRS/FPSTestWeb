import { describe, expect, it } from 'vitest';
import { NetTelemetry } from '../networking/netTelemetry.js';
import { WireIn } from '../networking/wireIn.js';
import { encodeTickFrame, WIRE_TICK_V5 } from '../../../shared/wire.js';

const mkWire = (arrivals: number[], gaps: number[], inputAcks: number[] = []): WireIn => {
  const host = {
    noteRx(): void { return; },
    tickArrived(quiet = 0): void { arrivals.push(quiet); },
    ackPositionSeq(): void { return; },
    ackInputs(seq: number): void { inputAcks.push(seq); },
    onTickGap(gap: number): void { gaps.push(gap); },
  };
  return new WireIn(host as never);
};

describe('quiet tick protocol semantics', (): void => {
  it('intentionally suppressed empty ticks do not count as delivery gaps', (): void => {
    const telemetry = new NetTelemetry(50);
    telemetry.onTickArrival(1000, 0);
    telemetry.onTickArrival(1250, 4);
    expect(telemetry.deliveryGap(1300)).toBe(0);
  });

  it('loss windows expire even when no newer gaps arrive', (): void => {
    const telemetry = new NetTelemetry(50);
    telemetry.onTickArrival(1000, 0);
    telemetry.onSeqGap(1000, 38);
    expect(telemetry.packetLoss(1000)).toBeGreaterThan(0);
    expect(telemetry.packetLoss(7000)).toBe(0);
  });

  it('keeps a per-second 90s quality history for post-spike dumps', (): void => {
    const telemetry = new NetTelemetry(50);
    telemetry.onTickArrival(1000, 0);
    telemetry.onSeqGap(1000, 10);
    telemetry.onTickArrival(1050, 0);
    telemetry.onTickArrival(2000, 0);
    const dump = telemetry.qualityDump(2500);
    expect(dump).toContain('nethist90s: n=2');
    expect(dump).toMatch(/maxL=[1-9]/);
    expect(dump).toMatch(/spikes=-\d+s L/);
  });

  it('quality history exposes pong starvation and sampling silence after a freeze', (): void => {
    const telemetry = new NetTelemetry(50);
    telemetry.onPong(0, 1000);
    telemetry.packetLoss(2000);
    telemetry.packetLoss(20_000);
    const dump = telemetry.qualityDump(20_500);
    expect(dump).toContain('maxPong=19s');
    expect(dump).toContain('silence=18s');
    expect(dump).toContain('/PO19');
  });

  it('wire gaps subtract the cumulative quiet-counter delta instead of nacking intentional silence', (): void => {
    const arrivals: number[] = [];
    const inputAcks: number[] = [];
    const gaps: number[] = [];
    const wire = mkWire(arrivals, gaps, inputAcks);
    wire.binary(encodeTickFrame(0, 10, 11, [], WIRE_TICK_V5, { quiet: 0 }));
    wire.binary(encodeTickFrame(0, 15, 15, [], WIRE_TICK_V5, { quiet: 4 }));
    wire.binary(encodeTickFrame(0, 20, 19, [], WIRE_TICK_V5, { quiet: 8 }));
    expect(arrivals).toEqual([0, 4, 4]);
    expect(inputAcks).toEqual([11, 15, 19]);
    expect(gaps).toEqual([]);
    expect(wire.tickSeq).toBe(20);
  });

  it('quiet proof survives a lost heartbeat and leaves exactly one real missing frame', (): void => {
    const arrivals: number[] = [];
    const gaps: number[] = [];
    const wire = mkWire(arrivals, gaps);
    wire.binary(encodeTickFrame(0, 10, 0, [], WIRE_TICK_V5, { quiet: 0 }));
    // seq15 (quiet=4) is lost. seq20's cumulative byte still includes the
    // empty ticks before that lost heartbeat, so only the heartbeat itself
    // remains loss instead of nine invented misses.
    wire.binary(encodeTickFrame(0, 20, 0, [], WIRE_TICK_V5, { quiet: 8 }));
    expect(arrivals).toEqual([0, 8]);
    expect(gaps).toEqual([1]);
  });

  it('cumulative quiet proof composes with exact shed seqs across worker coalescing', (): void => {
    const gaps: number[] = [];
    const arrivals: number[] = [];
    const wire = mkWire(arrivals, gaps);
    wire.binary(encodeTickFrame(0, 10, 0, [], WIRE_TICK_V5, { quiet: 0 }));
    wire.noteShedSeqs([15]);
    wire.binary(encodeTickFrame(0, 20, 0, [], WIRE_TICK_V5, { quiet: 8 }));
    expect(gaps).toEqual([]);
    expect(arrivals).toEqual([0, 8]);
  });

  it('the quiet counter delta survives modulo-byte wraparound', (): void => {
    const arrivals: number[] = [];
    const gaps: number[] = [];
    const wire = mkWire(arrivals, gaps);
    wire.binary(encodeTickFrame(0, 10, 0, [], WIRE_TICK_V5, { quiet: 250 }));
    wire.binary(encodeTickFrame(0, 15, 0, [], WIRE_TICK_V5, { quiet: 254 }));
    expect(arrivals).toEqual([0, 4]);
    expect(gaps).toEqual([]);
  });
});
