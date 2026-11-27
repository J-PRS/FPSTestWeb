/* oxlint-disable typescript/no-explicit-any -- Manifold WASM handles */
// gunlab mesh-surgery cluster - union preview / shell carve / metal
// A-B, split from gunlab.ts for the file-length cap. All toggle state
// (unionOn/unioned/shellOn/shelled/metalOn/metaled/maniMod) is
// cluster-local module state: the lab is single-instance, so the
// module IS the owner.
import * as THREE from 'three';
import { mergeVertices, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import ManifoldModuleFactory from 'manifold-3d';
import manifoldWasmUrl from 'manifold-3d/manifold.wasm?url';
import { bakeVertexAO, enhanceWeaponMaterial } from '../effects/vertexAO.js';
import { metalMat } from '../entities/procMetal.js';
import type { ViewModel } from '../entities/ViewModel.js';

export function maniFlags(): { unionOn: boolean; shellOn: boolean; metalOn: boolean } {
  return { unionOn, shellOn, metalOn };
}

export interface ManiDeps {
  vm: ViewModel;
  state: { wt: number };
  archiveGroup: () => THREE.Group | null;
}

// --- union preview ---
// CSG-weld the active weapon's lit meshes into one solid: parts that
// cross get real intersection geometry, which is what the AO ray bake
// and the bevel-edge shader both need to stop reading part seams as
// wear. Toggles the group between unioned shell and authored parts.
let unionOn = false;
let unioned: { mesh: THREE.Mesh; hidden: THREE.Object3D[] } | null = null;
// Manifold (WASM) - guaranteed-watertight booleans, unlike three-bvh-csg
// which shreds on coplanar/sliver inputs. Loaded lazily on first toggle.
let maniMod: any = null;
async function mani(): Promise<any> {
  if (!maniMod) {
    // oxlint-disable-next-line new-cap -- WASM module factory, not a ctor
    maniMod = await (ManifoldModuleFactory as any)({ locateFile: () => manifoldWasmUrl });
    maniMod.setup();
  }
  return maniMod;
}
// Collect a group's lit meshes as Manifold solids in GROUP space -
// shared input for both the union preview and the shell carve.
async function manifoldParts(g: THREE.Group): Promise<{ Manifold: any; parts: THREE.Mesh[]; manis: any[]; rejected: number; inV: number; inT: number }> {
  const { Manifold, Mesh: MMesh } = await mani();
  g.updateWorldMatrix(true, true);
  const parts: THREE.Mesh[] = [];
  g.traverse((o): void => {
    const m = o as THREE.Mesh;
    if (m.isMesh && (m.material as THREE.Material).type !== 'MeshBasicMaterial') {parts.push(m);}
  });
  const inv = g.matrixWorld.clone().invert();
  const manis: any[] = [];
  const kept: THREE.Mesh[] = [];
  let inV = 0, inT = 0, rejected = 0;
  for (const m of parts) {
    // Strip baked attrs BEFORE welding - mergeVertices only merges verts
    // whose whole attribute set matches, and per-vertex AO/wear differs,
    // so nothing welded and every part read as non-manifold.
    const stripped = m.geometry.clone().applyMatrix4(inv.clone().multiply(m.matrixWorld));
    for (const name of Object.keys(stripped.attributes)) {if (name !== 'position') {stripped.deleteAttribute(name);}}
    const geo = mergeVertices(stripped);
    if (!geo.index) {geo.setIndex([...Array(geo.attributes.position!.count).keys()]);}
    inV += geo.attributes.position!.count;
    inT += geo.index!.count / 3;
    try {
      manis.push(new Manifold(new MMesh({
        numProp: 3,
        vertProperties: (geo.attributes.position!.array as Float32Array).slice(),
        triVerts: new Uint32Array(geo.index!.array as ArrayLike<number>),
      })));
      kept.push(m);
    } catch (error) {
rejected += 1;
      console.warn(`[union] part ${parts.indexOf(m)} (${m.geometry.type}) not manifold:`, error);
    }
    geo.dispose();
  }
  return { Manifold, parts: kept, manis, rejected, inV, inT };
}

// Manifold mesh → BufferGeometry (group space). Keeps Manifold's shared
// vertex pool INDEXED - going non-indexed forces flat facet normals, and
// curved tubes (mkTube/cylinders) shade faceted. toCreasedNormals then
// splits only at real creases: tube segments smooth, box edges stay hard.
function maniToGeo(om: any): THREE.BufferGeometry {
  const np = om.numProp;
  const verts = new Float32Array(om.numVert * 3);
  for (let v = 0; v < om.numVert; v += 1) { verts[v * 3] = om.vertProperties[v * np]!; verts[v * 3 + 1] = om.vertProperties[v * np + 1]!; verts[v * 3 + 2] = om.vertProperties[v * np + 2]!; }
  const ni = new THREE.BufferGeometry();
  ni.setAttribute('position', new THREE.BufferAttribute(verts, 3));
  ni.setIndex(new THREE.BufferAttribute(new Uint32Array(om.triVerts), 1));
  return toCreasedNormals(ni, Math.PI / 3); // 60° - tube facets (~20-36°) smooth, 90° edges hard
}

export async function unionToggle(deps: ManiDeps): Promise<void> {
  const g = deps.vm.weapons.get(deps.state.wt);
  if (!g) {return;}
  if (unionOn && unioned) {
    g.remove(unioned.mesh);
    unioned.mesh.geometry.dispose();
    (unioned.mesh.material as THREE.Material).dispose();
    for (const o of unioned.hidden) {o.visible = true;}
    unioned = null;
    unionOn = false;
    return;
  }
  const t0 = performance.now();
  const { Manifold, parts, manis, rejected, inV, inT } = await manifoldParts(g);
  if (manis.length === 0) {return;}
  // oxlint-disable-next-line init-declarations -- assigned later
  let solid!: any;
  try {
    solid = Manifold.union(manis);
    if (solid.isEmpty()) { console.warn('[union] empty result'); return; }
  } catch (error) { console.warn('[union] manifold failed:', error); return; }
  const om = solid.getMesh();
  console.log(`[union] w${deps.state.wt}: ${parts.length} parts (${rejected} rejected) - ${inV}v/${inT}t in → ${om.numVert}v/${om.triVerts.length / 3}t out, ${(performance.now() - t0).toFixed(0)}ms`);
  const ni = maniToGeo(om);
  for (const mm of manis) {mm.delete?.();}
  solid.delete?.();
  // Clone material - shared bodyMat's wearTex must not be retargeted -
  // and run the wear/grunge/edge bake so the shell matches the parts.
  const umat = (parts[0]!.material as THREE.Material).clone();
  // clone() copies userData - including __grunge, which would make
  // enhanceWeaponMaterial skip injecting the procedural shader.
  delete umat.userData.__grunge;
  const out = new THREE.Mesh(ni, umat);
  const wrap = new THREE.Group();
  wrap.add(out); // identity transform: geometry is already in g-space
  // Manifold output IS watertight, so the full raycast AO bake is safe
  // here (this was the original point of the union preview anyway).
  bakeVertexAO(wrap);
  const hidden: THREE.Object3D[] = [];
  g.traverse((o): void => { const m = o as THREE.Mesh; if (m.isMesh && (m.material as THREE.Material).type !== 'MeshBasicMaterial') { m.visible = false; hidden.push(m); } });
  g.add(out);
  unioned = { mesh: out, hidden };
  unionOn = true;
}

// --- shell: the fake union ---
// Subtract every other part from each part (part_i - union(rest)) - the
// intersection curves become REAL verts, so the bake's merged occluder
// reads like the union shell while every part keeps its own material
// and geometry identity. Toggle restores the authored buffers - no
// rebake needed, the originals kept their bake.
let shellOn = false;
const shelled = new Map<THREE.Mesh, THREE.BufferGeometry>();

export function unshell(): void {
  for (const [m, orig] of shelled) { m.geometry.dispose(); m.geometry = orig; }
  shelled.clear();
  shellOn = false;
}

export async function shellToggle(deps: ManiDeps): Promise<void> {
  const g = deps.vm.weapons.get(deps.state.wt);
  if (!g) {return;}
  if (shellOn) {unshell(); return;}
  const t0 = performance.now();
  const { Manifold, parts, manis, rejected } = await manifoldParts(g);
  if (manis.length < 2) {return;} // a lone part has nothing to carve against
  g.updateWorldMatrix(true, true);
  let carved = 0, outT = 0;
  for (let i = 0; i < manis.length; i += 1) {
    const m = parts[i]!;
    const rest = Manifold.union(manis.filter((_, j): boolean => j !== i));
    const cut = manis[i].subtract(rest);
    rest.delete?.();
    const om = cut.getMesh();
    cut.delete?.();
    if (om.numVert === 0) {continue;} // fully buried part - keep it authored
    // Manifold works in group space; swap back into this mesh's local
    // frame so its own transform keeps applying.
    const geo = maniToGeo(om);
    geo.applyMatrix4(m.matrixWorld.clone().invert().multiply(g.matrixWorld));
    if (!shelled.has(m)) {shelled.set(m, m.geometry);}
    m.geometry = geo;
    outT += om.triVerts.length / 3;
carved += 1;
  }
  for (const mm of manis) {mm.delete?.();}
  if (carved === 0) {return;}
  shellOn = true;
  // Occluder is now the trimmed surface - union-quality AO on authored
  // parts. Rejected/non-manifold parts stay as-is in the merge.
  bakeVertexAO(g);
  console.log(`[shell] w${deps.state.wt}: carved ${carved}/${manis.length} parts (${rejected} rejected) → ${outT}t, ${(performance.now() - t0).toFixed(0)}ms`);
}

// --- metal: procMetal A/B ---
// Swaps the active pick's Lambert bodies for the metalMat recipe -
// Lambert can't show specular, so this is the whole point of the toggle.
// Fresh Standard mats get the wear/grunge shader re-injected (that's
// what sells worn metal vs flat plastic). Stash + restore like shell.
let metalOn = false;
const metaled = new Map<THREE.Mesh, THREE.Material>();
const metalCache = new Map<THREE.Material, THREE.MeshStandardMaterial>();
function metalFor(src: THREE.Material): THREE.MeshStandardMaterial {
  let m = metalCache.get(src);
  if (!m) {
    const l = src as THREE.MeshLambertMaterial;
    m = metalMat(l.color?.getHex() ?? 0x3A_40_48);
    if (l.emissive) {m.emissive.copy(l.emissive);} // Lambert fakes ambient via emissive - carry it
    enhanceWeaponMaterial(m);
    metalCache.set(src, m);
  }
  return m;
}
export function unmetal(): void {
  for (const [m, orig] of metaled) {m.material = orig;}
  metaled.clear();
  metalOn = false;
}
export function metalToggle(deps: ManiDeps): void {
  const g = deps.archiveGroup() ?? deps.vm.weapons.get(deps.state.wt);
  if (!g) {return;}
  if (metalOn) {unmetal(); return;}
  let n = 0;
  g.traverse((o): void => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || (m.material as THREE.Material).type !== 'MeshLambertMaterial') {return;}
    if (!metaled.has(m)) {metaled.set(m, m.material as THREE.Material);}
    m.material = metalFor(m.material as THREE.Material);
n += 1;
  });
  if (n === 0) {return;}
  metalOn = true;
}

