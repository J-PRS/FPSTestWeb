// Server-entry pinning - split from main.ts for the file-length cap.
// Pin the resolved server into the address bar so a refresh lands on the
// same host; the ws/https mixed-content poison rules live here.
import { urlParams } from './params.js';
import { NAMED_SERVERS } from '../networking/endpoints.js';

export function hostOf(v: string): string {
  try { return new URL(v).host; } catch { return ''; }
}

/** Pin the resolved server into the address bar so a refresh lands on
 *  the same host: named servers get the pretty /<alias>/<room> path,
 *  anything else ?server=. Pin the ENTRY host, not the seat - on a fleet,
 *  wsUrl is the assigned worker, so alias-matching it misses NAMED_SERVERS
 *  and stamps ?server=wss://host:8443 into the bar (ugly, and pins share
 *  recipients to one worker, bypassing matchmaking). lobbyUrl is the
 *  matchmaker a fresh joiner must enter through. Local/same-origin hosts
 *  stay unpinned - the page derives endpoints from window.location, and
 *  a share link must never hardcode ws://127.0.0.1. */
export function pinServerEntry(pinBase: string, serverUrl: string): void {
  const u = new URL(pinBase);
  const local = /^(localhost|127\.|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1)/.test(u.hostname)
    || u.host === window.location.host;
  // A ?server= that already names the entry host is redundant - it only
  // ever needed the param to SAY it. Those get the alias path too (and
  // drop the param), which self-heals stamped worker URLs from before
  // this ran against the entry host.
  const serverParam = urlParams.get('server');
  const serverParamHost = hostOf(serverParam ?? '');
  const serverUrlHost = hostOf(serverUrl);
  const redundantParam = Boolean(serverParam) && (serverParamHost === u.host || serverParamHost === serverUrlHost || serverParamHost === window.location.host);
  if (local || (urlParams.has('server') && !redundantParam) || urlParams.serverPath) {return;}
  writePinEntry(u, serverParam, redundantParam);
}

/** Stamp the entry pin: named servers get the pretty /<alias>/<room>
 *  path, anything else ?server=. A ws:// pin on an https: page is always
 *  poison - the later re-resolves (mapAssets/lobby/world) downgrade
 *  httpUrl to http:// and every API fetch dies as mixed content. LAN
 *  pins are for http: pages; there the fallback just stays unpinned. */
function writePinEntry(u: URL, serverParam: string | null, redundantParam: boolean): void {
  const alias = Object.entries(NAMED_SERVERS).find(([, v]): boolean => hostOf(v) === u.host)?.[0];
  const q = new URLSearchParams(window.location.search);
  if (redundantParam) {q.delete('server');}
  const tail = q.size > 0 ? `?${q}` : '';
  if (alias && window.location.pathname.startsWith('/s/')) {
    history.replaceState(null, '', `/${alias}${window.location.pathname.slice(2)}${tail}`);
    return;
  }
  if (alias) {return;}
  if (!serverParam && !(window.location.protocol === 'https:' && u.protocol === 'ws:')) {q.set('server', `${u.protocol}//${u.host}`);}
  history.replaceState(null, '', `${window.location.pathname}${q.size > 0 ? `?${q}` : ''}`);
}

/** Offline deploys: generators/sentries are server-seeded in rooms;
 *  offline they spawn as remote items with the same visuals +
 *  repair/weld paths. Deploy pos.y rides the lowest structure top above
 *  authored Y within 12m - Room.deployFloor's rule, so the generator
 *  lands on the vault deck. */
