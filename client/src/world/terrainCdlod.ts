// CDLOD terrain (?terrainlod=cdlod): error-refined CDLOD (Strugar 2010,
// source/BasicCDLOD). The world is a quadtree of 32x32 grid nodes;
// each node's level comes from its NEAREST distance to the camera vs
// doubled range bands (canonical rule), PLUS one deviation: a node also
// refines while its geometric error bound (heightmap.ts cdlodNodeError)
// exceeds TAU of that distance - rough ground keeps detail past the
// band edge, which is what fixes the old min-pool ridge-sink.
//
// Transitions are the canonical per-vertex distance morph: the shader
// eases each vertex onto the parent chord through the last slice of the
// node's range band (uniform morphRange), so a level swap happens after
// the surfaces already coincide - no chunk pop in either direction.
// Per-side weld masks keep unequal-level boundaries watertight. CDLOD
// samples the EXACT field at every level (heightmap.ts packLodMin) -
// the ring clipmap's conservative min-pool invariant is deliberately
// traded away: coarse chords may sit slightly above the collider inside
// rough cells, but only at 200m+ where decimeters are unobservable, and
// exact vertices are what killed the minpool mushroom-rise.
import * as THREE from 'three';

import { setSurfaceCamera, type ClipmapSurfaceLevel } from './clipmapSurface.js';
import {
  CDLOD_NODE_DIVS, CDLOD_SPACINGS_M, cdlodNodeError, getWorldScale, heightRangeM, sampleHeight, sampleHeightLod,
} from './heightmap.js';
import { terrainVert } from './terrainShaders.js';
import { urlParams } from '../core/params.js';
import { markProbe } from '../core/fxDiag.js';

const LEVEL_COUNT = CDLOD_SPACINGS_M.length;
const EXTENTS = CDLOD_SPACINGS_M.map((s): number => s * CDLOD_NODE_DIVS); // 160/320/640/1280m
// LOD band edges [m]: level L owns nearest-distance band [E_L, E_{L+1})
// (canonical CDLOD selection: a node drawn at the level whose band its
// closest corner sits in). E_4 only bounds the outermost morph range.
const BAND_EDGES = [0, 200, 400, 800, 1600];
// Extra (non-canonical) rule: split while bound/dist > TAU - keeps
// ridges honest past the distance bands where the old rings sank.
// 0.02 rad ~24px at 1080p/90fov: error that big is unhideable, refinement
// fired only after the damage was already mushroom-visible. 0.006 ~7px
// is the first step toward pixel-scale; ?cdlodtau= overrides for tuning.
// Default 0.012 not 0.006: the tau-sweep probe (headless-test/tau-sweep.js)
// measured 0.006 and 0.012 producing IDENTICAL selections - the MAX_NODES
// cap already forced effTau to 0.012 everywhere interesting, so the
// stricter default bought zero quality and only thrashed the hysteresis.
// 0.024 halves node count - the potato tier, but visibly softens distant relief.
const TAU = Number(urlParams.get("cdlodtau")) || 0.012;
const MORPH_START_RATIO = 0.7; // morph over the last 30% of the band
const COVER = 2560;      // half-extent of terrain covered around the camera
const MAX_NODES = 400;   // mesh pool; overflow retries selection at looser TAU
const RESELECT_STEP = 8; // re-run selection after this much camera travel

interface Leaf { level: number; ix: number; iz: number; cx: number; cz: number }

interface NodeEntry {
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
  leaf: Leaf | null;
  surf: ClipmapSurfaceLevel;
}

// Numeric leaf key, not a string: probeLevel runs tens of thousands of
// times per selection and string allocation was the top CDLOD CPU cost.
// level < 8 and |ix|,|iz| < 2^19 keep the packed value under 2^53.
const KEY_STRIDE = 1 << 20;
const KEY_BIAS = 1 << 19;
const keyOf = (level: number, ix: number, iz: number): number =>
  (level * KEY_STRIDE + (ix + KEY_BIAS)) * KEY_STRIDE + (iz + KEY_BIAS);

/** 32x32 flat grid plus a skirt ring: the boundary loop duplicated with
 *  skirt=1, displaced straight DOWN in the vertex shader, so a T-junction
 *  crack between unequal levels hides behind a vertical terrain-shaded
 *  curtain instead of opening to the sky/void. Welds still run - skirts
 *  are the insurance, not the seam.
 *  Loop walks CCW seen from above (+y): -x/-z corner, +x along z-min,
 *  +z up the x-max edge, -x back along z-max, -z down x-min. */
export function createSkirtedGridGeometry(divisions: number): THREE.BufferGeometry {
  const n = divisions + 1;
  const interiorVerts = n * n;
  const rimVerts = divisions * 4;
  const positions = new Float32Array((interiorVerts + rimVerts) * 3);
  const skirt = new Float32Array(interiorVerts + rimVerts);
  const indices = new Uint16Array(divisions * divisions * 6 + rimVerts * 6);

  for (let iz = 0; iz < n; iz += 1) {
    for (let ix = 0; ix < n; ix += 1) {
      const vi = iz * n + ix;
      positions[vi * 3 + 0] = ix / divisions - 0.5;
      positions[vi * 3 + 1] = 0;
      positions[vi * 3 + 2] = iz / divisions - 0.5;
    }
  }
  for (let iz = 0; iz < divisions; iz += 1) {
    for (let ix = 0; ix < divisions; ix += 1) {
      const i = iz * n + ix;
      const ti = (iz * divisions + ix) * 6;
      indices[ti] = i;
      indices[ti + 1] = i + n;
      indices[ti + 2] = i + 1;
      indices[ti + 3] = i + 1;
      indices[ti + 4] = i + n;
      indices[ti + 5] = i + n + 1;
    }
  }

  // Rim loop: rimVert k copies boundary XZ of interior vertex b(k), skirt=1.
  // b(k) walks the boundary loop matching the interior index layout;
  // corners are owned by exactly one edge each.
  const rimInterior: number[] = [];
  for (let ix = 0; ix < divisions; ix += 1) {rimInterior.push(ix);}                          // z-min edge L->R
  for (let iz = 0; iz < divisions; iz += 1) {rimInterior.push(iz * n + divisions);}          // x-max edge T->B
  for (let ix = divisions; ix > 0; ix -= 1) {rimInterior.push(divisions * n + ix);}          // z-max edge R->L
  for (let iz = divisions; iz > 0; iz -= 1) {rimInterior.push(iz * n);}                      // x-min edge B->T
  for (let k = 0; k < rimVerts; k += 1) {
    const bi = rimInterior[k]!;
    const vi = interiorVerts + k;
    positions[vi * 3 + 0] = positions[bi * 3 + 0]!;
    positions[vi * 3 + 1] = 0;
    positions[vi * 3 + 2] = positions[bi * 3 + 2]!;
    skirt[vi] = 1;
  }
  // Curtain quad per rim segment: (b0,b1 interior) x (d0,d1 rim dupes).
  // Winding mirrors the interior chirality facing outward; if a side ever
  // reads inside-out in the F1 wire pass, flip the pair order here once.
  for (let k = 0; k < rimVerts; k += 1) {
    const k2 = (k + 1) % rimVerts;
    const b0 = rimInterior[k]!;
    const b1 = rimInterior[k2]!;
    const d0 = interiorVerts + k;
    const d1 = interiorVerts + k2;
    const ti = divisions * divisions * 6 + k * 6;
    indices[ti] = b0;
    indices[ti + 1] = d0;
    indices[ti + 2] = b1;
    indices[ti + 3] = b1;
    indices[ti + 4] = d0;
    indices[ti + 5] = d1;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('skirt', new THREE.BufferAttribute(skirt, 1));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  return geo;
}

/** Morph range (start, end) for a leaf - vertex eye-distance eases 0->1
 *  across it. End = the distance where the node's parent genuinely
 *  replaces it: the band edge for distance-driven leaves, extended to
 *  the parent's own error threshold for error-refined leaves (without
 *  this, a refined far node would morph away entirely and the extra
 *  detail would never show). L3's end is synthetic (no parent). */
function morphRangeOf(leaf: Leaf, level: number, tau: number): [number, number] {
  if (level >= LEVEL_COUNT - 1) {
    const end = BAND_EDGES[LEVEL_COUNT - 1]! * 2;
    return [BAND_EDGES[level]! + (end - BAND_EDGES[level]!) * MORPH_START_RATIO, end];
  }
  let end = Math.max(BAND_EDGES[level + 1]!, cdlodNodeError(level + 1, leaf.cx, leaf.cz) / tau);
  if (urlParams.get('cdlodmorphfix') !== '0') {
    // Nesting invariant: this leaf must finish welding onto the parent
    // chord before the parent starts its own morph away from it, or the
    // weld target moves mid-blend and the crack never closes at any
    // distance. Error-driven refinement stretches the end past the
    // parent's earliest possible start on rough terrain - clamp it back
    // inside. The leaf then draws fully welded until the swap, which is
    // correct CDLOD behaviour (morph completes BEFORE the level change).
    const coarseStartMin = BAND_EDGES[level + 1]!
      + (BAND_EDGES[level + 2]! - BAND_EDGES[level + 1]!) * MORPH_START_RATIO;
    end = Math.min(end, coarseStartMin);
  }
  const start = BAND_EDGES[level]! + (end - BAND_EDGES[level]!) * MORPH_START_RATIO;
  return [start, end];
}

export class TerrainCdlod {
  private scene: THREE.Scene;
  private baseUniforms: Record<string, THREE.IUniform>;
  private baseFrag: string;
  private baseDefines: Record<string, unknown> | undefined;
  private geo: THREE.BufferGeometry;
  private entries: NodeEntry[] = [];
  readonly surfaceNodes: ClipmapSurfaceLevel[] = [];
  private leaves: Leaf[] = [];
  private leafMap = new Map<number, Leaf>();
  private lastSelectX = Number.NaN;
  private lastSelectZ = Number.NaN;
  private selTau = TAU;
  /** Bumped when the leaf set changes - remote detail patches rebuild. */
  surfaceVersion = 0;
  stats = { leaves: 0, drawCalls: 0 };

  constructor(scene: THREE.Scene, baseMaterial: THREE.ShaderMaterial, geo: THREE.BufferGeometry) {
    this.scene = scene;
    this.geo = geo;
    this.baseUniforms = baseMaterial.uniforms;
    this.baseFrag = baseMaterial.fragmentShader;
    this.baseDefines = baseMaterial.defines;
  }

  private makeEntry(): NodeEntry {
    // Shared uniform OBJECTS (same refs as the ring materials) for every
    // global slot - fog/water/decal/palette setters mutate .value in place
    // and reach node materials for free. Only per-node slots get fresh
    // uniforms: origin/extent/channel selectors/morph.
    const perNode = {
      gridOrigin: { value: new THREE.Vector2(0, 0) },
      levelScale: { value: 0 },
      gridSpacing: { value: 0 },
      innerHalfSize: { value: 0 },
      innerGridOrigin: { value: new THREE.Vector2(0, 0) },
      parentSpacing: { value: 0 },
      parentOrigin: { value: new THREE.Vector2(0, 0) },
      heightSel: { value: new THREE.Vector4(1, 0, 0, 0) },
      parentSel: { value: new THREE.Vector4(0, 1, 0, 0) },
      morphRange: { value: new THREE.Vector2(0, 0) },
      morphSides: { value: new THREE.Vector4(1, 1, 1, 1) },
      edgeHalf: { value: 0 },
      skirtDepth: { value: urlParams.get('cdlodskirt') === null ? 0.4 : Number.parseFloat(urlParams.get('cdlodskirt') ?? '0.4') },
    };
    const material = new THREE.ShaderMaterial({
      vertexShader: terrainVert,
      fragmentShader: this.baseFrag,
      lights: true,
      transparent: urlParams.get('opaqueterrain') === '0',
      defines: this.baseDefines,
      uniforms: Object.assign({}, THREE.UniformsLib.lights, this.baseUniforms, perNode),
    });
    const mesh = new THREE.Mesh(this.geo, material);
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.renderOrder = -2;
    mesh.matrixAutoUpdate = false;
    mesh.matrixWorldAutoUpdate = false;
    mesh.updateMatrixWorld(true);
    mesh.visible = false;
    markProbe(mesh, { kind: 'fxMesh', label: 'terrainCdlod' });
    this.scene.add(mesh);
    const surf: ClipmapSurfaceLevel = {
      originX: 0, originZ: 0, halfSize: 0, levelScale: 0,
      spacing: 1, parentSpacing: 0, parentOriginX: 0, parentOriginZ: 0,
    };
    const entry: NodeEntry = { mesh, material, leaf: null, surf };
    this.entries.push(entry);
    return entry;
  }

  private nodeOrigin(): number { return -getWorldScale() * 0.5; }

  // Canonical CDLOD selection: a node refines while its NEAREST corner
  // reaches inside the next-finer band edge. Deviation: also refines
  // while its error bound exceeds TAU of that distance.
  private shouldSplit(level: number, cx: number, cz: number, ns: number, sel: { px: number; pz: number; tau: number }): boolean {
    if (level <= 0) {return false;}
    const minD = Math.max(Math.max(Math.abs(cx - sel.px), Math.abs(cz - sel.pz)) - ns * 0.5, 0);
    if (minD < BAND_EDGES[level]!) {return true;}
    return cdlodNodeError(level, cx, cz) / Math.max(minD, 1) > sel.tau;
  }

  private descend(level: number, ix: number, iz: number, sel: { px: number; pz: number; tau: number }, out: Leaf[]): void {
    const ns = EXTENTS[level]!;
    const cx = this.nodeOrigin() + ix * ns + ns * 0.5;
    const cz = this.nodeOrigin() + iz * ns + ns * 0.5;
    if (level > 0 && this.shouldSplit(level, cx, cz, ns, sel)) {
      const c = level - 1;
      this.descend(c, ix * 2, iz * 2, sel, out);
      this.descend(c, ix * 2 + 1, iz * 2, sel, out);
      this.descend(c, ix * 2, iz * 2 + 1, sel, out);
      this.descend(c, ix * 2 + 1, iz * 2 + 1, sel, out);
      return;
    }
    out.push({ level, ix, iz, cx, cz });
  }

  // Level of the leaf covering world point p (first map hit = finest).
  private probeLevel(x: number, z: number): number {
    const ox = this.nodeOrigin();
    for (let l = 0; l < LEVEL_COUNT; l += 1) {
      const ns = EXTENTS[l]!;
      const ix = Math.floor((x - ox) / ns);
      const iz = Math.floor((z - ox) / ns);
      if (this.leafMap.has(keyOf(l, ix, iz))) {return l;}
    }
    return LEVEL_COUNT - 1;
  }

  // Watertight constraint: neighbouring leaves may differ by at most one
  // level (the finer side's weld band lands on the coarser chord).
  // Splits the too-coarse leaf; rechecks until stable.
  private relaxNeighbours(): void {
    const eps = 0.5;
    // Probes are shared between adjacent leaves and repeat across the
    // 8-probe ring; a split is the only mutation, so clear on split.
    const probeCache = new Map<number, number>();
    for (let pass = 0; pass < 6; pass += 1) {
      let changed = false;
      for (const leaf of this.leaves.slice()) {
        const ns = EXTENTS[leaf.level]!;
        const x0 = this.nodeOrigin() + leaf.ix * ns;
        const z0 = this.nodeOrigin() + leaf.iz * ns;
        const probes: [number, number][] = [
          [x0 - eps, z0 + ns * 0.5], [x0 + ns + eps, z0 + ns * 0.5],
          [x0 + ns * 0.5, z0 - eps], [x0 + ns * 0.5, z0 + ns + eps],
          [x0 - eps, z0 - eps], [x0 + ns + eps, z0 - eps],
          [x0 - eps, z0 + ns + eps], [x0 + ns + eps, z0 + ns + eps],
        ];
        let tooCoarse = false;
        for (const [qx, qz] of probes) {
          const ck = Math.round(qx * 2) * 0x1_00_00_00_00 + Math.round(qz * 2);
          let lv = probeCache.get(ck);
          if (lv === undefined) { lv = this.probeLevel(qx, qz); probeCache.set(ck, lv); }
          if (lv + 1 < leaf.level) {tooCoarse = true; break;}
        }
        if (!tooCoarse || leaf.level <= 0) {continue;}
        this.leafMap.delete(keyOf(leaf.level, leaf.ix, leaf.iz));
        this.leaves.splice(this.leaves.indexOf(leaf), 1);
        const c = leaf.level - 1;
        for (const [ax, az] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
          const nix = leaf.ix * 2 + ax!, niz = leaf.iz * 2 + az!;
          const nns = EXTENTS[c]!;
          const child: Leaf = {
            level: c, ix: nix, iz: niz,
            cx: this.nodeOrigin() + nix * nns + nns * 0.5,
            cz: this.nodeOrigin() + niz * nns + nns * 0.5,
          };
          this.leaves.push(child);
          this.leafMap.set(keyOf(c, nix, niz), child);
        }
        probeCache.clear(); // leaf map changed - cached probes are stale
        changed = true;
      }
      if (!changed) {return;}
    }
  }

  private select(px: number, pz: number): void {
    const root = LEVEL_COUNT - 1;
    const ns = EXTENTS[root]!;
    const loX = Math.floor((px - COVER - this.nodeOrigin()) / ns);
    const hiX = Math.floor((px + COVER - this.nodeOrigin()) / ns);
    const loZ = Math.floor((pz - COVER - this.nodeOrigin()) / ns);
    const hiZ = Math.floor((pz + COVER - this.nodeOrigin()) / ns);
    // Rough maps can over-refine past the mesh pool - loosen TAU until
    // the leaf count fits rather than dropping coverage. Hysteresis:
    // starting each reselect from scratch at base TAU flip-flopped the
    // whole map between tau and 2x tau near roughness boundaries (the
    // mass re-level pop) - instead resume from the tau that worked last
    // time, loosen instantly when over budget, re-tighten one step at a
    // time only when comfortably under half the pool.
    let tau = this.selTau;
    let loosened = false;
    for (;;) {
      this.leaves = [];
      this.leafMap.clear();
      const sel = { px, pz, tau };
      for (let iz = loZ; iz <= hiZ; iz += 1) {
        for (let ix = loX; ix <= hiX; ix += 1) {
          this.descend(root, ix, iz, sel, this.leaves);
        }
      }
      for (const l of this.leaves) {this.leafMap.set(keyOf(l.level, l.ix, l.iz), l);}
      this.relaxNeighbours();
      this.selTau = tau;
      // Never truncate the leaf set to fit the pool - dropped nodes are
      // holes in the world. Loosen tau as far as it takes instead; the
      // doubling terminates because error/minD is bounded (~few hundred),
      // so past ~32 steps the error rule is fully off and only the
      // distance bands refine - if even that overflows, the truncation
      // in bind() is the unreachable last resort.
      if (this.leaves.length > MAX_NODES && tau <= TAU * 2 ** 32) {tau *= 2; loosened = true; continue;}
      if (!loosened && tau > TAU && this.leaves.length < MAX_NODES * 0.5) {tau *= 0.5; continue;}
      break;
    }
  }

  /** F1 debug: wireframe the node fills directly - entries own their
   *  materials, and the skirt fins show in the wire pass too, which is
   *  exactly what you want when hunting boundary cuts. */
  setWireframe(on: boolean): void {
    for (const entry of this.entries) { entry.material.wireframe = on; }
  }

  private readonly frustum = new THREE.Frustum();
  private readonly projScreen = new THREE.Matrix4();
  private readonly cullBox = new THREE.Box3();

  /** Reselect on camera steps; morph itself is per-vertex in the shader
   *  so no per-frame node work is needed between reselections. */
  update(px: number, pz: number, camera?: THREE.Camera): void {
    // The CPU mirror's distance morph must use the REAL camera position -
    // hardcoding eye height at 1.7m above ground diverged from the
    // shader's cameraPosition the moment the player jetpacked, and every
    // getRenderedHeight consumer (mines, bodies, remote patches) rides
    // the mirror.
    setSurfaceCamera(px, camera ? camera.position.y : sampleHeight(px, pz) + 1.7, pz);
    if (!Number.isFinite(this.lastSelectX)
      || Math.abs(px - this.lastSelectX) > RESELECT_STEP
      || Math.abs(pz - this.lastSelectZ) > RESELECT_STEP) {
      this.lastSelectX = px;
      this.lastSelectZ = pz;
      this.select(px, pz);
      this.bind();
      this.surfaceVersion += 1;
    }
    // Per-node frustum culling. The meshes share one flat grid geometry
    // displaced in the vertex shader, so three.js cannot cull them itself
    // (frustumCulled=false) - without this every selected node draws even
    // directly behind the camera, typically half the node budget. Y range
    // is deliberately generous: conservative culling can only waste fill,
    // never open a hole. Visibility only - surfaceNodes keeps every leaf,
    // the gameplay mirror must answer height queries behind the camera too.
    if (camera) {
      // matrixWorldInverse is refreshed inside renderer.render() - which
      // runs AFTER this update - so without this the cull tests last
      // frame's camera and edge nodes pop in a frame late on fast turns.
      camera.updateMatrixWorld();
      this.projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      this.frustum.setFromProjectionMatrix(this.projScreen);
      // Y span from the real packed field range (margin covers skirt
      // drop + structure bump lips) - the hardcoded +-1000 lied silently
      // the day a map's heightScale outgrew it.
      const [yLo, yHi] = heightRangeM();
      const yMin = yLo - 32, yMax = yHi + 32;
      let drawn = 0;
      for (const entry of this.entries) {
        const {leaf} = entry;
        if (!leaf) {continue;}
        const half = EXTENTS[leaf.level]! * 0.5;
        this.cullBox.min.set(leaf.cx - half, yMin, leaf.cz - half);
        this.cullBox.max.set(leaf.cx + half, yMax, leaf.cz + half);
        entry.mesh.visible = this.frustum.intersectsBox(this.cullBox);
        if (entry.mesh.visible) {drawn += 1;}
      }
      this.stats.drawCalls = drawn;
      // Keep the live readout honest - bind() writes it pre-cull.
      const cdlodDbg = (globalThis as Record<string, unknown>).__cdlod as { drawCalls?: number } | undefined;
      if (cdlodDbg) {cdlodDbg.drawCalls = drawn;}
    }
  }

  // 1 = the leaf across this edge is strictly coarser, so this side's
  // outer band welds onto the parent chord; 0 = equal/finer neighbours
  // weld onto OUR lattice, leave the edge on its own samples.
  private weldSide(x: number, z: number, level: number): number {
    return this.probeLevel(x, z) > level ? 1 : 0;
  }

  private bindLeaf(entry: NodeEntry, leaf: Leaf): void {
    entry.leaf = leaf;
    const u = entry.material.uniforms;
    const ns = EXTENTS[leaf.level]!;
    const spacing = CDLOD_SPACINGS_M[leaf.level]!;
    u.gridOrigin.value.set(leaf.cx, leaf.cz);
    u.levelScale.value = ns;
    u.gridSpacing.value = spacing;
    u.heightSel.value.setScalar(0).setComponent(leaf.level, 1);
    const pl = Math.min(leaf.level + 1, LEVEL_COUNT - 1);
    u.parentSel.value.setScalar(0).setComponent(pl, 1);
    u.parentSpacing.value = leaf.level + 1 < LEVEL_COUNT ? CDLOD_SPACINGS_M[leaf.level + 1]! : 80;
    // A point on the parent level's global lattice (-W/2 + k*spacing).
    const ps = u.parentSpacing.value;
    u.parentOrigin.value.set(
      this.nodeOrigin() + Math.floor((leaf.cx - this.nodeOrigin()) / ps) * ps,
      this.nodeOrigin() + Math.floor((leaf.cz - this.nodeOrigin()) / ps) * ps);
    const eps = 0.5, half = ns * 0.5;
    u.morphSides.value.set(
      this.weldSide(leaf.cx - half - eps, leaf.cz, leaf.level),
      this.weldSide(leaf.cx + half + eps, leaf.cz, leaf.level),
      this.weldSide(leaf.cx, leaf.cz - half - eps, leaf.level),
      this.weldSide(leaf.cx, leaf.cz + half + eps, leaf.level));
    const [mStart, mEnd] = morphRangeOf(leaf, leaf.level, this.selTau);
    u.morphRange.value.set(mStart, mEnd);
    // Outermost nodes keep the horizon dissolve the old L3 ring had.
    u.edgeHalf.value = leaf.level === LEVEL_COUNT - 1 ? COVER * 0.9 : 0;
    entry.mesh.visible = true;

    const {surf} = entry;
    surf.originX = leaf.cx;
    surf.originZ = leaf.cz;
    surf.halfSize = ns * 0.5;
    surf.levelScale = ns;
    surf.spacing = spacing;
    surf.parentSpacing = u.parentSpacing.value;
    surf.parentOriginX = u.parentOrigin.value.x;
    surf.parentOriginZ = u.parentOrigin.value.y;
    const sv = u.morphSides.value;
    surf.morphSides = [sv.x, sv.y, sv.z, sv.w];
    surf.morphRange = [mStart, mEnd];
    surf.sample = leaf.level === 0 ? undefined
      : (x: number, z: number): number => sampleHeightLod(leaf.level, x, z);
    surf.parentSample = (x: number, z: number): number => sampleHeightLod(pl, x, z);
  }

  private bind(): void {
    this.surfaceNodes.length = 0;
    let used = 0;
    for (const leaf of this.leaves) {
      if (used >= MAX_NODES) {break;}
      const entry = this.entries[used] ?? this.makeEntry();
      used += 1;
      this.bindLeaf(entry, leaf);
      this.surfaceNodes.push(entry.surf);
    }
    for (let i = used; i < this.entries.length; i += 1) {
      this.entries[i]!.mesh.visible = false;
      this.entries[i]!.leaf = null;
    }
    this.stats.leaves = this.leaves.length;
    this.stats.drawCalls = used;
    // Live tuning readout: leaves/tris vs the pool cap, and the EFFECTIVE
    // tau - when rough terrain blows past MAX_NODES the fallback loosens
    // selection silently, and tuning without this number reads backwards.
    const perLevel: number[] = [0, 0, 0, 0];
    for (const leaf of this.leaves) {perLevel[leaf.level] = (perLevel[leaf.level] ?? 0) + 1;}
    (globalThis as Record<string, unknown>).__cdlod = {
      leaves: this.leaves.length,
      drawCalls: used,
      tris: used * (CDLOD_NODE_DIVS * CDLOD_NODE_DIVS * 2 + CDLOD_NODE_DIVS * 8),
      perLevel,
      tau: TAU,
      effTau: this.selTau,
      cap: MAX_NODES,
    };
  }

  /** Node materials share the base material's defines object - a preset
   *  change already landed there; each program still needs its own
   *  needsUpdate to recompile. */
  markForRecompile(): void {
    for (const entry of this.entries) {entry.material.needsUpdate = true;}
  }

  dispose(): void {
    for (const entry of this.entries) {
      this.scene.remove(entry.mesh);
      entry.material.dispose();
    }
    this.entries = [];
    this.leaves = [];
    this.leafMap.clear();
    this.surfaceNodes.length = 0;
  }
}
