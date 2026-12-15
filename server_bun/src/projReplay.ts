/** projReplay - spawn-edge emission for shell lifecycle: the fire-time
 *  create edge, the join/resync worldState replay, and the roster-fill
 *  answer. Extracted from RoomProjectiles under the size ratchet - the
 *  edge shapes live here, the sim decides WHEN to emit them. */
import type { Vec3, ServerMessage } from './types.ts';
import { WORLD_MODEL, spawnPayload } from '../../shared/worldModel.ts';
import { encodeProjSpawn } from '../../shared/wire.ts';
import type { LiveProj, ProjHost } from './RoomProjectiles.ts';

/** Binary edge (~46B+shotId vs ~200B JSON) - the create/gone pair was
 *  ~44% of client egress at a full room. Owner wireId is how receivers
 *  resolve the shooter; an owner with no wireId yet (first-tick fire)
 *  or a host without the binary lane falls back to JSON. */
export function emitSpawnEdge(room: ProjHost, a: { id: string; ownerId: string; origin: Vec3; vel: Vec3; weaponType: number; shotId?: string; pellet?: number; lagS?: number; variant?: number }): void {
  const { id, ownerId, origin, vel, weaponType, shotId, pellet, lagS = 0, variant = 0 } = a;
  const bin = room.connections;
  const ownerWireId = room.wireIds?.get(ownerId);
  if (bin && ownerWireId !== undefined) {
    // Stamp the owner's post-tick bloom counter on claimed shots only:
    // the owner's client re-locks its predicted counter off this echo
    // (dropped/expired claims skew it permanently otherwise - the 35m
    // chaingun ghost-hit class). Bot/unclaimed shells have no client
    // prediction to correct, so they skip the 6 bytes.
    const bs = shotId === undefined ? undefined : room.players.getPlayer(ownerId)?.bloomSeq;
    bin.broadcastBinaryReliable(encodeProjSpawn({
      projId: Number(id.slice(3)), ownerWireId, weaponType, pellet,
      age: lagS, t: Date.now(),
      position: Object.assign({}, origin), velocity: vel, shotId,
      variant: variant || undefined,
      bloomSeq: bs,
    }));
    return;
  }
  room.broadcast(spawnPayload(WORLD_MODEL.projectile!, id, 'projectileId', {
    ownerId, position: Object.assign({}, origin), velocity: vel, weaponType, shotId, pellet, age: lagS || undefined, t: Date.now(), variant: variant || undefined,
  }) as ServerMessage);
}

/** One live shell's state as a fresh spawn edge - the join/resync
 *  replay and the roster-fill answer both rebuild a replica this way.
 *  shotId rides even for bots (pull falls back to the shell id): hit
 *  edges attribute by pull, so the replica/corpse exact-match only
 *  works when the spawn echo carries it too. shortcut: stuck shells
 *  echo as flying state - the gone edge snaps the blast to the wire
 *  contact at pop; carrying glue through the replay is the upgrade
 *  if mid-flight arc wrongness ever shows. */
function replaySpawnPayload(proj: LiveProj, t: number): ServerMessage {
  return spawnPayload(WORLD_MODEL.projectile!, proj.id, 'projectileId', {
    ownerId: proj.ownerId,
    position: { x: proj.p.pos.x, y: proj.p.pos.y, z: proj.p.pos.z },
    velocity: { x: proj.p.vel.x, y: proj.p.vel.y, z: proj.p.vel.z },
    weaponType: proj.weaponType,
    shotId: proj.pull,
    age: proj.p.age,
    t,
    variant: proj.variant,
  }) as ServerMessage;
}

/** Join/resync worldState replay: every live shell as a spawn edge.
 *  The client purges volatile fx on a rebase and nothing else reseeds
 *  in-flight shells - pickups/flags/deployables/balls all replay their
 *  rosters here, so without this every resync permanently blinded the
 *  client to everything already flying (the invisible-shell victimhit
 *  class: best=Infinity scans on shells that never replicated). */
export function projSpawnReplay(projs: Map<string, LiveProj>): ServerMessage[] {
  const t = Date.now();
  const out: ServerMessage[] = [];
  for (const proj of projs.values()) {
    out.push(replaySpawnPayload(proj, t));
  }
  return out;
}

/** Roster-fill answer: the client's heartbeat diff found roster shells
 *  it never replicated (spawn edge dropped in an unseated/hidden
 *  window, join mid-flight, cap drop) - re-emit their create edges
 *  targeted at that one seat. Dead/unknown ids just skip: the shell
 *  already popped (its gone edge is independently on the wire) or
 *  never existed. Cheap by construction: the requester names exact
 *  ids, so steady-state cost is zero. */
export function projResendSpawnTo(room: ProjHost, projs: Map<string, LiveProj>, playerId: string, ids: string[]): void {
  const bin = room.connections;
  const t = Date.now();
  for (const id of ids) {
    const proj = projs.get(id);
    if (!proj) {continue;}
    const ownerWireId = room.wireIds?.get(proj.ownerId);
    const n = proj.id.startsWith('sp-') ? Number(proj.id.slice(3)) : Number.NaN;
    if (bin?.sendBinToPlayerReliable && ownerWireId !== undefined && Number.isFinite(n)) {
      bin.sendBinToPlayerReliable(playerId, encodeProjSpawn({
        projId: n, ownerWireId, weaponType: proj.weaponType, pellet: undefined,
        age: proj.p.age, t,
        position: { x: proj.p.pos.x, y: proj.p.pos.y, z: proj.p.pos.z },
        velocity: { x: proj.p.vel.x, y: proj.p.vel.y, z: proj.p.vel.z },
        shotId: proj.pull,
        variant: proj.variant,
      }));
    } else {
      room.connections?.sendToPlayer?.(playerId, replaySpawnPayload(proj, t));
    }
  }
}
