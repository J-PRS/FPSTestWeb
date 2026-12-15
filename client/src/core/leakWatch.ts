// Aggressive GPU-resource leak observability. Renderer.info counts the
// symptom; this names the culprit. Design:
//
//   1. CREATION TAGGING - hook Object3D.add: the first time a renderable
//      enters the scene graph, its geometry + material textures register
//      in the ledger WITH the add-site stack. Everything that ever
//      allocates GPU memory passes through the scene graph, so coverage
//      is comprehensive without touching a single creation site.
//   2. DISPOSAL TRACKING - patch dispose() on BufferGeometry/Material/
//      Texture prototypes: clean disposal clears the ledger entry.
//   3. ORPHAN CONVICTION - a scanner diffs the registry against the live
//      scene: alive + off-scene + undisposed across consecutive scans =
//      leaked. Pooled objects re-enter the scene on reuse, which clears
//      them - and pools reach steady state while leaks GROW, so the
//      per-callsite orphan-count time series is the verdict: growth is
//      the leak signature, level is noise.
//   4. GC'd entries clear via FinalizationRegistry.
//
// The census lands in the Alt+Q diag dump (registerDiag) and on
// window.__leaks() for probes; the watchdog ships it in crash logs.
//
// KNOWN FALSE-POSITIVE CLASSES (why GROWTH, not the orphan count, is the
// leak verdict): GLB templates sit off-scene forever as clone sources;
// pool free-lists are retained by design; holstered/detached equipment
// can park off-scene for minutes. All three are constant-size populations
// - only leaks grow. First live census (2026-12-10, 100s bot fight):
// 87 convicted of 1044 tracked, flat across every scan - zero growth -
// dominated by glbSer rebuild templates (41), exactly the template class.
import * as THREE from 'three';
import { registerDiag } from './fxDiag.js';
import { Logger } from './Logger.js';

interface Entry {
  kind: 'geometry' | 'material' | 'texture';
  /** first-add stack tail - the owning subsystem fingerprint. LAZY:
   *  the raw Error rides here and only formats when an orphan census
   *  actually reads it - eager formatting measured 672ms/40s of pure
   *  string work on entries nobody ever inspects (most are clean). */
  err: Error | string;
  site?: string;
  disposed: boolean;
  inScene: boolean;
  /** carrier is currently inside an explicit free-list pool - intentional
   *  retention, not an orphan. Reset each scan from the carrier marker. */
  pooled: boolean;
  /** consecutive scans seen alive off-scene undisposed */
  orphanScans: number;
  at: number;
  /** objects known to carry this resource - rig clones share geometry and
   *  materials, so one first-seen carrier cannot represent ownership. The
   *  parent chain at scan time decides attachment, so overlay/viewmodel
   *  scenes count as attached. WeakRefs: dead carriers must not keep the
   *  entry alive. */
  carriers: { uuid: string; ref: WeakRef<THREE.Object3D> }[];
  carrierUuids: Set<string>;
  birthCarrier: string;
}

const entries = new Map<string, Entry>();
const live = new Map<string, object>();
// Identity-based intentional retention. userData cannot carry this fact:
// Object3D/BufferGeometry clone() copies userData, which would turn every
// live clone of a cache-owned template into a false retained object.
let retainedObjects = new WeakSet<object>();
// Temporary non-graph ownership can overlap (ghost baselines across
// shared materials/meshes). Boolean marks cannot express that; refs can.
const retainedRefs = new Map<object, number>();
let installed = false;

// FinalizationRegistry clears entries whose objects die cleanly - a
// garbage-collected undisposed object is ambiguous (spec says GL objects
// are GC-managed eventually), so it is neither convicted nor cleared as
// clean; it leaves the ledger to keep counts honest.
const fin = new FinalizationRegistry((uuid: string): void => {
  entries.delete(uuid);
  live.delete(uuid);
});

/** Stack fingerprint, deferred: capture the Error (comparatively cheap -
 *  V8 does not format .stack at construction) and only pay the string
 *  work when a census actually groups the entry. */
function siteOf(): Error {
  return new Error();
}

function formatSite(err: Error | string): string {
  if (typeof err === 'string') {return err;}
  const s = err.stack ?? '';
  return s
    .split('\n')
    .slice(1)
    .map((l) => l.trim())
    .filter((l) => !l.includes('leakWatch') && !l.startsWith('Error'))
    .slice(0, 6)
    .join(' < ')
    .replace(/https?:\/\/[^/]+\//g, '')
    .slice(0, 420);
}

function siteStr(e: Entry): string {
  if (e.site === undefined) {e.site = formatSite(e.err);}
  return e.site;
}

function noteCarrier(e: Entry, carrier: THREE.Object3D): void {
  if (e.carrierUuids.has(carrier.uuid)) {return;}
  e.carrierUuids.add(carrier.uuid);
  e.carriers.push({ uuid: carrier.uuid, ref: new WeakRef(carrier) });
}

function dropCarrier(e: Entry, carrier: THREE.Object3D): void {
  if (!e.carrierUuids.delete(carrier.uuid)) {return;}
  const idx = e.carriers.findIndex((cr) => cr.uuid === carrier.uuid);
  if (idx !== -1) {e.carriers.splice(idx, 1);}
}

function registerResource(obj: object, uuid: string, kind: Entry['kind'], site: Error | string, carrier: THREE.Object3D): void {
  const existing = entries.get(uuid);
  if (existing) {
    noteCarrier(existing, carrier);
    return;
  }
  const e: Entry = { kind, err: site, disposed: false, inScene: true, pooled: false, orphanScans: 0, at: performance.now(), carriers: [], carrierUuids: new Set(), birthCarrier: carrierChain(carrier) };
  entries.set(uuid, e);
  noteCarrier(e, carrier);
  live.set(uuid, obj);
  try {
    fin.register(obj, uuid, obj);
  } catch {
    // registration is best-effort - never break a render for bookkeeping
  }
}

/** Explicit intentional-retention marker. Detached live rigs and free-list
 *  keepers are owned constant-size populations - without the marker they
 *  read as off-scene orphans for every scan until reuse, hiding real
 *  growth in noise. Set true while intentionally retained off-scene. */
export function markLeakRetained(obj: object, retained: boolean): void {
  if (retained) {retainedObjects.add(obj);}
  else {retainedObjects.delete(obj);}
  // Off-scene pool/rig roots never pass through the scene-add hook while
  //  shelved. Register their subtree at the ownership transition so the
  //  ledger knows these carriers explicitly instead of depending on which
  //  clone happened to be scene-added first.
  const as3d = obj as THREE.Object3D;
  if (retained && as3d.isObject3D) {
    const site = siteOf();
    as3d.traverse((o): void => {scanObject(o, site);});
  }
}

/** Add one temporary ownership reference for a resource currently
 *  detached from every mesh. Pair every call with releaseLeakResource.
 *  Used for controller-owned baselines (ghost shimmer) where ownership
 *  is real but there is no Object3D carrier chain to walk. */
export function retainLeakResource(obj: object): void {
  retainedRefs.set(obj, (retainedRefs.get(obj) ?? 0) + 1);
}

export function releaseLeakResource(obj: object): void {
  const n = retainedRefs.get(obj) ?? 0;
  if (n <= 1) {retainedRefs.delete(obj);}
  else {retainedRefs.set(obj, n - 1);}
}

function resourceRetained(obj: object): boolean {
  return retainedObjects.has(obj) || retainedRefs.has(obj);
}

/** Test/forensic readback for the identity-owned retention set. */
export function isLeakRetained(obj: object): boolean {
  return resourceRetained(obj);
}

/** Pool-owned variant of markLeakRetained, named at the call site so a
 *  free-list and a live-but-detached rig do not read as the same policy. */
export function markLeakPooled(obj: THREE.Object3D, pooled: boolean): void {
  markLeakRetained(obj, pooled);
}

/** Mark a material plus every texture it references. Texture ownership
 *  follows the cache-owned material; cloned instance materials make their
 *  own retention decision as distinct object identities. */
export function markLeakMaterialRetained(material: THREE.Material, retained: boolean): void {
  markLeakRetained(material, retained);
  for (const t of texturesOf(material)) {markLeakRetained(t, retained);}
}

/** Mark the render resources inside a template tree, not the root. GLTF
 *  clone/copy operations inherit Object3D.userData, so a root marker would
 *  leak into live clones; geometry/material/texture ownership is the true
 *  cache-owned fact because clones share those resources. */
export function markLeakTemplateResources(root: THREE.Object3D, retained: boolean): void {
  root.traverse((o): void => {
    const anyO = o as unknown as { geometry?: { userData: Record<string, unknown> }; material?: THREE.Material | THREE.Material[] };
    if (anyO.geometry) {markLeakRetained(anyO.geometry, retained);}
    for (const m of materialList(anyO.material)) {markLeakMaterialRetained(m, retained);}
  });
}

function texturesOf(mat: THREE.Material): THREE.Texture[] {
  const out: THREE.Texture[] = [];
  for (const v of Object.values(mat)) {
    if (v && (v as THREE.Texture).isTexture) {out.push(v as THREE.Texture);}
  }
  return out;
}

// Per-mesh last-seen resource uuids: pooled meshes are REUSED with fresh
// geometries (debris shardPool assigns mesh.geometry per kill), so a
// scanned-once WeakSet would blind the registry to every reuse. The map
// key is the mesh; the value set is what we already registered FOR it.
const seen = new WeakMap<object, Set<string>>();

function materialList(material: THREE.Material | THREE.Material[] | undefined): THREE.Material[] {
  if (Array.isArray(material)) {return material;}
  return material ? [material] : [];
}

function scanObject(obj: THREE.Object3D, site: Error | string): Set<string> {
  const anyObj = obj as unknown as { geometry?: THREE.BufferGeometry; material?: THREE.Material | THREE.Material[] };
  const current = new Set<string>();
  const have = seen.get(obj) ?? new Set<string>();
  const use = (target: object, uuid: string, kind: Entry['kind']): void => {
    current.add(uuid);
    if (!have.has(uuid)) {registerResource(target, uuid, kind, site, obj);}
  };
  if (anyObj.geometry) {use(anyObj.geometry, anyObj.geometry.uuid, 'geometry');}
  for (const m of materialList(anyObj.material)) {
    use(m, m.uuid, 'material');
    for (const t of texturesOf(m)) {use(t, t.uuid, 'texture');}
  }
  for (const stale of have) {
    if (current.has(stale)) {continue;}
    const e = entries.get(stale);
    if (e) {dropCarrier(e, obj);}
  }
  seen.set(obj, current);
  return current;
}

let hookInstalled = false;
function installAddHook(): void {
  if (hookInstalled) {return;}
  hookInstalled = true;
  const orig = THREE.Object3D.prototype.add;
  THREE.Object3D.prototype.add = function (this: THREE.Object3D, ...args: THREE.Object3D[]): THREE.Object3D {
    const out = orig.apply(this, args);
    let site: Error | null = null;
    for (const obj of args) {
      site ??= siteOf();
      obj.traverse((o): void => {scanObject(o, site as Error);});
    }
    return out;
  };
}

// Deregistration truth counters - the probe wolf-cry investigation:
// conservation arithmetic on the shock pool proves disposed materials
// outnumber the orphan census 20:1, so either dispose never reaches
// the patch or the entry lookup misses. The counter split convicts
// which: disposeCalls high + deregistered low = lookup misses.
export const disposeTruth = { material: { calls: 0, hits: 0 }, geometry: { calls: 0, hits: 0 }, texture: { calls: 0, hits: 0 } };
function installDisposePatch(proto: object, kind: Entry['kind']): void {
  const p = proto as { dispose?: () => void };
  const orig = p.dispose;
  if (!orig) {return;}
  p.dispose = function (this: { uuid: string }): void {
    disposeTruth[kind].calls += 1;
    const e = entries.get(this.uuid);
    if (e && e.kind === kind) {
      disposeTruth[kind].hits += 1;
      entries.delete(this.uuid);
      live.delete(this.uuid);
      try {
        fin.unregister(this as unknown as object);
      } catch {
        /* best-effort */
      }
    }
    return orig.call(this);
  };
}

let scene: THREE.Scene | null = null;
const extraScenes = new Set<THREE.Scene>();
let scanTimer = 0;
let pinnedDropped = 0;
const SCAN_MS = 20_000;
const MIN_SCAN_MS = 1000;
/** Probe cadence override: `?leakscan=5` compresses the scanner to 5s so
 *  a 60s zombie probe gets enough independent scans for a real verdict.
 *  Production stays at 20s; values clamp into [1s, 20s]. */
export function leakScanIntervalMs(): number {
  if (typeof window === 'undefined') {return SCAN_MS;}
  const raw = new URLSearchParams(window.location.search).get('leakscan');
  if (!raw) {return SCAN_MS;}
  const secs = Number(raw);
  if (!Number.isFinite(secs) || secs <= 0) {return SCAN_MS;}
  return Math.min(SCAN_MS, Math.max(MIN_SCAN_MS, Math.round(secs * 1000)));
}
const history: { t: number; orphans: number; convicted: number }[] = [];

function collectSceneUuids(): Set<string> {
  // One traversal per scene per scan, not one per entry - the scan itself
  // must never become a jank source.
  const uuids = new Set<string>();
  const collect = (root: THREE.Scene | null): void => {
    root?.traverse((o): void => {
      // Rescanning each live object is what keeps carrier ownership exact:
      // a mesh that swaps geometry/material stops vouching for the stale
      // resource and starts vouching for the replacement.
      for (const uuid of scanObject(o, 'scan:scene')) {uuids.add(uuid);}
    });
  };
  collect(scene);
  for (const s of extraScenes) {collect(s);}
  return uuids;
}

function pruneCarriers(e: Entry): void {
  for (let i = e.carriers.length - 1; i >= 0; i -= 1) {
    if (e.carriers[i]!.ref.deref()) {continue;}
    e.carrierUuids.delete(e.carriers[i]!.uuid);
    e.carriers.splice(i, 1);
  }
}

function carrierAttached(e: Entry): boolean {
  // Walk each carrier's parent chain: reaching ANY Scene (main, viewmodel
  // overlay, HUD) means attached. Carrier GC'd = treat as detached - the
  // resource itself is still tracked by its own liveness.
  for (const cr of e.carriers) {
    const c = cr.ref.deref();
    if (!c) {continue;}
    for (let o: THREE.Object3D | null = c; o; o = o.parent) {
      if ((o as THREE.Scene).isScene) {return true;}
    }
  }
  return false;
}

function carrierPooled(e: Entry): boolean {
  // Detached rigs mark their root; the resource carriers are meshes deep
  // inside that root. Pool carriers tend to be the mesh itself. Shared
  // resources only need one intentionally retained carrier to be owned.
  for (const cr of e.carriers) {
    const c = cr.ref.deref();
    if (!c) {continue;}
    for (let o: THREE.Object3D | null = c; o; o = o.parent) {
      if (retainedObjects.has(o)) {return true;}
    }
  }
  return false;
}

function scan(): void {
  if (!scene) {return;}
  const inSceneSet = collectSceneUuids();
  let orphans = 0;
  let convictedNow = 0;
  for (const [uuid, e] of entries) {
    const obj = live.get(uuid);
    if (!obj) {continue;}
    // bootWarmup's program pinning neuters dispose as an own-property
    // no-op on materials caught in a pinning pass (the whole live scene,
    // including mid-match) - those resources are immortal BY DESIGN, so
    // their disposal never reaches the prototype patch and they can never
    // deregister. Tracking them convicts a deliberate pin as a leak,
    // which is exactly the wolf-cry this instrument must not cry
    // (measured: allocShock x384-452 orphans vs ~16 physically possible).
    if (Object.prototype.hasOwnProperty.call(obj, 'dispose')) {
      pinnedDropped += 1;
      entries.delete(uuid);
      live.delete(uuid);
      try {
        fin.unregister(obj);
      } catch {
        /* best-effort */
      }
      continue;
    }
    pruneCarriers(e);
    e.inScene = inSceneSet.has(uuid) || carrierAttached(e);
    const ownedResource = resourceRetained(obj);
    e.pooled = !e.inScene && (ownedResource || carrierPooled(e));
    if (e.inScene || e.pooled) {
      e.orphanScans = 0;
    } else {
      e.orphanScans += 1;
      orphans += 1;
      if (e.orphanScans >= 3) {convictedNow += 1;}
    }
  }
  history.push({ t: performance.now(), orphans, convicted: convictedNow });
  if (history.length > 30) {history.shift();}
  alarmIfGrowing();
}

// Self-alarming observability: a leak regression must surface in shipped
// logs, not just in probes. The verdict is SUSTAINED GROWTH, never the
// absolute count: template assets (GLB clone sources) and pool reserves
// are constant-size populations that honest play never reclaims, so a
// level-based alarm cries wolf (measured: 98-115 convicted in healthy
// bot matches, dominated by the template class). Growth = monotonic
// orphan-count strictly increasing across the last 8 scans, total rise >= 40.
let alarmed = 0;
function alarmIfGrowing(): void {
  if (history.length < 8) {return;}
  // Strictly-increasing at every transition, not just non-decreasing
  // across the window: measured warm-up (2026-12-10, 7min continuous
  // combat) steps once or twice then plateaus EXACTLY (99,99,115,115,
  // 115,115,115) - pool/template retention saturates. A real leak drips
  // continuously: strict increase at every scan is its signature, and
  // warm-up never produces it (a step is one scan, then flat).
  // 8-point strict rise (~140s of uninterrupted growth) + rise >= 40:
  // fresh-session pool warm-up measured rising +49 over only 4-5 scans
  // before plateauing hard (soak round-0 false positive, 2026-12-10) -
  // it cannot sustain 7 strictly-increasing transitions. A real leak
  // drips forever, so it can; the cost is detection latency, not misses.
  // Raw orphans include load/frustum transients that resolve next scan.
  // Only persistence-convicted rows are leak evidence; a true leak never
  // reattaches or disposes itself, so it cannot hide behind this filter.
  const recent = history.slice(-8).map((h) => h.convicted);
  const strictRise = recent.every((v, i) => i === 0 || v > recent[i - 1]!);
  const rise = recent[recent.length - 1]! - recent[0]!;
  if (!strictRise || rise < 40) {return;}
  const c = leakCensus();
  if (alarmed < 1) {
    alarmed = 1;
    Logger.warn(`[leaks] orphans growing +${rise} over 7 scans (now ${c.orphansNow}) - top: ${c.topSites.slice(0, 2).map((t) => `${t.kind} x${t.orphans} @ ${t.site.slice(0, 200)}`).join(' | ')}`);
  } else if (rise >= 60 && alarmed < 2) {
    alarmed = 2;
    Logger.warn(`[leaks] severe growth +${rise} - GPU memory will degrade this session`);
  }
}

export interface LeakCensus {
  tracked: number;
  orphansNow: number;
  convicted: number;
  /** orphan count trend over the scan history - positive slope = leak */
  growing: boolean;
  topSites: { site: string; orphans: number; kind: string }[];
  history: { t: number; orphans: number; convicted: number }[];
  /** bounded forensic samples for probe output - aggregate counts alone
   *  cannot distinguish a bad carrier chain from a genuinely leaked clone. */
  orphanExamples?: {
    kind: string;
    print: string;
    site: string;
    carriers: number;
    carrier: string;
    birthCarrier: string;
    resourceRetained: boolean;
    scans: number;
    ageMs: number;
  }[];
}

/** Orphan fingerprints: enough shape to NAME the object family without
 *  a heap snapshot. Skinned attributes convict body welds, plain position/
 *  normal convicts props, constructor names split spheres from raw clones. */
function resourcePrint(obj: THREE.BufferGeometry & THREE.Material, kind: Entry['kind']): string {
  if (kind === 'geometry') {
    const attrs = Object.keys(obj.attributes ?? {}).join('+');
    const pos = obj.attributes?.position?.count ?? 0;
    return `${obj.constructor.name} v${pos} ${attrs}`;
  }
  return `${obj.constructor.name}${obj.name ? `:${obj.name}` : ''}`;
}

function fingerprintOrphans(): string[] {
  const byPrint = new Map<string, number>();
  for (const [uuid, e] of entries) {
    if (e.inScene || e.pooled) {continue;}
    const obj = live.get(uuid) as (THREE.BufferGeometry & THREE.Material) | undefined;
    if (!obj) {continue;}
    const key = `${e.kind} ${resourcePrint(obj, e.kind)}`;
    byPrint.set(key, (byPrint.get(key) ?? 0) + 1);
  }
  return [...byPrint.entries()].toSorted((a, b) => b[1] - a[1]).slice(0, 8).map(([k, n]) => `${k} x${n}`);
}

function objectLabel(o: THREE.Object3D): string {
  const { dbg } = o.userData as { dbg?: { kind?: string; label?: string } };
  const probe = dbg ? `[${dbg.kind ?? 'dbg'}${dbg.label ? `:${dbg.label}` : ''}]` : '';
  return `${o.constructor.name}${o.name ? `(${o.name})` : ''}${probe}`;
}

function carrierChain(o: THREE.Object3D): string {
  const parts: string[] = [];
  for (let cur: THREE.Object3D | null = o; cur && parts.length < 6; cur = cur.parent) {parts.push(objectLabel(cur));}
  return parts.join('<');
}

function orphanExamples(): NonNullable<LeakCensus['orphanExamples']> {
  const out: NonNullable<LeakCensus['orphanExamples']> = [];
  const worstFirst = [...entries.entries()].toSorted((a, b) => b[1].orphanScans - a[1].orphanScans);
  for (const [uuid, e] of worstFirst) {
    if (out.length >= 8) {break;}
    if (e.inScene || e.pooled) {continue;}
    const obj = live.get(uuid) as (THREE.BufferGeometry & THREE.Material) | undefined;
    if (!obj) {continue;}
    const carrier = e.carriers.map((cr): THREE.Object3D | undefined => cr.ref.deref()).find((c): c is THREE.Object3D => c !== undefined);
    out.push({
      kind: e.kind,
      print: resourcePrint(obj, e.kind),
      site: siteStr(e),
      carriers: e.carriers.length,
      carrier: carrier ? carrierChain(carrier) : 'none/dead',
      birthCarrier: e.birthCarrier,
      resourceRetained: resourceRetained(obj),
      scans: e.orphanScans,
      ageMs: Math.round(performance.now() - e.at),
    });
  }
  return out;
}

export function leakCensus(): LeakCensus {
  let orphansNow = 0;
  let convicted = 0;
  const bySite = new Map<string, { orphans: number; kind: string }>();
  for (const e of entries.values()) {
    if (e.inScene || e.pooled) {continue;}
    orphansNow += 1;
    if (e.orphanScans >= 3) {convicted += 1;}
    const st = siteStr(e);
    const cur = bySite.get(st) ?? { orphans: 0, kind: e.kind };
    cur.orphans += 1;
    bySite.set(st, cur);
  }
  const topSites = [...bySite.entries()]
    .map(([site, v]) => ({ site, orphans: v.orphans, kind: v.kind }))
    .toSorted((a, b) => b.orphans - a.orphans)
    .slice(0, 8);
  // growth verdict: compare mean of first third vs last third of history
  let growing = false;
  if (history.length >= 6) {
    const third = Math.floor(history.length / 3);
    const first = history.slice(0, third).reduce((x, h) => x + h.orphans, 0) / third;
    const last = history.slice(-third).reduce((x, h) => x + h.orphans, 0) / third;
    growing = last > first * 1.25 + 2;
  }
  const exemplars = fingerprintOrphans();
  return { tracked: entries.size, orphansNow, convicted, growing, topSites, history: [...history], exemplars, orphanExamples: orphanExamples(), disposeTruth: `mat ${disposeTruth.material.hits}/${disposeTruth.material.calls} geo ${disposeTruth.geometry.hits}/${disposeTruth.geometry.calls} pinned=${pinnedDropped}` } as LeakCensus & { disposeTruth: string };
}

/** Register an auxiliary render scene (viewmodel overlay, HUD). These
 *  scenes are real render ownership even though they are not the world
 *  scene; without their catch-up pass, resources shared by a pre-existing
 *  overlay mesh and a later clone convict the live overlay resource as an
 *  orphan when the clone dies. */
export function registerLeakWatchScene(auxScene: THREE.Scene): void {
  if (auxScene === scene || extraScenes.has(auxScene)) {return;}
  extraScenes.add(auxScene);
  auxScene.traverse((o): void => {scanObject(o, 'boot:auxscene');});
}

/** Install once at boot. Always-on: the hook cost is a WeakSet check per
 *  add plus one-time-per-resource bookkeeping - noise next to render. */
export function installLeakWatch(targetScene: THREE.Scene): void {
  if (installed) {return;}
  installed = true;
  scene = targetScene;
  installAddHook();
  // Catch-up pass: content added before install (terrain/boot meshes)
  // still gets tagged - one traversal, boot-time cost only.
  targetScene.traverse((o): void => {scanObject(o, 'boot:preinstall');});
  installDisposePatch(THREE.BufferGeometry.prototype, 'geometry');
  installDisposePatch(THREE.Material.prototype, 'material');
  installDisposePatch(THREE.Texture.prototype, 'texture');
  registerDiag('leaks', () => {
    const c = leakCensus();
    return {
      leakTracked: c.tracked,
      leakOrphans: c.orphansNow,
      leakConvicted: c.convicted,
      leakGrowing: c.growing,
      leakTop: c.topSites.map((s) => `${s.kind} x${s.orphans} @ ${s.site}`),
      leakExamples: (c.orphanExamples ?? []).slice(0, 4).map((e) => `${e.kind} ${e.print} scans=${e.scans} age=${Math.round(e.ageMs / 1000)}s carrier=${e.carrier} birth=${e.birthCarrier}`),
      leakDisposeTruth: `mat ${disposeTruth.material.hits}/${disposeTruth.material.calls} geo ${disposeTruth.geometry.hits}/${disposeTruth.geometry.calls} tex ${disposeTruth.texture.hits}/${disposeTruth.texture.calls}`,
    };
  });
  const tick = (): void => {
    scan();
    scanTimer = window.setTimeout(tick, leakScanIntervalMs());
  };
  scanTimer = window.setTimeout(tick, leakScanIntervalMs());
  Object.defineProperty(window, '__leaks', { get: () => leakCensus, configurable: true });
  // In-production interception self-test: create a ShaderMaterial exactly
  // like the shock system does, run it through the scene, dispose it, and
  // report whether the patch saw the call. Probes use this to convict the
  // deregistration half without a full soak.
  (globalThis as { __leakTest?: unknown }).__leakTest = (): string => {
    const before = disposeTruth.material.calls;
    const mat = new THREE.ShaderMaterial();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), mat);
    scene?.add(mesh);
    scene?.remove(mesh);
    mat.dispose();
    mesh.geometry.dispose();
    return `matCalls ${disposeTruth.material.calls - before} (expect 1)`;
  };
}

/** Test seam - clear all state so specs don't cross-contaminate. */
export function resetLeakWatch(): void {
  entries.clear();
  live.clear();
  retainedObjects = new WeakSet();
  retainedRefs.clear();
  history.length = 0;
  if (scanTimer) {clearTimeout(scanTimer);}
  scanTimer = 0;
  installed = false;
  scene = null;
  extraScenes.clear();
}

/** Test seam - run one scan pass synchronously. */
export function scanLeakWatchNow(): void {
  scan();
}
