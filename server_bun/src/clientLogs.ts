/**
 * clientLogs - client log shipping + log rotation. POST /client-log
 * appends to logs/client.log and fans WARN/ERROR lines out to
 * client_warning.log / client_error.log. rotateLogs() runs at boot so
 * each file always reflects the build that produced it.
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, renameSync, statSync } from 'fs';
import { basename, extname, join } from 'path';
import { logger } from './logger.js';
import { wallNow } from './wallClock.js';
import { rotateLogIfBig } from './logRotate.ts';
import { windowAllow } from './windowLimit.js';

export const LOGS_DIR = join(import.meta.dir, '..', '..', 'logs');

const p2 = (n: number): string => String(n).padStart(2, '0');
const logStamp = (t: Date): string =>
  `${t.getFullYear()}_${p2(t.getMonth() + 1)}_${p2(t.getDate())}-${p2(t.getHours())}_${p2(t.getMinutes())}_${p2(t.getSeconds())}`;

const rotateLog = (p: string): void => {
  try {
    if (!existsSync(p) || statSync(p).size === 0) {return;}
    const dst = join(LOGS_DIR, 'OLD', `${basename(p, extname(p))}_${logStamp(statSync(p).mtime)}${extname(p)}`);
    renameSync(p, dst);
  } catch { /* rotation must never block boot */ }
};

export function rotateLogs(): void {
  try {
    mkdirSync(join(LOGS_DIR, 'OLD'), { recursive: true });
    for (const f of readdirSync(LOGS_DIR)) {
      if (/\.(log|jsonl)$/.test(f)) {rotateLog(join(LOGS_DIR, f));}
    }
    rotateLog(join(import.meta.dir, '..', 'logs', 'server.log'));
    archiveOldLogs();
  } catch { /* same */ }
}

/** OLD/ accumulates a rotated file per boot + per log-ship; past ~5k
 *  loose files NTFS dir walks crawl (30k files once made `ls` hang for
 *  minutes). Pack them into a dated tarball detached - --remove-files
 *  unlinks each entry after it's safely in the archive. */
const OLD_FILE_CAP = 5000;
function archiveOldLogs(): void {
  const oldDir = join(LOGS_DIR, 'OLD');
  if (readdirSync(oldDir).length < OLD_FILE_CAP) {return;}
  const name = `OLD_logs_${logStamp(new Date())}.tar.gz`;
  Bun.spawn(['tar', '-czf', join(LOGS_DIR, name), '--remove-files', '-C', LOGS_DIR, 'OLD'], { stdout: 'ignore', stderr: 'ignore' });
  logger.warn(`logs/OLD over ${OLD_FILE_CAP} files - archiving to ${name}`);
}

export { rotateLogIfBig } from './logRotate.ts';

/** Per-IP append throttle - bodies cap at 512KB each, but nothing else
 *  stopped one caller from filling logs/ at line speed. 20 posts/min is
 *  generous for a browser that ships a handful of warns per session. */
const postIps = new Map<string, { count: number; start: number }>();
const POST_IP_LIMIT = 20;
const POST_IP_WINDOW_MS = 60_000;
const dumpIps = new Map<string, { count: number; start: number }>();
const DUMP_IP_LIMIT = 4;
function throttleExempt(ip: string): boolean {
  return ip === '' || ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}
function postThrottleAllow(ip: string): boolean {
  if (throttleExempt(ip)) {return true;}
  return windowAllow(postIps, ip, wallNow(), POST_IP_WINDOW_MS, POST_IP_LIMIT, 1024);
}
function dumpThrottleAllow(ip: string): boolean {
  if (throttleExempt(ip)) {return true;}
  // Whole forensic dumps share an IP with bot/probe warn streams. They need
  // their own small budget or routine WARN shipping starves the exact Alt+Q
  // artifact the operator just asked for; the body cap still bounds abuse.
  return windowAllow(dumpIps, ip, wallNow(), POST_IP_WINDOW_MS, DUMP_IP_LIMIT, 1024);
}

function isDumpPost(req: Request): boolean {
  return typeof req.url === 'string' && new URL(req.url).searchParams.get('dump') === '1';
}

// Bodies are plain text lines (WARN/ERROR only by client convention).
// `dir` is injectable so tests can redirect appends off the live logs/.
export async function clientLogRoute(req: Request, cors: (body: BodyInit | null, init?: ResponseInit) => Response, ip = '', dir = LOGS_DIR): Promise<Response> {
  try {
    if (!(isDumpPost(req) ? dumpThrottleAllow(ip) : postThrottleAllow(ip))) {return cors('Too many posts', { status: 429 });}
    // Declared size first - a lied/missing header still hits the real
    // cap below, but an honest giant never buffers into memory.
    const contentLength = Number(req.headers.get('content-length') ?? 0);
    if (contentLength > 512 * 1024) {
      return cors('Too large', { status: 413 });
    }
    const body = await req.text();
    if (body.length > 512 * 1024) {
      return cors('Too large', { status: 413 });
    }
    mkdirSync(dir, { recursive: true });
    // Boot-time rotate leaves a long-lived server with one forever log - 
    // roll it mid-run too. statSync per post is fine: posts are IP-throttled.
    const logPath = join(dir, 'client.log');
    rotateLogIfBig(logPath);
    appendFileSync(logPath, body);
    const warnLines: string[] = [];
    const errLines: string[] = [];
    for (const line of body.split('\n')) {
      if (!line) {continue;}
      if (line.includes('[ERROR]')) {errLines.push(line);}
      else if (line.includes('[WARN]')) {warnLines.push(line);}
    }
    if (warnLines.length > 0) {
      const warnPath = join(dir, 'client_warning.log');
      rotateLogIfBig(warnPath);
      appendFileSync(warnPath, `${warnLines.join('\n')  }\n`);
    }
    if (errLines.length > 0) {
      const errPath = join(dir, 'client_error.log');
      rotateLogIfBig(errPath);
      appendFileSync(errPath, `${errLines.join('\n')  }\n`);
    }
    return cors('ok');
  } catch (error) {
    logger.warn('Client log append failed', { error: (error as Error).message });
    return cors('append failed', { status: 500 });
  }
}
