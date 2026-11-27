// Offline-boot spec application - split from main.ts for the file-length cap.
// Kit locks, authored spawn anchors, spec deploys, and the opening ball
// density for solo/offline boots. Deps are the live boot assemblies, read
// at call time (terrain/entities exist by then).
import type { MapSpec } from '../../../shared/mapSpec.js';
import type { DeployKind } from '../../../shared/deployables.js';
import { noteLocalSnap } from '../game/gameLoop.js';
import { structureColliders } from '../../../shared/ballCollide.js';
import type { SoloBootDeps } from './bootSoloDeps.js';

function spawnSpecDeploys(deps: SoloBootDeps, s: MapSpec): void {
  const cols = structureColliders(s.structures);
  let depId = 9000;
  for (const d of s.deploys ?? []) {
    let floor = Infinity;
    for (const c of cols) {
      const lx = (d.pos.x - c.cx) * c.cos + (d.pos.z - c.cz) * c.sin;
      const lz = -(d.pos.x - c.cx) * c.sin + (d.pos.z - c.cz) * c.cos;
      if (Math.abs(lx) > c.hx || Math.abs(lz) > c.hz) {continue;}
      const t = c.cy + c.hy;
      if (t > d.pos.y && t < floor && t <= d.pos.y + 12) {floor = t;}
    }
    const y = floor === Infinity ? Math.max(d.pos.y, deps.terrain.getHeight(d.pos.x, d.pos.z)) : floor;
    deps.entities.deployables.remoteSpawn(((depId += 1) - 1), {
      owner: d.team ? `base:${d.team}` : 'base',
      kind: d.kind as DeployKind,
      pos: Object.assign({}, d.pos, {y}),
      team: d.team,
    });
  }
}

/** Offline apply of a spec map's player-facing bits: authored spawn
 *  anchor, map/mode labels, and deploys (generators/sentries are
 *  server-seeded in rooms; offline they spawn as remote items with the
 *  same visuals + repair/weld paths). Deploy pos.y rides the lowest
 *  structure top above authored Y within 12m - Room.deployFloor's rule,
 *  so the generator lands on the vault deck. */
function applySoloSpec(deps: SoloBootDeps, s: MapSpec, mode: string | undefined, bootMapName: string | null): void {
  const anchor = s.teamSpawns?.alpha?.[0] ?? s.spawns?.[0] ?? s.bases?.alpha;
  if (anchor) {
    deps.player.resetLifeState();
    deps.player.pos.set(anchor.x, Math.max(anchor.y, deps.terrain.getHeight(anchor.x, anchor.z) + 2), anchor.z);
    deps.player.yaw = Math.atan2(-anchor.x, -anchor.z);
    noteLocalSnap();
    deps.player.syncMovement();
    deps.player.markTeleport();
  }
  if (s.name) {deps.world.mapName = s.name;}
  else {deps.world.mapName = bootMapName ?? undefined;}
  deps.world.mode = mode ?? s.mode;
  spawnSpecDeploys(deps, s);
}

/** Offline kit application: the local armory takes the same kit lock a
 *  room's gameState would enforce (deps.world.instagib was set at boot), and
 *  spec maps spawn at an authored anchor (team spawn > generic spawn >
 *  own base) - origin on a T2 port can be kilometers from play. */
export function applySoloKits(deps: SoloBootDeps, soloMode: boolean, mode: string | undefined): void {
  if (!soloMode) {return;}
  if (deps.world.instagib) {deps.player.armory.applyInstagib();}
  if (deps.world.gungame) {deps.player.armory.applyGunGame(deps.world.igun === true);}
  if (deps.soloSpec) {applySoloSpec(deps, deps.soloSpec.spec, mode, deps.bootMap);}
}

/** Initial balls - offline only. In a room the wire owns the ball
 *  population; boot-time locals were duplicate spam on the default map.
 *  A spec that declares a ball base (ballroom: 28) owns the opening
 *  density - the gallery needs to feel packed on spawn, not 1/sec.
 *  A spec ball zone (ballroom's room) confines every ambient spawn to
 *  the bounded circle - plain maps leave the 100-400m ring alone. */
export function seedOfflineBalls(deps: SoloBootDeps): void {
  if (deps.networkManager.isConnected()) {return;}
  deps.entities.setBallZone(deps.soloSpec?.spec.balls?.zone ?? null);
  deps.entities.setBallCap(deps.soloSpec?.spec.balls?.max ?? null); // spec ceiling beats the flat BALL_MAX for small rooms
  for (let i = 0; i < (deps.soloSpec?.spec.balls?.base ?? 4); i += 1) {deps.entities.spawnBall();} // OG startingSpawnCount
}

/** The probed saved map was already primed as boot terrain - apply its
 *  structures/arena/interiors/sky now that the net ctx exists. Solo's
 *  own spec takes the same path so a SOLO-picked map is identical -
 *  including seatKits, which the server normally runs before broadcast:
 *  without it every piece stands at authored y and dirt pokes through
 *  decks (bastion terrain varies ~15m under a genhouse footprint).
 *  Classic skips the saved-map apply - plain balls run the default
 *  terrain, but a classic boot WITH a solo spec (ballroom) still needs
 *  its structures/atmo applied, so the spec passes the gate. */
