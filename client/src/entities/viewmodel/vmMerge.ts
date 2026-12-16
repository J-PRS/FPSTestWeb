/** Viewmodel static-part merge (P1 pilot) - after bake adoption settles,
 *  each weapon group's STATIC direct-child meshes collapse into one mesh
 *  per material. The gun in hand is 20-40 loose meshes in every frame of
 *  every pass; all but a handful are fixed decoration (rails, risers,
 *  cheeks) that never move relative to the weapon root - pivots animate,
 *  parts don't. Merging is pixel-identical: same geometry baked into
 *  weapon-local space, same shared material instances (programs dedupe
 *  naturally), same render order within a material.
 *
 *  Conservative scope - a mesh merges only when ALL hold:
 *  - direct child of the weapon root, leaf (no children), visible at rest
 *  - nameless or not in the animated/muzzle lookup set (named parts are
 *    envelope/flash targets - merging them kills the animation)
 *  - single material (arrays stay bespoke)
 *  - not instanced, not skinned, not a glow/fire-toggle part
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { registerDiag } from '../../core/fxDiag.js';

/** Matrix-compose freeze for a holstered weapon subtree. Inactive weapon
 *  groups sit invisible for minutes - but every part still recomposes its
 *  local matrix every frame (matrixAutoUpdate default), which the cpuprof
 *  brawl profile catches as a fat compose/updateMatrix slice across the
 *  ~600 hidden vm parts. Nothing writes transforms while a weapon is
 *  holstered, so freezing loses nothing and the unfreeze composes
 *  bit-identical matrices before the first visible frame. */
export function setTreeFrozen(root: THREE.Object3D, frozen: boolean): void {
  root.traverse((o): void => { o.matrixAutoUpdate = !frozen; });
}

/** Names the animation/flash machinery looks up - merging these would
 *  break the envelope targets. Everything else static is fair game. */
const KEEP_NAMES = new Set([
  'bowBolt', 'bowDrum', 'bowString', 'armL', 'armR', 'strLegL', 'strLegR',
  'armU', 'armD', 'strLegU', 'strLegD', 'bowArrow', // longbow draw-cycle parts - same contract as the crossbow set
  'discAmmo', 'muzzle', 'flash', 'chainBarrels', 'loadedSpear',
]);

/** Lifetime counters separating "merge never ran" from "retired geometry
 *  stayed shared" from "dispose failed to deregister" in live leak probes. */
export const vmMergeStats = { runs: 0, removed: 0, retired: 0, sharedKept: 0, mergeFailed: 0 };
registerDiag('vmmerge', () => ({ vmmerge: { ...vmMergeStats } }));

function mergeable(m: THREE.Object3D, root: THREE.Object3D): m is THREE.Mesh {
  if (!(m as THREE.Mesh).isMesh) {return false;}
  const mesh = m as THREE.Mesh;
  if ((mesh as unknown as { isInstancedMesh?: boolean }).isInstancedMesh) {return false;}
  if ((mesh as unknown as { isSkinnedMesh?: boolean }).isSkinnedMesh) {return false;}
  if (m.parent !== root) {return false;}
  if (m.children.length > 0) {return false;}
  if (!m.visible) {return false;} // fire-toggle parts cost nothing at rest - leave them
  if (m.name && KEEP_NAMES.has(m.name)) {return false;}
  if (Array.isArray(mesh.material)) {return false;}
  return true;
}

/** Collapse static leaf meshes into per-material merged meshes, applied
 *  recursively to every group in the weapon subtree: merging happens only
 *  among siblings sharing a parent, so any pivot the envelopes move keeps
 *  its exact transform while its static decoration welds into one mesh.
 *  Returns the mesh-count delta. */
export function mergeWeaponStatics(weaponRoot: THREE.Group): number {
  vmMergeStats.runs += 1;
  let saved = 0;
  // Depth-first: merge inside child groups first (inner statics), then
  // this level. A group never merges INTO its parent - pivots keep their
  // own transforms, which is what makes the merge pixel-identical.
  for (const child of weaponRoot.children) {
    if ((child as THREE.Group).isGroup || (child as THREE.Object3D).children.length > 0) {
      saved += mergeWeaponStatics(child as THREE.Group);
    }
  }
  return saved + mergeLevel(weaponRoot);
}

function geoUsedOutsideVictims(weaponRoot: THREE.Group, victims: THREE.Mesh[], geo: THREE.BufferGeometry): boolean {
  let used = false;
  weaponRoot.traverse((o): void => {
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh && mesh.geometry === geo && !victims.includes(mesh)) {used = true;}
  });
  return used;
}

function retireVictim(weaponRoot: THREE.Group, victims: THREE.Mesh[], mesh: THREE.Mesh, retiredGeos: Set<THREE.BufferGeometry>): void {
  weaponRoot.remove(mesh);
  // The merge baked a clone; the victim's source geometry is otherwise
  // write-only GPU memory. Shared geometry stays alive for its other user.
  if (retiredGeos.has(mesh.geometry)) {return;}
  if (geoUsedOutsideVictims(weaponRoot, victims, mesh.geometry)) {
    vmMergeStats.sharedKept += 1;
    return;
  }
  retiredGeos.add(mesh.geometry);
  mesh.geometry.dispose();
  vmMergeStats.retired += 1;
}

function mergeLevel(weaponRoot: THREE.Group): number {
  const victims: THREE.Mesh[] = [];
  for (const child of weaponRoot.children) {
    if (mergeable(child, weaponRoot)) {victims.push(child as THREE.Mesh);}
  }
  if (victims.length < 3) {return 0;} // nothing worth restructuring
  const byMat = new Map<THREE.Material, THREE.BufferGeometry[]>();
  for (const mesh of victims) {
    mesh.updateMatrix();
    let geo = mesh.geometry.clone().applyMatrix4(mesh.matrix);
    // mergeGeometries demands uniform indexedness - lofted parts are
    // non-indexed, primitive boxes/spheres indexed. Non-indexed wins
    // (small parts; the vertex duplication is trivial at vm scale).
    if (geo.index) {const ni = geo.toNonIndexed(); geo.dispose(); geo = ni;}
    // Group-less merge input: same material = one continuous geometry.
    for (const name of Object.keys(geo.attributes)) {
      if (name === 'uv1' || name === 'uv2') {geo.deleteAttribute(name);} // attr-set mismatch blocks the merge; vm materials don't lightmap
    }
    const list = byMat.get(mesh.material as THREE.Material) ?? [];
    list.push(geo);
    byMat.set(mesh.material as THREE.Material, list);
  }
  let removed = 0, added = 0;
  const retiredGeos = new Set<THREE.BufferGeometry>();
  for (const [mat, geos] of byMat) {
    const merged = mergeGeometries(geos, false);
    for (const g of geos) {g.dispose();}
    if (!merged) {
      vmMergeStats.mergeFailed += 1;
      continue;
    } // attribute mismatch - victims stay individual
    for (const mesh of victims) {
      if (mesh.material !== mat) {continue;}
      retireVictim(weaponRoot, victims, mesh, retiredGeos);
      vmMergeStats.removed += 1;
      removed += 1;
    }
    const out = new THREE.Mesh(merged, mat);
    out.frustumCulled = false; // weapon-local bounds after bake are wrong-sized for cheap rejection; the vm pass draws it regardless
    weaponRoot.add(out);
    added += 1;
  }
  return removed - added;
}
