// Type-only deps surface for core/bootSolo.ts - the live assemblies
// main.ts threads in at the offline-boot call sites.
import type { Player } from '../entities/Player.js';
import type { Terrain } from '../world/terrain.js';
import type { createEntities } from '../game/entities.js';
import type { NetworkManager } from '../networking/NetworkManager.js';
import type { MapSpec } from '../../../shared/mapSpec.js';
import type { WorldState } from '../game/worldState.js';

export interface SoloBootDeps {
  world: WorldState;
  player: Player;
  terrain: Terrain;
  entities: ReturnType<typeof createEntities>;
  networkManager: NetworkManager;
  soloSpec: { spec: MapSpec } | null;
  bootMap: string | null;
}
