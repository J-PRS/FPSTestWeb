import * as THREE from 'three';

/**
 * stickRig - triangle-true sticky attachment. The capsule sweep registers
 * contact on the victim's collision capsule, which is a crude cylinder
 * around an animated skinned body - naive riding leaves bombs floating
 * in air beside limbs or buried in the torso whenever the victim skis,
 * leans, or turns. Bone attachment (the mainstream fix) still slides on
 * regions weighted to several bones - shoulders, hips, spine bends -
 * because real skin deformation is a weighted blend, not rigid bone
 * motion. The best-in-class answer (CRYENGINE "face attachment",
 * Resonite's SkinnedMeshPositioner) is what lives here: the stick-time
 * skinned raycast already hits an exact triangle, so the charge binds
 * to that triangle in barycentric coordinates and follows the vertices'
 * skin weights every frame - deformation-true, not bone-true.
 *
 * At stick time the residual between the raw capsule contact and the
 * mesh surface becomes a decaying error term, so the charge visibly
 * migrates into place over ~0.2s instead of snapping.
 *
 * The resolver is registered once at boot (the projectile pipeline only
 * ever receives position maps, never entities) - an explicit module
 * handle beats threading entity access through five layers of sim.
 */

export interface StickRigSource {
  object3D: THREE.Group | null;
}

type Resolver = (playerId: string) => StickRigSource | null | undefined;
let resolver: Resolver | null = null;
export function registerStickResolver(fn: Resolver): void { resolver = fn; }

interface TriBind {
  kind: 'tri';
  mesh: THREE.SkinnedMesh;
  a: number; b: number; c: number;
  w0: number; w1: number; w2: number;
}
interface BoneBind {
  kind: 'bone';
  bone: THREE.Bone;
  local: THREE.Vector3;
}
export type BoneBinding = (TriBind | BoneBind) & {
  /** World-space residual at stick time (raw contact minus the
   *  mesh-resolved surface point) - the migration error that decays
   *  away over the first fraction of a second. */
  err: THREE.Vector3;
};

const _ray = new THREE.Raycaster();
const _origin = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _bonePos = new THREE.Vector3();
const _surf = new THREE.Vector3();
const _inv = new THREE.Matrix4();
const _va = new THREE.Vector3();
const _vb = new THREE.Vector3();
const _vc = new THREE.Vector3();
const _e1 = new THREE.Vector3();
const _e2 = new THREE.Vector3();
const _ep = new THREE.Vector3();

/** Skinned world position of one vertex THIS frame: base position through
 *  the bone-weight blend, then the mesh's own world transform. */
function skinnedVertexWorld(mesh: THREE.SkinnedMesh, index: number, out: THREE.Vector3): THREE.Vector3 {
  out.fromBufferAttribute(mesh.geometry.attributes.position as THREE.BufferAttribute, index);
  mesh.applyBoneTransform(index, out);
  return mesh.localToWorld(out);
}

/** Barycentric weights of point p on triangle (a,b,c) - all in the same
 *  (world) space, so the weights stay valid as the triangle deforms. */
function barycentric(p: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, out: THREE.Vector3): boolean {
  _e1.subVectors(b, a);
  _e2.subVectors(c, a);
  _ep.subVectors(p, a);
  const d11 = _e1.dot(_e1), d12 = _e1.dot(_e2), d22 = _e2.dot(_e2);
  const denom = d11 * d22 - d12 * d12;
  if (Math.abs(denom) < 1e-10) {return false;}
  const d1 = _ep.dot(_e1), d2 = _ep.dot(_e2);
  const v = (d22 * d1 - d12 * d2) / denom;
  const w = (d11 * d2 - d12 * d1) / denom;
  out.set(1 - v - w, v, w);
  return true;
}

/** Bind a stick contact to the victim's rig. Triangle-true when the
 *  skinned ray lands; nearest-bone when it threads between polygons;
 *  null when the victim's mesh isn't there at all (not loaded, resolver
 *  absent) - callers fall back to the legacy pivot-offset ride. */
export function bindToVictim(playerId: string, contact: THREE.Vector3, flightDir: THREE.Vector3): BoneBinding | null {
  const rig = resolver?.(playerId);
  const root = rig?.object3D;
  if (!root) {return null;}

  const skinned: THREE.SkinnedMesh[] = [];
  const bones: THREE.Bone[] = [];
  const seen = new Set<THREE.Bone>();
  root.traverse((o): void => {
    const sm = o as THREE.SkinnedMesh;
    if (!sm.isSkinnedMesh) {return;}
    skinned.push(sm);
    for (const b of sm.skeleton.bones) {
      if (!seen.has(b)) {seen.add(b); bones.push(b);}
    }
  });
  if (bones.length === 0) {return null;}

  // Surface walk onto the true animated mesh. Primary ray: victim core
  // outward THROUGH the contact - the contact sits on the capsule around
  // the body, so the surface point lies on the pivot-to-contact line no
  // matter how oblique the shot was; a flight-line ray can skim past a
  // limb entirely. The flight line stays as the fallback for contacts
  // nearly dead-center (a zero-length pivot ray has no direction).
  // Both rays tolerate the render-vs-truth divergence: the visible mesh
  // is client-interpolated and can sit a meter or more off the wire
  // truth the contact was measured in, so both run long.
  _surf.copy(contact);
  let triHit: { mesh: THREE.SkinnedMesh; face: { a: number; b: number; c: number } } | null = null;
  if (skinned.length > 0) {
    _bonePos.setFromMatrixPosition(bones[0]!.matrixWorld); // root-ish core
    _dir.copy(contact).sub(_bonePos);
    const coreLen = _dir.length();
    if (coreLen > 0.05) {
      _dir.normalize();
      _origin.copy(_bonePos).addScaledVector(_dir, Math.max(0, coreLen - 3));
      _ray.set(_origin, _dir);
      _ray.far = 6;
      const hits = _ray.intersectObjects(skinned, false);
      if (hits.length > 0 && hits[0]!.face) {
        _surf.copy(hits[0]!.point);
        triHit = { mesh: hits[0]!.object as THREE.SkinnedMesh, face: hits[0]!.face };
      }
    }
    if (!triHit && flightDir.lengthSq() > 0.001) {
      _dir.copy(flightDir).normalize();
      _origin.copy(contact).addScaledVector(_dir, -3);
      _ray.set(_origin, _dir);
      _ray.far = 6;
      const hits = _ray.intersectObjects(skinned, false);
      if (hits.length > 0 && hits[0]!.face) {
        _surf.copy(hits[0]!.point);
        triHit = { mesh: hits[0]!.object as THREE.SkinnedMesh, face: hits[0]!.face };
      }
    }
  }

  if (triHit) {
    // Triangle-true: weights computed against the CURRENT skinned vertex
    // positions, valid for every future pose of the same triangle.
    const { mesh, face } = triHit;
    skinnedVertexWorld(mesh, face.a, _va);
    skinnedVertexWorld(mesh, face.b, _vb);
    skinnedVertexWorld(mesh, face.c, _vc);
    const w = new THREE.Vector3();
    if (barycentric(_surf, _va, _vb, _vc, w)) {
      const err = contact.clone().sub(_surf);
      return { kind: 'tri', mesh, a: face.a, b: face.b, c: face.c, w0: w.x, w1: w.y, w2: w.z, err };
    }
    // Degenerate triangle - fall through to the bone tier.
  }

  // Bone tier: nearest bone to the surface point, bone-local offset.
  let best: THREE.Bone | null = null;
  let bestD2 = Infinity;
  for (const b of bones) {
    _bonePos.setFromMatrixPosition(b.matrixWorld);
    const d2 = _bonePos.distanceToSquared(_surf);
    if (d2 < bestD2) {bestD2 = d2; best = b;}
  }
  if (!best) {return null;}
  _inv.copy(best.matrixWorld).invert();
  const local = _surf.clone().applyMatrix4(_inv);
  if (local.length() > 0.6) {local.setLength(0.6);}
  const resolved = local.clone().applyMatrix4(best.matrixWorld);
  const err = contact.clone().sub(resolved);
  return { kind: 'bone', bone: best, local, err };
}

/** Resolve a binding to a world position THIS frame. Callers add the
 *  decaying migration residual themselves - it's their state. */
export function resolveBinding(binding: BoneBinding, out: THREE.Vector3): THREE.Vector3 {
  if (binding.kind === 'tri') {
    const { mesh } = binding;
    skinnedVertexWorld(mesh, binding.a, _va);
    skinnedVertexWorld(mesh, binding.b, _vb);
    skinnedVertexWorld(mesh, binding.c, _vc);
    return out.set(
      _va.x * binding.w0 + _vb.x * binding.w1 + _vc.x * binding.w2,
      _va.y * binding.w0 + _vb.y * binding.w1 + _vc.y * binding.w2,
      _va.z * binding.w0 + _vb.z * binding.w1 + _vc.z * binding.w2,
    );
  }
  return out.copy(binding.local).applyMatrix4(binding.bone.matrixWorld);
}
