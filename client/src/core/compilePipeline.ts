import * as THREE from 'three';
import { Logger } from './Logger.js';
import { recentBirths } from './compileHook.js';
import { pinMaterials, pinPrograms } from './materialPin.js';

export interface CompilePipeline {
  warmup: () => void;
  compileParallel: (obj: THREE.Object3D, targetScene?: THREE.Object3D) => Promise<void>;
}

function compileBothKeyspaces(renderer: THREE.WebGLRenderer, obj: THREE.Object3D, camera: THREE.Camera, targetScene: THREE.Object3D | undefined, compileRT: THREE.WebGLRenderTarget): boolean {
  renderer.setRenderTarget(compileRT);
  try {
    renderer.compile(obj, camera, targetScene as never);
  } catch { renderer.setRenderTarget(null); return false; }
  renderer.setRenderTarget(null);
  // The unbound pass covers direct-to-canvas srgb+toneMapped keys. Those
  // variants are unreachable while the composer owns the frame (the
  // viewmodel now rides the composer buffer too), so compiling them there
  // doubles the join shader storm for content that never draws.
  const dump = (window as unknown as { __renderDump?: () => { composerOn?: boolean } }).__renderDump?.();
  if (dump?.composerOn === true) {return true;}
  try {
    renderer.compile(obj, camera, targetScene as never);
  } catch { /* the linear pass already ran - half coverage stands */ }
  return true;
}

function noteCompileCost(renderer: THREE.WebGLRenderer, obj: THREE.Object3D, compileT0: number, freshN: number): void {
  // Forensic: if compile() itself is fast but frames still burst
  // post-join, the cost is first-draw validation; if compile()
  // wall time matches the hitch sizes, the driver isn't deferring
  // and the burst IS this call (read via console probes).
  const compileMs = performance.now() - compileT0;
  const nProgs = (renderer.info.programs ?? []).length;
  if (compileMs <= 5) {return;}
  // Convict WHAT compiled: fresh program count (never-before-seen
  // keys are the storm), the object's own tag, and the scene births
  // of the last seconds - a wall=20000 line that can't name its
  // content is forensic noise.
  const o = obj as unknown as { type?: string; name?: string };
  const line = `compileParallel compile() wall=${compileMs.toFixed(0)}ms progs=${nProgs} fresh=${freshN} obj=${o.type ?? '?'}:${o.name ?? ''} births=[${recentBirths(2500)}] t=${(performance.now()/1000).toFixed(1)}s`;
  // Routine compile evidence belongs in Alt+Q. Only a frame-scale driver
  // compile is severe enough for WARN shipping/console severity.
  if (compileMs >= 100) {Logger.warn(line);}
  else {Logger.info(line);}
}

function materialList(material: unknown): unknown[] {
  if (Array.isArray(material)) {return material;}
  return material ? [material] : [];
}

function warmObjectTextures(renderer: THREE.WebGLRenderer, obj: THREE.Object3D): void {
  // Texture pre-upload: compiles cover programs only - the first
  // real draw of each material ALSO pays its texture upload, and at
  // join that's the terrain albedo set bursting in the same window
  // as the compile storm. initTexture forces the upload now, while
  // the KHR links resolve in parallel - main-thread cost is real
  // but small per texture vs the draw-time burst.
  try {
    const texSeen = new Set<THREE.Texture>();
    obj.traverse((o): void => {
      const mesh = o as THREE.Mesh;
      for (const m of materialList(mesh.material)) {
        for (const v of Object.values(m as unknown as Record<string, unknown>)) {
          const t = v as THREE.Texture;
          if (t && t.isTexture && !texSeen.has(t)) {texSeen.add(t); renderer.initTexture(t);}
        }
      }
    });
  } catch { /* texture warm is best-effort */ }
}

export function noteCompileKeys(fresh: unknown[]): void {
  // Forensic: keys this pass compiled - diffed against the post-veil
  // burst keys (__postVeilProgs) to convict the mismatching parameter.
  try {
    const w = window as unknown as { __compileKeys?: { t: number; key: string }[] };
    if (!w.__compileKeys) {w.__compileKeys = [];}
    for (const p of fresh) {
      const k = (p as { cacheKey?: string }).cacheKey;
      if (k && w.__compileKeys.length < 512) {w.__compileKeys.push({ t: Number((performance.now() / 1000).toFixed(2)), key: k });}
    }
  } catch { /* forensic only */ }
}

export function warmProgramFirstUse(fresh: unknown[]): Promise<void> {
  // Sliced first-use warming for straggler precompiles. Boot callers can
  // hold the veil on this promise; fire-and-forget callers simply ignore it.
  return waitForProgramLinks(fresh);
}

async function waitForProgramLinks(fresh: unknown[]): Promise<void> {
  type ReadyProg = {
    isReady?: () => boolean;
    getUniforms?: () => unknown;
    getAttributes?: () => unknown;
  };
  const deadline = performance.now() + 5000;
  // Poll sparsely: every isReady() is a getProgramParameter GL call,
  // still the loudest join-window self-time even after the original
  // 10ms backoff. Spawn reveal is already capped around 150ms, so
  // tighter polling only burns the frames it is meant to protect.
  let interval = 50;
  const pending = new Set(fresh as ReadyProg[]);
  for (;;) {
    // Link completion is NOT first-use readiness: three lazily queries
    // ACTIVE_UNIFORMS on the first real draw, and that query can block for
    // hundreds of milliseconds while the driver finalizes the program.
    // Force uniform/attribute introspection here, after completion, in
    // frame-sized slices so the cost lands in the compile window instead
    // of the player's first visible frame.
    const warmBudget = performance.now() + 8;
    for (const prog of pending) {
      let ready = true;
      try { ready = prog.isReady?.() !== false; } catch { /* dying program reads as done */ }
      if (!ready) {continue;}
      try { prog.getUniforms?.(); prog.getAttributes?.(); } catch { /* introspection is best-effort */ }
      pending.delete(prog);
      if (performance.now() >= warmBudget) {break;}
    }
    if (pending.size === 0 || performance.now() > deadline) {return;}
    await new Promise((r): void => { setTimeout(r, interval); });
    interval = Math.min(100, interval * 2);
  }
}

/** Serialized shader-compile pipeline. Program keys carry an outputColorSpace
 *  dimension: live main-scene rendering goes through the composer's HalfFloat
 *  target (linear keys), while direct-to-canvas consumers key srgb+toneMapped.
 *  Both keyspaces are compiled here so neither first draw pays the storm. */
function containsSkinnedMesh(obj: THREE.Object3D): boolean {
  let found = false;
  obj.traverse((o): void => { if ((o as THREE.SkinnedMesh).isSkinnedMesh) {found = true;} });
  return found;
}

function insideScene(obj: THREE.Object3D, scene: THREE.Object3D): boolean {
  for (let o: THREE.Object3D | null = obj; o; o = o.parent) {
    if (o === scene) {return true;}
  }
  return false;
}

/** Compile/link warming is not first-draw validation. A late skinned rig
 *  otherwise compiles invisibly, reveals, and still pays uniform/bone-texture/
 *  geometry first-use cost in the player's live frame. Validate it into a tiny
 *  HDR target before the compile promise resolves; serialized so a join wave
 *  cannot stack several validation renders into one frame. */
export function makeCompilePipeline(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera): CompilePipeline {
  let compileInflight = false;
  let compileChain: Promise<void> | null = null;
  let validateChain: Promise<void> | null = null;
  let compileRT: THREE.WebGLRenderTarget | null = null;
  let validateRT: THREE.WebGLRenderTarget | null = null;

  const validateSpawn = async (obj: THREE.Object3D, targetScene?: THREE.Object3D): Promise<void> => {
    const host = targetScene ?? scene;
    if (!containsSkinnedMesh(obj) || !insideScene(obj, host)) {return;}
    const prev = validateChain;
    validateChain = (async (): Promise<void> => {
      if (prev) {await prev.catch((): void => {});}
      const forced: THREE.Object3D[] = [];
      const force = (o: THREE.Object3D): void => {
        if (!o.visible) {o.visible = true; forced.push(o);}
      };
      try {
        force(obj);
        obj.traverse((o): void => { if ((o as THREE.Mesh).isMesh) {force(o);} });
        validateRT ??= new THREE.WebGLRenderTarget(64, 64, { type: THREE.HalfFloatType });
        if (renderer.shadowMap.enabled) {renderer.shadowMap.needsUpdate = true;}
        renderer.setRenderTarget(validateRT);
        try { renderer.render(host as THREE.Scene, camera); }
        finally { renderer.setRenderTarget(null); }
      } catch { /* first draw falls back to live validation */ }
      finally { for (const o of forced) {o.visible = false;} }
    })().then((): void => undefined, (): void => undefined);
    await validateChain;
  };

  const warmup = (): void => {
    if (compileInflight) {return;}
    compileInflight = true;
    try {
      // Sync compile - compileAsync's KHR poll throws uncatchably in its
      // own setTimeout when a material lands mid-compile (Fe.get(e) →
      // undefined → 'isReady' crash). One serial pass has no async gap.
      renderer.compile(scene, camera);
    } finally {compileInflight = false;}
  };

  const compileParallel = (obj: THREE.Object3D, targetScene?: THREE.Object3D): Promise<void> => {
    // Program CREATION serializes (compile() mutates renderer state), but
    // link completion must not: a join wave otherwise queues each rig behind
    // the previous rig's driver links, the 150ms reveal cap expires, and the
    // first visible draw compiles the very programs the queue was avoiding.
    // The chain covers only the critical compile section; each caller still
    // waits for its own links while later objects compile in parallel.
    const prev = compileChain;
    const critical = (async (): Promise<{ fresh: unknown[]; khr: boolean } | null> => {
      if (prev) {await prev.catch((): void => {});}
      const khr = renderer.getContext().getExtension('KHR_parallel_shader_compile') !== null;
      const before = new Set(renderer.info.programs ?? []);
      compileRT ??= new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
      const compileT0 = performance.now();
      if (!compileBothKeyspaces(renderer, obj, camera, targetScene, compileRT)) {return null;}
      // Pin at compile time, not on the next periodic sweep: team/rim
      // patches can replace these materials within a frame or two, and an
      // unpinned dispose releases the just-compiled program before the
      // first visible draw (the measured compile-release churn race).
      try { pinMaterials(obj as never); } catch { /* pinning is best-effort */ }
      pinPrograms(renderer.info.programs ?? []);
      // Identity diff, not count delta: three swap-removes released programs,
      // so count arithmetic can misreport fresh keys after transient churn.
      const fresh = (renderer.info.programs ?? []).filter((p): boolean => !before.has(p));
      noteCompileCost(renderer, obj, compileT0, fresh.length);
      warmObjectTextures(renderer, obj);
      noteCompileKeys(fresh);
      return { fresh, khr };
    })();
    compileChain = critical.then((): void => undefined, (): void => undefined);
    return critical.then(async (pass): Promise<void> => {
      if (pass?.khr === true && pass.fresh.length > 0) {await waitForProgramLinks(pass.fresh);}
      await validateSpawn(obj, targetScene);
    });
  };

  return { warmup, compileParallel };
}
