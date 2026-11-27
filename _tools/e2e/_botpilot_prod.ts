/** _botpilot_prod.ts - botpilot soak against the PROD fleet. A real
 *  browser client (vite dev page on localhost, ?server=play.jprice.app)
 *  driven by the shared BotBrain: real socket, real prediction, real
 *  uplink transit - the damage-registration evidence loop without a
 *  human at the keys. Expects vite dev already serving :5400.
 *
 *    E2E_GPU=1 bun _tools/e2e/_botpilot_prod.ts [secs] [map] [mode]
 */
import { launchClient, closeClient, type Client } from './browser.ts';

const SECS = Number(process.argv[2] ?? 150);
const MAP = process.argv[3] ?? 'rimrock';
const MODE = process.argv[4] ?? 'headhunt';
const ROOM = process.env.PILOT_ROOM ?? 'pilotprobe';

const glitches = new Map<string, number>();
const glitchLines: string[] = [];
const SERVER = process.env.PILOT_SERVER ?? 'play.jprice.app';
const NETPIN = process.env.PILOT_NET ? `&net=${process.env.PILOT_NET}` : '';
const url = `http://localhost:5400/?server=${SERVER}&room=${ROOM}&map=${MAP}&mode=${MODE}&autopilot=1${NETPIN}`;
console.log(`pilot -> ${url}`);
const c: Client = await launchClient(url);
let tier = '?';
c.page.on('console', async (m) => {
  const t = m.text();
  // Which lane the soak actually rode - WT and WS are different network
  // code, and a soak that silently falls back to WS tells nothing about
  // the lane prod players use.
  const tm = /tier: (WebTransport|WebSocket)/.exec(t);
  if (tm) {tier = tm[1]!;}
  if (t.includes('[GLITCH:')) {
    const tag = /GLITCH:([a-z-]+)/.exec(t)?.[1] ?? '?';
    glitches.set(tag, (glitches.get(tag) ?? 0) + 1);
    // Payload rides inline in the text (the console tap stringifies);
    // strip the timestamp/severity prefix, keep the JSON verbatim.
    const json = t.slice(t.indexOf('[GLITCH:'));
    glitchLines.push(json.slice(0, 400).replace(/\s+\[Parity\].*$/, ''));
  }
});

try {
  await c.waitFor(`t.networkManager && t.networkManager.isConnected()`, 60000);
  await c.waitFor(`window.__botpilot`, 20000);
  console.log(`pilot armed - soaking ${SECS}s on prod ${ROOM}`);
  const t0 = Date.now();
  let lastSample = '';
  const geoSeries: [number, number][] = [];
  const baseStacks: Record<string, number> = {};
  let baseCaptured = false;
  while ((Date.now() - t0) / 1000 < SECS) {
    await new Promise((r): void => { setTimeout(r, 5000); });
    const s = await c.test<Record<string, unknown>>(`(() => {
      const nm = t.networkManager;
      return {
        conn: nm.isConnected(),
        ping: nm.getPing?.() ?? nm.ping ?? -1,
        loss: nm.getPacketLoss ? Math.round(nm.getPacketLoss() * 10) / 10 : -1,
        players: nm.getPlayers ? nm.getPlayers().size : -1,
        hp: t.player ? Math.round(t.player.health) : -1,
        pos: t.player ? [Math.round(t.player.pos.x), Math.round(t.player.pos.y), Math.round(t.player.pos.z)] : null,
        frame: window.__perf ? Math.round((window.__perf().frame ?? 0) * 10) / 10 : -1,
        heap: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : -1,
        geo: window.__renderer ? window.__renderer.info.memory.geometries : -1,
        tex: window.__renderer ? window.__renderer.info.memory.textures : -1,
        progs: window.__renderer ? window.__renderer.info.programs.length : -1,
        proj: t.world && t.world.projectiles ? t.world.projectiles.length : -1,
        explo: t.world && t.world.explosions ? t.world.explosions.length : -1,
        debris: t.world && t.world.debrisList ? t.world.debrisList.length : -1,
        scorch: t.world && t.world.scorches ? t.world.scorches.length : -1,
        scene3: t.scene ? t.scene.children.length : -1,
      };
    })()`).catch(() => null);
    if (s) {
      lastSample = JSON.stringify(s);
      const g = (s as { geo?: number }).geo ?? -1;
      if (g >= 0) {geoSeries.push([(Date.now() - t0) / 1000, g]);}
      if (!baseCaptured && (Date.now() - t0) / 1000 >= 60) {
        baseCaptured = true;
        const bs = await c.page.evaluate(`window.__geoStacks ? JSON.stringify(window.__geoStacks()) : '{}'`).catch(() => '{}');
        try { Object.assign(baseStacks, JSON.parse(String(bs))); } catch { /* keep empty */ }
      }
    }
    console.log(`t+${Math.round((Date.now() - t0) / 1000)}s ${lastSample}`);
  }
  // Standing leak regression: geo count must plateau once pools warm.
  // Linear growth past the first minute is the 2026-11-27 fingerprint.
  if (geoSeries.length > 6) {
    // Slope across the second half, not endpoint-vs-baseline: pools fill
    // to high-water mark in the first minutes (legit), a leak is what
    // keeps climbing AFTER that. Regression-fit the tail half.
    const tEnd = geoSeries[geoSeries.length - 1]!;
    // HMR/page reloads reset the renderer count to near zero, and the
    // pool refill afterward impersonates leak growth no matter where the
    // window starts (the 2026-11-27 phantom: edit mid-soak, 306->97
    // discontinuity, +0.71/sec verdict on pure refill). There is no
    // honest slope in a reloaded soak - void the verdict, don't guess.
    let reloadedAt = 0;
    for (let i = 1; i < geoSeries.length; i += 1) {
      if (geoSeries[i]![1] < geoSeries[i - 1]![1] * 0.6) {reloadedAt = geoSeries[i]![0];}
    }
    const half = geoSeries.filter(([t]) => t >= tEnd[0] / 2);
    let slope = 0;
    if (half.length > 4) {
      const xm = half.reduce((a, [t]) => a + t, 0) / half.length;
      const ym = half.reduce((a, [, g]) => a + g, 0) / half.length;
      let num = 0; let den = 0;
      for (const [t, g] of half) {num += (t - xm) * (g - ym); den += (t - xm) * (t - xm);}
      slope = den > 0 ? num / den : 0;
    }
    // Deceleration distinguishes pool warmup / lazy first-render upload
    // (bounded - slope collapses as pools saturate) from a true leak
    // (slope holds or accelerates). Split the tail window in half: a
    // late slope under half the early slope is warmup, not a leak -
    // the 2026-11-27 particle-pool profile (quarks high-water retention,
    // capped by design) exactly this shape, crying wolf at +0.6/sec.
    const slopeOf = (seg: [number, number][]): number => {
      if (seg.length < 3) {return 0;}
      const xm = seg.reduce((a, [t]) => a + t, 0) / seg.length;
      const ym = seg.reduce((a, [, g]) => a + g, 0) / seg.length;
      let n2 = 0; let d2 = 0;
      for (const [t, g] of seg) {n2 += (t - xm) * (g - ym); d2 += (t - xm) * (t - xm);}
      return d2 > 0 ? n2 / d2 : 0;
    };
    const midT = tEnd[0] * 0.75;
    const early = slopeOf(half.filter(([t]) => t < midT) as [number, number][]);
    const late = slopeOf(half.filter(([t]) => t >= midT) as [number, number][]);
    const bounded = slope > 0.3 && late < early * 0.5;
    // End-count convergence is the direct evidence; slope shape is not.
    // Verified-clean soaks across 5 modes / 5 maps end at 381-435 while
    // the catastrophic 2026-11-27 leaks ended 700-1200+ - the tail slope
    // can't tell late-arriving working set (weapon first-use caches,
    // variant first-loads, lazy first-render uploads) from leakage, and
    // wolf-cried twice on acceleration that was cache arrival (flagrun
    // 2026-11-27: +0.43/sec "sustained", end 381, census all cache/live).
    // 550 leaves headroom for bigger working sets while catching even a
    // moderate true leak inside one soak.
    const endCount = tEnd[1];
    const inBand = endCount <= 550;
    const verdict = reloadedAt > 0 ? `void - page reloaded at t+${reloadedAt}s, refill invalidates the slope`
      : inBand ? `bounded working set (end ${endCount} in band; tail slope ${slope.toFixed(2)}/sec, early ${early.toFixed(2)} late ${late.toFixed(2)})`
      : slope > 0.3 && !bounded ? `LEAK: geo +${slope.toFixed(2)}/sec sustained across second half, end ${endCount} over band (early ${early.toFixed(2)} late ${late.toFixed(2)})`
      : slope > 0.3 ? `bounded warmup: +${slope.toFixed(2)}/sec decelerating but end ${endCount} over band - watch (early ${early.toFixed(2)} late ${late.toFixed(2)})`
      : `geo plateaus (${slope.toFixed(2)}/sec tail slope)`;
    console.log(`=== leakcheck: ${verdict} (end ${tEnd[1]})`);
  }
  // Leak attribution diff: snapshot the per-callsite net table at soak end
  // minus the t+60 baseline - one-time constructors cancel out, only
  // genuine growth survives.
  const endStacks = await c.page.evaluate(`window.__geoStacks ? JSON.stringify(window.__geoStacks()) : '{}'`).catch(() => '{}');
  try {
    const endT = JSON.parse(String(endStacks)) as Record<string, number>;
    const diff: Record<string, number> = {};
    for (const [k, n] of Object.entries(endT)) {
      const d = n - (baseStacks[k] ?? 0);
      if (d > 4) {diff[k] = d;}
    }
    const top = Object.entries(diff).sort((a, b): number => b[1] - a[1]).slice(0, 10);
    console.log('=== geoLeakDiff (net growth after t+60)');
    for (const [k, n] of top) {console.log(`${n} ${k.slice(0, 200)}`);}
  } catch { console.log('=== geoLeakDiff: parse fail'); }
  // Full parity probe extraction - the Alt+Q evidence without a human.
  const dump = await c.page.evaluate(`window.__parityDump ? window.__parityDump() : []`).catch(() => [] as string[]);
  // Bloom sync counters - the echo-heal instrument, human-free.
  const bloom = await c.page.evaluate(`window.__bloomSync ? JSON.stringify(window.__bloomSync) : 'none'`).catch(() => 'err');
  console.log(`=== bloomSync: ${String(bloom)}`);
  // Console capture misses the tier line (connect fires before the tap
  // attaches) - read the live connection object instead. `ws` is TS-
  // private but plain JS at runtime; the soak is intimate by design.
  if (tier === '?') {
    // c.test binds `t` - bare page.evaluate doesn't (the harness global
    // isn't a window property).
    tier = await c.test<string>(`t.networkManager?.ws?.tier ?? '?'`).catch(() => '?') as string;
  }
  console.log(`=== tier: ${tier}`);
  // Rewind-gap distribution - server stamps gd on every hit, wireIn
  // accumulates into window.__gdStats; the digest extracts this exact
  // shape (ghostGd: n=X mean=Ym max=Zm) for the victim-rewind squeeze
  // decision. Nothing else in the harness triggers Alt+Q's diagDump.
  const gd = await c.page.evaluate(`window.__gdStats ? JSON.stringify(window.__gdStats) : 'none'`).catch(() => 'err');
  try {
    const g = JSON.parse(String(gd)) as { n: number; sum: number; max: number; over2: number; over4: number };
    if (g.n > 0) {console.log(`ghostGd: n=${g.n} mean=${(g.sum / g.n).toFixed(1)}m max=${Number(g.max.toFixed(1))}m >2m=${g.over2} >4m=${g.over4}`);}
  } catch { /* shape drift - the raw line below still carries evidence */ }
  const census = await c.page.evaluate(`window.__geoCensus ? JSON.stringify(window.__geoCensus()) : 'none'`).catch(() => 'err');
  console.log(`=== geoCensus: ${String(census)}`);
  const gstacks = await c.page.evaluate(`window.__geoStacks ? JSON.stringify(window.__geoStacks()) : 'none'`).catch(() => 'err');
  console.log(`=== geoStacks: ${String(gstacks).slice(0, 6000)}`);
  const vp = await c.page.evaluate(`window.__vfxPools ? JSON.stringify(await window.__vfxPools()) : 'none'`).catch(() => 'err');
  console.log(`=== vfxPools: ${String(vp).slice(0, 900)}`);
  console.log('=== parity dump ===');
  for (const l of dump as string[]) {console.log(l);}
} finally {
  console.log('=== glitch census ===');
  for (const [tag, n] of [...glitches.entries()].sort((a, b): number => b[1] - a[1])) {
    console.log(`${tag}: ${n}`);
  }
  console.log('=== glitch lines (first 40) ===');
  for (const l of glitchLines.slice(0, 40)) {console.log(l);}
  await closeClient(c);
}
