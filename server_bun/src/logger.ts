export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

type AppendAsync = (file: string, data: string) => Promise<void>;
type AppendSync = (file: string, data: string) => void;

/** Gameplay ticks must never pay synchronous filesystem latency for a
 *  diagnostic line. Lines batch for a few ms and drain through one
 *  ordered async write chain; the sync append is reserved for the
 *  process-exit flush. If the disk falls behind badly, diagnostics are
 *  dropped rather than turning the logger itself into a memory leak. */
export class LogFileSink {
  private pending: string[] = [];
  private writing = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private dropped = 0;

  constructor(
    private readonly file: string,
    private readonly appendAsync: AppendAsync,
    private readonly appendSync: AppendSync,
    private readonly flushMs = 25,
  ) {}

  write(line: string): void {
    if (this.pending.length >= 512) {
      this.dropped += 1;
      return;
    }
    if (this.dropped > 0) {
      this.pending.push(`[log] dropped ${this.dropped} lines while the disk was behind\n`);
      this.dropped = 0;
    }
    this.pending.push(`${line}\n`);
    if (this.pending.length >= 32) {this.flush(); return;}
    if (!this.timer) {
      this.timer = setTimeout((): void => {
        this.timer = null;
        this.flush();
      }, this.flushMs);
      (this.timer as { unref?: () => void }).unref?.();
    }
  }

  flush(): void {
    if (this.writing || this.pending.length === 0) {return;}
    const chunk = this.pending.join('');
    this.pending = [];
    this.writing = true;
    let write: Promise<void>;
    try {write = this.appendAsync(this.file, chunk);}
    catch {
      this.writing = false;
      return;
    }
    void write
      .catch((): void => { /* the console copy already landed */ })
      .finally((): void => {
        this.writing = false;
        // The batching timer may have fired while this write was in
        // flight; flushing any remainder here is what keeps a partial
        // batch from parking until some unrelated future warning.
        if (this.pending.length > 0) {this.flush();}
      });
  }

  /** Rare error lines keep the old write-before-return durability even
   *  though hot warnings batch. Queued pending lines go with them,
   *  preserving order for the common warn-then-error sequence. */
  writeImmediate(line: string): void {
    if (this.timer) {clearTimeout(this.timer); this.timer = null;}
    const chunk = `${this.pending.join('')}${line}\n`;
    this.pending = [];
    try { this.appendSync(this.file, chunk); } catch { /* console copy already landed */ }
  }

  flushForExit(): void {
    if (this.timer) {clearTimeout(this.timer); this.timer = null;}
    if (this.pending.length === 0) {return;}
    try { this.appendSync(this.file, this.pending.join('')); } catch { /* exit cannot report it */ }
    this.pending = [];
  }
}

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

// Console-only color - the file sink must never see escape codes.
const C = { reset: '\x1b[0m', dim: '\x1b[2m', bold: '\x1b[1m',
  red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m', cyan: '\x1b[36m' };
const LEVEL_COLOR: Record<LogLevel, string> = {
  debug: C.dim, info: C.cyan, warn: C.yellow, error: `${C.bold}${C.red}`,
};
export function tint(level: LogLevel, line: string): string {
  return `${LEVEL_COLOR[level]}${line}${C.reset}`;
}

class Logger {
  private level: LogLevel;
  private readonly startTime: number;
  private logFile: string | null = null;

  constructor(level: LogLevel = 'info') {
    this.level = level;
    this.startTime = performance.now();
    // File sink - warn+ mirror to disk so degraded behavior is
    // observable after the fact, not just in a live console. Hot
    // warnings batch for a few ms; rare errors write through before
    // returning. The sink is Bun-only: browser hosts (P2P embeds of
    // PlayerManager/CombatHandler) have no fs, so resolve it through
    // require at construction and stay quiet if it isn't there.
    try {
      const g = globalThis as { Bun?: unknown };
      if (!g.Bun) {return;}
      // Dynamic import (not require, which Bun ESM lacks) keeps this file
      // valid in the browser tsconfig that typechecks server modules for
      // P2P embeds. The sink activates async - the first few warns after
      // boot are console-only.
      import('node:fs').then((fs): undefined => {
        fs.mkdirSync('logs', { recursive: true });
        this.logFile = 'logs/server.log';
        const sink = new LogFileSink(
          this.logFile,
          (file, data): Promise<void> => fs.promises.appendFile(file, data),
          (file, data): void => fs.appendFileSync(file, data),
        );
        this.sink = sink;
        const proc = (globalThis as { process?: { once?: (ev: string, cb: () => void) => void } }).process;
        proc?.once?.('exit', (): void => sink.flushForExit());
        return undefined;
      }).catch((): void => { /* console-only */ });
    } catch { /* console-only */ }
  }

  private sink: LogFileSink | null = null;

  private toFile(line: string, immediate = false): void {
    try {
      if (immediate) {this.sink?.writeImmediate(line);}
      else {this.sink?.write(line);}
    } catch { /* a bad disk write must never take a tick down */ }
  }

  setLevel(level: LogLevel): void {
    this.level = level;
  }

  private shouldLog(level: LogLevel): boolean {
    return LEVEL_PRIORITY[level] >= LEVEL_PRIORITY[this.level];
  }

  /** Cheap public probe so hot paths can skip building args the level
   *  would discard - logger.debug(msg, obj) still evaluates `obj`. */
  enabled(level: LogLevel): boolean {
    return this.shouldLog(level);
  }

  private format(level: LogLevel, msg: string, data?: unknown): string {
    const elapsed = ((performance.now() - this.startTime) / 1000).toFixed(3);
    const prefix = `[${elapsed.padStart(8, ' ')}s] [${level.toUpperCase().padEnd(5, ' ')}]`;
    if (data !== undefined) {
      return `${prefix} ${msg} ${this.stringify(data)}`;
    }
    return `${prefix} ${msg}`;
  }

  private stringify(data: unknown): string {
    try {
      if (data instanceof Error) {
        return `${data.message}\n${data.stack ?? ''}`;
      }
      return JSON.stringify(data);
    } catch {
      return String(data);
    }
  }

  debug(msg: string, data?: unknown): void {
    // oxlint-disable-next-line no-console
    if (this.shouldLog('debug')) {console.debug(tint('debug', this.format('debug', msg, data)));}
  }

  info(msg: string, data?: unknown): void {
    // oxlint-disable-next-line no-console
    if (this.shouldLog('info')) {console.log(tint('info', this.format('info', msg, data)));}
  }

  // A hot fault path (claim rejections, unconfirmed hits, send failures)
  // can emit the same line every few ms under packet loss - one line per
  // event is a flood, not a signal. Identical messages inside 5s collapse
  // to every 8th with a count; distinct messages always land.
  private warnBurst = { msg: '', n: 0, at: 0 };
  private errorBurst = { msg: '', n: 0, at: 0 };

  private collapse(burst: { msg: string; n: number; at: number }, msg: string): string | null {
    const now = Date.now();
    if (msg === burst.msg && now - burst.at < 5000) {
burst.n += 1;
      if (burst.n % 8 !== 0) {return null;}
      return `${msg} (×${burst.n} suppressed repeats)`;
    }
    burst.msg = msg;
    burst.n = 0;
    burst.at = now;
    return msg;
  }

  warn(msg: string, data?: unknown): void {
    if (!this.shouldLog('warn')) {return;}
    const collapsed = this.collapse(this.warnBurst, msg);
    if (collapsed === null) {return;}
    const line = this.format('warn', collapsed, data);
    // oxlint-disable-next-line no-console
    console.warn(tint('warn', line));
    this.toFile(line);
  }

  error(msg: string, data?: unknown): void {
    if (!this.shouldLog('error')) {return;}
    const collapsed = this.collapse(this.errorBurst, msg);
    if (collapsed === null) {return;}
    const line = this.format('error', collapsed, data);
    // oxlint-disable-next-line no-console
    console.error(tint('error', line));
    this.toFile(line, true);
  }
}

// P2P hosts embed the server modules (PlayerManager/CombatHandler) inside
// the browser - Bun.env doesn't exist there, so read it defensively.
// Base output is warn+error only: real faults (desync, rubberbanding,
// anomalies) stay loud while periodic chatter (Status rosters, mobility,
// bandwidth, hits, skills) lives at debug. LOG_LEVEL overrides outright;
// FPS_VERBOSE=1 is the convenient alias for 'debug'.
const bunEnv = (globalThis as { Bun?: { env: Record<string, string | undefined> } }).Bun?.env;
const envLevel = bunEnv?.LOG_LEVEL as LogLevel | undefined;
export const logger = new Logger(envLevel ?? (bunEnv?.FPS_VERBOSE === '1' ? 'debug' : 'warn'));
