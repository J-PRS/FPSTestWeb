/**
 * Centralized logging system for client-side code
 * Matches server Logger.ts implementation for consistency
 */

import { settings } from './settings.js';
import { urlParams, isDevHost } from './params.js';

export enum LogLevel {
  DEBUG = 0,
  INFO = 1,
  WARN = 2,
  ERROR = 3
}

/** Local-time ISO stamp (`2026-10-02T19:15:48.852+02:00`) - toISOString
 *  is UTC-only, which made Alt+Q dumps read wrong vs wall clock. */
const padN = (n: number, w = 2): string => String(n).padStart(w, '0');
function tsLocal(d = new Date()): string {
  const p = padN;
  const off = -d.getTimezoneOffset(); // minutes EAST of UTC
  const a = Math.abs(off);
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` +
    `T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}` +
    `${off >= 0 ? '+' : '-'}${p(Math.floor(a / 60))}:${p(a % 60)}`;
}

// oxlint-disable-next-line no-namespace -- grouped statics are the public API shape
export namespace Logger {
  const fmtArg = (a: unknown): string =>
    ((): string => {
      if (a instanceof Error) {return a.stack ?? a.message;}
      if (typeof a === 'object') {try { return JSON.stringify(a); } catch { return String(a); }}
      return String(a);
    })();

  let currentLevel: LogLevel = LogLevel.INFO;
  // Console output is WARN+ only - INFO/DEBUG still land in the Alt+Q buffer.
  // On a public deploy (https, not dev) the console stays SILENT: every
  // line already lands in the Alt+Q buffer and WARN+ ships to client-log,
  // so console noise is pure cost for players. `?console` opts back in
  // for operators debugging live sessions.
  const consoleLevel: LogLevel = LogLevel.WARN;
  export const consoleOpen = (): boolean => isDevHost() || urlParams.has('console');
  let currentTag = '';
  const logBuffer: string[] = [];
  const maxBufferSize = 1000; // Keep last 1000 log entries
  // Trim a whole chunk once over cap+grace instead of shift() per push -
  // shift() is O(n) on every line under sustained log spam.
  const TRIM_GRACE = 128;
  function trimBuffer(): void {
    if (logBuffer.length > maxBufferSize + TRIM_GRACE) {
      logBuffer.splice(0, logBuffer.length - maxBufferSize);
    }
  }
  let writingToConsole = false; // suppress console wrapper re-entry
  // Consecutive-repeat fold - see log(); key is level+tag+body (no
  // timestamp), count resets on any different line.
  let lastFoldKey = '';
  let lastFoldCount = 0;

  /** Route stray console.warn/error through the buffer so Alt+Q sees
   *  EVERYTHING - a raw console call outside the logger is invisible to
   *  the dump otherwise. Native errors (throw, unhandledrejection) are
   *  already covered by installErrorHooks; the writingToConsole flag
   *  keeps our own console writes from recursing back in. */
  let tapInstalled = false;
  export function installConsoleTap(): void {
    if (tapInstalled || typeof window === 'undefined') {return;}
    tapInstalled = true;
    const origWarn = console.warn.bind(console);
    const origError = console.error.bind(console);
    console.warn = (...args: unknown[]): void => {
      if (writingToConsole) { origWarn(...args); return; }
      log(LogLevel.WARN, `[console.warn] ${args.map(fmtArg).join(' ')}`);
    };
    console.error = (...args: unknown[]): void => {
      if (writingToConsole) { origError(...args); return; }
      log(LogLevel.ERROR, `[console.error] ${args.map(fmtArg).join(' ')}`);
    };
  }

  /**
   * Set the minimum log level (default: INFO)
   * Can be configured via environment variable LOG_LEVEL
   */
  export function setLogLevel(level: LogLevel): void {
    currentLevel = level;
  }

  /**
   * Set log level from string (for environment variable parsing)
   */
  export function setLogLevelFromString(levelStr: string): void {
    const level = levelStr.toUpperCase();
    switch (level) {
      case 'DEBUG': {
        currentLevel = LogLevel.DEBUG;
        break;
      }
      case 'INFO': {
        currentLevel = LogLevel.INFO;
        break;
      }
      case 'WARN': {
        currentLevel = LogLevel.WARN;
        break;
      }
      case 'ERROR': {
        currentLevel = LogLevel.ERROR;
        break;
      }
      default: {
        console.warn(`[Logger] Unknown log level: ${levelStr}, using INFO`);
        currentLevel = LogLevel.INFO;
      }
    }
  }

  /**
   * Check if a log level should be output
   */
  function shouldLog(level: LogLevel): boolean {
    return level >= currentLevel;
  }

  /** Console sink pick: DEBUG/INFO share log(), WARN/ERROR their own. */
  function writeConsole(level: LogLevel, fullMessage: string, context?: unknown): void {
    switch (level) {
      case LogLevel.DEBUG:
      case LogLevel.INFO: {
        console.log(fullMessage, context || '');
        break;
      }
      case LogLevel.WARN: {
        console.warn(fullMessage, context || '');
        break;
      }
      case LogLevel.ERROR: {
        console.error(fullMessage, context || '');
        break;
      }
      default: { break; }
    }
  }

  /**
   * Core logging method
   */
  function log(level: LogLevel, message: string, context?: unknown): void {
    if (!shouldLog(level)) {return;}

    const levelStr = LogLevel[level];
    const timestamp = tsLocal();
    const prefix = currentTag ? `[${currentTag}]` : '';
    const fullMessage = `${timestamp} ${prefix} [${levelStr}] ${message}`;

    if (level >= consoleLevel && consoleOpen()) {
      writingToConsole = true;
      try {
        writeConsole(level, fullMessage, context);
      } finally {
        writingToConsole = false;
      }
    }

    // Add to in-memory buffer for export. Errors serialize as '{}' via
    // JSON.stringify (message/stack are non-enumerable) - the forensics
    // they were meant to carry vanish exactly when they're needed, so
    // unpack them first.
    const ctxStr = context === undefined ? '' : ` ${serOne(context)}`;
    const logLine = fullMessage + ctxStr;
    // Consecutive identical bodies fold into `line (×N)` - spam bursts
    // (desync warns, knockback stamps, "no live lane") used to evict
    // real history from the 1000-line cap while saying nothing new.
    // The fold key skips the timestamp so rapid repeats actually match.
    const foldKey = `${levelStr}|${prefix}|${message}${ctxStr}`;
    if (foldKey === lastFoldKey) {
lastFoldCount += 1;
      logBuffer[logBuffer.length - 1] = `${logLine} (×${lastFoldCount + 1})`;
    } else {
      lastFoldKey = foldKey;
      lastFoldCount = 0;
      logBuffer.push(logLine);
    }

    // WARN+ also queues for server shipping - the on-disk client.log
    if (level >= LogLevel.WARN) {queueForShip(logLine);}

    lineListener?.(logLine, level);
    if (level >= LogLevel.WARN) {complaintListener?.(logLine, level);}
    trimBuffer();
  }

  /** Live line feed for the in-game log panel - one subscriber, set once
   *  at boot. DOM work stays out of the logger: the panel decides whether
   *  it's worth appending (it no-ops while hidden). */
  type LineListener = (line: string, level: LogLevel) => void;
  let lineListener: LineListener | null = null;
  export function setLineListener(fn: LineListener | null): void {
    lineListener = fn;
  }

  /** WARN+ complaint feed for the HUD's conn-banner slot - every warn,
   *  error, and console-tap line surfaces live so a ghost-shell or
   *  dead-lane drop is visible mid-match without opening the console. */
  let complaintListener: LineListener | null = null;
  export function setComplaintListener(fn: LineListener | null): void {
    complaintListener = fn;
  }

  /** Register a diagnostics dump - prepended to Alt+Q/export output so bug
   *  reports carry live game state (isDead, connection, ids) not just logs. */
  let diagnosticsProvider: ((verbose: boolean) => string[]) | null = null;
  export function setDiagnostics(fn: (verbose: boolean) => string[]): void {
    diagnosticsProvider = fn;
  }

  // ?autodump=5 - agent self-play loop: snapshot the diagnostics rows into
  // window.__lastDump every N seconds so browser automation reads full game
  // state anytime (zero console noise, zero files). Off unless the param is
  // in the URL - no cost for normal players.
  if (typeof window !== 'undefined') {
    const m = /[?&]autodump=(\d+)/.exec(window.location.search);
    if (m) {
      const secs = Math.max(1, Number(m[1]) || 5);
      setInterval((): void => {
        try {
          const rows = diagnosticsProvider ? diagnosticsProvider(false) : ['(no diagnostics provider yet)'];
          (window as { __lastDump?: { at: number; rows: string[] } }).__lastDump = { at: Date.now(), rows };
        } catch { /* diagnostics are best-effort */ }
      }, secs * 1000);
    }
  }

  // Condensed dump (Ctrl+Q): every verdict/counter line, none of the row
  // sprawl. Inverted from the old prefix whitelist - the whitelist went
  // stale by construction because pushUnclaimed auto-emits every new
  // registerDiag key into the full dump, and each new instrument was
  // invisible in Ctrl+Q until hand-added (gibOverDisposed, leakOrphans
  // and ghostGd were all missing while being the top findings of a real
  // paste). The dump already separates the two shapes: verdicts are
  // `key:` lines (indented or not), detail rows are `  label {json}` -
  // so the filter drops non-key-shaped indented rows plus a few known
  // inventory-blob lines, and every present/future instrument survives.
  const CONDENSED_DROP_KEYS = new Set([
    'instPools', 'ballDots', 'nearnugs', 'intelkeys', 'intel',
  ]);
  const ROW_LINE = /^\s+(\S+)\s/;

  function condenseLines(lines: string[]): string[] {
    return lines.filter((l): boolean => {
      const key = /^\s*(\S+?):/.exec(l)?.[1];
      if (key) {return !CONDENSED_DROP_KEYS.has(key);}
      return !ROW_LINE.test(l);
    });
  }

  /** Row-section census for the top of the dump - the entity sections
   *  count themselves in their headers, but the repeating-row sections
   *  (trails/ribs/hitvis/proj detail/asw/battle) don't, so a reader can't
   *  tell whether 3 rows or 300 follow without scanning. Counts are
   *  derived from the assembled lines themselves, so every present and
   *  future row format is measured at the same seam. */
  function sectionCounts(lines: string[]): string {
    let trails = 0; let ribs = 0; let hitvis = 0; let projRows = 0; let asw = 0; let battle = 0; let total = 0;
    for (const l of lines) {
      total += 1;
      if (l.startsWith('  trail ')) {trails += 1;}
      else if (l.startsWith('  rib ')) {ribs += 1;}
      else if (l.startsWith('  confirm ') || l.startsWith('  stamp ')) {hitvis += 1;}
      else if (l.startsWith('  proj ')) {projRows += 1;}
      else if (l.startsWith('  asw ')) {asw += 1;}
      else if (l.startsWith('  ') && l.includes(' killed ')) {battle += 1;}
    }
    return `sections: lines=${total} trails=${trails} ribs=${ribs} hitvisRows=${hitvis} projRows=${projRows} asw=${asw} battle=${battle}`;
  }

  function buildHeader(verbose = true, condensed = false): string[] {
    const lines = [`=== DIAGNOSTICS @ ${tsLocal()} ===`];
    try {
      if (diagnosticsProvider) {
        const diag = diagnosticsProvider(verbose);
        lines.push(...(condensed ? condenseLines(diag) : diag));
      }
    } catch (error_) {
      lines.push(`diagnostics threw: ${String(error_)}`);
    }
    lines.splice(1, 0, sectionCounts(lines));
    lines.push('=== LOGS ===');
    return lines;
  }

  /** Bunch log lines that repeat to `line ×N` at the first occurrence -
   *  keyed on the message text (timestamp + a console-tap `(×N)` suffix
   *  stripped), so identical warnings spammed at different times still
   *  collapse. First-seen line text is kept verbatim, timestamp and all;
   *  the count carries how often it actually fired. */
  function bunchLogs(lines: string[]): string[] {
    const out: string[] = [];
    const seen = new Map<string, { idx: number; n: number }>();
    for (const l of lines) {
      const key = l.replace(/^\d{4}-\d{2}-\d{2}T\S+ +/, '').replace(/ \(×\d+\)$/, '');
      const s = seen.get(key);
      if (s) {
        s.n += 1;
        out[s.idx] = `${out[s.idx]!.replace(/ ×\d+$/, '')} ×${s.n}`;
      } else {
        seen.set(key, { idx: out.length, n: 1 });
        out.push(l);
      }
    }
    return out;
  }

  /**
   * Export logs as a downloadable file
   */
  export function exportLogs(): void {
    const logRows = bunchLogs(logBuffer);
    const head = buildHeader();
    head[head.length - 1] = `=== LOGS (${logRows.length} rows) ===`;
    const logContent = [...head, ...logRows].join('\n');
    const blob = new Blob([logContent], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `client-${tsLocal().split('T')[0]}.log`;
    document.body.append(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  /**
   * Get all buffered logs
   */
  export function getLogs(): string[] {
    return [...logBuffer];
  }

  /**
   * Copy the last `count` buffered lines to the clipboard (Alt+Q).
   * Keydown counts as a user gesture so navigator.clipboard is allowed.
   */
  export async function copyLogs(count = 300, verbose = false, condensed = false): Promise<number> {
    const logRows = bunchLogs(logBuffer.slice(-count));
    const head = buildHeader(verbose, condensed);
    head[head.length - 1] = `=== LOGS (${logRows.length} rows) ===`;
    const lines = [...head, ...logRows].join('\n');
    // Alt+Q is the high-signal forensic artifact; mirror the whole dump to
    // client-log when connected so analysis does not depend on clipboard
    // access or the player pasting it back. WARN/ERROR streaming alone loses
    // the info-level census rows that usually convict the mechanism.
    if (shipUrl) {
      void fetch(`${shipUrl}?dump=1`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: lines }).catch((): void => undefined);
    }
    try {
      await navigator.clipboard.writeText(lines);
      return logBuffer.slice(-count).length;
    } catch {
      // Clipboard unavailable (insecure context / denied) - fall back to console
      // (error so it bypasses the log/info console filter)
      console.error(lines);
      return -1;
    }
  }

  // ---- Log shipping ----
  // WARN/ERROR lines stream to POST <server>/client-log, which appends to
  // logs/client.log on disk. Batched every 5s; a sendBeacon on pagehide
  // catches the tail. No-op until initShipping is called with the URL.
  const shipQueue: string[] = [];
  // Offline/bot sessions never call initShipping - without a cap every
  // WARN+ line still queued for a flush that can never fire.
  const SHIP_QUEUE_MAX = 2000;
  function queueForShip(line: string): void {
    shipQueue.push(line);
    if (shipQueue.length > SHIP_QUEUE_MAX) {shipQueue.splice(0, shipQueue.length - SHIP_QUEUE_MAX);}
  }
  let shipUrl = '';

  export function initShipping(httpUrl: string): void {
    shipUrl = `${httpUrl.replace(/\/$/, '')}/client-log`;
    // An http:// ship target on an https: page is guaranteed-dead mixed
    // content (tailscale-funnel dev) - same-origin is the only path left,
    // and the tunnels proxy the API. Worst case a static host 404s, which
    // is exactly as dead as the block but without the console spam.
    if (window.location.protocol === 'https:' && shipUrl.startsWith('http:')) {
      shipUrl = `${window.location.origin}/client-log`;
    }
    setInterval((): void => flushShipping(), 5000);
    document.addEventListener('visibilitychange', (): void => {
      if (document.visibilityState === 'hidden') {flushShipping(true);}
    });
  }

  // Uncaught errors install at module load, not at ship-time: a boot crash
  // before initShipping still reaches the queue and flushes once the
  // endpoint resolves (or stays in the local buffer if it never does).
  let errorHooksInstalled = false;
  export function installErrorHooks(): void {
    if (errorHooksInstalled || typeof window === 'undefined') {return;}
    errorHooksInstalled = true;
    window.addEventListener('error', (e): void => {
      error(`UNCAUGHT ${e.message}`, { file: e.filename, line: e.lineno, stack: (e.error as Error)?.stack });
      flushBootCrash();
    });
    window.addEventListener('unhandledrejection', (e): void => {
      error('UNHANDLED REJECTION', { reason: String(e.reason), stack: (e.reason as Error)?.stack });
      flushBootCrash();
    });
  }

  // A crash before initShipping would otherwise die in the queue - the server
  // never sees the one log line that explains a black-screen boot. Resolve the
  // endpoint the same way connectServer does (?server= → tunnel wss/https,
  // else same-host:8000) and beacon the queue immediately.
  function bootCrashUrl(): string {
    const qp = new URLSearchParams(window.location.search);
    let host = qp.get('server')?.trim() ?? '';
    let url: string;
    if (host && (/^(localhost|127\.|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1)/.test(host) || host.includes(':'))) {
      url = `http://${host.replace(/^https?:\/\//, '')}/client-log`;
    } else {
      if (host && !host.includes('.')) {host = `${host}.trycloudflare.com`;}
      url = host ? `https://${host}/client-log` : `http://${window.location.hostname || 'localhost'}:8000/client-log`;
    }
    // Same mixed-content guard as initShipping: a beacon to http:// from
    // an https: page never leaves the browser, and the retry-per-error
    // loop spams the console with the block instead of the crash.
    if (window.location.protocol === 'https:' && url.startsWith('http:')) {
      url = `${window.location.origin}/client-log`;
    }
    return url;
  }

  function flushBootCrash(): void {
    if (shipUrl || shipQueue.length === 0) {return;}
    const url = bootCrashUrl();
    const body = `${shipQueue.splice(0, shipQueue.length).join('\n')  }\n`;
    try {
      if (navigator.sendBeacon) {navigator.sendBeacon(url, body);}
      else {fetch(url, { method: 'POST', body, keepalive: true }).catch((): void => { return; });}
    } catch { /* shipping must never break the game */ }
  }

  function flushShipping(beacon = false): void {
    if (!shipUrl || shipQueue.length === 0) {return;}
    const body = `${shipQueue.splice(0, shipQueue.length).join('\n')  }\n`;
    try {
      if (beacon && navigator.sendBeacon) {
        navigator.sendBeacon(shipUrl, body);
      } else {
        fetch(shipUrl, { method: 'POST', body, keepalive: true }).catch((): void => { return; });
      }
    } catch { /* shipping must never break the game */ }
  }

  /** Push a line from outside the logger (console wrapper) */
  export function pushRaw(line: string, level: LogLevel = LogLevel.INFO): void {
    logBuffer.push(line);
    lineListener?.(line, level);
    trimBuffer();
    if (line.includes('[WARN]') || line.includes('[ERROR]')) {queueForShip(line);}
  }

  export function isWritingToConsole(): boolean {
    return writingToConsole;
  }

  export function debug(message: string, context?: unknown): void {
    log(LogLevel.DEBUG, message, context);
  }

  export function info(message: string, context?: unknown): void {
    log(LogLevel.INFO, message, context);
  }

  export function warn(message: string, context?: unknown): void {
    log(LogLevel.WARN, message, context);
  }

  export function error(message: string, context?: unknown): void {
    log(LogLevel.ERROR, message, context);
  }

  /** Log with a one-shot context tag (used by ChildLogger) */
  export function logTagged(level: LogLevel, tag: string, message: string, context?: unknown): void {
    const prevTag = currentTag;
    currentTag = tag;
    log(level, message, context);
    currentTag = prevTag;
  }
}

/**
 * ChildLogger for module-specific logging contexts
 */
export class ChildLogger {
  constructor(private context: string) {}

  debug(message: string, context?: unknown): void {
    Logger.logTagged(LogLevel.DEBUG, this.context, message, context);
  }

  info(message: string, context?: unknown): void {
    Logger.logTagged(LogLevel.INFO, this.context, message, context);
  }

  warn(message: string, context?: unknown): void {
    Logger.logTagged(LogLevel.WARN, this.context, message, context);
  }

  error(message: string, context?: unknown): void {
    Logger.logTagged(LogLevel.ERROR, this.context, message, context);
  }
}

declare global {
  interface Window {
    exportClientLogs?: () => void;
  }
}

// Initialize log level from environment variable if available (Vite)
const viteEnv = (import.meta as { env?: Record<string, string | undefined> }).env;
if (viteEnv?.LOG_LEVEL) {
  Logger.setLogLevelFromString(viteEnv.LOG_LEVEL);
}

// Expose export function globally for manual export
const serOne = (a: unknown): string => {
  if (a instanceof Error) {
    return JSON.stringify({ error: a.message, stack: a.stack?.split('\n').slice(0, 4).join(' | ') });
  }
  try { return JSON.stringify(a); } catch { return String(a); }
};
const fmtArgs = (args: unknown[]): string =>
  args.map((a): string => (typeof a === 'string' ? a : serOne(a))).join(' ');

if (typeof window !== 'undefined') {
  window.exportClientLogs = (): void => Logger.exportLogs();

  // Capture raw console.* calls that bypass the logger into the same buffer
  // (logger output is excluded via isWritingToConsole to avoid duplicates)
  for (const m of ['log', 'info', 'warn', 'error'] as const) {
    const orig = console[m].bind(console);
    // log/info stay buffered for Alt+Q but don't hit the console - only
    // warn/error pass through (mirrors the Logger console filter). On a
    // public deploy the console stays silent entirely - everything still
    // lands in the buffer; `?console` opts back in.
    const passthrough = (m === 'warn' || m === 'error') && Logger.consoleOpen();
    console[m] = (...args: unknown[]): void => {
      // Raw console lines keep their level for the panel's coloring -
      // log/info read as INFO, warn/error stay warn/error.
      let lvl = LogLevel.INFO;
if (m === 'warn') {lvl = LogLevel.WARN;}
else if (m === 'error') {lvl = LogLevel.ERROR;}
      if (!Logger.isWritingToConsole()) {Logger.pushRaw(`${tsLocal()} [${m.toUpperCase()}] ${fmtArgs(args)}`, lvl);}
      if (passthrough) {orig(...args);}
    };
  }

  // Alt+Q - copy last 300 log lines to clipboard without opening devtools
  let toastEl: HTMLDivElement | null = null;
  let toastTimer = 0;
  const toast = (msg: string, ok = true): void => {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.id = 'altq-toast';
      toastEl.style.cssText = 'position:fixed;top:18px;left:50%;transform:translateX(-50%);padding:8px 18px;border-radius:6px;background:rgba(10,16,22,0.9);border:1px solid rgba(255,255,255,0.2);color:#dfe;font:600 13px/1.2 "Segoe UI",Arial,sans-serif;letter-spacing:0.05em;z-index:99999;pointer-events:none;transition:opacity 0.2s;';
      document.body.append(toastEl);
    }
    toastEl.textContent = msg;
    toastEl.style.borderColor = ok ? 'rgba(120,255,180,0.5)' : 'rgba(255,120,120,0.5)';
    toastEl.style.opacity = '1';
    clearTimeout(toastTimer);
    toastTimer = setTimeout((): void => { toastEl!.style.opacity = '0'; }, 1500) as unknown as number;
  };
  document.addEventListener('keydown', (e): void => {
    // F1 - same visuals-only debug flag the menu DEBUG toggle writes
    // (settings.fps-debug); every consumer reads urlParams.debug live,
    // so no reload. Browsers own F1 for help - preventDefault keeps it.
    if (e.code === 'F1' && isDevHost()) {
      e.preventDefault();
      const on = !settings.get('fps-debug');
      settings.set('fps-debug', on ? 1 : 0);
      // Toast the EFFECTIVE state - on an https deploy the flag is
      // force-off, and "DEBUG ON" with no wireframes is a lie.
      toast(urlParams.debug ? 'DEBUG ON' : 'DEBUG OFF');
      return;
    }
    // Ctrl+Q (no alt): condensed dump - one line per instrument, the
    // paste-sized "is there jank" answer. Alt+Q stays the full census.
    if (e.ctrlKey && !e.altKey && e.code === 'KeyQ') {
      e.preventDefault();
      // verbose=true on purpose: the trail/ribbon census lives in the
      // verbose tail, and the condensed filter exists to carry exactly
      // those lines - building non-verbose starved it of its payload.
      Logger.copyLogs(300, true, true).then((n): void => {
        if (n >= 0) {toast(`Copied ${n} log lines (condensed)`);}
        else {toast('Clipboard unavailable - dumped to console', false);}
      return; }).catch((): void => undefined);
      return;
    }
    if (e.altKey && e.code === 'KeyQ') {
      e.preventDefault();
      // Shift+Alt+Q: game-state dump (scoreboard/ASW), not logs.
      if (e.shiftKey) {
        const dump = (window as { __gameDump?: () => string[] }).__gameDump?.() ?? [];
        const srv = (window as { __serverStamp?: { url?: string } }).__serverStamp;
        const text = `=== GAME STATE ===\nserver: ${srv?.url ?? '?'}\n${dump.join('\n')}`;
        navigator.clipboard.writeText(text).then((): void => { toast(`Game state copied (${dump.length} rows)`); },
          (): void => { console.log(text); toast('Clipboard unavailable - dumped to console', false); }).catch((): void => undefined);
        return;
      }
      const verbose = e.ctrlKey;
      Logger.copyLogs(300, verbose).then((n): void => {
        if (n >= 0) {
          toast(`Copied ${n} log lines${verbose ? ' (full census)' : ''}`);
          console.log(`[Logger] Copied ${n} log lines to clipboard`);
        } else {
          toast('Clipboard unavailable - dumped to console', false);
          console.log('[Logger] Clipboard unavailable - dumped to console');
        }
      return; }).catch((): void => undefined);
    }
  });

  // Tap the FPS counter = Alt+Q for touch: the state dump ships to
  // client-log as WARN lines, no devtools needed on a phone.
  document.addEventListener('pointerdown', (e): void => {
    if (!(e.target instanceof Element) || !e.target.closest('#hud-fps')) {return;}
    const dump = (window as { __gameDump?: () => string[] }).__gameDump?.() ?? [];
    const srv = (window as { __serverStamp?: { url?: string } }).__serverStamp;
    Logger.warn(`DIAGDUMP server=${srv?.url ?? '?'} rows=${dump.length}`);
    for (const line of dump) {Logger.warn(`DIAGDUMP|${line}`);}
    toast(`Diag shipped (${dump.length} rows)`);
  });

  console.log('Client logging initialized. Call exportClientLogs() to download logs, Alt+Q to copy.');
}

// Module-load install - importing Logger anywhere (main.ts imports it first)
// arms the hooks before boot-time crashes can happen.
Logger.installErrorHooks();
Logger.installConsoleTap();

export default Logger;
