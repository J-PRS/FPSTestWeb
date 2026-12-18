/** udpproxy.ts - degrading UDP forwarder for WebTransport loss measurement.
 *
 *   bun _tools/e2e/udpproxy.ts [--port 10443] [--up 127.0.0.1:9443] [--lat 75] [--jitter 60] [--loss 0.01]
 *
 * QUIC rides UDP, so per-packet drop IS internet-faithful loss (unlike
 * TCP where loss only manifests as delay). WT's datagram lane loses for
 * real, the reliable stream pays retransmit - exactly the production WAN.
 * The wanproxy rewrites /wthash so clients dial here; this just forwards.
 * NAT reasoning: WT sends server-first-initial then client; stateless
 * per-client forwarding keyed by the first source we see talk.
 */
import dgram from 'node:dgram';

const arg = (n: string, d: string): string =>
  process.argv.includes(`--${n}`) ? process.argv[process.argv.indexOf(`--${n}`) + 1]! : d;
const PORT = Number(arg('port', '10443'));
const UP_HOST = arg('up', '127.0.0.1:9443').split(':');
const LAT = Number(arg('lat', '75'));
const JIT = Number(arg('jitter', '60'));
// --loss is a PERCENT (3 = 3%). The fraction era silently turned every
// '3' into probability-3 total blackout - the 'harsh 3%' census series
// measured a dead UDP lane, not harsh loss. Percent everywhere now.
const LOSS = Number(arg('loss', '1')) / 100;
// Burst-loss blackouts: real degraded links fail in bursts, not uniform
// sprinkles. --blackoutat 45 --blackoutlen 2.5 = every 45s of wall clock,
// a 2.5s total-drop window (both directions). 0 disables.
const BLACKOUT_AT = Number(arg('blackoutat', '0'));
const BLACKOUT_LEN = Number(arg('blackoutlen', '2.5'));
const bootMs = Date.now();
function inBlackout(): boolean {
  if (BLACKOUT_AT <= 0) {return false;}
  const t = (Date.now() - bootMs) / 1000;
  return t >= BLACKOUT_AT && (t % BLACKOUT_AT) <= BLACKOUT_LEN;
}

const stats = { c2s: 0, s2c: 0, dropped: 0 };
const sock = dgram.createSocket('udp4');
const serverKey = 'SERVER';
const routes = new Map<string, { host: string; port: number }>(); // client key -> upstream addr (always the same, one upstream)
let serverAddr: { host: string; port: number } | null = null;

// Jitter models: 'uniform' draws every packet independently - a
// worst-case reordering hurricane no real link produces. 'walk' is the
// realistic default: per-direction random walk with mean reversion, so
// consecutive packets correlate and reordering is rare, matching how
// real queueing delay actually behaves.
const JITTER_MODEL = arg('jittermodel', 'walk');
const walk = { c2s: 0, s2c: 0 };
function jitterOf(dir: 'c2s' | 's2c'): number {
  if (JITTER_MODEL === 'uniform') {return Math.random() * JIT;}
  // Mean-reverting random walk in [0, JIT]: step up to +/-JIT/8, pull
  // toward the midpoint so the distribution stays inside the envelope.
  let v = walk[dir];
  v += (Math.random() - 0.5) * (JIT / 4) + (JIT / 2 - v) * 0.05;
  v = Math.max(0, Math.min(JIT, v));
  walk[dir] = v;
  return v;
}

function delayedSend(data: Buffer, host: string, port: number, dir: 'c2s' | 's2c' = 'c2s'): void {
  if (Math.random() < LOSS || inBlackout()) { stats.dropped += 1; return; }
  const d = LAT + jitterOf(dir);
  setTimeout((): void => {
    sock.send(data, port, host, (err) => { void err; });
  }, d);
}

sock.on('message', (msg, rinfo): void => {
  const fromServer = serverAddr !== null && rinfo.address === serverAddr.host && rinfo.port === serverAddr.port;
  if (fromServer) {
    stats.s2c += 1;
    // Fan out to every known client - WT dev measurements are one-client
    // affairs; multi-client would need connection-id parsing.
    for (const [key, c] of routes) {
      if (key === serverKey) {continue;}
      delayedSend(Buffer.from(msg), c.host, c.port, 's2c');
    }
    return;
  }
  // Client datagram: learn the upstream endpoint lazily on first client
  // packet, then forward.
  const key = `${rinfo.address}:${rinfo.port}`;
  if (!routes.has(key)) {routes.set(key, { host: rinfo.address, port: rinfo.port });}
  if (!serverAddr) {serverAddr = { host: UP_HOST[0]!, port: Number(UP_HOST[1]) }; routes.set(serverKey, serverAddr);}
  stats.c2s += 1;
  delayedSend(Buffer.from(msg), serverAddr.host, serverAddr.port, 'c2s');
});

sock.bind(PORT, (): void => {
  console.log(`udpproxy :${PORT} -> ${UP_HOST.join(':')} lat=${LAT} jitter=${JIT} loss=${LOSS} model=${JITTER_MODEL}`);
});
setInterval((): void => {
  console.log(`udpproxy stats: c2s=${stats.c2s} s2c=${stats.s2c} dropped=${stats.dropped}`);
}, 30_000).unref();
