/* oxlint-disable typescript/no-explicit-any -- window debug handle */
// maplab - live terrain synth viewer (/maplab.html). Sliders → seeded
// field synth + hydraulic erosion → heightmap relief + a 3D view built
// from the same baked bytes the sim reads, so the preview IS the physics.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { hmParseBin, hmHeight, hmNormal, hmSurface, HM_HEIGHT_SCALE } from '../../shared/heightfield.js';
import { MoveSim } from '../../shared/movement.js';
import { terrainFrag, SCORCH_N, SPLAT_N, FIELD_N } from './world/terrainShaders.js';
import { hillshadeImage } from './world/hillshade.js';
import { meshSurfaceNets, buildDemoGrid } from './maplab/voxels.js';
import { VoxelMoveSurface } from '../../shared/voxSurface.js';
import { settings } from './core/settings.js';
import { isDown } from './core/keybinds.js';
import { synthField, erode, talusPass, streamPower, drainage, faultPass, glacierPass, smoothPass, flatsPass, rockPass, playaPass, dunesPass, terracePass, cliffPass, fanPass, floodPass, sinkPass, sharpenPass, foldPass, platesPass, canyonPass, snowPass, lakePass, pitPass, sandPass, slumpPass, ruggedPass, contrastPass, stretchPass, breachPass, scramblePass, DEFAULTS, type GenParams, type Drainage } from './maplab/gen.js';

// Player-facing lab: served on prod too - no isDevHost gate on the entry.

const state: GenParams & { heightScale: number; preset: number; showRaw: boolean; wire: boolean; wireSolid: boolean; slopeOverlay: boolean; flowOverlay: boolean; dropHeight: number; ballTerm: number; map: string; verbs: string[]; voxel: boolean } =
  Object.assign({}, DEFAULTS, { heightScale: 1, preset: 1, showRaw: false, wire: false, wireSolid: false, slopeOverlay: true, flowOverlay: true, dropHeight: 0, ballTerm: 100, map: '', verbs: [], voxel: false });
try { Object.assign(state, JSON.parse(localStorage.getItem('maplab') ?? '{}')); } catch { /* fresh */ }
const save = (): void => { localStorage.setItem('maplab', JSON.stringify(state)); };

// --- rig ---
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
document.body.append(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1A_20_26);
const camera = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 1, 8000);
camera.position.set(700, 600, 700);
const orbit = new OrbitControls(camera, renderer.domElement);
orbit.enableDamping = true;
orbit.maxDistance = 4000;
scene.add(new THREE.AmbientLight(0x88_99_AA, 0.8));
const sun = new THREE.DirectionalLight(0xFF_FF_FF, 1.6);
sun.position.set(-0.5, 1, 0.35);
scene.add(sun);

const WS = 1500;
const SEG = 256;
const geo = new THREE.PlaneGeometry(WS, WS, SEG, SEG);
geo.rotateX(-Math.PI / 2);
// The REAL terrain fragment shader - the plane is authored in world
// space so vWorldPos/vNormal come straight from the attributes and the
// procedural palette renders exactly as in-game (spec.terrainPreset is
// the compile-time TERRAIN_PRESET define).
const LAB_VERT = /* glsl */`
  varying vec3 vNormal; varying vec3 vWorldPos; varying vec3 vCameraPos;
  void main() {
    vWorldPos = position;
    vNormal = normal;
    vCameraPos = cameraPosition;
    gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
  }
`;
const mat = new THREE.ShaderMaterial({
  vertexShader: LAB_VERT,
  fragmentShader: terrainFrag,
  lights: true,
  defines: { TERRAIN_PRESET: state.preset , SCORCH_N, SPLAT_N, FIELD_N },
  uniforms: Object.assign({}, THREE.UniformsLib.lights, {
    hscale: { value: HM_HEIGHT_SCALE },
    sunDir: { value: new THREE.Vector3(-0.5, 1, 0.35).normalize() },
    sunColor: { value: new THREE.Color(1, 0.94, 0.8) },
    ambientColor: { value: new THREE.Color(0.38, 0.45, 0.55) },
    fogColor: { value: new THREE.Color(0xBB_D0_E8) },
    fogStart: { value: 400 }, fogEnd: { value: 4000 },
    innerHalfSize: { value: 0 }, innerGridOrigin: { value: new THREE.Vector2() },
    edgeHalf: { value: 0 },
    albedoMap: { value: null }, useAlbedo: { value: false },
    matTiles: { value: null }, matAlphaA: { value: null }, matAlphaB: { value: null },
    useMats: { value: false }, tileMeters: { value: 5.86 },
    tileMeans: { value: new Float32Array(8).fill(0.5) },
    hmWorldScaleFrag: { value: WS },
    scorchData: { value: Array.from({ length: 16 }, () => new THREE.Vector4()) },
    scorchEmber: { value: new Float32Array(16) },
    splatData: { value: Array.from({ length: 24 }, () => new THREE.Vector4()) },
    splatTint: { value: Array.from({ length: 24 }, () => new THREE.Vector3()) },
    splatDir: { value: Array.from({ length: 24 }, () => new THREE.Vector3()) },
    fieldRing: { value: Array.from({ length: 32 }, () => new THREE.Vector4()) },
    fieldTint: { value: Array.from({ length: 32 }, () => new THREE.Vector3()) },
    fieldY: { value: new Float32Array(32) },
    scorchCount: { value: 0 }, splatCount: { value: 0 }, fieldCount: { value: 0 },
    dbgStage: { value: -1 },
    litKnee: { value: 0.85 }, litKeep: { value: 0.2 }, colCap: { value: 0.99 },
  }),
});
const terrain: THREE.Mesh<THREE.BufferGeometry, THREE.Material> = new THREE.Mesh(geo, mat);
// Clay = MeshNormalMaterial fallback while iterating verbs - the palette
// shader recompiles/re-runs per refresh, normals don't.
const clayMat = new THREE.MeshNormalMaterial();
let clayOn = false;
scene.add(terrain);
// 'wire solid' occluder: same geometry drawn colorless into the depth
// buffer FIRST, so wireframe edges behind the front surface fail depth.
// polygonOffset pulls the solid back a hair so front edges don't z-fight.
const wireOccl = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
  colorWrite: false, depthWrite: true,
  polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2,
}));
wireOccl.renderOrder = -1;
wireOccl.visible = false;
scene.add(wireOccl);
function applyWire(): void {
  mat.wireframe = state.wire || state.wireSolid;
  wireOccl.visible = state.wireSolid;
}
// Frame grid - the tile edge, so wrap-seams read at a glance.
const frame = new THREE.LineSegments(
  new THREE.EdgesGeometry(new THREE.PlaneGeometry(WS, WS).rotateX(-Math.PI / 2)),
  new THREE.LineBasicMaterial({ color: 0x55_AA_FF }),
);
frame.position.y = 1;
scene.add(frame);

const posAttr = geo.getAttribute('position') as THREE.BufferAttribute;

// --- ski-ball probe: frictionless MoveSim ice cubes (skiHeld, inelastic
// landings) - same physics as _tools/sweeps/skiProbe.ts, watched live.
// Each ball is a vertical loot-beam (Borderlands style): a thin glow
// pillar, hue-ramped cold→hot by speed, visible through terrain.
// Alpha blend, NOT additive: additive over the bright terrain palette
// sums every overlapping hue to white (the smear this used to read as),
// and ACES tone mapping flattens what's left - toneMapped:false keeps
// the debug hues literal.
const BALL_N = 150;
const BEAM_H = 140;
const ballMesh = new THREE.InstancedMesh(
  new THREE.CylinderGeometry(1.4, 1.4, 1, 8, 1, true),
  new THREE.MeshBasicMaterial({
    transparent: true, opacity: 0.5, blending: THREE.NormalBlending,
    depthWrite: false, depthTest: false, side: THREE.DoubleSide, toneMapped: false,
  }),
  BALL_N,
);
ballMesh.count = 0;
ballMesh.frustumCulled = false;
ballMesh.renderOrder = 99;
scene.add(ballMesh);
let balls: MoveSim[] = [];
const _m4 = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _scl = new THREE.Vector3(1, BEAM_H, 1);
const _q = new THREE.Quaternion();
const _bc = new THREE.Color();
function dropBalls(): void {
  balls = [];
  skiLine = ''; skiT = 0; // the score recomputes on the fresh field
  const surf = hmSurface(field);
  for (let i = 0; i < BALL_N; i += 1) {
    const x = (Math.random() - 0.5) * WS * 0.96, z = (Math.random() - 0.5) * WS * 0.96;
    const sim = new MoveSim(surf, {
      pos: { x, y: hmHeight(field, x, z) + 0.7 + state.dropHeight, z },
      vel: { x: 0, y: 0, z: 0 },
      yaw: 0, pitch: 0, onGround: state.dropHeight === 0,
    });
    sim.setInput({ skiHeld: true });
    sim.eyeHeight = 0.4; sim.bodyRadius = 0.4;
    sim.terminalVelocity = state.ballTerm;
    balls.push(sim);
    ballStart.push({ x, z });
    ballPath.push([x, z]);
    ballPeak.push(0);
  }
  ballMesh.count = balls.length;
  ballMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  Object.assign(ballPeaks, { mean: 0, med: 0, p10: 0, p90: 0, max: 0, horiz: 0, abs: 0, vert: 0, vertAbs: 0 });
}
const ballDist: number[] = []; // per-ball horizontal distance covered (m)
const ballPeak: number[] = []; // per-ball top speed
const ballStart: { x: number; z: number }[] = [];
const ballPath: number[][] = [];   // flat [x,z,x,z...] trail for the minimap
function clearBalls(): void {
  balls = []; ballDist.length = 0; ballPeak.length = 0;
  ballStart.length = 0; ballPath.length = 0;
  ballMesh.count = 0; ballHud.textContent = 'balls: 0';
}
function tickBalls(dt: number): void {
  for (let i = 0; i < balls.length; i += 1) {
    const sim = balls[i]!;
    sim.update(dt);
    const s = sim.state;
    _pos.set(s.pos.x, s.pos.y - 0.4 + BEAM_H / 2, s.pos.z); // beam root at feet
    _m4.compose(_pos, _q.identity(), _scl);
    ballMesh.setMatrixAt(i, _m4);
    ballDist[i] = (ballDist[i] ?? 0) + Math.hypot(s.vel.x, s.vel.z) * dt;
    ballPeak[i] = Math.max(ballPeak[i] ?? 0, Math.hypot(s.vel.x, s.vel.z));
    const path = ballPath[i]!;
    const pl = path.length;
    if (Math.hypot(s.pos.x - path[pl - 2]!, s.pos.z - path[pl - 1]!) > 5 && pl < 800) {
      path.push(s.pos.x, s.pos.z);
    }
    const v = Math.hypot(s.vel.x, s.vel.y, s.vel.z);
    // cold→hot hue ramp: 0 m/s = deep blue, 60+ = red. Pick the HSL in
    // sRGB so the swatch reads as authored (working space is linear).
    _bc.setHSL(0.66 - 0.66 * Math.min(v / 60, 1), 0.95, 0.55, THREE.SRGBColorSpace);
    ballMesh.setColorAt(i, _bc);
  }
  ballMesh.instanceMatrix.needsUpdate = true;
  if (ballMesh.instanceColor) {ballMesh.instanceColor.needsUpdate = true;}
}

// --- play mode: drive ONE real MoveSim from the keyboard, first person.
// Same shared movement sim the game predicts with, so the ski/fall/jet
// feel is authentic. Always-ski (like the ball probe); Space jets.
let player: MoveSim | null = null;
let lookYaw = 0;
let lookPitch = -0.15;
// REAL input path - the same keybinds (core/keybinds), sensitivity and
// invert-Y the game uses, so the feel comparison is exact. Mouse buttons
// join the key table under their Mouse0/1/2 codes (jet = Mouse2 default).
const keys: Record<string, boolean> = {};
addEventListener('keydown', (e: KeyboardEvent): void => {
  if (e.code === 'Space') {e.preventDefault();}
  if (player && e.code === 'Escape') {exitPlay(); return;}
  keys[e.code] = true;
});
addEventListener('keyup', (e: KeyboardEvent): void => { keys[e.code] = false; });
renderer.domElement.addEventListener('mousedown', (e: MouseEvent): void => { keys[`Mouse${e.button}`] = true; });
addEventListener('mouseup', (e: MouseEvent): void => { keys[`Mouse${e.button}`] = false; });
renderer.domElement.addEventListener('contextmenu', (e: MouseEvent): void => { if (player) {e.preventDefault();} });
// Mouse look - same conversion as the game: yaw/pitch scale by 0.002*sens,
// invert-Y flips pitch, pitch clamps just inside vertical (playerCtor.ts).
addEventListener('mousemove', (e: MouseEvent): void => {
  if (!player || document.pointerLockElement !== renderer.domElement) {return;}
  const sens = settings.get('fps-sens');
  lookYaw -= e.movementX * 0.002 * sens;
  lookPitch += e.movementY * 0.002 * sens * (settings.get('fps-invert-y') ? 1 : -1);
  lookPitch = Math.max(-Math.PI / 2 + 0.01, Math.min(Math.PI / 2 - 0.01, lookPitch));
});
renderer.domElement.addEventListener('click', (): void => {
  if (player) {renderer.domElement.requestPointerLock();}
});
function enterPlay(): void {
  const x = 0, z = 0;
  // voxel view on + grid built: the sim collides with the SDF world - caves
  // are real, walls push out. off: the plain heightfield, exactly as before.
  const surf = state.voxel && voxelGrid ? (new VoxelMoveSurface(voxelGrid) as never) : hmSurface(field);
  const spawnH = state.voxel && voxelGrid ? new VoxelMoveSurface(voxelGrid).getHeight(x, z) : hmHeight(field, x, z);
  player = new MoveSim(surf, {
    pos: { x, y: spawnH + 2, z },
    vel: { x: 0, y: 0, z: 0 }, yaw: lookYaw, pitch: lookPitch, onGround: true,
  });
  player.setInput({ skiHeld: true });
  orbit.enabled = false;
  renderer.domElement.requestPointerLock();
  flash('play: WASD · space ski · RMB jet · shift hop · esc exit');
}
function exitPlay(): void {
  if (!player) {return;}
  const p = player.state.pos;
  player = null;
  document.exitPointerLock();
  for (const k of Object.keys(keys)) {keys[k] = false;}
  orbit.enabled = true;
  orbit.target.set(p.x, p.y, p.z);
  camera.position.set(p.x + 160, p.y + 110, p.z + 160);
  orbit.update();
}
function tickPlay(dt: number): void {
  const p = player!;
  const forward = (isDown(keys, 'forward') ? 1 : 0) - (isDown(keys, 'back') ? 1 : 0);
  const right = (isDown(keys, 'right') ? 1 : 0) - (isDown(keys, 'left') ? 1 : 0);
  const jumpHeld = isDown(keys, 'jump');
  p.state.yaw = lookYaw; p.state.pitch = lookPitch;
  // autoHop: pressed = held - the exact semantics the game feeds the sim
  p.setInput({ forward, right, skiHeld: isDown(keys, 'ski'), jetHeld: isDown(keys, 'jet'), jumpHeld, jumpPressed: jumpHeld });
  p.update(dt);
  camera.position.set(p.state.pos.x, p.state.pos.y, p.state.pos.z);
  camera.rotation.order = 'YXZ';
  camera.rotation.set(p.state.pitch, p.state.yaw + Math.PI, 0);
}

// --- pipeline ---
let field: ReturnType<typeof hmParseBin>;   // refresh()/loadMap() assign before the loop starts
let bakedBytes = new Uint8Array(8 + 4);
let drain: Drainage | null = null;          // last accumulation - the flow overlay
// Vertical gain of the DISPLAYED field: synth uses the slider, a loaded
// map uses its spec - paintHeightmap/the palette read this, not state.
let activeHeightScale = 1;
// Which map is currently painted - refresh() skips a redundant re-fetch
// when a synth slider pokes it while an existing map is on screen.
let loadedMap = '';

// --- verbs: one-shot ops that replay cumulatively on every refresh ---
// The bake-chain sims (simrock/simwater/simsand) as buttons - the log
// persists in state, so sliders keep working and verbs layer on top.
// Each verb's seed derives from its log position, so replay is exact.
const VERBS: Record<string, (h: Float32Array, N: number, i: number) => void> = {
  rock:    (h, N, i) => rockPass(h, N, { rocks: 12, radius: 36, depth: 0.18, seed: state.seed * 31 + i }),
  scree:   (h, N) => talusPass(h, N, { ...state, talus: 6, talusAngle: 0.008 }),
  streams: (h, N) => streamPower(h, N, { ...state, stream: 1.8, streamIters: 5 }),
  erode:   (h, N) => erode(h, N, { ...state, droplets: Math.max(state.droplets, 200), erodeRate: Math.max(state.erodeRate, 0.5), capacity: Math.max(state.capacity, 6) }),
  smooth:  (h, N) => smoothPass(h, N, 4),
  glacier: (h, N) => glacierPass(h, N, { ...state, glacier: 0.5 }),
  playa:   (h, N) => playaPass(h, N),
  dunes:   (h, N) => dunesPass(h, N),
  terrace: (h, N) => terracePass(h, N),
  meteor:  (h, N, i) => { // big impacts first so small ones pit their floors
    rockPass(h, N, { rocks: 2, radius: 60, depth: 0.2, seed: state.seed * 31 + i });
    rockPass(h, N, { rocks: 14, radius: 16, depth: 0.1, seed: state.seed * 37 + i + 1 });
  },
  cliff:   (h, N) => cliffPass(h, N),
  fan:     (h, N) => fanPass(h, N),
  flood:   (h, N) => floodPass(h, N),
  sink:    (h, N) => sinkPass(h, N),
  sharpen: (h, N) => sharpenPass(h, N),
  fold:    (h, N) => foldPass(h, N),
  plates:  (h, N) => platesPass(h, N),
  canyon:  (h, N) => canyonPass(h, N),
  snow:    (h, N) => snowPass(h, N),
  lake:    (h, N) => lakePass(h, N),
  pitfill: (h, N) => pitPass(h, N),
  sand:    (h, N) => sandPass(h, N),
  slump:   (h, N) => slumpPass(h, N),
  rugged:  (h, N) => ruggedPass(h, N),
  uplift:  (h, N) => { for (let i = 0; i < N * N; i += 1) { h[i] = h[i]! ** 0.7; } },
  contrast:(h, N) => contrastPass(h, N),
  stretch: (h, N) => stretchPass(h, N),
  breach:  (h, N) => breachPass(h, N),
  scramble:(h, N, i) => scramblePass(h, N, 12, state.seed * 53 + i),
};
const lastVerbStats: { entry: string; pct: number; cells: number; ms: number }[] = [];
const verbLogEl = document.createElement('div');
verbLogEl.style.cssText = 'font:10px monospace;color:#9ab;margin-top:2px;line-height:1.35;white-space:pre-wrap;overflow:hidden;';
let verbLogHost: HTMLElement | null = null;

// Per-entry post-op snapshots: the replay log re-runs every prior verb
// on each click - cache i's output so only NEW entries actually compute.
const verbCache: ({ h: Float32Array; pct: number; cells: number; ms: number } | null)[] = [];

let baseSig = '';
function applyVerbs(h: Float32Array, N: number): void {
  lastVerbStats.length = 0;
  // Snapshots belong to a base field - params/seed/map change makes them
  // stale (this was why 🎲 params looked dead until F5). Checksum the
  // field itself so any base difference invalidates, cheaply.
  let sig = 0;
  for (let i2 = 0; i2 < N * N; i2 += 997) {sig += h[i2]! * (i2 % 31 + 1);}
  const sigStr = `${state.map}:${sig.toFixed(3)}`;
  if (sigStr !== baseSig) { baseSig = sigStr; verbCache.length = 0; redoStack.length = 0; }
  if (verbCache.length > state.verbs.length) {verbCache.length = state.verbs.length;} // undo/clear truncates
  // start = first missing snapshot, NOT length - a mid-log hole (disabled
  // or edited entry) means everything past it recomputes, never crashes.
  let start = 0;
  while (start < state.verbs.length && verbCache[start]) {start += 1;}
  if (start > 0) {h.set(verbCache[start - 1]!.h);}
  state.verbs.forEach((entry, i) => {
    if (i < start) {const c = verbCache[i]!; lastVerbStats.push({ entry, pct: c.pct, cells: c.cells, ms: c.ms }); return;}
    // Disabled entries MUST still snapshot - a hole at i leaves the tail
    // cache entry valid and its stale field (op included) restores whole.
    if (entry.startsWith('!')) {
      lastVerbStats.push({ entry, pct: 0, cells: 0, ms: 0 });
      verbCache[i] = { h: h.slice(), pct: 0, cells: 0, ms: 0 };
      return;
    }
    // 'op@cx,cz' = brush stroke: run the pass, keep it only inside the
    // circle, revert everywhere else. Trailing '*k' = strength - after
    // the pass, blend h toward src by k (works for any verb).
    const src = h.slice();
    const t0 = performance.now();
    const m = entry.match(/^(\w+)(?:@(\d+),(\d+))?(?:\*([\d.]+))?$/);
    if (!m) {return;}
    const k = m[4] === undefined ? 1 : Number(m[4]);
    if (k === 0) {lastVerbStats.push({ entry, pct: 0, cells: 0, ms: 0 }); verbCache[i] = { h: h.slice(), pct: 0, cells: 0, ms: 0 }; return;} // *0 = no-op, don't pay for the pass
    VERBS[m[1]!]?.(h, N, i);
    if (m[2] !== undefined) {
      const cx = Number(m[2]), cz = Number(m[3]), r = 40;
      for (let z = 0; z < N; z += 1) {
        for (let x = 0; x < N; x += 1) {
          const dx = x - cx, dz = z - cz;
          if (dx * dx + dz * dz > r * r) { h[z * N + x] = src[z * N + x]!; }
        }
      }
    }
    if (k !== 1) {for (let i2 = 0; i2 < N * N; i2 += 1) {h[i2] = src[i2]! + (h[i2]! - src[i2]!) * k;}}
    // Two reads: touched% = share of cells that moved at all, avgΔ% =
    // mean |Δ| - a shallow-but-wide pass and a deep-but-narrow one
    // separate cleanly.
    let touched = 0, delta = 0;
    for (let i2 = 0; i2 < N * N; i2 += 1) {
      const d = Math.abs(h[i2]! - src[i2]!);
      if (d > 0) {touched += 1; delta += d;}
    }
    const st = { entry, cells: touched / (N * N) * 100, avg: delta / (N * N) * 100 };
    lastVerbStats.push({ entry: st.entry, pct: st.avg, cells: st.cells, ms: performance.now() - t0 });
    verbCache[i] = { h: h.slice(), pct: st.avg, cells: st.cells, ms: performance.now() - t0 };
  });
  renderVerbLog(); // stats land here, not just on the next paintRail
}

/** Action log under the verb rows - rendered inside paintRail so the
 *  element isn't orphaned when the rail rebuilds. */
function renderVerbLog(): void {
  if (verbLogHost && verbLogEl.parentElement !== verbLogHost) {verbLogHost.append(verbLogEl);}
  // Rows with a strength input per entry - editing writes `op*k` back
  // into the log and replays, so any past action can be dialed down/up.
  verbLogEl.replaceChildren();
  lastVerbStats.forEach((s, i) => {
    const row = document.createElement('div');
    const off = s.entry.startsWith('!');
    const k = s.entry.match(/\*([\d.]+)$/);
    const span = document.createElement('span');
    const shown = s.entry.replace(/^!/, '').replace(/\*[\d.]+$/, '');
    span.textContent = `${String(i + 1).padStart(2)} ${shown.padEnd(11)} ${String(s.cells.toFixed(0)).padStart(3)}% Δ${s.pct.toFixed(2).padStart(5)}% ${s.ms.toFixed(0).padStart(4)}ms`;
    span.style.cssText = `cursor:pointer;${off ? 'opacity:.35;text-decoration:line-through;' : ''}`;
    span.title = 'click to disable/enable';
    span.addEventListener('click', (): void => {
      state.verbs[i] = off ? s.entry.slice(1) : `!${s.entry}`;
      verbCache.length = i; // entry edit - snapshots i..end are stale
      save(); schedule(); paintRail();
    });
    const inp = document.createElement('input');
    inp.type = 'number'; inp.min = '0'; inp.max = '2'; inp.step = '0.05';
    inp.value = k ? k[1]! : '1';
    inp.style.cssText = 'width:38px;margin-left:4px;background:#14202e;color:#9cf;border:1px solid #2a3a4a;font:inherit;padding:0 2px;';
    inp.addEventListener('change', (): void => {
      const base = s.entry.replace(/\*[\d.]+$/, '');
      state.verbs[i] = inp.value === '1' ? base : `${base}*${inp.value}`;
      verbCache.length = i; // same-length edit - snapshots i..end are stale
      save(); schedule();
    });
    row.append(span, inp);
    verbLogEl.append(row);
  });
}
function addVerb(op: string): void {
  state.verbs.push(op); redoStack.length = 0; save(); schedule();
}

let lastVerbSig = '';
let brushMode = false;
let brushVerb: string | null = null;
// Right-click a slider row pins it out of 🎲 params - persisted so a
// locked value survives reloads like the sliders themselves.
const lockedSliders = new Set<string>(
  JSON.parse(localStorage.getItem('maplab_locks') ?? '[]') as string[],
);
const saveLocks = (): void => { localStorage.setItem('maplab_locks', JSON.stringify([...lockedSliders])); };

// --- perf ring: each refresh/loadMap run records per-stage ms so Alt+Q
// can dump "where the regen moment went" (last 12 runs, shareable). ---
interface ProfRun { tag: string; total: number; stages: [string, number][] }
const PROF: ProfRun[] = [];
let lastRun: ProfRun | null = null;
/** Returns a stage-marker: each call stamps elapsed-since-last under `name`.
 *  Call sw('END') to close the run into the ring. */
function swStart(tag: string): (name: string) => void {
  const run: ProfRun = { tag, total: 0, stages: [] };
  let last = performance.now();
  return (name: string): void => {
    const now = performance.now();
    run.stages.push([name, now - last]);
    last = now;
    if (name === 'END') {
      run.total = run.stages.reduce((a, [, ms]): number => a + ms, 0);
      PROF.push(run); if (PROF.length > 12) { PROF.shift(); }
      lastRun = run;
    }
  };
}
// Shader compiles are async to refresh() - they land on the next render.
// Flag set alongside every mat.needsUpdate; the render loop measures the
// stall and appends it to the run that caused it.
let compileWatch = false;
addEventListener('keydown', (e: KeyboardEvent): void => {
  if (!e.altKey || e.code !== 'KeyQ') {return;}
  e.preventDefault();
  const info = renderer.info.render;
  const text = `${PROF.map((r): string =>
    `[${r.tag}] total ${r.total.toFixed(1)}ms\n${ 
    r.stages.map(([n, ms]): string => `  ${ms.toFixed(1).padStart(8)}ms  ${n}`).join('\n')}`,
  ).join('\n')  }\nrenderer: ${info.calls} calls · ${info.triangles} tris · ${posAttr.count} verts · field ${field?.size ?? '?'}²`;
  // oxlint-disable-next-line no-console -- the dump IS the feature
  console.log(text);
  navigator.clipboard?.writeText(text).catch((): void => {});
  flash('prof → console + clipboard');
});

function refresh(): void {
  // An existing map is a fixed .bin, not a synth - fetch + paint it.
  // Re-load when the verb log changed too - verbs replay inside loadMap,
  // so a new op (or brush stroke) on an already-loaded map needs a
  // re-fetch, not an early return.
  const vsig = state.verbs.join('|');
  if (state.map) {
    if (state.map !== loadedMap || vsig !== lastVerbSig) { lastVerbSig = vsig; loadMap(state.map); }
    return;
  }
  lastVerbSig = vsig;
  loadedMap = '';
  const t0 = performance.now();
  const sw = swStart(`synth seed ${state.seed} ${state.size}²`);
  const h = synthField(state); sw('synthField');
  if (!state.showRaw) {
    faultPass(h, state.size, state); sw('fault');        // geometry: scarp before water reacts
    if (state.smoothIters > 0) { smoothPass(h, state.size, state.smoothIters); sw('smooth'); }
    streamPower(h, state.size, state); sw('stream');      // macro: coherent valley network
    if (state.droplets > 0) { erode(h, state.size, state); sw('erode'); } // micro: gullies
    glacierPass(h, state.size, state); sw('glacier');      // U-troughs on the drainage spine
    if (state.talus > 0) { talusPass(h, state.size, state); sw('talus'); }
  }
  flatsPass(h, state.size, state); sw('flats');          // base pads level last - not erosion
  applyVerbs(h, state.size); sw('verbs');                // one-shot ops replayed on top
  // Flow map for the overlay - computed on the DISPLAYED field so the
  // channels you see are the ones the surface actually drains.
  drain = state.flowOverlay ? drainage(h, state.size) : null; sw('drainage');
  const N = state.size;
  const bytes = new Uint8Array(8 + N * N);
  for (let i = 0; i < N * N; i += 1) { bytes[8 + i] = Math.round(Math.min(1, Math.max(0, h[i]! * state.vscale)) * 255); }
  const dv = new DataView(bytes.buffer);
  dv.setUint32(0, N, true); dv.setUint32(4, N, true);
  bakedBytes = bytes; sw('bake u8');
  activeHeightScale = state.heightScale;
  field = hmParseBin(bytes, state.heightScale); sw('hmParseBin');
  mat.defines.TERRAIN_PRESET = state.preset; // synth palette = the slider
  mat.needsUpdate = true; compileWatch = true;
  paintField(performance.now() - t0, sw);
  sw('END');
}

// Fetch an existing map's spec + terrain .bin off /maps (the same route
// the game loads), then paint those bytes. Bails if the pick changed
// while the fetch was in flight - the dropdown can fire faster than the
// network. Palette preset falls back to the current slider when the spec
// omits terrainPreset.
async function loadMap(name: string): Promise<void> {
  const t0 = performance.now();
  const sw = swStart(`map ${name}`);
  try {
    const spec = await (await fetch(`/maps/${name}.json`, { cache: 'no-cache' })).json() as
      { terrain?: string; heightScale?: number; terrainPreset?: number };
    sw('fetch spec');
    const file = spec.terrain ?? `${name}.bin`;
    const buf = new Uint8Array(await (await fetch(`/maps/${file}`, { cache: 'no-cache' })).arrayBuffer());
    sw('fetch bin');
    if (state.map !== name) { return; }
    // Verbs apply to loaded maps too - decode → mutate → re-encode so
    // hmParseBin sees the edited field (the shipped .bin stays untouched).
    if (state.verbs.length > 0) {
      const N = new DataView(buf.buffer, buf.byteOffset).getUint32(0, true);
      const h = new Float32Array(N * N);
      for (let i = 0; i < N * N; i += 1) { h[i] = buf[8 + i]! / 255; }
      applyVerbs(h, N);
      for (let i = 0; i < N * N; i += 1) { buf[8 + i] = Math.round(Math.min(1, Math.max(0, h[i]!)) * 255); }
      sw('verbs');
    }
    drain = null; // flow overlay is a synth product - an existing map has none
    activeHeightScale = spec.heightScale ?? 1;
    field = hmParseBin(buf, activeHeightScale); sw('hmParseBin');
    loadedMap = name;
    mat.defines.TERRAIN_PRESET = spec.terrainPreset ?? state.preset;
    mat.needsUpdate = true; compileWatch = true;
    paintField(performance.now() - t0, sw);
    sw('END');
    flash(`map ${name}`);
  } catch {
    flash(`map ${name} failed`);
  }
}

// Shared tail of refresh()/loadMap(): push the parsed field to the GPU
// palette, the mesh, the heightmap, the stats - and drop stale balls.
function paintField(ms: number, sw?: (name: string) => void): void {
  mat.uniforms.hscale.value = HM_HEIGHT_SCALE * activeHeightScale;
  clearBalls(); sw?.('clearBalls'); // field changed - old balls roll on stale terrain
  paintMesh(sw);
  paintVoxels(sw);
  paintHeightmap(); sw?.('hillshade');
  paintStats(ms); sw?.('stats');
}

// 3D mesh - displaced by the BAKED byte field through hmHeight (chord =
// the rendered clipmap the sim walks on). Vertex colors: slope ramp -
// ski-able flats read green, steep faces rock, tops snow.
const _n = { x: 0, y: 0, z: 0 };
function paintMesh(sw?: (name: string) => void): void {
  for (let i = 0; i < posAttr.count; i += 1) {
    const x = posAttr.getX(i), z = posAttr.getZ(i);
    const y = hmHeight(field, x, z);
    posAttr.setY(i, y);
  }
  posAttr.needsUpdate = true;
  sw?.('mesh displace');
  geo.computeVertexNormals();
  sw?.('computeNormals');
}

// Voxel view: the SAME baked field re-expressed as an SDF, plus topology a
// heightfield can't represent (cave carved through the tallest hill, arch
// over the deepest central valley, floaters). VISUAL-ONLY prototype - balls,
// the ski sim and drop-in play still read the heightfield, so inside the
// cave you're a ghost. 8m cells keep the full-map rebuild at a few seconds.
let voxelGrid: ReturnType<typeof buildDemoGrid> | null = null;
const voxelMesh: THREE.Mesh<THREE.BufferGeometry, THREE.Material> = new THREE.Mesh(new THREE.BufferGeometry(), mat);
voxelMesh.visible = false;
scene.add(voxelMesh);
function paintVoxels(sw?: (name: string) => void): void {
  if (!state.voxel) {
    voxelMesh.visible = false; terrain.visible = true; wireOccl.visible = state.wireSolid;
    return;
  }
  const sdfT0 = performance.now();
  const grid = buildDemoGrid({ field, ws: WS, cell: 4, seed: state.seed, caves: true, overhangs: true, pillars: true, arch: true });
  sw?.(`voxel sdf ${(performance.now() - sdfT0).toFixed(0)}ms`);
  voxelGrid = grid;
  const lab = { camera, orbit, features: grid.features, sdfMs: 0, meshMs: 0, verts: 0, tris: 0, sdfT: 0, h: (x: number, z: number): number => hmHeight(field, x, z), voxsurf: new VoxelMoveSurface(grid) };
  (window as unknown as { __lab?: unknown }).__lab = lab;
  const m = meshSurfaceNets(grid);
  sw?.(`voxel mesh ${m.verts}v/${m.tris}t/${m.ms.toFixed(0)}ms`);
  const labH = (window as unknown as { __lab?: { meshMs: number; verts: number; tris: number } }).__lab;
  if (labH) { labH.meshMs = m.ms; labH.verts = m.verts; labH.tris = m.tris; (labH as { sdfMs?: number }).sdfMs = performance.now() - sdfT0; }
  const g = voxelMesh.geometry;
  g.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(m.normals, 3));
  g.setIndex(new THREE.BufferAttribute(m.indices, 1));
  voxelMesh.visible = true; terrain.visible = false; wireOccl.visible = false;
}

// Hillshade relief - same picture hillshade.cjs emits for shipped maps,
// plus a red overlay where the face is too steep to ski (slope > ~0.8).
// Redo stack - undo keeps the popped entry + its post-snapshot so
// Ctrl+Shift+Z restores the exact field with zero recompute. Any NEW
// verb invalidates the tail.
const redoStack: { entry: string; h: Float32Array }[] = [];
addEventListener('keydown', (e: KeyboardEvent): void => {
  if (e.ctrlKey && e.code === 'KeyZ' && state.verbs.length > 0) {
    e.preventDefault();
    if (e.shiftKey) {
      const r = redoStack.pop();
      if (r) {state.verbs.push(r.entry); verbCache[state.verbs.length - 1] = { h: r.h, pct: 0, cells: 0, ms: 0 };}
    } else {
      const entry = state.verbs.pop()!;
      const snap = verbCache[state.verbs.length]?.h;
      if (snap) {redoStack.push({ entry, h: snap });}
      verbCache.length = state.verbs.length;
    }
    save(); schedule(); paintRail();
  }
});
const hmcv = document.querySelector<HTMLCanvasElement>('#hmview')!;
const hmctx = hmcv.getContext('2d')!;
// Brush strokes land here: armed verb + click → 'op@x,z' in the log.
// Canvas is N×N so image coords ARE cell coords.
hmcv.addEventListener('pointerdown', (e: PointerEvent): void => {
  const armed = (hmcv as HTMLCanvasElement & { _armed?: string })._armed;
  if (!armed) {flash('click seen - BRUSH on → click a +verb to arm'); return;}
  const rect = hmcv.getBoundingClientRect();
  const x = Math.round((e.clientX - rect.left) / rect.width * hmcv.width);
  const z = Math.round((e.clientY - rect.top) / rect.height * hmcv.height);
  state.verbs.push(`${armed}@${x},${z}`);
  redoStack.length = 0;
  save(); refresh();
  flash(`${armed}@${x},${z}`);
});
/** Arm/disarm a brush verb - maplab.ts scope keeps it out of paintRail. */
function setArmedVerb(op: string | null): void {
  (hmcv as HTMLCanvasElement & { _armed?: string })._armed = op ?? undefined;
  hmcv.style.cursor = op ? 'crosshair' : '';
}
function paintHeightmap(): void {
  const N = field.size;
  hmcv.width = N; hmcv.height = N;
  hmctx.putImageData(hillshadeImage(field, {
    ws: WS,
    vmax: HM_HEIGHT_SCALE * state.vscale * activeHeightScale,
    steep: state.slopeOverlay,
    drain: drain ?? undefined,
  }), 0, 0);
}

const statusEl = document.querySelector<HTMLDivElement>('#status')!;
const ballHud = document.createElement('div');
ballHud.style.cssText = 'position:fixed;right:258px;top:120px;color:#cde;font:11px monospace;text-align:right;z-index:10;text-shadow:0 1px 2px #000;pointer-events:none;white-space:pre;max-width:260px;';
document.body.append(ballHud);
const ballPeaks = { mean: 0, med: 0, p10: 0, p90: 0, max: 0, horiz: 0, abs: 0, vert: 0, vertAbs: 0 };
let ballHudT = 0;
// Ski-ball aggregate - mean/p90 speed + the fast share, reported in the
// status once the probe has run ~4s. The only metric that captures route
// connectivity (dead-end bowls trap balls even at good slope).
let skiLine = '';
let skiT = 0;
function skiScore(dt: number): void {
  skiT += dt;
  if (skiT < 4 || balls.length === 0) {return;}
  const vs = balls.map((b) => Math.hypot(b.state.vel.x, b.state.vel.y, b.state.vel.z)).toSorted((a, b) => a - b);
  const mean = vs.reduce((a, b) => a + b, 0) / vs.length;
  const p90 = vs[Math.floor(vs.length * 0.9)]!;
  const fast = vs.filter((v) => v >= 45).length / vs.length;
  skiLine = `ski μ${mean.toFixed(0)} p90 ${p90.toFixed(0)} · ${(fast * 100).toFixed(0)}% fast`;
  skiT = 3.5; // update ~2×/s after warm-up
}
function updateBallHud(): void {
  if (balls.length === 0) { ballHud.textContent = 'balls: 0'; return; }
  const speeds = balls.map((b) => Math.hypot(b.state.vel.x, b.state.vel.y, b.state.vel.z));
  const horiz = balls.map((b) => Math.hypot(b.state.vel.x, b.state.vel.z));
  const vert = balls.map((b) => b.state.vel.y);
  const vertAbs = balls.map((b) => Math.abs(b.state.vel.y));
  const absSpeeds = balls.map((b) => Math.abs(b.state.vel.x) + Math.abs(b.state.vel.y) + Math.abs(b.state.vel.z));
  speeds.sort((a, b) => a - b);
  const n = speeds.length;
  const mean = speeds.reduce((a, b) => a + b, 0) / n;
  const med = speeds[Math.floor(n * 0.5)]!;
  const p10 = speeds[Math.floor(n * 0.1)]!;
  const p90 = speeds[Math.floor(n * 0.9)]!;
  const max = speeds[n - 1]!;
  const horizMean = horiz.reduce((a, b) => a + b, 0) / n;
  const absMean = absSpeeds.reduce((a, b) => a + b, 0) / n;
  const vertMean = vert.reduce((a, b) => a + b, 0) / n;
  const vertAbsMean = vertAbs.reduce((a, b) => a + b, 0) / n;
  ballPeaks.mean = Math.max(ballPeaks.mean, mean);
  ballPeaks.med = Math.max(ballPeaks.med, med);
  ballPeaks.p10 = Math.max(ballPeaks.p10, p10);
  ballPeaks.p90 = Math.max(ballPeaks.p90, p90);
  ballPeaks.max = Math.max(ballPeaks.max, max);
  ballPeaks.horiz = Math.max(ballPeaks.horiz, horizMean);
  ballPeaks.abs = Math.max(ballPeaks.abs, absMean);
  ballPeaks.vert = Math.max(ballPeaks.vert, Math.abs(vertMean));
  ballPeaks.vertAbs = Math.max(ballPeaks.vertAbs, vertAbsMean);
  const stall = horiz.filter((v) => v < 3).length / n;
  let dispMean = 0;
  for (let i = 0; i < n; i += 1) {
    dispMean += Math.hypot(balls[i]!.state.pos.x - ballStart[i]!.x, balls[i]!.state.pos.z - ballStart[i]!.z);
  }
  dispMean /= n;
  const distMean = ballDist.reduce((a, b) => a + b, 0) / Math.max(1, ballDist.length);
  const tort = distMean / Math.max(1, dispMean); // 1 = straight routes; high = circling bowls
  const peaks = ballPeak.slice(0, n).toSorted((a, b) => a - b);
  drawBallTrails();
  ballHud.textContent =
    `balls ${  n 
    }\nV mean ${  mean.toFixed(0)  } (peak ${  ballPeaks.mean.toFixed(0)  })` +
    `\nmed ${  med.toFixed(0)  }  p10 ${  p10.toFixed(0)  }  p90 ${  p90.toFixed(0) 
    }\ntop ${  max.toFixed(0)  } (peak ${  ballPeaks.max.toFixed(0)  })` +
    `\n|V|sum ${  absMean.toFixed(0)  } (peak ${  ballPeaks.abs.toFixed(0)  })` +
    `\nVxy mean ${  horizMean.toFixed(0)  } (peak ${  ballPeaks.horiz.toFixed(0)  })` +
    `\nVy mean ${  vertMean.toFixed(0)  }  |Vy| mean ${  vertAbsMean.toFixed(0)}` +
    `\nXZ dist mean ${  (ballDist.reduce((a, b) => a + b, 0) / Math.max(1, ballDist.length)).toFixed(0)  }  max ${  Math.max(0, ...ballDist).toFixed(0)}` +
    `\ndisp mean ${  dispMean.toFixed(0)  }  tort ${  tort.toFixed(2)  }  stall ${  (stall * 100).toFixed(0)  }%` +
    `\npeakV p50 ${  peaks[Math.floor(n * 0.5)]!.toFixed(0)  }  p90 ${  peaks[Math.floor(n * 0.9)]!.toFixed(0)  }`;
}

// Ball trails over the minimap - the ski-line test made visible: live
// routes show as long strokes, dead-end bowls as tight scribbles.
function drawBallTrails(): void {
  const ws = field.worldScale ?? WS;
  const s = hmcv.width / ws;
  hmctx.save();
  hmctx.lineWidth = 1;
  hmctx.strokeStyle = 'rgba(255,120,40,0.55)';
  for (const path of ballPath) {
    if (path.length < 4) { continue; }
    hmctx.beginPath();
    hmctx.moveTo((path[0]! * s + hmcv.width / 2), (path[1]! * s + hmcv.height / 2));
    for (let i = 2; i < path.length; i += 2) {
      hmctx.lineTo(path[i]! * s + hmcv.width / 2, path[i + 1]! * s + hmcv.height / 2);
    }
    hmctx.stroke();
  }
  hmctx.restore();
}

function paintStats(genMs: number): void {
  // Field stats in world units - the signature terrainstats.js measures
  // on shipped maps: relief + sd + mean slope + steep share, tagged with
  // the Tribes band the field lands in (roller/dramatic/mixed).
  let mn = Infinity, mx = -Infinity, sum = 0, sum2 = 0, slopeSum = 0, steep = 0, n = 0;
  for (let z = 0; z < field.size; z += 8) {
    for (let x = 0; x < field.size; x += 8) {
      const wx = (x / field.size - 0.5) * WS, wz = (z / field.size - 0.5) * WS;
      const h = hmHeight(field, wx, wz);
      hmNormal(field, wx, wz, _n);
      const deg = Math.atan(Math.hypot(_n.x, _n.z) / _n.y) * 180 / Math.PI;
      if (h < mn) { mn = h; } if (h > mx) { mx = h; }
      sum += h; sum2 += h * h;
      slopeSum += deg; if (deg > 45) { steep += 1; }
      n += 1;
    }
  }
  const mean = sum / n;
  const sd = Math.sqrt(Math.max(0, sum2 / n - mean * mean));
  const meanDeg = slopeSum / n;
  const steepPct = steep / n * 100;
  // Shipped bands (terrainstats.js, 10 fields): rollers ≈ sd 19-35,
  // steep ≤7%; dramatic ≈ sd 30-47, steep ≥18%. Anything else is mixed.
  let style = 'mixed';
  if (steepPct >= 18) {style = 'dramatic';}
  else if (steepPct <= 8 && sd <= 38) {style = 'roller';}
  statusEl.innerHTML =
    `${state.map ? `map ${state.map} · ${field.size}²` : `seed ${state.seed} · ${field.size}²`} · ${genMs.toFixed(0)}ms
` +
    `relief ${(mx - mn).toFixed(0)}m · sd ${sd.toFixed(1)}m
` +
    `slope ${meanDeg.toFixed(1)}° · steep ${steepPct.toFixed(1)}% · ${style}
${ 
    skiLine ? `${skiLine}
` : ''}`;
}

// --- rail UI ---
const rail = document.querySelector<HTMLDivElement>('#rail')!;
// Right rail - actions (view/export) + the verb rack; params stay left.
const rail2 = document.querySelector<HTMLDivElement>('#rail2')!;

// Hover tooltip - one shared div, delegated; any element with data-tip
// gets the blurb at its right edge (the rail clips ::after tooltips).
const tipEl = document.querySelector<HTMLDivElement>('#tip')!;
document.addEventListener('mouseover', (e): void => {
  const t = (e.target as HTMLElement).closest?.('[data-tip]') as HTMLElement | null;
  if (!t) { tipEl.style.opacity = '0'; return; }
  tipEl.textContent = t.dataset.tip!;
  const r = t.getBoundingClientRect();
  tipEl.style.top = `${r.top}px`;
  // Right-rail items tip leftward - right+8 would overflow the edge.
  tipEl.style.left = t.closest('#rail2')
    ? `${r.left - tipEl.offsetWidth - 8}px`
    : `${r.right + 8}px`;
  tipEl.style.opacity = '1';
});
document.addEventListener('mouseout', (e): void => {
  if ((e.target as HTMLElement).closest?.('[data-tip]')) { tipEl.style.opacity = '0'; }
});
type SliderDef = [key: keyof GenParams | 'heightScale', label: string, min: number, max: number, step: number, group?: string];
const SLIDERS: SliderDef[] = [
  ['size', 'grid size', 65, 513, 64],
  ['seed', 'seed', 0, 9999, 1],
  ['freq', 'base freq', 0.4, 3, 0.05],
  ['detail', 'detail', 0, 2, 0.05],
  ['warp', 'warp', 0, 2, 0.05],
  ['curl', 'curl warp', 0, 1, 0.05],
  ['ridge', 'ridged', 0, 1, 0.05],
  ['elong', 'elongate', 1, 8, 0.25],
  ['smoothIters', 'creep', 0, 40, 2],
  ['fault', 'fault', -0.4, 0.4, 0.02, 'shape'],
  ['faultAngle', 'fault angle', 0, 180, 5],
  ['tilt', 'tilt', -1, 1, 0.05],
  ['bowlR', 'bowl r', 0, 600, 10],
  ['bowlDepth', 'bowl depth', 0, 1, 0.05],
  ['plateauR', 'mesa r', 0, 600, 10],
  ['plateauLift', 'mesa lift', 0, 1, 0.05],
  ['seaR', 'sea r', 0, 750, 10],
  ['seaDepth', 'sea depth', 0, 1, 0.05],
  ['flats', 'base pads', 0, 6, 1],
  ['padR', 'pad radius', 10, 80, 5],
  ['stream', 'stream power', 0, 2, 0.05, 'erosion'],
  ['streamIters', 'stream iters', 0, 10, 1],
  ['droplets', 'droplets k', 0, 400, 5],
  ['inertia', 'inertia', 0, 1, 0.05],
  ['erodeRate', 'erode rate', 0, 1, 0.05],
  ['depositRate', 'deposit', 0, 1, 0.05],
  ['capacity', 'capacity', 0, 10, 0.25],
  ['evap', 'evaporation', 0, 0.1, 0.005],
  ['glacier', 'glacier', 0, 1, 0.05],
  ['talus', 'talus iters', 0, 60, 2],
  ['talusAngle', 'talus angle', 0.005, 0.1, 0.005],
  ['vscale', 'u8 gain', 0.2, 1, 0.05, 'output'],
  ['heightScale', 'heightScale', 0.5, 12, 0.1],
];

let regenT: ReturnType<typeof setTimeout> | undefined;
function schedule(): void {
  clearTimeout(regenT);
  regenT = setTimeout(refresh, 120);
}

// --- terrain picker: custom synth, or an existing maps/<name>.bin off
// the same /maps route the game loads. The list arrives async; paintRail
// repaints once it lands. Falls back to custom-only if the server is down.
let mapNames: string[] = [];
let mapT2: boolean[] = [];
// Picker filter - 'custom' = shipped [C] maps, 'tribes' = T1/T2 ports.
let mapFilter: 'all' | 'custom' | 'tribes' = 'all';
const visMaps = (): { name: string; isT2: boolean }[] =>
  mapNames.map((n, i): { name: string; isT2: boolean } => ({ name: n, isT2: mapT2[i]! }))
    .filter((m): boolean => mapFilter === 'all' || (mapFilter === 'tribes') === m.isT2);
async function loadMapList(): Promise<void> {
  try {
    const rows = await (await fetch('/maps', { cache: 'no-cache' })).json() as { name: string; hidden?: boolean; t2?: boolean; t1?: boolean }[];
    const filtered = rows.filter((r): boolean => !r.hidden);
    const grouped = filtered.toSorted((a, b): number => {
      const ta = (a.t2 || a.t1) ? 1 : 0, tb = (b.t2 || b.t1) ? 1 : 0;
      if (ta !== tb) {return ta - tb;}
      return a.name.localeCompare(b.name);
    });
    mapNames = grouped.map((r) => r.name);
    mapT2 = grouped.map((r) => (r.t2 || r.t1) === true);
    paintRail();
  } catch {
    flash('maps list unavailable - custom only');
  }
}

function terrainSelect(): HTMLSelectElement {
  const sel = document.createElement('select');
  sel.className = 'terrainsel';
  const custom = document.createElement('option');
  custom.value = ''; custom.textContent = state.map ? 'custom (synth)' : 'custom (synth) ▸';
  if (!state.map) {custom.selected = true;}
  sel.append(custom);
  for (const { name, isT2 } of visMaps()) {
    const o = document.createElement('option');
    o.value = name; o.textContent = (isT2 ? '[T2] ' : '[C] ') + name;
    if (state.map === name) {o.selected = true;}
    sel.append(o);
  }
  sel.addEventListener('change', (): void => {
    state.map = sel.value; save(); refresh(); paintRail();
  });
  return sel;
}

// Full-width first-person ski toggle - sits at the top of the rail next to
// the terrain picker because it's the headline action on the page.
function playButton(): HTMLButtonElement {
  const b = document.createElement('button');
  b.textContent = player ? '⛷ stop' : '⛷ play';
  if (player) {b.classList.add('active');}
  b.addEventListener('click', (): void => {
    if (player) {exitPlay();} else {enterPlay();}
    paintRail();
  });
  return b;
}

// Noise archetype select - fBm / billow / swiss / jordan per-octave
// shaping (gen.ts `shape`). Same row pattern as the tilt-axis select.
/** ◀/▶ cyclic option steppers - lets dropdowns be browsed like sliders
 *  without opening the native picker. */
function stepBtn(sel: HTMLSelectElement, dir: number): HTMLButtonElement {
  const b = document.createElement('button');
  b.className = 'step';
  b.textContent = dir < 0 ? '\u25C0' : '\u25B6';
  b.addEventListener('click', (): void => {
    const n = sel.options.length;
    sel.selectedIndex = (((sel.selectedIndex + dir) % n) + n) % n;
    sel.dispatchEvent(new Event('change'));
  });
  return b;
}

function noiseRow(): HTMLDivElement {
  const row = document.createElement('div');
  row.className = 'row';
  const lab = document.createElement('label'); lab.textContent = 'noise';
  const sel = document.createElement('select');
  for (const [v, label] of [[0, 'fBm'], [1, 'billow'], [2, 'swiss'], [3, 'jordan']] as [number, string][]) {
    const o = document.createElement('option'); o.value = String(v); o.textContent = label;
    if (state.noiseType === v) {o.selected = true;}
    sel.append(o);
  }
  sel.addEventListener('change', (): void => { state.noiseType = Number(sel.value); save(); schedule(); });
  row.append(lab, stepBtn(sel, -1), sel, stepBtn(sel, 1));
  return row;
}

function stepMap(dir: number): void {
  const vis = visMaps();
  if (vis.length === 0) {return;}
  const idx = vis.findIndex((m): boolean => m.name === state.map);
  let next;
  if (idx === -1) {next = dir > 0 ? vis[0] : vis[vis.length - 1];}
  else {next = vis[(idx + dir + vis.length) % vis.length];}
  state.map = next!.name; save(); refresh(); paintRail();
}

// kept out of paintRail: the rail builder is already at the lint caps
function voxelBtn(): HTMLButtonElement {
  return mkBtn('voxel', (): void => {
    state.voxel = !state.voxel; save(); paintRail(); paintVoxels();
    if (state.voxel) { flash('voxel view - visual only, physics still heightfield'); }
  }, state.voxel);
}

/** One labelled range slider row: drag updates the readout only, the
 *  regen fires on release; right-click locks the value against dice rolls. */
function sliderRow(key: keyof typeof state, label: string, min: number, max: number, step: number): HTMLDivElement {
  const row = document.createElement('div');
  row.className = 'row';
  const lab = document.createElement('label');
  lab.textContent = label;
  const inp = document.createElement('input');
  inp.type = 'range'; inp.min = String(min); inp.max = String(max); inp.step = String(step);
  inp.value = String(state[key]);
  const val = document.createElement('span');
  val.textContent = key === 'droplets'
    ? `${(Number(state[key])).toFixed(0)}k`
    : Number(state[key]).toFixed(step >= 1 ? 0 : 2);
  // Drag updates the readout only; the regen fires on release ('change')
  // - a regen per drag-frame made sliders feel stuck.
  inp.addEventListener('input', (): void => {
    val.textContent = key === 'droplets' ? `${Number(inp.value).toFixed(0)}k` : Number(inp.value).toFixed(step >= 1 ? 0 : 2);
  });
  inp.addEventListener('change', (): void => {
    (state as unknown as Record<string, unknown>)[key] = Number(inp.value);
    save(); schedule();
  });
  row.addEventListener('contextmenu', (e: MouseEvent): void => {
    e.preventDefault();
    if (lockedSliders.has(key)) {lockedSliders.delete(key);} else {lockedSliders.add(key);}
    saveLocks();
    lab.style.color = lockedSliders.has(key) ? '#5af' : '';
  });
  if (lockedSliders.has(key)) {lab.style.color = '#5af';}
  row.append(lab, inp, val);
  return row;
}

/** Small active-aware button factory shared by the action rows. */
function mkBtn(label: string, fn: () => void, active = false): HTMLButtonElement {
  const b = document.createElement('button');
  b.textContent = label;
  if (active) {b.classList.add('active');}
  b.addEventListener('click', fn);
  return b;
}

/** The two action-button rows under the rail: view toggles + dice/export
 *  actions. Extracted from paintRail for the function caps; uses module
 *  state directly like every other row builder in this lab. */
function appendActionRows(): void {
const row1 = document.createElement('div'); row1.className = 'btnrow';
row1.append(
  playButton(),
  mkBtn(state.showRaw ? 'A/B: raw' : 'A/B: eroded', (): void => {
    state.showRaw = !state.showRaw; save(); paintRail(); refresh();
  }, state.showRaw),
  mkBtn('wireframe', (): void => {
    state.wire = !state.wire; applyWire(); save(); paintRail();
  }, state.wire),
  mkBtn('wire solid', (): void => {
    state.wireSolid = !state.wireSolid; applyWire(); save(); paintRail();
  }, state.wireSolid),
  mkBtn('slope tint', (): void => {
    state.slopeOverlay = !state.slopeOverlay; save(); paintRail(); paintHeightmap();
  }, state.slopeOverlay),
  mkBtn('clay', function (this: HTMLButtonElement): void {
    clayOn = !clayOn;
    terrain.material = clayOn ? clayMat : mat;
    this.classList.toggle('active', clayOn);
  }),
  mkBtn('flow map', (): void => {
    state.flowOverlay = !state.flowOverlay; save(); paintRail(); refresh();
  }, state.flowOverlay),
  voxelBtn(),
);
rail2.append(row1);
const row2 = document.createElement('div'); row2.className = 'btnrow';
row2.append(
  mkBtn('🎲 seed', (): void => {
    state.seed = Math.floor(Math.random() * 9999); save(); paintRail(); refresh();
  }),
  mkBtn('🎲 params', (): void => {
    // Every knob re-rolled within its own slider range (grid size + seed
    // excluded - size is a heavy regen, seed has its own dice).
    for (const [key, , min, max, step] of SLIDERS) {
      if (key === 'size' || key === 'seed' || lockedSliders.has(key)) {continue;}
      (state as unknown as Record<string, unknown>)[key] = min + Math.round((Math.random() * (max - min)) / step) * step;
    }
    state.preset = Math.floor(Math.random() * 10); // PRESETS 0-9
    mat.defines.TERRAIN_PRESET = state.preset;
    mat.needsUpdate = true; compileWatch = true;
    state.noiseType = Math.floor(Math.random() * 4); // fBm/billow/swiss/jordan
    state.tiltAxis = Math.random() < 0.5 ? 'x' : 'z';
    state.map = '';
    save(); paintRail(); refresh();
  }),
  mkBtn('⬇ .bin', (): void => {
    const blob = new Blob([bakedBytes.slice().buffer as ArrayBuffer], { type: 'application/octet-stream' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `maplab_s${state.seed}.bin`;
    a.click();
    URL.revokeObjectURL(a.href);
    flash('bin downloaded');
  }),
  mkBtn('copy spec', async (): Promise<void> => {
    const spec = { terrain: `maplab_s${state.seed}.bin`, heightScale: state.heightScale, terrainPreset: state.preset };
    await navigator.clipboard?.writeText(JSON.stringify(spec, null, 2));
    flash('spec → clipboard');
  }),
  mkBtn('copy params', async (): Promise<void> => {
    // Full knob set so an AI or teammate can reproduce the field
    // exactly - terrain + heightScale + terrainPreset fold the spec
    // into the recipe, one JSON does both jobs.
    const params = Object.assign({}, state, { terrain: `maplab_s${state.seed}.bin` });
    await navigator.clipboard?.writeText(JSON.stringify(params, null, 2));
    flash('params -> clipboard');
  }),
  mkBtn('⛸ balls', function (this: HTMLButtonElement): void {
    if (balls.length > 0) { clearBalls(); this.classList.remove('active'); }
    else { dropBalls(); this.classList.add('active'); }
  }),
);
rail2.append(row2);
}

/** Verb section: GLOBAL/BRUSH mode row, the verb button rows with tooltips,
 *  and the replay-log group header. Extracted from paintRail for the
 *  function caps; uses module state directly like the other row builders. */
function appendVerbSection(): void {
// Verbs - one-shot sims applied cumulatively; the log replays on every
// refresh, on synth fields AND loaded maps (the shipped .bin is safe -
// the mutation only lives in the preview buffer).
const verbGrp = document.createElement('div'); verbGrp.className = 'group';
verbGrp.textContent = `verbs${state.verbs.length > 0 ? ` (${state.verbs.join(', ')})` : ''}`;
rail2.append(verbGrp);
// GLOBAL = verb applies to the whole field on click (classic). BRUSH =
// the verb button ARMS, then clicks on the heightmap paint it in a
// circle (logged as op@x,z so replay keeps the stroke).
const modeRow = document.createElement('div'); modeRow.className = 'btnrow';
const gb = mkBtn('GLOBAL', (): void => { brushMode = false; brushVerb = null; paintRail(); });
const bb = mkBtn('BRUSH', (): void => { brushMode = true; paintRail(); });
const syncMode = (): void => {
  gb.classList.toggle('active', !brushMode);
  bb.classList.toggle('active', brushMode);
  bb.textContent = brushVerb ? `BRUSH: ${brushVerb}` : 'BRUSH';
  setArmedVerb(brushMode ? brushVerb : null);
};
gb.addEventListener('click', syncMode); bb.addEventListener('click', syncMode);
modeRow.append(gb, bb); rail2.append(modeRow);
syncMode(); // paintRail rebuilds the buttons every click - re-apply the
            // armed/active classes on the fresh elements or the toggle
            // visually resets.
const VERB_TIPS: Record<string, string> = {
  rock: '12 seeded impact craters - oblique lobate rims, rough floors',
  scree: 'talus slide ×12 - debris creeps to repose under cliffs',
  streams: 'stream-power ×2 - carve coherent river valleys on the drainage net',
  erode: '50k droplet hydraulic erosion - gullies and sediment fans',
  smooth: 'diffusion ×4 - softens ridges, kills the noise carpet',
  glacier: 'polish U-troughs along the high-flow drainage spine',
  playa: 'fill shallow basins to spill level - flat lakebeds where water ponds',
  dunes: 'aeolian drift - sand creeps downwind, ridges pile on the lee',
  terrace: 'quantize heights into jittered steps - farmland/badlands benches',
  meteor: '16 seeded impacts, big ones first - ancient pitted surface',
  cliff: 'steepen what is already steep - carved escarpments, flats untouched',
  fan: 'alluvial fans - sediment cones at slope breaks / valley mouths',
  flood: 'clamp everything below water level - flat seabed + coastline',
  sink: 'karst dissolve - seeded rimless sinkholes',
  sharpen: 'unsharp mask on crests - restores eroded ridgelines',
  fold: 'parallel bent ridges along an axis - folded strata',
  plates: 'voronoi plates with per-plate offsets - tectonic steps',
  canyon: 'noise-steered wandering channel - meandering river canyon',
  snow: 'deposit on high + gentle - cornices on ridges, bare cliffs',
  lake: 'fill closed basins to spill - real lakes, playa complement',
  pitfill: 'fill NARROW sealed pits only - borehole cleanup, canyons kept',
  sand: 'uniform grain rain settling to repose - bowls bank up, crests stay thin',
  slump: 'collapse steep cells - hillside lobes, flats untouched',
  rugged: 'amplify mid-frequency bumps - rocky texture, same shape',
  uplift: 'gamma-raise the field - mids and highs get taller',
  contrast: 'sigmoid around the median - canyonize: lows drop, highs lift',
  stretch: 'renormalize to full 0-1 - restores export range after verbs',
  breach: 'cut one outlet channel per closed basin - flow restructure',
  scramble: 'phase-scramble the spectrum - same vitals, shuffled identity (A/B: toggle in verb log)',
  undo: 'pop the last verb off the replay log',
  clear: 'empty the verb log - back to the raw pipeline',
};
const verbBtn = (op: string): HTMLButtonElement => {
  const b = mkBtn(`+${op}`, (): void => {
    if (brushMode) { brushVerb = op; syncMode(); paintRail(); return; }
    addVerb(op); paintRail();
  });
  b.dataset.tip = VERB_TIPS[op]!;
  return b;
};
const row3 = document.createElement('div'); row3.className = 'btnrow';
for (const op of ['rock', 'meteor', 'sink', 'terrace']) { row3.append(verbBtn(op)); }
rail2.append(row3);
const row4 = document.createElement('div'); row4.className = 'btnrow';
for (const op of ['streams', 'erode', 'glacier', 'scree']) { row4.append(verbBtn(op)); }
rail2.append(row4);
const row4b = document.createElement('div'); row4b.className = 'btnrow';
for (const op of ['dunes', 'fan', 'cliff', 'sharpen', 'sand']) { row4b.append(verbBtn(op)); }
rail2.append(row4b);
const row4c = document.createElement('div'); row4c.className = 'btnrow';
for (const op of ['playa', 'flood', 'smooth']) { row4c.append(verbBtn(op)); }
rail2.append(row4c);
const row4d = document.createElement('div'); row4d.className = 'btnrow';
for (const op of ['fold', 'plates', 'uplift', 'rugged']) { row4d.append(verbBtn(op)); }
rail2.append(row4d);
const row4e = document.createElement('div'); row4e.className = 'btnrow';
for (const op of ['canyon', 'snow', 'lake', 'pitfill', 'slump']) { row4e.append(verbBtn(op)); }
rail2.append(row4e);
const row4f = document.createElement('div'); row4f.className = 'btnrow';
for (const op of ['contrast', 'stretch', 'breach', 'scramble']) { row4f.append(verbBtn(op)); }
rail2.append(row4f);
const row5 = document.createElement('div'); row5.className = 'btnrow';
for (const op of ['undo', 'clear']) {
  const b = mkBtn(op, op === 'undo'
    ? () => { state.verbs.pop(); save(); schedule(); paintRail(); }
    : () => { state.verbs.length = 0; save(); schedule(); paintRail(); });
  b.dataset.tip = VERB_TIPS[op]!;
  row5.append(b);
}
rail2.append(row5);
// Verb log sits UNDER all the rows - inside the group header every new
// line shoved the buttons down.
verbLogHost = rail2;
renderVerbLog();
}

function paintRail(): void {
  rail.innerHTML = '';
  rail2.innerHTML = '';
  const filt = document.createElement('div'); filt.className = 'btnrow';
  for (const [f, label] of [['all', 'All'], ['custom', 'Custom'], ['tribes', 'Tribes']] as const) {
    const b = document.createElement('button'); b.textContent = label;
    if (mapFilter === f) {b.classList.add('active');}
    b.addEventListener('click', (): void => { mapFilter = f; paintRail(); });
    filt.append(b);
  }
  rail.append(filt);
  const nav = document.createElement('div'); nav.className = 'terrnav';
  const prev = document.createElement('button'); prev.textContent = '\u25C0';
  prev.addEventListener('click', (): void => { stepMap(-1); });
  const sel = terrainSelect();
  const next = document.createElement('button'); next.textContent = '\u25B6';
  next.addEventListener('click', (): void => { stepMap(1); });
  nav.append(prev, sel, next); rail.append(nav);
  let group = '';
  for (const [key, label, min, max, step, g] of SLIDERS) {
    if (g && g !== group) {
      group = g;
      const d = document.createElement('div');
      d.className = 'group'; d.textContent = g;
      rail.append(d);
    }
    rail.append(sliderRow(key, label, min, max, step));
  }
  rail.append(presetRow());
  rail.append(styleRow());
  rail.append(noiseRow());
  rail.append(tiltRow());

  // Probe-only control (not a GenParams key) - must NOT call schedule(),
  // so it lives here instead of SLIDERS. Re-drops live balls on release.
  rail.append(dropHeightRow());
  rail.append(ballTermRow());
  rail.append(dbgStageRow());
  // lit-knee tuning - live uniforms, no regen. See terrainShaders desert block.
  for (const [key, min, max] of [['litKnee', 0.5, 1], ['litKeep', 0, 0.6], ['colCap', 0.9, 1]] as const) {
    rail.append(uniformRow(key, min, max));
  }

  const btns = document.createElement('div');
  btns.className = 'group'; btns.textContent = 'view + export';
  rail2.append(btns);
  appendActionRows();
  appendVerbSection();
  const note = document.createElement('div');
  note.style.cssText = 'opacity:.45;margin-top:8px;line-height:1.5';
  note.textContent = 'droplets>0 erodes live · A/B flips raw↔eroded · .bin = maps/<name>.bin format · same lattice as genmap.js';
  rail2.append(note);
}

// Spawn-height slider for the ski-ball probe. Deliberately outside
// paintRail's SLIDERS loop: changing it must NOT regenerate the field,
// and re-dropping live balls happens on release ('change'), not drag.
function dropHeightRow(): HTMLDivElement {
  const row = document.createElement('div');
  row.className = 'row';
  const lab = document.createElement('label'); lab.textContent = 'ball drop ht';
  const inp = document.createElement('input');
  inp.type = 'range'; inp.min = '0'; inp.max = '1200'; inp.step = '25';
  inp.value = String(state.dropHeight);
  const val = document.createElement('span'); val.textContent = String(state.dropHeight);
  inp.addEventListener('input', (): void => {
    state.dropHeight = Number(inp.value); val.textContent = String(state.dropHeight); save();
  });
  inp.addEventListener('change', (): void => { if (balls.length > 0) {dropBalls();} });
  row.append(lab, inp, val);
  return row;
}

// Ball terminal velocity - live-applies to falling balls, no re-drop.
// 0 disables the airborne fall clamp (free-fall accelerates forever).
function ballTermRow(): HTMLDivElement {
  const row = document.createElement('div');
  row.className = 'row';
  const lab = document.createElement('label'); lab.textContent = 'ball term V';
  const inp = document.createElement('input');
  inp.type = 'range'; inp.min = '0'; inp.max = '200'; inp.step = '5';
  inp.value = String(state.ballTerm);
  const val = document.createElement('span'); val.textContent = state.ballTerm === 0 ? 'off' : String(state.ballTerm);
  inp.addEventListener('input', (): void => {
    state.ballTerm = Number(inp.value);
    val.textContent = state.ballTerm === 0 ? 'off' : String(state.ballTerm);
    for (const sim of balls) { sim.terminalVelocity = state.ballTerm; }
    save();
  });
  row.append(lab, inp, val);
  return row;
}

// Shader stage bisect (desert preset only): -1 full pipeline, then
// 0 palette / 1 detail / 2 decals / 3 lit / 4 glows / 5 seaTint / 6 fog,
// 7 sun·diff² / 8 amb+rim / 9 shadowMask alone.
const DBG_NAMES = ['palette', 'detail', 'decals', 'lit', 'glows', 'seaTint', 'fog', 'sun·diff²', 'amb+rim', 'shadowMsk'];
function dbgStageRow(): HTMLDivElement {
  const row = document.createElement('div');
  row.className = 'row';
  const lab = document.createElement('label'); lab.textContent = 'dbg stage';
  const inp = document.createElement('input');
  inp.type = 'range'; inp.min = '-1'; inp.max = '9'; inp.step = '1';
  inp.value = String(mat.uniforms.dbgStage!.value as number);
  const val = document.createElement('span'); val.textContent = 'off';
  inp.addEventListener('input', (): void => {
    const v = Number(inp.value);
    mat.uniforms.dbgStage!.value = v;
    val.textContent = v < 0 ? 'off' : `${v}: ${DBG_NAMES[v] ?? '?'}`;
  });
  row.append(lab, inp, val);
  return row;
}

function presetRow(): HTMLDivElement {
  const row = document.createElement('div');
  row.className = 'row';
  const lab = document.createElement('label'); lab.textContent = 'terrain';
  const sel = document.createElement('select');
  const PRESETS: [number, string][] = [[0, 'mixed'], [1, 'desert'], [2, 'grassland'], [3, 'snow'], [4, 'volcanic'], [5, 'badlands'], [6, 'coast'], [7, 'crag'], [8, 'canyon'], [9, 'arcane']];
  for (const [v, label] of PRESETS) {
    const o = document.createElement('option'); o.value = String(v); o.textContent = label;
    if (state.preset === v) {o.selected = true;}
    sel.append(o);
  }
  sel.addEventListener('change', (): void => {
    state.preset = Number(sel.value);
    mat.defines.TERRAIN_PRESET = state.preset;
    mat.needsUpdate = true; compileWatch = true; // preset is a compile-time define - recompiles once
    save();
  });
  row.append(lab, stepBtn(sel, -1), sel, stepBtn(sel, 1));
  return row;
}

// Style bundles - param sets tuned against the shipped maps' measured
// stats (terrainstats.js). One pick → the field lands in the genre band;
// sliders stay free to diverge after.
function styleRow(): HTMLDivElement {
  const BUNDLES: Record<string, Partial<GenParams & { heightScale: number; preset: number }>> = {
    roller: { freq: 0.8, detail: 0.7, warp: 0.6, ridge: 0, curl: 0.4, elong: 1, smoothIters: 6, droplets: 25, stream: 0.6, talus: 8, heightScale: 1, preset: 2 },
    dramatic: { freq: 1, detail: 1.2, warp: 0.8, ridge: 0.5, curl: 0.5, stream: 1.5, streamIters: 4, droplets: 40, fault: 0.2, faultAngle: 115, talus: 14, heightScale: 1.9, preset: 5 },
    dunes: { freq: 0.7, detail: 0.4, warp: 0.3, ridge: 0, elong: 5, smoothIters: 10, droplets: 0, stream: 0, heightScale: 1, preset: 1 },
    bowl: { freq: 0.6, detail: 0.8, warp: 0.5, ridge: 0.4, seaR: 520, seaDepth: 0.55, plateauR: 240, plateauLift: 0.5, stream: 0.8, heightScale: 1.6, preset: 4 },
    coast: { freq: 0.8, detail: 0.9, warp: 0.6, ridge: 0.2, seaR: 420, seaDepth: 0.5, plateauR: 180, plateauLift: 0.4, stream: 0.7, droplets: 30, heightScale: 1.2, preset: 6 },
  };
  const row = document.createElement('div');
  row.className = 'row';
  const lab = document.createElement('label'); lab.textContent = 'style';
  const sel = document.createElement('select');
  const none = document.createElement('option');
  none.value = ''; none.textContent = 'apply a style...';
  sel.append(none);
  for (const k of Object.keys(BUNDLES)) {
    const o = document.createElement('option'); o.value = k; o.textContent = k;
    sel.append(o);
  }
  sel.addEventListener('change', (): void => {
    const b = BUNDLES[sel.value];
    if (!b) {return;}
    state.map = '';           // styles are synth-side, drop any loaded map
    Object.assign(state, b);
    save(); refresh(); paintRail();
  });
  row.append(lab, stepBtn(sel, -1), sel, stepBtn(sel, 1));
  return row;
}

function tiltRow(): HTMLDivElement {
  const row = document.createElement('div');
  row.className = 'row';
  const lab = document.createElement('label'); lab.textContent = 'tilt axis';
  const sel = document.createElement('select');
  for (const a of ['x', 'z']) {
    const o = document.createElement('option'); o.value = a; o.textContent = a;
    if (state.tiltAxis === a) {o.selected = true;}
    sel.append(o);
  }
  sel.addEventListener('change', (): void => { state.tiltAxis = sel.value as 'x' | 'z'; save(); schedule(); });
  row.append(lab, stepBtn(sel, -1), sel, stepBtn(sel, 1));
  return row;
}

function uniformRow(key: string, min: number, max: number): HTMLDivElement {
  const row = document.createElement('div');
  row.className = 'row';
  const lab = document.createElement('label'); lab.textContent = key;
  const inp = document.createElement('input');
  inp.type = 'range'; inp.min = String(min); inp.max = String(max); inp.step = '0.01';
  inp.value = String(mat.uniforms[key]!.value as number);
  const val = document.createElement('span'); val.textContent = inp.value;
  inp.addEventListener('input', (): void => {
    mat.uniforms[key]!.value = Number(inp.value);
    val.textContent = inp.value;
  });
  row.append(lab, inp, val);
  return row;
}

function flash(msg: string): void {
  const s = document.createElement('span');
  s.className = 'hot'; s.textContent = ` ${msg}`;
  statusEl.append(s);
  setTimeout((): void => { s.remove(); }, 1500);
}

addEventListener('resize', (): void => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

paintRail();
refresh();
loadMapList();
applyWire();
const clock = new THREE.Clock();
const fpsEl = document.querySelector<HTMLDivElement>('#fps')!;
let fpsFrames = 0, fpsT = 0;
renderer.setAnimationLoop((): void => {
  const dt = Math.min(clock.getDelta(), 0.1);
  fpsFrames += 1; fpsT += dt;
  if (fpsT >= 0.5) { fpsEl.textContent = `${Math.round(fpsFrames / fpsT)} fps`; fpsFrames = 0; fpsT = 0; }
  if (player) {tickPlay(dt);} else {orbit.update();}
  if (balls.length > 0) {tickBalls(dt); skiScore(dt); ballHudT += dt; if (ballHudT >= 0.25) { ballHudT = 0; updateBallHud(); } }
  if (compileWatch) {
    // First draw after needsUpdate=true pays the program recompile -
    // the stall users feel as "the moment". Attribute it to that run.
    compileWatch = false;
    const ct = performance.now();
    renderer.render(scene, camera);
    const cms = performance.now() - ct;
    lastRun?.stages.push(['render+compile', cms]);
    if (lastRun) {lastRun.total += cms;}
  } else {
    renderer.render(scene, camera);
  }
});
(window as any).__maplab = { state, refresh, field: () => field };
