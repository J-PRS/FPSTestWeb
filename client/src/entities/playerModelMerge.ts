/** Atlas/rigid merge cluster - the per-model bake math extracted out of
 *  PlayerModel: merge scoping, rigid accessory folding, winding flips,
 *  tint attrs, AO bake, bucket merge. All pure module functions over
 *  explicit params - no instance state. */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { bakeVertexAO } from '../effects/vertexAO.js';
import { ChildLogger } from '../core/Logger.js';

const logger = new ChildLogger('PlayerModel');

export const ATLAS_BLACK = true;
export const ATLAS_BLACK_LIT = typeof window.location !== 'undefined' && new URLSearchParams(window.location.search).get('atlaslit') !== '0';

/** Culling bounds for skinned meshes without the applyBoneTransform
 *  bake (three walks every vert through every bone - ~7% of a throttled
 *  profile). Bind-pose geometry sphere + anim-travel pad is equivalent:
 *  the bake it replaced ran at load pose ≈ bind pose anyway. */
/** Quantized rigs store position/normal as integer arrays (u16 + a node
 *  dequantize scale, or normalized u16). applyMatrix4 writes transformed
 *  values back into the int array - verts snap to integers and clamp at
 *  65535, collapsing the merged body. Convert to Float32 before the bake. */
export function denormGeo(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const DIV: Record<string, number> = {
    Uint8Array: 255, Int8Array: 127, Uint16Array: 65_535, Int16Array: 32_767,
    Uint32Array: 4_294_967_295, Int32Array: 2_147_483_647,
  };
  for (const name of Object.keys(g.attributes)) {
    const a = g.getAttribute(name) as THREE.BufferAttribute;
    const arr = a.array;
    if (!arr || arr instanceof Float32Array || (a as unknown as { isInterleavedBufferAttribute?: boolean }).isInterleavedBufferAttribute) {continue;}
    // Normalized attrs divide by the type max; plain int attrs keep value.
    const div = a.normalized ? (DIV[arr.constructor.name] ?? 1) : 1;
    const n = a.count * a.itemSize, src = arr as unknown as number[];
    const f = new Float32Array(n);
    for (let i = 0; i < n; i += 1) {f[i] = src[i]! / div;}
    g.setAttribute(name, new THREE.BufferAttribute(f, a.itemSize));
  }
  return g;
}

export function cheapSkinnedBounds(sm: THREE.SkinnedMesh): void {
  const g = sm.geometry;
  if (!g.boundingSphere) {g.computeBoundingSphere();}
  if (!sm.boundingSphere) {sm.boundingSphere = new THREE.Sphere();}
  sm.boundingSphere.copy(g.boundingSphere!);
  // Bind-pose bounds under-cover animation: a run/jet swing carries
  // verts ~1.5-2m past the load pose - the old +0.6 pad frustum-culled
  // remotes the moment they animated. +2.5 keeps culling honest and the
  // mesh visible in every pose.
  sm.boundingSphere.radius += 2.5;
}

/** Merge scope: deepest common ancestor chain of the atlas parts plus
 *  the consumed set. A part whose chain contains an ANIMATED node
 *  strictly between it and the anchor stays split - its transform
 *  isn't constant. Which parts merge is per-instance state (blocked
 *  parents), but the merged OUTPUT is identical per variant. */
export function resolveMergeScope(animations: THREE.AnimationClip[], parts: THREE.SkinnedMesh[]): { anchor: THREE.Object3D; consumed: Set<THREE.SkinnedMesh> } | null {
  const animated = new Set<string>();
  for (const clip of animations) {
    for (const t of clip.tracks) {animated.add(t.name.split('.')[0]!);}
  }
  // Deepest common ancestor - first part's chain, intersected in order.
  let anchor: THREE.Object3D | null = null;
  const chains = parts.map((sm): THREE.Object3D[] => {
    const c: THREE.Object3D[] = [];
    for (let p: THREE.Object3D | null = sm.parent; p; p = p.parent) {c.unshift(p);}
    return c;
  });
  const first = chains[0]!;
  for (let i = 0; i < first.length; i += 1) {
    if (chains.every((c): boolean => c[i] === first[i])) {anchor = first[i]!;} else {break;}
  }
  if (!anchor) {return null;}
  const consumed = new Set<THREE.SkinnedMesh>();
  for (const sm of parts) {
    let blocked = false;
    for (let p: THREE.Object3D | null = sm.parent; p && p !== anchor; p = p.parent) {
      if (animated.has(p.name)) {blocked = true; break;}
    }
    if (!blocked) {consumed.add(sm);}
  }
  return { anchor, consumed };
}

/** Texture-sheet path: the bake shipped {v}.webp (ao-albedo+wear) and
 *  {v}_fx.webp (grime/edge/tint) on the geometry's userData - pin them
 *  where enhanceWeaponMaterial's hooks already look. Absent = vertex
 *  attrs carry everything, nothing changes. */
export function pinSheetTextures(mat: THREE.MeshLambertMaterial, merged: THREE.BufferGeometry): void {
  const aoT = merged.userData.__aoTex as THREE.Texture | null | undefined;
  const fxT = merged.userData.__fxTex as THREE.Texture | null | undefined;
  if (!aoT) {return;}
  mat.map = aoT; // AO-modulated albedo replaces the vertex color
  mat.userData.__wearTex = aoT; // wear lives in .a
  mat.userData.__grimeTex = fxT ?? null; // grime R + edge G + tint B
  merged.userData.__keepUv = true;
}

export interface RigidFoldCtx {
  boneSet: Set<THREE.Object3D>;
  boneByName: Map<string, { bone: THREE.Bone; idx: number }>;
  boneIndex: Map<THREE.Object3D, number>;
  animated: Set<string>;
  buckets: Map<string, { mat: THREE.Material; geos: THREE.BufferGeometry[] }>;
  consumed: THREE.Mesh[];
  T: THREE.Matrix4;
  Ainv: THREE.Matrix4;
  skeleton: THREE.Skeleton;
  model: THREE.Object3D;
}

/** Fold one rigid mesh into its material bucket. Bone-ancestor rule:
 *  nearest ancestor that IS a skeleton bone OR shares its name; any
 *  ANIMATED node strictly between the mesh and the bone blocks the
 *  fold - its transform isn't constant. Anchor-space bake, same
 *  convention as the atlas merge - skinIndex=B makes the output
 *  B_now x B_bind^-1 x meshWorld x v = the rigid node's exact world
 *  path. */
export function foldOneRigid(rm: THREE.Mesh, ctx: RigidFoldCtx): void {
  if (!rm.isMesh || (rm as THREE.SkinnedMesh).isSkinnedMesh || ctx.consumed.includes(rm)) {return;}
  const rmMats = Array.isArray(rm.material) ? rm.material : [rm.material];
  if (!Array.isArray(rm.material) && (rm.material as THREE.Material).userData.atlasMat === true) {return;} // atlas part handled by the skinned merge
  const boneIdx = resolveBoneAnchor(rm, ctx);
  if (boneIdx === null) {return;}
  // Multi-material parts split per material first - bot variants ship
  // 20-40-slot rigs whose every slot was a draw call when the array
  // material skipped the fold entirely. Pieces bucket by their own
  // single material like any single-material rigid.
  const pieces = rmMats.length === 1
    ? [{ materialIndex: 0, geometry: rm.geometry }]
    : (splitGeometryByMaterial(rm.geometry, rmMats) ?? []);
  let folded = false;
  for (const piece of pieces) {
    const mat = rmMats[piece.materialIndex];
    if (!mat || (mat.userData.atlasMat === true)) {continue;}
    foldRigidPiece(mat, piece.geometry, rm, boneIdx, ctx);
    folded = true;
  }
  if (folded) {ctx.consumed.push(rm);}
}

/** Bake one single-material rigid piece into its material bucket -
 *  anchor-space transform, winding flip on mirrors, skin stamp. */
function foldRigidPiece(
  mat: THREE.Material,
  pieceGeo: THREE.BufferGeometry,
  rm: THREE.Mesh,
  boneIdx: number,
  ctx: RigidFoldCtx,
): void {
  const key = `${mat.uuid}|${Object.keys(pieceGeo.attributes).toSorted().join(',')}|${pieceGeo.index ? 'i' : 'n'}`;
  const b = ctx.buckets.get(key) ?? { mat, geos: [] };
  const g = denormGeo(pieceGeo.clone());
  g.applyMatrix4(ctx.T.copy(ctx.Ainv).multiply(rm.matrixWorld));
  if (ctx.T.determinant() < 0) {flipWinding(g);} // mirrored rigid part - flip winding like the atlas merge
  stampSkin(g, boneIdx);
  b.geos.push(g);
  ctx.buckets.set(key, b);
}

/** Bone-ancestor rule: nearest ancestor that IS a skeleton bone OR
 *  shares its name; any ANIMATED node strictly between the mesh and
 *  the bone blocks the fold - its transform isn't constant. */
export function resolveBoneAnchor(rm: THREE.Mesh, ctx: RigidFoldCtx): number | null {
  for (let p: THREE.Object3D | null = rm.parent; p && p !== ctx.model; p = p.parent) {
    if (ctx.boneSet.has(p)) {return ctx.boneIndex.get(p)!;}
    if (ctx.boneByName.has(p.name)) {return ctx.boneByName.get(p.name)!.idx;}
    if (ctx.animated.has(p.name)) {return null;}
  }
  return null;
}

/** Mirror flip: indexed geos swap index order; non-indexed swap vertex
 *  order across every attribute. */
export function mirrorFlip(g: THREE.BufferGeometry): void {
  if (g.getIndex()) {flipWinding(g); return;}
  for (const a of Object.values(g.attributes) as THREE.BufferAttribute[]) {
    for (let i = 0; i < a.count; i += 3) {
      for (let c = 0; c < a.itemSize; c += 1) {
        const t = a.getComponent(i + 1, c);
        a.setComponent(i + 1, c, a.getComponent(i + 2, c));
        a.setComponent(i + 2, c, t);
      }
    }
  }
}

/** Same wear bake the weapons get - run pre-stash so the cached clone
 *  carries baked attrs and a second player of this variant pays zero
 *  bake (was re-baking per model = seconds each). The darkening pulls
 *  back toward authored color - full-strength AO paints joints/
 *  underlaps as void-black blotches on an organic body; the floor
 *  keeps crevice shading without glitch-read. */
export async function bakeBodyAO(merged: THREE.BufferGeometry, mat: THREE.Material, auth: Float32Array): Promise<void> {
  const bakeWrap = new THREE.Group();
  bakeWrap.add(new THREE.Mesh(merged, mat));
  await bakeVertexAO(bakeWrap, { grime: false, wearBoost: 0.2, edgeAngle: 28 });
  const col = merged.getAttribute('color') as THREE.BufferAttribute | undefined;
  if (!col) {return;}
  for (let i = 0; i < col.count * 3; i += 1) {
    col.array[i] = Math.max(auth[i]! * 0.55, auth[i]! * 0.6 + col.array[i]! * 0.4);
  }
  col.needsUpdate = true;
}

/** Per-geometry team tint pass - masked verts lerp from authored color
 *  toward the team tint; unmasked stay authored. */
export function tintGeo(g: THREE.BufferGeometry, tint: THREE.Color | null): void {
  const auth = g.userData.authColor as Float32Array | undefined;
  const mask = g.userData.tintMask as Float32Array | undefined;
  const attr = g.getAttribute('color') as THREE.BufferAttribute | undefined;
  if (!auth || !mask || !attr) {return;}
  const arr = attr.array as Float32Array;
  const tc = tint ? [tint.r, tint.g, tint.b] : null;
  for (let i = 0; i < mask.length; i += 1) {
    const t = mask[i]! * 0.7;
    for (let c = 0; c < 3; c += 1) {
      const a = auth[i * 3 + c]!;
      arr[i * 3 + c] = tc ? a + (tc[c]! - a) * t : a;
    }
  }
  attr.needsUpdate = true;
}

/** Rebuild authColor/tintMask across the merge for setTeamTint. */
export function rebuildTintAttrs(merged: THREE.BufferGeometry, geosSrc: THREE.BufferGeometry[]): { auth: Float32Array; mask: Float32Array } {
  const nv = merged.getAttribute('position').count;
  const auth = new Float32Array(nv * 3);
  const mask = new Float32Array(nv);
  let vo = 0;
  for (const src of geosSrc) {
    const a = src.userData.authColor as Float32Array | undefined;
    const mk = src.userData.tintMask as Float32Array | undefined;
    const n = src.getAttribute('position').count;
    if (a) {auth.set(a, vo * 3);}
    if (mk) {mask.set(mk, vo);}
    vo += n;
  }
  return { auth, mask };
}

export function flipWinding(g: THREE.BufferGeometry): void {
  const idx = g.getIndex();
  if (!idx) {return;}
  for (let i = 0; i < idx.count; i += 3) {
    const tmp = idx.getX(i + 1);
    idx.setX(i + 1, idx.getX(i + 2)); idx.setX(i + 2, tmp);
  }
}

export function stampSkin(g: THREE.BufferGeometry, boneIdx: number): void {
  const nv = g.getAttribute('position').count;
  const skinIdx = new Uint16Array(nv * 4);
  const skinW = new Float32Array(nv * 4);
  for (let i = 0; i < nv; i += 1) {skinIdx[i * 4] = boneIdx; skinW[i * 4] = 1;}
  g.setAttribute('skinIndex', new THREE.BufferAttribute(skinIdx, 4));
  g.setAttribute('skinWeight', new THREE.BufferAttribute(skinW, 4));
}

/** One bucket's merged mesh - null on attribute mismatch (the whole
 *  model stays split; the caller aborts before any part leaves the
 *  scene). baseGeo stash must be the merged BASE geo - if lod1 was
 *  already applied, current geometry is the decimated one. */
export function planBucketMerge(grp: THREE.SkinnedMesh[]): THREE.SkinnedMesh | null {
  const geo = mergeGeometries(grp.map((s): THREE.BufferGeometry => s.geometry), false);
  if (!geo) {return null;}
  const mm = new THREE.SkinnedMesh(geo, grp[0]!.material);
  mm.name = `merged:${grp[0]!.name}+${grp.length - 1}`;
  mm.bind(grp[0]!.skeleton, grp[0]!.bindMatrix.clone());
  mm.castShadow = grp[0]!.castShadow;
  mm.receiveShadow = grp[0]!.receiveShadow;
  mm.frustumCulled = grp[0]!.frustumCulled;
  if (grp.some((s): boolean => Boolean(s.userData.baseGeo))) {
    const base = mergeGeometries(grp.map((s): THREE.BufferGeometry => (s.userData.baseGeo as THREE.BufferGeometry) ?? s.geometry), false);
    if (base) {mm.userData.baseGeo = base;}
  }
  cheapSkinnedBounds(mm);
  mm.userData.srcParent = grp[0]!.parent;
  return mm;
}

/** Merge-bucket key for one part. Skeleton identity is part of the
 *  bucket: a multi-skin GLB (class_heavy ships 5 meshes each with its
 *  own skin) merged into one mesh can only bind ONE skeleton, so the
 *  rest deform against foreign bones. Same-skeleton parts still merge
 *  (the draw-call win); cross-skeleton parts stay split. Null = a
 *  multi-material part, which leaves the whole model split. */
export function mergeKey(sm: THREE.SkinnedMesh): string | null {
  const mats = Array.isArray(sm.material) ? sm.material : [sm.material];
  if (mats.length !== 1) {return null;}
  const m = mats[0]!;
  return [
    m.name, m.type,
    sm.skeleton?.uuid ?? '',
    sm.bindMatrix.elements.join(','),
    sm.position.toArray().join(','), sm.quaternion.toArray().join(','), sm.scale.toArray().join(','),
    sm.parent?.uuid ?? '',
  ].join('|');
}

export function pickAtlasMaterial(parts: THREE.SkinnedMesh[]): THREE.Material {
  if (!ATLAS_BLACK) {return (parts[0]!.material as THREE.Material).clone();}
  return ATLAS_BLACK_LIT
    ? new THREE.MeshStandardMaterial({ color: 0x33_33_33, roughness: 1, metalness: 0, name: 'atlas-black' })
    : new THREE.MeshBasicMaterial({ color: 0x00_00_00, name: 'atlas-black' });
}

// GLTFLoader sanitizes names ('Palm2.R' -> 'Palm2R'); the Quaternius
// rigs put the grip in FistR.
const GRIP_R_NORM = new Set(['defhandr', 'fistr', 'handr', 'handright', 'rigpistolright', 'rigarmright3', 'basehumanrpalm']);
export function isGripBoneR(raw: string, nb: string): boolean {
  return raw === 'Palm2R' || GRIP_R_NORM.has(nb);
}

// Foregrip palm - palm-line mounts orient the barrel along
// grip->foregrip, so both hands must resolve.
const GRIP_L_NORM = new Set(['defhandl', 'fistl', 'handl', 'handleft', 'rigarmleft3', 'rigleftpistol', 'basehumanlpalm']);
export function isGripBoneL(raw: string, nb: string): boolean {
  return raw === 'Palm2L' || GRIP_L_NORM.has(nb);
}

export function logModelBox(size: THREE.Vector3, min: THREE.Vector3, max: THREE.Vector3): void {
  logger.debug(`Model bounding box: size=(${size.x.toFixed(2)},${size.y.toFixed(2)},${size.z.toFixed(2)}) min=(${min.x.toFixed(2)},${min.y.toFixed(2)},${min.z.toFixed(2)}) max=(${max.x.toFixed(2)},${max.y.toFixed(2)},${max.z.toFixed(2)})`);
}

// Vertexized body material - class rigs ship 3 color/rough/metal-only
// materials ('armor'/'dark'/'accent') whose ONLY differences are three
// scalar uniforms. Baking them into per-vertex attributes lets the whole
// body merge into ONE skinned draw call (~2 draws saved per remote ×2
// more in the shadow pass). customProgramCacheKey is constant so every
// remote's clone shares one program; uniforms stay per-model so damage
// flash / rim / tint still act per player.
export function makeAtlasMat(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ name: 'atlas', vertexColors: true, roughness: 1, metalness: 1 });
  m.userData.atlasMat = true; // PlayerMats skips tint - it rides the attr
  m.onBeforeCompile = (sh): void => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aRough;\nattribute float aMetal;\nvarying float vRough;\nvarying float vMetal;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRough = aRough;\nvMetal = aMetal;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vRough;\nvarying float vMetal;')
      .replace('float roughnessFactor = roughness;', 'float roughnessFactor = vRough;')
      // Retro armor is matte, not metallic - clamp spec sheen so panels
      // read as painted steel plates, not polished plastic.
      .replace('float metalnessFactor = metalness;', 'float metalnessFactor = min(vMetal, 0.15);')
      // Fresnel rim on top of emissive - one dot product; silhouette
      // separation is functional on low-detail armor (CHEAP_GFX #4).
      // Cool tint stays neutral so team rims still own the hue read.
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        {
          float fr = pow(1.0 - saturate(dot(normalize(vNormal), normalize(vViewPosition))), 3.0);
          totalEmissiveRadiance += vec3(0.35, 0.55, 0.85) * fr * 0.10;
        }`);
  };
  m.customProgramCacheKey = (): string => 'atlasbody';
  return m;
}

/** Bake a color/rough/metal-only material's three scalars into geometry
 *  attributes; authColor + tintMask stash let setTeamTint rewrite the
 *  attr later (armor verts lerp, dark/accent stay authored). */
export function vertexizeGeo(g: THREE.BufferGeometry, m: THREE.MeshStandardMaterial): void {
  const n = g.getAttribute('position').count;
  const col = new Float32Array(n * 3);
  const rg = new Float32Array(n);
  const mt = new Float32Array(n);
  const mask = new Float32Array(n).fill(m.name === 'armor' ? 1 : 0);
  for (let i = 0; i < n; i += 1) {
    col[i * 3] = m.color.r; col[i * 3 + 1] = m.color.g; col[i * 3 + 2] = m.color.b;
    rg[i] = m.roughness; mt[i] = m.metalness;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('aRough', new THREE.BufferAttribute(rg, 1));
  g.setAttribute('aMetal', new THREE.BufferAttribute(mt, 1));
  g.userData.authColor = col.slice();
  g.userData.tintMask = mask;
}

/** Indexed split pieces share the source attribute arrays and rebuild
 *  only the index from the material's spans. */
function buildIndexedSub(
  geo0: THREE.BufferGeometry,
  idxSrc: NonNullable<THREE.BufferAttribute['array']>,
  spans: { start: number; count: number }[],
): THREE.BufferGeometry {
  const sub = new THREE.BufferGeometry();
  for (const [name, attr] of Object.entries(geo0.attributes)) {sub.setAttribute(name, attr as THREE.BufferAttribute);}
  const IndexCtor = idxSrc.constructor as new (arr: number[]) => NonNullable<typeof idxSrc>;
  const indices: number[] = [];
  for (const span of spans) {
    for (let k = 0; k < span.count; k += 1) {indices.push(idxSrc[span.start + k]!);}
  }
  sub.setIndex(new THREE.BufferAttribute(new IndexCtor(indices), 1));
  return sub;
}

/** Copy non-indexed vertex spans of every attribute into compacted
 *  arrays on dst - component-wise reads survive interleaved sources. */
function copyAttributeSpans(
  srcGeo: THREE.BufferGeometry,
  dst: THREE.BufferGeometry,
  spans: { start: number; count: number }[],
  total: number,
): void {
  for (const [name, attr0] of Object.entries(srcGeo.attributes)) {
    const attr = attr0 as THREE.BufferAttribute;
    const size = attr.itemSize;
    const ArrType = (attr.array ? attr.array.constructor : Float32Array) as new (n: number) => Float32Array;
    const arr = new ArrType(total * size);
    let o = 0;
    for (const span of spans) {
      for (let v = 0; v < span.count; v += 1) {
        const vi = span.start + v;
        arr[o] = attr.getX(vi); o += 1;
        if (size > 1) {arr[o] = attr.getY(vi); o += 1;}
        if (size > 2) {arr[o] = attr.getZ(vi); o += 1;}
        if (size > 3) {arr[o] = attr.getW(vi); o += 1;}
      }
    }
    dst.setAttribute(name, new THREE.BufferAttribute(arr, size, attr.normalized));
  }
}

/** Concatenate already-compacted piece geometries' attributes in piece
 *  order - the reassembly half of consolidation. */
function concatPieceAttributes(
  pieces: { geometry: THREE.BufferGeometry }[],
  dst: THREE.BufferGeometry,
  attrNames: string[],
  total: number,
): void {
  for (const name of attrNames) {
    const first = pieces[0]!.geometry.getAttribute(name) as THREE.BufferAttribute;
    const size = first.itemSize;
    const ArrType = (first.array ? first.array.constructor : Float32Array) as new (n: number) => Float32Array;
    const arr = new ArrType(total * size);
    let o = 0;
    for (const piece of pieces) {
      const pa = piece.geometry.getAttribute(name) as THREE.BufferAttribute;
      for (let v = 0; v < pa.count; v += 1) {
        arr[o] = pa.getX(v); o += 1;
        if (size > 1) {arr[o] = pa.getY(v); o += 1;}
        if (size > 2) {arr[o] = pa.getZ(v); o += 1;}
        if (size > 3) {arr[o] = pa.getW(v); o += 1;}
      }
    }
    dst.setAttribute(name, new THREE.BufferAttribute(arr, size, first.normalized));
  }
}

/** Split one multi-material geometry into per-material-index geometries
 *  by compacting each group's vertex spans. Every attribute rides along
 *  (position/normal/uv/skinIndex/skinWeight) keeping its source array
 *  type - integral floats survive integer attrs. Indexed geometries
 *  share the clone's attributes and only rebuild the index; non-indexed
 *  copy spans component-wise (survives interleaved attrs). Returns null
 *  when the geometry has no usable groups. Pure - input untouched. */
export function splitGeometryByMaterial(
  geo0: THREE.BufferGeometry,
  mats: THREE.Material[],
  remap?: number[],
): { materialIndex: number; geometry: THREE.BufferGeometry }[] | null {
  if (geo0.groups.length === 0) {return null;}
  const splits = new Map<number, { start: number; count: number }[]>();
  for (const g of geo0.groups) {
    const mi = remap ? (remap[g.materialIndex ?? 0] ?? 0) : (g.materialIndex ?? 0);
    if (!mats[mi]) {continue;}
    const arr = splits.get(mi) ?? [];
    arr.push({ start: g.start, count: g.count });
    splits.set(mi, arr);
  }
  if (splits.size === 0) {return null;}
  const idxSrc = geo0.index ? geo0.index.array : null;
  const out: { materialIndex: number; geometry: THREE.BufferGeometry }[] = [];
  for (const [mi, spans] of splits) {
    const sub = new THREE.BufferGeometry();
    if (idxSrc) {
      out.push({ materialIndex: mi, geometry: buildIndexedSub(geo0, idxSrc, spans) });
      continue;
    } else {
      let total = 0;
      for (const sp of spans) {total += sp.count;}
      copyAttributeSpans(geo0, sub, spans, total);
    }
    out.push({ materialIndex: mi, geometry: sub });
  }
  return out;
}

/** Consolidate one multi-material geometry's groups by material: vertex
 *  spans reorder so each DISTINCT material index holds one contiguous
 *  group, and the material array dedupes to match. A 24-slot hull part
 *  with 4 real materials drops from 24 draw calls to 4 without touching
 *  the scene graph, skeleton binding, or bone anchors - pure geometry
 *  rewrite, valid for skinned and rigid parts alike. Returns null when
 *  there is nothing to consolidate. Input geometry is untouched. */
/** Material signature for consolidation - two slots that render
 *  identically (flat-color bots repeat the same handful of Lambert
 *  params across dozens of exporter-sharded slots) merge into one. */
function consolidateMatKey(m: THREE.Material): string {
  const std = m as THREE.MeshStandardMaterial;
  return [
    m.type,
    std.color ? std.color.getHexString() : '-',
    std.emissive ? std.emissive.getHexString() : '-',
    std.map ? std.map.uuid : '-',
    String(std.roughness ?? ''), String(std.metalness ?? ''),
    String(m.side), m.transparent ? 't' : 'o', String(m.opacity),
  ].join('|');
}

export function consolidateGeometryByMaterial(
  geo0: THREE.BufferGeometry,
  mats: THREE.Material[],
): { geometry: THREE.BufferGeometry; materials: THREE.Material[] } | null {
  const canonMats: THREE.Material[] = [];
  const canonIdx = new Map<string, number>();
  const remap = mats.map((m): number => {
    const key = consolidateMatKey(m);
    const hit = canonIdx.get(key);
    if (hit !== undefined) {return hit;}
    canonIdx.set(key, canonMats.length);
    canonMats.push(m);
    return canonMats.length - 1;
  });
  const pieces = splitGeometryByMaterial(geo0, canonMats, remap);
  if (!pieces || pieces.length >= mats.length) {return null;}
  // Reassemble the pieces in material order into one geometry with one
  // group per piece. Non-indexed path: compacted arrays concatenate
  // directly; indexed keeps the share-attributes + rebuilt-index shape.
  const out = new THREE.BufferGeometry();
  const outMats: THREE.Material[] = [];
  const groups: { start: number; count: number; materialIndex: number }[] = [];
  const idxSrc = geo0.index ? geo0.index.array : null;
  if (idxSrc) {
    for (const [name, attr] of Object.entries(geo0.attributes)) {out.setAttribute(name, attr as THREE.BufferAttribute);}
    const IndexCtor = idxSrc.constructor as new (arr: number[]) => NonNullable<typeof idxSrc>;
    const indices: number[] = [];
    for (const piece of pieces) {
      const src = piece.geometry.index!;
      const start = indices.length;
      for (let k = 0; k < src.count; k += 1) {indices.push(src.array[k]!);}
      groups.push({ start, count: src.count, materialIndex: outMats.length });
      outMats.push(canonMats[piece.materialIndex]!);
    }
    out.setIndex(new THREE.BufferAttribute(new IndexCtor(indices), 1));
  } else {
    let total = 0;
    for (const piece of pieces) {total += piece.geometry.attributes.position!.count;}
    concatPieceAttributes(pieces, out, Object.keys(geo0.attributes), total);
    let start = 0;
    for (const piece of pieces) {
      const {count} = piece.geometry.attributes.position!;
      groups.push({ start, count, materialIndex: outMats.length });
      outMats.push(canonMats[piece.materialIndex]!);
      start += count;
    }
  }
  out.groups = groups;
  return { geometry: out, materials: outMats };
}

/** In-place consolidation of one multi-material mesh - see
 *  consolidateGeometryByMaterial. Single-material outcomes collapse the
 *  array to one material so downstream merge logic can bucket it. */
export function consolidateMultiMaterialMesh(m: THREE.Mesh): void {
  if (!m.isMesh || !Array.isArray(m.material)) {return;}
  const con = consolidateGeometryByMaterial(m.geometry, m.material);
  if (!con) {return;}
  m.geometry = con.geometry;
  m.material = con.materials.length === 1 ? con.materials[0]! : con.materials;
  if ((m as THREE.SkinnedMesh).isSkinnedMesh) {cheapSkinnedBounds(m as THREE.SkinnedMesh);}
}

/** Expand multi-material skinned parts into single-material siblings so
 *  mergeKey can bucket them - returns the expanded array, or null when
 *  nothing needed expanding. Pieces share skeleton/bind/transform;
 *  baseGeo-carrying parts keep the whole-mesh path since their LOD remap
 *  is keyed on the unsplit geometry. */
export function expandMultiMaterialSkinnedParts(parts: THREE.SkinnedMesh[]): THREE.SkinnedMesh[] | null {
  const out: THREE.SkinnedMesh[] = [];
  let changed = false;
  for (const sm of parts) {
    const mats = Array.isArray(sm.material) ? sm.material : null;
    if (!mats || sm.userData.baseGeo) {out.push(sm); continue;}
    const pieces = splitGeometryByMaterial(sm.geometry, mats);
    if (!pieces || pieces.length < 2) {out.push(sm); continue;}
    for (const piece of pieces) {
      const mat = mats[piece.materialIndex];
      if (!mat) {continue;}
      const sub = new THREE.SkinnedMesh(piece.geometry, mat);
      sub.name = `${sm.name}:mat${piece.materialIndex}`;
      sub.bind(sm.skeleton, sm.bindMatrix.clone());
      sub.castShadow = sm.castShadow;
      sub.receiveShadow = sm.receiveShadow;
      sub.frustumCulled = sm.frustumCulled;
      sub.position.copy(sm.position);
      sub.quaternion.copy(sm.quaternion);
      sub.scale.copy(sm.scale);
      cheapSkinnedBounds(sub);
      sm.parent?.add(sub);
      out.push(sub);
    }
    sm.removeFromParent();
    changed = true;
  }
  return changed ? out : null;
}
