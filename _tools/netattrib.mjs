#!/usr/bin/env node
// Concurrent first-hop/ISP/Internet/game-path loss probe. The game cannot
// measure the user's LAN from inside a browser, so this external lane
// answers the attribution question nethist cannot: which leg degraded at
// the same second? Rows stream to JSONL immediately, so a long capture
// survives interruption instead of existing only in memory.
import { spawn } from 'node:child_process';
import net from 'node:net';
import { createWriteStream, mkdirSync } from 'node:fs';

const seconds = Number(process.argv[2] ?? 60); // 0 = continuous until stopped
const gateway = process.argv[3] ?? '192.168.0.1';
const game = process.argv[4] ?? 'play.jprice.app';
const internet = process.argv[5] ?? '1.1.1.1';
const rows = [];

mkdirSync(new URL('./devin_scratch/', import.meta.url), { recursive: true });
const out = filePath(new URL(`./devin_scratch/netattrib-${Math.floor(Date.now() / 1000)}.jsonl`, import.meta.url));
const stream = createWriteStream(out);
function record(r) {
  rows.push(r);
  stream.write(`${JSON.stringify(r)}\n`);
}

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

function probeCount() {
  return seconds > 0 ? seconds : Number.MAX_SAFE_INTEGER;
}

async function probeTcp(name, host, port = 8443) {
  for (let i = 0; i < probeCount(); i += 1) {
    const started = Date.now();
    const r = await tcpOnce(host, port);
    record({ t: started, target: name, host: `${host}:${port}`, loss: r.loss, rtt: r.rtt });
    const left = 1000 - (Date.now() - started);
    if (left > 0) {await new Promise((resolve) => { setTimeout(resolve, left); });}
  }
}

function probe(name, host) {
  const count = probeCount();
  const args = process.platform === 'win32'
    ? (seconds > 0 ? ['-n', String(count), host] : ['-t', host])
    : ['-c', String(count), '-i', '1', host];
  const child = spawn('ping', args, { stdio: ['ignore', 'pipe', 'ignore'] });
  let carry = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    carry += chunk;
    let at = carry.indexOf('\n');
    while (at >= 0) {
      const line = carry.slice(0, at); carry = carry.slice(at + 1);
      const p = parsePing(line);
      if (p) {record({ t: Date.now(), target: name, host, loss: p.loss, rtt: p.rtt ?? null });}
      at = carry.indexOf('\n');
    }
  });
  return new Promise((resolve) => { child.on('close', resolve); });
}

function privateIp(ip) {
  if (/^10\./.test(ip) || /^192\.168\./.test(ip) || /^169\.254\./.test(ip)) {return true;}
  const b = /^172\.(\d+)\./.exec(ip);
  if (b && Number(b[1]) >= 16 && Number(b[1]) <= 31) {return true;}
  const cgnat = /^100\.(\d+)\./.exec(ip);
  return Boolean(cgnat && Number(cgnat[1]) >= 64 && Number(cgnat[1]) <= 127);
}

function runCommand(cmd, args, timeoutMs = 12000) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'] });
    let text = '';
    const timer = setTimeout(() => { child.kill(); }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { text += chunk; });
    child.on('close', () => { clearTimeout(timer); resolve(text); });
    child.on('error', () => { clearTimeout(timer); resolve(''); });
  });
}

async function discoverIspHop() {
  if (process.platform !== 'win32') {return null;}
  const text = await runCommand('tracert', ['-d', '-h', '4', '-w', '350', internet], 16000);
  for (const line of text.split(/\r?\n/)) {
    if (!/^\s*\d+\s+/.test(line)) {continue;}
    const ip = /(\d+\.\d+\.\d+\.\d+)\s*$/.exec(line)?.[1];
    if (ip && !privateIp(ip) && ip !== internet) {return ip;}
  }
  return null;
}

async function wifiMeta() {
  if (process.platform !== 'win32') {return;}
  for (;;) {
    const started = Date.now();
    const text = await runCommand('powershell', ['-NoProfile', '-Command', "$a=Get-NetAdapter -Name WiFi; $s=Get-NetAdapterStatistics -Name WiFi -ErrorAction SilentlyContinue; [pscustomobject]@{LinkSpeed=$a.LinkSpeed; MediaConnectionState=$a.MediaConnectionState; InterfaceDescription=$a.InterfaceDescription; rxBytes=$s.ReceivedBytes; txBytes=$s.SentBytes; rxDiscard=$s.ReceivedDiscardedPackets; rxErr=$s.ReceivedPacketErrors} | ConvertTo-Json -Compress"], 5000);
    try {
      const j = JSON.parse(text.trim());
      record({ t: started, target: 'wifi', host: j.InterfaceDescription ?? 'WiFi', linkSpeed: j.LinkSpeed ?? '', state: j.MediaConnectionState ?? '', rxBytes: j.rxBytes, txBytes: j.txBytes, rxDiscard: j.rxDiscard, rxErr: j.rxErr });
    } catch { /* adapter metadata is optional evidence */ }
    const left = 10000 - (Date.now() - started);
    if (seconds > 0 && Date.now() - startAt > seconds * 1000) {return;}
    await new Promise((resolve) => { setTimeout(resolve, Math.max(1000, left)); });
  }
}

function summarize(name) {
  const mine = rows.filter((r) => r.target === name);
  const rtts = mine.filter((r) => !r.loss && typeof r.rtt === 'number').map((r) => r.rtt);
  const loss = mine.length === 0 ? 100 : (mine.filter((r) => r.loss).length / mine.length) * 100;
  return { n: mine.length, loss: Number(loss.toFixed(1)), min: rtts.length ? Math.min(...rtts) : 0, p50: percentile(rtts, 50), p95: percentile(rtts, 95), max: rtts.length ? Math.max(...rtts) : 0 };
}

function correlatedEvents() {
  const bySecond = new Map();
  for (const r of rows) {
    if (r.target === 'wifi') {continue;}
    const key = Math.floor(r.t / 1000);
    if (!bySecond.has(key)) {bySecond.set(key, {});}
    bySecond.get(key)[r.target] = r;
  }
  const events = [];
  for (const [sec, r] of [...bySecond.entries()].sort((a, b) => a[0] - b[0])) {
    const bad = [r.gateway, r.isp, r.internet, r.game].some((x) => x?.loss)
      || (r.gateway?.rtt ?? 0) > 20 || (r.isp?.rtt ?? 0) > 50 || (r.internet?.rtt ?? 0) > 80 || (r.game?.rtt ?? 0) > 180;
    if (!bad) {continue;}
    const cell = (x) => x === undefined ? '-' : x.loss ? 'LOSS' : `${Math.round(x.rtt)}ms`;
    events.push(`${new Date(sec * 1000).toISOString()} gateway=${cell(r.gateway)} isp=${cell(r.isp)} internet=${cell(r.internet)} gameTcp=${cell(r.game)}`);
  }
  return events;
}

function finish() {
  const summary = Object.fromEntries(Object.keys(targets).map((name) => [name, summarize(name)]));
  const events = correlatedEvents();
  console.log(JSON.stringify({ summary, events: events.length, out }, null, 2));
  for (const line of events.slice(0, 20)) {console.log(`event ${line}`);}
  if (events.length > 20) {console.log(`event ... ${events.length - 20} more in ${out}`);}
  const gatewayBad = summary.gateway.loss > 1 || summary.gateway.p95 > 20;
  const ispBad = summary.isp ? summary.isp.loss > 1 || summary.isp.p95 > 50 : false;
  const internetBad = summary.internet.loss > 1 || summary.internet.p95 > 80;
  const gameBad = summary.game.loss > 1 || summary.game.p95 > 180;
  if (gatewayBad && (ispBad || internetBad || gameBad)) {
    console.log('attribution: gateway leg latency/loss propagated downstream - convicts Wi-Fi/LAN/router first');
  } else if (gatewayBad) {
    console.log('attribution: gateway leg itself degraded - convicts Wi-Fi/LAN/router first, even though downstream impact stayed small');
  } else if (!gatewayBad && ispBad) {
    console.log('attribution: gateway stayed clean while the first ISP hop degraded - convicts the access/ISP leg, not Wi-Fi');
  } else if (!gatewayBad && !ispBad && (internetBad || gameBad)) {
    console.log('attribution: local and access legs stayed clean while Internet/game degraded - convicts upstream ISP/peering/game path');
  } else {
    console.log('attribution: no strong loss/latency event captured - rerun during a bad nethist90s spike');
  }
  stream.end();
}

const startAt = Date.now();
console.log(`netattrib: ${seconds > 0 ? `${seconds}s` : 'continuous'} gateway=${gateway} internet=${internet} game=${game} out=${out}`);
console.log('keep playing; compare event seconds with nethist90s ages and server clientStats split buckets');
const ispHop = await discoverIspHop();
if (ispHop) {console.log(`netattrib: first public/ISP hop=${ispHop}`);}
const targets = { gateway, internet, game, ...(ispHop ? { isp: ispHop } : {}) };
const jobs = Object.entries(targets).map(([name, host]) => name === 'game' ? probeTcp(name, host) : probe(name, host));
jobs.push(wifiMeta());
if (seconds > 0) {
  await Promise.all(jobs);
  finish();
} else {
  process.on('SIGINT', finish);
  process.on('SIGTERM', finish);
  console.log('netattrib: continuous capture running; ctrl-c summarizes');
}

function filePath(url) {
  return decodeURIComponent(url.pathname).replace(/^\/([A-Za-z]:\/)/, '$1');
}
