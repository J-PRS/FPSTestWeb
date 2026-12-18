/**
 * net/playerKill - the kill wire: feed rows, death overlay, frag
 * headlines + streaks, and the victim gib (ragdoll impulse + team-color
 * capsule shards + HUD marker strip). players.ts keeps hit/knockback/
 * correction/lifecycle handlers.
 */
import * as THREE from 'three';
import * as sfx from '../../core/sfx.js';
import { speakAnnounce } from '../../core/tts.js';
import { PlayerDebris } from '../../effects/debris.js';
import { lifestealBurst } from '../../effects/vfx.js';
import { TEAM_COLORS, type TeamId } from '../../../../shared/teams.js';
import { displayName } from '../nameOf.js';
import { noteKill } from '../../core/stateDebug.js';
import { ATLAS_BLACK } from '../../entities/PlayerModel.js';

import { noteCorpseFling } from './pickups.js';
import { volatileVisualsSeated } from './resync.js';
import type { RemotePlayer } from '../../entities/RemotePlayer.js';
import type { NetCtx } from './ctx.js';
import type { WorldState } from '../worldState.js';
import type { Terrain } from '../../world/terrain.js';
import type { ChildLogger } from '../../core/Logger.js';
import { fxJobSample } from '../loopPerf.js';

const _gibBlack = new THREE.Color(0x11_11_11); // reads black without being a void on dark ground

/** Minimal deps the gib path needs - NetDeps and RemotesDeps both
 *  satisfy it, so the kill wire and the roster-mirror death share one
 *  hide+debris implementation. */
export interface GibBodyDeps {
  world: WorldState;
  lazyNetworkManager?(): { statsSource?: (() => { jsMs: number }) | null };
  lazyScene(): THREE.Scene;
  lazyTerrain(): Terrain;
  lazyPlayer(): { pos: THREE.Vector3 };
  lazyHud(): { removePlayerIndicator(id: string): void };
  lazyHealthBarSystem(): { removeBar(id: string): void };
  logger: ChildLogger;
}

/** UT-style streak ladder - one title per 5 kills since your last death.
 *  Ordered high→low; matched with `===` so each announces once. */
const STREAK_NAMES: [number, string][] = [
  [30, 'WICKED SICK'], [25, 'GODLIKE'], [20, 'UNSTOPPABLE'], [15, 'DOMINATING'],
  [10, 'RAMPAGE'], [5, 'KILLING SPREE'],
];

/** Full-gib budget: the mesh path (bakeDeathParts) is ~20 unique geos +
 *  matrix writes - one kill costs ~7ms on a hot frame, and a dogpile of
 *  chained kills stacks them into a visible hitch. Space the heavy path
 *  to one per 250ms; kills inside the window fall back to the ragdoll
 *  (which still plays regardless) + a light shard puff. */
const FULL_GIB_GAP_MS = 250;
let lastFullGibAt = -FULL_GIB_GAP_MS;

function fullGibAllowed(deps: GibBodyDeps, now: number): boolean {
  if (now - lastFullGibAt < FULL_GIB_GAP_MS) {return false;}
  const frameMs = deps.lazyNetworkManager?.().statsSource?.().jsMs ?? 0;
  if (frameMs >= 12) {return false;}
  return true;
}

/** Victim fx: ragdoll with the blast's impulse + a shard burst - unless a
 *  power weapon connected point-blank, then the body full-gibs instead. */
function gibVictim(ctx: NetCtx, shooterId: string, targetId: string, remotePlayer: RemotePlayer, wireAt?: { x: number; y: number; z: number }): void {
  const { deps, nm } = ctx;
  const exp = findShooterExplosion(deps, shooterId);
  const explosionPos = exp?.position;
  const explosionForce = exp?.force;

  // Play death animation (ragdoll physics with explosion impulse)
  const rd0 = performance.now();
  remotePlayer.playDeath(explosionPos, explosionForce);
  fxJobSample('klRagdoll', performance.now() - rd0);
  // Loot scatters at wire truth but this corpse fell at the RENDERED
  // pos - pickups.ts flings its nuggets from here to the server rest
  // spots so the drop reads as bursting out of the body you saw die.
  noteCorpseFling(remotePlayer.position, wireAt);

  // Shatter like the creatures do: shards burst off the capsule shell,
  // carry the blast direction through the body, and inherit whatever
  // speed the corpse had. Team color when known, robot grey otherwise.
  const centerY = remotePlayer.position.y - 0.6; // eye ~1.6 → chest
  let impulseDir: THREE.Vector3 | undefined = undefined;
  if (explosionPos) {
    impulseDir = new THREE.Vector3(
      remotePlayer.position.x - explosionPos.x,
      centerY - explosionPos.y,
      remotePlayer.position.z - explosionPos.z,
    );
    const l = impulseDir.length() || 1;
    impulseDir.multiplyScalar(Math.min(1.5, (explosionForce ?? 10) / 15) / l);
  }
  const team = nm().getPlayers().get(targetId)?.team
    ?? (remotePlayer as { team?: TeamId }).team;
  // Gibs are best-effort - a degenerate model must never take the kill
  // handler down with it (generic chunks still spawn on null). Past
  // ~120m real body parts are indistinguishable from primitive shards,
  // so far kills take the instanced path - mesh-path gibs are ~20
  // unique materials and matrix writes each (~7ms spikes under throttle).
  const gb0 = performance.now();
  gibBurst(ctx.deps, remotePlayer, team, impulseDir, centerY);
  fxJobSample('klGib', performance.now() - gb0);

  // respawn()'s showRemote restores on the next life.
  deps.lazyHud().removePlayerIndicator(targetId);
  deps.lazyHealthBarSystem().removeBar(targetId);
}

// The corpse→debris half of gibVictim: throttle-gated real body parts
// near, instanced shards far, hide-first so a ctor throw can't leave a
// standing body.
export function gibBurst(deps: GibBodyDeps, remotePlayer: RemotePlayer, team: TeamId | undefined, impulseDir: THREE.Vector3 | undefined, centerY: number): void {
  // One gib per death - the roster mirror can fire this before a
  // wid-queued kill event lands; the event's own call must not double it.
  if (remotePlayer.deathGibbed) {return;}
  remotePlayer.deathGibbed = true;
  const cam = deps.lazyPlayer().pos;
  const gdx = remotePlayer.position.x - cam.x, gdy = centerY - cam.y, gdz = remotePlayer.position.z - cam.z;
  const nearEnough = gdx * gdx + gdy * gdy + gdz * gdz < 120 * 120;
  // Real body-part baking is exact-pose skinning on the main thread. When
  // the frame is already at the 60fps edge, the heavy path turns one kill
  // into a visible hitch; take the pooled shard burst until pressure eases.
  const now = performance.now();
  const fullGib = fullGibAllowed(deps, now);
  // Rebase-drain kills are minutes-stale history replaying through the
  // backlog: debris baked for them litters the re-seated world with
  // shards from deaths the seat already superseded (and each deathParts
  // bake is ~7ms the drain stacks into a rejoin hitch). Truth is
  // unaffected - the ragdoll plays, the body hides, the roster/seat
  // re-establishes who is dead. Only the persistent debris is suppressed.
  const seated = volatileVisualsSeated();
  let parts: { geo: THREE.BufferGeometry; pos: THREE.Vector3 }[] | undefined = undefined;
  if (seated && nearEnough && fullGib) {
    const dp0 = performance.now();
    try { parts = remotePlayer.model.deathParts() ?? undefined; }
    catch { /* fall through to generic shards */ }
    fxJobSample('klGibBake', performance.now() - dp0);
    if (parts?.length) {lastFullGibAt = now;}
  }
  // Hide FIRST - the corpse disappearing is the guaranteed outcome. A
  // PlayerDebris ctor throw (degenerate part geo, NaN verts) used to
  // leave the body standing in its last pose.
  remotePlayer.hide();
  if (!seated) {return;}
  try {
    const pd0 = performance.now();
    deps.world.playerDebrisList.push(new PlayerDebris(
      deps.lazyScene(), deps.lazyTerrain(),
      { x: remotePlayer.position.x, y: centerY, z: remotePlayer.position.z },
      // Black bodies gib near-black too - team color on scatter fights the
      // body/fresnel signal convention (colored = alive marker, not debris).
      ATLAS_BLACK ? _gibBlack : new THREE.Color(team ? TEAM_COLORS[team] : 0x88_99_AA),
      // Never pass the baked part geos as shardGeos too: shardGeos flags
      // every shard 'shared geometry, never dispose' - correct for borrowed
      // model geometry, but deathParts() bakes FRESH geometry per kill, so
      // the flag leaked ~6-20 geometries per death (the 1GB/20min soak climb).
      { impulseDir, inheritVel: remotePlayer.vel, parts, count: fullGib ? undefined : 6, smoke: fullGib },
    ));
    fxJobSample('klGibCtor', performance.now() - pd0);
  } catch (error) { deps.logger.warn('PlayerDebris spawn failed', { err: String(error) }); }
}

/** Roster-mirror death - the isDead tick can beat a wid-queued playerKill
 *  by ~1.5s (or outlive a dropped event). Same hide+gib outcome as the
 *  kill wire; feed/score/loot stay event-owned, so a late kill still
 *  lands its full context on top of the already-gibbed body. */
export function gibRemoteBody(deps: GibBodyDeps, remotePlayer: RemotePlayer, team?: TeamId): void {
  gibBurst(deps, remotePlayer, team, undefined, remotePlayer.position.y - 0.6);
  deps.lazyHud().removePlayerIndicator(remotePlayer.playerId);
  deps.lazyHealthBarSystem().removeBar(remotePlayer.playerId);
}

function findShooterExplosion(deps: NetCtx['deps'], shooterId: string): { position: THREE.Vector3; force: number } | undefined {
  // Find matching explosion from this shooter
  for (const exp of deps.explosionTracker.getRecentExplosions()) {
    if (exp.shooterId === shooterId) {return exp;}
  }
  return undefined;
}



const _stealPos = new THREE.Vector3();

/** Victim is us: flag dead, HUD down, overlay up, pick the epitaph. */
function ownDeath(ctx: NetCtx, shooterId: string, targetId: string, roster: Map<string, { name?: string }>, at?: { x: number; y: number; z: number }): void {
  const { deps } = ctx;
  deps.logger.info(`Local player killed by ${shooterId}`);
  const player = deps.lazyPlayer();
  // Your own corpse is a fling anchor too - the killcam/spectate view
  // should see your loot burst out of your body, not pop in at wire pos.
  noteCorpseFling(player.pos, at);
  player.isDead = true;
  player.deadConfirmedByWire = true;
  player.health = 0;
  deps.lazyHud().hide();
  deps.lazyHud().setDeathOverlay(true);
  deps.world.killStreak = 0;
  let deathMsg = `YOU DIED\nfragged by ${displayName(shooterId, roster)}`;
  if (shooterId === 'environment') {deathMsg = `YOU DIED\n${player.lastDamageSource || 'claimed by the wasteland'}`;}
  else if (shooterId === targetId) {deathMsg = 'YOU DIED\nfragged yourself';}
  deps.fragMessages.show(deathMsg);
  // Kill-cam: follow the killer's replica for ~4s - informational
  // closure, not intel (you're dead; they know you're dead). A spectate
  // press or the timeout drops to the normal teammate cycle / ghost.
  if (shooterId !== 'environment' && shooterId !== targetId) {
    const killer = deps.world.remotePlayers.get(shooterId);
    if (killer && !killer.isDead) {
      player.spectateAnchor = killer;
      player.spectateAnchorUntil = performance.now() + 4000;
      player.spectateAnchorFrom.copy(player.pos);
      player.spectateAnchorStart = performance.now();
    }
  }
}

// Local-fragger streak announce - only on the crossing kill (`>=`
// repeated the title on every frag past the threshold). A frag that
// rode real airtime earns the booth's 'precision kill'.
function noteOwnStreak(ctx: NetCtx, targetId: string, roster: Map<string, { name?: string }>, air?: number, direct?: boolean): void {
  const { deps } = ctx;
  // The streak COUNTER is bookkeeping - drain replays still count (they
  // really happened server-side). Only the fanfare is cosmetic noise.
  const streakName = STREAK_NAMES.find(([n]): boolean => (deps.world.killStreak += 1) === n)?.[1];
  if (!volatileVisualsSeated()) {return;}
  const name = displayName(targetId, roster);
  deps.fragMessages.showKill(streakName ? `FRAGGED ${name}!\n${streakName}` : `FRAGGED ${name}!`);
  sfx.killConfirm();
  // The rainbow lob - a frag that rode real airtime AND connected
  // direct (not blast luck) earns the booth's 'precision kill'.
  if ((air ?? 0) >= 1.5 && direct) {speakAnnounce('PRECISION KILL', 'announce_precision');}
}

export function onPlayerKill(ctx: NetCtx, shooterId: string, targetId: string, k: { weapon?: number; air?: number; steal?: boolean; direct?: boolean; at?: { x: number; y: number; z: number }; preReseat?: boolean }): void {
  const { deps, nm } = ctx;
  if (deps.world.playbackMode) {return;}
  const { weapon, air, steal, direct, at } = k;
  noteKillEdge(ctx, shooterId, targetId, weapon);
  const localId = nm().getLocalPlayerId();
  const roster = nm().getPlayers();
  // Drain-window cosmetics: feed rows, streak fanfares and the lifesteal
  // burst are minutes-stale noise when they replay through the wake
  // backlog - the seat supersedes every kill they describe. Truth
  // (kill/death bookkeeping, corpse state, your own death overlay) still
  // applies; only the cosmetic layer is suppressed.
  const seated = volatileVisualsSeated();
  if (seated) {
    const kf0 = performance.now();
    deps.lazyHud().feedKill(shooterId, targetId, shooterId === localId, targetId === localId,
      { shooter: roster.get(shooterId)?.team, target: roster.get(targetId)?.team, weapon, air,
        sName: displayName(shooterId, roster), tName: displayName(targetId, roster) });
    fxJobSample('klFeed', performance.now() - kf0);
  }
  const staleReseat = k.preReseat === true;
  if (targetId === localId) {
    if (!staleReseat) {ownDeath(ctx, shooterId, targetId, roster, at);}
    return;
  }

  // Streak counts run-kills since your last death (reset above) and
  // match boundaries (match.ts) - a new match never continues the count.
  if (shooterId === localId) {noteOwnStreak(ctx, targetId, roster, air, direct);}
  applyKillWorld(ctx, shooterId, targetId, localId, { steal, at, staleReseat });
}

// Kill bookkeeping head: battle log, scoreboard counters, demo marker.
function noteKillEdge(ctx: NetCtx, shooterId: string, targetId: string, weapon?: number): void {
  const { deps, nm } = ctx;
  noteKill(shooterId, targetId, weapon); // Alt+Q battle log
  deps.world.killCounts.set(shooterId, (deps.world.killCounts.get(shooterId) ?? 0) + 1);
  deps.world.deathCounts.set(targetId, (deps.world.deathCounts.get(targetId) ?? 0) + 1);
  const localId = nm().getLocalPlayerId();
  // Demo kill marker - victim pos from the replica (or local body when
  // the victim is us). Recorded before the early-return branches.
  const victimPos = deps.world.remotePlayers.get(targetId)?.position
    ?? (targetId === localId ? deps.lazyPlayer().pos : null);
  if (victimPos) {
    deps.lazyDemoManager?.()?.recordKill(shooterId === 'environment' ? null : shooterId, targetId, weapon ?? 0, victimPos);
  }
}

// Kill world-state tail: mark the roster dead, gib the replica, and
// pop the lifesteal implode on the killer when the server flagged it.
function applyKillWorld(ctx: NetCtx, shooterId: string, targetId: string, localId: string, k: { steal?: boolean; at?: { x: number; y: number; z: number }; staleReseat: boolean }): void {
  const { steal, at, staleReseat } = k;
  const { deps, nm } = ctx;
  const {logger} = deps;
  // Mark dead immediately so the main loop stops simulating them
  const playerData = nm().getPlayers().get(targetId);
  if (!staleReseat && playerData) {
    playerData.isDead = true;
    playerData.health = 0;
  }

  const remotePlayer = deps.world.remotePlayers.get(targetId);
  if (!staleReseat && remotePlayer) {
    gibVictim(ctx, shooterId, targetId, remotePlayer, at);
    logger.info(`Player ${targetId} killed by ${shooterId}`);
  }

  // Lifesteal edge - server flags `steal` only when the heal actually
  // paid; the red implode lands on the KILLER (own face in first person,
  // chest on a remote body).
  if (steal && volatileVisualsSeated()) {
    const pos = shooterId === localId
      ? deps.lazyPlayer().pos
      : deps.world.remotePlayers.get(shooterId)?.position;
    if (pos) {_stealPos.copy(pos); _stealPos.y -= 0.4; lifestealBurst(_stealPos);}
  }
}
