/**
 * Native-shell volatile lane (client side). A running Electrobun/Tauri
 * shell exposes ws://127.0.0.1:8787 - a loopback ws→UDP relay in its main
 * process. The game session (join, match, edges) stays on the normal
 * ws/wt transport; ONLY volatile binary frames (position/input/shot
 * claims up, tick frames down) route through the shim.
 *
 * Adopt-don't-race: the ws session connects normally; when gameState
 * carries `udp:{token,port}` the lane opens the shim and every binary
 * send flips to it once it reports open. The shim's first datagram
 * (token-prefixed) binds the session on the server.
 */
import { urlParams } from '../core/params.js';

// The shell probes this same range for a free port - another loopback
// app once squatted the default.
const SHIM_PORTS = [8787, 8788, 8789, 8790, 8791];
const TOKEN_BYTES = 16;

// The shell stamps ?shim on the boot URL; room navigation drops it, so the
// capture must happen at import time - before any navigation can run.
if (urlParams.get('shim') !== null) {
  try { sessionStorage.setItem('fps-shim', urlParams.get('shim')!); } catch { /* storage denied */ }
}
const shimStamp = (): string | null => {
  try { return sessionStorage.getItem('fps-shim'); } catch { return null; }
};
// oxlint-disable-next-line no-console -- UdpLane debug channel
const log = (msg: string): void => { console.info(`[UdpLane] ${msg}`); };

export class UdpLane {
  private ws: WebSocket | null = null;
  private token: Uint8Array | null = null;
  private open = false;
  /** No shim found last probe, no native shell is running; don't
   *  re-dial all 5 ports on every reconnect/session. */
  private shimMissed = false;

  /** gameState carried a bind - open the shim. Idempotent per session. */
  adopt(bind: { token: string; port: number }, onBinary: (b: Uint8Array) => void): void {
    if (this.ws !== null || this.shimMissed || !bind || typeof bind.token !== 'string') {return;}
    // A loopback dial in a plain browser pops Chrome's local-network
    // permission for every joiner - only the native shell's stamped
    // ?shim=<port> (or bare ?shim to scan the range) earns the probe.
    // The stamp is captured at module init (below) - by the time adopt()
    // runs the room navigation has already rebuilt the query string
    // without it (verified live 2026-11-26).
    if (shimStamp() === null) {return;}
    const portParam = Number(shimStamp());
    const ports = portParam > 0 ? [portParam] : SHIM_PORTS;
    const token = new Uint8Array(TOKEN_BYTES);
    for (let i = 0; i < TOKEN_BYTES; i += 1) {token[i] = Number.parseInt(bind.token.slice(i * 2, i * 2 + 2), 16);}
    this.token = token;
    const tryPort = (i: number): void => {
      if (i >= ports.length) {this.shimMissed = true; log('shim probe exhausted - staying on ws'); return;}
      let ws: WebSocket;
      try { ws = new WebSocket(`ws://127.0.0.1:${ports[i]}/udp`); } catch { tryPort(i + 1); return; }
      ws.binaryType = 'arraybuffer';
      ws.addEventListener('open', (): void => { this.open = true; log(`udp lane open - ws://127.0.0.1:${ports[i]}`); });
      ws.addEventListener('close', (): void => { this.open = false; if (this.ws === ws) {this.ws = null;} });
      ws.addEventListener('error', (): void => { if (!this.open) {tryPort(i + 1);} });
      ws.addEventListener('message', (ev): void => {
        if (ev.data instanceof ArrayBuffer) {onBinary(new Uint8Array(ev.data));}
      });
      this.ws = ws;
    };
    tryPort(0);
  }

  /** Volatile send - [token][frame] through the shim. false = stay on ws. */
  send(frame: Uint8Array): boolean {
    if (!this.open || this.ws === null || this.token === null) {return false;}
    const dg = new Uint8Array(TOKEN_BYTES + frame.length);
    dg.set(this.token);
    dg.set(frame, TOKEN_BYTES);
    this.ws.send(dg);
    return true;
  }

  get live(): boolean { return this.open; }

  close(): void {
    this.open = false;
    this.token = null;
    const { ws } = this;
    this.ws = null;
    try { ws?.close(); } catch { /* gone */ }
  }
}
