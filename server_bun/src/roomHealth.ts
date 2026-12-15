import { logger } from './logger.ts';

/** Rolling room-health counters: subsystems bump tagged keys, the 15s
 *  rollup flushes one diagnostic line, and since-boot totals stay
 *  scrapable without racing the window clear. */
export class RoomHealth {
  readonly current = new Map<string, number>();
  readonly total = new Map<string, number>();
  private timer = 0;

  constructor(
    private readonly roomName: string,
    private readonly humanCount: () => number,
  ) {}

  bump(key: string, n = 1): void {
    this.current.set(key, (this.current.get(key) ?? 0) + n);
  }

  tick(dt: number): void {
    this.timer += dt;
    if (this.timer < 15) {return;}
    this.timer = 0;
    if (this.current.size === 0) {return;}
    logger.debug('Room health', Object.assign({room: this.roomName,humans: this.humanCount()}, Object.fromEntries(this.current)));
    this.foldWindow();
    this.warnIfDegrading();
    this.current.clear();
  }

  /** Fold the window into since-boot totals. *Max keys are gauges (the
   *  worst single sample), not counters - merge by max, not sum. */
  private foldWindow(): void {
    for (const [k, v] of this.current) {
      this.total.set(k, k.endsWith('Max')
        ? Math.max(this.total.get(k) ?? 0, v)
        : (this.total.get(k) ?? 0) + v);
    }
  }

  /** Counters only help if someone reads them - synthesize one warn when
   *  damage-registration rot spikes, so journald/logTail surfaces it without
   *  anyone watching rates. frameStale is a phantom-arc spawn, so even one
   *  is a red flag. In the spacetime-gate regime refusal VOLUME is correct
   *  hygiene (phantom payment attempts refused by design - measured 23/15s
   *  in healthy bot combat), so the rot signature is refusals flowing while
   *  NOTHING pays: evaluation traffic exists but no hit ever connects. */
  private warnIfDegrading(): void {
    const h = this.current;
    const stale = h.get('shot.frameStale') ?? 0;
    let refuse = h.get('shot.bodyRefuse') ?? 0;
    for (const [k, v] of h) {if (k.startsWith('aoeRefuse.')) {refuse += v;}}
    const paid = (h.get('shot.payStrict') ?? 0) + (h.get('shot.latePay') ?? 0) + (h.get('shot.aoePay') ?? 0);
    if (this.humanCount() > 0 && (stale > 0 || (refuse >= 5 && paid === 0))) {
      logger.warn(`health watchdog ${this.roomName}: frameStale=${stale} refuses=${refuse} paid=${paid} in 15s window - hit registration degrading, capture /admin/diag`);
    }
  }
}
