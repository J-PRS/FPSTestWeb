// Terrain GLSL - vertex displacement over the clipmap + fragment shading
// (scorch decals, fog, lighting). Kept apart from terrain.ts so the clipmap
// machinery reads without two pages of shader text.

// Decal uniform pools, tiered by the device's real fragment-uniform cap.
// The full shader pushes ~330 uniform vectors (216 in these pools alone);
// a capped mobile GPU (MAX_FRAGMENT_UNIFORM_VECTORS = 256, common on
// Adreno-class parts) links it, then invalidates the program at draw -
// terrain silently renders nothing. Slot arrays are count-gated anyway
// (scorchCount/splatCount/fieldCount), so shrinking pools only loses
// decal slots, never behavior. EVERY material compiling terrainFrag must
// bake these into defines.
const DECAL_TIERS = [
  { cap: 384, scorch: 16, splat: 24, field: 32 },
  { cap: 224, scorch: 8, splat: 10, field: 14 },
  { cap: 0, scorch: 4, splat: 4, field: 8 },
];
const decalTier = ((): { cap: number; scorch: number; splat: number; field: number } => {
  try {
    if (typeof document === 'undefined') {return DECAL_TIERS[0]!;}
    const c = document.createElement('canvas');
    const gl = (c.getContext('webgl2') ?? c.getContext('webgl')) as WebGLRenderingContext | null;
    const cap = gl ? (gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_VECTORS) as number) : 0;
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    for (const t of DECAL_TIERS) {if (cap >= t.cap) {return t;}}
    return DECAL_TIERS[DECAL_TIERS.length - 1]!;
  } catch { return DECAL_TIERS[0]!; }
})();
export const SCORCH_N = decalTier.scorch;
export const SPLAT_N = decalTier.splat;
export const FIELD_N = decalTier.field;

export const terrainVert = /* glsl */`
  uniform sampler2D heightMap;
  uniform float hmWorldScale;
  uniform float hScale;
  uniform vec2 gridOrigin;
  uniform float levelScale;
  uniform float gridSpacing;   // REAL vertex spacing of this level's mesh
  uniform float parentSpacing; // next-coarser level's real vertex spacing (0 = outermost)
  uniform vec2 parentOrigin;   // next-coarser level's snapped gridOrigin
  // CDLOD per-vertex distance morph (Strugar): x = morph start distance,
  // y = morph end (the LOD range edge). Each vertex blends onto the
  // parent chord through the last slice of its node's range band, so a
  // level swap happens after the surfaces already coincide. Rings pass
  // (1e9, 1e9) = off.
  uniform vec2 morphRange;
  // Per-side weld mask (x-, x+, z-, z+): 1 = morph this side's outer band
  // onto the parent chord. CDLOD only welds sides facing a strictly
  // coarser neighbour - finer/equal neighbours weld onto US, so pulling
  // our edge to the grandparent chord there opens a trench. Rings = 1111.
  uniform vec4 morphSides;
  uniform float skirtDepth;

  varying vec3 vNormal;
  varying vec3 vWorldPos;
  varying vec3 vCameraPos;

  // CDLOD skirt ring: 1 on the duplicated boundary loop, which hangs
  // straight down as a curtain hiding T-junction cracks behind it.
  // Ring-clipmap geometry lacks the attribute and reads the default 0.
  attribute float skirt;

  #include <shadowmap_pars_vertex>

  // R is the exact field; G/B/A carry a min-pool of it at each coarse
  // level's reach, so a coarse chord can never hang above the collider
  // (the remote-under-terrain class - heightmap.ts packLodMin). level i
  // reads channel i; the parent chord reads channel i+1.
  uniform vec4 heightSel;
  uniform vec4 parentSel;

  float sampleHeightGPU(vec2 worldXZ) {
    vec2 uv = fract(worldXZ / hmWorldScale);
    return dot(texture2D(heightMap, uv), heightSel) * hScale;
  }

  float sampleParentGPU(vec2 worldXZ) {
    vec2 uv = fract(worldXZ / hmWorldScale);
    return dot(texture2D(heightMap, uv), parentSel) * hScale;
  }

  // The parent ring's drawn surface: a two-triangle linear chord of the
  // field over the parent's coarser lattice - the SAME diagonal split the
  // flat-grid index buffer uses. (An earlier scheme morphed the COARSE
  // ring toward the fine chord instead: a linear interp between two
  // coarser-lattice chord values can never equal the fine level's 5m
  // boundary polyline, so hairline T-junction holes survived every LOD
  // edge. The classic fix welds from the FINE side - morph the outer
  // verts onto the parent's drawn surface, where they coincide by
  // construction.)
  float parentChord(vec2 worldXZ) {
    vec2 local = worldXZ - parentOrigin;
    vec2 cell0 = floor(local / parentSpacing) * parentSpacing;
    vec2 f = (local - cell0) / parentSpacing;
    vec2 c00 = parentOrigin + cell0;
    float s00 = sampleParentGPU(c00);
    float s10 = sampleParentGPU(c00 + vec2(parentSpacing, 0.0));
    float s01 = sampleParentGPU(c00 + vec2(0.0, parentSpacing));
    float s11 = sampleParentGPU(c00 + vec2(parentSpacing, parentSpacing));
    return f.x + f.y <= 1.0
      ? s00 + (s10 - s00) * f.x + (s01 - s00) * f.y
      : s11 + (s10 - s11) * (1.0 - f.y) + (s01 - s11) * (1.0 - f.x);
  }

  // Near this level's outer edge, morph field height onto the parent
  // chord - full blend at the interior edge row, so the boundary
  // polyline lies ON the parent's triangles at every vertex and the
  // discard-hole seam is watertight regardless of lattice parity.
  float getMorphHeight(vec2 worldXZ) {
    // One texel carries every level's field: h uses this level's channel,
    // the eye-distance height uses R (the exact field) on EVERY level.
    // The distance morph must evaluate the same height on both sides of a
    // LOD boundary or the two leaves compute different morph weights for
    // the same world vertex and the weld cracks even at full blend
    // (Frostbite terrain paper's consistency requirement); R costs nothing
    // extra here because it rides the same fetch.
    vec4 tex = texture2D(heightMap, fract(worldXZ / hmWorldScale));
    float h = dot(tex, heightSel) * hScale;
    float hExact = tex.r * hScale;
    if (parentSpacing <= 0.0) return h;
    vec2 d = worldXZ - gridOrigin;
    float halfOuter = levelScale * 0.5;
    float morphStart = halfOuter - parentSpacing * 2.0;
    // Per-side weld: only morph bands whose neighbour across that edge is
    // coarser (morphSides); corners take the max of their two sides.
    float sideX = d.x < 0.0 ? morphSides.x : morphSides.y;
    float sideZ = d.y < 0.0 ? morphSides.z : morphSides.w;
    float w = max(
      abs(d.x) <= morphStart ? 0.0 : smoothstep(morphStart, halfOuter, abs(d.x)) * sideX,
      abs(d.y) <= morphStart ? 0.0 : smoothstep(morphStart, halfOuter, abs(d.y)) * sideZ);
    // Distance morph: 3D eye distance of THIS vertex vs the node's LOD
    // range - the far side of a node morphs before the near side, which
    // is what makes CDLOD transitions continuous (Strugar Fig.5).
    float eyeDist = distance(vec3(worldXZ.x, hExact, worldXZ.y), cameraPosition);
    w = max(w, clamp((eyeDist - morphRange.x) / max(morphRange.y - morphRange.x, 0.001), 0.0, 1.0));
    if (w <= 0.0) return h;
    return mix(h, parentChord(worldXZ), w);
  }

  void main() {
    vec2 worldXZ = gridOrigin + position.xz * levelScale;

    float eps = 2.5; // fixed across levels: spacing-scaled eps gave each level different normals for the same boundary terrain - the knife-cut shading seam
    float h = getMorphHeight(worldXZ);

    float hL = getMorphHeight(worldXZ - vec2(eps, 0.0));
    float hR = getMorphHeight(worldXZ + vec2(eps, 0.0));
    float hD = getMorphHeight(worldXZ - vec2(0.0, eps));
    float hU = getMorphHeight(worldXZ + vec2(0.0, eps));
    vNormal = normalize(vec3(hL - hR, 2.0 * eps, hD - hU));

    vec3 worldPos = vec3(worldXZ.x, h, worldXZ.y);
    // Skirt curtain: drop the duplicated rim straight down. Depth scales
    // with this level's spacing - the crack it hides is bounded by the
    // coarse chord's deviation, which grows with the lattice window.
    // Computed AFTER the morph so the curtain top coincides exactly with
    // the (morphed) boundary polyline it insures.
    // vWorldPos keeps the UNDROPPED height: the frag colors terrain by
    // height bands, and dropped pixels fell into valley bands - visible
    // as lines cutting across. Curtain pixels must shade exactly like
    // the surface they dropped from; only the raster position descends.
    vWorldPos = worldPos;
    vCameraPos = cameraPosition;
    // Only drop the rim on sides facing a COARSER neighbour (morphSides):
    // same-level neighbours share the exact lattice - no crack can exist
    // there, so the curtain was pure noise slicing continuous terrain (the
    // visible vertical inset plane); finer neighbours cover their own side.
    vec2 sd = worldXZ - gridOrigin;
    float halfO = levelScale * 0.5;
    float smX = abs(sd.x) >= halfO - 0.001 ? (sd.x < 0.0 ? morphSides.x : morphSides.y) : 0.0;
    float smZ = abs(sd.y) >= halfO - 0.001 ? (sd.y < 0.0 ? morphSides.z : morphSides.w) : 0.0;
    worldPos.y -= skirt * max(smX, smZ) * skirtDepth * gridSpacing;

    // Shadow-receive coords - computed manually so vNormal (already
    // world-space) provides the bias offset; the mesh transform is identity.
    #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
      for ( int i = 0; i < NUM_DIR_LIGHT_SHADOWS; i ++ ) {
        vec4 shadowWorldPosition = vec4(worldPos, 1.0) + vec4(vNormal * directionalLightShadows[ i ].shadowNormalBias, 0.0);
        vDirectionalShadowCoord[ i ] = directionalShadowMatrix[ i ] * shadowWorldPosition;
      }
    #endif

    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
  }
`;

// terrainFrag moved to its own module for the file-length cap; re-export
// so every importer of terrainShaders keeps working unchanged.
export { terrainFrag } from './terrainFrag.js';
