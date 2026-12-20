/**
 * combat/projectiles - the per-frame projectile pipeline: explosion
 * processing (blast fx, force, armor nades, AOE claims), pending-shot
 * prune, turret-bolt interceptions, sticky chain detonations, and the
 * update loop itself. combat.ts keeps deps + factory wiring.
 */
import * as THREE from 'three';
import type { Projectile, SweepObstacle } from '../../projectiles/Projectile.js';
import type { Targetable } from '../../entities/balls.js';
import { ballGhostPos } from '../../projectiles/sweep.js';
import { getProjectileConfig } from '../../projectiles/index.js';
import { setRibbonCamera, RibbonTrail } from '../../effects/RibbonTrail.js';
import { sweepSmear } from '../../effects/trailBatch.js';
import { Explosion } from '../../effects/explosion.js';
import { AoeGizmo } from '../../effects/aoeGizmo.js';
import { Implosion } from '../../effects/implosion.js';
import { ScorchDecal } from '../../effects/scorch.js';
import * as sfx from '../../core/sfx.js';
import { debugOverlaysOn } from '../../ui/hud/indicators.js';
import { noteShellCorpse, bindVictimProbe } from '../parity.js';
import { notePaintVictimState } from '../paintVictimState.js';
import { fxJobSample } from '../loopPerf.js';
import { PLAYER_RADIUS, CAPSULE_CYLINDER_HEIGHT, CAPSULE_CENTER_Y,EXPLOSION_VFX_RADIUS } from '../../core/config.js';
import { screenShake } from '../../effects/screenShake.js';

import { urlParams } from '../../core/params.js';
import { getWeaponStats, WeaponType, AOE_VFX_SCALE, ARMORNADE_ARMOR, RIDE_CATCH_R, canHostRide, BELT_MAX } from '../../../../shared/weapons.js';
import type { WeaponStats } from '../../../../shared/weaponTable.js';
import { POWERUP } from '../../../../shared/pickups.js';
import { segSegDistSq } from '../../../../shared/dmath.js';
import { handleProjectileImpact, handlePlayerHit, handleBallHit } from './impact.js';
import type { CombatCtx, ExplosionArgs } from '../combat.js';

// Turret-bolt interception: clip a lobbed shell with an explosive and it
// cooks off mid-air - huge blast (the shell's own payload going off), so
// shooting the bolt down NEXT to its turret is a real counterattack.
const BOLT_MEGA_RADIUS = 13;     // bolt's land-splash is ~5m - cookoff is way bigger
const BOLT_MEGA_DAMAGE = 60;
const BOLT_MEGA_FORCE = 55;
const BOLT_CHAIN_RADIUS = 8;     // cookoff blast pops neighboring shells too
const BOLT_CHAIN_PASSES = 3;       // bounded worklist - a chain can't run away

// ?debug / menu DEBUG - show the real gameplay blast radius as a wireframe
// sphere on every detonation (the dome VFX is only 80% of it by design).
// Read live per blast - the menu toggle applies without a reload.
const aoeDebug = (): boolean => urlParams.debug;

const _ropeAnchor = new THREE.Vector3();
// Remote player positions for projectile collision - rebuilt per frame into
// the same Map (zeroed allocations in the hot loop)
const _remotePlayerPositions = new Map<string, THREE.Vector3>();
// Reusable vectors keyed by playerId - remotePlayerPositions is rebuilt
// every frame, so pooled vec refs keep the hot path alloc-free.
const _projVecs = new Map<string, THREE.Vector3>();
// Parallel armor-class map - the sweep needs each body's capsule size.
const _remotePlayerClasses = new Map<string, string>();

// ---- Projectile explosion processing (push or pull based on config) ----
// VFX radius is decoupled from gameplay radius - aoeRadius intentionally
// exceeds the visual dome so damage covers the shock ring, not just the dome.
// Blast presentation layer: explosion/implosion entity, positional audio,
// screenshake, and the terrain scorch decal. All visuals, no gameplay.
function blastFx(c: CombatCtx, a: ExplosionArgs): void {
  // Crumble weapons (bombard) present their shard burst via the impact path
  // (spawnCrumbleShards) - the blast presenter draws no dome, no boom
  // voice, no screenshake and no scorch for them.
  if (a.crumbles) {return;}
  const {deps} = c;
  const { pos, radius, forceMode } = a;
  const directHit = a.directHit ?? false;
  const vfx = a.vfxRadius ?? radius;
  // Impact VFX variant - config-driven (sprinkler splashes, doesn't burn)
  const vfxKind = a.vfx ?? (a.weaponType === undefined ? undefined : getProjectileConfig(a.weaponType)?.vfx);
  if (forceMode === 'push') {
    deps.world.explosions.push(new Explosion(deps.lazyScene(), pos, directHit, a.age ?? 0, deps.lazyTerrain(), vfx / EXPLOSION_VFX_RADIUS, a.explosionTint, vfxKind,
      getProjectileConfig(a.weaponType ?? -1)?.staticRing));
    sfx.explosionAt(pos, directHit, a.sfxWeaponType ?? a.weaponType);
    screenShake.blast(pos, vfxKind === 'smoke' ? vfx * 0.35 : vfx, deps.lazyPlayer().pos);
  } else {
    deps.world.implosions.push(new Implosion(deps.lazyScene(), pos, a.age ?? 0, deps.lazyTerrain()));
    sfx.implosionAt(pos, directHit);
    screenShake.blast(pos, vfx * 0.5, deps.lazyPlayer().pos);
  }
  if (vfxKind !== 'smoke') {scorchMark(deps, pos, vfx, vfxKind);}
  if (aoeDebug()) {deps.world.aoeGizmos.push(new AoeGizmo(deps.lazyScene(), pos, radius));}
}

/** Scorch only when the blast is near the ground - a midair hit would
 *  otherwise paint a phantom mark on terrain far below. Intensity falls
 *  off with height: a blast one radius up barely kisses the dirt, and a
 *  full-strength char mark there reads as a floating-airburst artifact.
 *  Water doesn't scorch: splash blasts skip the decal entirely. */
function scorchMark(deps: CombatCtx['deps'], pos: THREE.Vector3, vfx: number, vfxKind: string | undefined): void {
  if (vfxKind === 'splash') {return;}
  const heightAbove = pos.y - deps.lazyTerrain().getHeight(pos.x, pos.z);
  if (heightAbove > vfx) {return;}
  // Squared falloff - the linear form still reads too strong at half radius.
  const proximity = Math.max(0.1, 1 - heightAbove / vfx);
  deps.world.scorches.push(new ScorchDecal(deps.lazyScene(), deps.lazyTerrain(), pos, vfx * 0.6, proximity * proximity));
}

export function processProjectileExplosion(c: CombatCtx, a: ExplosionArgs): void {
  const {deps} = c;
  const { pos, radius, force, forceMode, aoeDamage } = a;
  blastFx(c, a);

  // Record explosion for death impulse calculation
  deps.explosionTracker.addExplosion(pos, force, a.shooterId || deps.lazyNetworkManager().getLocalPlayerId());

  // Hook shells pull ONLY through hookConnect (contact-gated) - running
  // the generic pull here reels the thrower toward empty air on a whiff.
  if ((force > 0 || aoeDamage > 0) && a.claimLegal !== false && a.weaponType !== WeaponType.Hook) {
    c.applyExplosionForce({ pos, radius, force, forceMode, forceMultiplier: a.forceMultiplier, aoeDamage, directHitTargetId: a.directHitTargetId ?? null, weaponType: a.weaponType, shooterId: a.shooterId, air: a.air, shotId: a.shotId });
  }

  // Armor grenade: predict the plating the server grants so the HUD armor
  // jumps with the blast, not on the next tick. Enemy plating stays
  // server-side - we never predict another player's armor pool.
  if (a.weaponType === WeaponType.ArmorGrenade && a.claimLegal !== false) {
    const player = deps.lazyPlayer();
    if (player.pos.distanceTo(pos) <= radius) {
      player.armor = Math.min(POWERUP.maxArmor, player.armor + ARMORNADE_ARMOR);
    }
  }

  // AOE damage to remote players (server-side authority)
  const networkManager = deps.lazyNetworkManager();
  if (networkManager && networkManager.isConnected() && a.sendAOE) {
    a.sendAOE({ x: pos.x, y: pos.y, z: pos.z }, a.directHitTargetId ?? null);
  }
}

/** Manual-detonation prediction (Hornet): the reload press IS the
 *  trigger pull, so the LAN zero-ping pillar applies in full - own live
 *  charges pop NOW, locally, and the server's authoritative blast
 *  confirms. Grouping mirrors the server's victimMergeAbsorb: shells
 *  stuck on one victim merge into a single blast at the victim's live
 *  rendered position; terrain sticks and in-flight shells pop solo
 *  where they sit. Radius/force stay at the single-charge envelope
 *  (the merge is damage-only, and damage is the server's job here -
 *  no claims, authority owns every point). Shell corpses explode()
 *  idempotently, so the wire destroy edges land as no-ops; the blast
 *  echo reconciliation rides the same stamps any contact blast uses. */
function detPop(c: CombatCtx, stats: WeaponStats, weaponType: number, p: Projectile, at: THREE.Vector3, merged: boolean): void {
  processProjectileExplosion(c, {
    pos: at.clone(),
    radius: stats.aoeRadius,
    force: stats.knockbackForce,
    forceMode: 'push',
    aoeDamage: stats.aoeDamage,
    forceMultiplier: 1,
    weaponType,
    shooterId: c.deps.lazyNetworkManager()?.getLocalPlayerId() ?? undefined,
    // The stamp IS the reconciliation: without it the server's blast
    // echo reads as an unpredicted knockback (the 'knockback applied
    // without prediction stamp' census conviction). Merged groups
    // stamp their painting shell; sibling corpses still explode()
    // silently into the same fate ledger.
    shotId: p.shotId,
    vfxRadius: stats.aoeRadius * AOE_VFX_SCALE * (merged ? 1.5 : 1),
  });
  p.popClass = 'manualDet';
  p.explode();
}

/** Own live manual-detonation shells. `shooterId === null` is the local
 *  prediction contract; wire replicas of other players' shells are
 *  stamped with their owner in wireRemoteIdentity, so an unfiltered
 *  press would visually pop someone else's Hornet cluster too. */
export function ownLiveManualShells(shells: Iterable<Projectile>, weaponType: number): Projectile[] {
  const live: Projectile[] = [];
  for (const p of shells) {
    if (p.shooterId === null && !p.exploded && !p.dead && p.config.weaponType === weaponType) {live.push(p);}
  }
  return live;
}

function liveManualShells(c: CombatCtx, weaponType: number): Projectile[] {
  const reg = c.deps.world.projectileRegistry;
  const shells = new Set<Projectile>();
  for (const p of reg.byId.values()) {shells.add(p);}
  for (const p of reg.byShotId.values()) {shells.add(p);}
  return ownLiveManualShells(shells, weaponType);
}

/** Group victim-glued shells by victim; everything else (terrain-stuck,
 *  in-flight) pops solo where it sits. */
function victimGroups(live: Projectile[]): [Map<string, Projectile[]>, Projectile[]] {
  const groups = new Map<string, Projectile[]>();
  const solo: Projectile[] = [];
  for (const p of live) {
    const vid = p.stuck ? p.glue.victimId : null;
    if (vid) {
      const g = groups.get(vid) ?? [];
      g.push(p);
      groups.set(vid, g);
    } else {solo.push(p);}
  }
  return [groups, solo];
}

export function detonateManual(c: CombatCtx, weaponType: number): void {
  const stats = getWeaponStats(weaponType);
  if (!stats?.manualDet) {return;}
  const live = liveManualShells(c, weaponType);
  if (live.length === 0) {return;}
  const [groups, solo] = victimGroups(live);
  for (const [vid, group] of groups) {
    // Blast centers on the victim's live rendered position, same as the
    // server's live-pivot rule - never the stale attach point.
    const rp = c.deps.world.remotePlayers.get(vid);
    const at = rp ? rp.position.clone() : group[0]!.pos.clone();
    for (const p of group) {
      if (p === group[0]) {detPop(c, stats, weaponType, p, at, group.length > 1);}
      else {p.popClass = 'manualDet'; p.explode();}
    }
  }
  for (const p of solo) {detPop(c, stats, weaponType, p, p.pos, false);}
}

// Q-skill Slam landing - the "explosion" is the player hitting terrain.
// Runs through the same blast path as projectiles so prediction,
// particles, scorch, and the server aoeShot all behave identically.
export function slam(c: CombatCtx, pos: THREE.Vector3, impactSpeed: number): void {
  const {deps} = c;
  const stats = getWeaponStats(WeaponType.Slam);
  // Blast scales with landing speed: the skill spikes you at 55 m/s, so a
  // tap-slam lands ~55 and a full dive can exceed 100. ~0.2 at a lazy hop
  // floor, 1.8 max on a huge fall. Server applies the same power factor.
  const power = Math.min(Math.max((impactSpeed - 30) / 50, 0.2), 1.8);
  const networkManager = deps.lazyNetworkManager();
  // Connected: the slam intent replaces the aoeShot claim - the server
  // derives power from its own velocity shadow and runs the blast.
  const sendAOE = networkManager.authorityShells()
    ? undefined
    : (p: { x: number; y: number; z: number }, _targetId: string | null): void =>
      networkManager.sendAOEShot({ position: p, weaponType: WeaponType.Slam, excludeTargetId: _targetId, power });
  if (networkManager.isConnected()) {networkManager.sendSlam({ x: pos.x, y: pos.y, z: pos.z });}
  processProjectileExplosion(c, {
    pos,
    radius: stats.aoeRadius * power * deps.lazyPlayer().mods.aoeRadius,
    force: stats.knockbackForce * power,
    forceMode: stats.forceMode,
    aoeDamage: stats.aoeDamage * power,
    forceMultiplier: 1,
    // no directHit - slam has no proxy-hit bonus layer
    sendAOE,
    explosionTint: 0xFF_CC_66,               // hot slam flash
    vfxRadius: stats.aoeRadius * power * deps.lazyPlayer().mods.aoeRadius * AOE_VFX_SCALE, // VFX = 80% of damage reach - perk-scaled like the radius above or a sharpshooter slam paints wide of its wound
  });
}

// ---- Update projectiles ----
// Dead shells drop their nonce index entry - the map is the only link
// between a live shell and its wire identity; leaking it grows forever.
function pruneShots(c: CombatCtx): void {
  const registry = c.deps.world.projectileRegistry;
  for (const [sid, p] of registry.byShotId) {
    if (p.dead) {registry.byShotId.delete(sid);}
  }
  // byId normally evicts on the destroy echo - a lost projectileDestroyed
  // would keep a dead shell's server-id entry forever otherwise.
  for (const [id, p] of registry.byId) {
    if (p.dead) {registry.byId.delete(id);}
  }
  for (const [slot, p] of registry.byFanSlot) {
    if (p.dead) {registry.byFanSlot.delete(slot);}
  }
}

// A cooked turret shell: its payload detonating where it was shot down.
// No sendAOE - remote-player damage from a cookoff stays unclaimed (it's
// environment-adjacent), but the blast still shoves/kills client-run
// targets including the turret that lobbed it.
function boltCookoff(c: CombatCtx, pos: THREE.Vector3, shooterId?: string): void {
  processProjectileExplosion(c, {
    pos, radius: BOLT_MEGA_RADIUS, force: BOLT_MEGA_FORCE, forceMode: 'push',
    aoeDamage: BOLT_MEGA_DAMAGE,
    forceMultiplier: 1,
    directHit: true, explosionTint: 0xFF_AA_44, vfxRadius: BOLT_MEGA_RADIUS,
    shooterId, // a bot's interception reads as the bot's blast, not mine
  });
}



// Mid-air interception: the projectile's sweep tagged a turret shell -
// cook it at the exact swept contact, then ripple the mega blast through
// neighboring shells with a bounded worklist (no infinite chain).
function collectBoltIntercept(c: CombatCtx, p: Projectile): void {
  const {deps} = c;
  if (!p.hitBolt || !deps.consumeBolt) {return;}
  const bolt = p.hitBolt;
  // Consume once - an exploded projectile lives on until its trail fades,
  // and an uncleared hitBolt would re-fire the mega blast every frame.
  p.hitBolt = null;
  const at = p.hitPointValid ? p.hitPoint : p.pos;
  deps.consumeBolt(bolt);
  boltCookoff(c, at, p.shooterId ?? undefined);
  if (!deps.cookBoltsNear) {return;}
  let frontier = deps.cookBoltsNear(at, BOLT_CHAIN_RADIUS);
  for (let pass = 0; pass < BOLT_CHAIN_PASSES && frontier.length > 0; pass += 1) {
    for (const bp of frontier) {boltCookoff(c, bp, p.shooterId ?? undefined);}
    frontier = deps.cookBoltsNear(frontier[0], BOLT_CHAIN_RADIUS);
  }
}

// Sticky chain: one pop cooks every sibling bomb inside its blast -
// BFS so the detonation ripples outward through spaced bombs.
function chainStickies(c: CombatCtx, src: Projectile): void {
  const {deps} = c;
  let frontier: Projectile[] = [src];
  for (let pass = 0; pass < 4 && frontier.length > 0; pass += 1) {
    const next: Projectile[] = [];
    for (const s of frontier) {
      for (const q of deps.world.projectiles) {
        if (!q.config.sticks || q.exploded || q === s) {continue;}
        if (q.pos.distanceToSquared(s.pos) <= src.config.aoeRadius * src.config.aoeRadius) {
          q.explode();
          next.push(q);
        }
      }
    }
    frontier = next;
  }
}

// Demo-replay bookkeeping rides on disposal so a recorded shot's destroy
// event lands in the clip before its meshes leave the scene.
function retireProjectile(deps: CombatCtx['deps'], p: Projectile, i: number): void {
  const demoManager = deps.lazyDemoManager();
  if (demoManager?.isRecording && p.demoProjectileId) {
    demoManager.recordProjectileDestroyed(p.demoProjectileId, { x: p.pos.x, y: p.pos.y, z: p.pos.z });
  }
  p.dispose();
  deps.world.projectiles.splice(i, 1);
}


// Rope dart: the thrower→dart line draws every live frame, then stays up
// through the reel - the moving end sliding along the taut rope IS the
// pull animation (terrain anchor fixed / victim tracked on body hits).
// Dead thrower (dropped from the positions map) = a snapped line. Chest
// anchor, not eye - an eye-mounted rope starts inside the shooter's own
// camera and reads as "not attached to anything".
function tickHookRope(deps: CombatCtx['deps'], p: Projectile, remotePositions: Map<string, THREE.Vector3>): void {
  // renderPos, not pos: pos is raw sim and snap-eases back after
  // corrections (a yank, a knockback) while the body/camera stay eased -
  // anchoring the rope on pos left the origin visibly detached mid-fade.
  const from = p.shooterId ? remotePositions.get(p.shooterId) : deps.lazyPlayer().renderPos;
  if (!from || !p.ropeActive) { p.hideRope(); return; }
  // Body connect: the rope end rides the victim - they're the thing
  // being reeled.
  if (p.ropeTo && p.hitPlayerId) {
    const vpos = p.hitPlayerId === 'local' ? deps.lazyPlayer().renderPos
      : remotePositions.get(p.hitPlayerId);
    if (vpos) {p.ropeTo.copy(vpos);}
  }
  _ropeAnchor.copy(from); _ropeAnchor.y -= 0.7; p.setRope(_ropeAnchor, deps.lazyCamera().position);
}

function findRideHost(q: Projectile, list: Projectile[], r2: number): void {
  for (const h of list) {
    if (h === q || h.exploded || h.dead || h.stuck || h.config.rides || h.shooterId !== q.shooterId
      || !canHostRide(h.config.weaponType, getWeaponStats(h.config.weaponType)!)) {continue;}
    if (distSqToSegment(q.pos, h.prevPos, h.pos) <= r2) { q.host = h; return; }
  }
}

function catchRiders(list: Projectile[]): void {
  const r2 = RIDE_CATCH_R * RIDE_CATCH_R;
  for (const q of list) {
    if (!q.config.rides || q.host || q.exploded || q.stuck || q.dead) {continue;}
    findRideHost(q, list, r2);
  }
}



/** Debug-only validation-ghost wireframes (backtick overlay): a magenta
 *  capsule at the position hit validation actually tests - the rewind
 *  ghost, not the rendered body. The green collider gizmo shows where the
 *  victim IS drawn; this one shows where shots are judged against. The
 *  gap between them IS the lag-compensation tube made visible. */
const ghostGizmos = new Map<string, THREE.Mesh>();
let ghostGeo: THREE.CapsuleGeometry | null = null;
const _ghostVec = new THREE.Vector3();

/** The tube made visible: a trailing line of recent ghost positions per
 *  victim. Validation rewinds the ghost THROUGH TIME, so the hittable
 *  volume is the snake of everywhere the ghost was - not one capsule. */
const TRAIL_N = 12;
const TRAIL_STEP_M = 0.25;
interface GhostTrail { line: THREE.Line; ring: Float32Array; head: number; count: number; lx: number; ly: number; lz: number }
const ghostTrails = new Map<string, GhostTrail>();

function pushTrailPoint(t: GhostTrail, x: number, y: number, z: number): void {
  const dx = x - t.lx; const dy = y - t.ly; const dz = z - t.lz;
  if (t.count > 0 && dx * dx + dy * dy + dz * dz < TRAIL_STEP_M * TRAIL_STEP_M) {return;}
  t.lx = x; t.ly = y; t.lz = z;
  t.head = (t.head + 1) % TRAIL_N;
  t.ring[t.head * 3] = x; t.ring[t.head * 3 + 1] = y; t.ring[t.head * 3 + 2] = z;
  if (t.count < TRAIL_N) {t.count += 1;}
  // Rewrite the line buffer oldest-to-newest so the strip is continuous.
  const attr = (t.line.geometry as THREE.BufferGeometry).getAttribute('position') as THREE.BufferAttribute;
  const arr = attr.array as Float32Array;
  for (let i = 0; i < t.count; i += 1) {
    const idx = (t.head - (t.count - 1 - i) + TRAIL_N * 2) % TRAIL_N;
    arr[i * 3] = t.ring[idx * 3]; arr[i * 3 + 1] = t.ring[idx * 3 + 1]; arr[i * 3 + 2] = t.ring[idx * 3 + 2];
  }
  attr.needsUpdate = true;
  t.line.geometry.setDrawRange(0, t.count);
}

function dropGhostVisuals(scene: THREE.Scene): void {
  ghostGizmos.forEach((m): void => { scene.remove(m); if (m.material instanceof THREE.Material) {m.material.dispose();} });
  ghostGizmos.clear();
  ghostTrails.forEach((t): void => { scene.remove(t.line); t.line.geometry.dispose(); (t.line.material as THREE.Material).dispose(); });
  ghostTrails.clear();
}

const _vpGhostVec = new THREE.Vector3();
let victimProbeBound = false;
function bindVictimProbeOnce(deps: CombatCtx['deps']): void {
  if (victimProbeBound) {return;}
  victimProbeBound = true;
  // hitvis victim-state probe: at each server-credited hit, sample how
  // starved/stale the victim's render pipeline was - capped interp means
  // the drawn body wasn't even delayed-truth, breaking rewind doctrine.
  bindVictimProbe((victim) => {
    const rp = deps.world.remotePlayers.get(victim);
    if (!rp) {return null;}
    rp.ghostPosition?.(_vpGhostVec, 0);
    return { atCap: rp.interpAtCap, viewLagMs: rp.viewLagMs, rgGap: rp.position.distanceTo(_vpGhostVec) };
  });
}

function tickGhostGizmos(deps: CombatCtx['deps'], transitMs: number): void {
  bindVictimProbeOnce(deps);
  const on = debugOverlaysOn();
  if (!deps.lazyScene) {return;} // test fixtures without a scene skip the overlay
  const scene = deps.lazyScene();
  if (!on) {
    if (ghostGizmos.size > 0) {dropGhostVisuals(scene);}
    return;
  }
  ghostGeo ??= new THREE.CapsuleGeometry(PLAYER_RADIUS, CAPSULE_CYLINDER_HEIGHT, 4, 12);
  const seen = new Set<string>();
  deps.world.remotePlayers.forEach((rp, playerId): void => {
    if (rp.isDead) {return;}
    seen.add(playerId);
    let m = ghostGizmos.get(playerId);
    if (!m) {
      m = new THREE.Mesh(ghostGeo!, new THREE.MeshBasicMaterial({ color: 0xFF_00_FF, wireframe: true, transparent: true, opacity: 0.45, depthTest: false }));
      m.renderOrder = 999;
      scene.add(m);
      ghostGizmos.set(playerId, m);
    }
    // The validation ghost: same position the splash/contact sweeps judge
    // (rewind-epoch reconstruction) - falls back to the rendered body.
    const g = rp.ghostPosition?.(_ghostVec, transitMs) ?? _ghostVec.copy(rp.position);
    const gy = g.y + CAPSULE_CENTER_Y - PLAYER_RADIUS;
    m.position.set(g.x, gy, g.z);
    let trail = ghostTrails.get(playerId);
    if (!trail) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(TRAIL_N * 3), 3));
      geo.setDrawRange(0, 0);
      const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0xFF_44_FF, transparent: true, opacity: 0.6, depthTest: false }));
      line.renderOrder = 998;
      line.frustumCulled = false;
      scene.add(line);
      trail = { line, ring: new Float32Array(TRAIL_N * 3), head: -1, count: 0, lx: 0, ly: 0, lz: 0 };
      ghostTrails.set(playerId, trail);
    }
    pushTrailPoint(trail, g.x, gy, g.z);
  });
  for (const [id, m] of ghostGizmos) {
    if (!seen.has(id)) {scene.remove(m); (m.material as THREE.Material).dispose(); ghostGizmos.delete(id);}
  }
  for (const [id, t] of ghostTrails) {
    if (!seen.has(id)) {scene.remove(t.line); t.line.geometry.dispose(); (t.line.material as THREE.Material).dispose(); ghostTrails.delete(id);}
  }
}

export function primePlayerGhosts(deps: CombatCtx['deps'], remotePlayerPositions: Map<string, THREE.Vector3>, remotePlayerClasses: Map<string, string>, myTransitMs: number): number {
  let maxRenderDelayMs = 0;
  tickGhostGizmos(deps, myTransitMs);
  deps.world.remotePlayers.forEach((rp, playerId): void => {
    if (rp.isDead) {return;}
    // WYSIWYG: sweep the RENDERED body, not the un-led wire ghost. The
    // render is led forward (sample + v*lead) toward live victim truth;
    // the ghost sample trails it by exactly the lead - shells connected
    // on invisible positions meters behind the drawn model (the wide-hit
    // class, measured: pd/st 9-24m vs render error 1.3m). What connects
    // on screen is what sweeps; the paint lane validates the same
    // positions server-side.
    remotePlayerPositions.set(playerId,
      (_projVecs.get(playerId) ?? _projVecs.set(playerId, new THREE.Vector3()).get(playerId)!).copy(rp.position));
    notePaintVictimState(playerId, { viewLagMs: rp.viewLagMs, simulating: rp.isSimulating });
    if (rp.armorClass) {remotePlayerClasses.set(playerId, rp.armorClass);}
    if (rp.renderDelayMs > maxRenderDelayMs) {maxRenderDelayMs = rp.renderDelayMs;}
  });
  return maxRenderDelayMs;
}

function primeCreatureGhosts(deps: CombatCtx['deps'], creatureLag: number): void {
  for (const k of ballGhostPos.keys()) {if (!deps.targets.includes(k) || k.dead) {ballGhostPos.delete(k);}}
  if (creatureLag <= 0) {ballGhostPos.clear(); return;}
  for (const ball of deps.targets) {
    if (!ball.netDriven || ball.dead) {continue;}
    (ballGhostPos.get(ball) ?? ballGhostPos.set(ball, new THREE.Vector3()).get(ball)!)
      .copy(ball.pos).addScaledVector(ball.vel, -creatureLag);
  }
}

/** Per-frame sweep epochs, filled into the module maps in place.
 *  Player ghosts: the server adjudicates against the victim's wire-fresh
 *  pos - sweeping the rendered body (~150ms interp-stale) ghosts hits on
 *  fast movers (the replica pops on the stale visual = dmg-echo's offM
 *  class). Server rewind = shooterTransit + lag - targetTransit, so the
 *  ghost sits (victimPing-myPing)/2 off the view epoch.
 *  Creature ghosts: server creatureSweep rewinds ball/crawler positions
 *  by shooterTransit + renderLag (full lag - no 0.7 player advantage) -
 *  the authority judges them ~0.1-0.2s behind the replay-live replica.
 *  Net-driven targets only: offline balls are local sims. */
function primeGhostEpochs(deps: CombatCtx['deps'], remotePlayerPositions: Map<string, THREE.Vector3>, remotePlayerClasses: Map<string, string>): void {
  const nmPing = deps.lazyNetworkManager?.()?.serverPingMs ?? deps.lazyNetworkManager?.()?.getPing?.() ?? 0;
  const maxRenderDelayMs = primePlayerGhosts(deps, remotePlayerPositions, remotePlayerClasses, nmPing / 2);
  const creatureLag = Math.min(0.5, (deps.lazyNetworkManager?.()?.getPing?.() ?? 0) / 2000 + maxRenderDelayMs / 1000);
  primeCreatureGhosts(deps, creatureLag);
}

/** Spear reclaim (plants): walking over your own planted corpse scoops
 *  it. Offline the client is the authority - it pays the local belt and
 *  scoops bot spears too (bots track no charge; the harvest is their
 *  whole reclaim). Online the spearCollect edge pays - the local harvest
 *  is just the no-latency shrink. Pays on the harvest edge only:
 *  embedded stays true through the flash/fade, so gating on reach alone
 *  re-paid + re-chimed every frame of the shrink (the "5x pickup sound"
 *  bug). Same bounding-sphere + seg-seg math as the server sweep. */
function trySpearHarvest(deps: CombatCtx['deps'], p: Projectile): void {
  // Belt spears only - the harvest pays back the belt charge the throw
  // cost. Weapon arrows (Longbow) are battlefield decor by design: the
  // row carries no plants, the server never reclaims them, and a local
  // pickup would be a ghost chime over a free belt charge.
  if (p.config.weaponType !== WeaponType.Javelin) {return;}
  const offline = !deps.lazyNetworkManager()?.authoritySims();
  const pl = p.shooterId == null ? deps.lazyPlayer() : null;
  let ownerPos = pl?.pos;
  if (!ownerPos && offline && p.shooterId != null) {ownerPos = deps.world.remotePlayers.get(p.shooterId)?.position;}
  if (!ownerPos) {return;}
  const d = p.glue.embedDir;
  const bx = ownerPos.x - (p.pos.x - d.x * 1.65), by = ownerPos.y - (p.pos.y - d.y * 1.65), bz = ownerPos.z - (p.pos.z - d.z * 1.65);
  if (bx * bx + by * by + bz * bz < 21
  && segSegDistSq(ownerPos.x, ownerPos.y, ownerPos.z,
      ownerPos.x, ownerPos.y - 1.8, ownerPos.z,
      p.pos.x, p.pos.y, p.pos.z,
      p.pos.x - d.x * 3.3, p.pos.y - d.y * 3.3, p.pos.z - d.z * 3.3) < 1
  && p.glue.harvest() && pl && offline) {
    pl.beltCharges = Math.min(BELT_MAX, pl.beltCharges + 1);
    sfx.powerup('gem');
  }
}

type ImpactBudget = { ms: number; deferred: number; localPos: THREE.Vector3 | null };
const _impactBudget: ImpactBudget = { ms: 0, deferred: 0, localPos: null };
/** Explosion consequences arriving in one join/kill wave are exact truth,
 *  not work that must all land in one render frame. Spend a small budget
 *  per frame; close/own shells stay immediate because their blast affects
 *  the local body the player feels. */
const IMPACT_BUDGET_MS = 5;
const IMPACT_CLOSE_M2 = 30 * 30;

export function updateProjectiles(c: CombatCtx, dt: number, rawDt = dt): void {
  const {deps} = c;
  // fxJob subspans, same pattern as the remotes decomposition: the 'proj'
  // phase was one opaque 8-13ms blur in bot brawls - pPre is the beam/
  // sweep preamble, pUpd the per-shell physics+trail loop (per-CALL cost,
  // multiply by shell count), pLife the per-shell lifecycle tail. Once-
  // per-frame totals ride pUpdF/pLifeF so they compare to the phase
  // directly without remote-count arithmetic.
  const pre0 = performance.now();
  c.lg.tickBeam(dt); // beam fades ~80ms after the last tick
  pruneShots(c);

  const remotePlayerPositions = _remotePlayerPositions;
  remotePlayerPositions.clear();
  const remotePlayerClasses = _remotePlayerClasses;
  remotePlayerClasses.clear();
  primeGhostEpochs(deps, remotePlayerPositions, remotePlayerClasses);

  // Live turret shells + shield domes - collected once per frame, swept
  // inside each projectile's own collision pass (no tunneling).
  const obstacles = deps.turretBolts?.() ?? [];
  const shields = deps.shieldObstacles?.();
  if (shields?.length) {obstacles.push(...shields);}
  // Solo conquest crystal hulls - direct fire stops on nodes instead of
  // phasing through; damage still flows through the frontier gate.
  const nodeHull = deps.world.soloConquest?.obstacles();
  if (nodeHull?.length) {obstacles.push(...nodeHull);}

  // Billboard ribbons re-side against this each frame - without it the
  // strip stays locked to its spawn-plane and level shots read edge-on.
  {
    const rc = deps.lazyCamera();
    setRibbonCamera(rc?.position ?? null, rc instanceof THREE.PerspectiveCamera ? rc.fov : undefined, window.innerHeight);
  }
  // GPU-side leak reaper: any ribbon slot left lit without a live owner
  // (a path that skipped releaseSlot) gets blacked out before it can sit
  // as a frozen streak - the count surfaces in the Alt+Q dump.
  RibbonTrail.sweepLit();
  sweepSmear();
  // Owner-side counterpart of sweepLit: a done ribbon nobody updates any
  // more (orphan path that skipped dispose) still holds its slot + liveSet
  // entry forever - reclaim it so the pool and census reflect reality.
  RibbonTrail.sweepStale();
  fxJobSample('pPre', performance.now() - pre0);
  _impactBudget.ms = IMPACT_BUDGET_MS;
  _impactBudget.deferred = 0;
  _impactBudget.localPos = deps.lazyPlayer()?.pos ?? null;
  tickProjectileShells(c, rawDt, remotePlayerPositions, obstacles, remotePlayerClasses);
  // Ribbon rewrite/flush census - the proj-cost decomposition (probe
  // series pp4-pp8) lives here permanently so a rewrite-cost regression
  // surfaces in any future dump instead of needing re-instrumentation.
  fxJobSample('rbRW', RibbonTrail.perfRewriteMs); RibbonTrail.perfRewriteMs = 0;
  fxJobSample('rbFL', RibbonTrail.perfFlushMs); RibbonTrail.perfFlushMs = 0;
  fxJobSample('rbFullRewrites', RibbonTrail.perfFull); RibbonTrail.perfFull = 0;
  fxJobSample('rbScanVerts', RibbonTrail.perfScans); RibbonTrail.perfScans = 0;
  // Shell census rides the job table as a count, not milliseconds - the
  // probe reads it to scale per-call costs without a second round trip.
  fxJobSample('pCount', deps.world.projectiles.length);
  catchRiders(deps.world.projectiles);
}

function tickProjectileShells(c: CombatCtx, rawDt: number, remotePlayerPositions: Map<string, THREE.Vector3>, obstacles: SweepObstacle[], remotePlayerClasses: Map<string, string>): void {
  const {deps} = c;
  let updF = 0; let lifeF = 0;
  for (let i = deps.world.projectiles.length - 1; i >= 0; i -= 1) {
    const p = deps.world.projectiles[i];
    // Shells clock WALL time - the server shell doesn't slow down for
    // our frame jank, so both replicas and own predicted shells take
    // the unclamped elapsed and catch up through the cell grid instead
    // of starving ~95% of a loafed frame (the traj-epoch / dmg-echo
    // starvation class). The local BODY stays on the clamped dt - only
    // shells mirror a server-side clock.
    const u0 = performance.now();
    p.update(rawDt, deps.lazyTerrain(), deps.targets as Targetable[] | undefined, remotePlayerPositions, obstacles, remotePlayerClasses);
    const uMs = performance.now() - u0;
    updF += uMs;
    fxJobSample('pUpd', uMs);
    if (uMs > 0.5) {fxJobSample(`pUpdSlowWt${p.config.weaponType ?? -1}`, uMs);}
    const l0 = performance.now();
    tickShellLifecycle(c, p, i, remotePlayerPositions);
    const lMs = performance.now() - l0;
    lifeF += lMs;
    fxJobSample('pLife', lMs);
  }
  fxJobSample('pUpdF', updF);
  fxJobSample('pLifeF', lifeF);
  fxJobSample('pImpactDefer', _impactBudget.deferred);
}

/** Everything after the physics step for one shell: pierce payments,
 *  harvest/rope/intercept edges, explosion processing, retirement. */
function tickShellLifecycle(c: CombatCtx, p: Projectile, i: number, remotePlayerPositions: Map<string, THREE.Vector3>): void {
  const {deps} = c;
  // Pierce queue: bodies the skewer paid mid-flight - same handlers
  // the explode path runs, drained while the shell is still live.
  if (p.pierceQueue.length > 0) {
    const pq0 = performance.now();
    for (const q of p.pierceQueue) {
      if (q.ball) {handleBallHit(c, p, q.ball);}
      else if (q.playerId) {handlePlayerHit(c, p, q.playerId);}
    }
    p.pierceQueue.length = 0;
    fxJobSample('plPierce', performance.now() - pq0);
  }

  // Spear reclaim (plants): walking over your own planted corpse
  // scoops it. Offline the client is the authority - it pays the local
  // belt and scoops bot spears too (bots track no charge; the harvest
  // is their whole reclaim). Online the spearCollect edge pays - the
  // local harvest is just the no-latency shrink.
  if (p.glue.embedded) {trySpearHarvest(deps, p);}

  if (p.config.hook) {tickHookRope(deps, p, remotePlayerPositions);}

  collectBoltIntercept(c, p);

  tickImpactBudget(c, p);

  if (p.dead && (!p.exploded || p.explosionProcessed)) {
    const rp0 = performance.now();
    retireProjectile(deps, p, i);
    fxJobSample('plRetire', performance.now() - rp0);
  }
}

function tickImpactBudget(c: CombatCtx, p: Projectile): void {
  if (!p.exploded || p.explosionProcessed) {return;}
  const near = _impactBudget.localPos !== null && p.pos.distanceToSquared(_impactBudget.localPos) < IMPACT_CLOSE_M2;
  const urgent = p.shooterId == null || near;
  if (!urgent && _impactBudget.ms <= 0) {_impactBudget.deferred += 1; return;}
  const cost = noteProjectileImpact(c, p);
  if (!urgent) {_impactBudget.ms -= cost;}
}

function noteProjectileImpact(c: CombatCtx, p: Projectile): number {
  const {deps} = c;
  p.explosionProcessed = true;
  // Corpse ring for the hit-pair viz/victimhit probe, stamped AT THE
  // EXPLOSION like the wire path's onExploded - the hit edge scans
  // within ~400ms of impact, so a retire-time stamp (post trail-drain)
  // lands in the ring a second after the scan already ran. The wire
  // path only corpses remote replicas - own shells need the stamp or
  // the shooter's own hits draw no shell marker at all.
  if (!p.isRemote && p.shotId) {
    noteShellCorpse(deps.lazyNetworkManager()?.getLocalPlayerId() ?? null, p.config.weaponType, p.rendered, p.shotId, p.serverProjectileId,
      { shellAge: p.age, renderOff: p.renderOffset.length(), pop: p.popClass, truth: p.pos });
  }
  const hi0 = performance.now();
  handleProjectileImpact(c, p);
  if (p.config.sticks) {chainStickies(c, p);}
  const cost = performance.now() - hi0;
  fxJobSample(`plImpactWt${p.config.weaponType ?? -1}`, cost);
  return cost;
}

// Belt-sticky combo: an airborne belt sticky inside a same-owner shell's
// swept segment is swallowed dead-center and rides it (the Painkiller
// stake+grenade trick - lob the bomb, shoot THROUGH it). Same-owner only:
// stealing an enemy's bomb mid-air would be chaos, catching your own is
// the skill shot. Server runs the identical pass - replicas unride on the
// projRide edge, so prediction and authority attach on the same tick.
const _segAB = new THREE.Vector3();
const _segAP = new THREE.Vector3();
function distSqToSegment(p: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3): number {
  _segAB.subVectors(b, a);
  _segAP.subVectors(p, a);
  const d = _segAB.lengthSq();
  const t = d > 0 ? Math.max(0, Math.min(1, _segAP.dot(_segAB) / d)) : 0;
  return _segAP.addScaledVector(_segAB, -t).lengthSq();
}
