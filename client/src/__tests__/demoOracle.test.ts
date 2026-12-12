// Numeric playback oracle - proves demo correctness without pixels.
// A .demo IS recorded truth, so playback correctness decomposes into
// numeric claims this file measures while driving the REAL playback path
// (DemoPlayer event slicing -> wireDemoHandlers graft -> createDemoLifecycle
// sims) over a real captured firefight:
//
//   1. local lane    - player state must equal independent re-interpolation
//                      of the recorded frames (exact arithmetic, fp noise only)
//   2. remote lane   - getRemoteStates() must equal independent interpolation
//                      of the recorded remote frames (same exactness)
//   3. projectile    - free-flying shells must converge on their recorded
//                      checkpoint edges. Gate calibration has provenance:
//                      `bun _tools/demosimcheck.ts` on this same capture
//                      measures the OFFLINE re-simulation ceiling at
//                      maxDiv mean 16.2m / worst 164m with "claim-vs-authority
//                      spawn" notes - the recording's own Fired edge is the
//                      client claim, not the server's authoritative spawn, so
//                      no re-simulation can do better. Playback gates sit
//                      just above that floor; regression classes they catch
//                      (frozen lanes, wrong dt scaling, missing terrain
//                      injection) diverge hundreds of meters or spike the
//                      early-death ratio, nowhere near the gate.
//   4. coverage      - every event produces its world effect
//   5. determinism   - two identical runs produce identical world states
//   6. visual        - a flying shell's MESH must track its rendered sim
//                      position exactly. Lanes 1-5 measure sim truth, but
//                      the screen shows meshes: the isRemote branch once
//                      never called updateMesh, so playback shells rendered
//                      frozen at spawn while every sim lane passed green
//                      (playback shells seed fuses off the demo projectile
//                      id - see playbackReconstruction.ts)
//
// The fixture is a gzipped real capture (demos_out dualrun, v8 + embedded
// heightmap) committed deliberately: *.demo is gitignored, which is why the
// older midair-clip audits silently skip everywhere. The .gz suffix dodges
// the ignore rule and halves the weight.
import { describe, it, expect, beforeAll } from 'vitest';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { deserializeDemo } from '../demo/demoReader.js';
import { DemoPlayer } from '../demo/DemoPlayer.js';
import type { DemoManager } from '../demo/DemoManager.js';
import type { ViewModel } from '../entities/ViewModel.js';
import { createDemoLifecycle } from '../game/demoLifecycle.js';
import { initSwarms } from '../entities/swarms.js';
import { Ball } from '../entities/balls.js';
import type { Terrain } from '../world/terrain.js';
import type { Player } from '../entities/Player.js';
import type { WorldState } from '../game/worldState.js';
import type { NetworkManager } from '../networking/NetworkManager.js';
import type { DamageNumberManager } from '../effects/damageNumbers.js';
import type { FragMessages } from '../ui/FragMessages.js';
import type { HUD } from '../ui/hud.js';
import { hmHeight, type Heightfield } from '../../../shared/heightfield.js';
import {
  ProjectileEventType, RemoteFrameFlags,
  type ProjectileEvent, type RemoteFrame, type DemoFrame, type DemoFile, type TargetEvent,
} from '../demo/types.js';
import { getProjectileConfig } from '../projectiles/index.js';
import { rampInScale } from '../effects/projectileVisuals.js';

const FIXTURE = resolve(dirname(fileURLToPath(import.meta.url)),
  'fixtures/oracle_combat.demo.gz');

const noop = (): void => { /* stubbed dep */ };

const DT = 1 / 60;

// ---------------------------------------------------------------------------
// Independent truth oracles - simple re-implementations of the documented
// interpolation spec. Deliberately NOT the production functions: agreement
// between two implementations pins the plumbing (frame indexing, event
// windows, state application), which is where playback bugs live.
// ---------------------------------------------------------------------------

function oracleFrameAt(frames: DemoFrame[], time: number): {
  x: number; y: number; z: number;
} {
  let lo = 0, hi = frames.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (frames[mid]!.timestamp <= time) {lo = mid;} else {hi = mid - 1;}
  }
  const f0 = frames[lo]!;
  const f1 = lo + 1 < frames.length ? frames[lo + 1]! : f0;
  let t = 0;
  if (f1 !== f0) {
    const range = f1.timestamp - f0.timestamp;
    if (range > 0) {t = Math.max(0, Math.min(1, (time - f0.timestamp) / range));}
  }
  return {
    x: f0.posX + (f1.posX - f0.posX) * t,
    y: f0.posY + (f1.posY - f0.posY) * t,
    z: f0.posZ + (f1.posZ - f0.posZ) * t,
  };
}

function oracleRemoteAt(frames: RemoteFrame[], time: number): {
  x: number; y: number; z: number;
} | null {
  let lo = 0, hi = frames.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid]!.timestamp <= time) {lo = mid + 1;} else {hi = mid;}
  }
  const i = lo - 1;
  if (i < 0) {return null;}
  const f0 = frames[i]!;
  const f1 = i + 1 < frames.length ? frames[i + 1]! : f0;
  let t = 0;
  const range = f1.timestamp - f0.timestamp;
  if (range > 0) {t = Math.max(0, Math.min(1, (time - f0.timestamp) / range));}
  // Teleport/dead rules per the getRemoteStates spec.
  const teleport = (f1.flags & RemoteFrameFlags.Teleport) !== 0
    || Math.hypot(f1.posX - f0.posX, f1.posY - f0.posY, f1.posZ - f0.posZ) > 40;
  if (f1 !== f0 && teleport) {t = 1;}
  if ((f0.flags & RemoteFrameFlags.Dead) !== 0) {t = 0;}
  return {
    x: f0.posX + (f1.posX - f0.posX) * t,
    y: f0.posY + (f1.posY - f0.posY) * t,
    z: f0.posZ + (f1.posZ - f0.posZ) * t,
  };
}

// ---------------------------------------------------------------------------
// Rig - real playback lifecycle over heightmap-backed stub terrain.
// ---------------------------------------------------------------------------

function makeOracleRig(demo: DemoFile): {
  life: ReturnType<typeof createDemoLifecycle>;
  mgr: DemoManager;
  player: DemoPlayer;
  playerState: { pos: THREE.Vector3; vel: THREE.Vector3; yaw: number; pitch: number; health: number; armor: number };
  world: ReturnType<typeof createDemoLifecycle>['playbackWorld'];
  field: Heightfield | null;
} {
  const scene = new THREE.Scene();
  const hm = demo.heightmap;
  const field: Heightfield | null = hm ? {
    size: hm.gridN, data: hm.data, stride: 1,
    heightScale: hm.heightScale, worldScale: hm.worldScale,
  } : null;
  const hAt = (x: number, z: number): number => (field ? hmHeight(field, x, z) : 0);
  const terrain = {
    sunDir: new THREE.Vector3(0.3, -0.8, 0.2).normalize(),
    getHeight: (x: number, z: number): number => hAt(x, z),
    getNormal: (x: number, z: number): THREE.Vector3 => {
      const e = 2.5;
      return new THREE.Vector3(hAt(x - e, z) - hAt(x + e, z), 2 * e, hAt(x, z - e) - hAt(x, z + e)).normalize();
    },
    reloadHeightmap(): void { /* static fixture field */ },
    heightfield: field,
    heightU: {
      heightMap: { value: new THREE.DataTexture(new Uint8Array(4), 1, 1) },
      hmWorldScale: { value: 1 },
      hScale: { value: 1 },
    },
  } as unknown as Terrain;

  const viewmodel = {
    kicks: 0,
    kick(): void { this.kicks += 1; },
    switchWeapon: noop,
    startThrowAt: noop,
    cancelThrow: noop,
  };
  initSwarms(scene, terrain, {
    ball: { capacity: 512, parts: (): { geometry: THREE.SphereGeometry; material: THREE.MeshBasicMaterial }[] => [
      { geometry: new THREE.SphereGeometry(1, 4, 3), material: new THREE.MeshBasicMaterial() },
      { geometry: new THREE.SphereGeometry(1.07, 4, 3), material: new THREE.MeshBasicMaterial() },
    ] },
  });
  const world = {
    debrisList: [] as never[], explosions: [] as never[], implosions: [] as never[],
    flagMarkers: new Map(), flagStates: {},
  } as unknown as WorldState;

  const player = new DemoPlayer();
  player.load(demo);
  const playerState = {
    pos: new THREE.Vector3(), vel: new THREE.Vector3(),
    yaw: 0, pitch: 0, health: 100, armor: 0,
  };
  const mgr = {
    isPlaying: true, mode: 'playing',
    player,
    ui: { setStatus: noop, setPlaying: noop, setTime: noop },
    fetchCoolShotsFromServer: noop, startRecording: noop, setRemoteSource: noop, setTargetSnapshotSource: noop,
    getRoster: (): string[] => demo.roster.map((r): string => r.name),
    seekReconstructing: { on: false },
    finishExportIfArmed: noop,
  } as unknown as DemoManager;
  Object.defineProperty(mgr, 'currentTime', { get: (): number => player.currentTime });

  const life = createDemoLifecycle({
    lazyScene: (): THREE.Scene<THREE.Object3DEventMap> => scene,
    lazyTerrain: (): Terrain => terrain,
    lazyCamera: (): THREE.PerspectiveCamera => new THREE.PerspectiveCamera(),
    lazyPlayer: (): Player => playerState as unknown as Player,
    lazyDemoManager: (): DemoManager => mgr,
    lazyViewModel: (): ViewModel => viewmodel as unknown as ViewModel,
    lazyNetworkManager: (): NetworkManager => ({ getPlayers: (): Map<string, never> => new Map<string, never>(), getLocalPlayerId: (): string => demo.roster[0]?.name ?? 'local' } as unknown as NetworkManager),
    damageNumberManager: (): DamageNumberManager => ({ spawn: noop } as unknown as DamageNumberManager),
    fragMessages: (): FragMessages => ({ showScore: noop } as unknown as FragMessages),
    lazyHud: (): HUD => ({ showHitMarker: noop, feedKill: noop } as unknown as HUD),
    balls: [],
    targets: [],
    crawlers: [], scarabs: [], gnats: [], snakes: [], banelings: [],
    turrets: [], rollers: [], seekers: [], overlords: [], mines: [], totems: [], rakks: [], buzzards: [],
    world,
    overlay: null as unknown as HTMLElement,
    rendererCanvas: null as unknown as HTMLCanvasElement,
  });
  life.wireDemoHandlers(mgr, noop);
  // The production graft: DemoPlayer callbacks feed the manager handlers.
  player.setCallbacks({
    onFrameUpdate: (state, events): void => {
      mgr.onPlaybackState?.(state);
      mgr.onPlaybackEvent?.(events);
    },
    onPlaybackEnd: noop,
    onTimeUpdate: noop,
    onSeek: noop,
  });
  return { life, mgr, player, playerState, world: life.playbackWorld, field };
}

// ---------------------------------------------------------------------------
// Drive - one full pass through the clip at fixed dt, measuring everything.
// ---------------------------------------------------------------------------

interface OracleRun {
  localErrMax: number;
  localSamples: number;
  remoteErrMax: number;
  remoteSamples: number;
  projDivs: number[];
  projEdgesMeasured: number;
  projEarlyDeaths: number;
  firedBodied: number;
  firedBodiedLong: number;
  firedSpawned: number;
  terminalEdges: number;
  terminalResolved: number;
  killEvents: number;
  explosionsSpawned: number;
  implosionsSpawned: number;
  hash: string;
  frames: number;
  meshErrMax: number;
  meshSamples: number;
  meshScaleErrMax: number;
}

// Pre-application measurement: free-flight divergence of each shell
// against the edge about to reseat/kill it (lane 3), plus kill/terminal
// tallies for lane 4.
function measureEdges(
  events: { projectiles: ProjectileEvent[]; targets: TargetEvent[] },
  bodyTime: number, world: ReturnType<typeof createDemoLifecycle>['playbackWorld'], run: OracleRun,
): void {
  for (const e of events.targets) {
    if (e.targetType === 224) {run.killEvents += 1;} // TARGETTYPE_KILL
  }
  for (const e of events.projectiles) {
    if (e.eventType === ProjectileEventType.Fired) {
      const cfg = getProjectileConfig(e.weaponType);
      if (cfg && cfg.speed > 0) {run.firedBodied += 1;}
      continue;
    }
    if (e.eventType === ProjectileEventType.Hit || e.eventType === ProjectileEventType.Destroyed) {
      run.terminalEdges += 1;
    }
    const r = world.playbackProjectileById.get(e.projectileId);
    if (!r || r.exploded) {
      run.projEarlyDeaths += 1;
      continue;
    }
    const skew = bodyTime - e.timestamp;
    const ex = e.posX + e.velX * skew;
    const ey = e.posY + e.velY * skew;
    const ez = e.posZ + e.velZ * skew;
    run.projDivs.push(Math.hypot(r.pos.x - ex, r.pos.y - ey, r.pos.z - ez));
    run.projEdgesMeasured += 1;
  }
}

// Post-application coverage truth: every bodied shot must have minted
// its shell; every terminal edge must have exploded or unmapped it. A
// silently dropped edge fails the count (lane 4).
function countCoverage(
  events: { projectiles: ProjectileEvent[] },
  flightById: Map<number, number>, world: ReturnType<typeof createDemoLifecycle>['playbackWorld'], run: OracleRun,
): void {
  for (const e of events.projectiles) {
    if (e.eventType === ProjectileEventType.Fired) {
      const cfg = getProjectileConfig(e.weaponType);
      if (!cfg || cfg.speed <= 0) {continue;}
      if ((flightById.get(e.projectileId) ?? Infinity) <= 0.05) {continue;}
      run.firedBodiedLong = (run.firedBodiedLong ?? 0) + 1;
      if (world.playbackProjectileById.has(e.projectileId)) {run.firedSpawned += 1;}
    } else if (e.eventType === ProjectileEventType.Hit || e.eventType === ProjectileEventType.Destroyed) {
      const r = world.playbackProjectileById.get(e.projectileId);
      if (!r || r.exploded) {run.terminalResolved += 1;}
    }
  }
}

// One oracle frame: exactness lanes (1/2), the visual lane (6), and the
// determinism hash chain. Extracted from driveOracle - the ratchet caps
// per-function complexity/depth and the lanes each earn their keep here.
interface FrameCtx {
  demo: DemoFile;
  collect: boolean;
  playerState: { pos: THREE.Vector3 };
  player: DemoPlayer;
  world: ReturnType<typeof createDemoLifecycle>['playbackWorld'];
  truthByRoster: Map<number, RemoteFrame[]>;
  run: OracleRun;
  mix: (n: number) => void;
}

function sampleFrame(ctx: FrameCtx, t: number): void {
  const { demo, collect, playerState, player, world, truthByRoster, run, mix } = ctx;
  if (collect) {
    // Lane 1: local player exactness.
    if (demo.frames.length > 0) {
      const want = oracleFrameAt(demo.frames, t);
      const err = Math.hypot(playerState.pos.x - want.x, playerState.pos.y - want.y, playerState.pos.z - want.z);
      run.localErrMax = Math.max(run.localErrMax, err);
      run.localSamples += 1;
    }
    // Lane 2: remote interpolation exactness.
    for (const st of player.getRemoteStates()) {
      const frames = truthByRoster.get(st.rosterIdx);
      if (!frames) {continue;}
      const want = oracleRemoteAt(frames, t);
      if (!want) {continue;}
      const err = Math.hypot(st.posX - want.x, st.posY - want.y, st.posZ - want.z);
      run.remoteErrMax = Math.max(run.remoteErrMax, err);
      run.remoteSamples += 1;
    }
    // Lane 6: visual lane - the mesh IS what the screen shows. Sample
    // after the sim step so updateMesh has run this frame; only shells
    // still flying (not exploded/stuck/just-spawned) are honest rows.
    for (const r of world.playbackProjectiles) {
      if (r.exploded || r.dead || r.stuck || r.age < 0.1) {continue;}
      run.meshErrMax = Math.max(run.meshErrMax, r.mesh.position.distanceTo(r.rendered));
      // Scale truth is exact arithmetic too: updateMesh writes
      // rampInScale(age) x meshScale every frame, so the mesh must
      // equal it - mid-ramp shells included, no age floor needed.
      const wantScale = rampInScale(r.config, r.age) * (r.config.meshScale ?? 1);
      run.meshScaleErrMax = Math.max(run.meshScaleErrMax, Math.abs(r.mesh.scale.x - wantScale));
      run.meshSamples += 1;
    }
  }
  for (const r of world.playbackProjectiles) {mix(r.pos.x); mix(r.pos.y); mix(r.pos.z);}
  for (const [, b] of world.playbackBallById) {mix(b.pos.x); mix(b.pos.y); mix(b.pos.z);}
  for (const st of player.getRemoteStates()) {mix(st.posX); mix(st.posY); mix(st.posZ);}
  mix(playerState.pos.x); mix(playerState.pos.y); mix(playerState.pos.z);
}

function driveOracle(demo: DemoFile, collect: boolean): OracleRun {
  const rig = makeOracleRig(demo);
  const { player, playerState, life, world, mgr } = rig;

  // Recorded flight time per shell. Bots in this capture fight point
  // blank - half the shells live <90ms, so a Fired and its terminal edge
  // can land in the same 16ms batch (or one apart) and the shell
  // completes its whole lifecycle inside one handler call. Requiring
  // in-map presence right after the batch is only honest for shells
  // whose recorded flight clearly spans multiple frames.
  const flightById = new Map<number, number>();
  {
    const firedAt = new Map<number, number>();
    for (const e of demo.projectileEvents) {
      if (e.eventType === ProjectileEventType.Fired) {firedAt.set(e.projectileId, e.timestamp);}
      else if ((e.eventType === ProjectileEventType.Hit || e.eventType === ProjectileEventType.Destroyed) && firedAt.has(e.projectileId)) {
        flightById.set(e.projectileId, e.timestamp - firedAt.get(e.projectileId)!);
      }
    }
  }

  const prevField = (Ball as unknown as { field: Heightfield | null }).field;
  if (rig.field) {(Ball as unknown as { field: Heightfield | null }).field = rig.field;}

  const run: OracleRun = {
    localErrMax: 0, localSamples: 0,
    remoteErrMax: 0, remoteSamples: 0,
    projDivs: [], projEdgesMeasured: 0, projEarlyDeaths: 0,
    firedBodied: 0, firedBodiedLong: 0, firedSpawned: 0, terminalEdges: 0, terminalResolved: 0,
    killEvents: 0, explosionsSpawned: 0, implosionsSpawned: 0,
    hash: '', frames: 0,
    meshErrMax: 0, meshSamples: 0, meshScaleErrMax: 0,
  };

  // Pre-application hook: measure free-flight divergence against the edge
  // that is about to reseat/kill each shell. Bodies sit one frame behind
  // player.currentTime at apply time (events fire before this frame's sim
  // step), so extrapolate the edge back to body time with its own recorded
  // velocity - the gravity term over <17ms is single-digit millimeters.
  const realHandler = mgr.onPlaybackEvent!.bind(mgr);
  mgr.onPlaybackEvent = (events: { projectiles: ProjectileEvent[]; targets: TargetEvent[] }): void => {
    measureEdges(events, player.currentTime - DT, world, run);
    const eBefore = (world.explosions as unknown[]).length;
    const iBefore = (world.implosions as unknown[]).length;
    realHandler(events);
    run.explosionsSpawned += (world.explosions as unknown[]).length - eBefore;
    run.implosionsSpawned += (world.implosions as unknown[]).length - iBefore;
    countCoverage(events, flightById, world, run);
  };

  // Group recorded remote frames per roster for the independent oracle.
  const truthByRoster = new Map<number, RemoteFrame[]>();
  for (const f of demo.remoteFrames) {
    let arr = truthByRoster.get(f.rosterIdx);
    if (!arr) {arr = []; truthByRoster.set(f.rosterIdx, arr);}
    arr.push(f);
  }

  // Determinism hash chain over positions of everything alive.
  let hashAcc = 0;
  const mix = (n: number): void => {
    hashAcc = (hashAcc * 31 + Math.round(n * 1e4)) | 0;
  };

  const frameCtx: FrameCtx = { demo, collect, playerState, player, world, truthByRoster, run, mix };
  player.play();
  const maxFrames = Math.ceil(demo.header.duration / DT) + 8;
  try {
    for (let step = 0; step < maxFrames && player.playing; step += 1) {
      player.update(DT);
      life.updateBallsPlayback(DT);
      life.updatePlaybackProjectiles(DT);
      run.frames += 1;
      sampleFrame(frameCtx, player.currentTime);
    }
  } finally {
    (Ball as unknown as { field: Heightfield | null }).field = prevField;
  }
  run.hash = hashAcc.toString(16);
  return run;
}

// ---------------------------------------------------------------------------

describe('demo oracle - numeric playback proof on real capture', (): void => {
  let demo!: DemoFile;
  let run!: OracleRun;
  beforeAll((): void => {
    demo = deserializeDemo(gunzipSync(readFileSync(FIXTURE)).buffer as unknown as ArrayBuffer);
    run = driveOracle(demo, true);
  }, 120_000);

  it('fixture is the rich combat capture expected', (): void => {
    expect(demo.frames.length).toBeGreaterThan(100);
    expect(demo.remoteFrames.length).toBeGreaterThan(1000);
    expect(demo.projectileEvents.length).toBeGreaterThan(500);
    expect(demo.heightmap).toBeTruthy();
    expect(run.frames).toBeGreaterThan(1000); // actually drove the clip
  });

  it('lane 1: local player state matches independent frame interpolation exactly', (): void => {
    expect(run.localSamples).toBeGreaterThan(1000);
    // Identical arithmetic in both implementations - fp noise only. Any
    // plumbing bug (wrong frame index, dropped events, time drift) shows
    // up meters-large, so a centimeter gate is loose yet certain.
    expect(run.localErrMax).toBeLessThan(0.01);
  });

  it('lane 2: remote interpolation matches independent oracle exactly', (): void => {
    expect(run.remoteSamples).toBeGreaterThan(5000);
    expect(run.remoteErrMax).toBeLessThan(0.01);
  });

  it('lane 3: free-flying shells converge on their recorded checkpoint edges', (): void => {
    expect(run.projEdgesMeasured).toBeGreaterThan(100);
    const s = run.projDivs.toSorted((a, b): number => a - b);
    const med = s[Math.floor(s.length / 2)]!;
    const p95 = s[Math.floor(s.length * 0.95)]!;
    console.log(`proj divergence m: median=${med.toFixed(2)} p95=${p95.toFixed(2)} max=${s[s.length - 1]!.toFixed(2)} n=${s.length} earlyDeaths=${run.projEarlyDeaths}/${run.terminalEdges}`);
    // Gates sit just above the offline re-simulation ceiling for this
    // capture (median ~15m, early-death ratio ~29% - demosimcheck,
    // claim-vs-authority spawn floor). Playback at parity passes; a
    // playback-side regression blows far past.
    expect(med).toBeLessThan(20);
    expect(p95).toBeLessThan(90);
    expect(run.projEarlyDeaths / run.terminalEdges).toBeLessThan(0.35);
  });

  it('lane 4: event coverage - every event resolves its effect exactly', (): void => {
    expect(run.firedBodied).toBeGreaterThan(100);
    expect(run.terminalEdges).toBeGreaterThan(100);
    console.log(`coverage: fired ${run.firedSpawned} long-flight ${run.firedBodiedLong} terminal ${run.terminalResolved}/${run.terminalEdges} kills=${run.killEvents} bursts=${run.explosionsSpawned}+${run.implosionsSpawned}`);
    // Exact integer coverage, no tolerance: a dropped Fired leaves the
    // clip permanently missing a shell; a dropped terminal edge leaves
    // one flying forever.
    expect(run.firedSpawned).toBe(run.firedBodiedLong);
    expect(run.terminalResolved).toBe(run.terminalEdges);
    // Kill events each mint one visible burst - this capture's explosions
    // are exactly its kill count (shell blasts ride the shells' own
    // explode() visuals, not this registry).
    expect(run.killEvents).toBeGreaterThan(50);
    expect(run.explosionsSpawned).toBe(run.killEvents);
  });

  it('lane 6: flying shell meshes track their rendered sim position exactly', (): void => {
    expect(run.meshSamples).toBeGreaterThan(1000);
    console.log(`mesh lane: posErrMax=${run.meshErrMax.toFixed(4)}m scaleErrMax=${run.meshScaleErrMax.toFixed(4)} rows=${run.meshSamples}`);
    // updateMesh copies rendered verbatim - any gap is a missing or stale
    // visual update, the frozen-mesh class this lane exists to convict.
    expect(run.meshErrMax).toBeLessThan(0.01);
    expect(run.meshScaleErrMax).toBeLessThan(0.01);
  });

  it('lane 5: playback is deterministic - identical rerun, identical world', (): void => {
    const rerun = driveOracle(demo, false);
    expect(rerun.hash).toBe(run.hash);
    expect(rerun.frames).toBe(run.frames);
  }, 120_000);
});
