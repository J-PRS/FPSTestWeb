// Regression: playback shells are isRemote ballistic replicas, and the
// isRemote branch of updateAlive never called updateMesh - the shell body
// rendered frozen at spawn (worst for belt throws, whose slow lobbed mesh
// IS the visual; fast gun shells hide behind their trails). Mesh must
// track the rendered sim position and finish its scale ramp-in.
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { applyPlaybackEvents, type PlaybackWorld } from '../demo/playbackReconstruction.js';
import { ProjectileEventType, type ProjectileEvent } from '../demo/types.js';
import { createDemoLifecycle } from '../game/demoLifecycle.js';
import { initSwarms } from '../entities/swarms.js';
import type { Terrain } from '../world/terrain.js';
import type { Player } from '../entities/Player.js';
import type { WorldState } from '../game/worldState.js';
import type { DemoManager } from '../demo/DemoManager.js';
import type { ViewModel } from '../entities/ViewModel.js';

const noop = (): void => { /* stub */ };
const flatTerrain = {
  sunDir: new THREE.Vector3(0.3, -0.8, 0.2).normalize(),
  getHeight: (): number => 0,
  getNormal: (): THREE.Vector3 => new THREE.Vector3(0, 1, 0),
  reloadHeightmap(): void { /* stub */ },
  heightfield: null,
  heightU: {
    heightMap: { value: new THREE.DataTexture(new Uint8Array(4), 1, 1) },
    hmWorldScale: { value: 1 },
    hScale: { value: 1 },
  },
} as unknown as Terrain;

function rig(): ReturnType<typeof createDemoLifecycle> {
  const scene = new THREE.Scene();
  initSwarms(scene, flatTerrain, {
    ball: { capacity: 64, parts: (): { geometry: THREE.SphereGeometry; material: THREE.MeshBasicMaterial }[] => [
      { geometry: new THREE.SphereGeometry(1, 4, 3), material: new THREE.MeshBasicMaterial() },
    ] },
  });
  const world = {
    debrisList: [] as never[], explosions: [] as never[], implosions: [] as never[],
    flagMarkers: new Map(), flagStates: {},
  } as unknown as WorldState;
  const mgr = { isPlaying: true, mode: 'playing', player: { demoData: null }, ui: { setStatus: noop, setPlaying: noop },
    fetchCoolShotsFromServer: noop, startRecording: noop, setRemoteSource: noop, setTargetSnapshotSource: noop,
    getRoster: (): string[] => ['local'], seekReconstructing: { on: false } } as unknown as DemoManager;
  return createDemoLifecycle({
    lazyScene: () => scene as never, lazyTerrain: () => flatTerrain,
    lazyCamera: () => new THREE.PerspectiveCamera(),
    lazyPlayer: () => ({ pos: new THREE.Vector3() }) as unknown as Player,
    lazyDemoManager: () => mgr, lazyViewModel: () => null as unknown as ViewModel,
    lazyNetworkManager: () => ({ getPlayers: () => new Map(), getLocalPlayerId: () => 'local' }) as never,
    damageNumberManager: () => ({ spawn: noop }) as never,
    fragMessages: () => ({ showScore: noop }) as never,
    lazyHud: () => ({ showHitMarker: noop, feedKill: noop }) as never,
    balls: [], targets: [], crawlers: [], scarabs: [], gnats: [], snakes: [], banelings: [],
    turrets: [], rollers: [], seekers: [], overlords: [], mines: [], totems: [], rakks: [], buzzards: [],
    world,
    overlay: null as unknown as HTMLElement,
    rendererCanvas: null as unknown as HTMLCanvasElement,
  });
}

function firedEvent(wt: number, id: number): ProjectileEvent {
  return {
    eventType: ProjectileEventType.Fired, timestamp: 0,
    posX: 0, posY: 50, posZ: 0, velX: 30, velY: 20, velZ: 0,
    projectileId: id, weaponType: wt,
    surfaceNormalX: 0, surfaceNormalY: 0, surfaceNormalZ: 0,
    targetId: 1, targetType: 0, hasPeakPosition: false,
    peakPosX: 0, peakPosY: 0, peakPosZ: 0,
  };
}

describe('playback shell mesh tracking', (): void => {
  it('grenade (wt2) mesh follows the sim and ramps to full scale', (): void => {
    const life = rig();
    const w = life.playbackWorld as PlaybackWorld;
    applyPlaybackEvents(w, { projectiles: [firedEvent(2, 500)], targets: [] });
    const r = w.playbackProjectileById.get(500)!;
    expect(r).toBeTruthy();
    const meshStart = r.mesh.position.clone();
    for (let i = 0; i < 30; i += 1) {life.updatePlaybackProjectiles(1 / 60);}
    const meshMoved = r.mesh.position.distanceTo(meshStart);
    // 0.5s at ~36m/s initial speed: the mesh must have visibly flown.
    expect(meshMoved).toBeGreaterThan(2);
    // Mesh sits at the rendered sim position, not some frozen offset.
    expect(r.mesh.position.distanceTo(r.rendered)).toBeLessThan(0.5);
    // Ramp-in (0.05s for belt configs) long finished: full scale.
    expect(r.mesh.scale.x).toBeGreaterThan(0.9);
  });

  it('mortar (wt4, non-belt) mesh follows the sim too', (): void => {
    const life = rig();
    const w = life.playbackWorld as PlaybackWorld;
    applyPlaybackEvents(w, { projectiles: [firedEvent(4, 501)], targets: [] });
    const r = w.playbackProjectileById.get(501)!;
    const meshStart = r.mesh.position.clone();
    for (let i = 0; i < 30; i += 1) {life.updatePlaybackProjectiles(1 / 60);}
    expect(r.mesh.position.distanceTo(meshStart)).toBeGreaterThan(2);
  });
});
