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
const LOSS = Number(arg('loss', '0.01'));

const stats = { c2s: 0, s2c: 0, dropped: 0 };
const sock = dgram.createSocket('udp4');
const serverKey = 'SERVER';
const routes = new Map<string, { host: string; port: number }>(); // client key -> upstream addr (always the same, one upstream)
let serverAddr: { host: string; port: number } | null = null;

function delayedSend(data: Buffer, host: string, port: number): void {
  if (Math.random() < LOSS) { stats.dropped += 1; return; }
  const d = LAT + Math.random() * JIT;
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
      delayedSend(Buffer.from(msg), c.host, c.port);
    }
    return;
  }
  // Client datagram: learn the upstream endpoint lazily on first client
  // packet, then forward.
  const key = `${rinfo.address}:${rinfo.port}`;
  if (!routes.has(key)) {routes.set(key, { host: rinfo.address, port: rinfo.port });}
  if (!serverAddr) {serverAddr = { host: UP_HOST[0]!, port: Number(UP_HOST[1]) }; routes.set(serverKey, serverAddr);}
  stats.c2s += 1;
  delayedSend(Buffer.from(msg), serverAddr.host, serverAddr.port);
});

sock.bind(PORT, (): void => {
  console.log(`udpproxy :${PORT} -> ${UP_HOST.join(':')} lat=${LAT} jitter=${JIT} loss=${LOSS}`);
});
setInterval((): void => {
  console.log(`udpproxy stats: c2s=${stats.c2s} s2c=${stats.s2c} dropped=${stats.dropped}`);
}, 30_000).unref();
