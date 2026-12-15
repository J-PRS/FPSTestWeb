/** _botlab.ts - a squad of real prod clients driven by the shared BotBrain
 *  through the normal input/prediction/wire paths. Default target is the
 *  public standing headhunt room: server bots are measurement noise, but the
 *  MVP proves the real client/server path without deploy machinery. Set
 *  BOTLAB_ROOM=botlab-1 plus BOTLAB_PASS once the locked room exists.
 *
 *    E2E_GPU=1 bun _tools/e2e/_botlab.ts [secs] [count]
 *
 *  The optional password is operator-local, never committed. `_tools/devin_scratch/
 *  botlab.pass` is the fallback for repeat runs on this box.
 */
import { readFileSync } from 'node:fs';
import { launchClient, closeClient, type Client } from './browser.ts';

const SECS = Number(process.argv[2] ?? 60);
const COUNT = Math.max(2, Math.min(6, Number(process.argv[3] ?? process.env.BOTLAB_N ?? 4)));
const ROOM = process.env.BOTLAB_ROOM ?? 'headhunt-1';
const PASS = process.env.BOTLAB_PASS ?? ((): string => {
  try { return readFileSync('_tools/devin_scratch/botlab.pass', 'utf8').trim(); } catch { return ''; }
})();
const NETPIN = process.env.BOTLAB_NET ? `&net=${process.env.BOTLAB_NET}` : '&net=ws';
const passPart = PASS ? `&roompass=${encodeURIComponent(PASS)}` : '';
// Origin override lets the botlab run a local preview build against the real
// prod room, so client-side observability can be validated before deploy.
const ORIGIN = process.env.BOTLAB_ORIGIN ?? 'https://anabatic.gg';
const base = `${ORIGIN}/pub/${encodeURIComponent(ROOM)}?autopilot=1${passPart}${NETPIN}`;

interface Sample {
  id: string;
  name: string;
  pilot?: {
    pos: number[];
    vel: number;
    connected: boolean;
    dead: boolean;
    keys: string[];
    mouseHeld: boolean;
    jetPending?: boolean;
    serverNow?: number;
  };
  remotes: {
    id: string;
    wire: number[] | null;
    wireT?: number;
    pos: number[] | null;
    ageMs: number;
    dead: boolean;
    sim: boolean;
    conv: boolean;
    atCap: boolean;
    wireSpd: number;
    renderSpd: number;
    viewLagMs: number;
    renderDelayMs: number;
    underruns: number;
  }[];
  counts: Record<string, number>;
  paint: unknown;
  gd: unknown;
  sceneChildren: number;
}

interface ClientRow {
  label: string;
  id: string;
  client: Client;
}

const dist = (a: number[], b: number[]): number => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);

function preload(id: string, name: string): string {
  return `
    sessionStorage.setItem('fps-player-id', ${JSON.stringify(id)});
    localStorage.setItem('fps-name', ${JSON.stringify(name)});
    localStorage.setItem('fps-onboarded', '1');
    localStorage.setItem('fps-autoq', 'false');
    // Demo uploads are harness noise. client-log is NOT blocked: browser
    // pilots exist precisely to contribute real client-side WARN/ERROR
    // evidence to the prod log stream.
    const botlabBlocked = (u) => String(typeof u === 'string' ? u : u?.url ?? '').includes('/demos/upload');
    const botlabFetch = window.fetch?.bind(window);
    if (botlabFetch) {
      window.fetch = (input, init) => botlabBlocked(input)
        ? Promise.resolve(new Response('', { status: 204 }))
        : botlabFetch(input, init);
    }
    const botlabBeacon = navigator.sendBeacon?.bind(navigator);
    if (botlabBeacon) {
      navigator.sendBeacon = (url, data) => botlabBlocked(url) ? true : botlabBeacon(url, data);
    }
  `;
}

async function probe(c: Client): Promise<Sample | null> {
  return c.page.evaluate(`(() => {
    const insp = window.__inspect;
    const world = insp?.world;
    const remotes = world?.remotePlayers ? [...world.remotePlayers.entries()].map(([id, r]) => ({
      id,
      wire: r.wirePosition ? [r.wirePosition.x, r.wirePosition.y, r.wirePosition.z] : null,
      wireT: r.wireServerMs,
      pos: r.position ? [r.position.x, r.position.y, r.position.z] : null,
      ageMs: r.lastUpdateTime ? Date.now() - r.lastUpdateTime : -1,
      dead: Boolean(r.isDead),
      sim: Boolean(r.isSimulating),
      conv: Boolean(r.interpConverging),
      atCap: Boolean(r.atCap),
      wireSpd: r.serverVelocity ? Math.hypot(r.serverVelocity.x, r.serverVelocity.y, r.serverVelocity.z) : -1,
      renderSpd: r.vel ? Math.hypot(r.vel.x, r.vel.y, r.vel.z) : -1,
      viewLagMs: r.viewLagMs ?? -1,
      renderDelayMs: r.renderDelayMs ?? -1,
      underruns: r.interpUnderruns ?? -1,
    })) : [];
    return {
      id: sessionStorage.getItem('fps-player-id') || '',
      name: localStorage.getItem('fps-name') || '',
      pilot: window.__pilotProbe ? window.__pilotProbe() : undefined,
      remotes,
      counts: {
        projectiles: world?.projectiles?.length ?? -1,
        explosions: world?.explosions?.length ?? -1,
        debris: world?.debrisList?.length ?? -1,
        scorches: world?.scorches?.length ?? -1,
        remotes: remotes.length,
      },
      paint: window.__paintCount ? window.__paintCount() : null,
      gd: window.__gdStats ? { n: window.__gdStats.n, sum: window.__gdStats.sum, max: window.__gdStats.max, over2: window.__gdStats.over2, over4: window.__gdStats.over4 } : null,
      sceneChildren: insp?.scene?.children?.length ?? -1,
    };
  })()`).catch(() => null) as Promise<Sample | null>;
}

function crossCheck(samples: (Sample | null)[]): { line: string; wireBad: number; renderBad: number; staleBad: number; missing: number; pairs: number; deadSkipped: number } {
  let maxWire = 0;
  let maxRender = 0;
  let wireBad = 0;
  let renderBad = 0;
  let staleBad = 0;
  let missing = 0;
  let checked = 0;
  let oldest = 0;
  let deadSkipped = 0;
  let worst = '';
  let worstScore = 0;
  for (const truth of samples) {
    if (!truth?.pilot) {missing += 1; continue;}
    // Dead seats stop broadcasting movement; comparing the respawned or
    // corpse-frame truth against the last live wire row manufactures a
    // huge transient error that is not a replication anomaly.
    if (truth.pilot.dead) {deadSkipped += 1; continue;}
    for (const observer of samples) {
      if (!observer || observer.id === truth.id) {continue;}
      const row = observer.remotes.find((r): boolean => r.id === truth.id);
      if (!row?.wire) {missing += 1; continue;}
      checked += 1;
      const wireErr = dist(truth.pilot.pos, row.wire);
      const renderErr = row.pos ? dist(truth.pilot.pos, row.pos) : wireErr;
      maxWire = Math.max(maxWire, wireErr);
      maxRender = Math.max(maxRender, renderErr);
      oldest = Math.max(oldest, row.ageMs);
      // Absolute distance to LIVE truth is not a replication error by
      // itself: the wire/rendered body intentionally represents an older
      // epoch. Subtract the motion that epoch lag explains; only the
      // excess is a verdict-grade anomaly. serverNow and wireT share the
      // server timeline, so sa is the exact wire snapshot age when the
      // clock is synced. The wall-age fallback adds one tick+transit.
      const serverNow = observer.pilot.serverNow;
      const wireAgeMs = serverNow !== undefined && row.wireT !== undefined && row.wireT > 0
        ? Math.max(0, serverNow - row.wireT)
        : Math.max(0, row.ageMs + 75);
      const wireBudget = 2 + Math.max(0, row.wireSpd) * wireAgeMs / 1000;
      const wireX = Math.max(0, wireErr - wireBudget);
      const renderLagMs = wireAgeMs + Math.max(0, row.renderDelayMs);
      const renderBudget = 3 + Math.max(0, row.renderSpd) * renderLagMs / 1000;
      const renderX = Math.max(0, renderErr - renderBudget);
      const score = wireX + renderX;
      if ((wireX > 4 || renderX > 8) && score > worstScore) {
        worstScore = score;
        worst = ` worst=${truth.id.slice(0, 14)}->${observer.id.slice(0, 14)} wire=${wireErr.toFixed(1)}x${wireX.toFixed(1)} render=${renderErr.toFixed(1)}x${renderX.toFixed(1)} age=${Math.round(row.ageMs)} sa=${Math.round(wireAgeMs)} odead=${row.dead ? 1 : 0} sim=${row.sim ? 1 : 0} conv=${row.conv ? 1 : 0} cap=${row.atCap ? 1 : 0} lag=${Math.round(row.viewLagMs)} delay=${Math.round(row.renderDelayMs)} wspd=${row.wireSpd.toFixed(0)} rspd=${row.renderSpd.toFixed(0)} truth=${truth.pilot.pos.map((v): string => v.toFixed(0)).join(',')} wireAt=${row.wire.map((v): string => v.toFixed(0)).join(',')} tdead=${truth.pilot.dead ? 1 : 0}`;
      }
      if (wireX > 4) {wireBad += 1;}
      if (renderX > 8) {renderBad += 1;}
      // A position row this old is replication starvation even when the
      // last recorded velocity makes the positional excess look small.
      if (row.ageMs > 1000) {staleBad += 1;}
    }
  }
  return {
    line: `pairs=${checked} maxWire=${maxWire.toFixed(1)}m maxRender=${maxRender.toFixed(1)}m oldest=${Math.round(oldest)}ms missing=${missing} deadSkipped=${deadSkipped}${worst}`,
    wireBad, renderBad, staleBad, missing, pairs: checked, deadSkipped,
  };
}

const glitchLines = new Map<string, number>();
function tapConsole(label: string, c: Client): void {
  c.page.on('console', (m): void => {
    const t = m.text();
    const url = m.location()?.url ?? '';
    if (url.includes('/client-log') || url.includes('/demos/upload')) {return;}
    if (!t.includes('[GLITCH:') && m.type() !== 'error') {return;}
    const key = `${label}:${/GLITCH:([a-z-]+)/.exec(t)?.[1] ?? (m.type() === 'error' ? 'pageerror' : 'console')}`;
    glitchLines.set(key, (glitchLines.get(key) ?? 0) + 1);
    console.error(`[${label}] ${t.slice(0, 260)}`);
  });
}

const rows: ClientRow[] = [];
const runTag = Date.now().toString(36).slice(-6);
for (let i = 0; i < COUNT; i += 1) {
  const label = String.fromCharCode(65 + i);
  const id = `botlab_${label.toLowerCase()}${runTag}`;
  const client = await launchClient(`${base}&side=${label.toLowerCase()}`, {
    preload: preload(id, `BOTLAB-${label}`),
    noReap: i > 0,
  });
  tapConsole(label, client);
  rows.push({ label, id, client });
}

let wireBad = 0;
let renderBad = 0;
let staleBad = 0;
let missing = 0;
let pairChecks = 0;
try {
  console.log(`botlab room=${ROOM} clients=${COUNT} secs=${SECS} net=${process.env.BOTLAB_NET ?? 'ws'}`);
  await Promise.all(rows.map((r): Promise<unknown> => r.client.page.waitForFunction(`window.__pilotProbe && window.__pilotProbe().connected`, { timeout: 120000 })));
  console.log('all pilots connected');
  const t0 = Date.now();
  while ((Date.now() - t0) / 1000 < SECS) {
    await new Promise((r): void => { setTimeout(r, 5000); });
    const samples = await Promise.all(rows.map((r): Promise<Sample | null> => probe(r.client)));
    const rel = crossCheck(samples);
    wireBad += rel.wireBad;
    renderBad += rel.renderBad;
    staleBad += rel.staleBad;
    missing += rel.missing;
    pairChecks += rel.pairs;
    const states = samples.map((s, i): string => `${rows[i]!.label}:${s?.pilot ? `${s.pilot.connected ? 'c' : 'x'}${s.pilot.dead ? 'd' : 'a'}${s.pilot.jetPending ? 'j' : '-'} v${s.pilot.vel.toFixed(0)}` : '?'}`).join(' ');
    console.log(`t+${Math.round((Date.now() - t0) / 1000)}s ${rel.line} ${states}`);
  }
  const endSamples = await Promise.all(rows.map((r): Promise<Sample | null> => probe(r.client)));
  console.log(`=== final ${crossCheck(endSamples).line}`);
  for (let i = 0; i < rows.length; i += 1) {
    const s = endSamples[i];
    if (s) {console.log(`=== counts ${rows[i]!.label} ${JSON.stringify(s.counts)} scene=${s.sceneChildren} paint=${JSON.stringify(s.paint)} gd=${JSON.stringify(s.gd)}`);}
  }
  for (const row of rows) {
    const shellDiag = await row.client.page.evaluate(`(() => { const d = window.__trailDump ? window.__trailDump() : null; return d && d.jerks !== undefined ? { jerks: d.jerks, jerksOwn: d.jerksOwn, jerksWire: d.jerksWire, jerksSim: d.jerksSim, jerksSimAir: d.jerksSimAir, simByWt: d.simByWt, offPeak: d.offPeak, bigOffShells: d.bigOffShells, kf: d.kf, echoTransitMs: d.echoTransitMs, echoN: d.echoN } : null; })()`).catch(() => null);
    if (shellDiag) {console.log(`=== shells ${row.label} ${JSON.stringify(shellDiag)}`);}
    const dump = await row.client.page.evaluate(`window.__parityDump ? window.__parityDump() : []`).catch(() => [] as string[]);
    console.log(`=== parity ${row.label} ===`);
    for (const line of dump as string[]) {console.log(line.slice(0, 500));}
  }
  const noEvidence = pairChecks === 0 ? ' noEvidence=1' : '';
  console.log(`=== verdict: ${missing === 0 && wireBad === 0 && renderBad === 0 && staleBad === 0 && pairChecks > 0 ? 'PASS' : 'ANOMALIES'} missing=${missing} wireBad=${wireBad} renderBad=${renderBad} staleBad=${staleBad} pairChecks=${pairChecks}${noEvidence} console=${[...glitchLines.entries()].map(([k, n]) => `${k}:${n}`).join(' ') || '0'}`);
} finally {
  if (process.env.BOTLAB_KEEP === '1') {
    console.log('=== keeping squad browsers alive (BOTLAB_KEEP=1)');
    await new Promise((): void => undefined);
  } else {
    await Promise.allSettled(rows.map((r): Promise<void> => closeClient(r.client)));
  }
}
