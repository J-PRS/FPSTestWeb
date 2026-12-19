// Dev-loop freshness UI: stale-file badge, preview rebuild shortcut, and
// dev-watch restart countdown. Extracted from main.ts; the behavior is
// dev-only but the boot file should not carry the DOM/poll plumbing.
import { hudRegion } from '../ui/hud/regions.js';
import { Logger } from './Logger.js';
import { noteStale, staleCount, staleSplit } from './staleFiles.js';
import type { ServerEndpoints } from '../networking/endpoints.js';

let staleBadge: HTMLDivElement | null = null;

function paintStaleBadge(): void {
  const stale = staleCount();
  if (!staleBadge) {
    staleBadge = document.createElement('div');
    staleBadge.id = 'stale-badge';
    staleBadge.style.cssText =
      'pointer-events:none;' +
      'font:11px/1.4 monospace;color:#ffb84d;opacity:0.85;text-shadow:0 1px 2px #000;' +
      'background:rgba(0,0,0,0.35);padding:3px 7px;border-radius:4px;';
    hudRegion('br').append(staleBadge);
  }
  const { client, server } = staleSplit();
  // Action-split readout: the server auto-restart watcher is off, so
  // server-side staleness needs the badge to say it or it is invisible.
  // Alt+R already does both jobs (rebuild + conditional server restart).
  const parts: string[] = [];
  if (client > 0) {parts.push(`${client} client`);}
  if (server > 0) {parts.push(`${server} server`);}
  staleBadge.textContent = `⟳ ${stale} file${stale === 1 ? '' : 's'} changed${parts.length > 0 ? ` (${parts.join(' + ')})` : ''}`;
  staleBadge.style.display = stale ? '' : 'none'; // a 0 badge is noise
}

function restartServerIfStale(files: string[]): void {
  // Server restart rides the same shortcut: stale files touching
  // server_bun/ or shared/ mean the game server runs old code - the
  // supervisor resurrects it on /dev/shutdown with the fresh tree.
  // Fire-and-forget before the reload so the reseat lands while the
  // client reboots anyway.
  if (files.some((f): boolean => f.startsWith('server_bun/') || f.startsWith('shared/'))) {
    fetch('/dev/server-restart', { method: 'POST', keepalive: true }).catch((): void => { /* no local server */ });
  }
}

let rebuildDiv: HTMLDivElement | null = null;

function reapRepoProcesses(): void {
  fetch('/dev/reap-procs', { method: 'POST', keepalive: true })
    .then(async (r): Promise<void> => {
      let out = '';
      try { out = ((await r.json()) as { out?: string }).out ?? ''; } catch { /* old preview */ }
      Logger.warn(`reap-procs: ${r.ok ? 'done' : `failed ${r.status}`}${out ? ` ${out.replace(/\n/g, ' | ').slice(-500)}` : ''}`);
    })
    .catch((): void => { Logger.warn('reap-procs: endpoint missing or preview dead'); });
}

function rebuildPreview(reason: string): void {
  if (reason === 'alt-r') {reapRepoProcesses();}
  if (!rebuildDiv) {
    rebuildDiv = document.createElement('div');
    rebuildDiv.style.cssText =
      'position:fixed;top:40%;left:50%;transform:translate(-50%,-50%);z-index:99999;' +
      'font:14px monospace;color:#ffb84d;background:rgba(0,0,0,0.75);padding:10px 16px;border-radius:6px;';
    rebuildDiv.textContent = 'rebuilding...';
    document.body.append(rebuildDiv);
  }
  // State lines go through Logger so a failure lands in the Alt+Q dump -
  // the success path reloads the page and takes its buffer with it, so
  // everything below is written for the failure case: what triggered the
  // build, which files were stale, and the tail of npm's actual output.
  fetch('/dev/stale')
    .then((r) => r.ok ? r.json() : null)
    .then((d): void => {
      const files = (d?.files ?? []) as string[];
      Logger.warn(`rebuild: fired (${reason}) stale=${files.length}${files.length > 0 ? ` [${files.slice(0, 12).join(', ')}]` : ''}`);
      restartServerIfStale(files);
    })
    .catch((): void => { Logger.warn(`rebuild: fired (${reason}) stale probe absent`); });
  fetch('/dev/rebuild', { method: 'POST' })
    .then(async (r): Promise<undefined> => {
      if (r.ok) {window.location.reload(); return undefined;}
      let body = '';
      try { body = await r.text(); } catch { /* unreadable body - status still logs */ }
      let tail = body;
      let ms = '?';
      try {
        const j = JSON.parse(body) as { tail?: string; ms?: number };
        tail = j.tail ?? body;
        ms = String(j.ms ?? '?');
      } catch { /* older preview - body was the bare error string */ }
      if (r.status === 409) {
        // The blur auto-rebuild was mid-build - nobody failed, the other
        // build finishes and this press is redundant. Logged distinctly so
        // a 409 never masquerades as a build error again.
        rebuildDiv!.textContent = 'rebuild already in flight - wait a beat';
        Logger.warn(`rebuild: 409 already-in-flight (${reason}) - not a failure, the blur build is still running`);
      } else {
        rebuildDiv!.textContent = `rebuild failed (${r.status})`;
        Logger.warn(`rebuild: FAILED status=${r.status} ms=${ms} tail: ${tail.slice(-1200).replace(/\n/g, ' | ')}`);
      }
      return undefined;
    })
    .catch((): void => {
      rebuildDiv!.textContent = 'rebuild endpoint missing';
      Logger.warn(`rebuild: endpoint missing or preview dead (${reason})`);
    });
}

function wirePreviewFreshness(): void {
  // Alt+R = rebuild + reload - the loop the preview badge makes visible.
  addEventListener('keydown', (e: KeyboardEvent): void => {
    if (!e.altKey || e.code !== 'KeyR' || e.repeat) {return;}
    e.preventDefault();
    rebuildPreview('alt-r');
  });
  // Alt-tab away = "I'm done editing for now": if the badge would show
  // stale files, rebuild in the background so the bundle is fresh on
  // return. Blur alone costs nothing when nothing changed. The 15s
  // quiet gate keeps an editor's mid-batch writes out of the bundle -
  // building while files land one at a time captures a half-written
  // tree and the next reload boots a broken mix (the dead-input
  // sensitivity-crash session). Still-hot files skip; the next blur retries.
  addEventListener('blur', (): void => {
    fetch('/dev/stale')
      .then((r) => r.ok ? r.json() : null)
      .then((d) => { if (d && d.count > 0 && Date.now() - (d.newest ?? 0) > 15_000) {rebuildPreview('blur-auto');} })
      .catch((): void => { /* no stale probe - do nothing */ });
  });
  let lastCount = 0;
  const applyStale = (d: { count: number; files?: string[]; built?: number } | null): void => {
    if (!d || d.count === lastCount) {return;}
    noteStale(d.files, d.count - lastCount);
    lastCount = d.count;
    paintStaleBadge();
  };
  const poll = (): void => {
    fetch('/dev/stale')
      .then((r) => r.ok ? r.json() : null)
      .then(applyStale)
      .catch((): void => { /* endpoint absent on real prod - stay silent */ });
  };
  poll();
  // Push when the preview exposes it (fs.watch → SSE); fall back to a
  // poll if the endpoint isn't there (older preview / real prod).
  const es = new EventSource('/dev/stale-events');
  es.addEventListener('message', (e): void => {
    try { applyStale(JSON.parse(e.data)); } catch { /* malformed push */ }
  });
  es.addEventListener('error', (): void => {
    es.close();
    setInterval(poll, 4000);
  });
}

function wireRestartCountdown(serverEndpoints: Promise<ServerEndpoints>): void {
  // dev-watch restart countdown: the watcher exposes the armed restart on
  // the seat-handoff port (server http port + 1) - its save debounce +
  // drain is otherwise invisible until the socket dies mid-fight.
  let rbadge: HTMLDivElement | null = null;
  let restartAt = 0;
  const paint = (): void => {
    const left = restartAt - Date.now();
    if (left <= -15_000) {restartAt = 0;} // countdown passed and we're still alive - drop it
    if (!restartAt) {if (rbadge) {rbadge.style.display = 'none';} return;}
    if (!rbadge) {
      rbadge = document.createElement('div');
      rbadge.style.cssText =
        'position:fixed;bottom:26px;right:10px;z-index:9999;pointer-events:none;' +
        'font:11px/1.4 monospace;color:#ff6b6b;opacity:0.9;text-shadow:0 1px 2px #000;' +
        'background:rgba(0,0,0,0.35);padding:3px 7px;border-radius:4px;';
      document.body.append(rbadge);
    }
    rbadge.style.display = '';
    rbadge.textContent = left > 0 ? `⟳ server restart in ${(left / 1000).toFixed(1)}s` : '⟳ server restarting...';
  };
  setInterval(paint, 200);
  const pollRestart = async (url: string): Promise<boolean> => {
    try {
      const r = await fetch(url, { cache: 'no-store' });
      restartAt = r.ok ? Number((await r.json() as { restartAt?: number }).restartAt ?? 0) : 0;
      return true;
    } catch { restartAt = 0; return false; } // bare `bun src/server.ts` - no watcher to announce
  };
  const armRestartPoll = async (): Promise<void> => {
    const ep = await serverEndpoints;
    const u = new URL(ep.httpUrl);
    if (u.protocol !== 'http:' || !u.port) {return;} // dev-watch only exists on the http dev server
    u.port = String(Number(u.port) + 1);
    const url = `${u.origin}/restart`;
    let fails = 0;
    // pending window is ~3s - coarse polling would miss it. Spawned test
    // servers and prod have no dev-watch: refused forever, so a few straight
    // failures stop the poll instead of spamming console for the session.
    const t = setInterval(async (): Promise<void> => {
      fails = (await pollRestart(url)) ? 0 : fails + 1;
      if (fails >= 8) {clearInterval(t);}
    }, 500);
  };
  armRestartPoll().catch((): undefined => undefined);
}

/** Wire every dev-freshness surface. Preview/prod badge: the vite
 *  'stale-probe' plugin serves /dev/stale (files newer than the dist build
 *  stamp) - localhost-only so the same bundle on a tunneled https URL stays
 *  clean. Count is absolute vs build, not cumulative - feed the delta into
 *  the accumulator. */
export function wireDevFreshness(serverEndpoints: Promise<ServerEndpoints>): void {
  if (import.meta.env.PROD && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1' || window.location.hostname === '[::1]')) {
    wirePreviewFreshness();
  }
  // The literal `import.meta.hot` token is required - vite's HMR inject
  // (createHotContext) only fires when the source spells it out; a
  // destructured `const {hot} = import.meta` leaves it undefined and the
  // listener silently never registers.
  const hot = import.meta.hot as unknown as { on(e: string, cb: (d: { count: number; files?: string[] }) => void): void } | undefined;
  if (!hot) {return;}
  hot.on('stale:changed', (d): void => {
    noteStale(d.files, d.count);
    paintStaleBadge();
  });
  wireRestartCountdown(serverEndpoints);
}
