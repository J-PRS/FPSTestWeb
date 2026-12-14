import * as THREE from 'three';
import { ChildLogger } from '../core/Logger.js';
import { pendingSpawn } from '../core/compileHook.js';
import { registerDiag } from '../core/fxDiag.js';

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
  private hitches: { dt: number; at: number; gpu?: { programs: number; textures: number; geometries: number }; newProgs?: string[] }[] = [];
  private seenProgs = new Set<object>();

  get released(): boolean { return this.ready; }

  /** True while the post-veil observation window runs - the only span
   *  where per-hitch program attribution matters, so callers can skip
   *  the names-array allocation outside it. */
  get observing(): boolean { return this.ready && this.observeS < OBSERVE_SECONDS; }

  /** Post-release observation: rolling pacing budget + per-hitch GPU
   *  counters. A jump in programs/textures/geometries across the hitchy
   *  window names the stall - first-use shader compile vs texture upload
   *  vs geometry processing. Without the delta every 300ms frame reads
   *  as anonymous "render was slow". Program NAMES attribute it exactly.
   *  Identity is the program OBJECT, not the shader name: dozens of
   *  define-variants share one shaderName, so name-keying blinded the
   *  attribution entirely (first variant marked the whole family seen). */
  private observe(frameSeconds: number, gpu?: { programs: number; textures: number; geometries: number; progs?: { cacheKey?: string }[] }): void {
    const dt = Number.isFinite(frameSeconds) && frameSeconds > 0 ? frameSeconds : 0;
    if (dt <= 0 || this.observeS >= OBSERVE_SECONDS) {return;}
    // A backgrounded tab resumes with one frame spanning the whole hidden
    // span (seen: p50=770s in a live dump) - the sample is meaningless as
    // frame pacing, so it advances neither the stats nor the window clock.
    if (dt > 1) {return;}
    this.observeS += dt;
    this.worst = Math.max(this.worst, dt);
    this.p50Samples.push(dt);
    let newProgs: string[] | undefined;
    if (gpu?.progs) {
      if (!this.baselineSeeded) {
        // First post-release frame is the baseline: programs present now
        // compiled BEHIND the veil (validation sweep included). Without
        // this seeding the capture flooded with ~150 false positives and
        // drowned the genuinely-live compiles the probe hunts.
        this.baselineSeeded = true;
        for (const pr of gpu.progs) {this.seenProgs.add(pr);}
      }
      const fresh: string[] = [];
      for (const pr of gpu.progs) {if (!this.seenProgs.has(pr)) {this.seenProgs.add(pr); fresh.push(progLabel(pr.cacheKey, (pr as { name?: string }).name)); this.captureKey(pr);}}
      if (fresh.length > 0) {newProgs = fresh;}
    }
    if (dt > HITCH_FRAME_SECONDS) {this.hitches.push({ dt, at: this.observeS, gpu, newProgs });}
    if (this.observeS >= OBSERVE_SECONDS) {this.report();}
  }

  /** Forensic channel: full cache keys of post-veil compiles, read by
   *  probes via window.__postVeilProgs - the key encodes every program
   *  parameter (fog/lights/maps/vertexColors), so the family is
   *  fingerprintable instead of guessed from the label fragment. */
  private captureKey(pr: { cacheKey?: string }): void {
    try {
      const w = window as unknown as { __postVeilProgs?: { at: number; key: string }[] };
      if (!w.__postVeilProgs) {w.__postVeilProgs = [];}
      if (w.__postVeilProgs.length < 256 && pr.cacheKey) {w.__postVeilProgs.push({ at: Number(this.observeS.toFixed(2)), key: pr.cacheKey });}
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

  tick(frameSeconds: number, gpu?: { programs: number; textures: number; geometries: number; progs?: { cacheKey?: string }[] }): void {
    if (this.ready) {
      this.observe(frameSeconds, gpu);
      return;
    }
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
    const top = this.hitches.toSorted((a, b) => b.dt - a.dt).slice(0, 5)
      .map((h) => `${(h.dt * 1000).toFixed(0)}ms@${h.at.toFixed(1)}s${h.gpu ? ` p${h.gpu.programs}/t${h.gpu.textures}/g${h.gpu.geometries}` : ''}${h.newProgs?.length ? ` +${h.newProgs.length}prog[${h.newProgs.slice(0, 4).join(',')}]` : ''}`).join(' ');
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

/** Program pinning. Three.js releases a shader program when the last
 *  material using it is disposed - so every warm instance that gets
 *  disposed (beam, ribbons, explosions, bake rigs) UNDOES the warm, and
 *  the first live use pays the compile again (progdiff: big compile
 *  hitches yet zero net new programs = compile-release churn). Pinning
 *  neuters material.dispose on the warm instances: the program refcount
 *  never reaches zero, live transients can churn freely. Memory cost is
 *  a few dozen materials; render cost zero (all 500m underground). */
const pinned = new Set<unknown>();
const pinnedVariantKeys = new Set<string>();

/** Permanent field census: whether post-pin shader mutation actually
 *  happens in live matches, or a regression reopens the lazy-compile path. */
export const pinStats = { variants: 0, mutations: 0, carriers: 0 };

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

/** One immortal specimen per shader-variant key, not per material instance.
 *  The program-release guarantee only needs a single living material per
 *  distinct program; neutering EVERY material the sweep caught (the old
 *  design) made all mid-match churn immortal - measured end-to-end as
 *  GPU textures climbing +5/min through entire matches (67->131 in 12min)
 *  while programs stayed flat. Key is generous on purpose: over-pinning
 *  costs one specimen per spurious split, under-pinning only re-admits
 *  partial churn. customProgramCacheKey carries the onBeforeCompile
 *  variants (hull rims, bake rigs) that constructor+maps cannot see. */
function pinVariantKey(mat: Record<string, unknown>, carrier?: unknown): string {
  let k = `${mat.type}|${(mat.name as string) ?? ''}`;
  const vs = mat.vertexShader as string | undefined;
  if (vs) {k += `|v${vs.length}f${((mat.fragmentShader as string) ?? '').length}`;}
  const defs = mat.defines as Record<string, unknown> | undefined;
  if (defs) {k += `|d${Object.keys(defs).toSorted().join(',')}`;}
  for (const slot of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap', 'alphaMap', 'lightMap']) {
    if (mat[slot]) {k += `|${slot}`;}
  }
  // Programs also split on mesh use-flags - the same material compiles a
  // different variant on a skinned/morph carrier than on a static mesh.
  const c = carrier as { isSkinnedMesh?: boolean; morphTargetInfluences?: unknown } | undefined;
  if (c?.isSkinnedMesh) {k += '|sk';}
  if (c?.morphTargetInfluences) {k += '|mo';}
  try {
    const ck = (mat as { customProgramCacheKey?: () => string }).customProgramCacheKey?.();
    if (ck) {k += `|c${ck.length}${ck.slice(0, 40)}`;}
  } catch { /* cache key best-effort */ }
  return k;
}

function materialList(material: unknown): unknown[] {
  if (Array.isArray(material)) {return material;}
  return material ? [material] : [];
}

export function pinMaterials(root: { traverse(cb: (o: never) => void): void }, carriers?: object[]): void {
  root.traverse((o: never): void => {
    const obj = o as { material?: unknown };
    const mats = materialList(obj.material);
    let fresh = false;
    for (const m of mats) {
      const mat = m as { dispose(): void };
      const wasPinned = pinned.has(mat);
      const key = pinVariantKey(mat as unknown as Record<string, unknown>, obj);
      if (pinnedVariantKeys.has(key)) {continue;} // variant already immortal - this instance stays mortal
      pinnedVariantKeys.add(key);
      pinStats.variants += 1;
      if (wasPinned) {pinStats.mutations += 1;}
      // Disposal only needs neutering once, but the variant check must run
      // even on an already-pinned material: team/rim/bake patches mutate
      // customProgramCacheKey AFTER the first sweep, and skipping here meant
      // the mutated shader compiled lazily on its first live draw.
      if (!pinned.has(mat)) {
        pinned.add(mat);
        mat.dispose = (): void => undefined;
      }
      fresh = true;
    }
    // Carriers of never-before-seen variants - the mid-match straggler
    // precompile keys off these. Repeat reports for one material are
    // deliberate when post-spawn patches mutate its shader key.
    if (fresh && carriers) {carriers.push(obj as object); pinStats.carriers += 1;}
  });
}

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
  // shadowMap.autoUpdate is false (live ticks re-render shadows on
  // alternating frames and consume the flag) - without this the validation
  // render skips the shadow pass and depth variants never validate.
  if (renderer.shadowMap.enabled) {renderer.shadowMap.needsUpdate = true;}
  renderer.setRenderTarget(_validRT);
  try { renderer.render(scene, cam); } finally { renderer.setRenderTarget(null); }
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
export function precompileSceneHDR(renderer: THREE.WebGLRenderer, carriers: object[], scene: THREE.Scene, cam: THREE.Camera): void {
  _validRT ??= new THREE.WebGLRenderTarget(64, 64, { type: THREE.HalfFloatType });
  renderer.setRenderTarget(_validRT);
  try {
    for (const c of carriers) {
      // 3-arg compile: materials prepare only for the carrier subtree,
      // light/environment keys gather from the real scene - compiling the
      // whole scene instead revalidates every mesh per pass (measured
      // ~11ms) for zero benefit over the cache.
      try { renderer.compile(c as never, cam, scene); } catch { /* one bad carrier skips itself */ }
    }
  } finally { renderer.setRenderTarget(null); }
}
