import * as THREE from 'three';
import { ChildLogger } from '../core/Logger.js';
import { pendingSpawn, recentBirths } from '../core/compileHook.js';
import { pinMaterials, pinPrograms, pinStats } from '../core/materialPin.js';
import { registerDiag } from '../core/fxDiag.js';
import { lastUpdateVfxMs, vfxSpikes, vfxStats } from '../effects/vfxRuntime.js';
import { noteCompileKeys, warmProgramFirstUse } from '../core/compilePipeline.js';
import { gpuMs } from '../core/gpuTimer.js';
import { recentLoafSummary } from '../networking/loafDiag.js';

const STABLE_FRAME_SECONDS = 0.035;
const WINDOW_SIZE = 30;
const REQUIRED_STABLE = 18; // 60% of the window
// Wall-clock cap, NOT a frame count - a stalled frame (a 40s sync shader
// compile lands in one rAF) stretches frame budgets arbitrarily, which is
// how the veil could outlive the actual hitch.
const MAX_WARMUP_SECONDS = 4;
// Post-veil observation window: the warmup can release during a quiet
// stretch and the first real frames after are exactly where deferred
// compiles/loads land - watch pacing past the drop and report, rather
// than trusting the release window itself was representative.
const OBSERVE_SECONDS = 10;
const HITCH_FRAME_SECONDS = 0.05;

const logger = new ChildLogger('BootWarmup');

function spikePart(info: Record<string, unknown> | undefined): string {
  if (!info) {return '';}
  const pick = (k: string): number => typeof info[k] === 'number' ? Math.round(info[k] as number) : 0;
  return ` total${pick('total')}/sim${pick('sim')}/build${pick('build')}${info.buildWhat ? `:${String(info.buildWhat).slice(0, 24)}` : ''}/book${pick('book')}/q${pick('queue')}`;
}

function fxSnapshot(): string {
  const st = vfxStats();
  const now = performance.now();
  const spike = vfxSpikes.toReversed().find((s): boolean => typeof s.t === 'number' && now - (s.t as number) < 300);
  return `gpu${gpuMs().toFixed(0)}/${Math.round(lastUpdateVfxMs)}ms/${st.systems}sys/${st.particles}p/trk${st.tracked}/tr${st.trails}/pl${st.pooled}/qd${st.warmDrained}${spikePart(spike)}`;
}

function heapNowMb(): number | undefined {
  const mem = (performance as unknown as { memory?: { usedJSHeapSize?: number } }).memory;
  return typeof mem?.usedJSHeapSize === 'number' ? mem.usedJSHeapSize / 1_048_576 : undefined;
}

function netSnapshot(net: { drainMs100?: number; drainMs1s?: number; drainTypes?: string } | undefined): string | undefined {
  if (!net || (net.drainMs100 ?? 0) < 2) {return undefined;}
  return `dr100:${Math.round(net.drainMs100 ?? 0)}/1s:${Math.round(net.drainMs1s ?? 0)}/${net.drainTypes ?? '-'}`;
}

function phaseSnapshot(phases: Record<string, number> | undefined, frameMs: number): string | undefined {
  if (!phases) {return undefined;}
  // phases are the prior callback (the one whose execution is inside this
  // rAF interval). js is that callback's total span; the remaining gap is
  // browser scheduling/compositor/GPU time outside game JS.
  const js = typeof phases['c:frame'] === 'number' ? phases['c:frame'] : Object.entries(phases)
    .filter(([k]): boolean => k.startsWith('c:') && k !== 'c:frame')
    .reduce((a, [, v]): number => a + v, 0);
  const parts = Object.entries(phases)
    .filter(([k, v]): boolean => k.startsWith('c:') && k !== 'c:frame' && v >= 3)
    .toSorted((a, b): number => b[1] - a[1])
    .slice(0, 5)
    .map(([k, v]): string => `${k.slice(2)}${v.toFixed(0)}`);
  return `js${js.toFixed(0)}/gap${Math.max(0, frameMs - js).toFixed(0)}${parts.length > 0 ? `/${parts.join('/')}` : ''}`;
}

/** Heavy work still in flight that the veil must hide (GLB retarget
 *  bake ~7s on main thread). Callers ++ at start, -- at settle;
 *  the veil can't drop while it's nonzero - a "stable" frame window
 *  between two sync blocks isn't stability. */
export const pendingHeavy = { n: 0 };

/** The warm-compile pipeline is KNOWN-future work: it only enters
 *  pendingHeavy once the compile actually starts, but the validation
 *  storm it will run is certain from the first tick. Without this the
 *  veil could drop in a quiet gap before the pipeline fired and the
 *  +30-program validation bursts landed in the player's first seconds
 *  (post-veil hitch telemetry: 614ms/525ms compile storms). Kept
 *  separate from pendingHeavy because gameWarm's drain gate keys on
 *  pendingHeavy hitting zero - folding this into it would deadlock. */
export const pendingWarm = { n: 0 };

/** cacheKey's first token is the shaderID (MeshStandardMaterial etc),
 *  its last the material's customProgramCacheKey - quarks/ribbon/trail
 *  families all set one, so the pair names the compiling family. */
function progLabel(cacheKey: string | undefined, name?: string): string {
  if (!cacheKey) {return '?';}
  const first = cacheKey.slice(0, cacheKey.indexOf(','));
  const last = cacheKey.slice(cacheKey.lastIndexOf(',') + 1);
  // Long tail: the 37-char truncation made every onBeforeCompile family
  // indistinguishable - rim/hull/ghost/team variants all read as one
  // 'physical:onBefor' storm. 120 chars keeps the discriminative middle
  // (patch markers land early in the custom key).
  const tail = last.length < 120 ? last : `${last.slice(0, 117)  }~`;
  // Anonymous keys (onBeforeCompile source or empty) attribute nothing -
  // the program's material name is the only family signal they carry.
  const anon = tail.startsWith('onBeforeCompile') || tail.length < 3;
  return `${anon && name ? name : first}:${tail}`;
}

export class BootWarmup {
  private window: number[] = [];
  private progCounts: number[] = [];
  private elapsed = 0;
  private ready = false;
  private wasPending = false;
  private resolvers: (() => void)[] = [];
  // Post-release observation state - null until released, then a rolling
  // budget of remaining seconds + anomaly counters for the summary.
  private observeS = 0;
  private baselineSeeded = false;
  private worst = 0;
  private p50Samples: number[] = [];
  private hitches: { dt: number; at: number; gpu?: { programs: number; textures: number; geometries: number }; heap?: string; newProgs?: string[]; born?: string; fx?: string; phases?: string; net?: string; loaf?: string }[] = [];
  private seenProgs = new Set<object>();
  private prevGpu: { programs: number; textures: number; geometries: number } | null = null;
  private prevHeapMb: number | null = null;
  private sessionVeilSeen = false;
  private liveObservation = false;

  get released(): boolean { return this.ready; }

  /** True while the post-veil observation window runs - the only span
   *  where per-hitch program attribution matters, so callers can skip
   *  the names-array allocation outside it. */
  get observing(): boolean { return (this.ready || this.liveObservation) && this.observeS < OBSERVE_SECONDS; }

  /** Post-release observation: rolling pacing budget + per-hitch GPU
   *  counters. A jump in programs/textures/geometries across the hitchy
   *  window names the stall - first-use shader compile vs texture upload
   *  vs geometry processing. Without the delta every 300ms frame reads
   *  as anonymous "render was slow". Program NAMES attribute it exactly.
   *  Identity is the program OBJECT, not the shader name: dozens of
   *  define-variants share one shaderName, so name-keying blinded the
   *  attribution entirely (first variant marked the whole family seen). */
  private scanPrograms(progs: { cacheKey?: string }[]): string[] | undefined {
    if (!this.baselineSeeded) {
      // First post-release frame is the baseline: programs present now
      // compiled BEHIND the veil (validation sweep included). Without
      // this seeding the capture flooded with ~150 false positives and
      // drowned the genuinely-live compiles the probe hunts.
      this.baselineSeeded = true;
      for (const pr of progs) {this.seenProgs.add(pr);}
    }
    const fresh: string[] = [];
    for (const pr of progs) {
      if (this.seenProgs.has(pr)) {continue;}
      this.seenProgs.add(pr);
      fresh.push(progLabel(pr.cacheKey, (pr as { name?: string }).name));
      this.captureKey(pr);
    }
    return fresh.length > 0 ? fresh : undefined;
  }

  private heapSnapshot(): string | undefined {
    const heapMb = heapNowMb();
    if (heapMb === undefined) {return undefined;}
    const delta = this.prevHeapMb === null ? 0 : heapMb - this.prevHeapMb;
    this.prevHeapMb = heapMb;
    return `${heapMb.toFixed(0)}${delta >= 0 ? '+' : ''}${delta.toFixed(1)}mb`;
  }

  private observe(frameSeconds: number, gpu?: { programs: number; textures: number; geometries: number; progs?: { cacheKey?: string }[] }, phases?: Record<string, number>, net?: { drainMs100?: number; drainMs1s?: number; drainTypes?: string }): void {
    const dt = Number.isFinite(frameSeconds) && frameSeconds > 0 ? frameSeconds : 0;
    if (dt <= 0 || this.observeS >= OBSERVE_SECONDS) {return;}
    // A backgrounded tab resumes with one frame spanning the whole hidden
    // span (seen: p50=770s in a live dump) - the sample is meaningless as
    // frame pacing, so it advances neither the stats nor the window clock.
    if (dt > 1) {return;}
    this.observeS += dt;
    this.worst = Math.max(this.worst, dt);
    this.p50Samples.push(dt);
    const newProgs = gpu?.progs ? this.scanPrograms(gpu.progs) : undefined;
    const gpuDelta = gpu && this.prevGpu ? {
      programs: gpu.programs - this.prevGpu.programs,
      textures: gpu.textures - this.prevGpu.textures,
      geometries: gpu.geometries - this.prevGpu.geometries,
    } : undefined;
    if (gpu) {this.prevGpu = { programs: gpu.programs, textures: gpu.textures, geometries: gpu.geometries };}
    const heap = this.heapSnapshot();
    // Birth attribution must not depend on a fresh program: the remaining
    // post-warm hitches are exactly the no-new-program cases (first-draw
    // validation, geometry upload, rig clone/build), so object births are
    // the only forensic signal they carry.
    // Births use the hitch window itself, not a flat 1.5s catch-all: join
    // bursts otherwise attribute the same constructor storm to every hitch
    // and hide which frame actually paid it.
    const forensicMs = Math.min(dt * 1000 + 10, this.observeS * 1000 + 10);
    if (dt > HITCH_FRAME_SECONDS) {this.hitches.push({ dt, at: this.observeS, gpu: gpuDelta, heap, newProgs, born: recentBirths(forensicMs), fx: fxSnapshot(), phases: phaseSnapshot(phases, dt * 1000), net: netSnapshot(net), loaf: recentLoafSummary(forensicMs) });}
    if (this.observeS >= OBSERVE_SECONDS) {this.report();}
  }

  /** Forensic channel: full cache keys of post-veil compiles, read by
   *  probes via window.__postVeilProgs - the key encodes every program
   *  parameter (fog/lights/maps/vertexColors), so the family is
   *  fingerprintable instead of guessed from the label fragment. */
  private captureKey(pr: { cacheKey?: string; type?: string; name?: string }): void {
    try {
      const w = window as unknown as { __postVeilProgs?: { at: number; t?: number; key: string; type?: string; name?: string }[] };
      if (!w.__postVeilProgs) {w.__postVeilProgs = [];}
      if (w.__postVeilProgs.length < 256 && pr.cacheKey) {w.__postVeilProgs.push({ at: Number(this.observeS.toFixed(2)), t: performance.now() / 1000, key: pr.cacheKey, type: pr.type, name: pr.name });}
    } catch { /* forensic only */ }
  }

  /** True while boot pipeline work means the veil must hold: heavy loads
   *  pending, the breath right after they clear, or shader programs still
   *  being added to the renderer (content still arriving/compiling - a
   *  stable frame window measured between join waves is not stability).
   *  Both paths reset the rolling windows so release needs a fresh
   *  stable-and-quiescent window, not the calm before the next block. */
  private holdForPipeline(): boolean {
    const MAX_HEAVY_WAIT = 20;
    if (pendingHeavy.n + pendingWarm.n + pendingSpawn.n > 0 && this.elapsed < MAX_HEAVY_WAIT) {
      // The instant pending clears the veil must NOT drop on a window
      // full of between-block frames - reset so release needs a fresh
      // stable window AFTER the tail work (setTimeout bakes, clone
      // refills) has run, not during the breath between blocks.
      this.wasPending = true;
      return true;
    }
    if (this.wasPending) { this.wasPending = false; this.window.length = 0; this.progCounts.length = 0; return true; }
    if (this.progCounts.length >= WINDOW_SIZE && this.progCounts[this.progCounts.length - 1] !== this.progCounts[0]) {
      this.window.length = 0;
      this.progCounts.length = 0;
      if (this.elapsed < MAX_WARMUP_SECONDS * 4) {return true;}
    }
    return false;
  }

  private observeVisible(frameSeconds: number, gpu?: { programs: number; textures: number; geometries: number; progs?: { cacheKey?: string }[] }, phases?: Record<string, number>, net?: { drainMs100?: number; drainMs1s?: number; drainTypes?: string }, sessionVeiled = false): void {
    if (sessionVeiled) {this.sessionVeilSeen = true; return;}
    // Boot stability often releases seconds before the player-visible
    // session veil drops; online boots can also drop that veil before boot
    // warmup's offline gate releases. Either way the visible clock starts
    // only once the session veil is gone.
    if (this.ready || this.sessionVeilSeen) {this.liveObservation = true; this.observe(frameSeconds, gpu, phases, net);}
  }

  tick(frameSeconds: number, gpu?: { programs: number; textures: number; geometries: number; progs?: { cacheKey?: string }[] }, phases?: Record<string, number>, net?: { drainMs100?: number; drainMs1s?: number; drainTypes?: string }, sessionVeiled = false): void {
    this.observeVisible(frameSeconds, gpu, phases, net, sessionVeiled);
    if (this.ready) {return;}
    const dt = Number.isFinite(frameSeconds) && frameSeconds > 0 ? frameSeconds : 0;
    this.elapsed += dt;
    const stable = dt > 0 && dt < STABLE_FRAME_SECONDS ? 1 : 0;
    this.window.push(stable);
    if (this.window.length > WINDOW_SIZE) {this.window.shift();}
    if (gpu) {
      this.progCounts.push(gpu.programs);
      if (this.progCounts.length > WINDOW_SIZE) {this.progCounts.shift();}
    }
    const stableCount = this.window.reduce((a, b) => a + b, 0);
    if (this.window.length < WINDOW_SIZE) {return;} // wait for full window
    // Max cap holds while heavy loads pend - the veil stays up for the
    // retarget bake rather than dropping into a 7s first-input freeze.
    // Hard ceiling: a wedged loader can't hold the veil hostage forever.
    if (this.holdForPipeline()) {return;}
    if (stableCount < REQUIRED_STABLE && this.elapsed < MAX_WARMUP_SECONDS) {return;}
    this.release();
  }

  private capTimer: ReturnType<typeof setTimeout> | null = null;

  /** Synchronous last-moment validation hook, run inside release()
   *  before the flag flips: the final whole-scene sweep so nothing
   *  present at veil-drop compiles on a later first-look. */
  releaseHook: (() => void) | null = null;

  private release(): void {
    if (this.ready) {return;}
    try { this.releaseHook?.(); } catch { /* hook is best-effort */ }
    this.ready = true;
    if (this.capTimer) { clearTimeout(this.capTimer); this.capTimer = null; }
    this.observeS = 0;
    performance.mark('load:veilReleased');
    const {resolvers} = this;
    this.resolvers = [];
    for (const resolve of resolvers) {resolve();}
  }

  /** Post-veil summary: worst frame, p50/p95, and every >50ms hitch in
   *  the first OBSERVE_SECONDS after release - the anomalies a too-early
   *  veil drop would have hidden. */
  private report(): void {
    const sorted = [...this.p50Samples].toSorted((a, b) => a - b);
    const p = (q: number): number => (sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0) * 1000;
    const signed = (n: number): string => (n >= 0 ? `+${n}` : `${n}`);
    const top = this.hitches.toSorted((a, b) => b.dt - a.dt).slice(0, 5)
      .map((h) => `${(h.dt * 1000).toFixed(0)}ms@${h.at.toFixed(1)}s${h.gpu ? ` p${signed(h.gpu.programs)}/t${signed(h.gpu.textures)}/g${signed(h.gpu.geometries)}` : ''}${h.heap ? ` heap=${h.heap}` : ''}${h.fx ? ` fx=${h.fx}` : ''}${h.phases ? ` ph=${h.phases}` : ''}${h.net ? ` net=${h.net}` : ''}${h.loaf ? ` loaf=${h.loaf}` : ''}${h.newProgs?.length ? ` +${h.newProgs.length}prog[${h.newProgs.slice(0, 4).join(',')}]` : ''}${h.born ? ` born=${h.born}` : ''}`).join(' ');
    const n = this.hitches.length;
    const line = `post-veil ${OBSERVE_SECONDS}s pacing: p50=${p(0.5).toFixed(1)}ms p95=${p(0.95).toFixed(1)}ms worst=${(this.worst * 1000).toFixed(1)}ms hitches=${n}${n > 0 ? ` top=${top}` : ''}`;
    if (n === 0) {logger.info(line);} else {logger.warn(line);}
  }

  whenStable(): Promise<void> {
    if (this.ready) {return Promise.resolve();}
    // Frozen-tab backstop: ticks are rAF-paced, so a hidden/occluded tab
    // never fills the frame window and even the elapsed cap can't fire -
    // boot would hang until focus. Frame pacing is moot when nothing
    // paints, so cap the wait on wall clock instead. The pending-heavy
    // hold still applies (a bake in flight is real work, not pacing);
    // 20s wall mirrors MAX_HEAVY_WAIT's ceiling for a wedged loader.
    if (!this.capTimer) {
      const armedAt = Date.now();
      const cap = (): void => {
        if (this.ready) {return;}
        if (pendingHeavy.n + pendingWarm.n + pendingSpawn.n > 0 && Date.now() - armedAt < 20_000) {
          this.capTimer = setTimeout(cap, 2000);
          return;
        }
        this.capTimer = null;
        this.release();
      };
      this.capTimer = setTimeout(cap, (MAX_WARMUP_SECONDS + 1) * 1000);
    }
    return new Promise((resolve): void => {this.resolvers.push(resolve);});
  }
}

type CompileKeyRow = { t?: number; at?: number; key: string };

/** Diff compile-pipeline keys against post-veil first-seen programs.
 *  A post-veil key absent from the pipeline log was never covered; a key
 *  present there but first-seen again later is compile-release churn. */
export function compileKeyDiagnostics(): Record<string, unknown> {
  if (typeof window === 'undefined') {return {};}
  const w = window as unknown as { __compileKeys?: CompileKeyRow[]; __postVeilProgs?: CompileKeyRow[]; __renderCompileKeys?: CompileKeyRow[] };
  const compiled = new Set((w.__compileKeys ?? []).map((row): string => row.key));
  // Dedupe by key across the boot post-veil window and the permanent
  // render-stall ring; counts classify distinct shader variants, not hits.
  const stallRows = new Map<string, CompileKeyRow>();
  for (const row of [...(w.__postVeilProgs ?? []), ...(w.__renderCompileKeys ?? [])]) {
    if (!stallRows.has(row.key)) {stallRows.set(row.key, row);}
  }
  let uncovered = 0;
  let recompiled = 0;
  const uncoveredLabels: string[] = [];
  const recompiledLabels: string[] = [];
  for (const row of stallRows.values()) {
    const label = `${row.at ?? row.t ?? '?'}s ${progLabel(row.key)}`;
    if (compiled.has(row.key)) {
      recompiled += 1;
      if (recompiledLabels.length < 3) {recompiledLabels.push(label);}
    } else {
      uncovered += 1;
      if (uncoveredLabels.length < 3) {uncoveredLabels.push(label);}
    }
  }
  return {
    compileKeyLog: compiled.size,
    postVeilKeyLog: stallRows.size,
    postVeilUncovered: uncovered,
    postVeilRecompiled: recompiled,
    ...(uncoveredLabels.length > 0 ? { postVeilUncovered0: uncoveredLabels.join(' | ') } : {}),
    ...(recompiledLabels.length > 0 ? { postVeilRecompiled0: recompiledLabels.join(' | ') } : {}),
  };
}

registerDiag('warmup', (): Record<string, unknown> => ({
  pinVariants: pinStats.variants,
  pinMutations: pinStats.mutations,
  pinCarriers: pinStats.carriers,
  ...compileKeyDiagnostics(),
}));

export { pinMaterials, pinPrograms, pinStats };

let _validRT: THREE.WebGLRenderTarget | null = null;
/** Validation renders must target an HDR buffer, not the screen: three.js
 *  keys programs on toneMapping+outputEncoding only when rendering to the
 *  null target, and the live pipeline renders through the composer's
 *  HalfFloat target - direct-to-screen validation compiled variants the
 *  game never uses while the gameplay variants still hitched post-veil. */
const _texInited = new WeakSet<THREE.Texture>();

/** First-use texture uploads stall the frame exactly like first-use
 *  compiles - the post-veil hitch telemetry shows texture counts
 *  climbing across non-compile hitches (t60->t70). Upload every
 *  texture reachable from the scene once, behind the veil. */
export function initSceneTextures(renderer: THREE.WebGLRenderer, scene: THREE.Scene): void {
  scene.traverse((o): void => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) {return;}
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of mats) {
      const rec = m as unknown as Record<string, unknown>;
      for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap', 'alphaMap', 'lightMap']) {
        const t = rec[k] as THREE.Texture | undefined;
        if (t?.isTexture && !_texInited.has(t)) {
          _texInited.add(t);
          try { renderer.initTexture(t); } catch { /* upload stays lazy */ }
        }
      }
    }
  });
}

export function renderValidation(renderer: THREE.WebGLRenderer, scene: THREE.Scene, cam: THREE.Camera): void {
  _validRT ??= new THREE.WebGLRenderTarget(64, 64, { type: THREE.HalfFloatType });
  initSceneTextures(renderer, scene);
  const before = new Set(renderer.info.programs ?? []);
  // shadowMap.autoUpdate is false (live ticks re-render shadows on
  // alternating frames and consume the flag) - without this the validation
  // render skips the shadow pass and depth variants never validate.
  if (renderer.shadowMap.enabled) {renderer.shadowMap.needsUpdate = true;}
  renderer.setRenderTarget(_validRT);
  try { renderer.render(scene, cam); } finally { renderer.setRenderTarget(null); }
  pinPrograms(renderer.info?.programs ?? []);
  // Validation compiles synchronously, outside compileParallel. Count its
  // fresh keys too or every successfully warmed validation-only variant is
  // misclassified as an uncovered post-veil compile later.
  noteCompileKeys((renderer.info.programs ?? []).filter((p): boolean => !before.has(p)));
  // (A canvas-output validation pass was tried for srgb-output keys and
  // reverted: even scissored it costs the full scene's draw submission -
  // measured +0.6s veil - while the post-veil hitch telemetry stayed
  // flat. The srgb family compiles in the overlay pass which this scene
  // render doesn't reproduce anyway.)
}

/** Mid-match straggler precompile: renderer.compile() reads the BOUND
 *  render target for the program key's toneMapping/outputColorSpace, so
 *  binding the HDR validation target first produces exactly the variants
 *  the composer pipeline draws - compile() against the null target would
 *  warm screen variants the game never uses (the same trap as the
 *  reverted canvas-validation pass). Compilation issues through
 *  KHR_parallel_shader_compile where present, so the driver threads pay
 *  the bulk before first draw instead of blocking inside it. Cache hits
 *  make already-compiled materials near-free; the cost is the traversal
 *  plus per-material cache lookups, so callers rate-limit. */
export function precompileSceneHDR(renderer: THREE.WebGLRenderer, carriers: object[], scene: THREE.Scene, cam: THREE.Camera, canvasKeys = false): void {
  _validRT ??= new THREE.WebGLRenderTarget(64, 64, { type: THREE.HalfFloatType });
  const before = new Set(renderer.info.programs ?? []);
  const compileCarriers = (): void => {
    for (const c of carriers) {
      // 3-arg compile: materials prepare only for the carrier subtree,
      // light/environment keys gather from the real scene - compiling the
      // whole scene instead revalidates every mesh per pass (measured
      // ~11ms) for zero benefit over the cache.
      try { renderer.compile(c as never, cam, scene); } catch { /* one bad carrier skips itself */ }
    }
  };
  renderer.setRenderTarget(_validRT);
  try { compileCarriers(); } finally { renderer.setRenderTarget(null); }
  // The viewmodel overlay bypasses the composer, so its live keyspace is
  // the canvas output too. Main-scene callers stay HDR-only on purpose.
  if (canvasKeys) {compileCarriers();}
  pinPrograms(renderer.info?.programs ?? []);
  const fresh = (renderer.info.programs ?? []).filter((p): boolean => !before.has(p));
  // compile() only links. The expensive ACTIVE_UNIFORMS/attributes first-use
  // queries otherwise still land on the first live draw with no new-program
  // delta, which is exactly why post-veil p+0 hitches were opaque.
  noteCompileKeys(fresh);
  if (fresh.length > 0) {
    // compile() only ISSUES links. Without holding the veil for the
    // first-use introspection worker, the driver completion queries that
    // make pre-compiled programs usable still land in the first visible
    // seconds as p+0 hitches - exactly the cost the veil exists to hide.
    // waitForProgramLinks has a hard 5s deadline, so a wedged driver can't
    // hold boot hostage.
    pendingWarm.n += 1;
    void (async (): Promise<void> => {
      try { await warmProgramFirstUse(fresh); }
      finally { pendingWarm.n = Math.max(0, pendingWarm.n - 1); }
    })();
  }
}
