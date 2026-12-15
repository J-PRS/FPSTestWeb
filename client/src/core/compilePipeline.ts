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
  // The bound-target pass covers linear composer keys; this unbound pass
  // covers direct-to-canvas srgb+toneMapped keys. Cache hits make the
  // correct half cheap, and missing either keyspace measured as a live
  // first-draw compile burst.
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

function noteCompileKeys(fresh: unknown[]): void {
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

async function waitForProgramLinks(fresh: unknown[]): Promise<void> {
  type ReadyProg = { isReady?: () => boolean };
  const deadline = performance.now() + 5000;
  // Poll with backoff: every isReady() is a getProgramParameter GL
  // call, and a 100-program pass at a flat 10ms interval profiled
  // as the loudest single main-thread cost of the join window
  // (2.5s self-time over 25s, dominating getParameters+bufferSubData
  // - the links resolve in driver time, so most polls are pure
  // waste). Back off 10ms -> 100ms; fast links still complete on
  // the first checks, slow links stop taxing every frame.
  let interval = 10;
  for (;;) {
    let pending = 0;
    for (const prog of fresh) {
      const rp = prog as ReadyProg;
      try {
        if (rp.isReady && !rp.isReady()) {pending += 1;}
      } catch { /* a dying program reads as done - never block on it */ }
    }
    if (pending === 0 || performance.now() > deadline) {return;}
    await new Promise((r): void => { setTimeout(r, interval); });
    interval = Math.min(100, interval * 2);
  }
}

/** Serialized shader-compile pipeline. Program keys carry an outputColorSpace
 *  dimension: live main-scene rendering goes through the composer's HalfFloat
 *  target (linear keys), while direct-to-canvas consumers key srgb+toneMapped.
 *  Both keyspaces are compiled here so neither first draw pays the storm. */
export function makeCompilePipeline(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera): CompilePipeline {
  let compileInflight = false;
  let compileChain: Promise<void> | null = null;
  let compileRT: THREE.WebGLRenderTarget | null = null;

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
      if (!pass || !pass.khr || pass.fresh.length === 0) {return;}
      await waitForProgramLinks(pass.fresh);
    });
  };

  return { warmup, compileParallel };
}
