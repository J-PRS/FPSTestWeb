#!/usr/bin/env node
// Concurrent first-hop/Internet/game-path loss probe. The game cannot
// measure the user's LAN from inside a browser, so this external lane
// answers the attribution question nethist cannot: did the router leg
// degrade at the same second as the Internet path?
import { spawn } from 'node:child_process';
import net from 'node:net';
import { createWriteStream, mkdirSync } from 'node:fs';

const seconds = Number(process.argv[2] ?? 60);
const gateway = process.argv[3] ?? '192.168.0.1';
const game = process.argv[4] ?? 'play.jprice.app';
const internet = process.argv[5] ?? '1.1.1.1';
const targets = { gateway, internet, game };
const rows = [];

function parsePing(line) {
  if (/timed out|could not find host|Destination host unreachable|General failure/i.test(line)) {return { loss: true };}
  // Windows English: time=4ms / time<1ms. Linux: time=4.2 ms.
  const m = /time[=<]\s*(\d+(?:\.\d+)?)\s*ms/i.exec(line);
  return m ? { loss: false, rtt: Number(m[1]) } : null;
}

function percentile(xs, p) {
  if (xs.length === 0) {return 0;}
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}

function tcpOnce(host, port, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const started = Date.now();
    const socket = net.connect({ host, port });
    const done = (loss) => {
      socket.destroy();
      resolve({ loss, rtt: loss ? null : Date.now() - started });
    };
    socket.once('connect', () => done(false));
    socket.once('error', () => done(true));
    socket.setTimeout(timeoutMs, () => done(true));
  });
}

async function probeTcp(name, host, port = 8443) {
  for (let i = 0; i < seconds; i += 1) {
    const started = Date.now();
    const r = await tcpOnce(host, port);
    rows.push({ t: started, target: name, host: `${host}:${port}`, loss: r.loss, rtt: r.rtt });
    const left = 1000 - (Date.now() - started);
    if (left > 0) {await new Promise((resolve) => { setTimeout(resolve, left); });}
  }
}

function probe(name, host) {
  const args = process.platform === 'win32' ? ['-n', String(seconds), host] : ['-c', String(seconds), '-i', '1', host];
  const child = spawn('ping', args, { stdio: ['ignore', 'pipe', 'ignore'] });
  let carry = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    carry += chunk;
    let at = carry.indexOf('\n');
    while (at >= 0) {
      const line = carry.slice(0, at); carry = carry.slice(at + 1);
      const p = parsePing(line);
      if (p) {rows.push({ t: Date.now(), target: name, host, loss: p.loss, rtt: p.rtt ?? null });}
      at = carry.indexOf('\n');
    }
  });
  return new Promise((resolve) => { child.on('close', resolve); });
}

function summarize(name) {
  const mine = rows.filter((r) => r.target === name);
  const rtts = mine.filter((r) => !r.loss && r.rtt !== null).map((r) => r.rtt);
  const loss = mine.length === 0 ? 100 : (mine.filter((r) => r.loss).length / mine.length) * 100;
  return { n: mine.length, loss: Number(loss.toFixed(1)), min: rtts.length ? Math.min(...rtts) : 0, p50: percentile(rtts, 50), p95: percentile(rtts, 95), max: rtts.length ? Math.max(...rtts) : 0 };
}

console.log(`netattrib: ${seconds}s gateway=${gateway} internet=${internet} game=${game}`);
console.log('keep playing; when a game spike happens, note its clock second or compare with nethist90s ages');
await Promise.all(Object.entries(targets).map(([name, host]) => name === 'game' ? probeTcp(name, host) : probe(name, host)));

mkdirSync(new URL('./devin_scratch/', import.meta.url), { recursive: true });
const out = filePath(new URL(`./devin_scratch/netattrib-${Math.floor(Date.now() / 1000)}.jsonl`, import.meta.url));
const w = createWriteStream(out);
for (const r of rows) {w.write(`${JSON.stringify(r)}\n`);}
w.end();
function correlatedEvents() {
  const bySecond = new Map();
  for (const r of rows) {
    const key = Math.floor(r.t / 1000);
    if (!bySecond.has(key)) {bySecond.set(key, {});}
    bySecond.get(key)[r.target] = r;
  }
  const events = [];
  for (const [sec, r] of [...bySecond.entries()].sort((a, b) => a[0] - b[0])) {
    const bad = [r.gateway, r.internet, r.game].some((x) => x?.loss)
      || (r.gateway?.rtt ?? 0) > 20 || (r.internet?.rtt ?? 0) > 80 || (r.game?.rtt ?? 0) > 180;
    if (!bad) {continue;}
    const cell = (x) => x === undefined ? '-' : x.loss ? 'LOSS' : `${Math.round(x.rtt)}ms`;
    events.push(`${new Date(sec * 1000).toISOString()} gateway=${cell(r.gateway)} internet=${cell(r.internet)} gameTcp=${cell(r.game)}`);
  }
  return events;
}

const summary = Object.fromEntries(Object.keys(targets).map((name) => [name, summarize(name)]));
const events = correlatedEvents();
console.log(JSON.stringify({ summary, events: events.length, out }, null, 2));
for (const line of events.slice(0, 20)) {console.log(`event ${line}`);}
if (events.length > 20) {console.log(`event ... ${events.length - 20} more in ${out}`);}
const gatewayBad = summary.gateway.loss > 1 || summary.gateway.p95 > 20;
const internetBad = summary.internet.loss > 1 || summary.internet.p95 > 80;
const gameBad = summary.game.loss > 1 || summary.game.p95 > 180;
if (gatewayBad && (internetBad || gameBad)) {
  console.log('attribution: gateway leg latency/loss propagated into the Internet/game paths - convicts Wi-Fi/LAN/router first');
} else if (gatewayBad) {
  console.log('attribution: gateway leg itself degraded - convicts Wi-Fi/LAN/router first, even though downstream impact stayed small');
} else if ((summary.gateway.loss <= 1 && summary.gateway.p95 <= 20) && (internetBad || gameBad)) {
  console.log('attribution: gateway leg stayed clean while Internet/game degraded - convicts broadband/ISP/path beyond the router');
} else {
  console.log('attribution: no strong loss/latency event captured - rerun during a bad nethist90s spike');
}

function filePath(url) {
  return decodeURIComponent(url.pathname).replace(/^\/([A-Za-z]:\/)/, '$1');
}
