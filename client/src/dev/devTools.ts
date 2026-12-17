// Dev-only debug wiring - extracted from main.ts (the file is size-pinned;
// this whole block only runs on dev hosts or ?debug anyway). Called once
// at boot when allowed, again on the menu DEBUG toggle (fps:set).
import type * as THREE from 'three';
import type { NetworkManager } from '../networking/NetworkManager.js';
import type { Player } from '../entities/Player.js';
import type { TeamBots } from '../game/bots/index.js';
import type { ChildLogger } from '../core/Logger.js';
import type { WorldState } from '../game/worldState.js';
import type { createEntities } from '../game/entities.js';
import type { createRemotes } from '../game/remotes.js';
import type { createRenderer } from '../core/renderer.js';
import type { createDemoLifecycle } from '../game/demoLifecycle.js';
import type { wireDiagHeader } from '../core/stateDebug.js';
import type { DemoManager } from '../demo/index.js';
import type { Terrain } from '../world/terrain.js';
import type { ViewModel } from '../entities/ViewModel.js';
import type { HUD } from '../ui/hud.js';
import { armTelemetry } from '../core/telemetry.js';
import { urlParams } from '../core/params.js';

export interface DevToolsCtx {
  networkManager: NetworkManager;
  player: Player;
  world: WorldState;
  entities: ReturnType<typeof createEntities>;
  terrain: Terrain;
  viewModel: ViewModel;
  demoManager: DemoManager | null;
  rendererSetup: ReturnType<typeof createRenderer>;
  demoLifecycle: ReturnType<typeof createDemoLifecycle>;
  scene: THREE.Scene;
  remotes: ReturnType<typeof createRemotes>;
  teamBots: TeamBots | null;
  logger: ChildLogger;
  hud: HUD;
}

let wired = false;

function stateDebugCtx(c: DevToolsCtx): Parameters<typeof wireDiagHeader>[0] {
  return {
    networkManager: c.networkManager,
    getPlayer: (): Player => c.player,
    remotePlayers: c.world.remotePlayers,
    projectiles: c.world.projectiles,
    getLastSentPos: c.remotes.getLastSentPos,
    world: c.world,
    teamBots: (): TeamBots | null => c.teamBots,
    viewModel: c.viewModel,
    getScene: (): THREE.Scene<THREE.Object3DEventMap> => c.scene,
    getCamera: (): THREE.PerspectiveCamera => c.player.camera,
    netCreatures: () => [
      ...c.entities.crawlers, ...c.entities.scarabs, ...c.entities.rakks, ...c.entities.rollers,
      ...c.entities.gnats, ...c.entities.snakes, ...c.entities.banelings, ...c.entities.totems,
    ],
    netDeployables: () => c.entities.deployables.netEntries(),
    logger: c.logger,
  };
}

export async function wireDebugTools(c: DevToolsCtx): Promise<void> {
  if (wired) {return;}
  wired = true;
  // stateDebug lanes are already wired by main.ts in every build. Rebinding
  // them here with a partial dev context used to overwrite production-grade
  // callbacks (notably local spawn-admission scoping) on dev hosts.
  // Headless/probe hook - the puppeteer scripts in headless-test drive off
  // this (spawn PlayerModels, read player.pos, aim the camera).
  window.__test = {
    player: c.player, scene: c.scene, entities: c.entities, world: c.world,
    terrain: c.terrain, viewModel: c.viewModel,
    networkManager: c.networkManager, demoManager: c.demoManager, hud: c.hud,
    rendererSetup: c.rendererSetup, demoLifecycle: c.demoLifecycle,
    teamBots: c.teamBots,
    // The full Alt+Q census as a string - probes read the same weld-beam/
    // pool/ribbons/leak vitals a manual dump shows instead of re-deriving
    // each one through private handles.
    diag: async (): Promise<string> => (await import('../core/diagDump.js')).diagLines(stateDebugCtx(c), true).join('\n'),
    chatSink: (await import('../game/chat.js')).chatSink,
    parity: (await import('../game/parity.js')).parityProbes,
    bloomSync: (await import('../game/combat/bloomSync.js')).bloomSyncStats,
  };
  // .rec captures (gauntlet --record / pvptest record.ts) replay through
  // the live dispatch as gameplay: __playRec('/hunt.rec', 1.5)
  window.__playRec = async (src, speed): Promise<() => void> =>
    (await import('./recPlayer.js')).playRec(c.networkManager, src, speed);
  armTelemetry();
  // ?autopilot - the shared BotBrain steers the local player through the
  // real input fields, so a soak window plays itself. Same inputs a
  // human holds - prediction + wire intents are unchanged.
  if (urlParams.has('autopilot') && !window.__botpilot) {
    const { startBotPilot } = await import('./botPilot.js');
    window.__botpilot = { stop: startBotPilot({ player: c.player, networkManager: c.networkManager, world: c.world, terrain: c.terrain, entities: c.entities }) };
  }
  // Pilot extraction: the full parity probe report (bind-splice, traj
  // divergence, echo census) without a human pasting Alt+Q.
  window.__parityDump = async (): Promise<string[]> => (await import('../game/parity.js')).parityLines();
  (window as unknown as { __vfxPools: () => Promise<unknown> }).__vfxPools = async (): Promise<unknown> => (await import('../effects/vfx.js')).poolDump();

  // Geometry leak census: every geometry ctor runs setAttribute('position')
  // with this.type already stamped, so wrapping the prototype pair nets a
  // per-type created-minus-disposed count - the leak fingerprint without
  // heap snapshots. window.__geoCensus() = live count per geometry type.
  const geoCreated = new Map<string, number>();
  // Signature-counted creation attribution: every geometry creation pays
  // one stack format (~microseconds vs the vertex-array alloc it shadows)
  // so the leak names its owner by COUNT, not by lucky sampling.
  const geoSigs = new Map<string, number>();
  const geoNet = new Map<string, number>();
  const geoSigOf = new WeakMap<THREE.BufferGeometry, string>();
  // Type-at-birth: subclass constructors overwrite this.type AFTER super()
  // runs, so a birth-read during super()s position-set sees the BASE name
  // ('PolyhedronGeometry') while dispose reads the final one - the census
  // phantom-counted every icosahedron as birth-Polyhedron/death-Icosahedron
  // (+101 phantom net over one soak). Disposal must key on the birth type.
  const geoTypeOf = new WeakMap<THREE.BufferGeometry, string>();
  const geoDisposed = new Map<string, number>();
  const THREE = await import('three');
  const geoSeen = new WeakSet<THREE.BufferGeometry>();
  const origSetAttr = THREE.BufferGeometry.prototype.setAttribute;
  THREE.BufferGeometry.prototype.setAttribute = function (this: THREE.BufferGeometry, name: string, attr: never) {
    // First position-set per INSTANCE only - dynamic buffer resizes re-fire
    // setAttribute on the same geometry and would phantom-inflate the census.
    if (name === 'position' && !geoSeen.has(this)) {
      geoSeen.add(this); geoTypeOf.set(this, this.type); geoCreated.set(this.type, (geoCreated.get(this.type) ?? 0) + 1);
      // Every 97th instance, not the first N - boot-time creators
      // (terrain, viewmodel) would otherwise fill the sample before the
      // leak's hot period even starts.
      // Skip library-internal frames: clones/merges inside three.js leave the
      // first app frame several deep, and a pure-lib signature is anonymous.
      const sig = (new Error().stack ?? '').split(String.fromCharCode(10))
        .slice(2)
        .map((f): string => f.replace(/https?:\/\/[^/]+/, '').replace(/\?t=\d+/, '').trim())
        .filter((f): boolean => !f.includes('/deps/three'))
        .slice(0, 3)
        .join(' | ')
        .slice(0, 220);
      const key = `${this.type} @ ${sig}`;
      geoSigs.set(key, (geoSigs.get(key) ?? 0) + 1);
      geoSigOf.set(this, key);
    }
    return origSetAttr.call(this, name, attr as never);
  } as typeof origSetAttr;
  const origDisposeGeo = THREE.BufferGeometry.prototype.dispose;
  THREE.BufferGeometry.prototype.dispose = function (this: THREE.BufferGeometry) {
    const dt = geoTypeOf.get(this) ?? this.type;
    geoDisposed.set(dt, (geoDisposed.get(dt) ?? 0) + 1);
    const k = geoSigOf.get(this);
    if (k) {geoNet.set(k, (geoNet.get(k) ?? 0) - 1);}
    return origDisposeGeo.call(this);
  };
  (window as unknown as { __geoCensus: () => Record<string, number> }).__geoCensus = (): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const [t, n] of geoCreated) {out[t] = n - (geoDisposed.get(t) ?? 0);}
    return out;
  };
  (window as unknown as { __geoStacks: () => unknown }).__geoStacks = (): unknown => {
    // net per signature = creations - disposes. Positive and climbing = leak owner.
    const net = new Map<string, number>();
    for (const [k, n] of geoSigs) {net.set(k, n);}
    for (const [k, n] of geoNet) {net.set(k, (net.get(k) ?? 0) + n);}
    return Object.fromEntries([...net.entries()].filter(([, n]): boolean => n > 4).toSorted((a, b): number => b[1] - a[1]).slice(0, 20));
  };
}
