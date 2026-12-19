/** Dev-restart seat handoff - the export/restore pair plus the blob
 *  shapes. Extracted from GameServer (size ceiling): GameServer keeps
 *  thin delegates that pass their privates in as explicit deps, so this
 *  module never reaches into the server object itself.
 *
 *  The blob rides the dev-watch parent in memory (no disk): seats,
 *  banked class/perk picks, pickups, player-planted deployables, and the
 *  roamed arena center - everything a mid-match room would lose on
 *  respawn that players would notice. */
import type { Room } from './Room.ts';
import type { TeamId } from '../../shared/teams.ts';
import type { DeployKind } from '../../shared/deployables.ts';
import type { PickupKind } from '../../shared/pickups.ts';
import { roomModsOf, type RoomMods } from '../../shared/protocol.ts';
import { simMs } from './simClock.ts';
import { logger } from './logger.ts';
import { arenaCenterOf, ringAtCenter, seedArenaMemory } from './arenaRoam.ts';

export interface RestoreSeat {
  id: string; name?: string; team?: TeamId; perk?: string; perk2?: string; armorClass?: string;
  skill?: string;
  pendingClass?: string; pendingPerk?: string; pendingPerk2?: string; pendingSkill?: string; pendingMelee?: string;
  pos: { x: number; y: number; z: number }; vel: { x: number; y: number; z: number };
  yaw?: number; pitch?: number; health?: number; isDead?: boolean; token: string;
}

export interface RestoreRoom extends RoomMods {
  name: string; mode?: string; map?: string; bots?: number; epoch?: number;
  players: RestoreSeat[];
  // The pickup field rides the handoff too: seats-only restores wiped it
  // server-side while clients kept the replicas - zombie-coin factory.
  pickups?: { id: number; pos: { x: number; y: number; z: number }; kind: PickupKind; val: number; vel: { x: number; y: number; z: number } }[];
  // Player-planted gear rides too - same zombie factory, one tier down.
  deployables?: { id: number; owner: string; kind: DeployKind; pos: { x: number; y: number; z: number }; hp: number; armor: number; team?: TeamId }[];
  // The roamed arena center rides too: seats restore mid-field where the
  // action was, so respawning into the authored center ring instead would
  // teleport the whole match between lives. Absent = authored layout.
  arenaCenter?: { x: number; z: number };
}

export interface RestoreState { v: 1; rooms: RestoreRoom[] }

/** Everything restore needs off the server, passed in explicitly - the
 *  delegate methods on GameServer can read the privates, this module
 *  never has to. */
export interface RestoreDeps {
  roomFor: (name: string, mode: string, map: string, bots: number | undefined, mods: RoomMods, epoch?: number) => Room | null;
  seatPlayer: (id: string, room: Room) => void;
  grace: (id: string, room: Room) => void;
}

/** Dev-restart seat snapshot - humans only, bots re-mint from spec.bots.
 *  Handed to the dev-watch parent (in-memory, no disk) so a respawned
 *  child can re-seat reconnecting clients where they were. */
export function exportRestoreState(rooms: Map<string, Room>): RestoreState {
  const out: RestoreRoom[] = [];
  for (const room of rooms.values()) {
    const players: RestoreSeat[] = [];
    for (const [id, p] of room.players.getAllPlayers()) {
      if (p.isBot) {continue;}
      const token = room.sessionTokens.get(id);
      if (!token) {continue;} // pre-seat or bot - nothing to reclaim with
      players.push({
        id, name: p.name, team: p.team, perk: p.perk, perk2: p.perk2, armorClass: p.armorClass,
        skill: p.skill,
        pendingClass: p.pendingClass, pendingPerk: p.pendingPerk, pendingPerk2: p.pendingPerk2, pendingSkill: p.pendingSkill, pendingMelee: p.pendingMelee,
        pos: Object.assign({}, p.position), vel: Object.assign({}, p.velocity),
        yaw: p.rotation.yaw, pitch: p.rotation.pitch,
        health: p.health, isDead: p.isDead, token,
      });
    }
    if (players.length > 0) {
      out.push({ name: room.name, mode: room.mode, map: room.mapSrc, bots: room.spec.bots, epoch: room.epoch,
        arenaCenter: arenaCenterOf(room),
        unlisted: room.mods.unlisted || undefined, noCreatures: room.mods.noCreatures || undefined,
        noBalls: room.mods.noBalls || undefined, instagib: room.mods.instagib || undefined,
        gungame: room.mods.gungame || undefined, igun: room.mods.igun || undefined, perkSlots: room.mods.perkSlots, players,
        pickups: room.pickups?.snapshot(),
        deployables: room.deployables?.snapshot() });
    }
  }
  return { v: 1, rooms: out };
}

/** Re-seat the exported snapshot: rebuild rooms, drop each human body
 *  back at its saved spot, park the session in grace - the client's
 *  normal reconnect then walks the existing reclaim path (token check,
 *  resumeSeq replay, respawn re-arm) untouched. */
export function restoreFromState(deps: RestoreDeps, raw: unknown): void {
  const s = raw as RestoreState | null;
  if (!s || s.v !== 1 || !Array.isArray(s.rooms)) {return;}
  let seated = 0;
  for (const rs of s.rooms) {seated += restoreRoom(deps, rs);}
  if (seated) {logger.info('Restart restore complete', { seats: seated });}
}

/** One room out of the restart blob - seats, pickups, deployables.
 *  Returns the seated count; a corrupt or unmintable room restores 0. */
function restoreRoom(deps: RestoreDeps, rs: RestoreRoom): number {
  if (!rs || typeof rs.name !== 'string' || !Array.isArray(rs.players)) {return 0;}
  const room = deps.roomFor(rs.name, rs.mode ?? '', rs.map ?? '', rs.bots,
    roomModsOf(rs as RoomMods), rs.epoch);
  if (!room) {return 0;}
  let seated = 0;
  for (const ps of rs.players) {
    if (ps && restoreSeat(deps, room, ps)) {seated += 1;}
  }
  restoreRoomField(room, rs);
  return seated;
}

/** The non-seat cargo of one restored room - pickups and player-planted
 *  gear ride the handoff so clients don't keep zombie replicas. */
function restoreRoomField(room: Room, rs: RestoreRoom): void {
  // Re-center the ring BEFORE anything else references spawn points: a
  // roamed room whose seats restore 400m out must not deal respawns
  // from the authored center ring. ringAtCenter re-applies roamSpec's
  // shape gates, so a spec that could never roam ignores the field.
  if (rs.arenaCenter && process.env.FPS_ARENA_ROAM && process.env.FPS_ARENA_ROAM !== '0') {
    const recentred = ringAtCenter(room.spec, rs.arenaCenter, room.rng);
    if (recentred) {
      room.applySpec(recentred as typeof room.spec);
      seedArenaMemory(room, rs.arenaCenter);
    }
  }
  if (rs.pickups?.length) {room.pickups?.restore(rs.pickups);}
  if (rs.deployables?.length) {room.deployables?.restore(rs.deployables);}
  logger.info('Restored seats across restart', { room: room.name, players: rs.players.length, pickups: rs.pickups?.length ?? 0, deploys: rs.deployables?.length ?? 0 });
}

/** Shape gate for one restart seat: a corrupt blob must not seed NaN
 *  bodies into a live room. */
function badSeat(ps: RestoreSeat): boolean {
  if (typeof ps.id !== 'string' || typeof ps.token !== 'string') {return true;}
  if (!ps.pos || !Number.isFinite(ps.pos.x) || !Number.isFinite(ps.pos.y) || !Number.isFinite(ps.pos.z)) {return true;}
  if (ps.vel && !(Number.isFinite(ps.vel.x) && Number.isFinite(ps.vel.y) && Number.isFinite(ps.vel.z))) {return true;}
  return ps.health !== undefined && !Number.isFinite(ps.health);
}

/** The banked class pick: forced-mode rooms (instagib/igun pin armor)
 *  wipe the bank; anything that isn't a real class name never banked. */
function bankedClass(mods: Room['mods'], pending: string | undefined): 'light' | 'medium' | 'heavy' | undefined {
  if (mods.instagib === true || mods.igun === true) {return undefined;}
  if (pending === 'light' || pending === 'medium' || pending === 'heavy') {return pending;}
  return undefined;
}

/** One seat out of the restart blob - false skips the seat. */
function restoreSeat(deps: RestoreDeps, room: Room, ps: RestoreSeat): boolean {
  if (badSeat(ps) || room.players.getPlayer(ps.id)) {return false;}
  let armor = ps.armorClass ?? 'medium';
  if (room.mods.instagib === true) {armor = 'light';}
  else if (room.mods.igun === true) {armor = 'medium';}
  const p = room.players.addPlayer(ps.id, ps.team, ps.perk ?? 'none', armor, false, ps.perk2 ?? 'none');
  p.position = Object.assign({}, ps.pos);
  p.velocity = Object.assign({}, ps.vel);
  p.rotation.yaw = ps.yaw ?? 0;
  p.rotation.pitch = ps.pitch ?? 0;
  p.lastValidPosition = Object.assign({}, ps.pos);
  if (typeof ps.health === 'number') {p.health = ps.health;}
  p.isDead = ps.isDead === true;
  p.pendingRespawn = p.isDead;
  p.name = ps.name;
  // Banked mid-match picks ride the blob - a restart must not eat the
  // classUpdate/perkUpdate the player was owed at next life.
  if (typeof ps.skill === 'string') {p.skill = ps.skill;}
  p.pendingClass = bankedClass(room.mods, ps.pendingClass);
  p.pendingPerk = ps.pendingPerk;
  p.pendingPerk2 = ps.pendingPerk2;
  p.pendingSkill = ps.pendingSkill;
  p.pendingMelee = ps.pendingMelee;
  // A mid-fight seat, not a fresh spawn - no protection bubble.
  p.protectedUntil = simMs(0);
  room.sessionTokens.set(ps.id, ps.token);
  deps.seatPlayer(ps.id, room);
  deps.grace(ps.id, room);
  room.messages.onPlayerDisconnected(ps.id);
  return true;
}
