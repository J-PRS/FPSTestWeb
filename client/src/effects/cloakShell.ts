// Cloak shell - the animated half of the cloak read. The body/gun itself
// just alpha-fades; THIS is what sells active camo: scanline bands crawling
// up the surface, a fresnel edge that pulses, and a faint noise shimmer,
// in the same contoured-shell family as the shield/mend fields but with
// its own identity (no hex lattice - that is shield territory; cloak gets
// horizontal scan bands, dimmer and colder).

import * as THREE from 'three';
import { UNGRADE_GLSL } from '../core/gradeGlsl.js';
import { VERT, VERT_SKINNED, fogUniforms, type ShieldBubble } from './shieldBubble.js';

const FRAG_CLOAK = /* glsl */ `
  uniform float uTime;
  uniform float uCloakT;
  uniform vec3 uColor;
  varying vec3 vNormalW;
  varying vec3 vPosW;
  varying vec3 vLocal;
  varying float vFog;

  ${UNGRADE_GLSL}

  void main() {
    vec3 V = normalize(cameraPosition - vPosW);
    float fres = pow(1.0 - abs(dot(V, normalize(vNormalW))), 2.0);

    // Scan bands sweeping up the body in object space - they stick to the
    // surface through poses, so the camo reads as energized, not static.
    float scan = 0.5 + 0.5 * sin(vLocal.y * 22.0 - uTime * 5.5);
    scan = pow(scan, 3.0); // thin bright lines, wide dark gaps

    // Slow positional shimmer so even the dark gaps breathe a little.
    float shimmer = 0.5 + 0.5 * sin(uTime * 3.0 + vLocal.x * 8.0 + vLocal.z * 6.0);

    float a = 0.03 + fres * 0.42 + scan * (0.10 + shimmer * 0.10) + shimmer * 0.02;
    a *= uCloakT; // activation transition - the shell breathes in with the fade
    a *= 1.0 - vFog;
    vec3 col = mix(uColor, vec3(0.88, 0.97, 1.0), fres * 0.7 + scan * 0.2);
    gl_FragColor = vec4(ungradeColor(col), clamp(a, 0.0, 0.85));
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

// Invisible depth-only twin material, shared by every cloak system (FP
// viewmodel + TP contoured). colorWrite:false renders nothing; the mesh
// writes the outermost surface depth in the opaque pass, before ANY
// transparent blending - interior pieces and backfaces then fail the
// depth test behind the skin and never shade. Without it the alpha-faded
// body is xray soup no matter what depthWrite the skin carries, because
// three.js draws transparent back-to-front: the interior blends in BEFORE
// the front skin gets its say. polygonOffset pushes the twin a hair back
// so the coplanar skin never knife-edges its own twin depth (separate
// draw calls are not bit-identical - fp reorder, the Unity ghost-shader
// trench lesson). Cost: transparent effects behind the body clip a hair
// early, and surfaces within one bias unit of the skin can leak.
let depthTwinMat: THREE.MeshBasicMaterial | null = null;
export function getDepthTwinMaterial(): THREE.MeshBasicMaterial {
  depthTwinMat ??= new THREE.MeshBasicMaterial({
    colorWrite: false, depthWrite: true,
    polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
  });
  return depthTwinMat;
}

function cloakMaterial(color: number, skinned: boolean): THREE.ShaderMaterial {
  const mat = new THREE.ShaderMaterial({
    vertexShader: skinned ? VERT_SKINNED : VERT,
    fragmentShader: FRAG_CLOAK,
    transparent: true,
    // depthWrite + FrontSide is the anti-xray conviction: on a creviced
    // body the additive shell otherwise sums every overlapping layer in
    // every fold (armpit gaps, under the backpack, armor seams) into
    // glowing soup that reads as see-through pieces. Writing depth makes
    // shell layers self-occlude - one scanline surface per pixel, still
    // additive, still energized. The depth twin already culled everything
    // behind the skin; this handles what the twin cannot - crevices whose
    // interior IS the foremost surface. Verified headless against the
    // additive-doubleside baseline (_scratch/sh-adddepth-front.png).
    depthWrite: true,
    side: THREE.FrontSide,
    blending: THREE.AdditiveBlending,
    uniforms: Object.assign(fogUniforms(), {
      uTime: { value: Math.random() * 100 }, // desync shells on the field
      uColor: { value: new THREE.Color(color) },
      uInflate: { value: 0.04 },
      uCloakT: { value: 1 }, // 0..1 transition progress; FP drives it, TP leaves it open
    }),
  });
  mat.name = 'cloakShell';
  return mat;
}

/** The raw cloak material - callers cloning a weapon group assign ONE
 *  shared instance to every mesh so a single uTime drives the whole gun. */
export function makeCloakShellMaterial(color = 0x59_B8_D8): THREE.ShaderMaterial {
  return cloakMaterial(color, false);
}

/** Contoured cloak - clones every SkinnedMesh under `modelRoot`, sharing
 *  skeleton/bind so the field hugs the body through every pose. Mirrors
 *  makeContouredShield's facade contract. Null when nothing skinned yet. */
export function makeContouredCloak(modelRoot: THREE.Object3D, color = 0x59_B8_D8): ShieldBubble | null {
  const skinned: THREE.SkinnedMesh[] = [];
  const rigid: THREE.Mesh[] = [];
  modelRoot.traverse((o): void => {
    if (o.userData.iffHull) {return;} // the IFF outline must not scanline
    if (o.userData.fxShell) {return;} // shell clones (own or shield/mend) must not nest
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh && (mesh.material as THREE.Material)?.name?.toLowerCase().includes('shell')) {return;} // shieldBubble/cloakShell materials
    if ((o as THREE.SkinnedMesh).isSkinnedMesh) {skinned.push(o as THREE.SkinnedMesh);}
    else if (mesh.isMesh) {rigid.push(mesh);}
  });
  if (skinned.length === 0 && rigid.length === 0) {return null;}

  const mat = cloakMaterial(color, true);
  // USE_SKINNING resolves per-object at compile, so the one material serves
  // both clone kinds - skinned bodies and the bone-parented gun alike.
  const clones: (THREE.SkinnedMesh | THREE.Mesh)[] = [];
  for (const src of skinned) {
    const clone = new THREE.SkinnedMesh(src.geometry, mat);
    clone.bind(src.skeleton, src.bindMatrix);
    clone.frustumCulled = false; // skinned verts can leave the bind-pose bounds
    clone.visible = false;
    clone.raycast = (): void => undefined;
    clone.userData.fxShell = true;
    // Depth twin: same skeleton, same deformation, writes depth only.
    // Child of the shell clone - the facade visibility toggle kills it
    // for free, and fxShell marking keeps re-cloak traversals out.
    const twin = new THREE.SkinnedMesh(src.geometry, getDepthTwinMaterial());
    twin.bind(src.skeleton, src.bindMatrix);
    twin.frustumCulled = false;
    twin.raycast = (): void => undefined;
    twin.userData.fxShell = true;
    clone.add(twin);
    src.add(clone);
    clones.push(clone);
  }
  // Rigid attachments - the gun bolted to the hand bone. Identity child of
  // the source mesh, so it rides the same bone chain for free. The TP gun
  // hot-swaps GEOMETRY in place on weapon switch (playerGun.setWeapon), so
  // the pairs are kept and the clone's geometry re-synced every update -
  // a captured reference would render the activation-time weapon forever.
  const rigidPairs: [THREE.Mesh, THREE.Mesh][] = [];
  for (const src of rigid) {
    const clone = new THREE.Mesh(src.geometry, mat);
    clone.frustumCulled = false;
    clone.visible = false;
    clone.raycast = (): void => undefined;
    clone.userData.fxShell = true;
    const twin = new THREE.Mesh(src.geometry, getDepthTwinMaterial());
    twin.frustumCulled = false;
    twin.raycast = (): void => undefined;
    twin.userData.fxShell = true;
    twin.userData.isDepthTwin = true;
    clone.add(twin);
    src.add(clone);
    clones.push(clone);
    rigidPairs.push([clone, src]);
  }

  const facade = new THREE.Group();
  Object.defineProperty(facade, 'visible', {
    get: (): boolean => clones[0]?.visible ?? false,
    set: (v: boolean): void => { for (const c of clones) {c.visible = v;} },
  });

  return {
    mesh: facade,
    flash(): void { /* cloak has no hit ripple - the flash hook is shield business */ },
    update(dt): void {
      mat.uniforms.uTime.value += dt;
      for (const [clone, src] of rigidPairs) {
        if (clone.geometry !== src.geometry) {
          clone.geometry = src.geometry;
          const twin = clone.children.find((c): boolean => c.userData.isDepthTwin === true) as THREE.Mesh | undefined;
          if (twin) {twin.geometry = src.geometry;}
        }
      }
    },
    dispose(): void {
      for (const c of clones) {c.parent?.remove(c);} // geometry is the model's - not ours to dispose
      mat.dispose();
    },
  };
}
