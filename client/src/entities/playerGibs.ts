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

/** Posed body-part fragments at the corpse's current stance - recentered
 *  chunk geometries + their world centroids. */
export function bakeDeathParts(model: THREE.Group, parts: GibPart[]): { geo: THREE.BufferGeometry; pos: THREE.Vector3 }[] {
  model.updateMatrixWorld(true);
  const v = new THREE.Vector3();
  const R = new THREE.Matrix4();
  const out: { geo: THREE.BufferGeometry; pos: THREE.Vector3 }[] = [];
  for (const p of parts) {
    if (p.rigid !== undefined) {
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
      continue;
    }
    const pos = p.mesh.geometry.getAttribute('position');
    // Bake UNIQUE vertices once and reuse the original corner connectivity
    // as the index buffer. The old path emitted tri-soup (3x verts), baked
    // every corner, then paid mergeVertices to weld it back - the ~100ms
    // death-frame hitch in the CDP soak. The indices already name shared
    // corners, so the weld was never needed. Side benefit: applyBoneTransform
    // runs once per unique vert, ~3x less skinning work per kill.
    const { order, indexArr } = topoFor(p);
    const verts = new Float32Array(order.length * 3);
    for (let u = 0; u < order.length; u += 1) {
      const vi = order[u]!;
      // Full skinned transform: bindMatrix → Σw·(boneWorld×boneInverse)
      // → bindMatrixInverse, then out to world via the mesh matrix.
      v.fromBufferAttribute(pos, vi);
      p.mesh.applyBoneTransform(vi, v);
      v.applyMatrix4(p.mesh.matrixWorld);
      verts[u * 3] = v.x; verts[u * 3 + 1] = v.y; verts[u * 3 + 2] = v.z;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(verts, 3));
    g.setIndex(new THREE.BufferAttribute(indexArr, 1));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    const c = g.boundingSphere!.center.clone();
    g.translate(-c.x, -c.y, -c.z);
    gibBake(g.uuid, 'playerGib:skinned');
    out.push({ geo: g, pos: c });
  }
  return out;
}
