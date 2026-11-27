// Offline-mode roster helpers - split from main.ts for the file-length
// cap. botRosterCounts is pure; seatSoloConquest wires the same ConquestSim
// the Room hosts against the local assemblies.
import type * as THREE_NS from 'three';
import type { MapSpec } from '../../../shared/mapSpec.js';
import type { Player } from '../entities/Player.js';
import type { Terrain } from '../world/terrain.js';
import type { NetworkManager } from '../networking/NetworkManager.js';
import type { TeamBots } from '../game/bots/index.js';
import type { GameBot } from '../game/bots/botBrain.js';

import type { WorldState } from '../game/worldState.js';
import { SoloConquest } from '../game/soloConquest.js';

import { HM_WORLD_SCALE } from '../../../shared/heightfield.js';

export interface SoloConquestDeps {
  world: WorldState;
  scene: THREE_NS.Scene;
  player: Player;
  terrain: Terrain;
  networkManager: NetworkManager;
  hud: { setTeamScore?(a: number, b: number): void };
  teamBots: () => TeamBots | null;
  setSoloConquest: (c: SoloConquest) => void;
  conqSpawn: THREE_NS.Vector3;
  noteLocalSnap: () => void;
}

export function botRosterCounts(mode: string, ffa: boolean, want: number | undefined): { alpha: number; bravo: number } {
  if (mode === 'flagrun') {return { alpha: want ?? 0, bravo: 0 };}
  if (want === undefined) {return ffa ? { alpha: 5, bravo: 4 } : { alpha: 4, bravo: 5 };}
  return { alpha: Math.floor(want / 2), bravo: Math.ceil(want / 2) };
}

/** Conquest - the same ConquestSim the Room hosts, driven by local
 *  state. Bots were seated at authored spawns before the lattice knew
 *  its rings, so reseat them at their cores (Room's initial seating). */
export function seatSoloConquest(deps: SoloConquestDeps, mode: string, mapSpec?: MapSpec): void {
  if (mode !== 'conquest') {return;}
  const soloConquest = new SoloConquest({
    world: deps.world, scene: deps.scene,
    lazyPlayer: (): Player => deps.player,
    lazyTerrain: (): Terrain => deps.terrain,
    lazyNetworkManager: (): NetworkManager => deps.networkManager,
    lazyHud: (): { setTeamScore?(a: number, b: number): void } => deps.hud,
    setNodeSpawns: (rings): void => { if (deps.teamBots()) {deps.teamBots()!.nodeSpawns = rings;} },
    teamOfBot: (id): string | undefined => deps.teamBots()?.teamOf.get(id),
    bots: (): GameBot[] => deps.teamBots()?.bots ?? [],
    setWinner: (t): void => { if (deps.teamBots()) {deps.teamBots()!.conquestWin = t;} },
    setTeamScores: (a, b): void => {
      if (deps.teamBots()) {deps.teamBots()!.scores.alpha = a; deps.teamBots()!.scores.bravo = b;}
      deps.world.teamScores = { alpha: a, bravo: b };
    },
  }, mapSpec?.conquest?.span ?? mapSpec?.tileSize ?? HM_WORLD_SCALE, mapSpec?.conquest?.n);
  deps.teamBots()!.conquest = soloConquest;
  deps.world.soloConquest = soloConquest;
  deps.setSoloConquest(soloConquest);
  deps.teamBots()!.reseatAll();
  const p = soloConquest.spawnSpot('alpha', deps.conqSpawn);
  deps.player.resetLifeState();
  deps.player.pos.set(p.x, deps.terrain.getHeight(p.x, p.z) + 2, p.z);
  deps.noteLocalSnap();
  deps.player.syncMovement();
  deps.player.markTeleport();
}

