/** wanproxy.ts - degrading WS/HTTP proxy for degraded-network measurement.
 *
 *   bun _tools/e2e/wanproxy.ts [--port 8100] [--lat 75] [--jitter 60] [--loss 0]
 *
 * Listens on :port, forwards /ws to the real game server (:8000) with
 * per-direction one-way delay = lat + uniform(0, jitter), optional random
 * message drop. HTTP paths forward untouched (bootstrap correctness).
 * TCP fidelity note: real loss on a TCP stream arrives as retransmit
 * DELAY, not dropped app messages - the jitter term already models that;
 * the loss knob exists for stress-testing app-level resilience to a
 * fantasy-drop lane (worst-case bounds), not because it resembles TCP.
 * CDP emulation can't jitter and can't touch QUIC at all - this proxy is
 * the only way to measure the stated bar (150ms/60j/1%) on the ws lane.
 */
import { WebSocketServer, WebSocket } from 'ws';
import http from 'node:http';

const arg = (n: string, d: string): string =>
  process.argv.includes(`--${n}`) ? process.argv[process.argv.indexOf(`--${n}`) + 1]! : d;
const PORT = Number(arg('port', '8100'));
const LAT = Number(arg('lat', '75'));
const JIT = Number(arg('jitter', '60'));
const LOSS = Number(arg('loss', '0'));
const UP = arg('up', '127.0.0.1:8000');

const stats = { rxUp: 0, rxDown: 0, dropped: 0, delayed: 0 };

// TCP never reorders: delivery must preserve send order even when individual
// messages draw different delays. Real loss arrives as retransmit DELAY that
// head-of-line-blocks everything behind it - modelled here as a per-direction
// release chain: a message can't leave before the one ahead of it, so one big
// delay draw (retransmit) clumps the whole stream behind it, exactly like a
// TCP congestion episode. The old per-message independent setTimeout reordered
// the stream, which no real network does to TCP - every WS measurement taken
// through that model was running against a fantasy transport.
function makeOrderedSender(): (sock: WebSocket, data: Buffer | string, isBinary: boolean) => void {
  let chain = 0;
  return (sock: WebSocket, data: Buffer | string, isBinary: boolean): void => {
    if (LOSS > 0 && Math.random() < LOSS) { stats.dropped += 1; return; }
    stats.delayed += 1;
    const now = performance.now();
    const at = Math.max(now + LAT + Math.random() * JIT, chain);
    chain = at;
    setTimeout((): void => {
      if (sock.readyState === WebSocket.OPEN) {sock.send(data, { binary: isBinary });}
    }, Math.max(0, at - now));
  };
}

const server = http.createServer((req, res): void => {
  // Plain HTTP forwarding - bootstrap calls (/join, /health, ops routes).
  const body: Buffer[] = [];
  req.on('data', (c): number => body.push(c));
  req.on('end', (): void => {
    const u = new URL(req.url ?? '/', `http://${UP}`);
    // /wthash rewrite: steer the WT lane through udpproxy - the lossy-
    // QUIC measurement point. UDPPORT env/arg matches udpproxy's listen.
    const isWtHash = u.pathname.endsWith('/wthash');
    const r = http.request({ host: UP.split(':')[0], port: Number(UP.split(':')[1]), path: u.pathname + u.search, method: req.method, headers: { ...req.headers, host: UP } }, (up): void => {
      if (!isWtHash) {
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
        return;
      }
      const chunks: Buffer[] = [];
      up.on('data', (c): number => chunks.push(c));
      up.on('end', (): void => {
        try {
          const j = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { port?: number };
          j.port = Number(arg('udpport', '10443'));
          const body = JSON.stringify(j);
          res.writeHead(up.statusCode ?? 502, { ...up.headers, 'content-length': String(Buffer.byteLength(body)) });
          res.end(body);
        } catch {
          res.writeHead(up.statusCode ?? 502, up.headers);
          res.end(Buffer.concat(chunks));
        }
      });
    });
    r.on('error', (): void => { res.writeHead(502); res.end('upstream dead'); });
    if (body.length) {r.write(Buffer.concat(body));}
    r.end();
  });
});

const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, socket, head): void => {
  wss.handleUpgrade(req, socket, head, (client): void => {
    const url = new URL(req.url ?? '/', `ws://${UP}`);
    const upstream = new WebSocket(`ws://${UP}${url.pathname + url.search}`, { perMessageDeflate: false });
    const downSend = makeOrderedSender();
    const upSend = makeOrderedSender();
    upstream.on('message', (data, isBinary): void => { stats.rxDown += 1; downSend(client, data as Buffer, isBinary); });
    client.on('message', (data, isBinary): void => {
      stats.rxUp += 1;
      if (upstream.readyState === WebSocket.OPEN) {upSend(upstream, data as Buffer, isBinary);}
      else {upstream.once('open', (): void => upSend(upstream, data as Buffer, isBinary));}
    });
    const closeBoth = (): void => { try { upstream.close(); } catch { /* already dead */ } try { client.close(); } catch { /* already dead */ } };
    upstream.on('close', closeBoth);
    upstream.on('error', closeBoth);
    client.on('close', closeBoth);
    client.on('error', closeBoth);
  });
});

server.listen(PORT, (): void => {
  console.log(`wanproxy :${PORT} -> ${UP} lat=${LAT}ms jitter=${JIT}ms loss=${LOSS} (both ways)`);
});
setInterval((): void => {
  console.log(`wanproxy stats: up=${stats.rxUp} down=${stats.rxDown} delayed=${stats.delayed} dropped=${stats.dropped}`);
}, 30_000).unref();
