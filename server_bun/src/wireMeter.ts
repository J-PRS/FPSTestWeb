/** Wire byte accounting - cumulative per-connection + global totals.
 *  The probe diffs two reads; no rate machinery lives here. Hooks sit
 *  at the three send chokes (reliable, tick-binary, ball-binary) and at
 *  GameServer.onMessage for inbound. */

interface ConnBytes { rxB: number; rxF: number; txB: number; txF: number }
const conns = new Map<string, ConnBytes>();
const total: ConnBytes = { rxB: 0, rxF: 0, txB: 0, txF: 0 };
const txByKind = new Map<string, { b: number; f: number }>();
const rxByKind = new Map<string, { b: number; f: number }>();
const txBin: { b: number; f: number }[] = Array.from({ length: 256 }, () => ({ b: 0, f: 0 }));
const startedAt = Date.now();

function slot(pid: string): ConnBytes {
  let s = conns.get(pid);
  if (!s) {s = { rxB: 0, rxF: 0, txB: 0, txF: 0 }; conns.set(pid, s);}
  return s;
}

/** Precomputed `bin:N` metering tags - a template literal per send was
 *  ~25K string allocs/s of pure bookkeeping churn. */
export const BIN_KIND: readonly string[] = Array.from({ length: 256 }, (_, i) => `bin:${i}`);

/** Ingress handler cost -- elapsed INSIDE GameServer.onMessage, the
 *  same style as sendsNs on ConnectionManager. Read+cleared by the
 *  tick rollup so /metrics carries per-call ingress cost, which is
 *  where ELD delay that ticks don't see must live. */
export const rxCost = { count: 0, ns: 0 };

export function wireRx(pid: string | undefined, bytes: number, kind?: string): void {
  total.rxB += bytes; total.rxF += 1;
  const s = slot(pid ?? '');
  s.rxB += bytes; s.rxF += 1;
  if (kind !== undefined) {
    let k = rxByKind.get(kind);
    if (!k) {k = { b: 0, f: 0 }; rxByKind.set(kind, k);}
    k.b += bytes; k.f += 1;
  }
}

export function wireTx(pid: string, bytes: number, kind?: string): void {
  total.txB += bytes; total.txF += 1;
  const s = slot(pid);
  s.txB += bytes; s.txF += 1;
  if (kind !== undefined) {
    let k = txByKind.get(kind);
    if (!k) {k = { b: 0, f: 0 }; txByKind.set(kind, k);}
    k.b += bytes; k.f += 1;
  }
}

/** Binary-kind fast path: the wire tag is already a byte, so the hot
 *  fanout need not hash `bin:N` through a string-keyed map per send.
 *  Snapshot folds these slots back into the historical txByKind shape. */
export function wireTxBin(pid: string, bytes: number, kind: number): void {
  total.txB += bytes; total.txF += 1;
  const s = slot(pid);
  s.txB += bytes; s.txF += 1;
  const k = txBin[kind]!;
  k.b += bytes; k.f += 1;
}

/** Seat closed - drop its cumulative entry so /wire lists live conns,
 *  not every id that ever connected. Totals stay cumulative by design. */
export function wireClose(pid: string): void { conns.delete(pid); }

function mergedTxByKind(): Record<string, { b: number; f: number }> {
  const out: Record<string, { b: number; f: number }> = Object.fromEntries([...txByKind].map(([k, v]) => [k, { ...v }]));
  for (let i = 0; i < txBin.length; i += 1) {
    const bin = txBin[i]!;
    if (bin.b === 0 && bin.f === 0) {continue;}
    const key = BIN_KIND[i]!;
    const prior = out[key];
    out[key] = prior === undefined ? { b: bin.b, f: bin.f } : { b: prior.b + bin.b, f: prior.f + bin.f };
  }
  return out;
}

export function wireMeterSnapshot(nameOf?: (pid: string) => string | undefined): { at: number; uptimeS: number; total: ConnBytes; conns: Record<string, ConnBytes & { name?: string }>; txByKind: Record<string, { b: number; f: number }>; rxByKind: Record<string, { b: number; f: number }> } {
  return {
    at: Date.now(), uptimeS: Math.round((Date.now() - startedAt) / 1000),
    total: { ...total },
    conns: nameOf
      ? Object.fromEntries([...conns].map(([pid, s]) => [pid, Object.assign({}, s, { name: nameOf(pid) })]))
      : Object.fromEntries([...conns].map(([pid, s]) => [pid, { ...s }])),
    txByKind: mergedTxByKind(),
    rxByKind: Object.fromEntries([...rxByKind].map(([k, v]) => [k, { ...v }])),
  };
}
