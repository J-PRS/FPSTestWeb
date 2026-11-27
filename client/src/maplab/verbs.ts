// Verb table: one-shot sims applied cumulatively to the preview heightfield.
// Entries close over the lab state for seeds and pass-through params -
// makeVerbs threads it once. Each verb's seed derives from its log
// position, so replay is exact.

import {
  erode, talusPass, streamPower, glacierPass, smoothPass, rockPass,
  playaPass, dunesPass, terracePass, cliffPass, fanPass, floodPass,
  sinkPass, sharpenPass, foldPass, platesPass, canyonPass, snowPass,
  lakePass, pitPass, sandPass, slumpPass, ruggedPass, contrastPass,
  stretchPass, breachPass, scramblePass, type GenParams,
} from './gen.js';

/** The verb table, built against the lab state (entries read state.seed
 *  and forward the sliders into the passes). */
export function makeVerbs(state: GenParams): Record<string, (h: Float32Array, N: number, i: number) => void> {
  return {
  rock:    (h, N, i) => rockPass(h, N, { rocks: 12, radius: 36, depth: 0.18, seed: state.seed * 31 + i }),
  scree:   (h, N) => talusPass(h, N, { ...state, talus: 6, talusAngle: 0.008 }),
  streams: (h, N) => streamPower(h, N, { ...state, stream: 1.8, streamIters: 5 }),
  erode:   (h, N) => erode(h, N, { ...state, droplets: Math.max(state.droplets, 200), erodeRate: Math.max(state.erodeRate, 0.5), capacity: Math.max(state.capacity, 6) }),
  smooth:  (h, N) => smoothPass(h, N, 4),
  glacier: (h, N) => glacierPass(h, N, { ...state, glacier: 0.5 }),
  playa:   (h, N) => playaPass(h, N),
  dunes:   (h, N) => dunesPass(h, N),
  terrace: (h, N) => terracePass(h, N),
  meteor:  (h, N, i) => { // big impacts first so small ones pit their floors
    rockPass(h, N, { rocks: 2, radius: 60, depth: 0.2, seed: state.seed * 31 + i });
    rockPass(h, N, { rocks: 14, radius: 16, depth: 0.1, seed: state.seed * 37 + i + 1 });
  },
  cliff:   (h, N) => cliffPass(h, N),
  fan:     (h, N) => fanPass(h, N),
  flood:   (h, N) => floodPass(h, N),
  sink:    (h, N) => sinkPass(h, N),
  sharpen: (h, N) => sharpenPass(h, N),
  fold:    (h, N) => foldPass(h, N),
  plates:  (h, N) => platesPass(h, N),
  canyon:  (h, N) => canyonPass(h, N),
  snow:    (h, N) => snowPass(h, N),
  lake:    (h, N) => lakePass(h, N),
  pitfill: (h, N) => pitPass(h, N),
  sand:    (h, N) => sandPass(h, N),
  slump:   (h, N) => slumpPass(h, N),
  rugged:  (h, N) => ruggedPass(h, N),
  uplift:  (h, N) => { for (let i = 0; i < N * N; i += 1) { h[i] = h[i]! ** 0.7; } },
  contrast:(h, N) => contrastPass(h, N),
  stretch: (h, N) => stretchPass(h, N),
  breach:  (h, N) => breachPass(h, N),
  scramble:(h, N, i) => scramblePass(h, N, 12, state.seed * 53 + i),
  };
}

export const VERB_TIPS: Record<string, string> = {
  rock: '12 seeded impact craters - oblique lobate rims, rough floors',
  scree: 'talus slide ×12 - debris creeps to repose under cliffs',
  streams: 'stream-power ×2 - carve coherent river valleys on the drainage net',
  erode: '50k droplet hydraulic erosion - gullies and sediment fans',
  smooth: 'diffusion ×4 - softens ridges, kills the noise carpet',
  glacier: 'polish U-troughs along the high-flow drainage spine',
  playa: 'fill shallow basins to spill level - flat lakebeds where water ponds',
  dunes: 'aeolian drift - sand creeps downwind, ridges pile on the lee',
  terrace: 'quantize heights into jittered steps - farmland/badlands benches',
  meteor: '16 seeded impacts, big ones first - ancient pitted surface',
  cliff: 'steepen what is already steep - carved escarpments, flats untouched',
  fan: 'alluvial fans - sediment cones at slope breaks / valley mouths',
  flood: 'clamp everything below water level - flat seabed + coastline',
  sink: 'karst dissolve - seeded rimless sinkholes',
  sharpen: 'unsharp mask on crests - restores eroded ridgelines',
  fold: 'parallel bent ridges along an axis - folded strata',
  plates: 'voronoi plates with per-plate offsets - tectonic steps',
  canyon: 'noise-steered wandering channel - meandering river canyon',
  snow: 'deposit on high + gentle - cornices on ridges, bare cliffs',
  lake: 'fill closed basins to spill - real lakes, playa complement',
  pitfill: 'fill NARROW sealed pits only - borehole cleanup, canyons kept',
  sand: 'uniform grain rain settling to repose - bowls bank up, crests stay thin',
  slump: 'collapse steep cells - hillside lobes, flats untouched',
  rugged: 'amplify mid-frequency bumps - rocky texture, same shape',
  uplift: 'gamma-raise the field - mids and highs get taller',
  contrast: 'sigmoid around the median - canyonize: lows drop, highs lift',
  stretch: 'renormalize to full 0-1 - restores export range after verbs',
  breach: 'cut one outlet channel per closed basin - flow restructure',
  scramble: 'phase-scramble the spectrum - same vitals, shuffled identity (A/B: toggle in verb log)',
  undo: 'pop the last verb off the replay log',
  clear: 'empty the verb log - back to the raw pipeline',
};

/** The verb runtime: replay pipeline, action log, undo/redo, verb cache.
 *  Deps destructure to the same names the code used at module level in
 *  maplab - zero-rename extraction for the file-length cap. */
export interface VerbRuntimeDeps {
  state: GenParams & { verbs: string[]; map: string };
  save: () => void;
  schedule: () => void;
  paintRail: () => void;
}

export function createVerbRuntime(deps: VerbRuntimeDeps): {
  applyVerbs: (h: Float32Array, N: number) => void;
  renderVerbLog: () => void;
  addVerb: (op: string) => void;
  setVerbLogHost: (host: HTMLElement) => void;
  clearRedo: () => void;
} {
  const { state, save, schedule, paintRail } = deps;
  const VERBS = makeVerbs(state);

  const lastVerbStats: { entry: string; pct: number; cells: number; ms: number }[] = [];
  const verbLogEl = document.createElement('div');
  verbLogEl.style.cssText = 'font:10px monospace;color:#9ab;margin-top:2px;line-height:1.35;white-space:pre-wrap;overflow:hidden;';
  let verbLogHost: HTMLElement | null = null;

  // Per-entry post-op snapshots: the replay log re-runs every prior verb
  // on each click - cache i's output so only NEW entries actually compute.
  const verbCache: ({ h: Float32Array; pct: number; cells: number; ms: number } | null)[] = [];

  let baseSig = '';
  function applyVerbs(h: Float32Array, N: number): void {
    lastVerbStats.length = 0;
    // Snapshots belong to a base field - params/seed/map change makes them
    // stale (this was why 🎲 params looked dead until F5). Checksum the
    // field itself so any base difference invalidates, cheaply.
    let sig = 0;
    for (let i2 = 0; i2 < N * N; i2 += 997) {sig += h[i2]! * (i2 % 31 + 1);}
    const sigStr = `${state.map}:${sig.toFixed(3)}`;
    if (sigStr !== baseSig) { baseSig = sigStr; verbCache.length = 0; redoStack.length = 0; }
    if (verbCache.length > state.verbs.length) {verbCache.length = state.verbs.length;} // undo/clear truncates
    // start = first missing snapshot, NOT length - a mid-log hole (disabled
    // or edited entry) means everything past it recomputes, never crashes.
    let start = 0;
    while (start < state.verbs.length && verbCache[start]) {start += 1;}
    if (start > 0) {h.set(verbCache[start - 1]!.h);}
    state.verbs.forEach((entry, i) => {
      if (i < start) {const c = verbCache[i]!; lastVerbStats.push({ entry, pct: c.pct, cells: c.cells, ms: c.ms }); return;}
      // Disabled entries MUST still snapshot - a hole at i leaves the tail
      // cache entry valid and its stale field (op included) restores whole.
      if (entry.startsWith('!')) {
        lastVerbStats.push({ entry, pct: 0, cells: 0, ms: 0 });
        verbCache[i] = { h: h.slice(), pct: 0, cells: 0, ms: 0 };
        return;
      }
      // 'op@cx,cz' = brush stroke: run the pass, keep it only inside the
      // circle, revert everywhere else. Trailing '*k' = strength - after
      // the pass, blend h toward src by k (works for any verb).
      const src = h.slice();
      const t0 = performance.now();
      const m = entry.match(/^(\w+)(?:@(\d+),(\d+))?(?:\*([\d.]+))?$/);
      if (!m) {return;}
      const k = m[4] === undefined ? 1 : Number(m[4]);
      if (k === 0) {lastVerbStats.push({ entry, pct: 0, cells: 0, ms: 0 }); verbCache[i] = { h: h.slice(), pct: 0, cells: 0, ms: 0 }; return;} // *0 = no-op, don't pay for the pass
      VERBS[m[1]!]?.(h, N, i);
      if (m[2] !== undefined) {
        const cx = Number(m[2]), cz = Number(m[3]), r = 40;
        for (let z = 0; z < N; z += 1) {
          for (let x = 0; x < N; x += 1) {
            const dx = x - cx, dz = z - cz;
            if (dx * dx + dz * dz > r * r) { h[z * N + x] = src[z * N + x]!; }
          }
        }
      }
      if (k !== 1) {for (let i2 = 0; i2 < N * N; i2 += 1) {h[i2] = src[i2]! + (h[i2]! - src[i2]!) * k;}}
      // Two reads: touched% = share of cells that moved at all, avgΔ% =
      // mean |Δ| - a shallow-but-wide pass and a deep-but-narrow one
      // separate cleanly.
      let touched = 0, delta = 0;
      for (let i2 = 0; i2 < N * N; i2 += 1) {
        const d = Math.abs(h[i2]! - src[i2]!);
        if (d > 0) {touched += 1; delta += d;}
      }
      const st = { entry, cells: touched / (N * N) * 100, avg: delta / (N * N) * 100 };
      lastVerbStats.push({ entry: st.entry, pct: st.avg, cells: st.cells, ms: performance.now() - t0 });
      verbCache[i] = { h: h.slice(), pct: st.avg, cells: st.cells, ms: performance.now() - t0 };
    });
    renderVerbLog(); // stats land here, not just on the next paintRail
  }

  /** Action log under the verb rows - rendered inside paintRail so the
   *  element isn't orphaned when the rail rebuilds. */
  function renderVerbLog(): void {
    if (verbLogHost && verbLogEl.parentElement !== verbLogHost) {verbLogHost.append(verbLogEl);}
    // Rows with a strength input per entry - editing writes `op*k` back
    // into the log and replays, so any past action can be dialed down/up.
    verbLogEl.replaceChildren();
    lastVerbStats.forEach((s, i) => {
      const row = document.createElement('div');
      const off = s.entry.startsWith('!');
      const k = s.entry.match(/\*([\d.]+)$/);
      const span = document.createElement('span');
      const shown = s.entry.replace(/^!/, '').replace(/\*[\d.]+$/, '');
      span.textContent = `${String(i + 1).padStart(2)} ${shown.padEnd(11)} ${String(s.cells.toFixed(0)).padStart(3)}% Δ${s.pct.toFixed(2).padStart(5)}% ${s.ms.toFixed(0).padStart(4)}ms`;
      span.style.cssText = `cursor:pointer;${off ? 'opacity:.35;text-decoration:line-through;' : ''}`;
      span.title = 'click to disable/enable';
      span.addEventListener('click', (): void => {
        state.verbs[i] = off ? s.entry.slice(1) : `!${s.entry}`;
        verbCache.length = i; // entry edit - snapshots i..end are stale
        save(); schedule(); paintRail();
      });
      const inp = document.createElement('input');
      inp.type = 'number'; inp.min = '0'; inp.max = '2'; inp.step = '0.05';
      inp.value = k ? k[1]! : '1';
      inp.style.cssText = 'width:38px;margin-left:4px;background:#14202e;color:#9cf;border:1px solid #2a3a4a;font:inherit;padding:0 2px;';
      inp.addEventListener('change', (): void => {
        const base = s.entry.replace(/\*[\d.]+$/, '');
        state.verbs[i] = inp.value === '1' ? base : `${base}*${inp.value}`;
        verbCache.length = i; // same-length edit - snapshots i..end are stale
        save(); schedule();
      });
      row.append(span, inp);
      verbLogEl.append(row);
    });
  }
  function addVerb(op: string): void {
    state.verbs.push(op); redoStack.length = 0; save(); schedule();
  }

  // Redo stack - undo keeps the popped entry + its post-snapshot so
  // Ctrl+Shift+Z restores the exact field with zero recompute. Any NEW
  // verb invalidates the tail.
  const redoStack: { entry: string; h: Float32Array }[] = [];
  addEventListener('keydown', (e: KeyboardEvent): void => {
    if (e.ctrlKey && e.code === 'KeyZ' && state.verbs.length > 0) {
      e.preventDefault();
      if (e.shiftKey) {
        const r = redoStack.pop();
        if (r) {state.verbs.push(r.entry); verbCache[state.verbs.length - 1] = { h: r.h, pct: 0, cells: 0, ms: 0 };}
      } else {
        const entry = state.verbs.pop()!;
        const snap = verbCache[state.verbs.length]?.h;
        if (snap) {redoStack.push({ entry, h: snap });}
        verbCache.length = state.verbs.length;
      }
      save(); schedule(); paintRail();
    }
  });

  return {
    applyVerbs,
    renderVerbLog,
    addVerb,
    setVerbLogHost: (host: HTMLElement): void => { verbLogHost = host; },
    clearRedo: (): void => { redoStack.length = 0; },
  };
}
