// Player lifecycle wire handlers - hit/kill/respawn/join/leave/update and
// the correction pipeline. Remote visual bookkeeping (debris, indicators,
// health bars) happens here, not in the message switchboard.

import * as THREE from 'three';
import { REMOTE_PLAYER_FIXED_DT, DEBUG_LOG_SAMPLE_RATE } from '../../core/config.js';
import * as sfx from '../../core/sfx.js';
import { classCapsule, type ArmorClass } from '../../../../shared/botClasses.js';
import { finiteVec, SERVER_TICK_MS } from '../../../../shared/wire.js';
import { hmChord, hmHeight } from '../../../../shared/heightfield.js';
import { getHeightfield } from '../../world/heightmap.js';
import { inv } from '../../../../shared/invariants.js';
import { urlParams } from '../../core/params.js';
import { weaponDef } from '../../weapons.js';
import { getWeaponStats } from '../../../../shared/weapons.js';
import { onPlayerKill } from './playerKill.js';
import { noteLocalSnap } from '../gameLoop.js';
import { initNetProbe, bindStats, attachScene, corr as probeCorr, corrGhost } from '../../debug/netProbe.js';
import { parityMiss, kbEchoHorizon, kbStampDeadline, kbMissFields, noteWireHitGap, noteVictimHitProx, nearestShellCorpse, corpseByShotId, corpseRingDebug, nearestBlastEvent, wtForShot, parityProbes } from '../parity.js';
import { stalledRecently } from '../../core/frameHealth.js';
import { ExplosionTracker } from '../../utils/ExplosionTracker.js';
import { spawnHitPair } from '../../effects/hitViz.js';
import { edgeFeel } from '../../effects/edgeFeel.js';
import { chainRopes } from '../../effects/chainRope.js';
import { debugOverlaysOn } from '../../ui/hud/indicators.js';
import { recCorrection } from '../../core/telemetry.js';
import { lastWeaponByPlayer, clipMetaForShot } from './projectiles.js';
import { shotScore, computeAccuracy, getProjectileConfig } from '../../projectiles/index.js';
import { markLocalSeated, isSessionVeiled } from './world.js';
import { msSinceRebase } from './resync.js';
import { setIntel } from '../intel.js';
import type { NetCtx } from './ctx.js';
import { wireVitals, noteSelfHitHealth, noteRespawnEdge } from './vitals.js';
import { fxJobSample } from '../loopPerf.js';
import { ammoEchoCensus } from '../../networking/claimLedger.js';

/** Wire strings become a tier only when they name one; malformed input
 *  must never rewrite class state. */
function wireArmorClass(c?: string): ArmorClass | undefined {
  return c === 'light' || c === 'medium' || c === 'heavy' ? c : undefined;
}

/** Materialize poof both respawn lanes share - observers see the body
 *  arrive instead of pop in; the local seat gets a small FOV beat too. */
function respawnPoof(deps: NetCtx['deps'], position: { x: number; y: number; z: number }, local: boolean): void {
  deps.lazyEffects().spawnJumpDust(new THREE.Vector3(position.x, position.y, position.z));
  if (local) {edgeFeel.add(0.3);}
}

/** Swinging chain edge: anchor set = rope attached, null = released.
 *  Self ropes inside the predicted MoveSim (the wire edge is the ONLY
 *  attach truth - a predicted anchor the server whiffed would rope the
 *  body to a phantom, and the ~RTT delay is the honest cost of
 *  authority); every client draws the cosmetic line. */
function wireChain(ctx: NetCtx): void {
  const { deps, networkManager, nm } = ctx;
  networkManager.onChain = (playerId: string, anchor: { x: number; y: number; z: number } | null, len?: number): void => {
    const isSelf = playerId === nm().getLocalPlayerId();
    const bodyPos = (): THREE.Vector3 | undefined =>
      isSelf ? deps.lazyPlayer().pos : deps.world.remotePlayers.get(playerId)?.position;
    if (anchor === null) {
      chainRopes.release(playerId);
      const p = bodyPos();
      if (p) {sfx.at(p, 'hg_clang', 0.5, 1.5);} // chain clatter on detach
      if (isSelf) {deps.lazyPlayer().movement.setRope(undefined);}
      return;
    }
    if (!finiteVec(anchor)) {return;}
    if (isSelf && len !== undefined) {
      deps.lazyPlayer().movement.setRope({ x: anchor.x, y: anchor.y, z: anchor.z, len });
    }
    // Embed axis for the anchor head: the head's +Z points INTO the
    // surface, so a piton stands out of the face along the terrain
    // normal regardless of shot angle. Dart travel dir is the fallback
    // for a degenerate normal.
    const n = deps.lazyTerrain().getNormal(anchor.x, anchor.z);
    const bp0 = bodyPos();
    let dir: { x: number; y: number; z: number } | undefined;
    if (n.lengthSq() > 1e-6) {
      dir = { x: -n.x, y: -n.y, z: -n.z };
    } else if (bp0) {
      dir = { x: anchor.x - bp0.x, y: anchor.y - bp0.y, z: anchor.z - bp0.z };
    }
    chainRopes.attach(playerId, anchor, deps.lazyScene(), dir);
    // Bite tell: spark burst + clang at the anchor for everyone who can
    // hear it - you can read a good catch vs a whiffed dart.
    const bite = new THREE.Vector3(anchor.x, anchor.y, anchor.z);
    const bp = bodyPos();
    deps.lazyEffects().spawnImpact(bite, bp ? bite.clone().sub(bp).setLength(12) : new THREE.Vector3(0, 12, 0));
    sfx.at(bite, 'hg_clang', 0.8, 1.25);
  };
}

/** Updates, respawns, join/leave, movement events - the presence wire. */
function wirePlayerLifecycle(ctx: NetCtx): void {
  const { deps, networkManager, nm, ensureRemotePlayer } = ctx;
  const {logger} = deps;

  networkManager.onPlayerJump = (_playerId: string, position: { x: number; y: number; z: number }): void => {
    if (!finiteVec(position)) {return;} // non-finite wire pos would poison the particle pool
    const pos = new THREE.Vector3(position.x, position.y, position.z);
    deps.lazyEffects().spawnJumpDust(pos);
  };

  networkManager.onPlayerJetpack = (playerId: string, position: { x: number; y: number; z: number }): void => {
    if (!finiteVec(position)) {return;} // non-finite wire pos would poison the particle pool
    // The sustained plume already comes off the per-tick held-jet wire bit
    // (tickRemoteCosmetics → emitLocomotionFx); emitting here too would double
    // its density over the local player's. Keep it only as the fallback for a
    // sender whose frames omit that bit, so every remote burns one plume.
    if (nm().getPlayers().get(playerId)?.jet) {return;}
    const pos = new THREE.Vector3(position.x, position.y, position.z);
    deps.lazyEffects().spawnJetpack(pos);
  };

  networkManager.onLanded = (playerId: string, position: { x: number; y: number; z: number }, impact: number): void => {
    // The owner predicted their own thud/dust off the local sim -
    // echoing the wire copy back at them would double the hit.
    if (playerId === nm().getLocalPlayerId()) {return;}
    if (!finiteVec(position) || !Number.isFinite(impact)) {return;}
    const pos = new THREE.Vector3(position.x, position.y, position.z);
    sfx.at(pos, 'slam_thud', Math.min(1.2, Math.max(0.4, impact / 60)));
    deps.lazyEffects().spawnSlamDust(pos, impact);
  };

  wireChain(ctx);

  networkManager.onPlayerUpdate = (playerId: string, position: { x: number; y: number; z: number }, rotation: { yaw: number; pitch: number }, serverMs: number, velocity?: { x: number; y: number; z: number }): void => {
    // Safety: never process local player as a remote player
    if (playerId === nm().getLocalPlayerId()) {return;}
    const remotePlayer = deps.world.remotePlayers.get(playerId);
    if (remotePlayer) {
      // Roster truth gates the feed: dead rows keep streaming position
      // echoes through the corpse window, and update()'s revive-on-update
      // would ping-pong dead↔alive off each one (gib spam, flailing
      // corpse). The row is patched from this same message before this
      // callback runs, so isDead here is already current. A live row
      // still revives a stale-dead entity - the dropped-respawn-echo case.
      if (nm().getPlayers().get(playerId)?.isDead) {return;}
      remotePlayer.update(position, rotation, REMOTE_PLAYER_FIXED_DT, nm().getPing(), velocity, serverMs);
      if (Math.random() < DEBUG_LOG_SAMPLE_RATE) { // 5% of updates log for debugging
        logger.debug(`onPlayerUpdate: ${playerId} at ${position.x.toFixed(1)},${position.y.toFixed(1)},${position.z.toFixed(1)}`);
      }
      return;
    }

    // Don't create RemotePlayer for dead players - wait for respawn event.
    // Absent record = departed (playerLeft purges the roster row): a stale
    // update racing the delete must not resurrect a phantom remote.
    const playerData = nm().getPlayers().get(playerId);
    if (!playerData || playerData.isDead) {return;}
    logger.debug(`onPlayerUpdate called for unknown player: ${playerId}, creating...`);
    ensureRemotePlayer(playerId, position, 'onPlayerUpdate');
  };

  networkManager.onPlayerRespawn = (playerId: string, position: { x: number; y: number; z: number }, rotation: { yaw: number; pitch: number }, armorClass?: string): void => {
    if (deps.world.playbackMode) {return;}
    // Check if local player respawned
    if (playerId === nm().getLocalPlayerId()) {
      lastRespawnAt = performance.now();
      noteRespawnEdge();
      logger.info(`Local player respawned at ${JSON.stringify(position)}`);
      const player = deps.lazyPlayer();
      // The respawn carries the tier the server actually applied. That is
      // the seat for this life, NOT a rewrite of the player's pick: a
      // classUpdate that lost the respawn race stays banked locally, and
      // re-claiming it lets the next respawn land the intended kit.
      const seatCls = wireArmorClass(armorClass);
      player.resetLifeState(seatCls);
      if (seatCls && seatCls !== player.armorClass) {networkManager.sendClassUpdate(player.armorClass);}
      // A non-finite respawn pos would poison pos/lastSentPos/movement -
      // the same wire-ingest class gated everywhere else on this lane.
      if (!finiteVec(position)) {
        logger.warn(`local respawn dropped: non-finite position`);
        return;
      }
      player.pos.set(position.x, position.y, position.z);
      markLocalSeated();
      if (!isSessionVeiled()) {nm().sendReady();} // veil-less seats release the spawn-hold immediately; held-or-not, 'ready' no-ops
      noteLocalSnap();
      deps.setLastSentPos({ x: position.x, y: position.y, z: position.z });
      if (Number.isFinite(rotation.yaw + rotation.pitch)) {player.yaw = rotation.yaw; player.pitch = rotation.pitch;}
      player.syncMovement(); // reseat controller or its snapshot overwrites the respawn
      player.markTeleport(); // spawn point can sit >50m from the corpse
      respawnPoof(deps, position, true);
      deps.lazyHud().show();
      deps.lazyHud().setDeathOverlay(false);
      return;
    }

    // Reset existing remote player on respawn
    if (!finiteVec(position)) {
      logger.warn(`remote respawn ${playerId} dropped: non-finite position`);
      return;
    }
    const remotePlayer = deps.world.remotePlayers.get(playerId);
    if (remotePlayer) {
      const playerData = nm().getPlayers().get(playerId);
      const internalId = playerData?.internalId || 'unknown';
      if (armorClass) {remotePlayer.setClass(armorClass);} // respawn may carry a banked tier swap
      remotePlayer.respawn(position);
      respawnPoof(deps, position, false);
      logger.info(`Player ${playerId} (internalId: ${internalId}) respawned at ${JSON.stringify(position)}`);
    } else {
      // Create new remote player if they don't exist (shouldn't happen but safety check)
      ensureRemotePlayer(playerId, position, 'onPlayerRespawn');
    }
  };

  networkManager.onPlayerJoined = (playerId: string, position: { x: number; y: number; z: number }, _rotation: { yaw: number; pitch: number }): void => {
    if (deps.world.playbackMode) {return;}
    // Safety: server excludes self from playerJoined broadcast, but guard anyway
    if (playerId === nm().getLocalPlayerId()) {return;}
    const playerData = nm().getPlayers().get(playerId);
    const internalId = playerData?.internalId || 'unknown';
    const terrainHeight = deps.lazyTerrain().getHeight(position.x, position.z);
    const aboveTerrain = position.y >= terrainHeight;
    logger.info(`Player joined: ${playerId} (internalId: ${internalId}) at ${JSON.stringify(position)} | Terrain height: ${terrainHeight.toFixed(1)} | ${aboveTerrain ? '✓ Above/at terrain' : '✗ BELOW TERRAIN'}`);
    // RemotePlayer will be created in the main loop when networkManager.getPlayers() includes this player
  };

  // Headhunt: the local count never lives in the remote roster - the
  // roster half was already patched by the dispatcher.
  networkManager.onPlayerHeld = (playerId: string, n: number): void => {
    if (playerId === nm().getLocalPlayerId()) {deps.lazyPlayer().heldTokens = n;}
  };

  // weaponUpdate edge - swap the remote's hand prop to the real gun.
  networkManager.onWeaponUpdate = (playerId: string, wt: number): void => {
    deps.world.remotePlayers.get(playerId)?.model.setWeapon(wt);
  };

  // playerStale edge - server-declared feed staleness: ghost the body,
  // never hide it (a hidden-but-live body stayed hittable = invisible
  // target). Despawn stays the server's job via playerLeft.
  networkManager.onPlayerStale = (playerId: string, stale: boolean): void => {
    const rp = deps.world.remotePlayers.get(playerId);
    if (rp) {deps.world.remotePlayers.setStale(rp, stale);}
  };

  // Cloak edge - position records stop by design, so the visual transition
  // cannot wait for ordinary tick status (which enemies never receive).
  networkManager.onPlayerCloak = (playerId: string, cloaked: boolean): void => {
    // Own edge (smoke grant or cloak): visual only - the claim bit stays
    // with the toggle, so a server-granted cloak can't start an energy drain.
    if (playerId === nm().getLocalPlayerId()) {deps.lazyPlayer().status.setSmokeCloaked(cloaked); return;}
    const rp = deps.world.remotePlayers.get(playerId);
    if (!rp) {return;}
    const theirTeam = nm().getPlayers().get(playerId)?.team;
    const friendly = cloaked && Boolean(theirTeam) && theirTeam === deps.world.localTeam;
    rp.setCloakHidden(cloaked && !friendly);
    rp.setCloakGhosted(cloaked && friendly);
    if (cloaked && !friendly && rp.ghostT <= 0) {
      deps.lazyHud().removePlayerIndicator(playerId);
      deps.lazyHealthBarSystem().removeBar(playerId);
    }
  };

  networkManager.onPlayerLeft = (playerId: string): void => {
    if (deps.world.remotePlayers.remove(playerId)) {
      logger.info(`Remote player removed (playerLeft): ${playerId}`);
    }
    // Alt+w fire ledger is keyed per id - a churned roster grows dead
    // ids forever otherwise.
    lastWeaponByPlayer.delete(playerId);
  };
}



/** Wire playerHit → health/death feedback + the demo's damage edge. */
function handleWireHit(ctx: NetCtx, shooterId: string, targetId: string, damage: number, health: number, opts?: { armor?: number; predicted?: boolean; shotId?: string; gd?: number; lateHit?: boolean; serverMs?: number; hitLane?: string; br?: number }): void {
  const { armor, predicted, shotId, gd, lateHit, serverMs, hitLane, br } = opts ?? {};
  const { deps, nm } = ctx;
  if (deps.world.playbackMode) {return;}
  inv('wire-hit-finite', Number.isFinite(damage) && Number.isFinite(health), { damage, health, shooterId, targetId });
  if (!Number.isFinite(damage) || !Number.isFinite(health)) {return;}
  const rd0 = performance.now();
  recordWireHitDemo(ctx, shooterId, targetId, damage);
  fxJobSample('whDemo', performance.now() - rd0);
  if (targetId === nm().getLocalPlayerId()) {wireHitSelf(ctx, shooterId, damage, health, { armor, shotId, gd, lateHit, serverMs, hitLane, br }); return;}
  remoteWireHitPresentation(ctx, shooterId, targetId, damage, health, { armor, predicted, shotId, gd, serverMs, hitLane, br });
}

/** Remote-victim hit presentation and shooter-local confirmation side effects. */
function remoteWireHitPresentation(ctx: NetCtx, shooterId: string, targetId: string, damage: number, health: number, opts: { armor?: number; predicted?: boolean; shotId?: string; gd?: number; serverMs?: number; hitLane?: string; br?: number }): void {
  const { deps, nm } = ctx;
  // Remote victims validate the exact-match chain too - same corpse ring,
  // far more samples than waiting for the passive observer to be hit.
  // Self-damage (victim IS the shooter - rocket-jump self-blasts) is
  // correct-by-design noise: the shell dies at their own feet by intent,
  // and blast self-shove displaces the victim before the scan reads pos.
  const scanVic = deps.world.remotePlayers.get(targetId);
  const vs0 = performance.now();
  const scanPos = scanVic ? hitEpochScanPos(scanVic, opts.serverMs, _hitEpochPos) : undefined;
  if (scanVic && scanPos && targetId !== shooterId) {victimProxScan(deps, shooterId, scanPos, { hitShotId: opts.shotId, gd: opts.gd, victimId: targetId, lane: 'remote', serverMs: opts.serverMs, sm: opts.serverMs !== undefined, ep: scanPos === _hitEpochPos, hitLane: opts.hitLane, br: opts.br });}
  fxJobSample('whScan', performance.now() - vs0);

  const hb0 = performance.now();
  // Cloak-hidden victims spawn NO bar: a healthbar is a vitals readout
  // on an enemy the fight says you cannot see - even frozen at the
  // vanish point it leaks exact hp/armor intel for free, and the
  // spawn-then-remove race strobed it for a frame regardless. The hit
  // flash at your aimpoint (localShooterWireHit) is the legit confirm -
  // you know you hit SOMETHING, never how healthy it is. Reveal-window
  // hits (ghostT live) read normal: he is visible, the bar is fair.
  if (!(scanVic?.isCloakHidden === true && scanVic.ghostT <= 0)) {
    deps.lazyHealthBarSystem().spawn(targetId, damage, health, opts.armor);
  }
  fxJobSample('whBar', performance.now() - hb0);
  scanVic?.flinch();
  // Server-confirmed hit on a remote: flash the marker even when client
  // prediction didn't (e.g. lag-comp rewound the victim into the shot).
  // The log line lives in here too - bot-vs-bot wire hits are constant
  // and tell us nothing, so only hits we dealt print.
  if (shooterId === nm().getLocalPlayerId()) {
    const lh0 = performance.now();
    localShooterWireHit(ctx, shooterId, targetId, damage, health, opts.predicted, opts.shotId);
    fxJobSample('whLocal', performance.now() - lh0);
  }
}

/** Wire hit where WE are the shooter: wysiwyg gap census + feedback. */
function localShooterWireHit(ctx: NetCtx, shooterId: string, targetId: string, damage: number, health: number, predicted: boolean | undefined, shotId: string | undefined): void {
  const { deps } = ctx;
  const {logger} = deps;
  logger.info(`Remote player ${targetId} hit for ${damage} damage by ${shooterId} (health: ${health})`);
  // The WYSIWYG channel JP reads: how far the victim's rendered model
  // sat from its wire truth at the exact moment this hit confirmed.
  // A hit paying into a victim whose MODEL trails meters behind reads
  // as a clear miss on screen no matter how correct the rewind is.
  const vic = deps.world.remotePlayers.get(targetId);
  if (vic) {
    const dx = vic.pos.x - vic.wirePosition.x, dy = vic.pos.y - vic.wirePosition.y, dz = vic.pos.z - vic.wirePosition.z;
    const gap = Math.hypot(dx, dy, dz);
    // Signed along-track: negative = render TRAILS the wire (the safe
    // direction - corrections move forward, invisible), positive =
    // render LEADS (overshoot - corrects backward, reads as rubberband).
    // The 80%-under-prediction design should never produce positive.
    const vv = vic.velocity;
    const spd = vv.length();
    const along = spd > 1 ? (dx * vv.x + dy * vv.y + dz * vv.z) / spd : 0;
    const eye = vic.wirePosition.y - deps.lazyTerrain().getHeight(vic.wirePosition.x, vic.wirePosition.z);
    noteWireHitGap(gap, spd, targetId, predicted === true, along, eye > 1.5);
    // Leading hits are the interesting ones - capture the victim context
    // so a dump convicts the mechanism (deceleration overshoot would
    // show a fast victim close to the ground / late wire updates) or
    // clears it. Cheap: fires only when the invariant already tripped.
    // Same noise floor as the census: sub-60ms-of-travel leads are
    // extrapolation physics on decelerating victims, not rubberband.
    if (along > Math.max(0.5, spd * 0.06)) {
      const wireAge = Date.now() - vic.lastUpdateTime;
      logger.warn(`leading-hit on ${targetId}: along=${along.toFixed(2)}m gap=${gap.toFixed(2)}m spd=${spd.toFixed(1)}m/s eye=${eye.toFixed(1)}m wireAge=${wireAge}ms`);
    }
  }
  confirmLocalHit(ctx, targetId, damage, predicted);
  // Inverter mirror: the server granted its shadow tank on this
  // same wire edge - the predicted tank follows suit or jets silently
  // desync (server says fueled, client says dry). Self-hits never reach
  // here - wireHitSelf took that branch.
  const perHit = deps.lazyPlayer().mods.energyPerHit;
  if (perHit > 0) {
    const pl = deps.lazyPlayer();
    pl.energy = Math.min(pl.energyCap, pl.energy + perHit);
  }
  wireHitClipFallback(ctx, shotId);
}

/** Wire-confirmed clip fallback: the wire `gone` beat this shell's
 *  local sweep to the contact (live-link race), so its cool-shot
 *  gate never marked. The hit's shotId binds the same nonce the
 *  shell claimed - a stashed meta means it DID hit a body. */
function wireHitClipFallback(ctx: NetCtx, shotId?: string): void {
  if (!shotId) {return;}
  const meta = clipMetaForShot(shotId);
  if (!meta) {return;}
  const dm = ctx.deps.lazyDemoManager?.();
  if (dm?.isRecording) {
    dm.autoClipOnHit(meta.age, 0.2, undefined, undefined, undefined, {
      weapon: meta.displayName, distance: meta.distance,
      score: shotScore(computeAccuracy(meta.hitAccuracy, meta.directHit), meta.distance, meta.age, meta.weaponType),
    });
  }
}

/** Every credited hit lands in the demo - demodiff pairs it 1:1 with
 *  the server's own playerHit edge; a missing one is a dropped wire
 *  event (the "no missing damage" oracle). */
function recordWireHitDemo(ctx: NetCtx, shooterId: string, targetId: string, damage: number): void {
  const { deps, nm } = ctx;
  const hitPos = targetId === nm().getLocalPlayerId()
    ? deps.lazyPlayer().pos
    : (deps.world.remotePlayers.get(targetId)?.pos ?? deps.lazyPlayer().pos);
  deps.lazyDemoManager?.()?.recordPlayerHit(shooterId === 'environment' ? null : shooterId, targetId, damage, hitPos);
}

/** Our own shot echoed back: hitmarker + damage number unless the client
 *  already predicted it (double-paint reads as double damage). */
function confirmLocalHit(ctx: NetCtx, targetId: string, damage: number, predicted?: boolean): void {
  const { deps, nm } = ctx;
  // Authority-simmed shells never run the client's predict path, so
  // the damage number has to live on the echo or it never appears.
  // Tint it like the prediction would have been: color is weapon
  // identity, not lane - a hardcoded echo yellow next to the weapon's
  // own color read as random noise on one gun (autocannon orange vs
  // yellow, 2026-12-14). Attribution is the shooter's last-fired weapon:
  // the echo lands inside a few hundred ms of the pull, so a mid-flight
  // swap mistinting is the negligible edge.
  const rp = deps.world.remotePlayers.get(targetId);
  if (rp && !predicted) {
    const wt = lastWeaponByPlayer.get(nm().getLocalPlayerId())?.wt;
    const color = (wt === undefined ? undefined : getProjectileConfig(wt)?.damageColor) ?? '#ffe08a';
    deps.lazyDamageNumbers().spawn(rp.pos, damage, color, deps.lazyCamera());
  }
  deps.lazyHud().showHitMarker();
  sfx.hitMarker(false);
}

/** A hit landing on a seat the client already calls dead: either noise
 *  on a confirmed corpse, or proof the prediction died early (revive) -
 *  except a lethal edge (health<=0), where the kill wire is one tick
 *  behind and reviving into a 0hp body would zombie the seat. */
function deadSeatHit(ctx: NetCtx, shooterId: string, damage: number, health: number): void {
  const { deps } = ctx;
  const player = deps.lazyPlayer();
  if (player.deadConfirmedByWire) {
    // A confirmed hit on a corpse means the wire thinks we died later
    // than the sim did - worth surfacing, it moves kill credit too.
    deps.logger.warn(`playerHit on dead local player: ${damage} from ${shooterId}`);
    return;
  }
  if (health <= 0) {return;} // lethal edge - the kill wire owns the death
  // Predicted death, never wire-confirmed - the server says we're
  // alive and this hit IS the proof. Un-die to its health so the
  // seat un-bricks instead of desyncing isDead until a kill lands.
  deps.logger.warn(`playerHit on predicted-dead local - reviving to server hp ${health} (was dead to ${shooterId})`);
  player.isDead = false;
  player.health = health;
  deps.lazyHud().show();
  deps.lazyHud().setDeathOverlay(false);
}


/** Victim-side WYSIWYG probe: nearest shell of this shooter vs my body
 *  at the instant the damage landed. world.projectiles holds the REMOTE
 *  replicas (registry.byId is own shells only - scanning it measured
 *  nothing, the all-noshell victimhit population). Corpses cover the
 *  death-ordering gap: shells die AT the victim, so the destroy edge
 *  usually reaps the replica before the hit edge runs. */
const _hitEpochPos = new THREE.Vector3();
/** Victim position for hit forensics: server-stamped hit epoch when the
 *  snapshot buffer has it, current position only when the edge carries
 *  no server clock. Post-hit knockback must not become fake hitreg gap. */
const HIT_EPOCH_MAX_SPAN_MS = 75; // nominal victim brackets are 50ms; wider means a missing snapshot, not interpolable truth
function hitEpochCovered(vic: { wireServerMs?: number; ghostSpanAt?(serverMs: number): number | undefined }, serverMs: number): boolean {
  // sampleAt extrapolates off the newest snapshot or clamps before the
  // oldest when asked outside the buffer. That is useful for aim paint,
  // but hitreg proof may not measure fiction: no tight straddling wire
  // truth means the row is coverage artifact, never conviction.
  if (vic.ghostSpanAt !== undefined) {
    const span = vic.ghostSpanAt(serverMs);
    return span !== undefined && span <= HIT_EPOCH_MAX_SPAN_MS;
  }
  return vic.wireServerMs === undefined || serverMs <= vic.wireServerMs;
}

export function hitEpochScanPos(vic: { pos: THREE.Vector3; wireServerMs?: number; ghostSpanAt?(serverMs: number): number | undefined; sampleGhostAt(serverMs: number, out: THREE.Vector3): boolean }, serverMs: number | undefined, out: THREE.Vector3): THREE.Vector3 {
  return serverMs !== undefined && hitEpochCovered(vic, serverMs) && vic.sampleGhostAt(serverMs, out) ? out : vic.pos;
}

/** Server hit validation does not read the raw wire eye for grounded victims:
 *  rewindPos lifts them to the same L0 chord their renderer draws. Victimhit
 *  proof must measure that validation ghost, not a raw snapshot position that
 *  can sit meters lower inside a gully. */
export function liftValidationGhost(pos: THREE.Vector3, cap: ScanCapsule | undefined): void {
  const hf = getHeightfield();
  if (!hf || !cap) {return;}
  const smooth = hmHeight(hf, pos.x, pos.z);
  if (pos.y - cap.eye > smooth + 0.5) {return;}
  const floor = Math.max(smooth, hmChord(hf, pos.x, pos.z)) + cap.eye;
  if (pos.y < floor) {pos.y = floor;}
}

function validationScanPos(pos: THREE.Vector3, cap: ScanCapsule | undefined): THREE.Vector3 {
  const out = pos.clone();
  liftValidationGhost(out, cap);
  return out;
}
let lastKbAt = -Infinity;
let lastRespawnAt = -Infinity;
let lastWarnKey = '';
let lastWarnAt = 0;
let exactHits = 0;
let exactMisses = 0;

let victimScanCount = 0;
function victimRenderGap(deps: NetCtx['deps'], victimId: string | undefined): number | undefined {
  const vic = victimId === undefined ? undefined : deps.world.remotePlayers.get(victimId);
  return vic?.pos.distanceTo(vic.wirePosition);
}

function victimContext(deps: NetCtx['deps'], victimId: string | undefined): string | undefined {
  if (victimId === undefined) {return undefined;}
  const tag = victimId.slice(-4);
  const vic = deps.world.remotePlayers.get(victimId);
  if (!vic) {return `${tag} missing`;}
  const vv = vic.vel; // position-delta velocity spikes to thousands after knockback teleports; server velocity is the meaningful diagnostic
  const spd = Math.hypot(vv.x, vv.y, vv.z);
  const wireAge = vic.lastUpdateTime > 0 ? Date.now() - vic.lastUpdateTime : -1;
  const renderGap = vic.pos.distanceTo(vic.wirePosition);
  const now = Date.now();
  const deathAge = vic.lastDeathAt > 0 ? now - vic.lastDeathAt : -1;
  const respawnAge = vic.lastRespawnAt > 0 ? now - vic.lastRespawnAt : -1;
  return `${tag} dead${vic.isDead ? 1 : 0} spd${spd.toFixed(1)} wa${wireAge} rg${renderGap.toFixed(1)} vl${Math.round(vic.viewLagMs)} rd${Math.round(vic.renderDelayMs)} da${deathAge} ra${respawnAge}`;
}

type ScanCapsule = ReturnType<typeof classCapsule>;
type VictimScanOpts = { localId?: string; hitShotId?: string; gd?: number; victimId?: string; lane?: 'self' | 'remote'; serverMs?: number; sm?: boolean; ep?: boolean; hitLane?: string; br?: number; cap?: ScanCapsule };

function victimScanCapsule(deps: NetCtx['deps'], opts: VictimScanOpts): ScanCapsule {
  const vic = opts.victimId === undefined ? undefined : deps.world.remotePlayers.get(opts.victimId);
  return classCapsule(vic?.armorClass ?? (opts.localId === undefined ? undefined : deps.lazyPlayer().armorClass));
}

/** Distance from a shell center to the victim capsule surface. Server
 *  contact tests measure capsule-axis distance; raw shell-to-eye meters
 *  manufacture 1-2m of vertical/body-width artifact before hitreg even
 *  enters the picture. */
function victimSurfaceDist(x: number, y: number, z: number, pos: THREE.Vector3, cap?: ScanCapsule): number {
  if (!cap) {return Math.hypot(x - pos.x, y - pos.y, z - pos.z);}
  const dxz = Math.hypot(x - pos.x, z - pos.z);
  const dy = Math.max(0, Math.abs(y - (pos.y + cap.centerOff)) - cap.half);
  return Math.max(0, Math.hypot(dxz, dy) - cap.radius);
}

function noteVictimScanLane(hitLane: string | undefined): void {
  parityProbes.victimScanTotal = (parityProbes.victimScanTotal ?? 0) + 1;
  if (hitLane === undefined) {parityProbes.victimScanLaneNo = (parityProbes.victimScanLaneNo ?? 0) + 1;}
  else {parityProbes.victimScanLaneYes = (parityProbes.victimScanLaneYes ?? 0) + 1;}
}

function victimScanDebugViz(deps: NetCtx['deps'], shooterId: string, pos: THREE.Vector3, hitShotId: string | undefined): void {
  if ((!debugOverlaysOn() && !urlParams.debug) || deps.world.playbackMode) {return;}
  const exactC = hitShotId ? corpseByShotId(shooterId, hitShotId, pos.x, pos.y, pos.z) : undefined;
  const c = exactC ?? nearestShellCorpse(shooterId, pos.x, pos.y, pos.z);
  const shellPos = c && c.x !== undefined ? new THREE.Vector3(c.x, c.y ?? 0, c.z ?? 0) : null;
  spawnHitPair(deps.lazyScene(), pos.clone(), shellPos);
}

function victimProxScan(deps: NetCtx['deps'], shooterId: string, pos: THREE.Vector3, opts: VictimScanOpts): void {
  victimScanCount += 1;
  noteVictimScanLane(opts.hitLane);
  if (victimScanCount <= 3 || victimScanCount % 25 === 0) {deps.logger.info(`victimhit scan #${victimScanCount} shotId=${opts.hitShotId ?? 'NONE'} shooter=${shooterId}`);}
  const cap = victimScanCapsule(deps, opts);
  const scanPos = validationScanPos(pos, cap);
  const scan = scanNearestShell(deps, shooterId, scanPos, opts.hitShotId, cap);
  opts.cap = cap;
  noteScanCensus(deps, shooterId, scanPos, scan, { hitShotId: opts.hitShotId, gd: opts.gd, victimId: opts.victimId, lane: opts.lane, serverMs: opts.serverMs, hitLane: opts.hitLane, cap, sm: opts.sm, ep: opts.ep, vc: victimContext(deps, opts.victimId), vr: victimRenderGap(deps, opts.victimId) },
    (resolved, at) => maybeWarnVictimHit(deps, shooterId, at, resolved, opts.localId, opts.hitShotId));
  // Backquote debug viz: victim + hitting-shell centers joined by a line.
  // Exact corpse when the id matches, nearest otherwise - same chain the
  // scan uses, so the picture IS the measurement.
  victimScanDebugViz(deps, shooterId, scanPos, opts.hitShotId);
}

export interface ShellScan { best: number; bestWt: number | undefined; src: string; shellCount: number; shell?: string; truthD?: number; renderOff?: number; bestAge?: number; tx?: number; ty?: number; tz?: number; contactT?: number; contactBackMs?: number; pop?: string }

/** Weapons the victimhit scan can never attribute: multi-stage carriers
 *  (MRV airburst, RemoteRailgun mid-flight discharge) detonate their
 *  damage stage AWAY from the carrier corpse, and burst fans share one
 *  shotId across every pellet (RoomProjectiles: one pull = one nonce) -
 *  an exact match can land on any sibling that died anywhere, so the
 *  corpse distance means nothing either way. */
function victimhitUnreliableWt(wt: number | undefined): boolean {
  if (wt === undefined) {return false;}
  if (wt === 24 || wt === 28 || wt === 29) {return true;}
  return (getWeaponStats(wt)?.burst ?? 1) > 1;
}

function terminalMissUnattributable(scan: ShellScan, hitShotId: string): boolean {
  if (scan.src !== 'exact-miss') {return false;}
  const missWt = scan.bestWt ?? wtForShot(hitShotId);
  const stats = missWt === undefined ? undefined : getWeaponStats(missWt);
  // A burst fan shares one shotId across every pellet, so a missing
  // exact corpse proves nothing about the pellet that actually hit.
  // Bodyless beams/melee never mint a shell corpse at all; the projectile
  // census cannot measure their hitscan sweep either way.
  return victimhitUnreliableWt(missWt) || stats?.stick === true || stats?.pierce === true || (stats !== undefined && stats.speed <= 0);
}

/** Census d-value for one scan. Negative tags are correct-by-design
 *  non-measurements the census drops: -2 blast-attributed noshell (mine
 *  trips), -3 no shotId on the hit edge (melee/hitscan mint no shell),
 *  -4 unattributable weapon (multi-stage carrier, bodyless hitscan/melee,
 *  or a burst fan whose pellets share one shotId - the exact match can
 *  marry any sibling corpse), -5 exact non-pierce shell still live because the hit edge
 *  outran terminal lifecycle. Positive = server-terminal truth when the
 *  corpse carries it, otherwise shell-vs-victim render distance. */
export function scanCensusD(scan: ShellScan, hitShotId: string | undefined, pos: { x: number; y: number; z: number }): number {
  // Terminal server truth is the hitreg measurement. The replica's late
  // render position can overshoot that truth without making the server
  // hit wrong; renderOff carries that visual-replication defect separately.
  if (hitShotId === undefined) {return -3;}
  if (scan.best !== Infinity) {
    // A client-predicted body/terrain pop is a render replica artifact until
    // the authority's gone edge lands; it is never server-terminal proof.
    if (scan.src === 'exact' && scan.pop !== undefined && scan.pop !== 'wire' && scan.contactT === undefined) {return -6;}
    return victimhitUnreliableWt(scan.bestWt) ? -4 : scan.truthD ?? scan.best;
  }
  if (terminalMissUnattributable(scan, hitShotId)) {return -4;} // attached/piercing shells have no consumed-hit corpse by design
  if (scan.src === 'exact-pierce') {return -4;} // piercing shells correctly keep flying - no terminal hit geometry exists
  if (scan.src === 'exact-live') {return -5;} // hit outran terminal gone - ordering artifact, not geometry
  return nearestBlastEvent(pos.x, pos.y, pos.z) < 10 ? -2 : -1;
}

/** Census row for one scan. The artifact gates live here, same rule as
 *  the warn path: a knockback edge in the last 400ms already flung the
 *  body (blast shoves move it 10-30m), and a respawn in the last 600ms
 *  means pos is the new spawn, not the hit site - both make shell-vs-
 *  victim distance meaningless, so recording them poisons the census
 *  with artifact. Frame-stall rows count as quarantined, never as
 *  divergence. */
function inferredVictimWt(shooterId: string, hitShotId: string | undefined): number | undefined {
  return wtForShot(hitShotId) ?? lastWeaponByPlayer.get(shooterId)?.wt;
}

export function exactHitEpochMs(serverMs: number, contactT: number, contactBackMs?: number): number {
  return serverMs - (contactBackMs ?? (1 - contactT) * SERVER_TICK_MS);
}

interface ContactEpochScanCtx { victimId?: string; serverMs?: number; hitLane?: string }

function refineScanAtContactEpoch(deps: NetCtx['deps'], epoch: ContactEpochScanCtx, cap: ScanCapsule | undefined, scan: ShellScan, pos: THREE.Vector3): { scan: ShellScan; pos: THREE.Vector3; exact: boolean } {
  const { victimId, serverMs, hitLane } = epoch;
  const vic = victimId === undefined ? undefined : deps.world.remotePlayers.get(victimId);
  const directLane = hitLane === 'body' || hitLane === 'wake' || hitLane === 'topup';
  if (!vic || serverMs === undefined || scan.contactT === undefined || scan.tx === undefined || !directLane) {return { scan, pos, exact: false };}
  const exactMs = exactHitEpochMs(serverMs, scan.contactT, scan.contactBackMs);
  const out = new THREE.Vector3();
  if (!hitEpochCovered(vic, exactMs) || !vic.sampleGhostAt(exactMs, out)) {return { scan, pos, exact: false };}
  liftValidationGhost(out, cap);
  const truthD = victimSurfaceDist(scan.tx, scan.ty ?? 0, scan.tz ?? 0, out, cap);
  // The corpse identity came from exact shotId; only its victim-relative
  // geometry changes when the terminal edge discloses WHEN inside the
  // tick contact happened. best follows truth here because scanCensusD
  // prefers truthD and the warn path reads best.
  return { scan: { ...scan, best: truthD, truthD }, pos: out, exact: true };
}

export function contactEpochRetryNeeded(deps: NetCtx['deps'], victimId: string | undefined, serverMs: number | undefined, hitLane: string | undefined, scan: ShellScan, epoch: { exact: boolean; covered: boolean | undefined }): boolean {
  if (epoch.exact || victimId === undefined || serverMs === undefined || deps.world.remotePlayers.get(victimId) === undefined) {return false;}
  const directLane = hitLane === 'body' || hitLane === 'wake' || hitLane === 'topup';
  if (directLane && scan.contactT !== undefined && scan.tx !== undefined) {return true;}
  // Hit edges can outrun the victim snapshot for the tick-end frame they
  // name. Splash lanes measure that endpoint rather than contactT, so an
  // uncovered first scan is ordering-pending regardless of lane.
  return epoch.covered === false;
}

function retryScanPos(deps: NetCtx['deps'], victimId: string | undefined, serverMs: number | undefined, fallback: THREE.Vector3): THREE.Vector3 {
  const vic = victimId === undefined ? undefined : deps.world.remotePlayers.get(victimId);
  if (!vic || serverMs === undefined) {return fallback;}
  const out = new THREE.Vector3();
  // The hit edge can outrun the same-tick victim snapshot. The delayed
  // retry exists for ordering, so resample after that snapshot lands
  // instead of freezing the first extrapolated victim position.
  return hitEpochScanPos(vic, serverMs, out).clone();
}

function epochCoverageNow(deps: NetCtx['deps'], victimId: string | undefined, serverMs: number | undefined, fallback: boolean | undefined): boolean | undefined {
  const vic = victimId === undefined ? undefined : deps.world.remotePlayers.get(victimId);
  return vic && serverMs !== undefined ? hitEpochCovered(vic, serverMs) : fallback;
}

function epochSpanNow(deps: NetCtx['deps'], victimId: string | undefined, serverMs: number | undefined, scan: ShellScan, hitLane: string | undefined): number | undefined {
  const vic = victimId === undefined ? undefined : deps.world.remotePlayers.get(victimId);
  if (!vic || serverMs === undefined) {return undefined;}
  const directLane = hitLane === 'body' || hitLane === 'wake' || hitLane === 'topup';
  const epochMs = directLane && scan.contactT !== undefined ? exactHitEpochMs(serverMs, scan.contactT, scan.contactBackMs) : serverMs;
  return (vic as { ghostSpanAt?(serverMs: number): number | undefined }).ghostSpanAt?.(epochMs);
}

function noteScanCensus(deps: NetCtx['deps'], shooterId: string, pos: THREE.Vector3, scan: ShellScan, opts: VictimScanOpts & { vc?: string; vr?: number }, afterScan?: (scan: ShellScan, pos: THREE.Vector3) => void): void {
  const { hitShotId, gd, vc, vr, lane, cap, sm, ep, hitLane, victimId, serverMs, br } = opts;
  // lastKb/lastRespawn are LOCAL-body lifecycle clocks (wireKnockback is
  // victim-only). Suppressing remote-victim scans with them starves the
  // census exactly when a crowded room produces useful bot-vs-bot volume.
  if (lane !== 'remote' && (performance.now() - lastKbAt < 400 || performance.now() - lastRespawnAt < 600)) {return;}
  // Ordering-gap retry: the hit edge can land BEFORE the destroy edge
  // of the same death (they travel as separate messages), so an exact-
  // miss or noshell at scan time may just mean the corpse is not
  // recorded YET. Defer the census row 150ms and rescan once - the
  // corpse ring window is 400ms, the retry sits well inside it. Only
  // shotId-carrying misses qualify: anything else already measured
  // something meaningful (or correctly nothing).
  if (hitShotId === undefined || (scan.best !== Infinity && scan.src === 'exact')) {
    const rfn = refineScanAtContactEpoch(deps, { victimId, serverMs, hitLane }, cap, scan, pos);
    if (!contactEpochRetryNeeded(deps, victimId, serverMs, hitLane, scan, { exact: rfn.exact, covered: ep })) {
      noteVictimHitProx({ d: scanCensusD(rfn.scan, hitShotId, rfn.pos), shooter: shooterId, wt: rfn.scan.bestWt, sa: rfn.scan.bestAge, sm, es: epochSpanNow(deps, victimId, serverMs, scan, hitLane), ep: epochCoverageNow(deps, victimId, serverMs, ep), eh: rfn.exact, ct: rfn.scan.contactT, cb: rfn.scan.contactBackMs, td: rfn.scan.truthD, ro: rfn.scan.renderOff, hl: hitLane, br, bd: deps.explosionTracker.nearestBlast(rfn.pos.x, rfn.pos.y, rfn.pos.z, 500, shooterId), gd, src: rfn.scan.src, q: stalledRecently(), lane, iwt: rfn.scan.bestWt === undefined ? inferredVictimWt(shooterId, hitShotId) : undefined, vc, vr, sc: rfn.scan.shell });
      afterScan?.(rfn.scan, rfn.pos);
      return;
    }
  }
  const victimNow = pos.clone();
  setTimeout(() => {
    const retryPos = validationScanPos(retryScanPos(deps, victimId, serverMs, victimNow), cap);
    const retry0 = scanNearestShell(deps, shooterId, retryPos, hitShotId, cap);
    const rfn = refineScanAtContactEpoch(deps, { victimId, serverMs, hitLane }, cap, retry0, retryPos);
    noteVictimHitProx({ d: scanCensusD(rfn.scan, hitShotId, rfn.pos), shooter: shooterId, wt: rfn.scan.bestWt, sa: rfn.scan.bestAge, sm, es: epochSpanNow(deps, victimId, serverMs, scan, hitLane), ep: epochCoverageNow(deps, victimId, serverMs, ep), eh: rfn.exact, ct: rfn.scan.contactT, cb: rfn.scan.contactBackMs, td: rfn.scan.truthD, ro: rfn.scan.renderOff, hl: hitLane, br, bd: deps.explosionTracker.nearestBlast(rfn.pos.x, rfn.pos.y, rfn.pos.z, 500, shooterId), gd, src: rfn.scan.src, q: stalledRecently(), lane, iwt: rfn.scan.bestWt === undefined ? inferredVictimWt(shooterId, hitShotId) : undefined, vc, vr, sc: rfn.scan.shell });
    afterScan?.(rfn.scan, rfn.pos);
  }, 150);
}

function corpseForScan(deps: NetCtx['deps'], shooterId: string, pos: THREE.Vector3, hitShotId: string | undefined) {
  // The corpse competes with live shells, not just backstops them: a
  // spamming shooter always has a fresh shell near their own muzzle, and
  // preferring it over the killing shell's corpse measured the WRONG
  // shell - the 54m victim-hit readings were exactly that artifact.
  let corpse = nearestShellCorpse(shooterId, pos.x, pos.y, pos.z);
  let src = 'live';
  // Exact-match first: the hit edge carries the killing shot's id, and
  // its corpse IS that shell - nearest-guessing on a spamming shooter
  // measures some random other bolt (the 70m wt3 artifact class).
  const exact = hitShotId ? corpseByShotId(shooterId, hitShotId, pos.x, pos.y, pos.z) : undefined;
  if (exact) {
    corpse = exact;
    src = 'exact';
    exactHits += 1;
    if (exactHits === 1 || exactHits % 50 === 0) {deps.logger.info(`victimhit exact-match #${exactHits} d=${exact.d.toFixed(1)}m`);}
  } else if (hitShotId) {
    exactMisses += 1;
    if (exactMisses === 1 || exactMisses % 50 === 0) {deps.logger.info(`victimhit exact-miss #${exactMisses}/${victimScanCount} shot=${hitShotId} ${corpseRingDebug(hitShotId)} hits=${exactHits}`);}
  }
  return { corpse, src };
}

function corpseTruthD(c: NonNullable<ReturnType<typeof corpseByShotId>>, victimPos: THREE.Vector3, cap?: ScanCapsule): number | undefined {
  return c.tx === undefined ? undefined : victimSurfaceDist(c.tx, c.ty ?? 0, c.tz ?? 0, victimPos, cap);
}

function corpseCtx(c: NonNullable<ReturnType<typeof corpseByShotId>>, victimPos: THREE.Vector3, cap?: ScanCapsule): string {
  const td = corpseTruthD(c, victimPos, cap) ?? Number.NaN;
  return `ca${Math.round(c.corpseAgeMs ?? -1)} sa${c.shellAge === undefined ? '-' : c.shellAge.toFixed(2)} ro${c.renderOff === undefined ? '-' : c.renderOff.toFixed(1)} pop${c.pop ?? '-'} ct${c.contactT === undefined ? '-' : c.contactT.toFixed(2)} cb${c.contactBackMs === undefined ? '-' : Math.round(c.contactBackMs)} td${Number.isFinite(td) ? td.toFixed(1) : '-'}`;
}

type ExactLiveCandidate = { d: number; wt: number | undefined; shell: string; age: number };
type ExactCorpse = NonNullable<ReturnType<typeof corpseByShotId>>;

function exactCorpseResult(corpse: ExactCorpse, shellCount: number, victimPos: THREE.Vector3, cap?: ScanCapsule): ShellScan {
  return { best: victimSurfaceDist(corpse.x ?? victimPos.x, corpse.y ?? victimPos.y, corpse.z ?? victimPos.z, victimPos, cap), bestWt: corpse.wt, src: 'exact', shellCount, shell: corpseCtx(corpse, victimPos, cap), truthD: corpseTruthD(corpse, victimPos, cap), renderOff: corpse.renderOff, bestAge: corpse.shellAge, tx: corpse.tx, ty: corpse.ty, tz: corpse.tz, contactT: corpse.contactT, contactBackMs: corpse.contactBackMs, pop: corpse.pop };
}

function exactLiveResult(exactLive: ExactLiveCandidate, shellCount: number): ShellScan {
  const livePierce = getWeaponStats(exactLive.wt ?? -1)?.pierce === true;
  return { best: Infinity, bestWt: exactLive.wt, src: livePierce ? 'exact-pierce' : 'exact-live', shellCount, shell: exactLive.shell, bestAge: exactLive.age };
}

function exactScanResult(exactLive: ExactLiveCandidate | undefined,
  exactSrc: string, corpse: ExactCorpse | undefined, shellCount: number, victimPos: THREE.Vector3, cap?: ScanCapsule): ShellScan {
  // Terminal truth wins over a still-flying replica. For non-pierce
  // shells an exact LIVE match after the server already paid the hit is
  // usually causal reordering: the volatile hit edge outran that shell's
  // terminal gone edge. Measuring it immediately convicts the network
  // with meters of phantom divergence (the 30-130m victimhit rows).
  const corpsePierce = corpse !== undefined && getWeaponStats(corpse.wt ?? -1)?.pierce === true;
  if (exactSrc === 'exact' && corpse && !corpsePierce) {return exactCorpseResult(corpse, shellCount, victimPos, cap);}
  if (exactLive) {return exactLiveResult(exactLive, shellCount);}
  if (corpsePierce) {return { best: Infinity, bestWt: corpse?.wt, src: 'exact-pierce', shellCount };}
  return { best: Infinity, bestWt: undefined, src: 'exact-miss', shellCount };
}

export function scanNearestShell(deps: NetCtx['deps'], shooterId: string, pos: THREE.Vector3, hitShotId?: string, cap?: ScanCapsule): ShellScan {
  let best = Infinity;
  let bestWt: number | undefined;
  let shellCount = 0;
  let exactLive: { d: number; wt: number | undefined; shell: string; age: number } | undefined;
  for (const p of deps.world.projectiles) {
    if (p.shooterId !== shooterId || p.dead) {continue;}
    shellCount += 1;
    const rp = p.rendered ?? p.pos;
    const d = victimSurfaceDist(rp.x, rp.y, rp.z, pos, cap);
    if (hitShotId !== undefined && p.shotId === hitShotId) {exactLive = { d, wt: p.config.weaponType, age: p.age, shell: `live sa${p.age.toFixed(2)} ro${p.renderOffset.length().toFixed(1)} pop${p.popClass ?? '-'} td${victimSurfaceDist(p.pos.x, p.pos.y, p.pos.z, pos, cap).toFixed(1)}` };}
    if (d < best) {best = d; bestWt = p.config.weaponType;}
  }
  const { corpse, src: exactSrc } = corpseForScan(deps, shooterId, pos, hitShotId);
  // A shotId-carrying hit is exact-attribution measurement or unknown -
  // never nearest-guess evidence. The giant fallback rows were random
  // sibling/spam shells married to the hit merely because the killing
  // shell's corpse had not landed (or had already aged out).
  if (hitShotId !== undefined) {return exactScanResult(exactLive, exactSrc, corpse, shellCount, pos, cap);}
  let src = exactSrc;
  let shell: string | undefined;
  if (corpse && corpse.d < best) {best = corpse.d; bestWt = corpse.wt; shell = corpseCtx(corpse, pos); if (src !== 'exact') {src = 'corpse';}}
  return { best, bestWt, src, shellCount, shell };
}

function attributeShellSrc(shooterId: string, localId: string | undefined, pos?: THREE.Vector3): string {
  // Attribution before alarm: environment damage (falls, hazards) never
  // has a shell; self-splash lives in the own-registry this scan can't
  // see. Both are correct-by-design, not replication gaps.
  if (shooterId === 'environment') {return 'env';}
  if (localId !== undefined && shooterId === localId) {return 'self';}
  // Deployable blasts (mine trips) pay damage with no shell in flight -
  // correct-by-design, not a replication gap. The mine radius (~6m) plus
  // victim motion inside the edge transit bounds the honest distance.
  if (pos && nearestBlastEvent(pos.x, pos.y, pos.z) < 10) {return 'blast';}
  return 'none';
}

/** True when a scan row convicts a real WYSIWYG break: an exact/corpse
 *  reading beyond the legit-geometry budget (splash-rim radius + rewind
 *  motion + margin), or a shotId-carrying hit with no shell anywhere
 *  while the shooter stands too far for melee. Unattributable-by-design
 *  weapons (multi-stage carriers, burst fans) never convict - same gate
 *  the census uses, so neither path counts the noise. */
function victimhitWarnable(best: number, src: string, bestWt: number | undefined, hitShotId: string | undefined, shooterD: number, spd: number): boolean {
  if (victimhitUnreliableWt(bestWt)) {return false;}
  // A splash hit at the blast envelope edge reads d = aoeRadius by design -
  // the shell died at blast center, the victim stands at the rim. Only a
  // corpse reading beyond radius + rewind budget + margin is a true break.
  const aoe = bestWt === undefined ? 0 : (getWeaponStats(bestWt)?.aoeRadius ?? 0);
  const thresh = Math.max(2, aoe + spd * 0.35 + 2);
  if (best > thresh && (src === 'corpse' || src === 'exact')) {return true;}
  // The Infinity branch needs a shotId to mean anything: shell-less
  // weapons (melee/lance/LG/repair beam) mint no corpse the scan could
  // ever find, so a noshell reading there is the correct state of the
  // world, not a replication gap.
  return best === Infinity && hitShotId !== undefined && shooterD > 5;
}

function victimhitLifecycleBlocked(localId: string | undefined, kbMs: number, rsMs: number): boolean {
  return localId !== undefined && (kbMs < 400 || rsMs < 600);
}

function maybeWarnVictimHit(deps: NetCtx['deps'], shooterId: string, pos: THREE.Vector3, scan: ShellScan, localId?: string, hitShotId?: string): void {
  if (scan.src === 'exact-live' || scan.src === 'exact-pierce') {return;} // ordering/correct-pierce artifact - never hit geometry
  const { best, bestWt } = scan;
  // Decompose big readings: corpse-sourced = shell genuinely died far
  // from me (WYSIWYG break); live-sourced = no corpse in window, we
  // measured a random in-flight shell (instrument artifact, not feel).
  // Melee classifier: a hit from a shooter inside arm's reach with no
  // shell anywhere is melee, not a replication gap - melee never spawns
  // a projectile, so src=none is correct-by-design there.
  const src = best === Infinity ? attributeShellSrc(shooterId, localId, pos) : scan.src;
  const rp = deps.world.remotePlayers.get(shooterId);
  const shooterD = rp ? rp.pos.distanceTo(pos) : -1;
  const me = deps.lazyPlayer();
  const spd = me.vel ? Math.hypot(me.vel.x, me.vel.z) : 0;
  if (!victimhitWarnable(best, src, bestWt, hitShotId, shooterD, spd)) {return;}
  // A knockback edge in the last 400ms flung the body before the scan -
  // blast shoves move corpses 10-30m, so those readings are artifact.
  // Same for a recent respawn: pos is the new spawn, not the hit site
  // (a late edge of a pre-death hit scanning post-respawn reads as the
  // full spawn teleport - the 30-200m exact/corpse tail). Suppress both.
  const kbMs = Math.round(performance.now() - lastKbAt);
  const rsMs = Math.round(performance.now() - lastRespawnAt);
  if (victimhitLifecycleBlocked(localId, kbMs, rsMs)) {return;}
  // Cluster bursts (MRV rain) land several near-identical edges in the same
  // ms - one warn per distinct reading, not six copies of it.
  const key = `${src}${bestWt}${Math.round(best)}`;
  if (key === lastWarnKey && performance.now() - lastWarnAt < 1500) {return;}
  lastWarnKey = key;
  lastWarnAt = performance.now();
  const inferWt = bestWt === undefined ? inferredVictimWt(shooterId, hitShotId) : undefined;
  const blastD = deps.explosionTracker.nearestBlast(pos.x, pos.y, pos.z, ExplosionTracker.SHOVE_GRACE_MS, shooterId);
  const line = `victimhit-big d=${best.toFixed(1)}m src=${src} wt=${bestWt}${inferWt === undefined ? '' : ` iwt=${inferWt}`} shot=${hitShotId ? 1 : 0} blastD=${Number.isFinite(blastD) ? blastD.toFixed(1) : '-'}m myspd=${spd.toFixed(1)} shooter=${shooterId} shells=${scan.shellCount} shooterD=${shooterD.toFixed(1)} kb=${kbMs}ms rs=${rsMs}ms`;
  // Every victimhit row is census decomposition for Alt+Q; even a finite
  // exact/corpse excess is one sample of a hitreg aggregate, not a console
  // incident by itself.
  deps.logger.info(line);
}

type SelfHitPlayer = { health: number; armor: number; isShielded: boolean; absorbShieldDamage(damage: number): void };

function adoptSelfHitVitals(player: SelfHitPlayer, health: number, armor: number | undefined): void {
  if (armor !== undefined && Number.isFinite(armor)) {player.armor = armor;}
  player.health = health;
}

function shieldedWireHit(ctx: NetCtx, player: SelfHitPlayer, shooterId: string, damage: number, health: number, lateHit: boolean): boolean {
  if (!player.isShielded) {return false;}
  const { deps } = ctx;
  player.absorbShieldDamage(damage);
  deps.lazyHud().showShieldDamage(deps.world.remotePlayers.get(shooterId)?.pos ?? null, damage);
  sfx.shieldHit();
  if (!lateHit) {player.health = health;}
  deps.logger.info(`Shield soaked ${damage} from ${shooterId} (health: ${health})`);
  return true;
}

/** playerHit on the LOCAL seat - corpse-revive, shield soak, hurt feedback. */
function wireHitSelf(ctx: NetCtx, shooterId: string, damage: number, health: number, opts?: { armor?: number; shotId?: string; gd?: number; lateHit?: boolean; serverMs?: number; hitLane?: string; br?: number }): void {
  const { deps } = ctx;
  const {logger} = deps;
  const player = deps.lazyPlayer();
  victimProxScan(deps, shooterId, player.pos, { localId: ctx.nm().getLocalPlayerId(), hitShotId: opts?.shotId, gd: opts?.gd, lane: 'self', serverMs: opts?.serverMs, hitLane: opts?.hitLane, br: opts?.br });
  if (player.isDead && opts?.lateHit !== true) {deadSeatHit(ctx, shooterId, damage, health);}
  // Late (reordered) hits are feedback-only: their stamped vitals predate
  // newer damage already adopted, so adopting health/armor would resurrect
  // them. The vitals echo converges truth within a beat regardless.
  const lateHit = opts?.lateHit === true;
  noteSelfHitHealth(health);
  // Shielded hits route to the energy tank (server kept health
  // unchanged) - the soak reads as a cyan flash + hum, not a grunt.
  if (shieldedWireHit(ctx, player, shooterId, damage, health, lateHit)) {return;}
  // Point the damage arc at the shooter's last known position
  deps.lazyHud().showDamage(deps.world.remotePlayers.get(shooterId)?.pos ?? null, damage);
  sfx.playerHurt();
  logger.info(`Local player hit for ${damage} damage by ${shooterId} (health: ${health})`);
  if (!lateHit) {adoptSelfHitVitals(player, health, opts?.armor);}
}

/** Overdue-stamp sweep: blastForce only sweeps when a NEW self shove
 *  lands, so without this an unechoed stamp sat for minutes and reported
 *  its kb-echo on the next blast, not on its own expiry.
 *  Starvation-tolerant expiry: a wire stall delays every echo, so a
 *  stamp younger than (horizon + current silence) can't have been
 *  refused yet - expiring it mid-stall strands the late echo into a
 *  raw apply (double-shove) AND logs a false kb-echo. */
function sweepKbStamps(deps: NetCtx['deps'], stamps: typeof deps.world.selfBlastStamps, now: number, kbHorizon: number): void {
  for (let i = stamps.length - 1; i >= 0; i -= 1) {
    if (now <= kbStampDeadline(stamps[i]!, kbHorizon)) {continue;}
    // Self-authored stamps are confirmation-free (the server skips
    // its self-shove for humans) - silent expiry; only remote-blast
    // predictions audit an echo that should have existed.
    if (!stamps[i]!.self) {
      const s = stamps[i]!;
      // Refused verdict - undo the predicted impulse: the drift already
      // integrated can't un-run, but reverting vel stops the phantom
      // shove from compounding into the next envelope eval.
      if (s.iv) {const v = deps.lazyPlayer().vel; if (v) {v.x -= s.iv.x; v.y -= s.iv.y; v.z -= s.iv.z;}}
      const wa = s.wireAt;
      // Echo arrived AND agrees - confirmed, not a miss. Same hole the
      // blastForce settle had, in this copy: wire-pop shells never run
      // the consume path, so confirmed stamps expired as offM~0 noise.
      if (wa && Math.hypot(s.x - wa.x, s.y - wa.y, s.z - wa.z) < 6) {stamps.splice(i, 1); continue;}
      const kind = s.pid && !wa ? 'kb-pop-div' : 'kb-echo';
      parityMiss(kind, kbMissFields(s, now));
    }
    stamps.splice(i, 1);
  }
}

/** Consume window = the stamp's own settle horizon (700ms in
 *  blastForce) - a 400ms+ echo is still THIS blast, and a stale
 *  window double-shoves then reports a false kb-echo on expiry.
 *  Identity = center+time; force only DISAMBIGUATES candidates. The
 *  wire force is the server's rewind-epoch applied impulse - under
 *  latency the boundary-falloff prediction differs legitimately, and
 *  a hard <0.5 veto orphans the match (double-shove + a false
 *  kb-echo expiry + the echo re-warned as kb-unpredicted).
 *  Center window widened 8→18m: the stamped center is the replica's
 *  painted blast point - with trajDiv p95 ~25m the wire's detonation
 *  center can sit well outside it. A miss here double-shoves (predicted
 *  impulse + full wire impulse) AND orphans the stamp into a false
 *  kb-echo. Force disambiguates two same-window blasts. */
function matchKbStamp(stamps: NetCtx['deps']['world']['selfBlastStamps'], position: { x: number; y: number; z: number }, force: number, now: number, kbHorizon: number): number {
  const cands: number[] = [];
  for (let k = 0; k < stamps.length; k += 1) {
    const s = stamps[k]!;
    if (now <= kbStampDeadline(s, kbHorizon) && Math.hypot(s.x - position.x, s.y - position.y, s.z - position.z) < 18) {cands.push(k);}
  }
  const i = cands.length === 0 ? -1
    : cands.reduce((a, b): number => Math.abs((stamps[a]!.f ?? force) - force) <= Math.abs((stamps[b]!.f ?? force) - force) ? a : b);
  if (i !== -1) {return i;}
  // Unambiguous fallback: exactly ONE pending stamp in the horizon -
  // the wire echo has to be its pair regardless of how far the replica's
  // painted center diverged (>18m in the trajDiv tail). Not consuming
  // here is the physical double-shove + a false kb-echo expiry; with
  // 2+ pending the attribution genuinely can't be called, so hold.
  const pending = stamps.filter((s): boolean => now <= kbStampDeadline(s, kbHorizon));
  return pending.length === 1 ? stamps.indexOf(pending[0]!) : -1;
}

/** Wire knockback/pull → local impulse - prediction-stamp consumption,
 *  residual top-up, unpredicted-shove ledger. */
function wireKnockback(ctx: NetCtx, position: { x: number; y: number; z: number }, force: number, pull?: boolean, yank?: boolean): void {
  const { deps, networkManager } = ctx;
  if (deps.world.playbackMode) {return;}
  lastKbAt = performance.now(); // replay owns the camera's body
  inv('wire-knockback-finite', finiteVec(position) && Number.isFinite(force), { position, force });
  if (!finiteVec(position) || !Number.isFinite(force)) {return;}
  // Already predicted this blast locally at detonation - the echo would
  // double the shove. Consume the stamp and drop the message.
  const stamps = deps.world.selfBlastStamps;
  const now = performance.now();
  const kbHorizon = kbEchoHorizon(networkManager.serverPingMs ?? networkManager.getPing(), networkManager.msSinceLiveRx());
  sweepKbStamps(deps, stamps, now, kbHorizon);
  // Yanks never pair with a blast stamp - the rope pull is not a blast,
  // so letting it consume a pending stamp orphans the real blast echo
  // into a double-shove + a false kb-echo expiry.
  const i = yank ? -1 : matchKbStamp(stamps, position, force, now, kbHorizon);
  if (i !== -1) { consumeKbStamp(deps, stamps, i, position, force, { pull, yank }); return; }
  applyUnpredictedKb(ctx, position, force, now, pull, yank);
}

/** Same blast, already predicted - but the wire carries the server's
 *  applied impulse, which wins. Residual-only: a positive delta tops
 *  up the prediction; an overshoot is left to the shadow correction
 *  (impulses can't be un-applied through this path). */
function consumeKbStamp(deps: NetCtx['deps'], stamps: NetCtx['deps']['world']['selfBlastStamps'], i: number, position: { x: number; y: number; z: number }, force: number, kind: { pull?: boolean; yank?: boolean }): void {
  const delta = force - (stamps[i]!.f ?? force);
  stamps.splice(i, 1);
  if (delta > 0.5) {
    const dpos = new THREE.Vector3(position.x, position.y, position.z);
    const player = deps.lazyPlayer();
    if (kind.pull) {player.applyPull(dpos, delta, kind.yank);} else {player.applyKnockback(dpos, delta);}
  }
}

/** No stamp matched: a blast we RENDERED but never predicted a shove
 *  from - client-side envelope/occlusion disagreed with the server's
 *  rewind, or the boom had no replica at all (tripped mine). The impulse
 *  is still law; it just isn't an anomaly, and the explosion already
 *  painted. Only a shove with no blast anywhere near earns the log +
 *  phantom FX. */
function applyUnpredictedKb(ctx: NetCtx, position: { x: number; y: number; z: number }, force: number, now: number, pull?: boolean, yank?: boolean): void {
  const { deps, networkManager } = ctx;
  const {logger} = deps;
  const from = new THREE.Vector3(position.x, position.y, position.z);
  const seen = deps.explosionTracker.getRecentExplosions()
    // 800ms was too tight: wire shove echoes systematically land ~1s
    // after the stamped blast (kb-echo ageMs ~1014-3016 observed), so a
    // legit remote blast expired out of the window and every shove read
    // as an orphan - warn + phantom boom on top of the real one.
    .some((e): boolean => Date.now() - e.timestamp < ExplosionTracker.SHOVE_GRACE_MS && e.position.distanceTo(from) < 12)
    // A triggered mine's blast has no projectile replica and its
    // deployDown races the echo - a live mine nearby IS the blast.
    || deps.entities().deployables.mineNear(from, 12);
  // A rope-dart yank IS an unpredicted shove by design (the reeled
  // victim never predicted a blast) - no phantom boom, no ledger entry.
  if (!seen && !yank) {
    // Blast edge may simply trail the knockback under jitter - hold the
    // shove; addExplosion redeems it. Only an expiry warns.
    deps.explosionTracker.shoveArrived(position.x, position.y, position.z, force, Boolean(pull));
    logger.info(`Knockback applied without prediction stamp`, { pos: position, force, pull });
    // Radius isn't on the wire; force is the only size signal we get.
    deps.lazyEffects().spawnExplosion(from, Math.max(1.5, Math.min(5, force / 8)), 12);
  }
  // Sweeps happen on each knockback - a shove whose blast never landed
  // in grace is the real invisible-force anomaly. Join-race leftovers
  // (echoes older than our prediction window) can't be "unpredicted".
  for (const s of deps.explosionTracker.expiredShoves(Date.now())) {
    // Join-race leftovers can't be "unpredicted"; same for the rebase
    // window - remote shells the volatile purge dropped can never have
    // stamped a prediction, so their wire shoves are designed backlog.
    if (networkManager.msSinceConnect() > 2000 && msSinceRebase() > 4000) {
      parityMiss('kb-unpredicted', { x: Math.round(s.x), y: Math.round(s.y), z: Math.round(s.z), force: Math.round(s.force * 10) / 10, pull: s.pull });
    }
  }
  // Record the raw application: the echo can beat its blast's replica
  // explode (handlers run on arrival, the predicted blast waits for
  // the next projectile tick) - a delayed predicted shove at this
  // same center must then skip, or the blast lands twice.
  const rkb = deps.world.recentKb;
  rkb.push({ x: position.x, y: position.y, z: position.z, t: now, f: force });
  if (rkb.length > 8) {rkb.shift();}
  const player = deps.lazyPlayer();
  if (pull) {
    player.applyPull(from, force, yank);
  } else {
    player.applyKnockback(from, force);
  }
}

/** The server never spawned this shell - the predicted fake must die
 *  silently or it flies on and explodes solo (the ghost-shot class).
 *  Fan pulls reject under the PULL nonce: pellets keyed their own
 *  shotIds, so the pull id only resolves through unbound fan slots
 *  (a rejected intent never echoes creates, so nothing bound yet). */
function killPredictedShell(deps: NetCtx['deps'], shotId: string | undefined): void {
  if (!shotId) {return;}
  const shell = deps.world.projectileRegistry.byShotId.get(shotId);
  if (shell && !shell.dead) {shell.dead = true;}
  if (shell) {return;}
  for (const [slot, pellet] of deps.world.projectileRegistry.byFanSlot) {
    if (slot.startsWith(`${shotId}#`) && !pellet.dead) {pellet.dead = true;}
  }
}

/** Rejected-claim handler factory - owns the class-resync throttle.
 *  A predicted self-blast that never happened server-side leaves our
 *  health low until the next real event; adopt the server's value so
 *  state-hash health checks stop screaming desync. */
function makeShotRejectedHandler(ctx: NetCtx, networkManager: NetCtx['networkManager']): NonNullable<NetCtx['networkManager']['onShotRejected']> {
  const { deps } = ctx;
  let lastClassResync = 0;
  return (reason, _targetId, weaponType, health, shotId, armorClass): void => {
    if (deps.world.playbackMode) {return;}
    const player = deps.lazyPlayer();
    killPredictedShell(deps, shotId);
    networkManager.noteShotEcho(shotId); // a verdict closes the retry ledger even when it refuses the shot
    // A dead-shooter verdict is authoritative death-state truth too: a
    // missed/late kill edge must not leave the seat visibly alive and
    // reject-spamming the whole respawn window. Leave deadConfirmedByWire
    // false - a later non-lethal hit remains proof of the opposite race.
    if (reason.endsWith('shooter dead') && !player.isDead) {
      player.isDead = true;
      deps.lazyHud().hide();
      deps.lazyHud().setDeathOverlay(true);
    }
    // The authority says this pick is illegal for the seat - a stale
    // slot keeps spam-rejecting every pull for the rest of the life.
    // Unshoulder it to the class fallback once and the next pull fires
    // something legal. unshoulderLiveSlot, not setLoadoutSlot: a banked
    // class swap would redirect the write into pendingLoadout and the
    // live gun never heals. Wire reasons are `${kind}: ${reason}` -
    // endsWith so a future kind prefix can't silently dead-code this scrub.
    if ((reason.endsWith('class-locked weapon') || reason.endsWith('weapon outside kit')) && weaponType !== undefined) {
      // A weapon the live tier CAN shoulder still rejected = the seat's
      // enforced tier isn't the one we're wearing (a dropped classUpdate
      // left the ends disagreeing). Adopt the seat tier BEFORE choosing a
      // fallback, or the scrub picks legality for the wrong chassis.
      // armorClass keeps the pick: it's the respawn intent, not the seat.
      const seatCls = wireArmorClass(armorClass);
      if (seatCls && seatCls !== player.appliedClass) {
        player.armory.applyPendingClass(seatCls);
      }
      for (let i = 0; i < player.loadout.length; i += 1) {
        if (weaponDef(player.loadout[i]).weaponType === weaponType) {
          player.armory.unshoulderLiveSlot(i);
          break;
        }
      }
      // The authority's bank may have missed the pick - re-claim it so
      // the next respawn tries the same tier again. Throttled: a locked
      // spray rejects per pull.
      const now = performance.now();
      if (now - lastClassResync > 2000) {
        lastClassResync = now;
        networkManager.sendClassUpdate(player.armorClass);
      }
    }
    if (health !== undefined && Number.isFinite(health) && !player.isDead) {player.health = health;}
  };
}


/** Hit feedback, knockback, reconciliation, kills - the damage wire. */
function wirePlayerCombat(ctx: NetCtx): void {
  const { deps, networkManager, nm } = ctx;
  const {logger} = deps;

  // oxlint-disable-next-line max-params -- wire handler arity is the sender's contract
  networkManager.onPlayerHit = ((shooterId: string, targetId: string, damage: number, health: number, armor: number | undefined, predicted: boolean | undefined, shotId: string | undefined, gd: number | undefined, lateHit: boolean | undefined, serverMs?: number, hitLane?: string, weapon?: number, br?: number): void =>
    handleWireHit(ctx, shooterId, targetId, damage, health, { armor, predicted, shotId, gd, lateHit, serverMs, hitLane, br })) as typeof networkManager.onPlayerHit;

  networkManager.onShotRejected = makeShotRejectedHandler(ctx, networkManager);


  wireVitals(ctx);

  // Own LG charge echo - the carrier can't see the CHARGED aura, so the
  // warning is audible: each echo crackles at the player's own position,
  // a steady sizzle while the bank is live.
  networkManager.onYourCharge = (charge): void => {
    if (deps.world.playbackMode) {return;}
    deps.world.selfCharge = charge;
    if (charge > 0) {sfx.lgSizzle(deps.lazyPlayer().pos);}
  };

  // Pool ammo echo - the server owns the debit ledger, so its count is
  // truth AT THE ECHO'S GENERATION INSTANT. Aging it by the measured wire
  // transit matters: plasma regen is fast enough that a congested 500ms+
  // echo otherwise manufactures multiple phantom rounds at arrival.
  networkManager.onYourAmmo = (rows, at): void => {
    if (deps.world.playbackMode) {return;}
    const player = deps.lazyPlayer();
    const t = performance.now() / 1000;
    const serverNow = networkManager.serverNowMs();
    const echoAgeS = at !== undefined && serverNow !== undefined ? Math.max(0, (serverNow - at) / 1000) : 0;
    ammoEchoCensus.maxAgeMs = Math.max(ammoEchoCensus.maxAgeMs, Math.round(echoAgeS * 1000));
    const ammoT = t - echoAgeS;
    for (const [wt, n, rlMs] of rows) {
      // Preserve shotAt: the correction reset it to -Infinity, which
      // deleted the post-shot regen cooldown - the client then regened
      // DURING sustained fire while the server correctly waited out the
      // interval, diverged ahead, and predicted shots the server called
      // dry (the ammo-dry reject loop - each yourAmmo correction made it
      // worse). Resetting the amount is the point of the correction;
      // the cooldown clock is the client's own honest record.
      const prev = player.ammoPool.get(wt);
      // The echo count is truth only at its stamped server instant. Pulls
      // stamped after that instant can never be inside the count, even if
      // their verdict/spawn echo reached us first; unresolved older pulls
      // are uncertain too. Adopting the raw count erases those local debits
      // and manufactures the repeating PlasmaGun ammo-dry loop.
      const pending = networkManager.pendingAmmoDebits(wt, at);
      const adopted = Math.max(0, n - pending);
      ammoEchoCensus.rows += 1;
      ammoEchoCensus.maxServer = Math.max(ammoEchoCensus.maxServer, n);
      ammoEchoCensus.maxAdopted = Math.max(ammoEchoCensus.maxAdopted, adopted);
      if (pending > 0) {
        ammoEchoCensus.pendingRows += 1;
        ammoEchoCensus.pendingHeld += pending;
      }
      const cell: { ammo: number; t: number; shotAt: number; reloadEnd?: number } = { ammo: adopted, t: ammoT, shotAt: prev?.shotAt ?? -Infinity };
      // Reload remaining-time is also measured at generation, so the same
      // transit age must come out of the countdown before re-anchoring it
      // on the local performance clock.
      if (rlMs !== undefined) {cell.reloadEnd = t + Math.max(0, rlMs / 1000 - echoAgeS);}
      player.ammoPool.set(wt, cell);
    }
  };

  // Gun-game rung edge - the ladder owns the band; mirror the server's
  // weapon pick into the locked loadout so prediction/HUD agree.
  networkManager.onGunRung = (rung, wt): void => {
    if (deps.world.playbackMode) {return;}
    deps.lazyPlayer().armory.setGunGameRung(rung, wt);
  };

  // Server tells us to apply knockback/pull to our local player
  networkManager.onKnockback = (position, force, pull, yank): void =>
    wireKnockback(ctx, position, force, pull, yank);

  // Server correction - CFWK rewind+replay, not a blunt snap:
  //  <0.5m error  → ignore: the prediction error is sub-visible, replaying
  //                 would be a worse warp than the desync it fixes
  //  ≥0.5m        → rewind the sim to the server's state, then replay every
  //                 journaled input the server hadn't consumed yet (inputSeq)
  //                 so our converged position already includes what we did
  //                 during the round trip. No replay data (old server) →
  //                 hard snap fallback.
  networkManager.onCorrection = (_seq: number, position: { x: number; y: number; z: number }, velocity: { x: number; y: number; z: number }, rotation: { yaw: number; pitch: number }, inputSeq?: number, grounded?: boolean): void => {
    // During demo playback corrections fire constantly (recorded positions
    // desync from what the server last accepted) and would warp the replay.
    if (deps.world.playbackMode) {return;}
    // NaN/Inf in authority state poisons the whole sim silently - a
    // malformed correction (buggy peer in p2p, server fault) gets dropped
    // instead of entering the movement controller.
    if (!finiteVec(position) || !finiteVec(velocity)) {
      logger.warn(`Correction dropped: non-finite authority vector pos=(${position.x},${position.y},${position.z})`);
      return;
    }
    const player = deps.lazyPlayer();
    const dx = player.pos.x - position.x, dy = player.pos.y - position.y, dz = player.pos.z - position.z;
    const err = (dx * dx + dy * dy + dz * dz) ** 0.5;
    // Feel over accuracy: the ignore band scales with speed - at cruise
    // a ~5m snap is 0.1s of travel (invisible), at standstill ~1.2m
    // still reads. The server suppresses the same band; drift stays
    // inside both budgets so convergence never starves.
    const snapFloor = Math.max(1.2, Math.hypot(player.vel.x, player.vel.y, player.vel.z) * 0.1);
    if (err < snapFloor) {
      logger.info(`Correction ignored: ${err.toFixed(2)}m below snap threshold`);
      return;
    }
    // NetProbe: record the delta + ghost the truth-vs-predicted gap
    // BEFORE the snap moves player.pos.
    const prePos = { x: player.pos.x, y: player.pos.y, z: player.pos.z };
    corrGhost(position, prePos);
    // gapMs = the round-trip the correction rode: the still-held input
    // must replay across it or steady-key corrections hard-snap.
    const journal = inputSeq === undefined ? [] : nm().inputsAfter(inputSeq, nm().getPing());
    recCorrection(err, nm().getPing(), journal.length, journal.length === 0);
    if (journal.length === 0) {
      probeCorr(err, _seq, 0, Math.hypot(player.vel.x, player.vel.y, player.vel.z), true, inputSeq);
      player.pos.set(position.x, position.y, position.z);
      player.vel.set(velocity.x, velocity.y, velocity.z);
      // Render ease hides the jolt - the camera eases the jump over
      // ~100ms while the sim is already converged.
      player.noteRenderSnap(new THREE.Vector3(position.x - prePos.x, position.y - prePos.y, position.z - prePos.z));
      noteLocalSnap();
      // NEVER touch yaw/pitch - the server echoes our last *accepted*
      // rotation, which can be seconds stale. Aim is client-authoritative;
      // snapping it warps the camera 40-60° for no gameplay reason.
      player.syncMovement();
      return;
    }
    // Rewind the shared sim to server truth. Yaw stays ours - aim is
    // client-authoritative and the echoed rotation can be seconds stale.
    player.movement.setState({
      pos: new THREE.Vector3(position.x, position.y, position.z),
      vel: new THREE.Vector3(velocity.x, velocity.y, velocity.z),
      yaw: player.yaw, pitch: player.pitch,
      onGround: grounded ?? true,
    });
    // Entry i's input governed [t_i, t_{i+1}); clamp segment dt so a stale
    // journal can't produce a giant catch-up step.
    const now = performance.now();
    for (let i = 0; i < journal.length; i += 1) {
      const e = journal[i];
      const nextT = i + 1 < journal.length ? journal[i + 1].t : now;
      player.movement.setInput({
        forward: e.input.forward, right: e.input.right,
        jumpPressed: Boolean(e.input.jump), jumpHeld: Boolean(e.input.jump),
        skiHeld: Boolean(e.input.ski), jetHeld: Boolean(e.input.jet),
      });
      player.movement.update(Math.min(0.25, Math.max(0, (nextT - e.t) / 1000)));
    }
    const st = player.movement.getState();
    player.pos.set(st.pos.x, st.pos.y, st.pos.z);
    player.vel.set(st.vel.x, st.vel.y, st.vel.z);
    player.onGround = st.onGround;
    player.noteRenderSnap(new THREE.Vector3(st.pos.x - prePos.x, st.pos.y - prePos.y, st.pos.z - prePos.z));
    noteLocalSnap();
    player.syncMovement();
    probeCorr(err, _seq, journal.length, Math.hypot(st.vel.x, st.vel.y, st.vel.z), false, inputSeq);
    logger.info(`Correction replayed: ${err.toFixed(2)}m err, ${journal.length} inputs from seq ${inputSeq}`);
  };

  // Declared remote teleport (another player's warp): snap the visual -
  // interpolating across a 50m gap reads as a rocket-flight glitch
  networkManager.onRemoteTeleport = (playerId: string, position: { x: number; y: number; z: number }, _velocity: { x: number; y: number; z: number }): void => {
    const rp = deps.world.remotePlayers.get(playerId);
    if (!rp) {return;}
    // teleportTo writes straight into position/previousPosition/interp - a
    // non-finite wire value would poison the remote's whole motion state.
    if (!finiteVec(position)) {
      logger.warn(`remoteTeleport ${playerId} dropped: non-finite position`);
      return;
    }
    rp.teleportTo(new THREE.Vector3(position.x, position.y, position.z));
  };

  networkManager.onPlayerKill = (shooterId, targetId, k): void => onPlayerKill(ctx, shooterId, targetId, k);

  // Server-truth IFF feed - the marker gate reads this store; nothing
  // else may un-hide an enemy indicator.
  networkManager.onIntel = (seen, mem): void => setIntel(seen, mem);
}



export function wirePlayers(ctx: NetCtx): void {
  wirePlayerCombat(ctx);
  wirePlayerLifecycle(ctx);
  // NetProbe harness - stats source, ghost scene, Alt+N panel, Alt+Q section.
  initNetProbe();
  bindStats(ctx.networkManager);
  attachScene(ctx.deps.lazyScene());
}
