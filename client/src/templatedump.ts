// templatedump - bake the processed body templates to GLBs.
// Driven by _tools/bake_templates.ts: each class variant's PlayerModel
// loads (the live geometry pipeline runs for real), the stashed template
// scene is exported, and the driver writes
// public/assets/models/templates/<variant>.glb. Runtime seeds
// processedTemplates from that file - even the first-per-variant
// pipeline cost never runs on a client again.
import * as THREE from 'three';
import { PlayerModel } from './entities/PlayerModel.js';
import { getVariantClips } from './entities/playerRigAssets.js';
import { getProcessedTemplate } from './entities/playerTemplates.js';

const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js');
const exporter = new GLTFExporter();

const VARIANTS = ['scout', 'brawler', 'brute'] as const;

// Template scene metadata rides the root's userData into the GLB extras -
// lodGeoBuckets/modelScale/feetOffsetY are numbers, they JSON fine.
const out: Record<string, string> = {};
for (const variant of VARIANTS) {
  const scene = new THREE.Scene();
  const m = new PlayerModel(scene, variant);
  await m.load({ veil: false });
  const tmpl = getProcessedTemplate(variant);
  if (!tmpl) { throw new Error(`no template stashed for ${variant}`); }
  tmpl.scene.userData.__tmpl = {
    modelScale: tmpl.modelScale,
    feetOffsetY: tmpl.feetOffsetY,
    lodGeoBuckets: tmpl.lodGeoBuckets,
  };
  // authColor/tintMask ride geometry.userData at runtime, which glTF
  // drops - stash them as attributes so the bake round-trips them (the
  // runtime prefetch restores them into userData, same as prefetchAtlas).
  tmpl.scene.traverse((o): void => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) {return;}
    const g = mesh.geometry as THREE.BufferGeometry;
    const auth = g.userData.authColor as Float32Array | undefined;
    const mask = g.userData.tintMask as Float32Array | undefined;
    if (auth && !g.getAttribute('auth')) {g.setAttribute('auth', new THREE.BufferAttribute(auth, 3));}
    if (mask && !g.getAttribute('tint')) {g.setAttribute('tint', new THREE.BufferAttribute(mask, 1));}
  });
  // Constant/redundant attrs bloat the bake: color IS authColor per
  // vertex (vertexizeGeo copies the same array), and aRough/aMetal are
  // per-mesh constants. Strip them here - the runtime prefetch rebuilds
  // all three in microseconds from the auth attr + scalars stashed on the
  // root metadata. ~260KB of dead weight per variant before compression.
  tmpl.scene.traverse((o): void => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) {return;}
    const g = mesh.geometry as THREE.BufferGeometry;
    const rg = g.getAttribute('aRough') as THREE.BufferAttribute | undefined;
    const mt = g.getAttribute('aMetal') as THREE.BufferAttribute | undefined;
    // Scalars ride the mesh's own userData into the glTF extras - meshes
    // in one template can carry different material constants.
    const vm: { rough?: number; metal?: number } = {};
    if (rg) { vm.rough = rg.getX(0); g.deleteAttribute('aRough'); }
    if (mt) { vm.metal = mt.getX(0); g.deleteAttribute('aMetal'); }
    if (vm.rough !== undefined || vm.metal !== undefined) {mesh.userData.__vm = vm;}
    if (g.getAttribute('color') && g.getAttribute('auth')) {g.deleteAttribute('color');}
  });
  // Embed the surgered per-variant clip set in the bake: the runtime then
  // skips the class-rig GLB parse entirely (its only remaining use in
  // template mode was the animations) - measured multi-second boot win.
  // The clips are the exact post-surgery set variantClips produces, so
  // nothing rebinds or re-renames at runtime.
  const clips = getVariantClips(variant) ?? [];
  if (clips.length === 0) { throw new Error(`no surgered clips cached for ${variant} - bake would ship an animless template`); }
  const data = await new Promise<ArrayBuffer>((res, rej): void => {
    exporter.parse(tmpl.scene, (r): void => res(r as ArrayBuffer), rej, { binary: true, animations: clips });
  });
  // base64 in chunks - big GLBs blow the string accumulator in one shot.
  const bytes = new Uint8Array(data);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 32_768) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 32_768));
  }
  out[variant] = btoa(bin);
  console.log(`templatedump: ${variant} ${(data.byteLength / 1024).toFixed(0)}KB`);
}

(window as unknown as Record<string, unknown>).__glb = out;
(window as unknown as Record<string, unknown>).__ready = true;
