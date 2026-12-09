// Server-authoritative projectile lifecycle - remote spawns/destroys and
// the pending-link handshake for our own shots.

import * as THREE from 'three';
import * as sfx from '../../core/sfx.js';
import { Projectile } from '../../projectiles/Projectile.js';
import { BOLT_CONFIG, getProjectileConfig } from '../../projectiles/index.js';
import { WeaponType, getWeaponStats, LANCE_RANGE, BELT_MAX, jitter01, coneDir } from '../../../../shared/weapons.js';
import { idSeed } from '../../../../shared/weaponTable.js';
import { solveBloomSeq, bloomSyncStats } from '../combat/bloomSync.js';
import { Explosion } from '../../effects/explosion.js';
import { swingSwipe } from '../../effects/swingTrails.js';
import { MELEE_RANGE, EXPLOSION_VFX_RADIUS, LG_RANGE, LG_BOUNCE_RANGE, GRAVITY } from '../../core/config.js';
import { noteBindSplice, noteConeDivergence, noteEchoYouth, noteShellCorpse, noteShellFate, parityProbes, projWireAt } from '../parity.js';
import { birthLeadBias, smoothEchoTransit, snapToContact, localTrajProbe, noteTrajOutcome, keyframeReseat, noteOwnBirthReseat } from './trajProbe.js';
import { histAt } from '../combat/fire.js';
import { kineticHitFx } from '../combat/impact.js';
import type { NetCtx } from './ctx.js';
import type { NetDeps } from '../netHandlers.js';

export { keyframeReseat } from './trajProbe.js';


/** The `planted` gone flag IS the authority's world contact - the
 *  replica's own sweep just hasn't reached it yet (gone lands ~a
 *  transit early). tryEmbed gates on worldContact, so without this
 *  stamp planted spears only stick when the replay happened to sweep
 *  the contact first - on a live link that's a coin flip. */
const stampPlanted = (p: Projectile, planted: boolean | undefined): void => {
  if (planted && p.config.embeds !== undefined) {p.worldContact = true;}
};

/** Own shells that died without a local-sweep hit: the wire `gone` beats
 *  the replica's collision pass to the contact by ~a transit on a live
 *  link, so the cool-shot gate (hitPlayerId/hitBall) never marks them.
 *  The playerHit echo carries the same shotId - if it lands, the shell
 *  DID hit a body and net/players.ts clips it off this stash instead. */
export interface PendingClipMeta { age: number; distance: number; displayName: string; weaponType: number; directHit: boolean; hitAccuracy: number; t: number }
const pendingClipMeta = new Map<string, PendingClipMeta>();
// Bounded shell-id memory for the keyframe culled/dead discrimination:
// distant shells never replicate here, yet their keyframes broadcast to
// everyone - that traffic is structural noise. Only keyframes for shells
// this client actually replicated count as a real ordering signal.
const seenShellIds = new Set<string>();
const seenShellRing: string[] = [];
function noteShellId(id: string): void {
  if (seenShellIds.has(id)) {return;}
  seenShellIds.add(id);
  seenShellRing.push(id);
  if (seenShellRing.length > 600) {seenShellIds.delete(seenShellRing.shift()!);}
}

/** Victim-riding glue correction: the server's sticky is terminal and
 *  its victim keeps moving, so a replica that glued at its own stale-
 *  capsule contact (or never glued) diverges without bound until the
 *  fuse pop. The projStick edge reseats the replica onto the same ride -
 *  anchor+off reads the victim's CURRENT position, which is exactly the
 *  ride state regardless of when the stick happened server-side. The
 *  positions map carries live vector references (RemotePlayer.position
 *  mutates in place), so tickStuck tracks the ride with no further wire.
 *  shortcut: a victim who leaves mid-fuse strands the ride at the last
 *  vector - the gone edge corrects at pop; upgrading means subscribing
 *  to roster leaves. */
const pendingWireSticks = new Map<string, { playerId: string | null; off: { x: number; y: number; z: number } | null; position: { x: number; y: number; z: number } | null }>();
function applyWireStick(deps: NetDeps, p: Projectile, playerId: string | null, off: { x: number; y: number; z: number } | null, position: { x: number; y: number; z: number } | null): void {
  if (p.dead) {return;}
  // Terrain lodge (no victim): stick static at the wire position -
  // wire-driven replicas never self-bounce, so without this a lodged
  // shell's replica flies on ballistically until the fuse pop.
  if (!playerId) {
    if (!position) {return;}
    p.glue.stickAt(new THREE.Vector3(position.x, position.y, position.z));
    return;
  }
  if (!off) {return;}
  const positions = new Map<string, THREE.Vector3>();
  let anchor: THREE.Vector3 | undefined;
  if (playerId === deps.lazyNetworkManager()?.getLocalPlayerId?.()) {
    const pl = deps.lazyPlayer?.();
    if (pl?.pos) {positions.set(playerId, pl.pos); anchor = pl.pos;}
  } else {
    const victim = deps.world.remotePlayers.get(playerId);
    if (victim) {positions.set(playerId, victim.position); anchor = victim.position;}
  }
  if (!anchor) {return;} // victim off-roster already - the gone edge corrects at pop
  p.glue.stickAt(new THREE.Vector3(anchor.x + off.x, anchor.y + off.y, anchor.z + off.z), undefined, playerId, positions);
}

export function clipMetaForShot(shotId: string): PendingClipMeta | undefined {
  const m = pendingClipMeta.get(shotId);
  if (m && performance.now() - m.t < 5000) {pendingClipMeta.delete(shotId); return m;}
  pendingClipMeta.delete(shotId);
  return undefined;
}
function stashClipMeta(p: Projectile): void {
  if (!p.demoProjectileId || p.coolShotFired || !p.shotId) {return;}
  pendingClipMeta.set(p.shotId, {
    age: p.age, distance: p.pos.distanceTo(p.shotOrigin),
    displayName: p.config.displayName, weaponType: p.config.weaponType,
    directHit: p.directHit, hitAccuracy: p.hitAccuracy, t: performance.now(),
  });
  for (const [k, m] of pendingClipMeta) {if (performance.now() - m.t > 5000) {pendingClipMeta.delete(k);}}
}


/** Last weapon + shot count seen per shooter - every remote fire event
 *  funnels through here (botFire markers included), so alt+w can audit
 *  what each bot is actually drawing. */
export const lastWeaponByPlayer = new Map<string, { wt: number; n: number }>();
function noteWeapon(id: string, weaponType: number | undefined): void {
  if (weaponType === undefined) {return;}
  const rec = lastWeaponByPlayer.get(id) ?? { wt: 0, n: 0 };
  rec.wt = weaponType;rec.n += 1;
  lastWeaponByPlayer.set(id, rec);
}

const _bP = new THREE.Vector3(); // lightning bounce-march scratch
const _lgStart = new THREE.Vector3();
const _sweepGhost = new THREE.Vector3(); // remote-shell local-victim rewind pos

// Lightning terrain bounce, observer side: ground stop → arc to the
// nearest remote player within LG_BOUNCE_RANGE of the contact (any
// angle), else the observed bolt terminates at the contact like the
// shooter's does. Cosmetic - the server's pick is the truth.
// Beam start is the shooter's rendered muzzle when it's sane (the wire
// origin is the server eye position; a beam issuing from the chest reads
// detached in third person). The contact march stays on the aim line -
// only the drawn start moves.
function paintLgBeam(deps: NetCtx['deps'], ownerId: string, origin: THREE.Vector3, dir: THREE.Vector3): void {
  const shooter = deps.world.remotePlayers.get(ownerId);
  const start = shooter?.model?.muzzleWorld(_lgStart)
    && _lgStart.distanceToSquared(origin) < 4 ? _lgStart : origin;
  const terr = deps.lazyTerrain();
  for (let d = 1.5; d <= LG_RANGE; d += 1.5) {
    _bP.copy(origin).addScaledVector(dir, d);
    if (_bP.y < terr.getHeight(_bP.x, _bP.z)) {
      deps.lazyEffects().spawnBeam(start, _bP, 0x8F_DC_FF);
      let bestD2 = LG_BOUNCE_RANGE * LG_BOUNCE_RANGE;
      let hit: THREE.Vector3 | null = null;
      for (const rp of deps.world.remotePlayers.values()) {
        if (rp.isDead) {continue;}
        const d2 = _bP.distanceToSquared(rp.pos) - 0.5; // capsule slack
        if (d2 < bestD2) { bestD2 = d2; hit = rp.pos; }
      }
      if (hit) {deps.lazyEffects().spawnBeam(_bP, hit, 0x8F_DC_FF);}
      return;
    }
  }
  deps.lazyEffects().spawnBeam(start, origin.clone().addScaledVector(dir, LG_RANGE), 0x8F_DC_FF);
}

// Shocklance zap, observer side: three colored rods fanning the honest
// stop (terrain march like the shooter's own trace) + the layered arc
// burst only when it lands - same "air shots stay invisible" rule.
const LANCE_STRAND_COLORS = [0xA0_50_FF, 0x40_70_FF, 0xFF_C0_50] as const;
const _lanceUp = new THREE.Vector3();
const _lanceSide = new THREE.Vector3();
const _lanceTip = new THREE.Vector3();
function paintLanceBolt(deps: NetCtx['deps'], origin: THREE.Vector3, dir: THREE.Vector3): void {
  const terr = deps.lazyTerrain();
  let d = LANCE_RANGE;
  for (let m = 1.5; m <= LANCE_RANGE; m += 1.5) {
    _bP.copy(origin).addScaledVector(dir, m);
    if (_bP.y < terr.getHeight(_bP.x, _bP.z)) { d = m; break; }
  }
  _bP.copy(origin).addScaledVector(dir, d);
  // Fan the strand tips around the contact - same storm read as the
  // shooter's triple-beam, at rod-Flash cost.
  _lanceUp.set(0, 1, 0);
  if (Math.abs(dir.y) > 0.7) {_lanceUp.set(1, 0, 0);}
  _lanceSide.crossVectors(dir, _lanceUp).normalize();
  _lanceUp.crossVectors(_lanceSide, dir).normalize();
  for (let i = 0; i < LANCE_STRAND_COLORS.length; i += 1) {
    const fan = i - 1; // -1, 0, +1
    // On a whiff each strand bleeds out at a different depth (0.62/0.78/
    // 0.94 of the stop) - ragged along the SAME tight line: the stagger
    // sells dissipation without the fan reading as a scattergun.
    const reach = d < LANCE_RANGE ? d : d * (0.62 + i * 0.16);
    _lanceTip.copy(origin).addScaledVector(dir, reach)
      .addScaledVector(_lanceSide, fan * 0.4)
      .addScaledVector(_lanceUp, fan * 0.18);
    deps.lazyEffects().spawnBeam(origin, _lanceTip, LANCE_STRAND_COLORS[i]!);
  }
  deps.world.explosions.push(new Explosion(
    // Landed: center on the true contact. Whiff: pop at the farthest
    // strand's end - the charge's last reach before it crackles out.
    deps.lazyScene(), d < LANCE_RANGE ? _bP : _lanceTip, true, 0, terr,
    (d < LANCE_RANGE ? 5.5 : 2.4) / EXPLOSION_VFX_RADIUS,
    d < LANCE_RANGE ? 0xB0_60_FF : 0x90_50_FF, 'arc',
  ));
}

type Pos3 = { x: number; y: number; z: number };

/** Wire blast point bookkeeping: stamp the authority's detonation for
 *  kb-echo reads and re-center any self-shove stamps this replica
 *  painted (a painted-center stamp misses a legitimate echo -
 *  double-shove + false kb-echo). */
function wireBlastPoint(deps: NetDeps, projectileId: string, position: Pos3): void {
  projWireAt.set(projectileId, { at: position, t: performance.now() });
  for (const k of projWireAt.keys()) {if (performance.now() - projWireAt.get(k)!.t > 15_000) {projWireAt.delete(k);}}
  for (const s of deps.world.selfBlastStamps) {
    if (s.pid === projectileId) {s.wireAt = position; s.wireT = performance.now(); s.x = position.x; s.y = position.y; s.z = position.z;}
  }
}

/** ghostBodyPop repaint - identical for remote replicas and MY shell:
 *  a body-hit shell suppressed its predicted blast, so the wire owns
 *  the real detonation and paints it at the stamped contact point. */
function ghostBodyBlast(deps: NetDeps, p: Projectile, position: Pos3): void {
  const at = new THREE.Vector3(position.x, position.y, position.z);
  if (p.config.noExplosion) {
    // noExplosion shells never painted a dome to suppress - the wire
    // point owes the same kinetic pop their contact path draws.
    kineticHitFx(deps, p, at);
    return;
  }
  deps.world.explosions.push(new Explosion(
    deps.lazyScene(), at, true, p.age, deps.lazyTerrain(),
    p.explosionRadius / EXPLOSION_VFX_RADIUS, p.config.damageColor, p.config.vfx));
  // blastFx records every other blast here - without it the wire
  // knockback echo finds no blast and warns + paints a phantom boom.
  deps.explosionTracker.addExplosion(at, p.force, p.shooterId ?? deps.lazyNetworkManager().getLocalPlayerId());
}

/** The owned-shell half of a destroy: registry lookup on id-or-shotId,
 *  traj divergence, clip stash, explode, ghost repaint, unlink. */
function localDestroyed(deps: NetDeps, nm: NetCtx['nm'], a: DestroyArgs): void {
  const { projectileId, shotId, position, srvAge, planted } = a;
  const registry = deps.world.projectileRegistry;
  const localProjectile = registry.byId.get(projectileId)
    ?? (shotId ? registry.byShotId.get(shotId) : undefined);
  if (!localProjectile) {return;}
  // Read pos BEFORE the snap moves it (see the epoch comment inline).
  const preSnap = localTrajProbe(nm, localProjectile, position, srvAge);
  if (position) {snapToContact(localProjectile, position);}
  stampPlanted(localProjectile, planted);
  // offM as a population - replica-vs-fate distance for every owned
  // shell, not just the ones that painted a ghost hit. Outliers tag
  // weapon + whether the replica already popped on its own contact.
  // Bounced replicas measured their own counter - post-bounce linear
  // extrapolation can't recover the real path, so a legit ricochet
  // reads as huge arc divergence and buries the spawn-divergence p50.
  // Self-popped replicas get one too: a replica that already detonated
  // on a stale-render capsule (remote-lead ghost gap) sits ~speed×lag
  // off the wire contact - that's the inherent lag-comp visibility
  // gap, not a spawn-epoch error, and it buried wt3 behind it.
  if (preSnap !== -1) {noteTrajOutcome(localProjectile, preSnap, position, srvAge, a.hit);}
  stashClipMeta(localProjectile);
  localProjectile.explode();
  if (localProjectile.ghostBodyPop && position) {ghostBodyBlast(deps, localProjectile, position);}
  registry.byId.delete(projectileId);
  if (localProjectile.shotId) {registry.byShotId.delete(localProjectile.shotId);}
  if (localProjectile.fanSlot) {registry.byFanSlot.delete(localProjectile.fanSlot);}
}

// Melee swings carry a fake velocity (it's a swing marker, not a shell)
// - painting the generic projectile would fly a rocket out of a fist.
function meleeFlash(deps: NetDeps, origin: THREE.Vector3, dirV: THREE.Vector3): void {
  const hit = origin.clone().addScaledVector(dirV.normalize(), MELEE_RANGE * 0.7);
  deps.world.explosions.push(new Explosion(
    deps.lazyScene(), hit, true, 0, deps.lazyTerrain(),
    (getWeaponStats(WeaponType.Melee).aoeRadius * 0.7) / EXPLOSION_VFX_RADIUS, 0xAA_DD_FF, 'punch',
  ));
  // Enemy swings get the slash arc too - the streak is what makes a
  // punch readable at range (there's no arm animation to read).
  swingSwipe(deps.lazyScene(), origin, dirV);
}

// Swing markers and beam-class weapon fire carry no projectile body -
// the message is cosmetic, so paint the punch flash / instant shaft a
// player's weld paints instead of flying a slow fake bolt. */
function cosmeticShot(deps: NetDeps, ownerId: string, weaponType: number | undefined, origin: THREE.Vector3, dir: THREE.Vector3): boolean {
  if (weaponType === WeaponType.Melee) {
    meleeFlash(deps, origin, dir);
  } else if (weaponType === WeaponType.Lightning) {
    paintLgBeam(deps, ownerId, origin, dir);
  } else if (weaponType === WeaponType.Shocklance) {
    paintLanceBolt(deps, origin, dir);
  } else {
    return false;
  }
  deps.world.remotePlayers.get(ownerId)?.fire(weaponType);
  sfx.shotAt(origin, weaponType, deps.world.remotePlayers.get(ownerId)?.vel);
  return true;
}

interface DestroyArgs { projectileId: string; shotId?: string; position?: Pos3; srvAge?: number; fizzle?: boolean; planted?: boolean; hit?: boolean }

/** Authority destroy for a wire projectileId: fizzle early-out, wire
 *  blast-point bookkeeping, remote replica teardown, then the
 *  owned-shell half (registry lookup on id-or-shotId echo). */
function killRemoteReplica(deps: NetDeps, remoteProjectile: Projectile | undefined, position: { x: number; y: number; z: number } | undefined, planted: boolean | undefined, srvAge: number | undefined): void {
  if (false as boolean && remoteProjectile?.wireDriven && position && srvAge !== undefined && !remoteProjectile.exploded) {
    // C6: the replica renders trailing history - snapping to the contact
    // now would teleport it forward by the whole interp delay. Instead
    // clamp the timeline at the death age: the shell flies its exact
    // true path INTO the contact point and detonates on arrival.
    remoteProjectile.wireDeath = { age: srvAge, x: position.x, y: position.y, z: position.z };
    stampPlanted(remoteProjectile, planted);
    if (remoteProjectile.ghostBodyPop) {ghostBodyBlast(deps, remoteProjectile, position);}
    return;
  }
  if (!remoteProjectile) {return;}
  snapToContact(remoteProjectile, position);
  stampPlanted(remoteProjectile, planted);
  remoteProjectile.popClass = 'wire'; // the authority's detonation, not a painted contact
  remoteProjectile.explode(); // onExploded records + unmaps
  // Body-hit replica suppressed its predicted blast (ghostBodyPop) -
  // the wire owns the real detonation, so paint it at the stamped
  // contact point now.
  if (remoteProjectile.ghostBodyPop && position) {ghostBodyBlast(deps, remoteProjectile, position);}
}

/** C6 backup path: never reseat - buffer the keyframe on the shell
 *  timeline. interpWire renders exact history from these; the render
 *  target trails far enough behind that this bounce is already committed
 *  history before it becomes visible. Out-of-order or duplicate keyframes
 *  insert by age so a reordered packet can't scramble the timeline.
 *  arrivalWall is transit-compensated: the keyframe is already one uplink
 *  old when it lands, and stamping raw arrival would regress the
 *  server-age estimate by that transit at every handoff. */
function bufferC6Keyframe(rp: Projectile, age: number, position: { x: number; y: number; z: number }, velocity: { x: number; y: number; z: number }, transitMs: number): void {
  const kf = { age, x: position.x, y: position.y, z: position.z, vx: velocity.x, vy: velocity.y, vz: velocity.z, arrivalWall: performance.now() - transitMs };
  const buf = rp.kfBuf;
  if (buf.length > 0 && age < buf[buf.length - 1].age) {
    let ins = buf.length;
    while (ins > 0 && buf[ins - 1].age > age) {ins -= 1;}
    buf.splice(ins, 0, kf);
  } else {buf.push(kf);}
  if (buf.length > 16) {buf.splice(0, buf.length - 16);}
}

/** Culled-vs-dead discrimination: distant shells never replicate here
 *  at all, yet their keyframes broadcast to everyone - that traffic is
 *  structural noise, not a leak. A keyframe for a shell this client DID
 *  replicate (id in the seen set) means the replica died before the
 *  correction landed - either honest death ordering or chaos-divergent
 *  early death, the only share worth counting. */
/** Unsynced clock: the snap alone is still the correction - the next
 *  regular tick replays forward from server truth regardless. The
 *  keyframe age is the shell's own timeline (not wall-clock), so it
 *  reseats even here: pos/vel now hold the state valid AT that age, and
 *  a drifted clock would skew fuse timing and the death-probe epoch math
 *  against a correctly-placed shell. */
function snapKeyframeUnsynced(rp: Projectile, position: { x: number; y: number; z: number }, velocity: { x: number; y: number; z: number }, age: number | undefined): void {
  rp.pos.set(position.x, position.y, position.z);
  rp.vel.set(velocity.x, velocity.y, velocity.z);
  if (age !== undefined) {rp.age = age;}
}

function countOrphanKeyframe(projectileId: string): void {
  if (seenShellIds.has(projectileId)) {parityProbes.keyframeDeadLate = (parityProbes.keyframeDeadLate ?? 0) + 1;}
  else {parityProbes.keyframeUnbound = (parityProbes.keyframeUnbound ?? 0) + 1;}
}

function handleFizzle(deps: NetDeps, remoteProjectiles: Map<string, Projectile>, a: DestroyArgs): void {
  const rp = remoteProjectiles.get(a.projectileId);
  if (rp) {rp.popClass = 'wire'; rp.explode();}
  const reg = deps.world.projectileRegistry;
  (reg.byId.get(a.projectileId) ?? (a.shotId ? reg.byShotId.get(a.shotId) : undefined))?.explode();
}

function handleProjectileDestroyed(deps: NetDeps, nm: NetCtx['nm'], remoteProjectiles: Map<string, Projectile>, a: DestroyArgs): void {
  const { projectileId, shotId, position, fizzle, planted } = a;
  parityProbes.destroysSeen += 1;
  if (deps.world.playbackMode) {return;}
  // Chambered fizzle: the owner's refire faded this shell - both copies
  // shrink out via explode() (trail fade, no blast paint), and no
  // parity/shove bookkeeping: the shell's fate was never a detonation.
  if (fizzle) {handleFizzle(deps, remoteProjectiles, a); return;}
  // Kill remote projectile (explode so trail particles fade out naturally).
  // Delete the map entry now - the visual fade lives on world.projectiles,
  // not this map; keeping dead entries leaks one record per shot ever fired.
  // Attach the wire detonation to any self-shove stamp this replica
  // painted - a self-popped replica is already off the map, so this
  // can't live inside the `remoteProjectile` check below. Stamps that
  // miss are exactly the self-pops (wire-snap users got the point).
  if (position) {wireBlastPoint(deps, projectileId, position);}
  killRemoteReplica(deps, remoteProjectiles.get(projectileId), position, planted, a.srvAge);
  // Kill local projectile if server says it's gone - explode to let
  // trails fade. The shotId covers destroys for shells whose server-id
  // echo never landed.
  // The authority's blast point for MY shell - damage-echo ghosts diff
  // it against where the hit painted to tell trajectory divergence
  // (srvAt far) from a shell that never ran (srvAt none). Key on the
  // echoed nonce, NOT a registry hit: the predicted shell self-destructs
  // on its painted contact, so pruneShots evicts it before 'gone'
  // lands - keying on localProjectile reported srvAt:none on every
  // real miss by construction.
  if (position && shotId) {noteShellFate(shotId, position);}
  localDestroyed(deps, nm, a);
}

// Freshest draw.seq a bloom echo has corrected from - see monotone
// adoption note below. Module scope is fine: one local player per client.
let lastBloomEchoDraw = -1;
interface CreateArgs { projectileId: string; ownerId: string; position: Pos3; velocity: Pos3; weaponType?: number; shotId?: string; pellet?: number; srvAge?: number; srvT?: number; variant?: number; bloomSeq?: number }

let remoteProjectilesFloodWarned = 0;

/** Re-anchor an owned shell onto the authority's arc: the server spawned
 *  at its rewind-origin with shadow-vel inherit, so the claim's live
 *  spawn state diverges by ~a transit of motion - compounding to 100m+
 *  over a flat flyer's fuse (the traj-outlier class). The echo's
 *  pos/vel IS the server's spawn state; project it forward by the
 *  server shell's age (~replica age minus claim transit). */
/** Exact server age on the echo beats the ping estimate - the wire
 *  now carries it; + (serverNow - srvT) measures the echo's own
 *  queue delay so a stalled create can't reset the clock backward
 *  (the traj-epoch starvation class). Fall back to the transit
 *  estimate on old peers.
 *  The bound shell is OUR prediction: lp.age is the exact time since
 *  the trigger pull in real time, and the server's fast-forwarded
 *  shell is the same logical age by construction (birth window rewind
 *  = ff window). The clock-synced (serverNow - srvT) estimator injected
 *  the uplink clock bias straight into the reanchor as a visual jump
 *  (sa-a +20-60ms epoch error = meters of along-arc splice at speed) -
 *  the painted age needs no clock agreement at all while it agrees.
 *  But when the server's measured uplink overshoots on one claim
 *  (clock-bias residual), the server shell is genuinely OLDER than
 *  the prediction: the position snap absorbs the gap while lp.age
 *  never resyncs, and the skew persists to destroy (traj-epoch, sa
 *  1.1 vs age 0.3). Beyond estimator noise the wire is law - adopt
 *  the authority's clock so fuse timing and the destroy-time probe
 *  agree with the server, error and all. Inside the noise band the
 *  smooth prediction clock stays the driver. */
function echoExactAge(nm: NetCtx['nm'], lp: Projectile, srvAge: number | undefined, srvT: number | undefined): number {
  const serverNow = nm().serverNowMs?.();
  // Keyframe-measured truth beats the essay's assumption: the wire clock
  // IS biased (birthLeadBias converges to -11..-18ms at prod latency,
  // measured independently of the clock by the keyframe along-track
  // error), so the echo age corrects by the same bias the remote-spawn
  // path already uses - same (serverNow - srvT) noise chain, same fix.
  // Smoothed transit, not per-message: raw one-way jitter lands in the
  // adopted age as birth position noise (the fast-shell paint-hole
  // machine). Bias correction stays OUT of the echo path - the A/B showed
  // it inflated splices. Systematic residual is the birthLeadBias
  // feedback's job on the spawn path.
  const echoAge = srvAge !== undefined && srvT !== undefined && serverNow !== undefined
    ? srvAge + Math.max(0, smoothEchoTransit((serverNow - srvT) / 1000))
    : undefined;
  // The 0.3 noise band this once had was the along-track divergence
  // factory: the systematic lag-window over-aging error (sa-a = 30-80ms
  // in every dump row) ALWAYS hides inside the band, so the wire-clock
  // age was never adopted and the reanchor projected the echo state to
  // the wrong instant - a constant along-track offset of speed×skew for
  // the rest of the flight (wt35 2-7m). The echo arrives ONCE per shell
  // - there is no repeated jitter to smooth - and the renderOffset
  // splice absorbs the one visual step. The wire clock is unbiased;
  // lp.age is systematically wrong by the lag-estimation error.
  if (echoAge !== undefined) {return echoAge;}
  return lp.age;
}

/** bind-splice outlier forensics: project the echo state back over its
 *  own srvAge to the server's rewind origin and measure against the
 *  prediction's shotOrigin - the earlier endpoints mixed epochs
 *  (flown-to vs birth) and read as noise. birthErr near zero with a big
 *  splice means the server birth is right but the FF epoch or velocity
 *  diverged; birthErr large names the rewind/plausibility window itself. */
function reportBindSpliceOutlier(deps: NetDeps, lp: Projectile, position: { x: number; y: number; z: number }, velocity: { x: number; y: number; z: number }, sa: number, spliceLen: number): void {
  const ebx = position.x - velocity.x * sa;
  const eby = position.y - velocity.y * sa + (lp.config.gravity ? 0.5 * GRAVITY * sa * sa : 0); // back-projecting from the END velocity: y0 = y(sa) - vy(sa).sa + .5g.sa^2
  const ebz = position.z - velocity.z * sa;
  const birthErr = Math.hypot(ebx - lp.shotOrigin.x, eby - lp.shotOrigin.y, ebz - lp.shotOrigin.z);
  deps.logger.warn(`bind-splice outlier ${spliceLen.toFixed(1)}m wt=${lp.config.weaponType} shot=${lp.shotId} birthErr=${birthErr.toFixed(1)}m echoBirth=(${ebx.toFixed(0)},${eby.toFixed(0)},${ebz.toFixed(0)}) origin=(${lp.shotOrigin.x.toFixed(0)},${lp.shotOrigin.y.toFixed(0)},${lp.shotOrigin.z.toFixed(0)}) player=(${deps.lazyPlayer().pos.x.toFixed(0)},${deps.lazyPlayer().pos.y.toFixed(0)},${deps.lazyPlayer().pos.z.toFixed(0)}) srvAge=${sa.toFixed(2)} age=${lp.age.toFixed(2)}`);
}

function reanchorToEcho(deps: NetDeps, nm: NetCtx['nm'], lp: Projectile, a: CreateArgs): void {
  const { position, velocity, srvAge, srvT } = a;
  if (!position || !velocity
      || !Number.isFinite(position.x + position.y + position.z + velocity.x + velocity.y + velocity.z)) {return;}
  // Age resolution lives in echoExactAge - the wire-age essay is there.
  const exactAge = echoExactAge(nm, lp, srvAge, srvT);
  if (srvAge !== undefined && srvT !== undefined) {noteEchoYouth((exactAge - lp.age) * 1000);}
  // Birth-divergence probe: pre-reanchor vel vs echo vel is the velocity
  // mismatch the authority adopted (aim x speed + inherit composition);
  // the post-reanchor renderOffset length is how far the server birth
  // re-seated the shell. Reported into the parity dump as bind-splice.
  const preVx = lp.vel.x, preVy = lp.vel.y, preVz = lp.vel.z, preAge = lp.age;
  lp.reanchorTo(position, velocity,
    srvAge ?? 0,
    exactAge ?? Math.max(0, lp.age - (nm().serverPingMs ?? nm().getPing()) / 2000));
  noteEchoBindProbes(deps, nm, lp, a, { vx: preVx, vy: preVy, vz: preVz, age: preAge });
}

/** Post-reanchor measurement bundle - outlier census, per-shot birth
 *  forensics (sa/ce/la decomposition), demo checkpoint. Everything here
 *  observes the reseat; none of it changes the shell. */
/** Per-shot birth forensics meta: sa = server age at echo stamp, ce =
 *  client clock-estimated elapsed since (serverNow - srvT), la = replica
 *  age at bind. youth = (sa+ce) - la decomposes into clock error (ce
 *  inflation) vs window error (sa itself) - the over/under-aging
 *  contradiction can't resolve without the split. ms units, signed alS:
 *  positive = the reseat jumped the shell FORWARD along its arc. */
function bindSpliceMeta(nm: NetCtx['nm'], lp: Projectile, srvAge: number | undefined, srvT: number | undefined, preAge: number, alS: number): { sa?: number; ce?: number; la: number; bw: number; alS: number } {
  const nowMs = nm().serverNowMs?.();
  return {
    sa: srvAge === undefined ? undefined : Math.round(srvAge * 1000),
    ce: srvT !== undefined && nowMs !== undefined ? Math.round(nowMs - srvT) : undefined,
    la: Math.round(preAge * 1000),
    bw: Math.round((lp as unknown as { bindWallDelta?: number }).bindWallDelta ?? -1),
    alS: Number(alS.toFixed(1)),
  };
}

function noteEchoBindProbes(deps: NetDeps, nm: NetCtx['nm'], lp: Projectile, a: CreateArgs, pre: { vx: number; vy: number; vz: number; age: number }): void {
  const { position, velocity, srvAge, srvT } = a;
  if (!position || !velocity) {return;}
  // Outlier census: a bind re-seating the shell >15m is never lag noise -
  // it names a broken birth derivation. Logged with both endpoints so the
  // match log can correlate it against respawn/death edges.
  const spliceLen = lp.renderOffset.length();
  if (spliceLen > 15) {reportBindSpliceOutlier(deps, lp, position, velocity, srvAge ?? 0, spliceLen);}
  const spLen = lp.renderOffset.length();
  const vLen = Math.hypot(lp.vel.x, lp.vel.y, lp.vel.z) || 1;
  const alS = spLen > 0 ? (lp.renderOffset.x * lp.vel.x + lp.renderOffset.y * lp.vel.y + lp.renderOffset.z * lp.vel.z) / vLen : 0;
  const along = Math.abs(alS);
  noteBindSplice(spLen,
    Math.hypot(lp.vel.x - pre.vx, lp.vel.y - pre.vy, lp.vel.z - pre.vz),
    lp.config.weaponType, lp.shotId || undefined, along,
    bindSpliceMeta(nm, lp, srvAge, srvT, pre.age, alS));
  // Birth-hold feedback: the backward reseat in seconds is the
  // uncompensated click-to-authority-birth lag - feed it so future
  // shells freeze at the muzzle for exactly that long. Negative alS =
  // echo corrected backward = prediction flew ahead = hold should grow.
  // One sample per shell, first echo only (renderOffset is fresh).
  // Velocity-mismatch gate: when the echo velocity diverges from the
  // prediction (bloom cone lockstep error, aim divergence), the reseat
  // is direction error not birth-TIME error - feeding it would teach
  // the integrator noise. Only near-matching velocities carry the
  // timing signal.
  const velDiff = Math.hypot(lp.vel.x - pre.vx, lp.vel.y - pre.vy, lp.vel.z - pre.vz);
  if (!lp.isRemote && vLen > 5 && velDiff < vLen * 0.02) {noteOwnBirthReseat(-alS / vLen);}
  // Demo: the authority just corrected this arc mid-flight - a Bounce
  // edge is the format's "re-seat on recorded state" checkpoint, so
  // validators/replay diff against the corrected arc, not the claim's.
  if (lp.demoProjectileId) {
    deps.lazyDemoManager?.()?.recordProjectileBounce(lp.demoProjectileId, lp.pos, lp.vel, lp.vel.clone().normalize());
  }
}

/** Bloom counters skew when a fire claim drops: the client already paid
 *  its seq on the pull but the server never ticked, so every later cone
 *  draws a different jitter until the next reclaim reseat. The echo's
 *  velocity IS the server's drawn dir - solve which seed produced it,
 *  adopt the authority's counter, and the prediction re-locks. Only runs
 *  when the predicted dir actually diverged from the echoed one. */
let bloomSkewDelta = 0;
function bloomBindResync(deps: NetDeps, nm: NetCtx['nm'], lp: Projectile, a: CreateArgs): void {
  const draw = lp.bloomDraw;
  if (!draw || !a.velocity) {return;}
  // Echo vel = ndir*speed + ownerVel*inherit - strip the inherit and
  // normalize to recover the server's drawn dir. ownerVel comes off the
  // same rewind the client predicted, so vel0 is the right subtraction.
  const inh = lp.config.inherit ?? 0.5;
  const sdx = a.velocity.x - draw.vel0.x * inh, sdy = a.velocity.y - draw.vel0.y * inh, sdz = a.velocity.z - draw.vel0.z * inh;
  const sl = Math.hypot(sdx, sdy, sdz);
  if (sl < 1e-6) {return;}
  const serverDir = { x: sdx / sl, y: sdy / sl, z: sdz / sl };
  const [u1c, u2c] = jitter01(idSeed(nm().getLocalPlayerId()) ^ draw.seq);
  const pred = coneDir(draw.base, u1c * Math.PI * 2, Math.sqrt(u2c) * draw.radius);
  const cosd = pred.x * serverDir.x + pred.y * serverDir.y + pred.z * serverDir.z;
  // Agreement band, not exactness: stripping inherit leaves residue from
  // vel0 rewind/quantization error (~0.23deg at chain-slug speed, worse
  // slower) - the old 0.99999 (0.26deg) threshold sat inside that noise,
  // so every echo false-positive healed: the counter churned per shot,
  // bloom visibly reset, bullets pulled center as server values got
  // adopted. 0.9998 (1.15deg) clears noise with margin; wrong-seed draws
  // at bloom radii still land far outside it.
  if (cosd > 0.9998) {return;}
  // Divergence proven: paints this shell stamped under the predicted
  // cone are geometrically false - mark the shot so their echoes void
  // instead of counting as unpaid.
  if (lp.shotId) {noteConeDivergence(lp.shotId);}
  bloomSyncStats.probes += 1;
  const solved = solveBloomSeq({
    playerId: nm().getLocalPlayerId(),
    weaponType: lp.config.weaponType as WeaponType,
    baseDir: draw.base, serverDir, guessSeq: draw.seq,
  });
  if (!solved) { bloomSyncStats.misses += 1; return; }
  bloomSyncStats.resyncs += 1;
  // Skew-drift tracking: with adoption removed, one drop/reorder skews
  // the counter permanently, so raw mismatch count is red forever after
  // the first event - useless as a health signal. The meaningful metric
  // is whether the skew CHANGES: a stable delta is one benign reorder
  // long past; a drifting one means drops/reorders are actively firing.
  const delta = solved.seq - draw.seq;
  if (delta !== bloomSkewDelta) { bloomSyncStats.drift += 1; bloomSkewDelta = delta; }
  // netSkew is NOT the solver delta - the solver is noise at small bloom
  // radii (a garbage +59 read in the 2026-11-27 30min soak whose glitch
  // census was simultaneously zero; a true 59-shot divergence would paint
  // ghost hits everywhere). The only truthful read is the echo-stamp
  // math below - when the adoption guard skips a stale echo, netSkew
  // keeps its last measured value rather than absorbing solver garbage.
  // delta still feeds drift, which is diagnostic-only.
  // Echo-stamped adoption (2026-11-27): the spawn echo now carries the
  // server's post-tick counter, so no seed-solving guesswork is needed.
  // corrected = serverStamp + pulls-since-this-shot: when aligned the
  // math is identity (no-op); when skewed it re-locks future shots to
  // the authority's count. The "skew costs nothing" assumption died to
  // the census: a 35m chaingun ghost hit (srvAt divergence on a perfect
  // paint) IS the cost - the server simulates a different shot than the
  // one the player sees. Reorder guard: only adopt off echoes for shots
  // near the counter's head - a stale reordered echo would rewind off
  // a long-digested count.
  if (a.bloomSeq !== undefined) {
    const pl = deps.lazyPlayer();
    // Monotone adoption: claim reorders permute the server's spawn order
    // itself, so echoes arrive out-of-draw-order exactly when corrections
    // matter. A stale echo's stamp predates the reorder and regressing
    // the counter to it re-skews what the newer echo just fixed - only
    // the freshest echo may correct. draw.seq is client pull numbering,
    // apples-to-apples across echoes regardless of adoptions.
    const fresh = draw.seq > lastBloomEchoDraw;
    if (pl && fresh && draw.seq >= pl.bloomSeq - 10) {
      lastBloomEchoDraw = draw.seq;
      const corrected = a.bloomSeq + (pl.bloomSeq - draw.seq - 1);
      // Truthful skew metric: the stamp is authoritative, the solver is
      // noise at small bloom radii (garbage deltas like +45 were solver
      // artifacts, not real skew). netSkew now reads the actual offset
      // the adoption corrects - post-fix it should hug zero.
      bloomSyncStats.netSkew = corrected - pl.bloomSeq;
      if (corrected !== pl.bloomSeq && corrected > 0) {
        bloomSyncStats.adopts = (bloomSyncStats.adopts ?? 0) + 1;
        pl.bloomSeq = corrected;
      }
    }
  }
  void deps;
}

/** Bind a server id echo to the local shell that spawned it - the spawn
 *  claim's shotId nonce comes back verbatim, so the link is exact (no
 *  FIFO, no position inference, immune to rejected/dropped claims). */
function linkOwnProjectile(deps: NetDeps, nm: NetCtx['nm'], a: CreateArgs): void {
  const { projectileId, shotId, pellet } = a;
  const registry = deps.world.projectileRegistry;
  let localProjectile;
  if (shotId !== undefined) {
    localProjectile = pellet === undefined ? registry.byShotId.get(shotId) : registry.byFanSlot.get(`${shotId}#${pellet}`);
  }
  if (!localProjectile) {
    // A missing entry after the nonce mint is either an echo that
    // outlived a fast-popping shell (nonce pruned at death - benign)
    // or a spawn that never sent shotId - a real wiring break.
    if (shotId === undefined) {
      deps.logger.warn(`[Net] projectileCreated ${projectileId} for an own shot carrying no shotId`);
    } else {
      deps.logger.debug(`[Net] projectileCreated ${projectileId} echo for a dead shell (shotId=${shotId})`);
    }
    return;
  }
  localProjectile.serverProjectileId = projectileId;
  localProjectile.boundAtAge = localProjectile.age;
  // Wall-clock spawn-to-bind: lp.age frozen at ~0 while wall time passes
  // means the shell never ticked (throttle); a small wall delta means the
  // spawn itself was late. The la0 reading can't split those without this.
  (localProjectile as unknown as { bindWallDelta?: number }).bindWallDelta = performance.now() - ((localProjectile as unknown as { spawnWallMs?: number }).spawnWallMs ?? performance.now());
  registry.byId.set(projectileId, localProjectile);
  noteShellId(projectileId);
  // The echo proves the claim landed - the intent ledger stops resending
  // it, and a skewed bloom counter self-heals off the echoed dir.
  nm().noteShotEcho(shotId);
  bloomBindResync(deps, nm, localProjectile, a);
  reanchorToEcho(deps, nm, localProjectile, a);
  // Burst pellet binding is one-shot - the slot frees once linked.
  if (localProjectile.fanSlot) {
    registry.byFanSlot.delete(localProjectile.fanSlot);
    localProjectile.fanSlot = null;
  }
}

/** Local-body pop judges us at the rewind epoch the server's bodySweep
 *  does - ghostBack ~ 0.7·(shooter transit + render lag) - not the
 *  live body, or a shell pops on us ~a transit early and the wire
 *  'gone' lands a full speed·transit ahead (self:0 traj-outlier). */
function wireLocalSweep(deps: NetDeps, nm: NetCtx['nm'], p: Projectile, ownerId: string): void {
  p.sweepLocal = (): THREE.Vector3 | null => {
    const pl = deps.lazyPlayer();
    if (pl.isDead) {return null;}
    // Server-side ghost-back for OUR body is shooterUplink +
    // shooterViewLagOfUs - ourUplink - under symmetric links the
    // transit terms cancel and the remainder is the shooter's view
    // lag, which we measure locally as viewLagMs on that remote.
    // Fallback = our own one-way uplink (ping/2), not the old
    // 0.35·rtt estimate that sat between the epochs of nothing.
    const rp = deps.world.remotePlayers.get(ownerId);
    // Full rewind = shooterTransit + shooterViewLag - myTransit: the
    // shooter's viewLag alone is (shooterPing-myPing)/2 shallow - a
    // fat-pipe shooter's server body-sweeps me ~90ms deeper.
    const myPing = nm().serverPingMs ?? nm().getPing() ?? 0;
    const backMs = rp && rp.viewLagMs > 0 ? rp.rewindLocalMs(myPing)
      : myPing / 2;
    const m = histAt(deps.world.localPosHistory, backMs);
    if (!m) {return pl.pos;}
    _sweepGhost.set(m.x, m.y, m.z);
    return _sweepGhost;
  };
  p.localClass = (): string | undefined => deps.lazyPlayer().appliedClass;
}

/** How far along the wire arc the replica is on arrival: exact epoch
 *  (srvAge + echo transit) when the stamps ride, else a capped half-RTT
 *  estimate. -1 = dead on arrival (fuse already expired at spawn). */
function arrivalLead(nm: NetCtx['nm'], p: Projectile, srvAge: number | undefined, srvT: number | undefined): number {
  // Epoch: srvAge + (serverNow - srvT) is exact when both stamps ride
  // the echo - intent lag AND echo transit measured, nothing guessed.
  // Old peers/unsynced clock fall back to srvAge + half-RTT estimate.
  const serverNow = nm().serverNowMs?.();
  const exactAge = srvAge !== undefined && srvT !== undefined && serverNow !== undefined
    ? srvAge + Math.max(0, smoothEchoTransit((serverNow - srvT) / 1000))
    : undefined;
  const ttl = p.fuseTtl?.() ?? 0;
  if (exactAge !== undefined && ttl > 0 && exactAge >= ttl) {
    p.dispose();
    parityProbes.deadOnArrival += 1;
    return -1;
  }
  return exactAge ?? (srvAge ?? 0) + Math.min(0.15, (nm().serverPingMs ?? nm().getPing()) / 2000);
}

/** Render the replica leaving the shooter's rendered muzzle, not
 *  popping in `lead` meters downrange: the sim position stays
 *  wire-true (impact alignment), renderOffset walks the visual back
 *  to the muzzle and blends forward at <=10% of shell speed. A
 *  past-cap splice just pops - same unbrick as before. */
function muzzleSplice(p: Projectile, rp: { position: THREE.Vector3 }, origin: THREE.Vector3, lead: number): void {
  if (lead > 0) {p.renderOffset.copy(rp.position).sub(origin).addScaledVector(p.vel, -lead);}
  else {p.renderOffset.copy(rp.position).sub(origin);}
  if (p.renderOffset.lengthSq() > 100) {p.renderOffset.set(0, 0, 0);}
}

/** Death bookkeeping + demo edges + the shooter's recoil kick and
 *  muzzle audio - everything after the replica enters the world. */
function wireRemoteTail(deps: NetDeps, remoteProjectiles: Map<string, Projectile>, p: Projectile, origin: THREE.Vector3, a: CreateArgs): void {
  const { projectileId, ownerId, position, velocity, weaponType } = a;
  // Wire destroy only covers server-simmed shells - claim-path replicas
  // die locally on fuse/terrain, so record the death wherever it happens
  // and release the map entry either way.
  p.onExploded = (): void => {
    deps.lazyDemoManager?.()?.recordRemoteProjectileDestroyed(projectileId, p.pos);
    // Corpse ring for the victimhit probe: shells die AT the victim, so
    // the destroy edge reaps the replica before the hit edge scans -
    // the rendered death spot is the shell's last on-screen position.
    noteShellCorpse(p.shooterId, p.config.weaponType, p.rendered, p.shotId, projectileId);
    remoteProjectiles.delete(projectileId);
  };
  p.onDemoBounce = (pos, bounceVel, normal): void => {
    deps.lazyDemoManager?.()?.recordRemoteProjectileBounce(projectileId, pos, bounceVel, normal);
  };
  deps.lazyDemoManager?.()?.recordRemoteProjectileFired(projectileId, position, velocity, weaponType ?? p.config.weaponType, ownerId);
  // Gun recoil kick on the shooter's remote model
  deps.world.remotePlayers.get(ownerId)?.fire(weaponType);
  sfx.shotAt(origin, p.config.weaponType, deps.world.remotePlayers.get(ownerId)?.vel);
}

/** Identity/team/demo hooks a wire replica needs before it enters the
 *  world - ownership stamps (never "mine"), roster team, fuse-jitter
 *  seed, ray-burst beam flash. */
function wireRemoteIdentity(deps: NetDeps, nm: NetCtx['nm'], p: Projectile, cfg: Projectile['config'], a: CreateArgs): void {
  const { projectileId, ownerId } = a;
  // Wire shells are NEVER "mine" - unset shooterId reads as local player
  // authorship in every feedback gate (hitmarker/numbers/self-splash
  // scale) and would even let a remote shell sendShot-claim its hits
  // under my id. Stamp the real owner.
  p.shooterId = ownerId;
  // Roster team - team-filtered solids (shield gates) pass an owner's
  // shell through when it matches, same as the server sim.
  p.shooterTeam = nm().getPlayers().get(ownerId)?.team ?? null;
  // Fuse jitter seeds from this id - the replica pops at the server's age.
  p.serverProjectileId = projectileId;
  // Ray-burst replicas discharge deterministically (delay/dir/range are
  // spawn-derived) - hook the beam flash so observers see the rail too.
  if (cfg.rayBurst) {
    const beamColor = cfg.glowColor;
    p.onRayBurst = (from, to): void => {
      deps.lazyEffects().spawnBeam(from, to, beamColor);
      sfx.at(from, 'shot_energy', 0.9, 1.3);
    };
  }
  p.spawnedThisFrame = false; // remote projectiles don't need first-frame skip
}

/** Spawn gates that reject the create without a replica: replay mode,
 *  hidden-tab backlog, own-shell nonce link, NaN vectors, the 512 cap.
 *  true = consumed (the caller returns). */
function createdEarlyOut(deps: NetDeps, nm: NetCtx['nm'], remoteProjectiles: Map<string, Projectile>, a: CreateArgs): boolean {
  const { ownerId, position, velocity, weaponType } = a;
  if (deps.world.playbackMode) {return true;} // live shots don't belong in the replay
  // Hidden tabs render nothing and the un-hide resync reaps remote
  // shells anyway - spawning them anyway just piles up a backlog the
  // 512 map-cap doesn't cover (the 709-shell drop + TrailDriver churn).
  if (document.hidden) {return true;}
  noteWeapon(ownerId, weaponType);
  // For own projectiles: link the server id to the local shell by nonce.
  if (ownerId === nm().getLocalPlayerId()) {
    linkOwnProjectile(deps, nm, a);
    return true;
  }
  // NaN spawn vectors seed a NaN trajectory - and a NaN trail emitter
  // paints the whole sky. normalize() on a zero vector is NaN too.
  if (!Number.isFinite(position.x + position.y + position.z
      + velocity.x + velocity.y + velocity.z)) {return true;}
  // Cap BEFORE constructing - a rejected spawn that already built its
  // Projectile leaks the TrailDriver, ribbons, quarks system and scene
  // meshes: the driver keeps ticking forever, pushing into pooled slots
  // (the 4M zombiePushes / 11k drivers flood after a hidden-tab pileup).
  if (remoteProjectiles.size >= 512) {
    if (remoteProjectilesFloodWarned === 0) {deps.logger.warn('[Net] remote projectile cap hit - dropping further spawns');}
    remoteProjectilesFloodWarned += 1;
    return true;
  }
  return false;
}

/** Wire create for a remote shell: spawn gates, cosmetic-class early
 *  out, replica construction (underground lift, sweep/class hooks,
 *  epoch splice), then the death/demo/audio tail. */
/** Underground spawn: a wire origin already below the heightmap can
 *  never "cross" terrain in the replica sweep - it tunnels forever.
 *  Seat it one radius above the surface (same lift bounceOffField
 *  gives after a real bounce) so the arc resumes above ground. */
function seatAboveTerrain(deps: NetDeps, cfg: Projectile['config'], origin: THREE.Vector3, remoteProjectile: Projectile): void {
  const terr = deps.lazyTerrain();
  if (!terr) {return;}
  const floor = terr.getHeight(origin.x, origin.z) + (cfg.bodyRadius ?? 0.2) + 0.05;
  if (origin.y < floor) {origin.y = floor; remoteProjectile.pos.y = floor;}
}

function handleProjectileCreated(deps: NetDeps, nm: NetCtx['nm'], remoteProjectiles: Map<string, Projectile>, a: CreateArgs): void {
  const { projectileId, ownerId, position, velocity, weaponType, srvAge, srvT, variant } = a;
  if (createdEarlyOut(deps, nm, remoteProjectiles, a)) {return;}
  const vel = new THREE.Vector3(velocity.x, velocity.y, velocity.z);
  const origin = new THREE.Vector3(position.x, position.y, position.z);
  const dir = vel.lengthSq() > 0 ? vel.clone().normalize() : new THREE.Vector3(0, 0, 1);
  if (cosmeticShot(deps, ownerId, weaponType, origin, dir)) {return;}
  const cfg = (weaponType === undefined ? undefined : getProjectileConfig(weaponType)) ?? BOLT_CONFIG;
  const remoteProjectile = new Projectile(deps.lazyScene(), origin, dir, new THREE.Vector3(0, 0, 0), cfg);
  // The wire edge's shotId links the replica to its hit edges - victimhit
  // exact-matching and the corpse ring are blind without it.
  if (a.shotId !== undefined) {remoteProjectile.shotId = a.shotId;}
  // Wire-driven bounce pilot (GL): replicas replay keyframes, never self-bounce.
  if (cfg.bounces === true) {remoteProjectile.wireDriven = true;}
  if (variant !== undefined) {remoteProjectile.applyVariant(variant);}
  remoteProjectile.vel.copy(vel); // override with exact server velocity
  seatAboveTerrain(deps, cfg, origin, remoteProjectile);
  remoteProjectile.isRemote = true;
  // Cosmetic body-pop needs the local body too - same lazy reads the
  // own-shell path uses (null while dead = no sweep target).
  wireLocalSweep(deps, nm, remoteProjectile, ownerId);
  // The shooter's rendered remote can sit a leash-width off the server's
  // spawn point - seed the render offset from the model we see so the
  // shell leaves that muzzle and blends onto the true trajectory instead
  // of popping in offset from the model while the flash plays on it.
  // Beyond ~10m the remote is mid-reseat anyway; a swooping shell reads
  // worse than the pop there.
  const rp = deps.world.remotePlayers.get(ownerId);
  wireRemoteIdentity(deps, nm, remoteProjectile, cfg, a);
  const lead = arrivalLead(nm, remoteProjectile, srvAge, srvT);
  if (lead < 0) {return;}
  // The echo state is already valid at srvAge (post-fast-forward epoch),
  // so the replica seeds that age and advances only the echo's own
  // transit - advancing the full lead would fly the birth window twice.
  const stateAge = srvAge ?? 0;
  remoteProjectile.age = stateAge;
  const delta = Math.max(0, lead - stateAge);
  if (rp) {muzzleSplice(remoteProjectile, rp, origin, delta);}
  // Self-simulating replicas advance the echo's transit like every other
  // shell - the C6 never-advance branch left bounce replicas a full
  // transit behind authority at birth, and every keyframe then measured
  // a phantom 2-4m 'divergence' that was really the baked-in lag.
  // Self-calibrating birth epoch: early keyframes measure the systematic
  // per-connection birth-time error (clock bias + mean transit) directly;
  // feeding it back here removes the systematic component without ever
  // trusting the clock. Positive bias = replicas land ahead of authority
  // = advance less. Clamped: feedback can never run the shell negative.
  const biasedDelta = Math.max(0, delta - Math.max(-0.1, Math.min(0.1, birthLeadBias.seconds)));
  if (biasedDelta > 0) {remoteProjectile.advanceBy(biasedDelta);}
  deps.world.projectiles.push(remoteProjectile);
  remoteProjectiles.set(projectileId, remoteProjectile);
  noteShellId(projectileId);
  wireRemoteTail(deps, remoteProjectiles, remoteProjectile, origin, a);
  // A stick inside the birth lag-window edges BEFORE this spawn - the
  // stash applies it now instead of dropping the correction.
  const pend = pendingWireSticks.get(projectileId);
  if (pend) {pendingWireSticks.delete(projectileId); applyWireStick(deps, remoteProjectile, pend.playerId, pend.off, pend.position);}
}

export function wireProjectiles(ctx: NetCtx): void {
  const { deps, networkManager, nm } = ctx;

  const remoteProjectiles = new Map<string, Projectile>();

  // Wire create - handler domain lives at module scope; remoteProjectiles
  // is the per-wire replica map both halves share.
  // oxlint-disable-next-line max-params - signature mandated by NetworkManager
  networkManager.onProjectileCreated = (projectileId: string, ownerId: string, position: { x: number; y: number; z: number }, velocity: { x: number; y: number; z: number }, weaponType?: number, shotId?: string, pellet?: number, srvAge?: number, srvT?: number, variant?: number, bloomSeq?: number): void => {
    handleProjectileCreated(deps, nm, remoteProjectiles, { projectileId, ownerId, position, velocity, weaponType, shotId, pellet, srvAge, srvT, variant, bloomSeq });
  };

  // Hitscan fire relay - observers get muzzle audio at the shooter's
  // server-stamped position plus a recoil kick on the remote model; beams
  // also paint a short tracer along the claimed aim dir.
  networkManager.onPlayerShot = (id, weaponType, pos, dir): void => {
    if (deps.world.playbackMode) {return;}
    noteWeapon(id, weaponType);
    const rp = deps.world.remotePlayers.get(id);
    const origin = pos && Number.isFinite(pos.x + pos.y + pos.z)
      ? new THREE.Vector3(pos.x, pos.y, pos.z)
      : rp?.position;
    if (!origin) {return;}
    rp?.fire(weaponType);
    sfx.shotAt(origin, weaponType ?? 0, rp?.vel);
    // Instant classes (beam weld, melee swing) paint the same flash the
    // shooter sees along the claimed aim - cosmetic only.
    if (dir && Number.isFinite(dir.x + dir.y + dir.z)) {
      const d = new THREE.Vector3(dir.x, dir.y, dir.z).normalize();
      if (Number.isFinite(d.x + d.y + d.z)) {cosmeticShot(deps, id, weaponType, origin, d);}
    }
  };

  // The gone edge carries the authority's contact point - the replica's
  // replay drifts past it by ~a transit of flight, so exploding where
  // the replay stood would center the predicted blast meters off the
  // real one (every blast stamp then misses its knockback echo and the
  // shove lands twice). Snap to the wire point before exploding.

  // oxlint-disable-next-line max-params - signature mandated by NetworkManager
  networkManager.onProjectileDestroyed = (projectileId: string, shotId?: string, position?: { x: number; y: number; z: number }, srvAge?: number, fizzle?: boolean, planted?: boolean, hit?: boolean): void => {
    handleProjectileDestroyed(deps, nm, remoteProjectiles, { projectileId, shotId, position, srvAge, fizzle, planted, hit });
  };

  /** Bounce keyframe: reseat the replica to the authority's exact
   *  post-reflection state, then replay forward the measured epoch.
   *  Chaos is bounded to one inter-bounce segment - without this the
   *  spawn noise amplifies across every ricochet (the 27-127m dmg-echo
   *  blast-center divergence population). Own-shell replicas keyed in
   *  the same map reseat too: blast stamps must live in server-truth
   *  space or the knockback echo phantom-center miss class returns. */
  networkManager.onProjectileBounced = (projectileId: string, position: { x: number; y: number; z: number }, velocity: { x: number; y: number; z: number }, age?: number, t?: number): void => {
    // Remote replicas AND own bound shells: the parity classes this
    // kills (dmg-echo/kb-echo blast-center divergence) live on the OWN
    // prediction - its registry binding is the whole point of the
    // keyframe. Wire is law even where the local input was exact:
    // bounce chaos amplifies any spawn rounding the same way.
    parityProbes.keyframesSeen = (parityProbes.keyframesSeen ?? 0) + 1;
    const rp = remoteProjectiles.get(projectileId) ?? deps.world.projectileRegistry?.byId.get(projectileId);
    // A keyframe for a shell already gone (or never replicated here -
    // distant remote shells cull) has nothing to correct; it is noise,
    // but COUNTED noise - a rising share means the destroy/replicate
    // ordering is leaking, not that keyframes misapply.
    if (!rp) {countOrphanKeyframe(projectileId); return;}
    if (!Number.isFinite(position.x + position.y + position.z + velocity.x + velocity.y + velocity.z)) {return;}
    const serverNow = nm().serverNowMs?.();
    const elapsed = age !== undefined && t !== undefined && serverNow !== undefined
      ? age + Math.max(0, (serverNow - t) / 1000)
      : undefined;
    if ((false as boolean) && age !== undefined) { // C6-interp retired to backup: replicas self-bounce now, keyframes reseat small noise
      bufferC6Keyframe(rp, age, position, velocity, (nm().serverPingMs ?? nm().getPing() ?? 100) / 2);
      return;
    }
    if (elapsed === undefined) {snapKeyframeUnsynced(rp, position, velocity, age);}
    else {keyframeReseat(rp, position, velocity, age!, elapsed);}
  };

  // Belt-sticky combo: the authority swallowed a belt sticky onto a
  // same-owner shell - parent the replica so it rides dead-center and
  // pops at the host's contact point (own shots already predicted the
  // catch; setting .host again is idempotent).
  networkManager.onProjRide = (riderId, hostId): void => {
    const reg = deps.world.projectileRegistry;
    const rider = remoteProjectiles.get(riderId) ?? reg.byId.get(riderId);
    const host = remoteProjectiles.get(hostId) ?? reg.byId.get(hostId);
    if (rider && host) {rider.host = host;}
  };

  // Glue correction - see applyWireStick. Edges that beat the spawn
  // (in-window sticks) stash and drain at creation instead of dropping.
  networkManager.onProjStick = (projectileId, playerId, off, position): void => {
    const reg = deps.world.projectileRegistry;
    const rp = remoteProjectiles.get(projectileId) ?? reg.byId.get(projectileId);
    if (!rp) {
      // Culled distant shells broadcast their sticks globally too - their
      // spawn never arrives here, so the stash would leak one entry per
      // distant lodge. Bound it; a full stash just drops the correction.
      if (pendingWireSticks.size < 64) {pendingWireSticks.set(projectileId, { playerId, off, position });}
      return;
    }
    applyWireStick(deps, rp, playerId, off, position);
  };

  // Server-paid spear reclaim: the owner's planted corpse near the edge
  // point shrinks away on every client; the owner also pockets the belt
  // charge back (server already refunded its own counter).
  networkManager.onSpearCollect = (ownerId, pos): void => {
    for (const p of deps.world.projectiles) {
      const dx = p.pos.x - pos.x, dy = p.pos.y - pos.y, dz = p.pos.z - pos.z;
      if (p.glue.embedded && dx * dx + dy * dy + dz * dz < 9) {p.glue.harvest(); break;}
    }
    if (ownerId === deps.lazyNetworkManager()?.getLocalPlayerId?.()) {
      const pl = deps.lazyPlayer();
      pl.beltCharges = Math.min(BELT_MAX, pl.beltCharges + 1);
      sfx.powerup('gem');
    }
  };
}
