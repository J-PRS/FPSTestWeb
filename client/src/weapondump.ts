// weapondump - round-trip pilot for the weapon AO prebake.
// Dump mode: build a weapon, run the live bake, serialize the result.
// Apply mode (fresh page): rebuild, replay the dump, then compare the full
// bake state (attributes + regenerated wear atlas) and rendered pixels.
import * as THREE from 'three';
import { buildWeaponMeshes } from './entities/viewmodel/weaponsGeo.js';
import { bakeVertexAO, serializeBakedAO, applyBakedAO, type BakedAOData } from './effects/vertexAO.js';

interface Dump extends BakedAOData { wt: number }

function build(wt: number): THREE.Group {
  const g = new THREE.Group();
  const w = buildWeaponMeshes(g, () => -0.3).weapons.get(wt);
  if (!w) { throw new Error(`no weapon ${wt}`); }
  return w;
}

async function dump(wt: number): Promise<Dump> {
  const g = build(wt);
  await bakeVertexAO(g, { grime: true });
  return { wt, ...serializeBakedAO(g) };
}

const CMP_ATTRS = ['color', 'wear', 'grime', 'awear', 'abary', 'aedge', 'aalt', 'uv'] as const;

/** Compare the full baked geometry state of two groups, mesh by mesh. */
function compare(ref: THREE.Group, app: THREE.Group): { max: number; count: number; meshes: number; details: string[] } {
  const a: THREE.Mesh[] = [], b: THREE.Mesh[] = [];
  ref.traverse((o): void => { if ((o as THREE.Mesh).isMesh) { a.push(o as THREE.Mesh); } });
  app.traverse((o): void => { if ((o as THREE.Mesh).isMesh) { b.push(o as THREE.Mesh); } });
  let max = 0, count = 0, hit = 0;
  const details: string[] = [];
  for (let i = 0; i < a.length; i += 1) {
    const mb = b[i];
    if (!mb) { max = Infinity; count += 1; continue; }
    hit += 1;
    for (const name of CMP_ATTRS) {
      const av = a[i]!.geometry.getAttribute(name) as THREE.BufferAttribute | undefined;
      const bv = mb.geometry.getAttribute(name) as THREE.BufferAttribute | undefined;
      if (!av && !bv) { continue; }
      if (!av || !bv) { max = Infinity; count += 1; if (details.length < 8) { details.push(`${i}:${name}:${av ? 'a' : '--'}${bv ? 'b' : '--'}`); } continue; }
      const aa = av.array as ArrayLike<number>, ba = bv.array as ArrayLike<number>;
      if (aa.length !== ba.length) { max = Infinity; count += 1; if (details.length < 8) { details.push(`${i}:${name}:len ${aa.length}/${ba.length}`); } continue; }
      for (let k = 0; k < aa.length; k += 1) {
        const dd = Math.abs(aa[k]! - ba[k]!);
        if (dd > max) { max = dd; }
        if (dd > 1e-6) { count += 1; }
      }
    }
  }
  return { max, count, meshes: hit, details };
}

async function pixelDiff(ref: THREE.Group, app: THREE.Group): Promise<{ max: number; count: number; lit: number }> {
  const W = 256, H = 256;
  const renderer = new THREE.WebGLRenderer({ antialias: false, preserveDrawingBuffer: true });
  renderer.setSize(W, H);
  renderer.setPixelRatio(1);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x000000);
  scene.add(new THREE.AmbientLight(0xff_ff_ff, 1.2));
  const dir = new THREE.DirectionalLight(0xff_ff_ff, 2);
  dir.position.set(2, 4, 3);
  scene.add(dir);
  const cam = new THREE.PerspectiveCamera(35, W / H, 0.01, 50);
  const rt = new THREE.WebGLRenderTarget(W, H);
  const a = new Uint8Array(W * H * 4), b = new Uint8Array(W * H * 4);
  scene.add(ref);
  ref.updateWorldMatrix(true, true);
  ref.traverse((o): void => { o.visible = true; });
  const box = new THREE.Box3().setFromObject(ref);
  const center = box.getCenter(new THREE.Vector3());
  const radius = Math.max(box.getSize(new THREE.Vector3()).length(), 1e-3);
  cam.position.copy(center).add(new THREE.Vector3(0.6, 0.4, 1).normalize().multiplyScalar(radius * 1.4));
  cam.near = radius * 0.01;
  cam.far = radius * 20;
  cam.updateProjectionMatrix();
  cam.lookAt(center);
  renderer.setRenderTarget(rt);
  renderer.render(scene, cam);
  renderer.readRenderTargetPixels(rt, 0, 0, W, H, a);
  scene.remove(ref);
  scene.add(app);
  app.updateWorldMatrix(true, true);
  app.traverse((o): void => { o.visible = true; });
  renderer.render(scene, cam);
  renderer.readRenderTargetPixels(rt, 0, 0, W, H, b);
  let max = 0, count = 0, lit = 0;
  for (let k = 0; k < a.length; k += 4) { if (a[k]! > 0 || a[k + 1]! > 0 || a[k + 2]! > 0) { lit += 1; } }
  for (let k = 0; k < a.length; k += 1) {
    const dd = Math.abs(a[k]! - b[k]!);
    if (dd > max) { max = dd; }
    if (dd > 0) { count += 1; }
  }
  renderer.dispose();
  return { max, count, lit };
}

(window as unknown as Record<string, unknown>).__dump = dump;
(window as unknown as Record<string, unknown>).__applyDiff = async (wt: number, d: Dump): Promise<unknown> => {
  try {
    const ref = build(wt);
    await bakeVertexAO(ref, { grime: true });
    const app = build(wt);
    applyBakedAO(app, d);
    return { data: compare(ref, app), pixels: await pixelDiff(ref, app) };
  } catch (e) { return { error: e instanceof Error ? `${e.message}\n${e.stack ?? ''}` : String(e) }; }
};
(window as unknown as Record<string, unknown>).__weaponIds = (): number[] =>
  [...buildWeaponMeshes(new THREE.Group(), () => -0.3).weapons.keys()];
(window as unknown as Record<string, unknown>).__ready = true;
