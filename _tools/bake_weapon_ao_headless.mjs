// bake_weapon_ao_headless.mjs - regenerate weapon AO prebakes with NO
// browser. Same pipeline as weapondump.ts (buildWeaponMeshes -> unfreeze
// -> bakeVertexAO -> serializeBakedAO -> gzip), but pure node: the bake
// is raycast math, nothing in it needs a DOM. ~10s for all weapons vs
// minutes of vite+gunlab boot in bake_weapon_ao.ts.
//
//   bun _tools/bake_weapon_ao_headless.mjs [weaponType]
//
// Writes client/src/assets/weapons/w<id>_ao.bin (the vite asset-graph home - content-hashed at build). Prints per-weapon integrity
// counts - flat-floored entries beyond a couple of genuinely-enclosed
// interior parts mean the bake context regressed (see the 12-17 frozen-
// matrix collapse in vertexAO.ts's bakeVertexAO comment).
import { Group } from '../client/node_modules/three/build/three.module.js';
import { gzipSync } from '../client/node_modules/fflate/esm/index.mjs';
import { writeFileSync } from 'node:fs';

// browser stubs: import-time DOM touches in the Logger/settings chain.
globalThis.window = globalThis;
globalThis.location = { search: '', href: 'http://x/', pathname: '/' };
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
// Universal no-op proxy for the DOM: the wear-atlas canvas is bake-time
// only and never serialized (bins carry sharpRefs; the atlas regenerates
// at replay), so absorbing every 2d call is exact for this pipeline.
const noop = () => stub;
const stub = new Proxy(noop, {
  get: (t, k) => (k === Symbol.toPrimitive ? () => 0 : stub),
  apply: () => stub,
  set: () => true,
});
globalThis.document = stub;

const { buildWeaponMeshes } = await import('../client/src/entities/viewmodel/weaponsGeo.ts');
const { bakeVertexAO, serializeBakedAO } = await import('../client/src/effects/vertexAO.ts');
const { setTreeFrozen } = await import('../client/src/entities/viewmodel/vmMerge.ts');

const only = process.argv[2] !== undefined ? Number(process.argv[2]) : null;
const g = new Group();
const { weapons } = buildWeaponMeshes(g, () => -0.3);
let wrote = 0;
for (const [wt, w] of weapons) {
  if (only !== null && wt !== only) { continue; }
  // belt and braces: bakeVertexAO self-unfreezes since the 12-19 fix,
  // but an explicit unfreeze keeps this harness correct even if that
  // logic ever moves.
  setTreeFrozen(w, false);
  w.updateWorldMatrix(true, true);
  await bakeVertexAO(w, { grime: true });
  const dump = { wt, ...serializeBakedAO(w) };
  const gz = gzipSync(Buffer.from(JSON.stringify(dump)), { level: 9 });
  writeFileSync(`client/src/assets/weapons/w${wt}_ao.bin`, gz);
  let flat = 0, lit = 0;
  for (const m of dump.meshes) {
    const a = m?.attrs?.color?.data;
    if (!a || !a.length) { continue; }
    lit += 1;
    let mn = 1, mx = 0;
    for (let i = 0; i < a.length; i += 3) { if (a[i] < mn) { mn = a[i]; } if (a[i] > mx) { mx = a[i]; } }
    if (mn <= 0.26 && (mx - mn) < 0.001) { flat += 1; }
  }
  console.warn(`w${wt}_ao.bin ${(gz.byteLength / 1024).toFixed(1)}KB  lit=${lit} flat=${flat}`);
  wrote += 1;
}
console.warn(`regenerated ${wrote} bins`);
process.exit(0);
