// templatedump - bake the processed body templates to GLBs.
// Driven by _tools/bake_templates.ts: each class variant's PlayerModel
// loads (the live geometry pipeline runs for real), the stashed template
// scene is exported, and the driver writes
// public/assets/models/templates/<variant>.glb. Runtime seeds
// processedTemplates from that file - even the first-per-variant
// pipeline cost never runs on a client again.
import * as THREE from 'three';
import { PlayerModel, getProcessedTemplate } from './entities/PlayerModel.js';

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
  const data = await new Promise<ArrayBuffer>((res, rej): void => {
    exporter.parse(tmpl.scene, (r): void => res(r as ArrayBuffer), rej, { binary: true });
  });
  // base64 in chunks - big GLBs blow the string accumulator in one shot.
  const bytes = new Uint8Array(data);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 32768) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 32768));
  }
  out[variant] = btoa(bin);
  console.log(`templatedump: ${variant} ${(data.byteLength / 1024).toFixed(0)}KB`);
}

(window as unknown as Record<string, unknown>).__glb = out;
(window as unknown as Record<string, unknown>).__ready = true;
