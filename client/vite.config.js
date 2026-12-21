import { defineConfig } from 'vite';
import { mkdirSync, appendFileSync, writeFileSync, existsSync, readdirSync, rmSync, statSync, readFileSync, watch } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';

// GET /gunsheet?wt=12 → image/png of gunlab's 4-up reference sheet.
// Drives ONE warm headless Chrome (SwiftShader WebGL) against this same
// dev server: open gunlab, click the weapon, click "▦ sheet", poll
// window.__sheetPNG, hand the dataURL back as the response. Serialised
// - SwiftShader renders are slow and concurrent pages would thrash.
const gunSheet = {
  name: 'gun-sheet',
  configureServer(server) {
    const require = createRequire(join(server.config.root, '../_tools/package.json'));
    let browserP = null; // lazy - agents may never hit the endpoint
    let queue = Promise.resolve();
    const chrome = process.env.CHROME_PATH
      ?? ['C:/Program Files/Google/Chrome/Application/chrome.exe',
        '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
    const getBrowser = () => (browserP ??= require('puppeteer-core').launch({
      executablePath: chrome,
      headless: true,
      args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
        '--mute-audio', '--no-sandbox'],
    }));
    const render = async (wt, port) => {
      const browser = await getBrowser();
      const page = await browser.newPage();
      // Wide buffer like a desktop window - the fps cell right-crops a
      // square out of it, and a narrow page crops the viewmodel off.
      await page.setViewport({ width: 1600, height: 900 });
      try {
        await page.goto(`http://localhost:${port}/gunlab.html`, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction('document.querySelectorAll("#rail button").length > 0', { timeout: 30000 });
        await page.evaluate((w) => {
          [...document.querySelectorAll('#rail button')].find(b => b.textContent?.trim().startsWith(`${w} `))?.click();
        }, wt);
        await new Promise(r => setTimeout(r, 800));
        await page.evaluate(() => {
          [...document.querySelectorAll('#rail button')].find(b => b.textContent?.includes('sheet'))?.click();
        });
        await page.waitForFunction('window.__sheetPNG', { timeout: 30000 });
        const dataUrl = await page.evaluate('window.__sheetPNG');
        return Buffer.from(dataUrl.split(',')[1], 'base64');
      } finally { await page.close(); }
    };
    server.middlewares.use('/gunsheet', (req, res) => {
      const wt = Number(new URL(req.url, 'http://x').searchParams.get('wt'));
      if (!Number.isInteger(wt)) { res.statusCode = 400; res.end('usage: /gunsheet?wt=N'); return; }
      queue = queue.then(() => render(wt, server.config.server.port)).then(
        (png) => { res.setHeader('content-type', 'image/png'); res.end(png); },
        (err) => { res.statusCode = 500; res.end(String(err)); },
      );
    });
  },
};


// POST /shot?name=w25_sheet.png with a PNG body → client/shots/<name>.
// Lets gunlab (and tests) drop reference renders where an agent can
// read them straight off disk - no download round-trip.
const shotSaver = {
  name: 'shot-saver',
  configureServer(server) {
    server.middlewares.use('/shot', (req, res) => {
      if (req.method !== 'POST') { res.statusCode = 405; res.end(); return; }
      const name = new URL(req.url, 'http://x').searchParams.get('name') ?? 'shot.png';
      if (!/^[\w.-]+\.png$/.test(name)) { res.statusCode = 400; res.end('bad name'); return; }
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const dir = join(server.config.root, 'shots');
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, name), Buffer.concat(chunks));
        res.end('ok');
      });
    });
  },
};

// maps/*.bin + spec .json → <name>.relief.png, regenerated on change while
// the dev server runs. Uses vite's own watcher (already polling this repo)
// extended outside root; renders via hillshade.cjs (plain node, no bun).
const mapRelief = {
  name: 'map-relief',
  configureServer(server) {
    const mapsDir = join(server.config.root, '..', 'maps');
    const tool = join(server.config.root, '..', '_tools', 'mapbake', 'hillshade.cjs');
    const pending = new Map();
    const regen = (file) => {
      const m = file.match(/[/\\]([^/\\]+)\.(bin|json)$/);
      if (!m || m[2] === 'json' && !existsSync(join(mapsDir, `${m[1]}.bin`))) {return;}
      const bin = join(mapsDir, `${m[1]}.bin`);
      clearTimeout(pending.get(bin)); // genmap writes stream - debounce
      pending.set(bin, setTimeout(() => {
        if (!existsSync(bin)) {return;}
        execFile(process.execPath, [tool, bin], (e) => { if (e) {server.config.logger.warn(`[map-relief] ${m[1]}: ${e.message}`);} });
      }, 300));
    };
    server.watcher.add(join(mapsDir, '*.bin'), join(mapsDir, '*.json'));
    server.watcher.on('add', regen).on('change', regen);
    // Backfill any missing relief on boot - one pass, no watcher needed.
    for (const f of readdirSync(mapsDir)) {
      if (!f.endsWith('.bin')) {continue;}
      const png = join(mapsDir, f.replace(/\.bin$/, '.relief.png'));
      if (!existsSync(png)) {regen(join(mapsDir, f));}
    }
  },
};

// public/ doubles as the .old graveyard - every corpse file gets copied
// into dist and shipped (~27MB dead weight). Strip .old from the OUTPUT
// only: sources stay for the scheduled cleanup pass, dev server still
// serves them if anything old needs checking live.
// dist census - the wire cost is what we actually serve (entire dist dir),
// so report file count + raw/gzip/brotli totals after every build.
let distT0 = 0;
const distSize = {
  name: 'dist-size',
  buildStart() { distT0 = performance.now(); },
  closeBundle() {
    const dist = fileURLToPath(new URL('dist', import.meta.url));
    const rows = [];
    const walk = (d) => {
      for (const f of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, f.name);
        if (f.isDirectory()) {walk(p);} else {rows.push(p);}
      }
    };
    try { walk(dist); } catch { return; }
    // Already-compressed formats pass the wire as-is - gzipping a .glb or
    // .ogg gains ~0% and hosts/CDNs skip them. Count them raw; only
    // text-ish payloads get real compression numbers.
    const BINARY = /\.(?:glb|bin|ogg|mp3|wav|png|jpe?g|webp|ktx2|wasm|woff2?|zip|avif|mp4|webm|hdr|exr)$/i;
    let raw = 0, bin = 0;
    for (const p of rows) {
      const n = statSync(p).size;
      raw += n;
      if (BINARY.test(p)) {bin += n;}
    }
    // Build stamps - /build.txt and /version.txt ride the same dist dir
    // everywhere it's served (preview, tunnel, prod static), no CI needed.
    // Hash of all file contents = "which exact build", timestamp = when.
    const h = createHash('sha256');
    for (const p of rows.sort()) { h.update(readFileSync(p)); }
    const stamp = Math.floor(Date.now() / 1000);
    writeFileSync(join(dist, 'version.txt'), String(stamp));
    writeFileSync(join(dist, 'build.txt'), `${h.digest('hex').slice(0, 8)} ${stamp}`);
    const mb = (n) => `${(n / 1024 / 1024).toFixed(2).padStart(6)} MB`;
    const took = ((performance.now() - distT0) / 1000).toFixed(2);
    console.log(`\n  dist census - ${rows.length} files, ${took}s build`);
    console.log(`    binary assets (served as-is): ${mb(bin)}`);
    console.log(`    text/code:                    ${mb(raw - bin)}`);
    console.log(`    total:                        ${mb(raw)}`);
  },
};

// Worktrees junction-link the same physical node_modules. Vite's default
// dep cache therefore collides across concurrent agents, producing 504
// Outdated Optimize Dep boot loops; key the cache by the checkout path.
const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const viteCacheDir = join(repoRoot, 'client', 'node_modules', `.vite-${createHash('sha256').update(repoRoot).digest('hex').slice(0, 8)}`);

const stripOldAssets = {
  name: 'strip-old-assets',
  apply: 'build',
  closeBundle() {
    const dist = fileURLToPath(new URL('dist', import.meta.url));
    const walk = (dir) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) {
          if (e.name.endsWith('.old')) rmSync(p, { recursive: true, force: true });
          else walk(p);
        }
        else if (e.name.endsWith('.old')) rmSync(p);
      }
    };
    if (existsSync(dist)) walk(dist);
  },
};

// Build-only prune: gunlab/previews still load these in dev from public/,
// but live class selection is scout/brawler/brute, which need none of them.
const LIVE_UNUSED = [
  'models/class_light.glb', 'models/class_heavy.glb', 'models/class_cyber.glb', 'models/class_medium.glb',
  'models/class_juggernaut.glb', 'models/class_juggernaut_bld.glb', 'models/class_juggernaut_og.glb',
  'models/class_juggernaut_brick.glb', 'models/class_juggernaut_wedge.glb', 'models/class_juggernaut_kit.glb',
  'models/class_juggernaut_scp.glb', 'models/class_juggernaut_shell.glb', 'models/class_light_plate.glb',
  'models/class_light_brick.glb', 'models/class_light_shell.glb', 'models/class_light_scp.glb',
  'models/class_dreadnought.glb', 'models/knight.glb', 'models/mannequin.glb', 'models/mannequin_opt.glb',
  'models/mannequin_lod1.glb', 'models/mannequin2.glb', 'models/RobotExpressive.glb', 'models/robot-anims.glb', 'models/robot-anims2.glb',
  'models/kevdev-anims.glb', 'anims/robot.glb', 'anims/cybersoldier.glb', 'anims/vexa.glb', 'anims/polyart.glb',
  'anims/scifisoldier.glb', 'anims/knight.glb', 'anims/mannequin.glb',
];
const pruneLiveUnused = {
  name: 'prune-live-unused',
  apply: 'build',
  closeBundle() {
    const assets = fileURLToPath(new URL('dist/assets', import.meta.url));
    for (const f of LIVE_UNUSED) {rmSync(join(assets, f), { force: true });}
    for (const d of ['anims', 'models']) {
      const p = join(assets, d);
      if (existsSync(p) && readdirSync(p).length === 0) {rmSync(p, { recursive: true, force: true });}
    }
    rmSync(fileURLToPath(new URL('dist/gallery', import.meta.url)), { recursive: true, force: true });
  },
};

export default defineConfig(({ mode }) => ({
  cacheDir: viteCacheDir,
  // `vite --mode noreload` (npm run dev:noreload): agentic edit batches were
  // nuking in-world state on every file save. HMR socket stays alive but the
  // stale-notify plugin SWALLOWS every update and instead pushes a custom
  // event - the client counts changed files in a corner badge.
  // Manual Ctrl+R when you want the new code.
  plugins: [shotSaver, gunSheet, stripOldAssets, pruneLiveUnused, mapRelief, distSize, {
    name: 'stale-probe',
    // vite preview: the built client can't hear a watcher, so serve
    // 'how stale is this bundle' - mtime scan: any source file newer
    // than dist's newest file means the bundle behind it is old.
    // Catches edits between build and preview boot (fs.watch can't).
    configurePreviewServer(server) {
      const root = fileURLToPath(new URL('..', import.meta.url));
      // dist newest-mtime - recomputed per scan: a rebuild refreshes dist
      // but a one-shot stamp left every newer src file reading 'stale'
      // forever after /dev/rebuild or an external npm run build.
      const buildStamp = () => {
        // Top-level files only: vite rewrites game.js/game.css/index.html
        // and re-copies public/'s root files every build, so the newest of
        // those IS the build stamp. Recursing here stat-ed all 1165+
        // dist/maps files (plus sfx/weapons/assets) on every freshness
        // scan - hundreds of stats per scan, and never once the answer:
        // asset trees are not build outputs.
        let newest = 0;
        try {
          for (const f of readdirSync(join(root, 'client/dist'), { withFileTypes: true })) {
            if (f.isDirectory()) {continue;}
            newest = Math.max(newest, statSync(join(root, 'client/dist', f.name)).mtimeMs);
          }
        } catch { /* no dist */ }
        return newest;
      };
      // Scan result carries `newest` (mtime of the youngest stale file):
      // the blur auto-rebuild gates on it - rebuilding while an editor is
      // mid-batch captures a half-written tree and ships a broken bundle.
      const scanStale = () => {
        const stamp = buildStamp();
        const files = [];
        let newest = 0;
        for (const dir of [join(root, 'client/src'), join(root, 'shared'), join(root, 'server_bun/src')]) {
          const walk = (d) => {
            for (const f of readdirSync(d, { withFileTypes: true })) {
              const p = join(d, f.name);
              if (f.isDirectory()) {walk(p);}
              else {
                const mt = statSync(p).mtimeMs;
                if (mt > stamp) {files.push(p.replace(root, '').replace(/\\/g, '/')); newest = Math.max(newest, mt);}
              }
            }
          };
          try { walk(dir); } catch { /* dir missing */ }
        }
        return { count: files.length, files, built: stamp, newest };
      };
      let rebuilding = false;
      const isLoopback = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
      // Process-control endpoints stay loopback-only even when the preview
      // is exposed through a tunnel/LAN bind: /dev/rebuild spawns npm and
      // /dev/server-restart kills the game process.
      server.middlewares.use('/dev/rebuild', (req, res) => {
        if (!isLoopback(req)) {res.statusCode = 403; res.end('loopback only'); return;}
        if (req.method !== 'POST' || rebuilding) {res.statusCode = rebuilding ? 409 : 404; res.end('already rebuilding'); return;}
        rebuilding = true;
        // Long response - build is ~1s, client reloads after it lands.
        // The output tail rides the response both ways: 'command failed'
        // alone is evidence-free, and the failure case never reloads so
        // the client can log it into the Alt+Q dump.
        const t0 = Date.now();
        execFile('npm', ['run', 'build'], { cwd: join(root, 'client'), shell: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
          rebuilding = false;
          const tail = `${stdout ?? ''}\n${stderr ?? ''}`.trim().split('\n').slice(-30).join('\n');
          // Persistent evidence: the client reloads on success and its
          // log buffer dies with it, so every outcome lands in
          // logs/rebuild.log (gitignored) whether or not anyone ever
          // pastes an Alt+Q dump. Failures carry the npm output tail.
          try {
            mkdirSync(join(root, 'logs'), { recursive: true });
            const line = `[${new Date().toISOString()}] rebuild ${err ? 'FAIL' : 'ok'} ms=${Date.now() - t0}` +
              (err ? `\n${tail}\n---` : '');
            appendFileSync(join(root, 'logs', 'rebuild.log'), `${line}\n`);
          } catch { /* logging must never break the build loop */ }
          res.statusCode = err ? 500 : 200;
          res.end(JSON.stringify({ ok: !err, ms: Date.now() - t0, tail }));
        });
      });
      // The browser can't know the server admin token (and must never carry
      // the dev default in the bundle), so the preview proxies the restart
      // locally. dev-watch's own fallback is devdemo; production tokens come
      // from the environment of the preview process.
      server.middlewares.use('/dev/server-restart', (req, res) => {
        if (!isLoopback(req)) {res.statusCode = 403; res.end('loopback only'); return;}
        if (req.method !== 'POST') {res.statusCode = 404; res.end(); return;}
        const key = process.env.FPS_ADMIN_TOKEN ?? 'devdemo';
        fetch(`http://127.0.0.1:8000/dev/shutdown?key=${encodeURIComponent(key)}`)
          .then((r) => {res.statusCode = r.ok ? 200 : 502; res.end(String(r.status));})
          .catch(() => {res.statusCode = 503; res.end('no local server');});
      });
      // Authoring pings (LeftAlt in-game): one JSON line per ping, so the
      // agent can read "put the flag at ping N" straight into a map spec.
      server.middlewares.use('/dev/pinglog', (req, res) => {
        if (!isLoopback(req)) {res.statusCode = 403; res.end('loopback only'); return;}
        if (req.method !== 'POST') {res.statusCode = 404; res.end(); return;}
        let body = '';
        req.on('data', (c) => { body += c; if (body.length > 4096) {req.destroy();} });
        req.on('end', () => {
          try {
            mkdirSync(join(root, 'logs'), { recursive: true });
            appendFileSync(join(root, 'logs', 'pings.log'), `${body}\n`);
          } catch { /* logging must never break the game */ }
          res.statusCode = 200; res.end('ok');
        });
      });
      // Alt+R is the user's explicit "only this preview matters" gesture:
      // reap orphaned probe/vite/test trees through the same ownership
      // rules as _tools/procs.mjs. The reaper itself protects whatever
      // owns :5500 and :8000 (plus this caller chain), so the preview and
      // the game server the player is actually on cannot kill themselves.
      server.middlewares.use('/dev/reap-procs', (req, res) => {
        if (!isLoopback(req)) {res.statusCode = 403; res.end('loopback only'); return;}
        if (req.method !== 'POST') {res.statusCode = 404; res.end(); return;}
        execFile(process.execPath, [join(root, '_tools/procs.mjs'), '--kill'], { cwd: root, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
          res.statusCode = err ? 500 : 200;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ ok: !err, out: `${stdout ?? ''}\n${stderr ?? ''}`.trim() }));
        });
      });
      let cache = { at: 0, body: '{}' };
      server.middlewares.use('/dev/stale', (_req, res) => {
        if (Date.now() - cache.at > 2000) {cache = { at: Date.now(), body: JSON.stringify(scanStale()) };}
        res.setHeader('content-type', 'application/json');
        res.end(cache.body);
      });
      // Push variant: preview has no vite-ws channel, so changed-source
      // events go out over SSE. fs.watch(recursive) is free on Windows;
      // debounce edit storms into one rescan+push.
      const sse = new Set();
      server.middlewares.use('/dev/stale-events', (req, res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        res.write(':ok\n\n');
        sse.add(res);
        req.on('close', () => sse.delete(res));
      });
      let t = null;
      const poke = () => {
        clearTimeout(t);
        t = setTimeout(() => {
          cache = { at: Date.now(), body: JSON.stringify(scanStale()) };
          for (const res of sse) {res.write(`data: ${cache.body}\n\n`);}
        }, 250);
      };
      for (const dir of [join(root, 'client/src'), join(root, 'shared'), join(root, 'server_bun/src')]) {
        try { watch(dir, { recursive: true }, poke); } catch { /* dir missing */ }
      }
    },
  // No-reload is the DEFAULT for every dev run: agentic edit batches were
  // nuking in-world state on every file save. `vite --mode reload` (npm run
  // dev:reload) opts back into classic HMR/full-reload. Manual F5/Ctrl+R
  // is the only reload trigger otherwise; the corner badge counts staleness.
  }, ...(mode !== 'reload' ? [{
    name: 'stale-notify',
    configureServer(server) {
      // Vite hard-codes a full-reload for ANY .html change (client env,
      // dist chunks/node.js - "page reload" on empty module set and on
      // isClientHtmlChange). Returning [] from handleHotUpdate can't stop
      // it, so filter the wire: drop full-reload sends in noreload mode.
      const env = server.environments?.client;
      const chan = env?.hot ?? server.ws;
      const orig = chan.send.bind(chan);
      chan.send = (...args) => {
        const p = args[0];
        if (p && p.type === 'full-reload') return;
        return orig(...args);
      };
    },
    handleHotUpdate({ server, modules, file }) {
      // index.html never reaches the module graph - count it directly.
      const files = modules.length
        ? modules.map(m => m.file).filter(Boolean)
        : [file];
      server.ws.send({ type: 'custom', event: 'stale:changed', data: { count: files.length, files } });
      return []; // swallow - no HMR, no full-reload
    },
  }] : [])],
  // Local builds opt back into devTools (window.__test etc - probes on the
  // :5500 preview need the test hook; deploy strips it via FPS_DEPLOY=1,
  // prod stays clean). The wiring itself still gates on isDevHost + ?debug.
  define: {
    'import.meta.env.VITE_FPS_DEVTOOLS': JSON.stringify(process.env.FPS_DEPLOY === '1' ? '0' : '1'),
  },
  // dedupe three: every dep must share the app's three module instance.
  // Without it, an excluded/raw three.quarks can resolve a second three
  // after a mid-session deps rebuild (noreload swallows the reload), its
  // registerShaderChunks() patches the OTHER ShaderChunk, and every
  // particle draw throws "Can not resolve #include <tile_pars_vertex>".
  resolve: { dedupe: ['three'] },
  optimizeDeps: {
    // quarks inside optimizeDeps shares the dep graph's three chunk
    // (same as postprocessing) - the dedupe above keeps it that way.
    include: ['three.quarks', 'quarks.core', 'three/examples/jsm/exporters/GLTFExporter.js'],
  },
  build: {
    outDir: 'dist',
    target: 'es2022',
    // keepNames (LOCAL BUILDS ONLY - FPS_DEPLOY=1 in _deploy_cf.bat strips
    // it, prod stays fully minified/obscured per JP): CPU profiles attribute
    // by function name; without it every game function is a minified single
    // letter and combat profiles are unreadable.
    // game.js is ~2.9MB by design (engine + all assets inlined in one
    // bundle); the warning is noise until it GROWS - warn at 3.2MB.
    chunkSizeWarningLimit: 3200,
    // Skip the gzip-pass over 2.85MB of output - the size report is the
    // only consumer and pure build time.
    reportCompressedSize: false,
    assetsInlineLimit: (filePath) => (filePath.endsWith('.bin') ? false : undefined),
    // Disable rolldown for better CommonJS compatibility
    rollupOptions: {
      // server_bun modules legitimately ship in the client graph (shared
      // sim/journal code) - node:* externalization is correct there,
      // per-file warnings are noise. Any OTHER warning still prints.
      onLog(level, log, dflt) {
        if (log.code === 'MODULE_EXTERNALIZED' || String(log.message).includes('externalized for browser compatibility')) {return;}
        dflt(level, log);
      },
      output: {
        keepNames: process.env.FPS_DEPLOY !== '1',
        codeSplitting: false,
        entryFileNames: 'game.js',
        // The net worker is the only secondary chunk (codeSplitting off) -
        // a fixed 'game.js' here would collide with the entry bundle.
        chunkFileNames: 'net-worker-[hash].js',
        // weapon AO bins are content-addressed cache units: unchanged
        // bin = unchanged filename across deploys (players never re-fetch
        // it), regenerated bin = new URL. Everything else keeps the fixed
        // game.[ext] name the index/references expect.
        assetFileNames: (info) => {
          const n = (info.names && info.names[0]) || info.name || '';
          return n.endsWith('_ao.bin') ? 'assets/[name]-[hash][extname]' : 'game.[ext]';
        },
      },
    },
  },
  worker: { format: 'es' },
  experimental: {
    // Vite 8.1 bundled dev mode - rolldown serves bundled modules in dev
    // (lazy bundling, ESM output, instant HMR) instead of the ~250-request
    // per-module ESM waterfall. Boot/F5 on dev goes from ~8s of waterfall
    // to ~1s. DISABLED: the "Bundling in progress" overlay hangs on this
    // repo's plugin set (gun-sheet, map-relief, shot-saver) and never
    // reloads. Re-enable once Vite fixes the hang. Normal ESM dev mode
    // (250-request waterfall) works fine.
    bundledDev: false,
  },
  preview: {
    // tailscale funnel (jp-oooff...ts.net:10000) fronts this - vite's host
    // check 403s the tunnel origin without it
    allowedHosts: ['.tailaba354.ts.net', 'jp-oooff.tailaba354.ts.net'],
  },
  server: {
    port: 5400,
    host: '0.0.0.0',
    // tailnet reach (phone/laptop testing over tailscale) + cloudflare tunnel
    allowedHosts: ['.trycloudflare.com', '.tailaba354.ts.net'],
    cors: true,
    headers: {
      // Dev-only: opts the page into the JS Self-Profiling API
      // (new Profiler) for livesoak CPU breakdowns. Browsers that
      // don't implement it ignore the policy entirely.
      'Document-Policy': 'js-profiling',
      // crossOriginIsolated: unlocks unthrottled performance.now()
      // precision (timing attacks gate it) plus SharedArrayBuffer for
      // any future SAB net/sim ring. Safe here - all assets are
      // same-origin; nothing external needs CORP. Prod static host
      // needs the same pair before an SAB ship.
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
    hmr: {
      // Conditionally use WSS/443 only when accessing through cloudflared tunnel
      protocol: process.env.VITE_HMR_URL ? "wss" : "ws",
      host: process.env.VITE_HMR_URL, // undefined = auto-detect from page URL (works for LAN access)
      clientPort: process.env.VITE_HMR_URL ? 443 : undefined, // default follows the page's actual vite port; hardcoding 5400 cross-wired isolated e2e servers into foreign dev servers
      overlay: true, // Show error overlay
    },
    watch: {
      usePolling: true, // Enable polling for reliable HMR in WSL2/Docker
    },
    // Pre-transform the boot chain at server start so an F5's import
    // waterfall hits warm cache instead of per-module transform latency.
    warmup: {
      clientFiles: ['./src/main.ts'],
    },
    // API proxy - lets a single cloudflared tunnel carry the whole app
    // (game ws + demo clips + map assets). Only reachable on tunneled
    // origins; localhost dev still hits :8000 directly. /clips and
    // /server.json must stay UN-proxied: /clips is the client's own SPA
    // route and /server.json is a public asset (prefix-match footgun -
    // the stale /server proxy that used to live here WS-proxied it to
    // :8080 and spammed ECONNREFUSED).
    proxy: {
      '/ws': { target: 'ws://127.0.0.1:8000', ws: true },
      '/demos': 'http://127.0.0.1:8000',
      '/maps': 'http://127.0.0.1:8000',
      '/rooms': 'http://127.0.0.1:8000',
      '/status': 'http://127.0.0.1:8000',
      '/metrics': 'http://127.0.0.1:8000',
      '/client-log': 'http://127.0.0.1:8000',
      '/weaponstats.html': 'http://127.0.0.1:8000',
    },
  },
}));
