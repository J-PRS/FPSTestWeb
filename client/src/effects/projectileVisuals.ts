// Projectile visuals: shared geometry/material caches, mesh + glow + ribbon
// construction, and the per-frame mesh update (orientation/ramp-in/glow scale).
// Kept out of Projectile.ts so the class file is flight+collision only.
import * as THREE from 'three';
import { BLOOM_LAYER, EMIT_GAIN } from '../core/config.js';
import type { ProjectileConfig } from '../projectiles/types.js';
import { RibbonTrail } from './RibbonTrail.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { registerDiag, markProbe } from '../core/fxDiag.js';
import { acquireBatch, retireBatch, type BatchMap } from '../core/batchPool.js';
import { settings } from '../core/settings.js';
import { markLeakRetained } from '../core/leakWatch.js';

const MESH_GEO_CACHE = new Map<string, THREE.BufferGeometry>();
// Projectile materials are never mutated after construction - share per color
// so rapid fire doesn't create/dispose a material every shot
const BODY_MAT_CACHE = new Map<number, THREE.Material>();
const GLOW_MAT_CACHE = new Map<string, THREE.MeshBasicMaterial>();
const GLOW_GEO = new THREE.SphereGeometry(1, 12, 12);
// Vapor-cone silhouette: unit cone TRAILING the shell - apex rooted at
// the body, skirt flaring backward along -Z. (A forward spearhead read
// wrong; the wake belongs behind the shell. Own-shell camera overlap is
// accepted - the proxy hitbox match is a separate problem.)
const CONE_GEO = ((): THREE.ConeGeometry => {
  const g = new THREE.ConeGeometry(1, 1, 24, 1, true);
  g.rotateX(Math.PI / 2);   // cone axis +Y → +Z (apex forward)
  g.translate(0, 0, -0.5);  // apex at the shell, base 1 unit behind
  return g;
})();
// Spearhead length as a multiple of its collar radius.
const CONE_LEN = 1.4;

// Energy filaments for the cone skirt - apex-hot alpha that fades to
// nothing at the base, streaked around the circumference so the surface
// reads as braided light, not a solid sail. Shared by all cone pools.
let _coneAlphaTex: THREE.Texture | null = null;
function getConeAlphaTex(): THREE.Texture {
  if (_coneAlphaTex) {return _coneAlphaTex;}
  const S = 128;
  const cv = document.createElement('canvas');
  cv.height = S;
  cv.width = cv.height;
  const ctx = cv.getContext('2d')!;
  const img = ctx.createImageData(S, S);
  for (let y = 0; y < S; y += 1) {
    for (let x = 0; x < S; x += 1) {
      const u = x / S, v = y / S; // v: 0 apex → 1 base (cone UVs)
      // Bright collar near the apex, soft falloff to the skirt edge.
      // map-mode (not alphaMap): the texture IS the additive color, so
      // texels must sit high - a mostly-dark map renders ~invisible.
      let a = Math.max(0, 1 - v * 1.35);
      a = a * a * 0.7 + 0.3 * a; // gentle shoulder, base keeps ~0.15
      // Braided filaments: subtle rope breakup over the lit veil.
      const fil = 0.72 + 0.28 * (0.5 + 0.5 * Math.sin(u * Math.PI * 14 + v * 9))
        * (0.5 + 0.5 * Math.sin(u * Math.PI * 6 - v * 13));
      a *= fil;
      // alphaMap samples the GREEN channel - the pattern must live in
      // RGB, not the image's own alpha byte.
      const i = (y * S + x) * 4;
      img.data[i + 2] = a * 255;
      img.data[i + 1] = img.data[i + 2];
      img.data[i] = img.data[i + 1];
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = THREE.RepeatWrapping; // u wraps around the cone seam
  _coneAlphaTex = t;
  return t;
}

function getBodyMat(color: number, lit = false): THREE.Material {
  const key = lit ? -color - 1 : color; // lit entries share the cache map
  let m = BODY_MAT_CACHE.get(key);
  if (!m) {
    m = lit
      // Iron shells: a lit body + faint specular sheen - the sphere reads
      // as metal under the sun, not a flat dark disc. Mild emissive keeps
      // the silhouette alive in shadow.
      ? new THREE.MeshPhongMaterial({
          color: new THREE.Color(color).multiplyScalar(1.3),
          specular: 0x44_44_44, shininess: 24,
          emissive: new THREE.Color(color).multiplyScalar(0.25),
        }) as THREE.Material
      : new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(EMIT_GAIN) });
    BODY_MAT_CACHE.set(key, m);
  }
  return m;
}

const _white = new THREE.Color(0xFF_FF_FF);

// Pool bodies share ONE white-at-EMIT_GAIN basic material; the shell's
// meshColor rides the instanceColor slot instead. Multiplication is
// component-wise commutative, so the rendered tint is bit-identical to
// the old per-color baked material - but shells of a shape+radius now
// pool together regardless of color, collapsing the per-variant pool
// fragmentation (~25 body pools -> ~10 in a busy match).
const POOL_BODY_MAT = new THREE.MeshBasicMaterial({ color: new THREE.Color(EMIT_GAIN, EMIT_GAIN, EMIT_GAIN) });

// Glow pools share one white-at-EMIT_GAIN material per (opacity, flash,
// cone) triple; the glow color rides the instance tint like body shells.
// Fold math: plain glows tint exact color (white × color = old baked
// color × white). Flash glows pulse lerp(base, crest, f) in tint space,
// which lands bit-identical to the old crest-baked material scaled by
// the base/crest ratio: multiplication is component-wise commutative.
// Opacity can't fold (not part of instanceColor) so it stays in the key.
function getGlowMat(opacity: number, flash: boolean, cone = false): THREE.MeshBasicMaterial {
  const key = `${opacity}|${flash ? 'f' : ''}|${cone ? 'c' : ''}`;
  let m = GLOW_MAT_CACHE.get(key);
  if (!m) {
    m = new THREE.MeshBasicMaterial((((Object.assign({}, {color: new THREE.Color(EMIT_GAIN, EMIT_GAIN, EMIT_GAIN),transparent: true,opacity,depthWrite: false,side: THREE.DoubleSide}, (cone ? { blending: THREE.AdditiveBlending, map: getConeAlphaTex(), fog: false } : {}))))));
    GLOW_MAT_CACHE.set(key, m);
  }
  return m;
}
/** The javelin shell's merged spear geometry (cached) - shared by the
 *  projectile pools and the BoltLauncher's loaded-spear viewmodel prop
 *  so the bore prop is the same silhouette you throw. */
export function javelinGeometry(): THREE.BufferGeometry {
  return getMeshGeo('javelin', 0.15);
}

/** The longbow arrow's merged geometry (cached) - ONE silhouette shared
 *  by the flight mesh, the terrain embeds, and the viewmodel's nocked
 *  arrow, so the three can never read as different objects again. */
export function arrowGeometry(): THREE.BufferGeometry {
  return getMeshGeo('arrow', 0.15);
}

/** Impact nade palette carrier: vertex colors do all the work (gunmetal
 *  plates, HDR teal valleys), so one material serves the throw pool AND
 *  the tipped-arrow props - recoloring happens in the geometry bake or
 *  nowhere. White base is the multiplicative identity. */
export const TERAFLINT_MATERIAL = new THREE.MeshBasicMaterial({ vertexColors: true });

/** The impact nade's crust-on-core geometry (cached) - shared by the
 *  thrown shell's pool, the viewmodel's arrowhead prop and the in-flight
 *  tipped follower so all three reads are the same object. Radius is the
 *  row's true bodyRadius; consumers scale the node, not the bake. */
export function teraflintGeometry(): THREE.BufferGeometry {
  return getMeshGeo('teraflint', 0.25);
}

/** Standalone body mesh for a config (lab previews, throwaway use) -
 *  same geometry+material resolution the live pool uses. */
export function shellMesh(config: ProjectileConfig): THREE.Mesh {
  const geo = getMeshGeo(config.meshType, config.bodyRadius);
  const mat = config.bodyMaterial ?? getBodyMat(config.meshColor, config.litMesh === true);
  return new THREE.Mesh(geo, mat);
}

/** Chain dart: compact bolt, tip apex AT the origin, body trailing -Z
 *  (same convention as javelin - pos is the head). Needle cone, slim
 *  shaft, small rear point - reads as a thrown grapple bolt, not a ball. */
function grapnelGeo(): THREE.BufferGeometry {
  const tip = new THREE.ConeGeometry(0.035, 0.18, 6);
  tip.rotateX(Math.PI / 2); tip.translate(0, 0, -0.09);
  const shaft = new THREE.CylinderGeometry(0.02, 0.014, 0.42, 6);
  shaft.rotateX(Math.PI / 2); shaft.translate(0, 0, -0.39);
  const collar = new THREE.CylinderGeometry(0.032, 0.032, 0.05, 6);
  collar.rotateX(Math.PI / 2); collar.translate(0, 0, -0.17);
  const butt = new THREE.ConeGeometry(0.014, 0.08, 6);
  butt.rotateX(-Math.PI / 2); butt.translate(0, 0, -0.62);
  const geo = mergeGeometries([tip, shaft, collar, butt])!;
  tip.dispose(); shaft.dispose(); collar.dispose(); butt.dispose();
  return geo;
}

function getMeshGeo(meshType: string, bodyRadius: number): THREE.BufferGeometry {
  const key = `${meshType}:${bodyRadius}`;
  let geo = MESH_GEO_CACHE.get(key);
  if (!geo) {
    if (meshType === 'disc') {
      geo = new THREE.CylinderGeometry(0.3, 0.3, 0.05, 16);
    } else if (meshType === 'ball') {
      // Thrown grenade - faceted icosphere reads as a ball at any angle,
      // unlike the oriented tube meant for rocket shells
      geo = new THREE.IcosahedronGeometry(bodyRadius, 1);
    } else if (meshType === 'rock') {
      // A chunk of stone, not a ball: icosphere with every vertex shoved
      // along its own normal by a deterministic hash (same geometry every
      // time - the cache key is the seed). Non-indexed + flat facet
      // normals read as fractured granite at 0.3m; a smooth sphere reads
      // as a featureless blob. Facet-to-facet value noise in the vertex
      // colors is the rock's speckle - no texture fetch needed.
      // IcosahedronGeometry is already non-indexed; calling toNonIndexed
      // here only makes THREE emit a console warning on every first rock.
      const base = new THREE.IcosahedronGeometry(bodyRadius, 1);
      const posA = base.getAttribute('position');
      const hash = (x: number, y: number, z: number): number => {
        const s = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43_758.547;
        return s - Math.floor(s);
      };
      const colors = new Float32Array(posA.count * 3);
      const disp = new Float32Array(posA.count);
      const n = new THREE.Vector3();
      for (let i = 0; i < posA.count; i += 1) {
        n.set(posA.getX(i), posA.getY(i), posA.getZ(i));
        const len = n.length() || 1;
        n.divideScalar(len);
        const d = (hash(n.x, n.y, n.z) - 0.5) * 0.55;
        disp[i] = d;
        const r = len * (1 + d);
        posA.setXYZ(i, n.x * r, n.y * r, n.z * r);
      }
      // Depth-cued shading, not random speckle: the displacement IS the
      // surface relief, so pushed-in dimples shade as crevices and pushed-
      // out knuckles catch light - the same depth cue the vertex-AO bake
      // gives dense weapon assemblies, derived free from the displacement
      // itself. Per FACE (3 consecutive verts share the facet) so the
      // shade bands along fracture planes; a small jitter keeps mineral
      // grain under the relief signal.
      for (let f = 0; f < posA.count / 3; f += 1) {
        const dAvg = (disp[f * 3] + disp[f * 3 + 1] + disp[f * 3 + 2]) / 3;
        const relief = dAvg / 0.275; // -1..1 across the displacement range
        const jitter = (hash(f * 0.37, 1.7, 4.1) - 0.5) * 0.14;
        const v = Math.min(1.2, Math.max(0.45, 0.82 + relief * 0.34 + jitter));
        for (let k = 0; k < 3; k += 1) {
          const i = f * 3 + k;
          colors[i * 3] = v; colors[i * 3 + 1] = v * 0.97; colors[i * 3 + 2] = v * 0.92;
        }
      }
      base.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      base.computeVertexNormals(); // non-indexed => per-face flat normals
      geo = base;
    } else if (meshType === 'teraflint') {
      // Impact nade, teraflint read (user 2026-12-17): gunmetal crust
      // plates over a teal-hot core. The crevices are REAL gaps, but the
      // plates are SLABS, not paper triangles - each shrunken face cap
      // extrudes downward into the core, so looking into a crevice you
      // see plate walls rising out of the melt, never air under a plate.
      // Detail 1 (80 faces): big few plates, thin crevices - detail 2
      // read as floating gravel (user 2026-12-17). Abstract by spec: no
      // nose, fins or "up" - the shell tumbles and rides arrowheads.
      const tfHash = (x: number, y: number, z: number): number => {
        const s = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43_758.547;
        return s - Math.floor(s);
      };
      const crustSrc = new THREE.IcosahedronGeometry(bodyRadius, 1); // non-indexed: 80 independent faces
      const src = crustSrc.getAttribute('position');
      const slabTop: number[] = [];
      const slabCol: number[] = [];
      const v0 = new THREE.Vector3(); const v1 = new THREE.Vector3(); const v2 = new THREE.Vector3();
      const cen = new THREE.Vector3();
      const tv = new THREE.Vector3();
      const pushTri = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, shade: number): void => {
        for (const v of [a, b, c]) {
          slabTop.push(v.x, v.y, v.z);
          slabCol.push(shade * 0.9, shade * 1.05, shade * 1.3); // gunmetal: cold blue-grey
        }
      };
      const EMBED = bodyRadius * 0.7; // slab bottoms dive well under the core skin - no air reads anywhere
      for (let f = 0; f < src.count / 3; f += 1) {
        v0.fromBufferAttribute(src, f * 3); v1.fromBufferAttribute(src, f * 3 + 1); v2.fromBufferAttribute(src, f * 3 + 2);
        cen.copy(v0).add(v1).add(v2).divideScalar(3);
        const h = tfHash(cen.x, cen.y, cen.z);
        // Shrink toward the centroid: thin crevices (0.78-0.86), plate
        // still most of the face. Renormalized back onto the sphere so
        // caps follow the curvature instead of sinking flat.
        const shrink = 0.78 + h * 0.08;
        const top: THREE.Vector3[] = [];
        const bot: THREE.Vector3[] = [];
        for (const vv of [v0, v1, v2]) {
          const t = new THREE.Vector3().copy(cen).addScaledVector(tv.copy(vv).sub(cen), shrink).normalize().multiplyScalar(bodyRadius);
          top.push(t);
          bot.push(t.clone().normalize().multiplyScalar(EMBED));
        }
        // Plate shade: per-face value jitter standing in for light on an
        // unlit shell; walls darker - they ARE the crevice shading.
        const capShade = 0.16 + h * 0.09;
        const wallShade = capShade * 0.45;
        pushTri(top[0]!, top[1]!, top[2]!, capShade);
        for (let e = 0; e < 3; e += 1) {
          const a = top[e]!; const b = top[(e + 1) % 3]!;
          const ab = bot[e]!; const bb = bot[(e + 1) % 3]!;
          pushTri(a, b, bb, wallShade);
          pushTri(a, bb, ab, wallShade);
        }
      }
      const crust = new THREE.BufferGeometry();
      crust.setAttribute('position', new THREE.BufferAttribute(new Float32Array(slabTop), 3));
      crust.setAttribute('color', new THREE.BufferAttribute(new Float32Array(slabCol), 3));
      // The hot core: close under the caps so crevices are shallow, teal
      // at bloom-feeding intensity with per-vertex molten variance.
      const coreGeo = new THREE.IcosahedronGeometry(bodyRadius * 0.9, 2);
      const cPos = coreGeo.getAttribute('position');
      const cColors = new Float32Array(cPos.count * 3);
      for (let i = 0; i < cPos.count; i += 1) {
        const j = 0.85 + tfHash(cPos.getX(i), cPos.getY(i), cPos.getZ(i)) * 0.3;
        cColors[i * 3] = 0.27 * 2.4 * j;
        cColors[i * 3 + 1] = 1 * 2.4 * j;
        cColors[i * 3 + 2] = 0.93 * 2.4 * j;
      }
      coreGeo.setAttribute('color', new THREE.BufferAttribute(cColors, 3));
      // crust lacks uv/normal - basic material needs neither, but the
      // merge demands one attribute religion: strip the core down too.
      coreGeo.deleteAttribute('uv');
      coreGeo.deleteAttribute('normal');
      geo = mergeGeometries([crust, coreGeo])!;
      crust.dispose(); coreGeo.dispose(); crustSrc.dispose();
    } else if (meshType === 'arrow') {
      // War arrow, ~1m, tip apex AT the origin (body trailing -Z) - same
      // emission convention as the javelin. Slim bodkin point, not a
      // lance blade: the shaft carries the read, fletching at the butt.
      // Slim target-shaft proportions: r/L ~ 1:50 like a real war arrow,
      // small bodkin, low flat fins - no butt taper, that was the
      // torpedo read.
      // Shaft front must overlap the cone base: apex at the origin puts
      // the bodkin base at z=-0.1, so the shaft runs -0.09..-0.95 - a
      // bare tangential contact (-0.10) z-fights its end cap open.
      const shaft = new THREE.CylinderGeometry(0.011, 0.01, 0.86, 6);
      shaft.rotateX(Math.PI / 2); shaft.translate(0, 0, -0.52);
      // Plate-cutter bodkin, not a pencil cone: a stout spike in DIAMOND
      // profile - widest a third of the way back, then tapering to the
      // neck as well as to the point. The back taper is the anti-armor
      // logic: no shoulder to wedge in the wound or catch on plate, the
      // punch drives clean through.
      // Lean like a nail, not fat like a wedge - and an OGIVE, not two
      // cones: real bodkins curve continuously from point to swell to
      // neck (no shoulder, nothing wedges on plate). Stacked ring
      // segments approximate the curve; two cones put a hard crease at
      // the widest ring and the head read as a faceted blob (user
      // 2026-12-17).
      // Nail proportions, not turnip: width:length ~1:5 across the spike
      // (a real bodkin runs 1:10; fatter and it reads as a bulb in first
      // person). Widest ring still well back, back-taper to the neck.
      const ogive: [number, number, number][] = [
        // [rTop, rBottom, len] stacked apex-first along -Z
        [0, 0.008, 0.045],
        [0.008, 0.012, 0.04],
        [0.012, 0.015, 0.025],
        [0.015, 0.0138, 0.02],
        [0.0138, 0.012, 0.015],
      ];
      const spikeParts: THREE.BufferGeometry[] = [];
      let zCursor = 0;
      for (const [rTop, rBot, len] of ogive) {
        const seg = new THREE.CylinderGeometry(rTop, rBot, len, 8);
        seg.rotateX(Math.PI / 2);
        seg.translate(0, 0, -(zCursor + len / 2));
        spikeParts.push(seg);
        zCursor += len;
      }
      // Socket: the forged neck binding head to shaft, a hair proud of
      // the shaft so the transition reads as metalwork, not a merge seam.
      const socket = new THREE.CylinderGeometry(0.013, 0.012, 0.025, 6);
      socket.rotateX(Math.PI / 2); socket.translate(0, 0, -0.153);
      const parts: THREE.BufferGeometry[] = [shaft, ...spikeParts, socket];
      for (let i = 0; i < 3; i += 1) {
        // Feather silhouette, not a plate: full height at the rear,
        // tapering low toward the tip - the classic swept fin read.
        // Shape x is the length axis (front at +x), extruded thin.
        const finShape = new THREE.Shape();
        finShape.moveTo(0, 0);          // rear base
        finShape.lineTo(0.11, 0);       // front base
        finShape.lineTo(0.085, 0.012);  // front top - tapered low
        finShape.lineTo(0, 0.034);      // rear top - full feather height
        finShape.closePath();
        const fin = new THREE.ExtrudeGeometry(finShape, { depth: 0.003, bevelEnabled: false });
        fin.rotateY(-Math.PI / 2); // shape +x (front) onto arrow +z, thickness onto x
        fin.translate(0.0015, 0.006, -0.935); // centered on the shaft axis (extrusion lands at x -0.003..0), butt end at the tail, base on the shaft skin
        fin.rotateZ(i * Math.PI * 2 / 3);
        parts.push(fin);
      }
      // ExtrudeGeometry (fins) is non-indexed, primitives are indexed -
      // the merge wants one religion: non-indexed, cheap at this size.
      geo = mergeGeometries(parts.map((pt): THREE.BufferGeometry => (pt.index ? pt.toNonIndexed() : pt)))!;
      for (const part of parts) {part.dispose();}
    } else if (meshType === 'javelin') {
      // Thrown spear, ~2.8m, tip apex AT the origin (body trailing -Z) -
      // pos is the head, so trail/ribbon emission lines up with the
      // visual point instead of the mid-shaft.
      // Lance taper: the haft thickens toward the head (0.09 fore,
      // 0.04 butt) - reads as a thrown lance, not a uniform pilum needle.
      const shaft = new THREE.CylinderGeometry(0.09, 0.04, 2.925, 6);
      shaft.rotateX(Math.PI / 2); shaft.translate(0, 0, -2.8375);
      // Spearhead blade, 1.3m, ball-shell thick (~0.3 = grenade ball):
      // the embed slides the apex ~0.4m under the surface, so anything
      // shorter reads as a bare shaft: ~0.9m of blade still clears the
      // dirt. Base at -1.3.
      const tip = new THREE.ConeGeometry(0.19, 1.3, 6);
      tip.rotateX(Math.PI / 2); tip.translate(0, 0, -0.65);
      // Back-facing flare behind the blade: the 0.19 blade base eases
      // down to the 0.09 shaft over 0.075m instead of stepping off.
      const flare = new THREE.CylinderGeometry(0.19, 0.09, 0.075, 6);
      flare.rotateX(Math.PI / 2); flare.translate(0, 0, -1.3375);
      // Socket collar at the head joint - hides the shaft/blade seam
      // and gives the fore-end its lance bulk. OFF for an A/B look -
      // the blade's 0.28 base may carry the front on its own.
      // const ball = new THREE.SphereGeometry(0.3, 8, 6);
      // ball.translate(0, 0, -1.15);
      // Same 60° point on the butt - apex facing -Z, base flush on the
      // shaft tail at -4.3.
      const butt = new THREE.ConeGeometry(0.04, 0.1, 6);
      butt.rotateX(-Math.PI / 2); butt.translate(0, 0, -4.35);
      geo = mergeGeometries([shaft, tip, flare, butt])!;
      shaft.dispose(); tip.dispose(); flare.dispose(); butt.dispose();
    } else if (meshType === 'grapnel') {
      geo = grapnelGeo();
    } else {
      geo = new THREE.CylinderGeometry(0.08, bodyRadius, 0.7, 6);
      geo.rotateX(Math.PI / 2);
    }
    markLeakRetained(geo, true);
    MESH_GEO_CACHE.set(key, geo);
  }
  return geo;
}

export interface ProjectileMeshes {
  mesh: THREE.Mesh;
  glowMesh: THREE.Mesh | null;
  ribbons: RibbonTrail[];
}

// ---- Instanced projectile shells ----
// A live scene carries ~30-40 projectiles mid-fight; each used to own a
// Mesh (+glow Mesh) = 2 draw calls + 2 material state changes apiece.
// Now all shells of a kind share one InstancedMesh: the returned Mesh
// is a state object (position/quaternion/scale) that never enters the
// scene - instanceSync() copies its transform into the slot each frame.
const INST_CAP = 256; // per InstancedMesh - overflow grows a sibling mesh
interface InstPool { mesh: THREE.InstancedMesh; free: number[]; scene: THREE.Scene; key: string }
// A kind's shells live in a LIST of pools - overflow spawns another
// InstancedMesh (one more draw call) instead of starving; emptied overflow
// meshes shrink back away on release.
const instPools: BatchMap<string, InstPool> = new Map();
const _instMat = new THREE.Matrix4();
const _zeroScale = new THREE.Vector3(0, 0, 0);

interface FadeTag { mat: THREE.Material; orig: THREE.Material | THREE.Material[]; start: number; dur: number; delay: number }
interface SlotTag { __inst?: { pool: InstPool; slot: number }; __fade?: FadeTag }

/** Start the opacity-fade window: cloned transparent material on the
 *  scene-attached mesh; the pool slot stays zero-scaled the whole window
 *  (syncProjectileInstance skips fading shells). The mesh's material
 *  slot is normally dead weight (state-only object), so the clone can
 *  live right on it. */
function beginMeshFade(scene: THREE.Scene, mesh: THREE.Mesh, mat: THREE.Material, foldable: boolean, config: ProjectileConfig): void {
  const fmat = (Array.isArray(mat) ? mat[0] : mat).clone();
  // Foldable shells carry their hue in the instance tint over a WHITE
  // pool material - the standalone clone must restate the color itself.
  if (foldable) {(fmat as THREE.MeshStandardMaterial).color?.setHex(config.meshColor);}
  fmat.transparent = true;
  fmat.opacity = config.meshFadeStart ?? 0;
  const maxLife = config.maxLifetime ?? 0;
  const dur = Math.min(config.meshFadeIn!, maxLife > 0 ? maxLife * 0.4 : config.meshFadeIn!);
  (mesh as SlotTag).__fade = { mat: fmat, orig: mesh.material, start: fmat.opacity, dur, delay: config.meshFadeDelay ?? 0 };
  mesh.material = fmat;
  scene.add(mesh);
  // Fresh instance slots are IDENTITY matrices (three.js init), not
  // zero - an unsynced slot is a full-scale shell at world origin.
  // Zero the fade slot up front; the sync skip keeps it there.
  const t = (mesh as SlotTag).__inst!;
  _instMat.compose(mesh.position, mesh.quaternion, _zeroScale);
  t.pool.mesh.setMatrixAt(t.slot, _instMat);
  t.pool.mesh.instanceMatrix.needsUpdate = true;
}

/** End a shell's opacity-fade window: drop the standalone transparent
 *  mesh, hand rendering back to the instanced pool. Idempotent - the
 *  release path calls it for shells dying mid-fade. */
export function endMeshFade(m: THREE.Mesh): void {
  const fade = (m as SlotTag).__fade;
  if (!fade) {return;}
  m.removeFromParent();
  fade.mat.dispose();
  m.material = fade.orig;
  delete (m as SlotTag).__fade;
}

function instPoolFor(scene: THREE.Scene, kind: string, geo: THREE.BufferGeometry, mat: THREE.Material, colored = false, shadows = false): InstPool {
  const key = `${scene.uuid  }|${  kind}`; // pools die with their scene - no cross-scene reuse
  return acquireBatch(instPools, key, (k) => {
    const mesh = new THREE.InstancedMesh(geo, mat, INST_CAP);
    if (colored) {
      // instanceColor buffer starts at WHITE (multiplicative identity) - 
      // unset slots must not render black.
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(INST_CAP * 3).fill(1), 3);
      mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    }
    mesh.matrixWorldAutoUpdate = false;
    mesh.castShadow = shadows; // body pools only - glow/additive pools never cast
    mesh.frustumCulled = false; // shells scatter; per-instance bounds don't exist
    mesh.count = 0;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.layers.enable(BLOOM_LAYER);
    scene.add(mesh);
    const p = { mesh, free: [], scene, key: k };
    markProbe(mesh, { kind: 'instPool', label: kind, pool: p });
    return p;
  },( p): boolean => p.free.length > 0 || p.mesh.count < INST_CAP);
}

function instAlloc(pool: InstPool): number {
  if (pool.free.length > 0) {return pool.free.pop()!;}
  // instPoolFor only hands out pools with room, so count is always < cap
  return ((pool.mesh.count += 1) - 1);
}

export function syncProjectileInstance(m: THREE.Mesh | null): void {
  const t = (m as SlotTag | null)?.__inst;
  if (!t || t.slot < 0) {return;}
  // Fading shells draw standalone - the pool slot must stay zero-scaled
  // or the shell double-renders (opaque instance + transparent mesh).
  if ((m as SlotTag).__fade) {return;}
  _instMat.compose(m!.position, m!.quaternion, m!.scale);
  t.pool.mesh.setMatrixAt(t.slot, _instMat);
  t.pool.mesh.instanceMatrix.needsUpdate = true;
}

const _instColor = new THREE.Color();

/** Per-instance tint for colored pools - multiplies the material color,
 *  so values ≤1 only ever darken toward the resting hue. */
export function syncProjectileInstanceColor(m: THREE.Mesh | null, color: THREE.Color): void {
  const t = (m as SlotTag | null)?.__inst;
  if (!t || t.slot < 0 || !t.pool.mesh.instanceColor) {return;}
  t.pool.mesh.setColorAt(t.slot, color);
  t.pool.mesh.instanceColor.needsUpdate = true;
}

export function releaseProjectileInstance(m: THREE.Mesh | null): void {
  if (m) {endMeshFade(m);} // death mid-fade: retire the standalone mesh + cloned material
  const t = (m as SlotTag | null)?.__inst;
  if (!t || t.slot < 0) {return;}
  _instMat.compose(m!.position, m!.quaternion, _zeroScale);
  t.pool.mesh.setMatrixAt(t.slot, _instMat);
  t.pool.mesh.instanceMatrix.needsUpdate = true;
  t.pool.free.push(t.slot);
  delete (m as SlotTag).__inst;
  // Shrink: an overflow mesh whose slots are ALL free is retired - the
  // first pool per kind is the floor so the common case stays one draw.
  retireBatch(instPools, t.pool.key, t.pool,(
    p): boolean => p.free.length === p.mesh.count,(
    p): void => { p.scene.remove(p.mesh); p.mesh.dispose(); });
}

/** Instancing census for the Alt+Q dump - pool count per shell kind plus
 *  total allocated/free slots; a count that grows unboundedly or a free
 *  stack that never drains is a release-side leak. */
export function instPoolDump(): Record<string, { pools: number; count: number; free: number }> {
  const out: Record<string, { pools: number; count: number; free: number }> = {};
  for (const [key, list] of instPools) {
    let count = 0, free = 0;
    for (const p of list) { count += p.mesh.count; free += p.free.length; }
    out[key.slice(key.indexOf('|') + 1)] = { pools: list.length, count, free };
  }
  return out;
}

// Spawn-scale so a 0.4s shotgun pellet still snaps to size fast.
const RAMP_IN_START = 0.2;
const RAMP_IN_DUR = 0.2;

export function rampInStartScale(config: ProjectileConfig): number {
  if (config.meshRampIn !== true) {return 1;}
  return config.meshStartScale ?? RAMP_IN_START;
}

export function rampInScale(config: ProjectileConfig, age: number): number {
  if (config.meshRampIn !== true) {return 1;}
  const start = rampInStartScale(config);
  const maxLife = config.maxLifetime ?? 0;
  const dur = Math.min(
    config.meshRampInDuration ?? RAMP_IN_DUR,
    maxLife > 0 ? maxLife * 0.4 : RAMP_IN_DUR,
  );
  return start + (1 - start) * Math.min(age / dur, 1);
}

/** Ribbon lanes for one shell - extracted from buildProjectileMeshes:
 *  the lane/ramp branching is self-contained and the parent's complexity
 *  ratchet was already at the ceiling. */
function buildProjectileRibbons(scene: THREE.Scene, config: ProjectileConfig): RibbonTrail[] {
  // Default ON - a config must opt OUT (`ribbonTrail: false`); opt-in
  // left nine shell types flying trail-less (grenades, GL, cannon...).
  if (config.ribbonTrail === false) {return [];}
  const color = config.ribbonColor ?? config.trailColors[0]?.getHex() ?? 0xFF_FF_FF;
  const width = config.ribbonWidth ?? 0.5;
  const life = config.ribbonLife ?? 0.3;
  // 3 lanes: wide outer band + thin bright core pair offset above/below -
  // reads as a glowing energy streak with depth instead of a flat line
  const coreColor = config.ribbonCoreColor === undefined
    ? new THREE.Color(color).lerp(new THREE.Color(0xFF_FF_FF), 0.6).getHex() // pale tint, not pure white - pure white blooms to a washout, a hue survives the bleed as color
    : new THREE.Color(config.ribbonCoreColor).lerp(new THREE.Color(0xFF_FF_FF), 0.35).getHex();
  // billboard=true: the strip re-sides to face the camera each frame -
  // the fixed-horizontal variant was edge-on to every level shot and
  // rendered as a zero-pixel line (ball ribbons already do this).
  const tag = `proj:${config.name}`;
  const noLod = config.ribbonNoLod === true;
  let ribbons: RibbonTrail[];
  if (config.ribbonLanes === 1) {
    ribbons = [RibbonTrail.acquire(scene, { color, width, life, billboard: true, noLod, tag })];
  } else if (config.ribbonLanes === 2) {
    // wide body + bright core at 40% - the streak has depth instead of
    // reading as one flat band
    ribbons = [
      RibbonTrail.acquire(scene, { color, width, life, billboard: true, noLod, tag }),
      RibbonTrail.acquire(scene, { color: coreColor, width: width * 0.4, life: life * 0.85, billboard: true, noLod, tag }),
    ];
  } else {
    ribbons = [
      RibbonTrail.acquire(scene, { color, width, life, billboard: true, noLod, tag }),
      RibbonTrail.acquire(scene, { color: coreColor, width: width * 0.35, life: life * 0.8, vOffset: width * 0.07, billboard: true, noLod, tag }),
      RibbonTrail.acquire(scene, { color: coreColor, width: width * 0.35, life: life * 0.8, vOffset: -width * 0.07, billboard: true, noLod, tag }),
    ];
  }
  // Unset ribbonRampIn falls back to the mesh's own spawn-grow window:
  // the streak's reach ramps in with the shell instead of appearing at
  // full length from the first frame. Explicit 0 opts out.
  const ramp = config.ribbonRampIn ?? (config.meshRampIn === true ? (config.meshRampInDuration ?? RAMP_IN_DUR) : 0);
  if (ramp > 0) {for (const r of ribbons) {r.rampIn(ramp);}}
  return ribbons;
}

export function buildProjectileMeshes(
  scene: THREE.Scene, config: ProjectileConfig, pos: THREE.Vector3,
): ProjectileMeshes {
  const geo = getMeshGeo(config.meshType, config.bodyRadius);
  const mat = config.bodyMaterial ?? getBodyMat(config.meshColor, config.litMesh === true); // shared - never mutated
  const mesh = new THREE.Mesh(geo, mat); // state only - rendered via the instanced pool
  mesh.position.copy(pos);
  // Spawn at the ramp-in start scale - prevents a one-frame full-size
  // flash before the first update shrinks it
  mesh.scale.setScalar(rampInStartScale(config));
  mesh.layers.enable(BLOOM_LAYER);
  // castShadow stays off - shells ride the per-frame sliver blob in
  // InstancedBlobShadows; the half-rate sun-map cast lagged ~1.5m at 60m/s.
  // Lit/custom-material shells keep per-material pooling (their emissive
  // can't fold into an instance tint); plain emissive shells share the
  // white pool material and carry meshColor in the instance tint.
  const foldable = !config.bodyMaterial && config.litMesh !== true;
  const bpool = foldable
    ? instPoolFor(scene, `body|${config.meshType}|${config.bodyRadius}`, geo, POOL_BODY_MAT, true, false)
    : instPoolFor(scene, `body|${config.meshType}|${config.bodyRadius}|${config.meshColor}`, geo, mat, false, false);
  (mesh as SlotTag).__inst = { pool: bpool, slot: instAlloc(bpool) };
  if (foldable) {syncProjectileInstanceColor(mesh, _instColor.setHex(config.meshColor));}
  // Opacity fade-in: the shell spends its first meshFadeIn seconds as a
  // scene-attached mesh with a cloned transparent material (per-instance
  // alpha doesn't exist in the pool), then joins the pool.
  if ((config.meshFadeIn ?? 0) > 0) {beginMeshFade(scene, mesh, mat, foldable, config);}

  const glowMesh = config.glowShell ? buildGlowMesh(scene, config, pos) : null;

  return { mesh, glowMesh, ribbons: buildProjectileRibbons(scene, config) };
}

function buildGlowMesh(scene: THREE.Scene, config: ProjectileConfig, pos: THREE.Vector3): THREE.Mesh {
  const flash = Boolean(config.glowPulse);
  const cone = config.glowShape === 'wakeCone';
  const glowMat = getGlowMat(config.glowOpacity, flash, cone); // shared, white - hue rides the instance tint
  const glowGeo = cone ? CONE_GEO : GLOW_GEO;
  const glowMesh = new THREE.Mesh(glowGeo, glowMat);
  glowMesh.position.copy(pos);
  glowMesh.layers.enable(BLOOM_LAYER);
  const gpool = instPoolFor(scene, `glow|${cone ? 'wakeCone' : 'sphere'}|${config.glowOpacity}|${flash ? 'f' : ''}`, glowGeo, glowMat, true);
  (glowMesh as SlotTag).__inst = { pool: gpool, slot: instAlloc(gpool) };
  // Resting tint IS the glow color - the pool material is white, so the
  // instance carries the hue. Flash pulses lerp toward the crest color.
  const base = new THREE.Color(config.glowColor);
  syncProjectileInstanceColor(glowMesh, base);
  if (flash) {
    const tag = glowMesh as SlotTag & { __restTint?: THREE.Color; __crestTint?: THREE.Color };
    tag.__restTint = base;
    tag.__crestTint = new THREE.Color(config.glowColor).lerp(_white, 0.7);
  }
  return glowMesh;
}

const _velDir = new THREE.Vector3();
const _lookTarget = new THREE.Vector3();
const _FORWARD = new THREE.Vector3(0, 0, 1);
const _tumbleAxis = new THREE.Vector3();

export function updateProjectileMesh(
  mesh: THREE.Mesh, glowMesh: THREE.Mesh | null,
  pos: THREE.Vector3, vel: THREE.Vector3, config: ProjectileConfig,
  ...rest: [age: number, hitRadius: number, tumble: { x: number; y: number; z: number }, dt: number, fuseAge?: number]
): void {
  const [age, hitRadius, tumble, dt, fuseAge = age] = rest;
  mesh.position.copy(pos);
  if (glowMesh) {updateGlowMesh(glowMesh, pos, vel, config, { age, hitRadius, fuseAge });}

  mesh.scale.setScalar(rampInScale(config, age) * (config.meshScale ?? 1));
  orientProjectileMesh(mesh, pos, vel, tumble, dt, config);

  const fade = (mesh as SlotTag).__fade;
  if (fade) {
    // meshFadeDelay: fully invisible lead-in - the shell's first visible
    // frame lands meters out where it's small; the ramp runs after.
    const t = (age - fade.delay) / fade.dur;
    if (t >= 1) {
      endMeshFade(mesh); // opaque now - the pool takes over below
    } else if (t > 0) {
      // Fast-early curve (easeOutQuad): ~50% opacity a third of the way
      // in, so the barely-visible tail doesn't eat the window.
      fade.mat.opacity = fade.start + (1 - fade.start) * (1 - (1 - t) ** 2);
    }
  }

  syncProjectileInstance(mesh);
  syncProjectileInstance(glowMesh);
}

function updateGlowMesh(
  glowMesh: THREE.Mesh, pos: THREE.Vector3, vel: THREE.Vector3,
  config: ProjectileConfig, frame: { age: number; hitRadius: number; fuseAge: number },
): void {
  const { age, hitRadius, fuseAge } = frame;
  glowMesh.position.copy(pos);
  // WAKE toggle off: zero the instanced slot - scale is rewritten per frame anyway.
  if (config.glowShape === 'wakeCone' && !settings.get('fps-wake')) {glowMesh.scale.setScalar(0); return;}
  // Glow scales with hitRadius (wake hitbox) so they always match
  const glowMultiplier = config.glowScale ?? 1;
  // Glow always ramps in at spawn even when the body opts out - a
  // full-size glow envelope near the muzzle swallows the camera for
  // the first frames (fullscreen color flash).
  const start = config.meshStartScale ?? RAMP_IN_START;
  const maxLife = config.maxLifetime ?? 0;
  const glowRamp = start + (1 - start) * Math.min(
    age / Math.min(config.meshRampInDuration ?? RAMP_IN_DUR, maxLife > 0 ? maxLife * 0.4 : RAMP_IN_DUR), 1);
  let gs = hitRadius * glowMultiplier * glowRamp;
  const restTint = (glowMesh as SlotTag & { __restTint?: THREE.Color }).__restTint;
  if (config.glowPulse) {
    const p = config.glowPulse;
    if (fuseAge >= 0) {
      // fuseRamp: blink quickens as the ARMED fuse dies - flight time
      // doesn't count (sticky shells arm on contact, fuseAge 0 at stick).
      const hz = p.fuseRamp && config.maxLifetime
        ? p.hz * (1 + 3 * (fuseAge / config.maxLifetime) ** 2) : p.hz;
      const s = Math.sin(age * hz * Math.PI * 2);
      gs *= 1 + p.depth * s;
      // Same wave drives a color flash toward the crest hue - s<0 holds
      // the resting tint so the blink reads OFF/ON. The crest is a color
      // now (not white): the pool material is shared white, so the tint
      // itself must carry the whole base→crest sweep.
      const f = Math.max(0, s) ** 2;
      const crest = (glowMesh as SlotTag & { __crestTint?: THREE.Color }).__crestTint ?? _white;
      _instColor.copy(restTint!).lerp(crest, f);
      syncProjectileInstanceColor(glowMesh, _instColor);
    } else if (restTint) {
      syncProjectileInstanceColor(glowMesh, restTint);
    }
  }
  // Z-fight guard: a shell whose glow radius crosses its own body
  // surface (sticky: hitMax ≈ bodyRadius, pulsing) shimmers as the
  // two instanced spheres coincide. The floor ramps too - an unscaled
  // floor at spawn pins a body-sized glow right at the muzzle.
  gs = Math.max(gs, (config.bodyRadius * 1.15 + 0.01) * glowRamp);
  if (config.glowShape === 'wakeCone') {
    // Shock collar: apex rides the shell, skirt trails -velocity.
    // Stationary frames keep the last orientation - a parked cone
    // still reads as the wake envelope.
    if (vel.lengthSq() > 0.01) {
      _velDir.copy(vel).normalize();
      glowMesh.quaternion.setFromUnitVectors(_FORWARD, _velDir);
    }
    // The collar radius IS the wake proxy hitbox - not gs (which
    // carries glowScale shrink). Coupled here so the visual can never
    // understate the live hit envelope; glowScale only tunes the
    // skirt's LENGTH for cone shapes.
    const cr = Math.max(hitRadius * glowRamp, (config.bodyRadius * 1.15 + 0.01) * glowRamp);
    glowMesh.scale.set(cr, cr, cr * CONE_LEN * glowMultiplier);
    // Static fade map - no scroll. The map is directional (apex-hot →
    // base-fade); any offset animation either rolls it around the
    // axis (u) or slides the fade off the cone (v).
  } else {
    glowMesh.scale.setScalar(gs);
  }
}

function orientProjectileMesh(
  mesh: THREE.Mesh, pos: THREE.Vector3, vel: THREE.Vector3,
  tumble: { x: number; y: number; z: number }, dt: number, config: ProjectileConfig,
): void {
  if (vel.lengthSq() <= 0.01) {return;}
  _velDir.copy(vel).normalize();
  if (config.meshType === 'disc') {
    _lookTarget.copy(pos).add(_velDir);
    mesh.lookAt(_lookTarget);
  } else if (config.meshType === 'ball') {
    // Spheres don't orient - they tumble. Spin around a fixed random
    // axis, rate proportional to speed so a lobbed ball visibly rotates
    _tumbleAxis.set(tumble.x, tumble.y, tumble.z).normalize();
    mesh.rotateOnAxis(_tumbleAxis, vel.length() * dt * 3);
  } else {
    mesh.quaternion.setFromUnitVectors(_FORWARD, _velDir);
  }
}

// Alt+Q census section - instanced shell pools (grow/shrink inventory).
registerDiag('inst', (): { inst: Record<string, { pools: number; count: number; free: number; }>; } => ({ inst: instPoolDump() }));
