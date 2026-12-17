import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { consolidateGeometryByMaterial } from './playerModelMerge.js';
import { WeaponType } from '../../../shared/weapons.js';
import { isLeakRetained, markLeakMaterialRetained, markLeakRetained } from '../core/leakWatch.js';
import { MODEL_BUILDERS } from './viewmodel/weaponsGeo.js';
import { mkChaingun } from './viewmodel/weaponsGeoBallistic.js';
import { mkAutocannon } from './viewmodel/weaponsGeoAutocannon.js';
import { warmGunHullWeld } from './playerOutline.js';

// Hand-prop weapon geometry - the remote/3P gun used to be one generic
// box+cylinder silhouette for every weapon. The real per-weapon shapes
// already exist (the first-person viewmodel builders), so we bake each
// into ONE merged BufferGeometry at hand-prop proportions: 1 mesh + 1
// shared material per remote = the same draw cost as the old prop.
//
// Viewmodel space: guns are authored barrel-forward along -Z at ~0.5m
// scale. The hand prop convention is barrel +Z, ~1.05m long, grip end at
// z≈-0.2 - the same footprint the old prop geo laid out, so the existing
// bone/socket transform math keeps working unchanged.

// Types with no builder (belt throws, melee, beams) fall back to the
// caller's generic prop. Implodisc reuses the Disc model - same launcher.
const ALIASES = new Map<number, number>([
  [WeaponType.Implodisc, WeaponType.Disc],
  [WeaponType.BeltDisc, WeaponType.Disc],
]);

const builders = new Map<number, () => THREE.Group>(MODEL_BUILDERS);
builders.set(WeaponType.Chaingun, (): THREE.Group<THREE.Object3DEventMap> => mkChaingun().g);
builders.set(WeaponType.Autocannon, (): THREE.Group<THREE.Object3DEventMap> => mkAutocannon().g);

export interface HandWeaponModel {
  geo: THREE.BufferGeometry;
  /** Per-part materials in group order - mergeGeometries(useGroups) numbers
   *  each group by source-part index, so index i answers part i. */
  mats: THREE.Material[];
}

const cache = new Map<number, HandWeaponModel>();

function visibleInsideBuilder(root: THREE.Object3D, o: THREE.Object3D): boolean {
  // Builders are born with the weapon root hidden as a swap-envelope
  // convention, so the root itself is not a visibility vote. Intermediate
  // hidden groups are: the longbow's nocked arrow is draw-cycle decor and
  // must take its whole subtree out of the third-person silhouette.
  for (let cur: THREE.Object3D | null = o; cur && cur !== root; cur = cur.parent) {
    if (!cur.visible) {return false;}
  }
  return true;
}

/** Merged hand-prop geometry + materials for a weapon, or undefined when
 *  the type has no authored model (the caller's generic prop covers it). */
export function handWeaponGeo(wt: number): HandWeaponModel | undefined {
  const id = ALIASES.get(wt) ?? wt;
  const hit = cache.get(id);
  if (hit) {return hit;}
  const mk = builders.get(id);
  if (!mk) {return undefined;}

  const group = mk();
  group.updateMatrixWorld(true);
  const parts: THREE.BufferGeometry[] = [];
  const mats: THREE.Material[] = [];
  const sourceMats = new Set<THREE.Material>();
  const hiddenGeos = new Set<THREE.BufferGeometry>();
  group.traverse((o): void => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) {return;}
    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {sourceMats.add(m);}
    if (!visibleInsideBuilder(group, mesh)) {
      hiddenGeos.add(mesh.geometry);
      return;
    }
    // Mixed indexed/non-indexed sources won't merge - flatten first.
    const g = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
    // mergeGeometries is all-or-nothing on attribute sets: one uv-less
    // custom geometry (the arrow loft) nulls the ENTIRE merge and the
    // weapon silently falls back to the generic prop. Normalize to
    // position+normal+uv, zero-filling uv where absent.
    for (const name of Object.keys(g.attributes)) {
      if (name !== 'position' && name !== 'normal' && name !== 'uv') {g.deleteAttribute(name);}
    }
    if (!g.getAttribute('uv')) {
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array((g.getAttribute('position') as THREE.BufferAttribute).count * 2), 2));
    }
    g.applyMatrix4(mesh.matrixWorld);
    parts.push(g);
    // The copy rides into the merge; the builder's ORIGINAL part geometry
    // orphans otherwise - one leaked part-set per first-baked weapon type
    // (the geoLeakDiff mkTube/mkSprinkler signatures). Dispose is a no-op
    // on an already-disposed shared instance, so radial repeats are safe.
    mesh.geometry.dispose();
    // Flattened multi-material parts can't keep their sub-ranges - take
    // the head material; every authored part here is single-material.
    mats.push(Array.isArray(mesh.material) ? mesh.material[0]! : mesh.material);
  });
  // useGroups keeps the per-part material split - without it the merged
  // gun renders in one stock grey and the glow bits lose their emissive.
  const merged = mergeGeometries(parts, true);
  parts.forEach((p): void => p.dispose());
  if (!merged) {return undefined;}

  // -Z barrel → +Z, then scale to the hand-prop footprint (~1.05m) and
  // park the grip end where the old prop sat.
  merged.rotateY(Math.PI);
  merged.computeBoundingBox();
  const size = new THREE.Vector3();
  merged.boundingBox!.getSize(size);
  // Tall weapons (the bow) must not squash to gun length on their long
  // axis - scale off the horizontal span instead so the limbs keep
  // life-size presence in the remote's hands.
  const horiz = Math.max(size.x, size.z);
  // tall weapons normalize on HEIGHT to war-bow scale, not gun length
  // tall weapons normalize on HEIGHT to war-bow scale, not gun length.
  // 2.1m limb-tip to limb-tip: a war bow IS imposing - at gun length it
  // read as a toy crossbow in remote hands. Only the longbow hits this
  // branch (every gun is wider than tall).
  const HAND_SCALE: Partial<Record<number, number>> = { [WeaponType.BoltLauncher]: 1.5 }; // per-weapon presence bump - the bolt launcher read as a popgun in remote hands at gun-normalized scale
  const sBase = (size.y > horiz * 1.6 ? 2.1 / size.y : 1.05 / Math.max(size.x, size.y, size.z));
  const s = sBase * (HAND_SCALE[id] ?? 1);
  merged.scale(s, s, s);
  merged.computeBoundingBox();
  const box = merged.boundingBox!;
  merged.translate(-(box.min.x + box.max.x) / 2, -(box.min.y + box.max.y) / 2, -box.min.z - 0.2);
  merged.computeBoundingSphere();
  // Parts repeat the shared palette (bodyMat/darkMat/glow) across dozens
  // of exporter-sharded groups - 19 slots with ~4 distinct materials was
  // 19 draw calls per visible remote, doubled by the shadow pass.
  // Consolidation reorders groups so each distinct material holds one
  // contiguous run; the weapon drops to its real material count.
  const con = consolidateGeometryByMaterial(merged, mats);
  const out = con ? { geo: con.geometry, mats: con.materials } : { geo: merged, mats };
  // The builder group is temporary. Any source material excluded from the
  // baked silhouette - hidden draw-cycle decor or a duplicate dropped by
  // consolidation - has no owner left when this function returns. Dispose
  // it unless it is an explicitly retained shared asset; retained cache
  // resources are the ownership boundary, not scene reachability.
  const keptMats = new Set(out.mats);
  for (const m of sourceMats) {
    if (!keptMats.has(m) && !isLeakRetained(m)) {m.dispose();}
  }
  for (const g of hiddenGeos) {
    if (!isLeakRetained(g)) {g.dispose();}
  }
  // Weapon-keyed cache entries are permanent shared silhouettes. Mark the
  // exact resources, not the carrier meshes, so instance use/disposal stays
  // visible while the intentional cache originals stop reading as orphans.
  markLeakRetained(out.geo, true);
  for (const m of out.mats) {markLeakMaterialRetained(m, true);}
  cache.set(id, out);
  return out;
}

/** Boot warm: build every authored hand-prop silhouette and its outline
 *  weld once, behind the veil. First-use otherwise happens inside the
 *  network handler for the first remote shot of that weapon (measured as
 *  an ~11ms drain event). */
export function warmHandWeaponGeos(): void {
  for (const id of builders.keys()) {
    try {
      const hit = handWeaponGeo(id);
      if (hit) {warmGunHullWeld(hit.geo);}
    } catch { /* a weapon that cannot bake keeps the generic prop fallback */ }
  }
}
