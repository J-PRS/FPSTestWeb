import { noteFrame } from '../core/frameHealth.js';
import { authorPing } from './authorPing.js';
import * as THREE from 'three';
import Stats from 'stats.js';

import { SCORCH_MAX, SPLAT_MAX, MAX_DELTA_TIME } from '../core/config.js';
import { urlParams, isDevHost } from '../core/params.js';
import type { DemoManager } from '../demo/index.js';
import type { Player } from '../entities/Player.js';
import { updateGibs, getShadows } from '../entities/swarms.js';
import { updateSwings } from '../effects/swingTrails.js';
import type { ViewModel } from '../entities/ViewModel.js';
import type { DamageNumberManager } from '../effects/damageNumbers.js';
import type { EffectsManager } from '../effects/effects.js';
import type { SpeedLines } from '../effects/speedLines.js';
import type { AmbientWeather } from '../effects/ambientWeather.js';
import type { GroundMist } from '../effects/groundMist.js';
import type { AmbientBirds } from '../effects/birds.js';
import { screenShake } from '../effects/screenShake.js';
import { edgeFeel } from '../effects/edgeFeel.js';
import { chainRopes } from '../effects/chainRope.js';
import type { ProjectileMeshes } from '../effects/projectileVisuals.js';
import { updateVfx, lastUpdateVfxMs } from '../effects/vfx.js';
import { registerFxSystem, arenaTick, setReaperPlaybackGate, type TransientFx } from '../effects/arena.js';
import type { Explosion } from '../effects/explosion.js';
import { updateHitViz } from '../effects/hitViz.js';
import { collectDiag } from '../core/fxDiag.js';
import { telemetry, recDrift } from '../core/telemetry.js';
// oxlint-disable-next-line import/no-unassigned-import
// oxlint-disable-next-line import/no-unassigned-import
import '../core/visAudit.js'; // side-effect: registers the Alt+Q visAudit section
// side-effect import also registers the Alt+Q deadAudit section
import { censusHudLine } from '../core/deadAudit.js'; import { precogTick } from './precog.js';
import { setLogOverlayVisible } from '../ui/logPanel.js';
import { setDebugOverlays } from '../ui/hud/indicators.js';
import { setBootVeil } from '../ui/hud/hudChrome.js';
import { reportHudOverlap } from '../ui/overlapAudit.js';
import { installGeoNaNWatch } from '../core/geoNaN.js';
import { installLeakWatch, registerLeakWatchScene } from '../core/leakWatch.js';
import * as sfxAudio from '../core/sfx/world.js';

import type { NetworkManager } from '../networking/NetworkManager.js';
import type { HUD } from '../ui/hud.js';
import type { HealthBarSystem } from '../ui/HealthBarSystem.js';
import type { createScene } from '../world/scene.js';
import { fogHorizon, syncFxFog } from '../world/directionalFog.js';
import { updateCubeSky, getInteriorsEpoch, isTerrainSwapPending } from './net/mapAssets.js';
import { isSessionVeiled, dropSessionVeil, isSessionVeilReady, isSessionSeated } from './net/world.js';
import { volatileVisualsSeated } from './net/resync.js';
import { tickUnderwaterGrade } from '../world/waterSurface.js';
import { refreshColliderGizmoVisibility } from '../world/mapStructures.js';
import type { createRenderer } from '../core/renderer.js';
import type { Terrain } from '../world/terrain.js';
import type { createEntities } from './entities.js';
import type { createCombat } from './combat.js';
import type { createDemoLifecycle } from './demoLifecycle.js';
import { markerLive, type createRemotes } from './remotes.js';
import type { createWaveDirector } from './waveDirector.js';
import type { WorldState } from './worldState.js';
import type { MinimapPlayer } from '../ui/minimap.js';
import { createPerfHud } from '../core/perfHud.js';
import { createFrameBudget } from '../core/frameBudget.js';
import { gpuBegin, gpuEnd, gpuMs } from '../core/gpuTimer.js';
import { lastWeaponByPlayer } from './net/projectiles.js';
import { parityMiss, kbEchoHorizon, kbStampDeadline, kbMissFields } from './parity.js';
import { fpsWatchdog, resetAutoQuality, fxJobSample, fxJobStats, seedGpuTier, noteRenderSpike, noteVfxShellSpike, renderSpikes } from './loopPerf.js';
import { createRenderScan } from './renderScan.js';
import { settings } from '../core/settings.js';
import { WeaponType } from '../../../shared/weapons.js';
import { manualDetEmptyProbe, bowChargeProbe } from '../entities/playerImpulse.js';
import { classCapsule, classMass } from '../../../shared/botClasses.js';
import type { BodyCapsule } from '../../../shared/movement.js';
import { isBotId } from '../../../shared/botNames.js';
import { nanScanTick, nanScanBindProbe } from '../core/nanScan.js';
import { Logger } from '../core/Logger.js';
import type { PlayerSheep } from './playerSheep.js';
import { BootWarmup, pendingHeavy, pendingWarm } from './bootWarmup.js';
import { pendingSpawn } from '../core/compileHook.js';
import { maybeWarmShaders } from './gameWarm.js';
import type { PlayerModel } from '../entities/PlayerModel.js';

import { isPosPrimed, setPosPrimed } from './posPrimed.js';
import { hudRegion } from '../ui/hud/regions.js';

const _zeroVel = new THREE.Vector3(); // shared zero for demo playback
// Frame-jump forensic: compare pos at the same point each frame so any
// discontinuity - respawn, correction, teleport - lands in the log with
// its from→to pair. Honest skiing is ~2-4m/frame even at 30fps; 8m only
// fires on a real snap.
const _posPrev = new THREE.Vector3();

/** Authoritative reseats (respawn, correction, gameState restore, journal
 *  rewind) teleport the body by design - the frame-jump watch must not
 *  read them as physics snaps. Snap paths call this after pos.set. */
// noteLocalSnap + _posPrimed state live in posPrimed.ts (shared with
// world.ts to avoid a value cycle). Re-export for callers that still
// import it from gameLoop.
export { noteLocalSnap } from './posPrimed.js';
const JUMP_FRAME_M = 8;
// Knocked/skied hard enough to teleport = real teleport class, but a jet
// burst + downhill ski can legitimately clear 8m mid-frame - spam once/s
// max, the jump itself still counts every time via _posPrev tracking.
let _posJumpLastAt = 0;
let altPingConsumed = false;
const _birdPosBuf: THREE.Vector3[] = []; // scratch - minimap debug blips
const _selfShadowOwner = { swarmSlot: -1, shadowSlot: -1 }; // self blob - shared instanced pool slot
const _selfShadowPos = new THREE.Vector3();
const _mapBlips: MinimapPlayer[] = []; // scratch - minimap player/bot blips
const _driftVec = new THREE.Vector3(); // scratch - drift sampler's projected wire pos
let lastDriftMs = 0;

// ?mode=classic - solo bounce-and-shoot: balls only, no rage, no roster
// classic is read live at each use - never capture it in a module const:
// a same-page join flips isClassic when the /s/ path lands, and a frozen
// copy was the frozen-pod franken-state (traps/classic-leak).
// ?nanscan=1 - see fxTick; hunts the screen-covering-triangle flash.
const NANSCAN = urlParams.get('nanscan') === '1';
let nanProbeBound = false;

const _aliveCount = (l: { dead: boolean }[]): number => { let n = 0; for (const e of l) {if (!e.dead) {n += 1;}} return n; };

// Live-explosion ceiling - a busy room stacks blasts until particles
// and draw calls crush the frame (seen: 155 live, 30k particles). Past
// the cap the oldest is retired early; it loses only its tail frames.
const MAX_LIVE_EXPLOSIONS = 48;
const VFX_NEAR_SQ = 260 * 260;

export interface GameLoopDeps {
  camera: THREE.PerspectiveCamera;
  sceneSetup: ReturnType<typeof createScene>;
  rendererSetup: ReturnType<typeof createRenderer>;
  lazyTerrain: () => Terrain;
  lazyPlayer: () => Player;
  lazyViewModel: () => ViewModel;
  vmScene: () => THREE.Scene;
  vmCamera: () => THREE.PerspectiveCamera;
  lazyHud: () => HUD;
  lazyHealthBarSystem: () => HealthBarSystem;
  damageNumberManager: () => DamageNumberManager;
  lazyNetworkManager: () => NetworkManager;
  lazyDemoManager: () => DemoManager | null;
  lazyEffects: () => EffectsManager;
  speedLines: SpeedLines;
  weather: AmbientWeather;
  groundMist: () => GroundMist;
  ambientBirds: AmbientBirds;
  entities: ReturnType<typeof createEntities>;
  combat: () => ReturnType<typeof createCombat>;
  remotes: () => ReturnType<typeof createRemotes>;
  demoLifecycle: () => ReturnType<typeof createDemoLifecycle>;
  waveDirector: () => ReturnType<typeof createWaveDirector>;
  /** ?mode=nuggets - Nugget Wars bot manager; null otherwise. */
  teamBots?: () => { update(dt: number): void } | null;
  world: WorldState;
  // ?dummy debug hook - null when the param isn't set
  getDummyTick: () => ((dt: number) => void) | null;
  /** Local sheep meter - ticks each frame from hudTick so the crosshair
   *  readout and scoreboard self-row share the smoothed value. */
  lazyPlayerSheep?: () => PlayerSheep;
}

// The frame loop + render pass. Everything mutable it touches comes in via
// deps so main.ts stays a pure wiring file.
export interface LoopState {
  lastYaw: number;
  lastPitch: number;
  lowFpsFrames: number;
  lowFpsAccum: number;
  lastFpsDump: number;
  /** Dynamic quality levels - render cost (0=full ... 5=cheapest) and CPU
   *  cost (0=all ambient work ... 2=stripped). Chosen per dump by whether
   *  JS phases or raster dominated the slow frames: a CPU-throttled box
   *  gains nothing from a smaller framebuffer. */
  gpuLevel: number;
  cpuLevel: number;
  cpuBound: boolean;
  /** Wall-clock accumulator of >55fps frames - step-up hysteresis so a
   *  brief smooth burst doesn't bounce quality up and down. */
  headroomAccum: number;
  /** True when the current pixel mode was set by auto-scaling, not the
   *  user - auto-set modes must not read as a pinned user choice. */
  autoPixel: boolean;
  fxCursor: number;
  fxJobs: [name: string, run: (dt: number) => void][];
  /** Per-job wall-clock of the last actual run - the rotation starves
   *  jobs under load, and feeding them single-frame fxDt regardless made
   *  every transient effect age at 1/N real time exactly when spawns
   *  peak (the zombie-feedback loop: more undead -> costlier jobs ->
   *  slower aging -> more undead). Decay must be true to wall clock. */
  fxJobLast: Map<string, number>;
  /** Shadow-map throttle accumulator - see renderFrame. */
  shadowAcc: number;
  /** FPS-cap render skip accumulator - see loop. */
  renderAcc: number;
  /** Auto-quality's runtime render cap at the deepest CPU tier - an
   *  explicit fps-cap always wins; null = no auto cap. */
  autoCap: number | null;
  /** Which EXPENSIVE features auto-quality has shed (true = off). Sheds
   *  apply instantly; restores are gated on EXPENSIVE_RESTORE_MS of
   *  headroom because each is a recompile/asset-swap hitch the fps
   *  metric can't absorb the cost of - the old symmetric ladder
   *  ping-ponged full-quality <-> degraded and stuttered every cycle. */
  expOff: { shadows: boolean; clouds: boolean; lod: boolean };
  /** Timestamp of the most recent expensive shed - the restore clock. */
  expAt: number;
  /** Cached interior meshes for the per-frame shadow-caster distance
   *  gate - populated once the __t2interiors group exists, and re-
   *  censused whenever applyInteriors swaps it (map change disposes
   *  the old meshes; a stale cache would gate corpses forever). */
  interiorCasters?: THREE.Mesh[];
  interiorEpoch?: number;
  /** Frames rendered before the shader warmup fires - lets async content
   *  (interiors, rigs) land in the scene before compileAsync runs. */
  warmN: number;
  /** veil hold token for the warm pipeline - see pendingWarm */
  warmVeilHeld?: boolean;
  sweepN?: number;
  warmValidationDoneHook?: () => void;
  lastSweepCount?: number;
  heavySeen?: boolean;
  warmed: boolean;
  /** Terrain materials compiled once after the real terrain lands (under
   *  the veil) so stragglers don't hitch the live-under-veil frames. */
  terrainCompiled?: boolean;
  /** Post-warmup recompile countdown - arms when the remote roster
   *  changes so late-loading rigs still get a parallel compile pass
   *  instead of hitching their first visible frame. */
  rewarmT?: number;
  pinSweepN?: number;
  lastRemoteCount?: number;
  /** Bake-scene models held until the shader compile pass - disposing
   *  them early left player-material variants uncompiled at veil drop. */
  warmScratch?: THREE.Scene;
  warmModels?: PlayerModel[];
  warmProjs?: ProjectileMeshes[];
  /** Veil warmup - sub-26ms frames rendered behind the session veil.
   *  The veil drops only once gameState landed AND frames are stable,
   *  so first-draw compiles/uploads happen off the player's clock. */
  veilStable: number;
  veilFrames: number;
  /** Live-under-veil: the full loop runs behind the overlay once the
   *  seat is placed; the drop counts stable REAL frames. */
  veilLive: boolean;
  veilLiveFrames: number;
  /** Wall-clock start of the live-under-veil span - warmup work tokens get
   *  a bounded 20s hold independent of frame rate. */
  veilLiveSince?: number;
  /** We froze input for the veil (unfreeze only what we froze). */
  veilFroze: boolean;
  /** Boot warmup - same stability signal as the veil, but for the
   *  un-veiled start: offline modes gate their spawn/roster kick-off on
   *  whenStable() so the game doesn't begin mid-hitch. */
  bootWarmup: BootWarmup;
  /** HUD is hidden while the boot hold runs - transition-tracked so the
   *  release show() can't stomp a hide() someone else owns. */
  hudHeld?: boolean;
}

// fxJob EMA/max bookkeeping lives in loopPerf - see fxJobSample there.

// Demo bookkeeping: update recorder/player, freeze input during playback.
// Returns whether demo playback is currently paused. Only unfreezes what
// tickDemo froze - the boot warmup gate holds the lock independently.
let demoOwnsFreeze = false;
function tickDemo(deps: GameLoopDeps, dt: number): boolean {
  const demoManager = deps.lazyDemoManager();
  const player = deps.lazyPlayer();
  if (demoManager) {demoManager.update(dt);} // zero-overhead when idle
  const shouldFreeze = demoManager?.isPlaying ?? false;
  if (shouldFreeze && !player.inputFrozen) {player.freezeInput(); demoOwnsFreeze = true;}
  else if (!shouldFreeze && demoOwnsFreeze) {player.unfreezeInput(); demoOwnsFreeze = false;}
  return demoManager?.isPaused ?? false;
}

// Offline boot hold: while warmup hasn't released (or the input freeze it
// raised is still on), render the world but keep the match out of play -
// entities don't tick and the viewmodel stays hidden. Online rooms and
// demo playback are never held: the server doesn't wait for our shaders.
function bootHoldActive(f: TickFrame): boolean {
  return !f.demoManager?.isPlaying && !f.networkManager.isConnected()
    && (!f.bootReleased || f.player.inputFrozen);
}

// Species census for the bottom-left debug readout - in-place count,
// no per-frame filter arrays.
function censusEntities(deps: GameLoopDeps, entities: ReturnType<typeof createEntities>) {
  let balls = 0, elites = 0;
  for (const b of entities.balls) {
    if (b.dead || b.disposed) {continue;}
    if (b.variant === 3) {elites += 1;} else {balls += 1;}
  }
  return {
    balls, elites,
    crawlers: _aliveCount(entities.crawlers),
    scarabs: _aliveCount(entities.scarabs),
    grubs: _aliveCount(entities.grubs),
    snakes: _aliveCount(entities.snakes),
    gnats: _aliveCount(entities.gnats),
    seekers: _aliveCount(entities.seekers),
    rakks: _aliveCount(entities.rakks),
    rollers: _aliveCount(entities.rollers),
    turrets: _aliveCount(entities.turrets),
    overlords: _aliveCount(entities.overlords),
    totems: _aliveCount(entities.totems),
    mines: _aliveCount(entities.mines),
    targets: _aliveCount(entities.targets),
    projectiles: deps.world.projectiles.length,
    fx: deps.world.debrisList.length + deps.world.explosions.length
      + deps.world.implosions.length + deps.world.scorches.length
      + deps.world.splats.length,
  };
}

// Fog uniforms ride the terrain shader - must sync every frame. The fog
// color is CONSTANT across the whole view: the terrain haze and the sky
// dome's ground/horizon band must share one color, or a fully-fogged ridge
// won't dissolve into the sky. That seamless terrain→skybox blend is the
// whole point of the haze (T1/T2 dune maps). Directional sun warmth belongs
// in the sky's Mie glow, NOT a flat fog tint whose color would swing with
// the camera and break the seam.
function syncFog(deps: GameLoopDeps, terrain: Terrain): void {
  const {fog} = deps.sceneSetup.scene;
  if (!(fog instanceof THREE.Fog)) {return;}
  const fogCol = fog.color; // constant authored/engine haze (see applyMapFog)
  deps.sceneSetup.atmosphericSky.setFogColor(fogCol);
  deps.sceneSetup.atmosphericSky.setHorizonColor(fogHorizon() ?? fogCol);
  updateCubeSky(deps.camera, fogCol);
  refreshColliderGizmoVisibility();
  // F1 terrain overlay - cyan wire on the drawn clipmap, yellow wire
  // patch on the collider lattice around the player.
  const pp = deps.lazyPlayer().pos;
  terrain.setDebugWire(urlParams.debug, pp.x, pp.z);
  // photoCam aerials sit 10x further from the action than the first-person
  //  fog envelope was authored for - scale the haze for probe frames only,
  //  reading fresh authored values each frame so nothing compounds.
  const pcFog = (window as unknown as { __photoCam?: unknown }).__photoCam ? 1000 : 1;
  terrain.updateFog(fog.color, fog.near * pcFog, fog.far * pcFog);
  syncFxFog(fog); // world-space ShaderMaterials share the same range
}

/** Contact bodies the local player's prediction resolves against -
 *  refilled each frame so the sim matches the server's shadow. */
const _contactBodies: BodyCapsule[] = [];

/** Stage 1 - world sim: player, terrain, entities, wave director,
 *  projectiles. Returns demoPaused for the later stages. */
interface TickFrame { dt: number; rawDt: number; player: Player; networkManager: NetworkManager; demoManager: DemoManager | null; bootReleased: boolean }
const fmtBps = (b: number): string => {
  if (b >= 1_048_576) {return `${(b / 1_048_576).toFixed(1)}MB/s`;}
  if (b >= 1024) {return `${(b / 1024).toFixed(1)}KB/s`;}
  return `${Math.round(b)}B/s`;
};

function tickPopulation(deps: GameLoopDeps, dt: number, live: boolean, offline: boolean, bootReleased: boolean): void {
  // Ambient population is an offline feature - connected rooms own
  // their balls/creatures on the wire; the director spawning locals
  // alongside them was the busy double-population on join.
  // The director's clock is the visible match timer - gating on the
  // same release that unfreezes the player keeps 'spawned' and 'clock
  // started' as one event instead of a timer running behind the veil.
  if (offline && bootReleased) {deps.waveDirector().update(dt);}
  if (live) {deps.entities.updateNuggets(dt);}
  // Offline roster construction happens behind the boot veil so spawn
  // compiles are covered, but the sim/clock only advance after release.
  // The online guard stays absolute: a roster seeded pre-connect must
  // never play its match inside a live room.
  if (offline && bootReleased) {deps.teamBots?.()?.update(dt);}
  // Solo conquest lattice - offline only; connected rooms get nodeUpdate
  // on the wire and this field stays unset.
  if (bootReleased) {deps.world.soloConquest?.tick(dt);}
  // Crystal idle motion - rosters arrive a few times a second, the
  // affordance animates between them.
  deps.world.nodeLayer?.tick(dt, performance.now());
}

function tickEntities(deps: GameLoopDeps, perf: ReturnType<typeof createPerfHud>, dt: number, demoPlaying: boolean, bootReleased: boolean, rawDt = dt): void {
  const {entities} = deps;
  // Player-authored lifecycle before ambient sims: a ball/creature tick
  // fault may be loud, but it must never freeze thrown deployable pods.
  if (urlParams.isClassic) {bumpGate('classicMode');} else {bumpGate('lcFacade'); entities.updateDeployableLifecycle(dt, rawDt);}
  entities.updateBalls(dt);
  perf.mark('balls');
  // ?mode=classic - balls are the whole roster, every other species'
  // tick is skipped (they self-spawn ambiently, so ticking = populating)
  if (!urlParams.isClassic) {
    entities.updateSpeciesAll(dt);
    entities.updateDeployables(dt);
  }
  perf.mark('species');
  const live = !demoPlaying;
  const offline = live && !deps.lazyNetworkManager().isConnected();
  tickPopulation(deps, dt, live, offline, bootReleased);
  perf.mark('bots');
  if (live) {deps.combat()?.updateProjectiles(dt, rawDt);}
  // Offline clip render steps this with demo-dt per output frame -
  // a wall-dt tick here would make shells fly at render speed.
  if (!deps.lazyDemoManager()?.offlineRender) {deps.demoLifecycle().updatePlaybackProjectiles(dt);}
  perf.mark('proj');
}


/** kb-echo stamp expiry is time-owned, not event-owned: blastForce and
 *  the knockback handler only sweep inside their own events, so a
 *  rejected predicted shove sat unexpired until the next blast - and
 *  misreported its rejection age (up to ~20s) when it finally landed.
 *  Starvation-tolerant: an inbound silence delays every echo - a stamp
 *  younger than horizon+silence can't have been refused yet (the same
 *  horizon the knockback handler + blastForce sweeps share). Third copy
 *  of this sweep (blastForce + net/players carry the check): whoever
 *  settles first owns the verdict, so a hole in ANY copy leaks false
 *  kb-echo noise for wire-pop shells.
 *  shortcut: the triplicated sweep wants one shared owner. */
function sweepKbStamps(deps: GameLoopDeps): void {
  const kbStamps = deps.world.selfBlastStamps;
  if (kbStamps.length === 0) {return;}
  // Death voids pending stamps - the respawn teleports the body, so any
  // verdict arriving now was judged at the corpse's ghost, not ours.
  if (deps.lazyPlayer().isDead) {kbStamps.length = 0;}
  const now = performance.now();
  const kbnm = deps.lazyNetworkManager();
  const kbHorizon = kbEchoHorizon(kbnm.serverPingMs ?? kbnm.getPing(), kbnm.msSinceLiveRx());
  for (let i = kbStamps.length - 1; i >= 0; i -= 1) {
    const s = kbStamps[i]!;
    if (now <= kbStampDeadline(s, kbHorizon)) {continue;}
    // Self-authored stamps are confirmation-free by design (server
    // skips the self-shove echo for humans) - silent expiry.
    if (!s.self) {refuseKbStamp(deps, s, now);}
    kbStamps.splice(i, 1);
  }
}

/** Refused verdict - reverse the predicted impulse so a phantom shove
 *  stops displacing the body into the next blast's eval, then report
 *  unless the echo arrived AND agrees (confirmed, not a miss). */
function refuseKbStamp(deps: GameLoopDeps, s: GameLoopDeps['world']['selfBlastStamps'][number], now: number): void {
  if (s.iv) {const v = deps.lazyPlayer().vel; if (v) {v.x -= s.iv.x; v.y -= s.iv.y; v.z -= s.iv.z;}}
  const wa = s.wireAt;
  if (wa && Math.hypot(s.x - wa.x, s.y - wa.y, s.z - wa.z) < 6) {return;}
  const kind = s.pid && !wa ? 'kb-pop-div' : 'kb-echo';
  parityMiss(kind, kbMissFields(s, now));
}

/** Player-vs-player contact: remotes + lobby bots all live in this set -
 *  corpses don't block. Interpolated positions are a half-RTT stale but
 *  the push only has to agree with the shadow's, not be perfect.
 *  Reused pool - fresh 7-field structs per remote per frame were
 *  steady GC churn alongside the blip fill below. */
function fillContactBodies(deps: GameLoopDeps): void {
  let bodyN = 0;
  for (const rp of deps.world.remotePlayers.values()) {
    if (rp.isDead) {continue;}
    let b = _contactBodies[bodyN];
    if (!b) { b = { x: 0, y: 0, z: 0, h: 0, mass: 0, r: 0, vx: 0, vz: 0 }; _contactBodies.push(b); }
    const caps = classCapsule(rp.armorClass);
    b.x = rp.pos.x; b.y = rp.pos.y; b.z = rp.pos.z;
    b.h = caps.eye; b.mass = classMass(rp.armorClass); b.r = caps.radius;
    b.vx = rp.vel.x; b.vz = rp.vel.z;
    bodyN += 1;
  }
  _contactBodies.length = bodyN;
}

/** Late-bound once: the ops uplink reads the perf EMA (JS frame cost +
 *  real present rate) but perf doesn't exist until the loop starts.
 *  Per-victim render delay map - rewinding every victim by the MAX
 *  delay validates ~500ms behind a fast ghost the shooter is actually
 *  tracking at ~100ms: the classic "numbers, no damage". renderLagMs
 *  stays as the fallback for old wires/creatures. */
function bindStatsSource(deps: GameLoopDeps, perf: ReturnType<typeof createPerfHud>, networkManager: ReturnType<GameLoopDeps['lazyNetworkManager']>): void {
  if (!networkManager.hiddenMoveSource) {
    networkManager.hiddenMoveSource = (): { position: { x: number; y: number; z: number }; rotation: { yaw: number; pitch: number }; velocity: { x: number; y: number; z: number } } => {
      const p = deps.lazyPlayer();
      return {
        position: { x: p.pos.x, y: p.pos.y, z: p.pos.z },
        rotation: { yaw: p.yaw, pitch: p.pitch },
        velocity: { x: p.vel.x, y: p.vel.y, z: p.vel.z },
      };
    };
  }
  if (networkManager.statsSource) {return;}
  networkManager.statsSource = (): { fps: number; jsMs: number; renderLagMs: number; renderLag: Record<string, number>; starve: number; starveMs: number; } => {
    const s = perf.snapshot();
    let renderLagMs = 0, starve = 0, starveMs = 0;
    const renderLag: Record<string, number> = {};
    deps.world.remotePlayers.forEach((rp, id): void => {
      // viewLag (actual sample staleness incl. extrapolation), not
      // the delay setting - the server rewinds to THIS epoch.
      renderLag[id] = rp.viewLagMs;
      if (rp.viewLagMs > renderLagMs) {renderLagMs = rp.viewLagMs;}
      starve += rp.interpUnderruns;
      starveMs += rp.interpExtCapMs;
    });
    return { fps: s.frame > 0 ? Math.round(1000 / s.frame) : 0, jsMs: s.frame, renderLagMs, renderLag, starve, starveMs };
  };
}

/** Deep-telemetry drift census (~4Hz): rendered pos vs the remote's
 *  wire-projected truth - the replica-fidelity population netsoak's
 *  DESYNC line only samples per hash tick. */
function censusDrift(deps: GameLoopDeps): void {
  if (!telemetry.enabled || Date.now() - lastDriftMs <= 250) {return;}
  lastDriftMs = Date.now();
  deps.world.remotePlayers.forEach((rp, id): void => {
    if (rp.isDead || rp.lastUpdateTime <= 0) {return;}
    const age = Math.min((Date.now() - rp.lastUpdateTime) / 1000, 1);
    _driftVec.copy(rp.wirePosition).addScaledVector(rp.vel, age);
    recDrift(id, _driftVec.distanceTo(rp.position), age * 1000);
  });
}

/** ?dummy debug remote - pin it in front of the camera and tick it. */
function tickDummy(deps: GameLoopDeps, dt: number): void {
  const dummyTick = deps.getDummyTick();
  if (!dummyTick) {return;}
  dummyTick(dt);
  deps.world.remotePlayers.get('dummy')?.tick(dt);
}

// Sim-gate census: the Alt+Q answer to 'which early-exit starves
// tickEntities' - counters read by diagDump as the gates row.
const simGateHost = globalThis as { __simGates?: Record<string, number> };
if (!simGateHost.__simGates) {simGateHost.__simGates = {};}
const simGates: Record<string, number> = simGateHost.__simGates;
const bumpGate = (k: string): void => { simGates[k] = (simGates[k] ?? 0) + 1; };

function simTick(deps: GameLoopDeps, perf: ReturnType<typeof createPerfHud>, f: TickFrame, terrain: Terrain): boolean {
  bumpGate('sim');
  const {bootReleased} = f;
  const { dt, player, demoManager, networkManager } = f;
  // Offline pause: a hidden tab rAFs ~1/s, so the local match would crawl
  // at 5% speed and bots keep slowly fighting - a real pause matches user
  // intent. Online rooms must keep simulating: the server doesn't stop.
  if (document.hidden && !networkManager.isConnected()) {bumpGate('xHidOff'); return false;}
  fillContactBodies(deps);
  player.movement.bodies = _contactBodies;
  sweepKbStamps(deps);
  // Gate shields read team off the sim state - keep it synced to the
  // wire team (rebalances/teamUpdate can flip it mid-match).
  player.movement.getState().team = deps.world.localTeam;
  // A terrain swap mid-window seats the player on the room's field while
  // the resident heightmap is still the boot one - simulating here falls
  // the body toward boot-ground and earns a 40m+ correction snap when the
  // server disagrees. The hold covers the whole pending window, not just
  // the swap body's execution - the seat lands before the swap starts.
  if (!isTerrainSwapPending()) {player.update(dt);}
  // photoCam must win the WHOLE frame, not just the render call: the rig
  //  write inside player.update otherwise re-seats the camera on the body
  //  every tick, so terrain streaming/sky-follow read the corpse while the
  //  draw reads the aerial - frames showed a terrain donut around the body.
  const pcTick = (window as unknown as { __photoCam?: { x: number; y: number; z: number } }).__photoCam;
  if (pcTick) {deps.camera.position.set(pcTick.x, pcTick.y, pcTick.z);}
  if (isPosPrimed()) {
    const jump = player.pos.distanceTo(_posPrev);
    if (jump > JUMP_FRAME_M && performance.now() - _posJumpLastAt > 1000) {
      _posJumpLastAt = performance.now();
      Logger.warn(`POS JUMP ${jump.toFixed(1)}m in one frame - (${_posPrev.x.toFixed(1)},${_posPrev.y.toFixed(1)},${_posPrev.z.toFixed(1)}) → (${player.pos.x.toFixed(1)},${player.pos.y.toFixed(1)},${player.pos.z.toFixed(1)}) dead=${player.isDead}`);
    }
  }
  _posPrev.copy(player.pos);
  setPosPrimed(true);
  // LOD centers on the EYE, not the body: identical x/z in first person
  // (the camera sits directly above the feet), but the spectate/death cam
  // detaches across the map and the rings must follow what's actually
  // being looked at - centering on the corpse rendered the spectated
  // fight in the coarse outer rings.
  terrain.update(deps.camera.position.x, deps.camera.position.z, deps.camera);
  syncFog(deps, terrain);

  // Position send even when hidden - the server needs liveness. Runs
  // unconditionally: sends no-op while disconnected (ws?.connected()
  // guards inside), but gating the whole tick on the socket froze every
  // remote/bot indicator mid-screen for the life of a flap.
  // Remotes keep ticking while you're dead - the death cam still watches
  // the world, and the position send is also the server's liveness proof.
  perf.mark('playerSim');
  if (!demoManager?.isPlaying) {
    deps.remotes().networkTick(dt);
  }
  terrain.updateRemoteDetail(deps.world.remotePlayers.values());
  perf.mark('player');

  const demoPaused = tickDemo(deps, dt);
  if (demoPaused) {bumpGate('xDemo'); return true;}

  if (bootHoldActive(f)) {bumpGate('xBoot'); return false;}
  bumpGate('tickEnt');
  tickEntities(deps, perf, dt, demoManager?.isPlaying ?? false, bootReleased, f.rawDt);
  return false;
}

/** Stage 2 - transient VFX on wall-clock fxDt so they decay while the
 *  tab is hidden instead of stacking into an overdraw bomb. Profiled the
 *  hottest stage under fire (~5ms in a debris storm): the list updates
 *  run as budgeted jobs under an ms cap, rotated each frame so sustained
 *  load starves every list evenly instead of tail-dropping the last two.
 *  Skipped frames are absorbed by the dt-based decay. */
const FX_MS_CAP = 1.2;
/** Lane-heartbeat probe for the stale-FX inquest: counts fxTick calls and
 *  per-lane runs + the last dt delivered. staleWatch reads deltas between
 *  sweeps - frozen entries with advancing beats mean the objects broke,
 *  frozen entries with frozen beats mean the lane died (the 2026-12-14
 *  post-reseat freeze conviction couldn't tell these apart). */
export const fxLaneProbe = { ticks: 0, beats: new Map<string, number>(), lastDt: new Map<string, number>() };
/** Last-seen state of the only gate that can skip the fx stage - read by
 *  staleWatch when fxTicks stops advancing. frames proves the loop lives. */
export const fxGate = { demoPaused: false, demoMode: 'boot', inputFrozen: false, frames: 0 };
/** Gate-state autopsy for the fxTicks+0 wedge: when the fx stage goes
 *  silent with the loop alive, staleWatch convictions print this - the
 *  mode that parked, who froze input, frame-count proof the loop lives. */
function noteFxGate(demoPaused: boolean, demoManager: { mode: string } | null | undefined, player: { inputFrozen: boolean }): void {
  fxGate.demoPaused = demoPaused;
  fxGate.demoMode = demoManager?.mode ?? 'none';
  fxGate.inputFrozen = player.inputFrozen;
  fxGate.frames += 1;
}
/** One-time arena registration. Deadlines are backstops well past each
 *  design life (scorch 5s, splat 45s, blasts seconds) - healthy objects
 *  self-die exactly as before; the deadline only fires on broken ones. */
let fxArenaArmed = false;
function ensureFxArena(deps: GameLoopDeps): void {
  if (fxArenaArmed) { return; }
  fxArenaArmed = true;
  // The reaper stands down only while playback is genuinely the scene -
  // playing or paused both count: frozen frames are content there. Every
  // playback entry point is deliberate post-spacebar-fix, so this cannot
  // re-arm the wedge; the fxGate autopsy tripwires any regression.
  setReaperPlaybackGate((): boolean => deps.lazyDemoManager()?.isPlaying ?? false);
  registerFxSystem({ name: 'scorches', arr: deps.world.scorches, ttlMs: 8000, cap: SCORCH_MAX });
  registerFxSystem({ name: 'splats', arr: deps.world.splats, ttlMs: 55_000, cap: SPLAT_MAX });
  registerFxSystem({
    name: 'explosions', arr: deps.world.explosions, ttlMs: 10_000, cap: MAX_LIVE_EXPLOSIONS,
    // Same 260m rule as the vfx sim-pause - a blast past it is sub-pixel,
    // so it ages out without paying the layer/spark buffer writes.
    tick: (obj, dt, cam): void => {
      const e = obj as Explosion;
      if (e.pos.distanceToSquared(cam as THREE.Vector3) < VFX_NEAR_SQ) { e.update(dt); } else { e.tickAge(dt); }
    },
  });
  registerFxSystem({ name: 'implosions', arr: deps.world.implosions, ttlMs: 8000 });
  // Debris keep their distance-tiered shard budget as a registration
  // option; the wall-clock deadline is what makes the 6-8s parked-chunk
  // class impossible rather than merely unlikely.
  const debrisTick = (obj: TransientFx, dt: number, cam: { x: number; y: number; z: number }, exhausted?: boolean): void => {
    const d = obj as unknown as { ox: number; oy: number; oz: number; update(dt: number, budget?: number): void };
    const dx = d.ox - cam.x, dy = d.oy - cam.y, dz = d.oz - cam.z;
    // exhausted = the system's frame budget already spent on earlier entries:
    // slice one shard minimum (aging/death continue) instead of another 1.5ms.
    const near = dx * dx + dy * dy + dz * dz < VFX_NEAR_SQ;
    let slice = 0.15;
    if (near) {slice = 1.5;}
    if (exhausted) {slice = 0;}
    d.update(dt, slice);
  };
  registerFxSystem({ name: 'debris', arr: deps.world.debrisList as unknown as TransientFx[], ttlMs: 12_000, tick: debrisTick, msCap: 1.5 });
  registerFxSystem({ name: 'playerDebris', arr: deps.world.playerDebrisList as unknown as TransientFx[], ttlMs: 12_000, tick: debrisTick, msCap: 1.5 });
  registerFxSystem({ name: 'aoeGizmos', arr: deps.world.aoeGizmos, ttlMs: 10_000 });
}
function fxTick(deps: GameLoopDeps, st: LoopState, budget: ReturnType<typeof createFrameBudget>, fxDt: number): void {
  fxLaneProbe.ticks += 1;
  // vfx runs OUTSIDE the rotation: batcher.update must tick every frame
  // (particles freeze otherwise) and its bookkeeping is what keeps the
  // sim bounded - deferring it under load let `live` balloon past the
  // old cap (seen: 1201 systems → 10-24ms vfx frames).
  const v0 = performance.now();
  updateVfx(fxDt, deps.camera.position);
  // TransientArena owns the self-expiring decal/blast systems - one tick,
  // one dt, structural deadline death.
  arenaTick(fxDt, deps.camera.position);
  updateHitViz(fxDt);
  tickUnderwaterGrade(deps.camera.position.y); // no-op on dry maps
  const vfxSpan = performance.now() - v0;
  fxJobSample('vfx', vfxSpan);
  noteVfxShellSpike(vfxSpan, lastUpdateVfxMs);
  // ?nanscan=1 - cheap watchdog for the "giant black triangle" class of
  // bug: a non-finite/insane vertex in ANY dynamic buffer rasterizes as
  // a fullscreen quad (undefined per spec), indistinguishable from a
  // bloom smear except that HUD/viewmodel survive. Scans scene buffers.
  if (NANSCAN) {
    nanScanTick(deps.sceneSetup.scene, deps.camera);
    if (!nanProbeBound) {
      nanProbeBound = true;
      nanScanBindProbe((): { scene: THREE.Scene<THREE.Object3DEventMap>; camera: THREE.PerspectiveCamera; } => ({ scene: deps.sceneSetup.scene, camera: deps.camera }));
    }
  }
  st.fxJobs.length = 0;
  st.fxJobs.push(
    ['effects', (dt: number): void => deps.lazyEffects().update(dt)],
    ['gibs', (dt: number): void => updateGibs(dt)],
    ['swipes', (dt: number): void => updateSwings(dt, deps.camera)],
  );
  if (st.fxCursor > 0) {st.fxJobs.push(...st.fxJobs.splice(0, st.fxCursor));}
  st.fxCursor = (st.fxCursor + 1) % st.fxJobs.length;
  budget.each('fxdecay', st.fxJobs, FX_MS_CAP, ([name, run]): void => {
    const t0 = performance.now();
    // Wall-clock decay truth: a job starved K frames by the rotation
    // receives K frames' worth of dt, not one frame's - transient fx
    // die on schedule regardless of load, so zombies can't compound.
    // 5s cap: past that the fx is invisible-scale anyway; unbounded dt
    // only risks one-frame giant integration steps in debris physics.
    const last = st.fxJobLast.get(name) ?? (t0 - fxDt * 1000);
    const dt = Math.min((t0 - last) / 1000, 5);
    st.fxJobLast.set(name, t0);
    fxLaneProbe.beats.set(name, (fxLaneProbe.beats.get(name) ?? 0) + 1);
    fxLaneProbe.lastDt.set(name, dt);
    run(dt);
    fxJobSample(name, performance.now() - t0);
  });
  // Deferred lists resume on their own next frame - nothing carries over.
  st.fxJobs.length = 0;
}

/** Hidden-tab shader-warm pump. The warm is rAF-tick-driven, so a tab
 *  hidden through boot never compiles - the veil's wall-clock backstop
 *  still releases, and the user's first visible frame pays the whole
 *  compile burst mid-fight (the +28-program post-veil batches in prod
 *  telemetry). Compile is sync GL work - it runs fine in a hidden tab,
 *  only the tick driver is missing. 1Hz matches the background timer
 *  throttle; detection is one drain check per tick, cheap. */
let hiddenWarmPumpArmed = false;
let wakeFlushArmed = false;
function installWakeInterpFlush(deps: GameLoopDeps): void {
  if (wakeFlushArmed) {return;}
  wakeFlushArmed = true;
  document.addEventListener('visibilitychange', (): void => {
    if (document.hidden) {return;}
    // A hidden tab freezes rAF immediately - even a 1s task-switch
    // queues staleness: snapshot pushes pile up or the adaptive delay
    // inflates on batched arrivals, and playing that backlog out at 1x
    // speed is the wake 'rewind' nonsense (the world replaying seconds
    // of stale motion instead of jumping to live truth). Never replay
    // across a discontinuity: drop every remote's buffer - 20Hz wire
    // rows re-seat each remote inside ~100ms through the freshSeed
    // snap. Costs nothing when nothing queued. The >3s reseat lane in
    // NetworkManager rebuilds the world anyway; this covers every
    // absence shorter than that and the window before it completes.
    for (const rp of deps.world.remotePlayers.values()) {rp.wakeFlush();}
  });
}

function installHiddenWarmPump(deps: GameLoopDeps, st: LoopState): void {
  if (hiddenWarmPumpArmed) {return;}
  hiddenWarmPumpArmed = true;
  const pump = (): void => {
    if (!document.hidden || st.warmed) {return;}
    try { maybeWarmShaders(deps, st, true); } catch { /* compile stays lazy */ }
    setTimeout(pump, 1000);
  };
  document.addEventListener('visibilitychange', (): void => {
    if (document.hidden && !st.warmed) {setTimeout(pump, 1000);}
  });
  // Booted already-hidden (ctrl+click into a background tab) - no
  // visibilitychange ever fires, so arm the chain directly.
  if (document.hidden) {setTimeout(pump, 1000);}
}

// Player/bot minimap blips - same friend-or-foe rule as the overhead
// markers: wire team (or GameBot.team) matching localTeam = green, else
// red. Dead and cloaked riders are dropped - no corpse pings, no cloak
// leak.
function fillMapBlips(deps: GameLoopDeps, networkManager: TickFrame['networkManager']): void {
  const wirePlayers = networkManager.getPlayers();
  let blipN = 0;
  deps.world.remotePlayers.forEach((rp, id): void => {
    // A fire-revealed cloak (ghostT live) blips like any visible rider -
    // the shimmer window already sold him out to eyes and HUD.
    if (rp.isDead || (rp.isCloakHidden && rp.ghostT <= 0)) {return;}
    const team = (rp as { team?: string }).team ?? wirePlayers.get(id)?.team;
    // Reused buffer - a fresh object per remote per frame was ~1.2k
    // throwaway blips/s of pure GC churn.
    let b = _mapBlips[blipN];
    if (!b) { b = { x: 0, z: 0, friendly: false, bot: false }; _mapBlips.push(b); }
    b.x = rp.position.x; b.z = rp.position.z;
    b.friendly = Boolean(team) && team === deps.world.localTeam; b.bot = isBotId(id);
blipN += 1;
  });
  _mapBlips.length = blipN;
}

/** Stage 3 - HUD + viewmodel + ambient/atmosphere, then render. */
function hudTick(deps: GameLoopDeps, st: LoopState, budget: ReturnType<typeof createFrameBudget>, perf: ReturnType<typeof createPerfHud>, f: TickFrame, fxDt: number): void {
  const { dt, player, networkManager, demoManager } = f;
  const { camera, sceneSetup, entities } = deps;
  const hud = deps.lazyHud();
  const terrain = deps.lazyTerrain();

  // Boot hold hides the HUD too - the world renders through warmup but
  // ammo/health/timer shouldn't flash over the frozen match. Transition-
  // gated so release can't stomp another owner's hide() (spectate/death).
  gateHudHold(deps, st, hud, f);

  hud.update(dt, player, networkManager.getPing(), networkManager.getPacketLoss(), networkManager.getJitter(), networkManager.getTransportTier() ?? '');
  hud.setConnDown(networkManager.connectionDown(), networkManager.connectionDownReason());
  tickProbes(deps, hud, player, terrain, dt); precogTick(deps.sceneSetup.scene, player); // perk marker - same line, file sits exactly at its size pin
  tickSelfShadow(player);
  // Entity-count text is a slow-moving counter - 10Hz is plenty.
  budget.sweep('census', 100, (): void => hud.setEntityCounts(censusEntities(deps, entities)));
  // Scene-graph census at 1Hz - the zombie-leak glance line. The panel
  // is debug-only but the traverse is ~0.1ms, so sample always: the leak
  // ring needs continuous history or the first minute after a leak
  // starts reads flat.
  budget.sweep('scenecensus', 1000, (): void => hud.setSceneLeak(censusHudLine(deps.sceneSetup.scene)));
  tickHudState(deps, hud, player, networkManager, demoManager);
  // Every frame - a rotating radar at the 25Hz sweep cadence reads as
  // visibly choppy next to the 60fps world, and the redraw is ~30 arcs.
  deps.ambientBirds.positions(_birdPosBuf);
  fillMapBlips(deps, networkManager);
  hud.updateMinimap(entities.targets, entities.nuggets, player.pos, player.yaw, { birds: _birdPosBuf, players: _mapBlips, nodes: deps.world.nodeMarkers.values() });
  if (hud.commandMapOpen) {hud.updateCommandMap(player.pos, player.yaw, _mapBlips, deps.world.flagMarkers, deps.world.nodeMarkers, deps.world.spawnPools);}

  tickViewModelAndBars(deps, st, perf, f);

  // Peripheral speed lines along the true velocity vector; demo-suppressed.
  deps.speedLines.update(fxDt, camera.position, demoManager?.isPlaying ? _zeroVel : player.vel);

  if (st.cpuLevel === 0) {
    deps.weather.update(fxDt, camera.position, terrain);
    deps.groundMist().update(fxDt, camera.position);
    deps.ambientBirds.update(fxDt, player.pos, terrain, player.isDead);
  }
  perf.mark('ambient');

  sceneSetup.update(dt);
  sceneSetup.atmosphericSky.followCamera(camera.position);
  sceneSetup.updateCamera(camera);

  // Screen-edge feel channel - sustain is speed-scaled (walk ~12 m/s
  // reads 0, ~32+ reads full; sprint, ski runs and blast launches all
  // read the same way), punches arrive from the skill hooks. Drives the
  // grade-pass vignette only - camera.fov never moves (competitive).
  const hSpeed = Math.hypot(player.vel.x, player.vel.z);
  edgeFeel.setSustain(Math.max(0, Math.min(1, (hSpeed - 15) / 17)));
  edgeFeel.update(dt);
  deps.rendererSetup.setVignetteBoost(edgeFeel.boost);
  // Swinging chain ropes - cosmetic lines off the wire 'chain' edges;
  // self resolves to the predicted body, remotes to their rendered pos.
  // The sim self-releases on the jump edge an RTT before the wire does -
  // drop our own line the frame the constraint ends, not on the echo.
  const localId = deps.lazyNetworkManager().getLocalPlayerId();
  if (player.movement.rope === undefined) {chainRopes.release(localId);}
  // In-flight chain darts - paid-out links shooter->dart until the
  // 'chain' edge attaches the rope (or the dart retires).
  const chainScene = deps.sceneSetup.scene;
  for (const p of deps.world.projectiles) {
    if (!p.config.chain || p.exploded) {continue;}
    const sid = p.shooterId ?? localId;
    const sp = sid === localId ? player.pos : deps.world.remotePlayers.get(sid)?.position;
    if (sp) {chainRopes.flight(p, chainScene, sid, p.rendered);}
  }
  chainRopes.update((id): THREE.Vector3 | undefined => {
    if (id === localId) {return player.pos;}
    return deps.world.remotePlayers.get(id)?.position;
  }, terrain);
  // Shake composes after player.update's camera write; the LG beam weld
  // is last - it needs the swayed viewmodel AND the post-shake camera or
  // fast moves leave the bolt a frame stale.
  screenShake.update(dt, camera);
  deps.combat()?.updateBeamVisual();
  sfxAudio.updateAudio(dt, player, camera, bowChargeProbe(player));
  perf.mark('scene');
}


/** Boot hold hides the HUD too - the world renders through warmup but
 *  ammo/health/timer shouldn't flash over the frozen match. Transition-
 *  gated so release can't stomp another owner's hide() (spectate/death).
 *  Route every shadowMap.enabled flip through setShadows - the raw
 *  toggle leaves shadow-compiled programs live, and the next render
 *  dies uploading shadowIntensity uniforms the lights state lacks. */
function gateHudHold(deps: GameLoopDeps, st: LoopState, hud: HUD, f: TickFrame): void {
  const held = bootHoldActive(f);
  // Shadows/post-processing deliberately stay in their final gameplay
  // state through the hold. Toggling either at veil-drop changes program
  // keys (shadow state, renderToScreen color space) after warm validation,
  // recreating the exact compile storm the warmup exists to prevent.
  if (held && !st.hudHeld) { st.hudHeld = true; hud.hide(); setBootVeil(true); }
  else if (!held && st.hudHeld) { st.hudHeld = false; hud.show(); setBootVeil(false); }
}

/** Sheep tick + under-crosshair probes (sheep / mechanical energy /
 *  ground distance) - dev readouts, debug toggle only, like the
 *  terrain wire. */
function tickProbes(deps: GameLoopDeps, hud: HUD, player: Player, terrain: Terrain, dt: number): void {
  const playerSheep = deps.lazyPlayerSheep?.();
  if (playerSheep) {
    playerSheep.tick(dt, player, terrain, deps.world.remotePlayers, deps.world.localTeam);
  }
  if (urlParams.debug) {
    if (playerSheep) {
      hud.setSheep(playerSheep.shown);
      hud.setEnergy(playerSheep.energy);
    }
    hud.setGround(player.onGround, player.pos.y - terrain.getHeight(player.pos.x, player.pos.z));
  } else {
    hud.setSheep(0); hud.setEnergy(undefined); hud.groundReadout.textContent = '';
  }
}

/** Self blob - the first-person body never reaches the shadow pass, so
 *  it joins the shared instanced blob pool remotes/creatures ride. */
function tickSelfShadow(player: Player): void {
  const selfShadows = getShadows();
  if (selfShadows) {
    if (_selfShadowOwner.shadowSlot < 0) {_selfShadowOwner.shadowSlot = selfShadows.alloc(_selfShadowOwner);}
    if (_selfShadowOwner.shadowSlot >= 0) {
      const cap = classCapsule(player.appliedClass);
      _selfShadowPos.set(player.pos.x, player.pos.y - cap.eye, player.pos.z);
      selfShadows.set(_selfShadowOwner, _selfShadowPos, cap.radius * 1.9, 0.4);
    }
  }
}

/** Slow HUD state: belt/nugget wallet, held tokens, solo-only run clock,
 *  classic's top-center readout, team-score strip ownership, match
 *  status and the death countdown. */
function tickHudState(deps: GameLoopDeps, hud: HUD, player: Player, networkManager: NetworkManager, demoManager: DemoManager | null): void {
  // Belt charges ARE the nugget wallet - spawn stock + pickups, spent by
  // throws/deploys. (nuggetsCollected only counts pickups, so the HUD
  // read 0 at spawn even though the belt economy starts at BELT_MAX.)
  hud.setNuggets(player.beltCharges, player.beltProgress);
  hud.setHeld(deps.world.mode === 'headhunt' ? player.heldTokens : null);
  // The run clock only ticks offline - show it only then, else it's a
  // frozen 00:00 under the FPS counter in every match.
  hud.setTimerVisible(!(demoManager?.isPlaying ?? false) && !networkManager.isConnected() && !urlParams.isClassic);
  hud.setTimer(deps.waveDirector().elapsed);
  // Classic's Unity-style top-center readout owns the clock - the
  // corner timer hides so they don't double up. The isConnected guard is
  // belt-and-suspenders: isClassic itself already reads false once a
  // /s/ room path exists, but a mid-join frame can race the replaceState.
  hud.setClassicScore(urlParams.isClassic && !networkManager.isConnected()
    ? { score: player.score, kills: player.kills, seconds: deps.waveDirector().elapsed }
    : null);
  // The team-score strip has no per-frame owner: solo modes set it
  // once and it stays up. Hide it when connected to a mode that
  // doesn't write it - team modes online re-set it via match.ts anyway.
  if (networkManager.isConnected() && !['nuggets', 'ctf', 'flagrun', 'conquest', 'headhunt'].includes(deps.world.mode ?? '')) {
    hud.hideTeamScore();
  }
  hud.setMatchStatus(
    deps.world.matchEndsAt ? deps.world.matchEndsAt - Date.now() : null,
    deps.world.flagStates,
  );
  hud.updateDeathCountdown(deps.world.respawnMs, player.respawnHeld);
}

/** Viewmodel visibility + sway and the floating health bars. */
function tickViewModelAndBars(deps: GameLoopDeps, st: LoopState, perf: ReturnType<typeof createPerfHud>, f: TickFrame): void {
  const { dt, player, networkManager, demoManager } = f;
  const { camera, entities } = deps;
  const viewModel = deps.lazyViewModel();
  // During demo playback the vm mirrors the frame's recorded weaponType -
  // hiding it would strip the shooter POV from cool-shot clips.
  // The middle-click orbit cam IS a third-person view while it's on -
  // hiding the FP gun is what stops "your own gun plus your own model".
  viewModel.group.visible = !bootHoldActive(f) && !player.isDead && !player.thirdPerson && !player.isSpectating && !player.input.midHeld;
  const yawDelta = Math.atan2(Math.sin(player.yaw - st.lastYaw), Math.cos(player.yaw - st.lastYaw));
  // Paused demo = frozen world - the vm's idle sway/bob reads as the scene
  // still playing. Playback anims run on clip time too, or slow-motion
  // replays keep real-time gun envelopes over dilated projectile motion.
  // Reverse clamps to zero: reverse playback re-plants seek state each step.
  const vmDt = demoManager?.isPaused ? 0 : dt * (demoManager?.isPlaying ? Math.max(0, demoManager.player.playbackSpeed) : 1);
  viewModel.emptyDipTarget = manualDetEmptyProbe(player); viewModel.bowCharge = bowChargeProbe(player); viewModel.bowUncocking = player.bowCancelAt >= 0; // one line - file sits exactly at its size pin
  viewModel.update(vmDt, yawDelta, player.pitch - st.lastPitch, player.vel, camera, player.shootAnimTimer > 0);
  st.lastYaw = player.yaw;
  st.lastPitch = player.pitch;
  perf.mark('viewmodel');
  deps.lazyHealthBarSystem().update(dt,
    demoManager?.isPlaying ? deps.world.playbackPlayers : networkManager.getPlayers(),
    demoManager?.isPlaying ? deps.world.playbackRemotePlayers : deps.world.remotePlayers,
    entities.balls, deps.world.localTeam,
    // Wounded popups only where the HUD shows a marker - demo playback
    // has no intel feed, so it keeps the ungated bars.
    demoManager?.isPlaying ? undefined : markerLive);
  perf.mark('healthbars');
}


// stats.js perf panels - FPS/MS/MB in a row along the bottom-right,
// toggled with ` (backquote). stats.js only renders one panel per
// instance, so use one per metric; panels are 80px wide + 8px gap.
function makeStatsPanels(): Stats[] {
  // One row in the BR region stack (order 2, hud.css) - panels flow
  // left-to-right inside it; hidden/display toggles reflow the column.
  const row = document.createElement('div');
  row.id = 'stats-row';
  hudRegion('br').append(row);
  return [0, 1, 2].map((panel, i): Stats => {
    const s = new Stats();
    s.showPanel(panel);
    const dom = s.dom as HTMLElement;
    dom.id = `stats-${i}`;
    dom.style.cssText = 'position:static;display:none;';
    row.append(dom);
    return s;
  });
}

function wireDebugKeys(deps: GameLoopDeps, perf: ReturnType<typeof createPerfHud>, budget: ReturnType<typeof createFrameBudget>, statsPanels: ReturnType<typeof makeStatsPanels>): void {
  // window.__perf - live phase table for headless probes + manual reads;
  // the watchdog dump uses the same data for shipped logs.
  window.__perf =
    () => (Object.assign({}, perf.snapshot(), {gpu: gpuMs()}, budget.stats() as unknown as Record<string, number>, fxJobStats(), {draws: deps.rendererSetup.renderer.info.render.calls,trisK: Number((deps.rendererSetup.renderer.info.render.triangles / 1000).toFixed(0))}));
  // Debug-only handles (__renderScan/__scene/__renderer, geoNaN watch)
  // stay off prod - __perf/__trailDump/__renderDump stay since the shipped
  // watchdog dump reads them.
  if (isDevHost()) {
    // window.__renderScan - staged render breakdown (scene / +shadow / full
    // pipeline / viewmodel) with per-stage calls+tris+GPU-ms. Profiling
    // hook; renders extra frames on top of the loop.
    window.__renderScan = createRenderScan(deps);
    (window as unknown as Record<string, unknown>).__cdlodSeams = () => deps.lazyTerrain().seamScan();
    // __scene/__renderer - profiling handles for headless probes
    // (per-class triangle census, ad-hoc visibility A/Bs). Debug-only.
    window.__scene = deps.sceneSetup.scene;
    window.__renderer = deps.rendererSetup.renderer;
    // Leak probes: ribbon zombie pushes + live driver count.
    import('../effects/RibbonTrail.js').then((m): void => {
      Object.defineProperty(window, '__zombiePushes', { get: (): number => m.RibbonTrail.zombiePushes });
    }).catch((): void => {});
    import('../effects/vfxRuntime.js').then((m): void => {
      Object.defineProperty(window, '__driverCount', { get: (): number => m.trailDriverCount() });
      Object.defineProperty(window, '__vfxCounts', { get: (): object => m.vfxStats() });
      Object.defineProperty(window, '__renderSpikes', { get: (): object => renderSpikes.slice() });
    }).catch((): void => {});
    // __bootState - live veil/warm-pipeline gate state for boot probes
    // (pendingHeavy/pendingWarm are module internals otherwise invisible).
    Object.defineProperty(window, '__bootState', {
      get: (): object => ({ pendingHeavy: pendingHeavy.n, pendingWarm: pendingWarm.n }),
    });
    // __forceRemoteLod - probe handle for the remote-cost decomposition
    // A/B: force the low tier regardless of the auto ladder, restore with
    // null. Dev-only like the rest of this block.
    import('../entities/remoteAnim.js').then((m): void => {
      (window as unknown as Record<string, unknown>).__forceRemoteLod = (l: 0 | 1 | null): void => m.setForcedRemoteLod(l);
    }).catch((): void => {});
    // __debrisN - live kill-debris count for the drain-suppression probe:
    // freeze accumulated kills must never add to it through the wake drain.
    Object.defineProperty(window, '__debrisN', {
      get: (): number => deps.world.playerDebrisList.length,
    });
    // __netBw - live up/down bytes/s + connected flag for rejoin probes:
    // down>0 means the server is streaming snapshots at us, which is the
    // re-seat verdict signal a server-side players count can't give (bot
    // auto-fill makes it meaningless).
    Object.defineProperty(window, '__netBw', {
      get: (): object => {
        const nm = deps.lazyNetworkManager();
        const b = nm.bandwidth();
        return { up: Math.round(b.up), down: Math.round(b.down), conn: nm.isConnected() };
      },
    });
    // geoNaN watch - names the owner of any buffer whose bounding sphere
    // computes NaN (the spam was ownerless before this probe existed).
    installGeoNaNWatch(deps.sceneSetup.scene);
  }
  // Leak watch - always-on (prod included): creation tagging + orphan
  // conviction for GPU resources, cost is a WeakSet check per scene-add.
  installLeakWatch(deps.sceneSetup.scene);
  registerLeakWatchScene(deps.vmScene());
  // __trailDump - merged census of every self-registered FX diag section
  // (ribbons/vfx/inst/swarm...). Sections come from registerDiag() in the
  // owning modules, so new censuses never touch this wiring.
  window.__trailDump = collectDiag;
  // __sceneCensus - forensic scene walk for the frozen-zombie hunt: every
  // effect-class object (points/sprites/meshes that are not static level
  // geometry) with its species attribution chain and world position.
  // Diffing two censuses seconds apart convicts the frozen species:
  // identical positions = nothing updates them anymore. Always-on like
  // the leak watch - read-only, cost is one walk per explicit call.
  (window as unknown as Record<string, unknown>).__sceneCensus = (): Record<string, unknown>[] => {
    const rows: Record<string, unknown>[] = [];
    const v = new THREE.Vector3();
    deps.sceneSetup.scene.traverse((obj): void => {
      const t = obj.type;
      if (t !== 'Points' && t !== 'Mesh' && t !== 'Sprite' && t !== 'Line' && t !== 'LineSegments') {return;}
      // Species attribution: nearest named ancestor chain, deepest first.
      const chain: string[] = [];
      let p: THREE.Object3D | null = obj;
      while (p) {if (p.name) {chain.push(p.name);} p = p.parent;}
      obj.getWorldPosition(v);
      const geo = (obj as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
      rows.push({
        t, chain: chain.join('<'),
        pos: `${v.x.toFixed(1)},${v.y.toFixed(1)},${v.z.toFixed(1)}`,
        verts: geo?.attributes['position']?.count ?? 0,
        vis: obj.visible,
      });
    });
    return rows;
  };
  document.addEventListener('keydown', (e): void => {
    // LeftAlt - authoring ping: crosshair raycast drops a temporary marker
    // and logs the world coords to logs/pings.log via /dev/pinglog. Fires
    // on keyUP, and only if no Alt+combo keypress consumed the hold (else
    // every Alt+W would ping first).
    if (e.altKey && e.code !== 'AltLeft' && e.code !== 'AltRight') {altPingConsumed = true;}
    // Alt+W - bot weapon audit: last gun each bot drew + its shot count,
    // so "do they fire real weapons" is a one-keypress read. Alt+Shift+W
    // keeps the old hard-reload hatch (F5 is flaky under pointer lock).
    if (e.altKey && e.code === 'KeyW') {
      e.preventDefault();
      if (e.shiftKey) { window.location.reload(); return; }
      const rows = [...lastWeaponByPlayer.entries()]
        .filter(([id]): boolean => isBotId(id))
        .map(([id, r]): string => `${id} ${WeaponType[r.wt] ?? `w${r.wt}`} shots=${r.n}`);
      Logger.info(rows.length > 0 ? `[botweapons] ${rows.join(' | ')}` : '[botweapons] no bot fire seen yet');
      return;
    }
    // Debug console - dev hosts only: on the https deploy the stats/log
    // panels must be dead keys (Alt+Q still ships logs for bug reports).
    if (e.code === 'Backquote' && isDevHost()) {
      e.preventDefault();
      const show = (statsPanels[0]!.dom as HTMLElement).style.display === 'none';
      for (const s of statsPanels) {
        (s.dom as HTMLElement).style.display = show ? 'block' : 'none';
      }
      perf.setVisible(show);
      // Bottom-right entity census is debug data too - same toggle.
      deps.lazyHud().setEntCountsVisible(show);
      // The log mirror rides the same debug view.
      setLogOverlayVisible(show);
      // Sheep meters over remote heads are debug data too - the
      // standing badge is HP without the overlay.
      setDebugOverlays(show);
      // Debug chrome changes the corner stack - audit for collisions the
      // frame after the layout settles.
      if (show) {requestAnimationFrame((): number => requestAnimationFrame(reportHudOverlap));}
    }
  });
  document.addEventListener('keyup', (e): void => {
    if (e.code === 'AltLeft' && isDevHost()) {
      if (!altPingConsumed) {authorPing(deps.camera, deps.sceneSetup.scene);}
      altPingConsumed = false;
    }
  });
}

// Interior shadow casters distance-gated like remotes: only near-camera
// architecture darkens the map; far towers' shadows are unreadable.
// Census showed ~700 caster meshes - at a base view they were half the
// shadow pass's draw calls.
function gateInteriorCasters(deps: GameLoopDeps, st: LoopState, camera: THREE.Camera): void {
  const epoch = getInteriorsEpoch();
  if (st.interiorEpoch !== epoch) {
    st.interiorEpoch = epoch;
    st.interiorCasters = undefined;
    const g = deps.sceneSetup.scene.getObjectByName('__t2interiors');
    if (g) {st.interiorCasters = g.children as THREE.Mesh[];}
  }
  if (!st.interiorCasters) {return;}
  for (const m of st.interiorCasters) {
    const bs = m.geometry.boundingSphere!;
    m.castShadow = (m.userData.castR as number) > 0 &&
      bs.center.distanceToSquared(camera.position) < (90 + bs.radius) ** 2;
  }
}


// FPS cap: skip only the render call - sim/input stay full-rate.
// Carry leftover time so the cap hits its target rate, not stutters.
function fpsCapAllows(st: LoopState, rawElapsed: number): boolean {
  const cap = settings.get('fps-cap') || st.autoCap || 0;
  if (cap <= 0) {return true;}
  st.renderAcc += rawElapsed;
  if (st.renderAcc < 1 / cap) {return false;}
  st.renderAcc = Math.min(st.renderAcc - 1 / cap, 1 / cap);
  return true;
}

const chainVisible = (o: THREE.Object3D): boolean => {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) {if (!p.visible) {return false;}}
  return true;
};
const chainLabel = (o: THREE.Object3D): string => {
  let chain = '';
  let depth = 0;
  for (let p: THREE.Object3D | null = o; p && depth < 4; p = p.parent) {chain += `${p.type}${p.name ? `(${p.name})` : ''}<`; depth += 1;}
  return chain;
};
const matLabel = (o: THREE.Object3D): string => {
  const m = (o as THREE.Mesh).material as THREE.Material | undefined;
  return `mat=${m?.type ?? '?'} col=${(m as THREE.MeshBasicMaterial)?.color?.getHexString?.() ?? '?'}`;
};

function aimDebugAfterVeil(deps: GameLoopDeps): void {
  const ray = new THREE.Raycaster();
  let n = 0;
  const snap = (): void => {
    ray.setFromCamera(new THREE.Vector2(0, 0), deps.camera);
    const vmScene = deps.vmScene();
    const vmRay = new THREE.Raycaster();
    vmRay.setFromCamera(new THREE.Vector2(0, 0), deps.vmCamera());
    const vmHits = vmRay.intersectObjects(vmScene.children, true)
      .filter((h): boolean => chainVisible(h.object))
      .slice(0, 4)
      .map((h): string => `vm ${h.distance.toFixed(2)}m ${h.object.type}${h.object.name ? `(${h.object.name})` : ''}`);
    const hits = ray.intersectObjects(deps.sceneSetup.scene.children, true)
      .filter((h): boolean => chainVisible(h.object))
      .slice(0, 4)
      .map((h): string => `${h.distance.toFixed(1)}m ${chainLabel(h.object)} ${matLabel(h.object)}`);
    // Some blobs slip the ray (frustumCulled clones, skinned bounds,
    // non-mesh drawables) - census any visible object whose bounding
    // sphere contains the camera, plus whatever DOM sits at dead center.
    const cam = deps.camera.getWorldPosition(new THREE.Vector3());
    const containing: string[] = [];
    const bs = new THREE.Sphere();
    deps.sceneSetup.scene.traverse((o): void => {
      const g = (o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
      if (!g) {return;}
      if (!chainVisible(o)) {return;}
      if (!g.boundingSphere) {g.computeBoundingSphere();}
      const s = g.boundingSphere;
      if (!s) {return;}
      bs.copy(s).applyMatrix4(o.matrixWorld);
      if (bs.distanceToPoint(cam) <= 0) {
        containing.push(`${chainLabel(o)} r=${bs.radius.toFixed(1)} ${matLabel(o)}`);
      }
    });
    const dom = document.elementsFromPoint(innerWidth / 2, innerHeight / 2)
      .map((e): string => `${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ''}${(e as HTMLElement).className ? `.${String((e as HTMLElement).className).split(' ')[0]}` : ''}`)
      .slice(0, 6);
    Logger.info(`[veil-drop aim f${n}]`, { hits, vmHits, containing, dom });
    n += 1;
    if (n < 12) {requestAnimationFrame(snap);}
  };
  requestAnimationFrame(snap);
}

let veilStillFrames = 0;
const veilPrevPos = new THREE.Vector3();

function tickVeil(deps: GameLoopDeps, st: LoopState, rawElapsed: number, draw: (dt: number) => void): boolean {
  // The per-frame hide in Player.update is skipped while veiled, so the
  // boot body would render around a camera still at its pre-restore spot.
  const pl = deps.lazyPlayer();
  pl.model?.setVisible(false);
  // Camera writes live in the normal update, which is skipped while veiled -
  // place the camera on the body now so the last veiled frame matches the
  // first live one (a camera left at the origin is what the veil-drop shows).
  deps.camera.position.copy(pl.pos); // pos.y is already the eye - adding the eye height here lifted the veil camera ~1.6m off the live one
  deps.camera.rotation.set(pl.pitch, pl.yaw, 0, 'YXZ');
  // Shader programs for the body appear on first VISIBLE draw - compile them
  // here, under the veil, or the first live frame stalls on the GPU driver.
  if (st.veilFrames === 0) {
    pl.model?.setVisible(true);
    performance.mark('load:veilCompileStart');
    deps.rendererSetup.renderer.compile(deps.sceneSetup.scene, deps.camera);
    performance.mark('load:veilCompileDone');
    pl.model?.setVisible(false);
  }
  // Draw the REAL frame path - composer, viewmodel pass, post pipeline,
  // shadow gating. A bare renderer.render warms only the base scene and
  // reads "stable" while the first live renderFrame stalls seconds
  // compiling programs the veil never drew - that stall IS the still
  // frame the veil was hiding. Veil-drop continuity follows for free:
  // the last veiled frame is pixel-identical to the first live one.
  draw(rawElapsed);
  st.veilFrames += 1;
  if (rawElapsed < 0.026) {st.veilStable += 1;} else {st.veilStable = 0;}
  // Seated = a wire position actually landed (respawn or gameState
  // restore). Without it the veil could drop while pos is still the
  // boot default - the first live frames then render under terrain
  // wherever the origin sits (and the first claims read as a dive).
  // The 10s frame cap is the escape for a seat that never arrives.
  // The body must stand on the DRAWN ground, not just the collider: the
  // camera follows the body, so a feet point under the visible chord is
  // exactly the under-terrain first frame. Camera updates are skipped
  // while veiled, so the body is the signal to wait on.
  const p = deps.lazyPlayer().pos;
  if (st.veilFrames === 0) {veilStillFrames = 0;}
  veilStillFrames = p.distanceToSquared(veilPrevPos) < 0.0025 ? veilStillFrames + 1 : 0;
  veilPrevPos.copy(p);
  const grounded = p.y >= deps.lazyTerrain().getRenderedHeight(p.x, p.z) - 0.1;
  // A seat that is still settling (gameState / reconcile writes after the
  // respawn) would otherwise lift the veil on the old spot and snap to the
  // real one - hold until the body has stopped moving for ~1s.
  const placed = (isSessionSeated() && grounded && veilStillFrames >= 60 && !isTerrainSwapPending()) || st.veilFrames >= 600;
  // Ready to go live UNDER the veil - the caller runs the full loop from
  // here and only drops once REAL frames hold <26ms. Measuring stability
  // on veiled frames was the bug: a veiled frame skips the whole sim, so
  // the drop landed exactly as the expensive loop started - the "still
  // frame for ~3s" was deferred shader compiles + first sim ticks.
  return isSessionVeilReady() && placed && !deps.lazyPlayer().isDead;
}

/** Veiled = waiting on gameState - don't sim or take input, but DO
 *  render: shader/pipeline warmup needs real draws or it fires on
 *  the player's first interactive frame. Going live under the veil:
 *  input stays frozen (a stray click shouldn't fire while a
 *  RECONNECTING screen is up) until the drop. The 8s force-drop timer
 *  can clear the veil outside our drop - release any input freeze we
 *  own either way. Returns false when the frame must stop here. */
function tickVeilState(deps: GameLoopDeps, st: LoopState, rawElapsed: number, draw: (dt: number) => void): boolean {
  if (isSessionVeiled()) {
    if (isSessionVeilReady() && !st.terrainCompiled) {
      st.terrainCompiled = true;
      performance.mark('load:terrainWarmupStart');
      deps.rendererSetup.warmup();
      performance.mark('load:terrainWarmupDone');
      draw(0.016);
    }
    if (!st.veilLive) {
      st.veilLive = tickVeil(deps, st, rawElapsed, draw);
      if (!st.veilLive) {return false;}
      if (!deps.lazyPlayer().inputFrozen) {deps.lazyPlayer().freezeInput(); st.veilFroze = true;}
      st.veilStable = 0; st.veilLiveFrames = 0;
    }
    return true;
  }
  if (st.veilFroze) {deps.lazyPlayer().unfreezeInput(); st.veilFroze = false;}
  st.veilLive = false;
  return true;
}

/** Live-under-veil: the whole loop ran behind the overlay this frame -
 *  count stability on the REAL workload and drop only once frames
 *  hold <26ms. The old gate measured veiled-render-only frames (no
 *  simTick/fxTick), so the veil lifted exactly as the expensive loop
 *  began - that was the ~3s still frame. 480-frame cap ≈ 8s safety. */
function tickVeilDrop(deps: GameLoopDeps, st: LoopState, rawElapsed: number): void {
  if (!isSessionVeiled()) {return;}
  st.veilLiveFrames += 1;
  if (rawElapsed < 0.026) {st.veilStable += 1;} else {st.veilStable = 0;}
  // The player-visible veil must respect the same work tokens as the boot
  // warmup. Otherwise it can drop in a quiet gap before the certain-future
  // rig bake/compile validation starts, handing seconds of warmup hitches
  // to the first live frames (bootmarks: veilDropped 7.5s, warmCompile
  // 12.3s, shaderWarmDone 14.3s).
  st.veilLiveSince ??= performance.now();
  if (pendingHeavy.n + pendingWarm.n + pendingSpawn.n > 0 && performance.now() - st.veilLiveSince < 20_000) {return;}
  // Frame stability alone is not enough: after a wake rebase the resync
  // reply itself queues behind the backlog it is meant to end, so the
  // seat lands seconds after frames stabilize. Dropping early unveils
  // the kill/respawn churn mid-drain - the visible fast-forward
  // death/respawn whiplash - and unfreezes input into a world whose
  // alive/dead truth is still incoherent. Hold the veil until the seat
  // lands; the 480-frame cap stays the never-answer failsafe.
  if (!volatileVisualsSeated() && st.veilLiveFrames < 480) {return;}
  if (st.veilStable < 15 && st.veilLiveFrames < 480) {return;}
  st.veilStable = 0; st.veilLiveFrames = 0; st.veilLive = false; st.veilLiveSince = undefined;
  dropSessionVeil();
  if (st.veilFroze) {deps.lazyPlayer().unfreezeInput(); st.veilFroze = false;}
  if (urlParams.has('aimdbg')) {aimDebugAfterVeil(deps);}
}

function renderFrame(deps: GameLoopDeps, st: LoopState, dt: number): void {
  const { camera, rendererSetup, sceneSetup } = deps;
  // window.__photoCam = {x,y,z,lx,ly,lz} - dev screenshot hook: an
  //  arbitrary spectator camera wins over the player rig for the frame,
  //  so headless probes frame map shots the player never sees. Debug-only.
  const pc = (window as unknown as { __photoCam?: { x: number; y: number; z: number; lx: number; ly: number; lz: number } }).__photoCam;
  if (pc) {
    camera.position.set(pc.x, pc.y, pc.z);
    camera.lookAt(pc.lx, pc.ly, pc.lz);
    // Aerial framing needs the deep frustum + thinned haze: the gameplay
    //  rig clips/fogs for first person, so probe shots lost the skybox
    //  and read as soup. Once per fog object (map load replaces it).
    if (camera.far < 40000) { camera.far = 40000; camera.near = Math.min(camera.near, 0.05); camera.updateProjectionMatrix(); }
    const rnd = rendererSetup.renderer as { toneMappingExposure?: number };
    if ((rnd.toneMappingExposure ?? 1) < 1.5) { rnd.toneMappingExposure = 1.7; }
  }
  // One vm-draw path for all three render chains. A stale lit program can
  // survive a lights/shadow-state change (setShadows only flags materials
  // mounted at flip time - an async bake swap or late mount lands after);
  // the program then asks for shadowIntensity the lights state lacks and
  // the upload throws every frame. Recompile-once heals it permanently.
  let vmCrashed = false;
  const drawViewmodel = (): void => {
    const vm = deps.lazyViewModel(), vmc = deps.vmCamera();
    if (!vm.group.visible || pc) {return;} // photoCam frames are spectator shots - no first-person weapon
    vmc.aspect = camera.aspect;
    vmc.updateProjectionMatrix();
    vmc.quaternion.copy(camera.quaternion);
    const prev = rendererSetup.renderer.autoClear;
    rendererSetup.renderer.autoClear = false;
    rendererSetup.renderer.clearDepth();
    try {
      rendererSetup.renderer.render(deps.vmScene(), vmc);
    } catch (error) {
      if (vmCrashed) {throw error;}
      vmCrashed = true;
      deps.vmScene().traverse((o): void => {
        const m = (o as THREE.Mesh).material;
        if (m) {(Array.isArray(m) ? m : [m]).forEach((x): void => { x.needsUpdate = true; });}
      });
      Logger.warn('[vm] viewmodel render crashed - flagged materials for recompile', error);
      rendererSetup.renderer.render(deps.vmScene(), vmc);
    }
    rendererSetup.renderer.autoClear = prev;
  };
  // FLOYD overlay hook - idempotent; the VM draw runs inside fsRender so
  // the gun lands in the readPixels buffer and gets dithered too.
  rendererSetup.setOverlayPass(drawViewmodel);
  const {renderer} = rendererSetup;

  gateInteriorCasters(deps, st, camera);
  maybeWarmShaders(deps, st);

  // Shadow-map throttle under the auto-quality ladder: a full-scene
  // re-raster every frame is the heaviest single GPU cost. At ladder ≥2
  // the map only re-renders every 2nd frame (≥4 every 3rd) - casters move
  // fast enough for a frame or two of lag to be invisible.
  const shadow = renderer.shadowMap;
  let shadowedThisFrame = false;
  if (shadow.enabled) {
    const period = st.gpuLevel >= 4 ? 3 : 2;
    shadow.autoUpdate = false;
    // The veil hides every boot frame, and the compile storm already
    // owns them - re-rastering the shadow map inside the same frames
    // stacks a full scene render on top of the compile cost (convicted
    // by the SHAD flags in the renderStalls line). Defer shadow updates
    // until the veil lifts; the first visible frame pays one raster
    // instead of every compile frame paying one.
    if (!st.veilLive && (st.shadowAcc += 1) >= period) { st.shadowAcc = 0; shadow.needsUpdate = true; shadowedThisFrame = true; }
  } else {
    shadow.autoUpdate = true;
    st.shadowAcc = 0;
  }

  // Render-stall forensics ride renderer.info deltas - see noteRenderSpike.
  const preInfo = renderer.info;
  const prePrograms = new Set(preInfo.programs ?? []);
  const preGeo = preInfo.memory.geometries, preTex = preInfo.memory.textures;
  const r0 = performance.now();
  gpuBegin(renderer);
  if (rendererSetup.needsComposer()) {
    rendererSetup.render(dt); // FLOYD: overlay pass (the VM draw below) runs inside
  } else {
    renderer.render(sceneSetup.scene, camera);
  }

  // Viewmodel pass - clear depth only, draw gun on top with its own FOV.
  // Only needed on the direct-render path: FLOYD injects the same draw
  // into fsRender pre-readback, and composer modes (xBR/dithered/bloom)
  // now draw it inside the frame buffer via VmRenderPass - skipping
  // here keeps the gun inside the pixel/dither pipeline, not pasted
  // full-res over a chunky frame.
  if (!rendererSetup.isFloyd() && !rendererSetup.needsComposer()) {drawViewmodel();}
  gpuEnd();
  noteRenderSpike(performance.now() - r0, preInfo, prePrograms, preGeo, preTex, shadowedThisFrame);

  // Staged video export: captureStream reads a blank GL buffer unless
  // preserveDrawingBuffer is on - the blit must ride this same rAF.
  deps.lazyDemoManager()?.video.pump();

  // Damage numbers update after post-processing (bypass bloom/contrast for visibility)
  deps.damageNumberManager().update(dt, deps.camera);
}

export function createGameLoop(deps: GameLoopDeps): { start(): void; whenStable(): Promise<void>; renderFrame(dt: number): void; } {
  let lastTime = 0;
  let renderElapsed = 0;
  const st: LoopState = { lastYaw: 0, lastPitch: 0, lowFpsFrames: 0, lowFpsAccum: 0, lastFpsDump: 0, gpuLevel: 0, cpuLevel: 0, cpuBound: false, headroomAccum: 0, autoPixel: false, fxCursor: 0, fxJobs: [], fxJobLast: new Map(), shadowAcc: 0, renderAcc: 0, autoCap: null, expOff: { shadows: false, clouds: false, lod: false }, expAt: 0, warmN: 0, warmed: false, warmVeilHeld: false, veilStable: 0, veilFrames: 0, veilLive: false, veilLiveFrames: 0, veilFroze: false, bootWarmup: new BootWarmup() };
  installHiddenWarmPump(deps, st);
  installWakeInterpFlush(deps);

  // stats.js perf panels - FPS/MS/MB in a row along the bottom-right,
  // toggled with ` (backquote). stats.js only renders one panel per
  // instance, so use one per metric; panels are 80px wide + 8px gap.
  const statsPanels = makeStatsPanels();
  const perf = createPerfHud();
  // AUTO QUALITY toggle (top of SETTINGS): off freezes the ladder where it
  // is AND restores full quality, so the user isn't left on a preset they
  // never picked. No reload - ladders gate on the setting live.
  const autoqBtn = document.querySelector('#autoq-toggle') as HTMLButtonElement | null;
  if (autoqBtn) {
    const label = (): void => { autoqBtn.classList.toggle('on', Boolean(settings.get('fps-autoq'))); };
    label();
    autoqBtn.addEventListener('click', (): void => {
      const on = !settings.get('fps-autoq');
      settings.set('fps-autoq', on);
      if (!on) {resetAutoQuality(deps, st);}
      label();
    });
  }
  // FPS CAP - render skip only; sim/input keep full rAF rate. A real
  // vsync-off isn't possible in a browser, but capping buys battery on
  // chromebooks and headroom measurement on high-refresh displays.
  const FPS_CAPS = [0, 30, 60, 120];
  const capBtn = document.querySelector('#fpscap-toggle') as HTMLButtonElement | null;
  if (capBtn) {
    const label = (): void => { const c = settings.get('fps-cap'); capBtn.textContent = c > 0 ? `FPS CAP: ${c}` : 'FPS CAP: OFF'; };
    label();
    capBtn.addEventListener('click', (): void => {
      const i = FPS_CAPS.indexOf(settings.get('fps-cap'));
      settings.set('fps-cap', FPS_CAPS[(i + 1) % FPS_CAPS.length]!);
      st.renderAcc = 0;
      label();
    });
  }
  // TRANSPORT row - auto/wt/ws tier pick. Applies live: flipping it
  // mid-session reseats the lane through the same veil-covered reconnect
  // the tab-wake path uses, so the feel difference is immediate. WT
  // silently falls back to WS when QUIC can't reach the server - the
  // net-stats tier readout names what you actually got.
  const netRow = document.querySelector('#net-row') as HTMLElement | null;
  if (netRow) {
    const btns = [...netRow.querySelectorAll('button')];
    const markNet = (): void => { for (const b of btns) {b.classList.toggle('active', b.dataset['v'] === settings.get('fps-net'));} };
    markNet();
    for (const b of btns) {
      b.addEventListener('click', (): void => {
        const prev = settings.get('fps-net');
        const pick = b.dataset['v'] ?? 'auto';
        if (pick === prev) {return;}
        settings.set('fps-net', pick);
        markNet();
        deps.lazyNetworkManager().reseatLane(`net pick ${prev} -> ${pick}`);
      });
    }
  }
  // Frame-budget runner - ms-quota chunking + phased sweeps for work
  // that's expensive but not frame-critical. First pilot: the minimap
  // sweep at 25Hz (full-rate blip redraw was invisible anyway).
  const budget = createFrameBudget();
  wireDebugKeys(deps, perf, budget, statsPanels);

  let gpuSeeded = false, lastFrameAt = 0;
  const bootGates = (rawElapsed: number, time: number): boolean => {
    // One-shot: iGPU/software renderer strings start mid-ladder instead
    // of grinding ~10s of <40fps per watchdog step to reach the floor.
    if (!gpuSeeded) {gpuSeeded = true; seedGpuTier(deps, st); performance.mark('load:loopFirst');}
    fpsWatchdog(deps, st, budget, perf, rawElapsed, time);
    // Veiled = no sim/input, but still render so shader warmup does not
    // fire on the first interactive frame; warmup counts real frames here.
    ensureFxArena(deps); // before every gate - the wedge shape is fxTick never running
    const gpuInfo = deps.rendererSetup.renderer.info;
    st.bootWarmup.tick(rawElapsed, { programs: gpuInfo.programs?.length ?? 0, textures: gpuInfo.memory.textures, geometries: gpuInfo.memory.geometries, progs: st.bootWarmup.observing ? (gpuInfo.programs as { cacheKey?: string; name?: string; type?: string }[] | undefined) : undefined }, perf.snapshot(), deps.lazyNetworkManager().netProbe ?? undefined, isSessionVeiled());
    return tickVeilState(deps, st, rawElapsed, (d): void => renderFrame(deps, st, d));
  };
  function loop(time: number): void {
    requestAnimationFrame(loop);
    bumpGate('loop');
    if (document.hidden) {bumpGate('hidFrame');}
    lastFrameAt = performance.now();
    const rawElapsed = (time - lastTime) / 1000;
    noteFrame(rawElapsed * 1000);
    const dt = Math.min(Number.isFinite(rawElapsed) ? Math.max(rawElapsed, 0) : 0, MAX_DELTA_TIME);
    if (dt === 0) {bumpGate('dtZero');}
    if (Number.isFinite(time)) {lastTime = time;}
    if (!bootGates(rawElapsed, time)) {return;}
    perf.begin(deps.rendererSetup.renderer);

    // Hidden tabs get ~1 rAF/sec - dt clamps to 0.05 so game logic runs in
    // slow motion, but cosmetic VFX must still expire in real time or they
    // stack into an overdraw bomb while you're AFK. fxDt = wall-clock
    // (clamped 2s) when hidden; normal dt when visible.
    const fxDt = document.hidden ? Math.min(rawElapsed, 2) : dt;

    const player = deps.lazyPlayer();
    const terrain = deps.lazyTerrain();
    const networkManager = deps.lazyNetworkManager();
    const demoManager = deps.lazyDemoManager();

    const frame: TickFrame = { dt, rawDt: Number.isFinite(rawElapsed) ? Math.min(Math.max(rawElapsed, 0), 2) : dt, player, networkManager, demoManager, bootReleased: st.bootWarmup.released };
    bindStatsSource(deps, perf, networkManager);
    const demoPaused = simTick(deps, perf, frame, terrain);
    noteFxGate(demoPaused, demoManager, player);
    if (!demoPaused) {fxTick(deps, st, budget, fxDt);}
    perf.mark('fx');
    deps.remotes().updateScoreboard();

    censusDrift(deps);

    tickDummy(deps, dt);

    hudTick(deps, st, budget, perf, frame, fxDt);
    perf.mark('hud');

    renderElapsed += rawElapsed; // real time between presents for the FPS meter
    if (fpsCapAllows(st, rawElapsed)) {
      deps.lazyHud().markFrame(renderElapsed);
      // stats.js panels count update() calls as frames - update only on
      // real renders or the FPS panel reads the rAF rate under a cap.
      // (Still gated on display - they paint even while hidden.)
      if ((statsPanels[0]!.dom as HTMLElement).style.display !== 'none')
        {for (const s of statsPanels) {s.update();}}
      renderElapsed = 0;
      renderFrame(deps, st, fxDt); // damage numbers ride fxDt - same hidden-tab decay fix
    }
    perf.mark('render');
    perf.end(deps.rendererSetup.renderer, (): string => {
      const bw = deps.lazyNetworkManager().bandwidth();
      return `tgt ${deps.entities.targets.length} rem ${deps.world.remotePlayers.size}\n` +
        `net ↑${fmtBps(bw.up)} ↓${fmtBps(bw.down)}`;
    });
    tickVeilDrop(deps, st, rawElapsed);
  }

  return {
    start(): void {
       // Kick parallel compiles BEFORE frame 1: the tick-60 warmup gate
       // waits for late content, but every material already in the scene
       // would otherwise sync-compile inside its first draw - on refresh
       // that's the multi-second whole-browser ANGLE stall.
       performance.mark('load:warmupStart');
       deps.rendererSetup.warmup();
       performance.mark('load:warmupDone');
       requestAnimationFrame(loop);
       // Frozen-tab boot backstop: hidden/occluded tabs get no rAF, so
       // the frame-paced veil gates (60 still frames, 15 stable frames)
       // can never pass and even the frame-count caps crawl - boot then
       // only completes on focus. Frame pacing is moot when nothing
       // paints: once state landed and the seat is in, drop the veil on
       // wall clock so the join (and its sendReady) completes unfocused.
       // Can't fire inside a sync compile hitch - the main thread being
       // busy starves this interval too, so a >1s frame gap with the
       // thread free IS the frozen-renderer signal. Runs past boot on
       // purpose: a mid-session reconnect re-arms the same veil.
       setInterval((): void => {
         if (!isSessionVeiled() || !isSessionVeilReady() || !isSessionSeated()) {return;}
         if (performance.now() - lastFrameAt < 1000) {return;}
         dropSessionVeil();
       }, 500);
     },
    /** Resolves once ~45 consecutive sub-26ms frames rendered (or 240
     *  frames pass on a weak box - never gates forever). Offline
     *  starts wait on this so the match doesn't spawn mid-compile-hitch. */
    whenStable(): Promise<void> {
      return st.bootWarmup.whenStable();
    },
    /** One synchronous render pass, callable off the rAF cadence - the
     *  offline clip renderer drives it per output frame. */
    renderFrame: (dt: number): void => renderFrame(deps, st, dt),
  };
}
