import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { markLeakRetained } from '../core/leakWatch.js';

// Inverted-hull outline: per SkinnedMesh a clone sharing the SAME
// skeleton (animates for free, no geometry copy) with a flat BackSide
// material whose vertex shader puffs verts along normals - every
// plate expands on its own axes, which is the hull a hard-surface
// model needs (uniform scale would drift the parts apart).
//
// Hull welds are deterministic per SOURCE geometry, and clones of a
// variant share geometry instances - keying the cache on the source
// uuid means the join wave welds once per variant instead of once per
// bot (11 bots x per-part mergeVertices was a join-wave CPU burst).
// Never disposed for shared template geometry: bounded once per part
// per variant, same lifetime as the shared merge buffers.
const hullWeldCache = new Map<string, THREE.BufferGeometry>();

/** Instance-owned body geometry can die with its owner; shared template
 *  geometry never calls this, so cross-instance welds correctly survive. */
export function disposeHullWeld(sourceUuid: string): void {
  const weld = hullWeldCache.get(sourceUuid);
  if (!weld) {return;}
  weld.dispose();
  hullWeldCache.delete(sourceUuid);
}

function weldBodyHullGeometry(sk: THREE.SkinnedMesh): THREE.BufferGeometry {
  const pos = sk.geometry.attributes.position;
  if (!pos || !sk.geometry.attributes.skinIndex || (pos as THREE.BufferAttribute & { isInterleavedBufferAttribute?: boolean }).isInterleavedBufferAttribute) {return sk.geometry;}
  // Quantized bakes ship normalized u16 positions - weld reads
  // them fine but computeVertexNormals can't setX floats into a
  // normalized int array. Dequantize the positions copy first;
  // missing/odd attr types leave the hull on the source geometry.
  try {
    const cached = hullWeldCache.get(sk.geometry.uuid);
    if (cached) {return cached;}
    const skin = new THREE.BufferGeometry();
    const p = pos as THREE.BufferAttribute;
    const parr = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i += 1) {parr[i * 3] = p.getX(i); parr[i * 3 + 1] = p.getY(i); parr[i * 3 + 2] = p.getZ(i);}
    skin.setAttribute('position', new THREE.BufferAttribute(parr, 3));
    skin.setAttribute('skinIndex', sk.geometry.attributes.skinIndex);
    skin.setAttribute('skinWeight', sk.geometry.attributes.skinWeight);
    const welded = mergeVertices(skin);
    skin.dispose(); // mergeVertices clones - the un-welded input is dead weight
    if (!welded.index) {welded.dispose(); return sk.geometry;}
    welded.computeVertexNormals();
    // Cache-owned derivative geometry: the source geometry's own census
    // entry remains the leak signal; counting the weld separately only
    // duplicates intentional retention.
    markLeakRetained(welded, true);
    hullWeldCache.set(sk.geometry.uuid, welded);
    return welded;
  } catch { /* hull is cosmetic - a failed weld drops the rim, not the game */ }
  return sk.geometry;
}

function makeHullMaterial(): THREE.MeshBasicMaterial {
  // Normal depth test: the inflated shell occludes behind the body
  // so only the silhouette rim survives - and the rim hides behind
  // walls with the body, matching the OW enemy rule (through-wall
  // is an ally privilege; wallhack-red enemies would be broken).
  const hullMat = new THREE.MeshBasicMaterial({ side: THREE.BackSide, depthWrite: false, toneMapped: false });
  hullMat.onBeforeCompile = (sh): void => {
    // uHull stays tiny - only enough to un-z-fight the backfaces;
    // it rides model scale so a small rig's ring vanishes if it
    // does the visible work. uHullPx is NDC - same pixel rim on
    // every body at every distance.
    sh.uniforms.uHull = { value: 0.006 };
    // Rim width scales with sqrt(distance) - constant-px reads fat when
    // bodies shrink at range, world-constant vanishes; sqrt splits it.
    // 0.019 gives ~2.5px at 10m, ~1px at 60m, ~0.5px past 120m.
    sh.uniforms.uHullPx = { value: 0.019 };
    sh.vertexShader = `uniform float uHull;\nuniform float uHullPx;\n${sh.vertexShader}`.replace(
      '#include <project_vertex>',
      `// FLIP_SIDED is defined for BackSide materials and negates
// transformedNormal - un-negate or the clip push shrinks the shell
// INTO the body instead of ringing it.
#if defined(USE_SKINNING) || defined(USE_ENVMAP)
vec3 hullObjN = objectNormal; vec3 hullViewN = -transformedNormal;
#else
vec3 hullObjN = normal; vec3 hullViewN = normalize(normalMatrix * normal);
#endif
transformed += normalize(hullObjN) * uHull;
#include <project_vertex>
// World-space nudge alone is subpixel past ~20m - expand again in clip
// space along the VIEW-space normal for a constant ~2px rim at range.
vec4 hullN = projectionMatrix * vec4(hullViewN, 0.0);
gl_Position.xy += normalize(hullN.xy + vec2(1e-6)) * uHullPx * sqrt(max(gl_Position.w, 0.25));`);
  };
  return hullMat;
}

function weldGunHullGeometry(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  if (geometry.index) {return geometry;}
  const cachedWeld = hullWeldCache.get(geometry.uuid);
  if (cachedWeld) {return cachedWeld;}
  const posOnly = new THREE.BufferGeometry();
  posOnly.setAttribute('position', geometry.attributes.position);
  const welded = mergeVertices(posOnly);
  posOnly.dispose(); // mergeVertices clones - the soup input is dead weight
  markLeakRetained(welded, true);
  hullWeldCache.set(geometry.uuid, welded);
  return welded;
}

/** Boot warm entry: pay the first-use position weld behind the veil instead
 *  of inside whichever network event first reveals the weapon. */
export function warmGunHullWeld(geometry: THREE.BufferGeometry): void {
  if (!geometry.attributes.normal) {geometry.computeVertexNormals();}
  weldGunHullGeometry(geometry);
}

/** Owns the enemy IFF hull meshes/material for one player model. */
export class PlayerOutline {
  private hullMat: THREE.MeshBasicMaterial | null = null;
  private readonly hulls: THREE.SkinnedMesh[] = [];
  private readonly gunHulls: THREE.Mesh[] = [];

  get material(): THREE.MeshBasicMaterial | null { return this.hullMat; }
  get built(): boolean { return this.hulls.length > 0; }

  /** Apply visibility/color, building the hull family on the first colored
   *  ask. Returns true exactly when this call built fresh materials. */
  set(hex: number | null, model: THREE.Group, skinnedMeshes: THREE.SkinnedMesh[], gunGroup: THREE.Group | null): boolean {
    const built = hex !== null && this.hulls.length === 0;
    if (built) {this.build(model, skinnedMeshes, gunGroup);}
    if (this.hullMat && hex !== null) {this.hullMat.color.setHex(hex);}
    for (const h of this.hulls) {h.visible = hex !== null;}
    for (const h of this.gunHulls) {h.visible = hex !== null;}
    return built;
  }

  /** The atlas/LOD mesh swaps consume the meshes hull clones were parented
   *  to - drop the orphans or hulls.length suppresses every future rebuild. */
  invalidate(): void {
    if (this.hulls.length === 0 && this.gunHulls.length === 0) {return;}
    for (const h of this.hulls) {h.removeFromParent();}
    for (const h of this.gunHulls) {h.removeFromParent();}
    this.hulls.length = 0;
    this.gunHulls.length = 0;
  }

  private build(model: THREE.Group, skinnedMeshes: THREE.SkinnedMesh[], gunGroup: THREE.Group | null): void {
    this.hullMat ??= makeHullMaterial();
    // Clone nodes, not geometry: each hull shares the source's
    // geometry + skeleton, only the material differs.
    for (const sk of skinnedMeshes) {
      // Same split-normal crack as the gun: plate hard edges carry
      // divergent per-face normals, so the clip push shreds the ring.
      // Weld a hull-only copy carrying the SKIN attributes (position
      // alone won't merge uv/normal splits) - verts with different
      // bone weights stay split, which is correct for animation.
      const hgeo = weldBodyHullGeometry(sk);
      const h = new THREE.SkinnedMesh(hgeo, this.hullMat!);
      h.userData.iffHull = true; // FX shells (cloak) must not clone the hull
      h.bind(sk.skeleton, sk.bindMatrix);
      // Non-identity source node transforms would offset the hull.
      h.position.copy(sk.position); h.quaternion.copy(sk.quaternion); h.scale.copy(sk.scale);
      h.renderOrder = 2;
      h.frustumCulled = false;
      (sk.parent ?? model).add(h);
      this.hulls.push(h);
    }
    this.rebuildGunHulls(gunGroup); // the held prop is part of the silhouette
  }

  rebuildGunHulls(gunGroup: THREE.Group | null): void {
    for (const h of this.gunHulls) {h.parent?.remove(h);}
    this.gunHulls.length = 0;
    if (!this.hullMat || this.hulls.length === 0 || !gunGroup) {return;}
    const src: THREE.Mesh[] = [];
    gunGroup.traverse((o): void => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !(m as THREE.SkinnedMesh).isSkinnedMesh) {src.push(m);}
    });
    for (const m of src) {
      // Prop geos can ship without normals - that renders them flat black
      // AND NaNs the hull's normal-extrude (invisible). computeVertexNormals
      // fixes both; safe on the shared geo.
      if (!m.geometry.attributes.normal) {m.geometry.computeVertexNormals();}
      // Inverted hull cracks at hard edges when coincident verts carry
      // SPLIT normals (each face copy extrudes its own way). Weld a
      // hull-only copy BY POSITION ONLY (uv/face-normal splits would
      // veto the merge) so the extrude directions are smooth.
      // Body meshes skip this - they're already smooth-shaded and their
      // normals get skinned (a welded clone wouldn't animate).
      const hgeo = weldGunHullGeometry(m.geometry);
      const h = new THREE.Mesh(hgeo, this.hullMat);
      h.userData.iffHull = true; // FX shells (cloak) must not clone the hull
      h.position.copy(m.position); h.quaternion.copy(m.quaternion); h.scale.copy(m.scale);
      h.renderOrder = 2; h.frustumCulled = false;
      (m.parent ?? gunGroup).add(h);
      this.gunHulls.push(h);
    }
    for (const h of this.gunHulls) {h.visible = this.hulls[0]?.visible ?? false;}
  }

  dispose(): void {
    this.invalidate();
    this.hullMat?.dispose();
    this.hullMat = null;
  }
}
