// Client-side desync debugging: periodic state-hash comparison against the

// server, full snapshot diffs on mismatch, and window-scope debug functions

// (takeClientSnapshot / requestServerSnapshot / compareState / exportClientSnapshots).



import { Logger, type ChildLogger } from './Logger.js';

import { diagLines, fmt, stateHashDiag } from './diagDump.js';

import type * as THREE from 'three';

import { computeWireStateHash, replicaHash } from '../../../shared/stateHash.js';

import { WORLD_MODEL, kindFieldDiffs, type WorldKindDecl } from '../../../shared/worldModel.js';

import { Ball } from '../entities/balls.js';

import { StateSnapshot, type EntityState, type GameStateSnapshot } from './StateSnapshot.js';

import type { SnapshotPlayer } from '../../../shared/protocol.js';

import type { Player } from '../entities/Player.js';

import type { RemotePlayer } from '../entities/RemotePlayer.js';

import type { NetworkManager } from '../networking/NetworkManager.js';

import type { Projectile } from '../projectiles/Projectile.js';

import { seedReplicaState } from '../game/netMelee.js';

import { commitTarget } from '../../../shared/creatureSim.js';
import { STATUS } from '../../../shared/status.js';
import { SERVER_TICK_MS } from '../../../shared/wire.js';

// the diff fires before any health-bearing tick record lands. Track

// 100 - young until the first real echo arrives.

const healthSeen = new Set<string>();



export interface StateDebugContext {

  networkManager: NetworkManager;

  getPlayer(): Player;

  remotePlayers: Map<string, RemotePlayer> & { remove?(id: string): boolean };

  projectiles: Projectile[];

  getLastSentPos(): { x: number; y: number; z: number };

  /** False while the spawn veil means the local seat is not admitted to
   *  the shared world yet; server hash/snapshot omit it in the same window. */
  localAdmitted?: () => boolean;

  /** Server tick-ms of the newest divergent owner-vitals liveness claim. */
  localVitalsMs?: () => number | undefined;

  /** HUD death overlay/visibility - the local liveness heal mirrors the
   *  respawn edge's HUD writes. Optional: devTools ctx has no HUD. */
  hud?: { hide(): void; show(): void; setDeathOverlay(on: boolean): void };

  /** Match state - mode/team/scores/playback, for the diagnostics dump. */

  world?: { mode?: string; localTeam?: string; teamScores?: { alpha: number; bravo: number } | null; ffaScores?: Map<string, number>; matchEndsAt?: number | null; playbackMode?: boolean; flagStates?: Record<string, 'home' | 'carried' | 'dropped' | undefined>; flagMarkers?: Map<string, { carrier: string | null }>; netPickups?: Map<number, { kind: string }> };

  /** Offline bot referee - bot roster/teams for the diagnostics dump. */

  teamBots?: () => { bots: { playerId: string; team: string; isDead: boolean; position: { x: number; y: number; z: number }; botHp?: number }[]; teamOf: Map<string, string>; over: string | null; scores: { alpha: number; bravo: number }; ffaScores: Map<string, number> } | null;

  /** First-person viewmodel for the vm row in the diagnostics dump -
   *  group+mesh visibility answers "where's my gun" in one line. */

  viewModel?: { group: { visible: boolean }; activeWeapon: number; weapons: Map<number, { visible: boolean }> };

  /** Scene + view camera for the crosshair aim probe (what's under the reticle). */

  getScene?: () => THREE.Scene | null;

  getCamera?: () => THREE.Camera | null;

  /** Net-driven creature replicas (crawler/scarab/rakk/...) for the

   *  §4.7 fidelity hash - sim carries species/state/targetId. */

  netCreatures?: () => Iterable<{ netId: number; dead: boolean; uber: boolean; sim: { species: string; state: string; targetId: string | null; tx: number; ty: number; tz: number; tgtValid: boolean } | null }>;

  /** Wire-id → deployable pairs (remote spawns + own plants with a

   *  serverId) for the §4.7 deployable fidelity hash. */

  netDeployables?: () => Iterable<[number, { kind: string; owner?: string; team?: string; dead: boolean }]>;

  /** All live nugget objects (wire + local) for the nearme scan - the

   *  instanced pool mesh sits at origin so the mesh-walk can never see

   *  them; only a nugget-level scan answers "is that coin wire-backed". */

  getNuggets?: () => Iterable<{ pos: { x: number; y: number; z: number }; kind?: string; val?: number; serverOwned: boolean; collected: boolean; dead: boolean; atRest: boolean }>;

  logger: ChildLogger;

}



const SNAPSHOT_COOLDOWN_MS = 5000; // Don't request snapshots more often than every 5s

// Per-channel audit tolerances (shared/stateHash.ts FIELD_CHANNELS):

//   sim - position is async-snapshot comparison, 50m = obvious parking

//   echo - health lags by up to one ~2Hz echo interval during heals

const POSITION_TOLERANCE = 50;

const HEALTH_TOLERANCE = 2;



let pendingServerSnapshot: ((players: SnapshotPlayer[], timestamp: number) => void) | null = null;



// Alt+Q dump + battle log moved to diagDump.ts - noteKill re-exported

// here so the kill handlers' import site stays stable.

export { noteKill } from './diagDump.js';



/** One lane of the §4.7 fidelity check. Roster extraction and detail

 *  formatting stay per-kind (semantic payload); the compare → streak →

 *  report loop is shared so a fix lands on every lane at once - the

 *  five hand-copied loops used to drift a fix into one lane and let it

 *  re-bloom on the next. */

interface ReplicaLane {

  streak: number;

  /** id+field keys diffed on the previous check - perKey lanes only. */

  prevKeys: Set<string>;

}



function laneCheck(lane: ReplicaLane, logger: ChildLogger, a: {

  name: string;

  tick: number;

  serverHash: string;

  localHash: string;

  /** Everything past the hashes: roster ids + per-field diffs. */

  detail: string;

  /** Diff keys from kindFieldDiffs - perKey lanes escalate on repeats. */

  diffKeys?: Set<string> | null;

  /** Same-id+field persistence instead of streak - for lanes whose

   *  derived fields churn at integrator boundaries (balls). */

  perKey?: boolean;

  warnWhy: string;

  transientWhy: string;

}): boolean {

  if (a.localHash === a.serverHash) {

    lane.streak = 0;

    lane.prevKeys.clear();

    return false;

  }

lane.streak += 1;

  const detail = `server=${a.serverHash} client=${a.localHash} ${a.detail}`;

  let persistent = lane.streak >= 2;

  let persistDesc = `across ${lane.streak} checks`;

  if (a.perKey) {

    const stuck = a.diffKeys ? [...a.diffKeys].filter((k): boolean => lane.prevKeys.has(k)) : [];

    if (a.diffKeys) {lane.prevKeys = a.diffKeys;}

    persistent = stuck.length > 0 || (!a.diffKeys && lane.streak >= 2);

    persistDesc = stuck.length > 0 ? stuck.slice(0, 6).join(', ') : persistDesc;

  }

  if (persistent) {

    logger.warn(`[StateHash] ${a.name} DESYNC tick=${a.tick} ${detail} (persistent ${persistDesc} - ${a.warnWhy})`);

  } else {

    logger.debug(`[StateHash] ${a.name} mismatch tick=${a.tick} ${detail} (transient - ${a.transientWhy})`);

  }

  return persistent;

}



/** The per-lane shape a fidelity check declares (C4 pilot): local-map

 *  extraction stays per-kind - everything else (hash → mismatch-gated

 *  field diff → detail → laneCheck) runs through this one driver, so a

 *  compare/report fix lands on every lane instead of re-blooming per

 *  copy. Extra duty (creature's diff-heal) rides spec.onDiff - the
 *
 *  compare/report loop stays single. */

function runHashLane(lane: ReplicaLane, logger: ChildLogger, tick: number, serverHash: string, serverFields: readonly (readonly unknown[])[] | undefined, spec: {

  name: string;

  kind: WorldKindDecl;

  /** Local roster for the replica hash; null = lane has no source (skip). */

  extract: () => Map<number | string, Record<string, unknown>> | null;

  perKey?: boolean;

  /** perKey escalation key: 'fields' = same id+field repeats (ball);

   *  'values' = same id+field+value-pair repeats (creature - healthy

   *  state cycling revisits the field, never the pair). */

  perKeyFrom?: 'fields' | 'values';

  /** Detail-line override (flag reports states, not bare ids). */

  detail?: (local: Map<number | string, Record<string, unknown>>) => string;

  /** Extra duty on a field diff (creature heals stale replica labels) -

   *  runs only when the hash mismatched AND fields arrived. */

  onDiff?: (local: Map<number | string, Record<string, unknown>>, serverFields: readonly (readonly unknown[])[], d: { diffs: string[]; keys: Set<string> }) => void;

  warnWhy: string;

  transientWhy: string;

}): boolean {

  const local = spec.extract();

  if (!local) {return false;}

  const localHash = replicaHash(spec.kind, local);

  let detail = spec.detail ? spec.detail(local) : `ids=[${[...local.keys()].join(',')}]`;

  let diffKeys: Set<string> | null = null;

  if (localHash !== serverHash && serverFields) {

    // The hash alone can't say WHAT diverged - diff the server's per-id

    // fields so the warn names the entry: a server-only id is a missed

    // spawn edge, a client-only id a missed gone edge, a field diff an

    // asymmetry. Generated from the kind declaration, so emit and diff

    // can't drift apart.

    const d = kindFieldDiffs(spec.kind, local as Map<number, Record<string, unknown>>, serverFields);

    diffKeys = spec.perKeyFrom === 'values' ? new Set(d.diffs) : d.keys;

    if (d.diffs.length > 0) {detail += ` diff=${d.diffs.slice(0, 6).join(' ')}`;}

    spec.onDiff?.(local, serverFields, d);

  }

  return laneCheck(lane, logger, {

    name: spec.name, tick, serverHash, localHash, detail, diffKeys,

    perKey: spec.perKey, warnWhy: spec.warnWhy, transientWhy: spec.transientWhy,

  });

}



declare global {

  interface Window {

    takeClientSnapshot?: () => GameStateSnapshot;

    requestServerSnapshot?: () => void;

    exportClientSnapshots?: () => void;

    compareState?: () => void;

  }

}



function hashableEntry(

  rp: RemotePlayer | undefined,

  playerData: { position?: { x: number; y: number; z: number }; health?: number; isDead?: boolean; posAt?: number } | undefined,

): { x: number; y: number; z: number; health: number; isDead: boolean; posAt?: number } | null {

  const p = playerData?.position ?? rp?.position;

  if (!p) {return null;}

  return {

    x: p.x, y: p.y, z: p.z,

    health: playerData?.health ?? 100,

    isDead: playerData?.isDead ?? rp?.isDead ?? false,

    posAt: playerData?.posAt,

  };

}





/** Echo-channel grace events observed per player while building the map:

 *  dead flips and "health still fabricated" both re-arm the join window. */

function noteEchoRace(id: string, isDead: boolean, health: number | undefined, now: number): void {

  if (deadState.get(id) !== isDead) {

    deadState.set(id, isDead);

    firstSeenAt.set(id, now);

  }

  if (health === undefined && !healthSeen.has(id)) {

    firstSeenAt.set(id, now);

  } else if (health !== undefined) {

    healthSeen.add(id);

  }

}





function hashFresh(timestamp: number, tick: number, serverNow: number | undefined, lastTickSeq: number): boolean {
  const hashAgeMs = serverNow === undefined || !Number.isFinite(timestamp) ? undefined : serverNow - timestamp;
  const tickLag = lastTickSeq >= 0 ? lastTickSeq - tick : undefined;
  return (hashAgeMs === undefined || hashAgeMs <= 1000) && (tickLag === undefined || tickLag <= 20);
}

function causalContamination(events: readonly { type: string; serverMs?: number }[], vitalsMs: number | undefined, hashTickMs: number): { type: string; serverMs?: number } | undefined {
  const newer = events.find((e) => e.serverMs !== undefined && e.serverMs >= hashTickMs);
  const vitalsNewer = vitalsMs !== undefined && vitalsMs >= hashTickMs;
  if (newer === undefined && !vitalsNewer) {return undefined;}
  return vitalsNewer && (newer?.serverMs ?? -1) <= (vitalsMs ?? -1)
    ? { type: 'vitals', serverMs: vitalsMs }
    : newer;
}

function playerHashMismatchNote(ctx: StateDebugContext, networkManager: NetworkManager, allPlayers: Map<string, { isDead: boolean }>, tick: number): string {
  let deadRows = 0;
  for (const p of allPlayers.values()) {if (p.isDead) {deadRows += 1;}}
  return `t${tick} c${Math.round(networkManager.msSinceConnect() / 1000)}s n${allPlayers.size} dead${deadRows} adm${ctx.localAdmitted?.() === false ? 0 : 1}`;
}

// Build the player map the way the server hashes it: local player uses
// lastSentPos; remotes use raw NetworkManager data so unrendered players count.

function buildHashablePlayerMap(ctx: StateDebugContext): Map<string, { x: number; y: number; z: number; health: number; isDead: boolean }> {

  const allPlayers = new Map<string, { x: number; y: number; z: number; health: number; isDead: boolean }>();

  const lastSentPos = ctx.getLastSentPos();

  const player = ctx.getPlayer();



  // Cloak claims leave the globally comparable player-hash scope on both
  // ends: visibility is recipient-dependent, so there is no one correct
  // global position row to audit while the claim is up.
  if (ctx.localAdmitted?.() !== false && !player.isCloaked) {
    allPlayers.set(ctx.networkManager.getLocalPlayerId(), {

      x: lastSentPos.x,

      y: lastSentPos.y,

      z: lastSentPos.z,

      health: player.health,

      isDead: player.isDead,

    });
  }



  for (const [id, playerData] of ctx.networkManager.getPlayers()) {

    if (id === ctx.networkManager.getLocalPlayerId()) {continue;} // Skip local player
    if ((playerData?.status ?? 0) & STATUS.CLOAK) {continue;}

    const entry = hashableEntry(ctx.remotePlayers.get(id), playerData);

    // No data = don't hash a FABRICATED player - a phantom (0,0,0)/100hp

    // entry used to hide a genuinely missing replica behind a "server

    // also has them" false match. Omitting the id makes the roster

    // difference itself the signal; the audit reports it verbatim.

    if (entry) {

      allPlayers.set(id, entry);

      noteEchoRace(id, entry.isDead, playerData?.health, Date.now());

    }

  }

  return allPlayers;

}



// Join race: a fresh remote's first record defaults health to 100 while

// the server already hashes their real (regen/damage-mutated) value -

// first-seen wall time; ids younger than the window aren't diffed.

const firstSeenAt = new Map<string, number>();

const JOIN_GRACE_MS = 1500;

// Respawn is a second join race for the echo channel: a dead→alive flip

// restarts the health echo (server writes 300, client still holds the

// pre-death or fabricated value until the next record lands). And a

// player whose records never carried health yet hashes the fabricated

const deadState = new Map<string, boolean>();



function noteSeenIds(ids: Iterable<string>): void {

  const now = Date.now();

  const live = new Set(ids);

  for (const id of live) {

    if (!firstSeenAt.has(id)) {firstSeenAt.set(id, now);}

  }

  for (const id of firstSeenAt.keys()) {

    if (!live.has(id)) {firstSeenAt.delete(id); deadState.delete(id); healthSeen.delete(id);}

  }

}



function youngId(id: string): boolean {

  const t = firstSeenAt.get(id);

  return t !== undefined && Date.now() - t < JOIN_GRACE_MS;

}



function diffPlayerFields(

  id: string,

  cp: { x: number; y: number; z: number; health: number; isDead: boolean; posAt?: number },

  sp: { position: { x: number; y: number; z: number }; health: number; isDead: boolean },

  healthDriftIds: string[],

  deadDriftIds: string[],

  posDriftIds: string[],

): string[] {

  const diffs: string[] = [];

  const dx = Math.abs(cp.x - sp.position.x);

  const dy = Math.abs(cp.y - sp.position.y);

  const dz = Math.abs(cp.z - sp.position.z);

  if (Math.max(dx, dy, dz) > POSITION_TOLERANCE) {

    // Print BOTH positions, not just the delta - a frozen delta means one

    // end parked (spawn/teleport desync), and you can't tell which end is

    // stranded without the coordinates.

    diffs.push(`[sim] Player ${id} position delta=(${dx.toFixed(1)},${dy.toFixed(1)},${dz.toFixed(1)}) client=${fmt(cp)} server=${fmt(sp.position)}`);

    // Fresh-record desync counts toward the warn streak; a record stale
    // >1.5s against a fresh snapshot is wire starvation, not divergence.
    if (cp.posAt === undefined || Date.now() - cp.posAt < 1500) {posDriftIds.push(id);}

  }

  // echo channel: a live heal window is stale-low by up to an echo

  // interval (~2hp) when the snapshot lands - real desyncs are >=9hp.

  if (Math.abs(cp.health - sp.health) > HEALTH_TOLERANCE) {

    diffs.push(`[echo] Player ${id} health: client=${cp.health} server=${sp.health}`);

    healthDriftIds.push(id);

  }

  if (cp.isDead !== sp.isDead) {

    diffs.push(`[edge] Player ${id} isDead: client=${cp.isDead} server=${sp.isDead}`);

    deadDriftIds.push(id);

  }

  return diffs;

}





// Diff client-side player state against a server snapshot; returns significant diffs.

function diffServerSnapshot(

  serverPlayers: SnapshotPlayer[],

  clientPlayers: Map<string, { x: number; y: number; z: number; health: number; isDead: boolean }>,

): { diffs: string[]; healthDriftIds: string[]; deadDriftIds: string[]; memberDriftIds: string[]; posDriftIds: string[] } {

  const serverMap = new Map<string, SnapshotPlayer>();

  for (const p of serverPlayers) {

    serverMap.set(p.id, p);

  }



  const diffs: string[] = [];

  const allIds = new Set([...serverMap.keys(), ...clientPlayers.keys()]);

  const healthDriftIds: string[] = [];

  const deadDriftIds: string[] = [];

  const memberDriftIds: string[] = [];

  const posDriftIds: string[] = [];



  for (const id of allIds) {

    const cp = clientPlayers.get(id);

    const sp = serverMap.get(id);



    if (!cp || !sp) {

      if (cp !== sp) {

        diffs.push(`Player ${id} on ${cp ? 'client but not server' : 'server but not client'}`);

        memberDriftIds.push(id);

      }

      continue;

    }

    // A just-joined remote diffs its default record against a mutated
    // server state - the join race, not desync.
    if (youngId(id)) {continue;}



    diffs.push(...diffPlayerFields(id, cp, sp, healthDriftIds, deadDriftIds, posDriftIds));

  }

  return { diffs, healthDriftIds, deadDriftIds, memberDriftIds, posDriftIds };

}



/** Health is an echo field under combat - a remote taking hits mutates

 *  faster than the ~2Hz echo interval, so in-flight deltas read as

 *  "desync" on every snapshot while none is. Lag self-resolves; a

 *  dropped event never does (the diff pass adopts server hp, so a real

 *  loss keeps diverging next check). Persistence - same id divergent on

 *  consecutive detailed checks - is the desync signal; a lone sighting

 *  is in-flight traffic, logged at debug. */

const healthDriftStreak = new Map<string, number>();

const deadDriftStreak = new Map<string, number>();

const memberDriftStreak = new Map<string, number>();

const posDriftStreak = new Map<string, number>();

const DRIFT_STREAK_WARN = 2;



// Same streak rule for any echo-flavored field: persistence (same id on

// consecutive detailed checks) is the desync signal; a lone sighting is

// in-flight traffic or a heal the same snapshot already applied.

function noteDrift(streaks: Map<string, number>, driftIds: string[]): { persistentIds: Set<string>; transientCount: number } {

  const drifting = new Set(driftIds);

  const persistentIds = new Set<string>();

  for (const id of driftIds) {

    const streak = (streaks.get(id) ?? 0) + 1;

    streaks.set(id, streak);

    if (streak >= DRIFT_STREAK_WARN) {persistentIds.add(id);}

  }

  for (const id of streaks.keys()) {

    if (!drifting.has(id)) {streaks.delete(id);}

  }

  return { persistentIds, transientCount: drifting.size - persistentIds.size };

}



function logDiffList(logger: ChildLogger, label: string, noneMessage: string, diffs: string[]): void {

  if (diffs.length === 0) {

    logger.info(noneMessage);

    return;

  }

  logger.warn(`${label} (${diffs.length}):`);

  for (const diff of diffs) {

    logger.warn(`  ${diff}`);

  }

}



// Build a server StateSnapshot from raw player data, compare with the client

// snapshot, and log the full report (hashes, diffs, per-player detail table).

function reportStateComparison(

  logger: ChildLogger,

  clientSnapshot: ReturnType<typeof StateSnapshot.create>,

  serverPlayers: SnapshotPlayer[],

): { hashMatch: boolean; playerDifferences: string[]; projectileDifferences: string[]; } {

  const serverPlayerMap = new Map<string, Omit<EntityState, 'id'>>();

  for (const p of serverPlayers) {

    serverPlayerMap.set(p.id, {

      position: p.position,

      velocity: p.velocity,

      health: p.health,

      isDead: p.isDead,

      rotation: p.rotation,

    });

  }



  const serverSnapshot = StateSnapshot.create(serverPlayerMap, [], 'server');

  StateSnapshot.save(serverSnapshot);



  const result = StateSnapshot.compare(clientSnapshot, serverSnapshot);



  logger.info('=== STATE COMPARISON ===');

  logger.info(`Hash match: ${result.hashMatch}`);

  logger.info(`Client hash: ${clientSnapshot.hash}`);

  logger.info(`Server hash: ${serverSnapshot.hash}`);



  logDiffList(logger, 'Player differences', 'No player differences found', result.playerDifferences);

  logDiffList(logger, 'Projectile differences', 'No projectile differences found', result.projectileDifferences);



  // Log per-player detail table

  logger.info('=== PLAYER DETAIL ===');

  const allIds = new Set([...serverPlayerMap.keys(), ...clientSnapshot.players.keys()]);

  for (const id of allIds) {

    const cp = clientSnapshot.players.get(id);

    const sp = serverPlayerMap.get(id);

    if (!cp || !sp) {

      logger.info(`  ${id}: ${cp ? 'client only' : 'server only'}`);

      continue;

    }

    const dx = (cp.position.x - sp.position.x).toFixed(2);

    const dy = (cp.position.y - sp.position.y).toFixed(2);

    const dz = (cp.position.z - sp.position.z).toFixed(2);

    const healthMatch = cp.health === sp.health ? 'OK' : `client=${cp.health} server=${sp.health}`;

    const deadMatch = cp.isDead === sp.isDead ? 'OK' : `client=${cp.isDead} server=${sp.isDead}`;

    const posMatch = (dx === '0.00' && dy === '0.00' && dz === '0.00') ? 'OK' : `delta=(${dx},${dy},${dz})`;

    logger.info(`  ${id}: pos=${posMatch} health=${healthMatch} dead=${deadMatch}`);

  }



  return result;

}



function exposeDebugWindowFunctions(ctx: StateDebugContext): void {

  if (typeof window === 'undefined') {return;}

  const { networkManager, logger } = ctx;



  window.takeClientSnapshot = (): GameStateSnapshot => {

    const playerMap = new Map<string, Omit<EntityState, 'id'>>();

    const player = ctx.getPlayer();

    playerMap.set('local', {

      position: { x: player.pos.x, y: player.pos.y, z: player.pos.z },

      velocity: { x: player.vel.x, y: player.vel.y, z: player.vel.z },

      health: player.health,

      isDead: player.isDead,

      rotation: { yaw: player.yaw, pitch: player.pitch }

    });



    for (const [id, rp] of ctx.remotePlayers) {

      // Health lives in NetworkManager's player map, not on the render

      // replica - hashing a hardcoded 100 made every compareState report

      // show remote health as fiction.

      const data = ctx.networkManager.getPlayers().get(id);

      playerMap.set(id, {

        position: { x: rp.position.x, y: rp.position.y, z: rp.position.z },

        velocity: { x: 0, y: 0, z: 0 },

        health: data?.health ?? 100,

        isDead: rp.isDead || false,

        rotation: { yaw: rp.rotation.yaw, pitch: rp.rotation.pitch }

      });

    }



    const snapshot = StateSnapshot.create(playerMap, ctx.projectiles.map(p => ({

      id: p.serverProjectileId ?? `demo-${p.demoProjectileId}`,

      ownerId: p.isRemote ? 'remote' : ctx.networkManager.getLocalPlayerId(),

      position: { x: p.pos.x, y: p.pos.y, z: p.pos.z },

      velocity: { x: p.vel.x, y: p.vel.y, z: p.vel.z },

    })), 'client');

    StateSnapshot.save(snapshot);

    logger.info('Client snapshot taken');

    return snapshot;

  };



  window.requestServerSnapshot = (): void => {

    if (networkManager.isConnected()) {

      networkManager.sendSnapshotRequest();

      logger.info('Requested server snapshot');

    } else {

      logger.warn('Not connected - cannot request server snapshot');

    }

  };



  window.exportClientSnapshots = (): void => {

    StateSnapshot.exportSnapshots();

  };



  window.compareState = (): void => {

    if (!networkManager.isConnected()) {

      logger.warn('Not connected');

      return;

    }



    const clientSnapshot = window.takeClientSnapshot!();

    logger.info('Client snapshot hash:', clientSnapshot.hash);



    pendingServerSnapshot = (serverPlayers: SnapshotPlayer[], _timestamp: number): { hashMatch: boolean; playerDifferences: string[]; projectileDifferences: string[]; } =>

      reportStateComparison(logger, clientSnapshot, serverPlayers);



    networkManager.sendSnapshotRequest();

    logger.info('CompareState: requested server snapshot, waiting for response...');

  };



  logger.info('Client snapshot functions available: takeClientSnapshot(), requestServerSnapshot(), compareState(), exportClientSnapshots()');

}





// Wire the onSnapshot/onStateHash handlers and expose window debug functions.

// Call once after networkManager exists (post-init).

/** Alt+Q header registration - runs on every host (the dump is the
 *  bug-report surface, not a dev hook); wireStateDebug calls it too. */
export function wireDiagHeader(ctx: StateDebugContext): void {
  Logger.setDiagnostics((verbose: boolean): string[] => diagLines(ctx, verbose));
}

/** The fidelity-lane spec table (C4): one declaration per kind -
 *  {kind, extract, perKey, warnWhy, transientWhy} plus optional
 *  detail/perKeyFrom/onDiff hooks. Adding a kind is one spec factory,
 *  not a new compare loop. */

type LaneSpec = {

  name: string;

  kind: WorldKindDecl;

  extract: () => Map<number | string, Record<string, unknown>> | null;

  perKey?: boolean;

  /** perKey escalation key: 'fields' = same id+field repeats (ball);
   *  'values' = same id+field+value-pair repeats (creature - healthy
   *  state cycling revisits the field, never the pair). */
  perKeyFrom?: 'fields' | 'values';

  /** Detail-line override (flag reports states, not bare ids). */
  detail?: (local: Map<number | string, Record<string, unknown>>) => string;

  /** Extra duty on a field diff (creature heals stale replica labels) -
   *  runs only when the hash mismatched AND fields arrived. */
  onDiff?: (local: Map<number | string, Record<string, unknown>>, serverFields: readonly (readonly unknown[])[], d: { diffs: string[]; keys: Set<string> }) => void;

  warnWhy: string;

  transientWhy: string;

};

function flagSpec(ctx: StateDebugContext): LaneSpec {
  return {

    name: 'FLAG',

    kind: WORLD_MODEL.flag!,

    extract: (): Map<string, Record<string, unknown>> | null => {

      if (!ctx.world) {return null;}

      const local = new Map<string, Record<string, unknown>>();

      for (const [team, state] of Object.entries(ctx.world.flagStates ?? {})) {

        if (state) {local.set(team, { state, carrier: ctx.world.flagMarkers?.get(team)?.carrier ?? null });}

      }

      return local;

    },

    detail: (local): string => `states=${JSON.stringify(Object.fromEntries([...local].map(([t, f]): [string, string] => [String(t), `${f.state}:${f.carrier ?? '-'}`])))}`,

    warnWhy: 'a flagUpdate edge never landed',

    transientWhy: 'flagUpdate in flight',

  };
}

type PickupHashNug = { atRest: boolean; vel?: { x: number; y: number; z: number }; pos: { x: number; y: number; z: number }; serverRest(pos: { x: number; y: number; z: number }): void };

function pickupSpec(ctx: StateDebugContext): LaneSpec {
  return {

    name: 'PICKUP',

    kind: WORLD_MODEL.pickup!,

    extract: (): Map<number, Record<string, unknown>> | null => {

      if (!ctx.world) {return null;}

      const local = new Map<number, Record<string, unknown>>();

      // Rest-spot truth rides the hash beside kind: a settled nugget's
      // pos IS the wire truth (serverRest snaps divergence), a tumbling
      // or parked one reads null - in-flight, matching the server's
      // vel-nonzero nulling so mirror-sim noise can't phantom.
      for (const [id, p] of ctx.world.netPickups ?? []) {
        const nug = (p as { nugget?: { atRest: boolean; vel?: { x: number; y: number; z: number }; pos: { x: number; y: number; z: number } } }).nugget;
        // Hash fields stay exactly kind+pos - __nug rides the row as
        // debug payload; replicaHash hashes declared fields only.
        local.set(id, { kind: p.kind, pos: nug?.atRest === true ? nug.pos : null, __nug: nug });
      }
      for (const [id, p] of (ctx.world as { netPickupsParked?: Map<number, { kind: string }> }).netPickupsParked ?? []) {if (!local.has(id)) {local.set(id, { kind: p.kind, pos: null });}}

      return local;

    },

    perKey: true,

    perKeyFrom: 'values',

    // Hash truth is itself the last-line heal: a nonnull server pos means
    // the authority considers the nugget settled, so a missed settle edge
    // must converge here instead of warning forever. Null means tumbling;
    // two latency-offset mirror sims must not snap mid-flight.
    onDiff: (local, fields, d): void => {
      for (const row of fields) {
        const id = row[0] as number;
        const pos = row[2] as { x: number; y: number; z: number } | null;
        if (!pos || !d.keys.has(`${id}:pos`)) {continue;}
        const nug = (local.get(id) as { __nug?: PickupHashNug } | undefined)?.__nug;
        nug?.serverRest(pos);
      }
    },

    // Persistent pickup desyncs never converged for minutes with no
    // evidence of WHY (the hash sees pos/null, not the physics under
    // it). The warn now carries each stuck id's client-side truth:
    // settle state, vel magnitude, rest pos - the next paste convicts
    // the case (mirror never settles vs rest divergence vs ghost id)
    // instead of another static-analysis round.
    detail: (local): string => {
      const rows: string[] = [];
      for (const [id, v] of [...local.entries()].slice(0, 6)) {
        const nug = (v as { __nug?: { atRest: boolean; vel?: { x: number; y: number; z: number }; pos: { x: number; y: number; z: number } } }).__nug;
        if (!nug) {rows.push(`${id}:nonug`); continue;}
        const vm = nug.vel ? Math.round(((nug.vel.x ** 2 + nug.vel.y ** 2 + nug.vel.z ** 2) ** 0.5) * 100) / 100 : -1;
        rows.push(`${id}:${nug.atRest ? 'rest' : 'move'} v${vm} @${Math.round(nug.pos.x * 2) / 2},${Math.round(nug.pos.y * 2) / 2},${Math.round(nug.pos.z * 2) / 2}`);
      }
      return `ids=[${[...local.keys()].join(',')}] ${rows.join(' ')}`;
    },

    warnWhy: 'a pickupSpawn/pickupGone edge never landed',

    transientWhy: 'spawn/collect edge in flight',

  };
}

function deploySpec(ctx: StateDebugContext): LaneSpec {
  return {

    name: 'DEPLOY',

    kind: WORLD_MODEL.deploy!,

    extract: (): Map<number, Record<string, unknown>> | null => {

      if (!ctx.netDeployables) {return null;}

      const local = new Map<number, Record<string, unknown>>();

      for (const [id, d] of ctx.netDeployables()) {

        // Hash inputs must mirror the server's semantics exactly - it
        // feeds raw fields with '' for missing, never fabricated values:
        // a teamless base asset hashed localTeam client-side vs ''
        // server-side is a permanent false desync (the soak's ids=[2]).
        if (!d.dead) {local.set(id, { kind: d.kind, owner: d.owner ?? '', team: d.team ?? '' });}

      }

      return local;

    },

    warnWhy: 'a deploySpawn/deployGone edge never landed',

    transientWhy: 'spawn/gone edge in flight',

  };
}

function creatureSpec(ctx: StateDebugContext): LaneSpec {

  // The heal needs the live replica objects, not just hash rows -
  // extract captures them per call and onDiff walks the same list.
  const creatureById = new Map<number, { sim: { state: string; targetId: string | null; tx: number; ty: number; tz: number; tgtValid: boolean } | null }>();

  return {

    name: 'CREATURE',

    kind: WORLD_MODEL.creature!,

    extract: (): Map<number, Record<string, unknown>> | null => {

      if (!ctx.netCreatures) {return null;}

      const local = new Map<number, Record<string, unknown>>();

      creatureById.clear();

      for (const c of ctx.netCreatures()) {

        if (c.netId && !c.dead && c.sim) {

          local.set(c.netId, { species: c.sim.species, state: c.sim.state, uber: c.uber, targetId: c.sim.targetId });

          creatureById.set(c.netId, c);

        }

      }

      return local;

    },

    // Creature labels cycle every ~1-2s (aim->charge->blink, orbit->dive
    // ->climb), so snapshot checks legitimately catch mid-transition
    // states - a fleet streak is phase noise, not a strand. perKey
    // warns only when the same id+field+values repeat (the diff key
    // includes the value pair, so healthy cycling stays quiet).
    perKey: true,

    perKeyFrom: 'values',

    onDiff: (_local, fields): void => {

      // Heal field-level drift the way the snapshot heals player
      // liveness: a lost crawlEvt leaves sim.state/targetId stale
      // forever (the audit just re-warns). Edges stay the primary
      // writer - this only corrects ones that never landed.
      // Species is constructor-fixed; a mismatch there stays a warn.
      for (const [id, , state, , targetId] of fields as [number, string, string, boolean, string | null][]) {

        const c = creatureById.get(id);

        if (c?.sim && (c.sim.state !== state || (c.sim.targetId ?? null) !== (targetId ?? null))) {

          seedReplicaState(c.sim, state);

          // Healing the label alone left the replica's committed aim
          // point stale - stepTotemAim keeps relocating off it, so the
          // replica re-blinks on its own clock and the same diff
          // re-warns forever. Clearing the commit idles it until a
          // real edge re-commits a target.
          commitTarget(c.sim, targetId ?? null, null);

        }

      }

    },

    warnWhy: 'stranded or stale replica',

    transientWhy: 'lifecycle edge in flight',

  };
}

function ballSpec(): LaneSpec {
  return {

    name: 'BALL',

    kind: WORLD_MODEL.ball!,

    extract: (): Map<number, Record<string, unknown>> => {

      const localBalls = new Map<number, Record<string, unknown>>();

      for (const b of Ball.live) {

        // Committed wire regime (last applied segment), NOT live replay
        // state - b.enraged is re-derived by our own integrator each tick
        // and can never match the authority's derivation tick-for-tick.
        if (b.netDriven && !b.dead && b.netId) {localBalls.set(b.netId, { variant: b.variant, enraged: b.netS.netEnraged, targetId: b.netS.netTargetId });}

      }

      return localBalls;

    },

    perKey: true,

    warnWhy: 'stranded or stale replica',

    transientWhy: 'lifecycle edge or derived-flag boundary in flight',

  };
}

type LaneCheck = (tick: number, serverHash: string, serverFields?: readonly (readonly unknown[])[]) => boolean;

function mkLane(logger: ChildLogger, spec: LaneSpec): LaneCheck {
  const lane: ReplicaLane = { streak: 0, prevKeys: new Set() };
  return (tick, serverHash, serverFields): boolean => runHashLane(lane, logger, tick, serverHash, serverFields, spec);
}

function wireReplicaLanes(ctx: StateDebugContext, logger: ChildLogger): {
  checkObjectLanes: (tick: number, replica: Record<string, { hash: string; fields?: unknown[][] } | undefined> | undefined) => boolean;
} {

  const lanes = {

    flag: mkLane(logger, flagSpec(ctx)),

    pickup: mkLane(logger, pickupSpec(ctx)),

    deploy: mkLane(logger, deploySpec(ctx)),

    creature: mkLane(logger, creatureSpec(ctx)),

    ball: mkLane(logger, ballSpec()),

  };

  /** Unpack the replica lane payload once and run every lane - declared
   *  field order, so each tuple is cast at the lane it belongs to.
   *  Returns whether any lane wants a roster replay (heal). */
  const checkObjectLanes = (tick: number, replica: Record<string, { hash: string; fields?: unknown[][] } | undefined> | undefined): boolean => {

    const wantsHeal = [

      replica?.flag && lanes.flag(tick, replica.flag.hash),

      replica?.pickup && lanes.pickup(tick, replica.pickup.hash, replica.pickup.fields as [number, string, string][] | undefined),

      replica?.deploy && lanes.deploy(tick, replica.deploy.hash, replica.deploy.fields as [number, string, string, string][] | undefined),

      replica?.creature && lanes.creature(tick, replica.creature.hash, replica.creature.fields as [number, string, string, boolean, string | null][] | undefined),

      replica?.ball && lanes.ball(tick, replica.ball.hash, replica.ball.fields as [number, number, boolean, string | null][] | undefined),

    ];

    return wantsHeal.some(Boolean);

  };

  return { checkObjectLanes };

}


/** Streak-gate the raw snapshot diff list: transient health echoes,
 *  liveness flips, membership gaps and fast-mover position deltas racing
 *  in-flight events are expected - only ids that repeat across checks
 *  count as real desync. */
function significantSnapshotDiffs(
  diffs: string[],
  healthDriftIds: string[],
  deadDriftIds: string[],
  memberDriftIds: string[],
  posDriftIds: string[],
): { significantDiffs: string[]; transientCount: number; transientDeadCount: number } {
  const { persistentIds, transientCount } = noteDrift(healthDriftStreak, healthDriftIds);

  const { persistentIds: persistentDeadIds, transientCount: transientDeadCount } = noteDrift(deadDriftStreak, deadDriftIds);

  const { persistentIds: persistentMemberIds } = noteDrift(memberDriftStreak, memberDriftIds);

  const { persistentIds: persistentPosIds } = noteDrift(posDriftStreak, posDriftIds);

  // Transient health sightings stay out of the warn - a first-seen

  // [echo] diff is expected while combat is in flight. An [edge]

  // isDead sighting is usually the liveness heal itself firing (the

  // same snapshot that flags it also flips it back) - only a flip

  // that persists across checks is real desync. Membership gaps are

  // the same shape: a join/leave edge racing the roster heals via

  // upsert/remoteDelete in this very pass.

  const significantDiffs = diffs.filter((d): boolean => {

    const h = /^\[echo\] Player (\S+) health/.exec(d);

    if (h) {return persistentIds.has(h[1]!);}

    const e = /^\[edge\] Player (\S+) isDead/.exec(d);

    if (e) {return persistentDeadIds.has(e[1]!);}

    const m = /^Player (\S+) on (?:server but not client|client but not server)/.exec(d);

    // Spawn admission is a timed edge too: server hash scope flips at
    // release while client scope flips on the vitals echo, so young roster
    // gaps are reorder/staleness noise even when a streak counter sees the
    // same transition twice. The heal below still runs; persistence after
    // the join window is what earns a warning.
    if (m) {return !youngId(m[1]!) && persistentMemberIds.has(m[1]!);}

    // [sim] position diffs get the same streak gate - a fast mover
    // on a tier-delayed record legitimately exceeds 50m for one
    // check; only a delta that survives consecutive snapshots is
    // a stranded replica. The snapshot heal above still runs.
    const s = /^\[sim\] Player (\S+) position/.exec(d);

    if (s) {return persistentPosIds.has(s[1]!);}

    return true;

  });

  return { significantDiffs, transientCount, transientDeadCount };

}


/** Local-net context attached to desync/snap rows. The raw position delta
 *  alone could not separate a dead uplink, a hidden-tab freeze, packet loss,
 *  or a genuinely diverged sim; these fields make the next dump causal
 *  without needing the reader to correlate five distant log lines. */
function localNetObservability(networkManager: NetworkManager, player: Player, admitted?: boolean, admissionYoung?: boolean): Record<string, unknown> {
  const now = Date.now();
  return {
    tier: networkManager.getTransportTier(),
    pingMs: Math.round(networkManager.getPing()),
    srvPingMs: networkManager.serverPingMs === null ? null : Math.round(networkManager.serverPingMs),
    lossPct: Number(networkManager.getPacketLoss().toFixed(1)),
    jitterMs: Number(networkManager.getJitter().toFixed(1)),
    posSendAgeMs: networkManager.lastPositionSendTime === 0 ? null : now - networkManager.lastPositionSendTime,
    hpEventAgeMs: networkManager.lastHealthEventAt === 0 ? null : now - networkManager.lastHealthEventAt,
    hidden: typeof document === 'undefined' ? undefined : document.hidden,
    admitted,
    admissionYoung,
    dead: player.isDead,
    speed: player.vel ? Number(Math.hypot(player.vel.x, player.vel.y, player.vel.z).toFixed(1)) : undefined,
  };
}

/** Local-player snapshot heal: health converges on server truth unless a
 *  fresh event wrote it (tick-stale hashes must not resurrect old hp);
 *  position stays correction-owned except a >30m delta on a dead send
 *  channel, which no correction can ever reach. */
function healLocalFromSnapshot(sp: SnapshotPlayer, ctx: StateDebugContext, networkManager: NetworkManager, logger: ChildLogger): void {
  const player = ctx.getPlayer();



  // The hash snapshot is a tick-interval stale - applying it
  // over an event-driven write (playerHit/yourHealth <1s ago)
  // resurrects the older hp, then the next echo 'drops' it
  // back and warns. Fresh events win for DOWNWARD patches; an
  // upward patch is a missed heal/hit echo and the freshness
  // gate starved it exactly when combat events stream (the
  // persistent 75-vs-125 desync class).
  const hashHealthFresh = Date.now() - networkManager.lastHealthEventAt < 1000;
  if (!player.isDead && Number.isFinite(sp.health)
      && (sp.health > player.health + 0.5
          || (!hashHealthFresh && player.health - sp.health > 0.5))) {player.health = sp.health;}
  // Position is correction-owned - corrections answer position
  // claims, but a hidden/idle client sends none (still-throttle
  // floor is 4Hz; >10s silent means the channel is dead and no
  // correction can ever fire). A >30m delta with dead sends is
  // unhealable any other way: snap like a late respawn edge.
  // lastSentPos is the hashed value (player.pos mirrors it per
  // tick) - reading it here diffs the same coordinate the
  // mismatch was raised on.
  const sentPos = ctx.getLastSentPos();
  if (Number.isFinite(sp.position.x + sp.position.y + sp.position.z)) {
    const dist = Math.hypot(sentPos.x - sp.position.x, sentPos.y - sp.position.y, sentPos.z - sp.position.z);
    if (dist > 30 && Date.now() - networkManager.lastPositionSendTime > 10_000 && player.pos) {
      player.pos.set(sp.position.x, sp.position.y, sp.position.z);
      player.syncMovement();
      player.markTeleport();
      const hiddenTab = typeof document !== 'undefined' && document.hidden;
      const snapLog = hiddenTab ? logger.info.bind(logger) : logger.warn.bind(logger);
      snapLog('[StateHash] local pos snapped to server truth', { dist: Math.round(dist), at: sp.position, net: localNetObservability(networkManager, player) });
    }
  }

  healLocalLiveness(sp, ctx, networkManager, logger);

}

/** Liveness convergence: kill/respawn are one-shot edges - a loss or
 *  mis-order across a reconnect flap leaves the local seat diverged
 *  FOREVER (the remote roster has always had this flip heal; the local
 *  seat is exactly where the desync spam convicted it). Server owns
 *  liveness absolutely. */
// Freshness-gate starvation escalation: the gate exists for reconnect-
// flap reordering, but a diverged seat attracts fire - every hit on the
// locally-dead body re-stamps lastHealthEventAt, so the 1.5s window can
// never open while bots shoot the invisible standing corpse (the 30s
// no-respawn deadlock of 2026-12-14: isDead desync persisted across 3+
// probes with playerHit-on-dead-local rows interleaved). The divergence
// generates the traffic that suppresses its own heal. One suppression is
// the reorder grace; the NEXT probe in the same diverged state heals
// regardless of freshness.
let reviveSuppressedStreak = 0;

function healLocalLiveness(sp: SnapshotPlayer, ctx: StateDebugContext, networkManager: NetworkManager, logger: ChildLogger): void {
  const player = ctx.getPlayer();
  if (player.isDead === sp.isDead) {reviveSuppressedStreak = 0; return;}
  if (sp.isDead) {
    // A missed kill edge must not leave the seat visibly alive -
    // mirror the death edge's latch.
    player.isDead = true;
    player.deadConfirmedByWire = true; // the snapshot IS wire truth - hits on this corpse must not un-die it
    player.health = 0;
    ctx.hud?.hide();
    ctx.hud?.setDeathOverlay(true);
    logger.warn('[StateHash] local liveness healed: dead (server truth, kill edge lost)');
    return;
  }
  if (Date.now() - networkManager.lastHealthEventAt <= 1500) {
    reviveSuppressedStreak += 1;
    if (reviveSuppressedStreak < 2) {return;}
    logger.warn('[StateHash] revive force-healed: freshness gate starved by hits on the diverged body', { streak: reviveSuppressedStreak });
  }
  // Revive mirrors the respawn edge - including the corpse->spawn
  // reseat, since server truth has the body at the respawn point.
  // Freshness gate: a kill/respawn edge inside 1.5s means lanes may
  // still be reordering around the flap - the edge wins this cycle
  // and the next probe converges whatever settles.
  player.resetLifeState();
  player.health = Number.isFinite(sp.health) ? sp.health : player.health;
  if (Number.isFinite(sp.position.x + sp.position.y + sp.position.z) && player.pos) {
    player.pos.set(sp.position.x, sp.position.y, sp.position.z);
    player.syncMovement();
    player.markTeleport();
  }
  ctx.hud?.show();
  ctx.hud?.setDeathOverlay(false);
  logger.warn('[StateHash] local liveness healed: revived (server truth, respawn edge lost)');
}


/** Remote-roster snapshot heal: mint missing members, converge health
 *  and liveness flags that lost their events. */
function healRemoteFromSnapshot(sp: SnapshotPlayer, cp: { health: number; isDead: boolean } | undefined, ctx: StateDebugContext, networkManager: NetworkManager): void {
  // Missing-member heal - a join edge lost before we ever saw the

  // player leaves them hashing "server but not client" forever:

  // nothing else mints the roster record. Seed it from snapshot

  // truth; the first-seen-update path spawns the entity when the

  // next live record lands (dead members stay unspawned by design).

  if (!cp && Number.isFinite(sp.position.x + sp.position.y + sp.position.z + sp.health)) {

    networkManager.upsertRemotePlayer(sp.id, {

      position: sp.position,

      health: sp.health,

      isDead: sp.isDead,

    });

  }

  if (cp && Number.isFinite(sp.health) && Math.abs(cp.health - sp.health) > 0.5) {networkManager.healRemoteHealth(sp.id, sp.health);}

  // Liveness heal - kill/respawn events muted by a resync gap or

  // dropped elsewhere leave isDead divergent forever (health heals

  // above, the flag itself never did). Server owns liveness; mirror

  // the flip into the entity so visuals follow the roster.

  if (cp && cp.isDead !== sp.isDead) {

    const flip = networkManager.healRemoteLife(sp.id, sp.isDead, sp.health, sp.position);

    const rp = ctx.remotePlayers.get(sp.id);

    if (flip === 'revived') {rp?.respawn(sp.position);}

    else if (flip === 'killed') {rp?.playDeath();}

  }

}


/** Snapshot heal: health, liveness and membership all converge on server
 *  truth. Runs on ANY diff - a filtered transient still needs this pass
 *  to close or it keeps diverging until another diff happens to trigger. */
function healSnapshotDivergence(
  serverPlayers: SnapshotPlayer[],
  clientPlayers: Map<string, { x: number; y: number; z: number; health: number; isDead: boolean }>,
  ctx: StateDebugContext,
  networkManager: NetworkManager,
  logger: ChildLogger,
): void {
  const localId = networkManager.getLocalPlayerId();

  for (const sp of serverPlayers) {

    if (sp.id === localId) {healLocalFromSnapshot(sp, ctx, networkManager, logger); continue;}

    healRemoteFromSnapshot(sp, clientPlayers.get(sp.id), ctx, networkManager);

  }

  // Mirror-direction heal: a roster entry the server no longer has

  // (lost playerLeft) warns "client but not server" on every check

  // forever. The snapshot is the membership authority - retire both

  // the record and the entity.

  const serverIds = new Set(serverPlayers.map((sp): string => sp.id));

  for (const id of clientPlayers.keys()) {

    if (id === localId || serverIds.has(id)) {continue;}

    networkManager.remoteDelete(id);

    ctx.remotePlayers.remove?.(id);

  }

}


export function wireStateDebug(ctx: StateDebugContext): void {

  const { networkManager, logger } = ctx;



  networkManager.onSnapshot = (players: SnapshotPlayer[], timestamp: number): void => {

    if (pendingServerSnapshot) {

      pendingServerSnapshot(players, timestamp);

      pendingServerSnapshot = null;

    }

  };



  // Auto state hash comparison

  let hashCheckCount = 0;

  let hashMismatchCount = 0;
  let hashStaleCount = 0;
  let hashCausalSkips = 0;

  let lastSnapshotRequest = 0;
  let playerHashStreak = 0;

  const { checkObjectLanes } = wireReplicaLanes(ctx, logger);

  const requestSnapshot = (reason: 'player' | 'object'): void => {
    lastSnapshotRequest = Date.now();
    stateHashDiag.requests += 1;
    if (reason === 'player') {stateHashDiag.reqPlayer += 1;}
    else {stateHashDiag.reqObject += 1;}
    networkManager.sendSnapshotRequest(reason);
  };

  const objectLaneNeedsReplay = (tick: number, replica: Record<string, { hash: string; fields?: unknown[][] } | undefined> | undefined): boolean =>
    checkObjectLanes(tick, replica) && Date.now() - lastSnapshotRequest >= SNAPSHOT_COOLDOWN_MS;

  // Point-in-time validation is only meaningful while the hash is fresh.
  // Volatile combat copies can overtake a delayed reliable hash; comparing
  // the live roster against seconds-old truth then manufactures exact-hit
  // false positives and can trigger needless snapshot heals. A stale hash
  // is evidence of lane delay, not of world divergence.
  const staleHash = (tick: number, timestamp: number): boolean => {
    const serverNow = networkManager.serverNowMs();
    const hashAgeMs = serverNow === undefined || !Number.isFinite(timestamp) ? undefined : serverNow - timestamp;
    const tickLag = networkManager.lastTickSeq >= 0 ? networkManager.lastTickSeq - tick : undefined;
    if (!hashFresh(timestamp, tick, serverNow, networkManager.lastTickSeq)) {
      hashStaleCount += 1;
      stateHashDiag.stale += 1;
      playerHashStreak = 0;
      logger.debug(`[StateHash] stale hash skipped tick=${tick} age=${hashAgeMs === undefined ? '?' : Math.round(hashAgeMs)}ms lag=${tickLag ?? '?'} stale=${hashStaleCount}`);
      return true;
    }
    // Positions are outside the wire hash, but liveness still needs causal
    // freshness: a volatile hit or owner-vitals echo can overtake this
    // reliable hash and legitimately mutate state the hash predates.
    const cause = causalContamination(networkManager.recentEvents(), ctx.localVitalsMs?.(), tick * SERVER_TICK_MS);
    if (cause === undefined) {return false;}
    hashCausalSkips += 1;
    stateHashDiag.causal += 1;
    playerHashStreak = 0;
    logger.debug(`[StateHash] causally contaminated hash skipped tick=${tick} event=${cause.type}@${cause.serverMs} skips=${hashCausalSkips}`);
    return true;
  };


  networkManager.onStateHash = (data): void => {
    const { tick, playerCount, timestamp: _timestamp, replica, hashV3 } = data;

    // During demo playback the world shows the replay, not the live wire -

    // every lane would compare server truth against the recorded past and

    // report phantom desyncs.

    if (ctx.world?.playbackMode) {return;}

    // A rolling-deploy old server has no causally comparable player hash.
    // Object lanes are still version-stable and may validate/heal.
    if (hashV3 === undefined) {
      if (objectLaneNeedsReplay(tick, replica)) {
        requestSnapshot('object');
      }
      return;
    }

    // Join already arrives as one reliable full world-state snapshot. The
    // hash is the steady-state loss audit, not a second join handshake;
    // admission/vitals scope cannot have converged before these first
    // seconds, so validating them manufactures expensive self-heals.
    if (networkManager.msSinceConnect() < 5000) {
      stateHashDiag.warmup += 1;
      playerHashStreak = 0;
      return;
    }

    if (staleHash(tick, _timestamp)) {return;}

    hashCheckCount += 1;
    stateHashDiag.checks += 1;

    // A persistent lane desync earns a world-state replay, not just a

    // warn - snapshotRequest now re-streams flag/pickup/deploy/ball/

    // crawler rosters server-side, so stuck lanes can converge back.

    // Lane payloads unpack + every lane check run inside the registry.
    // Object lanes have no other request path: the player-hash branch
    // below only fires when the PLAYER hash mismatches, so a persistent
    // object-lane desync could warn forever without ever pulling the
    // roster replay that heals it - one request heals every lane at once.
    if (objectLaneNeedsReplay(tick, replica)) {requestSnapshot('object');}

    const allPlayers = buildHashablePlayerMap(ctx);
    noteSeenIds(allPlayers.keys());

    // shared/stateHash.ts owns the algorithm on both ends - an FNV over
    // (id, dead). The old client-side djb2 string hash could NEVER equal
    // the server's FNV, so every check here was a phantom mismatch that
    // spammed snapshot requests and desync warns.
    const localHashStr = computeWireStateHash(allPlayers);



    if (localHashStr === hashV3) {
      playerHashStreak = 0;
      logger.debug(`[StateHash] OK tick=${tick} hash=${hashV3} players=${playerCount}`);
      return;
    }

    hashMismatchCount += 1;
    stateHashDiag.mismatches += 1;
    playerHashStreak += 1;

    logger.debug(`[StateHash] MISMATCH tick=${tick} server=${hashV3} client=${localHashStr}`);

    stateHashDiag.lastMismatch = playerHashMismatchNote(ctx, networkManager, allPlayers, tick);

    // Edge-only hashes still cross unordered volatile/reliable lanes. One
    // mismatch can be an edge or admission copy in flight; persistence
    // across two hash checks is the replication failure worth a costly
    // world-state replay. Object lanes already use this streak rule.
    if (playerHashStreak < 2) {
      stateHashDiag.transient += 1;
      logger.debug(`[StateHash] player mismatch tick=${tick} (transient - edge/admission in flight)`);
      return;
    }

    const now = Date.now();



    // Only do detailed snapshot comparison if enough time has passed

    if (now - lastSnapshotRequest < SNAPSHOT_COOLDOWN_MS) {

      stateHashDiag.cooldown += 1;
      logger.debug(`[StateHash] MISMATCH tick=${tick} (cooldown, skipping detailed check)`);

      return;

    }

    // Request full snapshot from server for detailed comparison

    const clientPlayers = new Map(allPlayers);

    requestSnapshot('player');



    pendingServerSnapshot = (serverPlayers: SnapshotPlayer[], _ts: number): void => {

      const { diffs, healthDriftIds, deadDriftIds, memberDriftIds, posDriftIds } = diffServerSnapshot(serverPlayers, clientPlayers);

      const { significantDiffs, transientCount, transientDeadCount } = significantSnapshotDiffs(diffs, healthDriftIds, deadDriftIds, memberDriftIds, posDriftIds);

      // Heal on ANY diff, warned or not - a transient isDead flip filtered

      // out of the warn still needs this pass to converge, or it keeps

      // diverging until another diff happens to trigger the block.

      if (diffs.length > 0) {

        if (significantDiffs.length > 0) {

          stateHashDiag.desync += 1;
          const hiddenTab = typeof document !== 'undefined' && document.hidden;
          const desyncLog = hiddenTab ? logger.info.bind(logger) : logger.warn.bind(logger);
          desyncLog(`[StateHash] DESYNC DETECTED tick=${tick} hash=${hashV3} vs ${localHashStr} | ${significantDiffs.join('; ')}`, {

            checks: hashCheckCount,

            mismatches: hashMismatchCount,

            matchRate: `${((1 - hashMismatchCount / hashCheckCount) * 100).toFixed(1)}%`,

            staleHashes: hashStaleCount,
            causalSkips: hashCausalSkips,

            // The last few health events often name the culprit directly -

            // a kill with no respawn following, a hit that never landed.

            recentEvents: networkManager.recentEvents().slice(-8),

            localNet: localNetObservability(networkManager, ctx.getPlayer(), ctx.localAdmitted?.(), youngId(networkManager.getLocalPlayerId())),

          });

        } else {

          stateHashDiag.combatLag += 1;
          logger.debug(`[StateHash] Hash mismatch tick=${tick}: ${transientCount} health echo(s) + ${transientDeadCount} liveness flip(s) in flight, no persistent diffs (combat lag)`);

        }

        healSnapshotDivergence(serverPlayers, clientPlayers, ctx, networkManager, logger);

      } else {

        stateHashDiag.noDiff += 1;
        logger.info(`[StateHash] Hash mismatch tick=${tick} but positions within tolerance (network lag)`);

      }

    };

  };



  // Alt+Q/export header - live game state for bug reports. Keyed toward

  // "why didn't X happen" questions: death/respawn state, connection health,

  // what the server thinks vs what we have.

  wireDiagHeader(ctx);



  exposeDebugWindowFunctions(ctx);

}

