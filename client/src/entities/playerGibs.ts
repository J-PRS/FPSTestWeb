/**
 * playerGibs - real body parts for the death shatter. Skinned verts only
 * exist in bind pose, so at load we group every triangle under its
 * dominant bone (arms/legs/head separate) and keep the ORIGINAL vertex
 * indices. On death each part is baked through SkinnedMesh.applyBoneTransform
 * - full weight blending at the seams, bindMatrix handled, mesh-node
 * transforms handled. One index-grouping pass at load; ~30k skinned
 * vertex bakes per kill (a few ms, once).
 */
import * as THREE from 'three';
import { gibBake } from '../effects/gibFlow.js';
import { fxJobSample } from '../game/loopPerf.js';

export interface GibPart {
  mesh: THREE.SkinnedMesh;
  indices: number[];
  rigid?: number;
  /** Dominant bone for soft-skinned buckets - keys the shared topology cache. */
  bone?: number;
  /** Death-invariant corner topology - pose changes every kill, connectivity
   *  does not. Cache it instead of rebuilding the remap/index arrays per death. */
  topo?: { order: number[]; indexArr: Uint16Array | Uint32Array };
}

type GibTopo = NonNullable<GibPart['topo']>;
const topoCache = new Map<string, GibTopo>();

function topoFor(p: GibPart): GibTopo {
  if (p.topo) {return p.topo;}
  const key = `${p.mesh.geometry.uuid}:${p.bone ?? 'r'}`;
  const cached = topoCache.get(key);
  if (cached) {p.topo = cached; return cached;}
  const remap = new Map<number, number>();
  const order: number[] = [];
  for (const vi of p.indices) {
    if (!remap.has(vi)) { remap.set(vi, order.length); order.push(vi); }
  }
  const topo: GibTopo = {
    order,
    indexArr: new (order.length > 65_535 ? Uint32Array : Uint16Array)(p.indices.length),
  };
  for (let i = 0; i < p.indices.length; i += 1) { topo.indexArr[i] = remap.get(p.indices[i]!)!; }
  topoCache.set(key, topo);
  p.topo = topo;
  return topo;
}

function classifyMesh(sk: THREE.SkinnedMesh, out: GibPart[]): void {
    const geo = sk.geometry;
    const sIdx = geo.getAttribute('skinIndex');
    const sWt = geo.getAttribute('skinWeight');
    const pos = geo.getAttribute('position');
    if (!pos || !sIdx || !sWt) {return;}
    const {index} = geo;
    const triCount = Math.floor((index ? index.count : pos.count) / 3);
    // A mesh whose skinIndex only ever references ONE bone is rigid - 
    // class models are built as separate plates on single bones, so the
    // whole plate flies as one chunk (matrix bake, no per-vert loop).
    const bonesUsed = new Set<number>();
    for (let v = 0; v < sIdx.count && bonesUsed.size < 2; v += 1) {
      for (let k = 0; k < 4; k += 1) {
        if (sWt.getComponent(v, k) > 0) {bonesUsed.add(sIdx.getComponent(v, k));}
      }
    }
    if (bonesUsed.size === 1) {
      out.push({ mesh: sk, indices: [], rigid: [...bonesUsed][0] });
      return;
    }
    bucketTrisByBone(sk, index, triCount, sIdx, sWt, out);
}

type BoneAttr = { count: number; getComponent(v: number, k: number): number };

function bucketTrisByBone(sk: THREE.SkinnedMesh, index: THREE.BufferAttribute | null, triCount: number,
  sIdx: BoneAttr, sWt: BoneAttr, out: GibPart[]): void {
  const domBone = (v: number): number => {
    let bi = 0, bw = -1;
    for (let k = 0; k < 4; k += 1) {
      const w = sWt.getComponent(v, k);
      if (w > bw) { bw = w; bi = sIdx.getComponent(v, k); }
    }
    return bi;
  };
  const buckets = new Map<number, number[]>();
  for (let t = 0; t < triCount; t += 1) {
    const a = index ? index.getX(t * 3) : t * 3;
    const b = index ? index.getX(t * 3 + 1) : t * 3 + 1;
    const c = index ? index.getX(t * 3 + 2) : t * 3 + 2;
    const bone = domBone(a);
    const arr = buckets.get(bone) ?? buckets.set(bone, []).get(bone)!;
    arr.push(a, b, c);
  }
  for (const [bi, indices] of buckets) {
    if (!sk.skeleton.bones[bi] || indices.length < 9) {continue;} // a triangle or two isn't a part
    out.push({ mesh: sk, indices, bone: bi });
  }
}

export function buildGibParts(model: THREE.Group): GibPart[] | null {
  const out: GibPart[] = [];
  model.traverse((o): void => {
    const sk = o as THREE.SkinnedMesh;
    if (!sk.isSkinnedMesh) {return;}
    classifyMesh(sk, out);
  });
  // Topology is pose-invariant. Pay the remap/index build with the model
  // load, not inside whichever kill first uses this rig.
  for (const p of out) {if (p.rigid === undefined) {topoFor(p);}}
  return out.length > 0 ? out : null;
}

interface MeshSkinBake {
  bone: THREE.Matrix4[];
  final: THREE.Matrix4;
  bind: THREE.Matrix4;
}

function meshSkinBake(mesh: THREE.SkinnedMesh): MeshSkinBake {
  return {
    bone: mesh.skeleton.bones.map((b, i): THREE.Matrix4 => new THREE.Matrix4().multiplyMatrices(b.matrixWorld, mesh.skeleton.boneInverses[i]!)),
    final: new THREE.Matrix4().multiplyMatrices(mesh.matrixWorld, mesh.bindMatrixInverse),
    bind: mesh.bindMatrix,
  };
}

/** applyBoneTransform without the per-vertex matrix-matrix multiplies:
 *  boneWorld×boneInverse is constant for the whole corpse bake. Writes the
 *  same world-space result directly into the target array. */
function writeSkinnedVert(cache: MeshSkinBake, mesh: THREE.SkinnedMesh, vi: number, verts: Float32Array, at: number): void {
  const pos = mesh.geometry.getAttribute('position');
  const si = mesh.geometry.getAttribute('skinIndex');
  const sw = mesh.geometry.getAttribute('skinWeight');
  const x = pos.getX(vi), y = pos.getY(vi), z = pos.getZ(vi);
  const be = cache.bind.elements;
  const bx = be[0]! * x + be[4]! * y + be[8]! * z + be[12]!;
  const by = be[1]! * x + be[5]! * y + be[9]! * z + be[13]!;
  const bz = be[2]! * x + be[6]! * y + be[10]! * z + be[14]!;
  let sx = 0, sy = 0, sz = 0;
  for (let k = 0; k < 4; k += 1) {
    const w = sw.getComponent(vi, k);
    if (w === 0) {continue;}
    const me = cache.bone[si.getComponent(vi, k)]!.elements;
    sx += w * (me[0]! * bx + me[4]! * by + me[8]! * bz + me[12]!);
    sy += w * (me[1]! * bx + me[5]! * by + me[9]! * bz + me[13]!);
    sz += w * (me[2]! * bx + me[6]! * by + me[10]! * bz + me[14]!);
  }
  const fe = cache.final.elements;
  verts[at] = fe[0]! * sx + fe[4]! * sy + fe[8]! * sz + fe[12]!;
  verts[at + 1] = fe[1]! * sx + fe[5]! * sy + fe[9]! * sz + fe[13]!;
  verts[at + 2] = fe[2]! * sx + fe[6]! * sy + fe[10]! * sz + fe[14]!;
}

/** Posed body-part fragments at the corpse's current stance - recentered
 *  chunk geometries + their world centroids. */
export function bakeDeathParts(model: THREE.Group, parts: GibPart[]): { geo: THREE.BufferGeometry; pos: THREE.Vector3 }[] {
  model.updateMatrixWorld(true);
  const skinCache = new WeakMap<THREE.SkinnedMesh, MeshSkinBake>();
  const R = new THREE.Matrix4();
  const out: { geo: THREE.BufferGeometry; pos: THREE.Vector3 }[] = [];
  let skinMs = 0, geomMs = 0, rigidMs = 0;
  for (const p of parts) {
    if (p.rigid !== undefined) {
      const rg0 = performance.now();
      // Rigid plate: R = meshWorld × bindInv × boneWorld × boneInv × bind.
      const bone = p.mesh.skeleton.bones[p.rigid]!;
      R.copy(p.mesh.bindMatrix)
        .premultiply(p.mesh.skeleton.boneInverses[p.rigid]!)
        .premultiply(bone.matrixWorld)
        .premultiply(p.mesh.bindMatrixInverse)
        .premultiply(p.mesh.matrixWorld);
      const g = p.mesh.geometry.clone().applyMatrix4(R);
      g.computeBoundingSphere();
      const c = g.boundingSphere!.center.clone();
      g.translate(-c.x, -c.y, -c.z);
      gibBake(g.uuid, 'playerGib:rigid');
      out.push({ geo: g, pos: c });
      rigidMs += performance.now() - rg0;
      continue;
    }
    // Bake UNIQUE vertices once and reuse the original corner connectivity
    // as the index buffer. The old path emitted tri-soup (3x verts), baked
    // every corner, then paid mergeVertices to weld it back - the ~100ms
    // death-frame hitch in the CDP soak. The indices already name shared
    // corners, so the weld was never needed. Side benefit: applyBoneTransform
    // runs once per unique vert, ~3x less skinning work per kill.
    const { order, indexArr } = topoFor(p);
    const verts = new Float32Array(order.length * 3);
    let cache = skinCache.get(p.mesh);
    if (!cache) {cache = meshSkinBake(p.mesh); skinCache.set(p.mesh, cache);}
    const sk0 = performance.now();
    for (let u = 0; u < order.length; u += 1) {
      const vi = order[u]!;
      // Full skinned transform: bindMatrix → Σw·(boneWorld×boneInverse)
      // → bindMatrixInverse, then out to world via the mesh matrix.
      writeSkinnedVert(cache, p.mesh, vi, verts, u * 3);
    }
    skinMs += performance.now() - sk0;
    const gm0 = performance.now();
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(verts, 3));
    g.setIndex(new THREE.BufferAttribute(indexArr, 1));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    const c = g.boundingSphere!.center.clone();
    g.translate(-c.x, -c.y, -c.z);
    gibBake(g.uuid, 'playerGib:skinned');
    out.push({ geo: g, pos: c });
    geomMs += performance.now() - gm0;
  }
  fxJobSample('gbSkin', skinMs);
  fxJobSample('gbGeom', geomMs);
  fxJobSample('gbRigid', rigidMs);
  return out;
}
