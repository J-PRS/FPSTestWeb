// Blast force application: push/pull on the local player, creatures,
// nuggets, and remote players - plus splash damage numbers/health bars.
// Extracted from combat.ts; the explosion VFX path stays there.

import type * as THREE from 'three';

import { getProjectileConfig } from '../projectiles/index.js';
import { Projectile } from '../projectiles/Projectile.js';
import { aoeImpulse, aoeImpulseT1At, t1Minbox, aoeDamage as aoeDamageOf, KNOCKBACK_SCALE, BLAST_IMPULSE_MAX, SELF_SPLASH_MAX } from '../../../shared/combat.js';
import { getWeaponStats, WeaponType } from '../../../shared/weapons.js';
import { waterSubmerged } from '../../../shared/deployItems.js';
import { blastOccluded } from '../../../shared/solidWorld.js';
import type { CombatDeps } from './combat.js';
import type { Targetable } from '../entities/balls.js';
import type { RemotePlayer } from '../entities/RemotePlayer.js';
import * as sfx from '../core/sfx.js';
import { parityMiss, parityStamp, expectDamageEcho, kbEchoHorizon, kbStampDeadline, kbMissFields, projWireAt } from './parity.js';
import { ballGhostPos } from '../projectiles/sweep.js';
import { targetDemoId } from '../demo/types.js';
import { isBotId } from '../../../shared/botNames.js';
import { noteSplashGhostClaim } from './ghostClaim.js';

export interface BlastForceHooks {
  onTargetDestroyed(t: Targetable, impulse?: THREE.Vector3, weaponType?: number, shooterId?: string): void;
}

interface Forceable {
  pos: THREE.Vector3;
  applyKnockback(from: THREE.Vector3, force: number): void;
  applyPull(to: THREE.Vector3, force: number): void;
}

// Same LOS rule the server applies: a wall between blast and target
// swallows the prediction - keeps the client from flashing knockback/
// damage the funnel will never confirm (then resyncing it back).
const solids = () => Projectile.solidColliders;

const occluded = (pos: THREE.Vector3, target: THREE.Vector3): boolean =>
  solids().length > 0 && blastOccluded(pos, target, solids());

// Rewound-eval scratch - lazily cloned off the player so THREE stays a
// type-only import here (per-blast, not per-frame - allocation is fine).
let _rewound: THREE.Vector3 | null = null;
let _ghost: THREE.Vector3 | null = null;

// Splash damage-number color follows the weapon - getProjectileConfig
// looks up by wire weaponType (the array order isn't the enum).
function splashColor(weaponType?: number): string {
  return getProjectileConfig(weaponType ?? 0)?.damageColor ?? '#ffcc66';
}

/** One blast: where it went off, how hard it shoves, what it deals. */
export interface BlastArgs {
  pos: THREE.Vector3;
  radius: number;
  force: number;
  forceMode: 'push' | 'pull';
  forceMultiplier: number;
  aoeDamage: number;
  directHitTargetId: string | null;
  weaponType?: number;
  /** Offline bot shells carry their bot id so splash kills credit right. */
  shooterId?: string;
  /** Shell's flight time at detonation - offline kill-feed `[1.3s]` tag. */
  air?: number;
  /** The detonating shell's nonce - stamps splash predictions so a server
   *  whiff reads as a ghost the same way a direct hit does. */
  shotId?: string | null;
}

// self: my own blast - the server deliberately skips shove() for humans
// on their own blast (no echo will ever arrive: confirmation-free by
// protocol design, so expiry is silent). Offline has no echo lane either.
// Untracked remote children (cluster bomblets): the server's scatter is
// room.rng, not this replica's flight - expire silent like a self-shove.
function isEcholessShove(untracked: boolean, shooterId: string | undefined, connected: boolean): boolean {
  return untracked || shooterId === undefined || shooterId === 'local' || !connected;
}

// A feet-shot launch pays up to SELF_SPLASH_MAX - same rule the server
// charges bots, so the disc-jump is a real spend for humans too.
function selfSplashDmg(a: BlastArgs, dpx: number, scales: ReturnType<typeof getWeaponStats>['aoeScales'] | undefined,
  selfDamageMod: number, selfHit: boolean, enemyBlast: boolean | string | undefined): number {
  const { radius, aoeDamage } = a;
  if (selfHit) {return enemyBlast ? 0 : aoeDamage * selfDamageMod;}
  if (enemyBlast) {return aoeDamageOf(aoeDamage, dpx, radius, scales);}
  return Math.min(aoeDamageOf(aoeDamage, dpx, radius, scales) + SELF_SPLASH_MAX * (1 - dpx / radius), SELF_SPLASH_MAX) * selfDamageMod;
}

// Knockback reach = damage reach: the blast ends at aoeRadius, same
// bound the server applies and the ?debug gizmo draws.
function shoveImpulse(force: number, pos: THREE.Vector3, evalPos: THREE.Vector3, radius: number, player: { appliedClass: 'light' | 'medium' | 'heavy'; mods: { knockbackTaken: number } }): number {
  return Math.min(
    aoeImpulseT1At(force, pos, evalPos, radius, player.appliedClass) * KNOCKBACK_SCALE * player.mods.knockbackTaken,
    BLAST_IMPULSE_MAX);
}

// Record the applied delta - a refused verdict (stamp expiry with no
// echo) reverses exactly this, so a phantom shove can't displace the
// body and poison every later envelope eval.
function applyAndMeasureShove(player: { vel: { x: number; y: number; z: number } | null; applyKnockback: (pos: THREE.Vector3, f: number) => void; applyPull: (pos: THREE.Vector3, f: number) => void },
  pos: THREE.Vector3, impulse: number, forceMode: 'push' | 'pull'): { x: number; y: number; z: number } {
  const pv0 = player.vel ?? { x: 0, y: 0, z: 0 };
  const vx = pv0.x, vy = pv0.y, vz = pv0.z;
  if (forceMode === 'push') {player.applyKnockback(pos, impulse);}
  else {player.applyPull(pos, impulse);}
  const pv1 = player.vel ?? pv0;
  return { x: pv1.x - vx, y: pv1.y - vy, z: pv1.z - vz };
}

function blastBallDamage(deps: CombatDeps, hooks: BlastForceHooks, ball: Targetable & Forceable, db: number, a: BlastArgs, scales: ReturnType<typeof getWeaponStats>['aoeScales']): void {
  const { radius, aoeDamage, weaponType } = a;
  const dmg = aoeDamageOf(aoeDamage, db, radius, scales);
  if (dmg < 1) {return;}
  // Numbers are MY-hit feedback - a bot blast salting a creature
  // shouldn't stamp them under my crosshair (same gate as remotes).
  if (!a.shooterId) {deps.lazyDamageNumbers().spawn(ball.pos, dmg, splashColor(weaponType), deps.lazyCamera());}
  deps.reportTargetDamage?.(ball, dmg);
  // Every connected blast is server-paid: weapon shells detonate in
  // the authority's sim and deployable pops (mines) detonate in
  // tickMine + preySplash - a claim on top would double-pay.
  const splashServerPaid = weaponType !== undefined || deps.lazyNetworkManager?.()?.authoritySims?.() === true;
  if (ball.takeDamage(dmg, { serverPaid: splashServerPaid })) { hooks.onTargetDestroyed(ball, ball.vel, weaponType, a.shooterId); return; }
  if (!ball.hideHealthBar) {deps.lazyHealthBarSystem().spawnBall(ball, dmg, ball.health);}
  const dm = deps.lazyDemoManager();
  if (dm?.isRecording) {
    dm.recordTargetHit(targetDemoId(ball), { x: ball.pos.x, y: ball.pos.y, z: ball.pos.z }, { x: ball.vel.x, y: ball.vel.y, z: ball.vel.z }, ball.variant, ball.health);
  }
}

/** Water flat-shock mirrors combatBlast: the dome carried the shock -
 *  wet victims take the full envelope, no falloff. Melee exempt. */
function wetFlatShock(pos: THREE.Vector3, vpos: THREE.Vector3, weaponType: number | undefined): boolean {
  return weaponType !== WeaponType.Melee && Projectile.waterDomes.length > 0
    && waterSubmerged(pos, Projectile.waterDomes) && waterSubmerged(vpos, Projectile.waterDomes);
}

function splashRemoteFeedback(deps: CombatDeps, playerId: string, rp: RemotePlayer, a: BlastArgs,
  scales: ReturnType<typeof getWeaponStats>['aoeScales'] | undefined,
  vpos: THREE.Vector3): void {
  const { pos, radius, aoeDamage, shooterId, weaponType } = a;
  const dist = vpos.distanceTo(pos);
  // Hitmarker is personal feedback - a bot's blast (shooterId set)
  // clipping a remote isn't my frag to celebrate.
  if (!a.shooterId) {deps.lazyHud().showHitMarker();}
  const aoeDmg = wetFlatShock(pos, vpos, weaponType) ? Math.round(aoeDamage) : aoeDamageOf(aoeDamage, dist, radius, scales);
  const victimTeam = deps.lazyNetworkManager()?.getPlayers?.().get(playerId)?.team;
  const friendly = victimTeam !== undefined && victimTeam === deps.world.localTeam;
  // Splash on a player/bot shows a number too - direct hits had one
  // (impact.ts) but blast feedback stopped at the hitmarker, so the
  // common "rocket at their feet" read as dealing nothing.
  if (!a.shooterId && !friendly && aoeDmg >= 1) {
    deps.lazyDamageNumbers().spawn(rp.position, aoeDmg, splashColor(weaponType), deps.lazyCamera());
  }
  if (deps.botHit?.(playerId, aoeDmg, pos, shooterId, a.weaponType, a.air)) {return;} // local authority resolved it
  if (!friendly) {deps.lazyHealthBarSystem().predictDamage(playerId, aoeDmg);}
  stampSplashEcho(deps, playerId, a, aoeDmg, friendly, vpos);
}

function stampSplashEcho(deps: CombatDeps, playerId: string, a: BlastArgs, aoeDmg: number, friendly: boolean, vpos: THREE.Vector3): void {
  if (a.shooterId || friendly || aoeDmg < 1 || !deps.lazyNetworkManager()?.authoritySims?.()) {return;}
  const { pos, weaponType } = a;
  expectDamageEcho(playerId, aoeDmg, { wt: weaponType, shotId: a.shotId, at: { x: pos.x, y: pos.y, z: pos.z },
    vWire: { x: vpos.x, y: vpos.y, z: vpos.z }, vSpd: deps.world.remotePlayers.get(playerId)?.vel.length(),
    vSim: deps.world.remotePlayers.get(playerId)?.isSimulating, vCap: deps.world.remotePlayers.get(playerId)?.atCap });
  // Splash paint is exact evidence too, but explicitly non-direct: the
  // corpse lane may re-pay the blast envelope, never upgrade it to a body
  // hit the screen did not show.
  if (a.shotId != null) {noteSplashGhostClaim(playerId, vpos.x, vpos.y, vpos.z, a.shotId);}
}

function splashRemote(deps: CombatDeps, playerId: string, rp: RemotePlayer, a: BlastArgs, scales: ReturnType<typeof getWeaponStats>['aoeScales']): void {
  const { pos, radius, force, directHitTargetId, shooterId } = a;
  if (rp.isDead) {return;}
  _ghost ??= rp.position.clone();
  // The authority's rewind is shallower by the victim's own transit:
  // epoch = view + (victimPing - shooterPing)/2 - pass the shooter's
  // transit so a fat-pipe victim is judged where the server sees them.
  const nmPing = deps.lazyNetworkManager()?.serverPingMs ?? deps.lazyNetworkManager()?.getPing?.() ?? 0;
  const vpos = rp.ghostPosition?.(_ghost, shooterTransitMs(deps, shooterId, nmPing)) ?? rp.position;
  // Match server damage exactly: 1 - dist/radius inside radius, 0 outside -
  // knockback uses the same envelope (aoeImpulseT1), so nothing predicts
  // damage or shove the server never applies.
  const impulse = Math.min(aoeImpulseT1At(force, pos, vpos, radius, rp.armorClass) * KNOCKBACK_SCALE, BLAST_IMPULSE_MAX);
  if (impulse <= 0) {return;}
  if (occluded(pos, vpos)) {return;}
  // Remote knockback prediction disabled: a wrong guess slung the
  // body to a position the wire never produced (sling-then-warp).
  // Wire position updates carry the real shove ~1 tick out; damage
  // prediction below is unaffected. Re-enable via
  // rp.applyPredictedKnockback(pos, impulse, forceMode === 'pull', vpos)
  // once predicted-vs-wire parity is validated live.
  if (playerId === directHitTargetId) {return;}
  splashRemoteFeedback(deps, playerId, rp, a, scales, vpos);
}

function shooterTransitMs(deps: CombatDeps, shooterId: string | undefined, nmPing: number): number {
  if (shooterId === undefined || shooterId === 'local') {return nmPing / 2;}
  return (deps.world.remotePlayers.get(shooterId)?.wirePingMs ?? nmPing) / 2;
}

function applyForceToNuggets(deps: CombatDeps, 
  pos: THREE.Vector3,
  radius: number,
  force: number,
  forceMode: 'push' | 'pull'
): void {
  // Predict what the server applies (RoomPickups.knock): the shared
  // aoeImpulse falloff × 0.4 - NOT a.forceMultiplier: the server's
  // pickup knock ignores it, so a 0.4 push multiplier under-threw
  // every gem 2.5x and serverRest snapped it forward (nugrest spam).
  for (const n of deps.nuggets) {
    if (n.dead || n.collected) {continue;}
    const d = n.pos.distanceTo(pos);
    if (d >= radius) {continue;}
    const f = aoeImpulse(force, d, radius) * 0.4;
    if (forceMode === 'push') {n.applyKnockback(pos, f);}
    else {n.applyPull(pos, f);}
  }
}

function applyForceToBalls(deps: CombatDeps, hooks: BlastForceHooks, 
  a: BlastArgs,
  applyTo: (t: Forceable, f: number) => void,
  los = true,
): void {
  const { pos, radius, weaponType } = a;
  const scales = weaponType === undefined ? undefined : getWeaponStats(weaponType).aoeScales;
  for (const ball of deps.targets) {
    if (ball.dead) {continue;}
    // Net-driven creatures sit at the server's rewound epoch too -
    // creatureSweep rewinds transit+renderLag (ballGhostPos is filled
    // per tick in the combat pass). Live pos is the replay, not the
    // judgment.
    const bpos = ballGhostPos.get(ball) ?? ball.pos;
    const db = bpos.distanceTo(pos);
    const br = ball.hitRadius ?? ball.radius;
    // One envelope for every blast effect - the creature's own body
    // radius still counts (a surface graze is contact, like players).
    const threshold = radius + br;
    // The server's prey knock ignores occlusion - a flat distance
    // envelope - so los:false mirrors authority for knock prediction.
    // Boundary matches the server's `d > envelope` skip: a graze at
    // exactly radius+body still eats the shove there.
    if (db > threshold || (los && occluded(pos, bpos))) {continue;}
    applyTo(ball, a.force * a.forceMultiplier);
    blastBallDamage(deps, hooks, ball, db, a, scales);
  }
}

function shadowEvalPos(deps: CombatDeps, player: ReturnType<CombatDeps['lazyPlayer']>, shooterId: string | undefined, nmPing: number): THREE.Vector3 {
  const shooterRp = shooterId ? deps.world.remotePlayers.get(shooterId) : undefined;
  const shooterLagMs = shooterRp?.rewindLocalMs(nmPing) ?? 0;
  const lagSec = shooterId !== undefined && isBotId(shooterId) ? nmPing / 2000
    : Math.min(0.35, Math.max(0, shooterLagMs > 0 ? shooterLagMs / 1000 : nmPing / 2000 + 0.075));
  return lagSec > 0 && player.vel ? (_rewound ??= player.pos.clone()).copy(player.pos).addScaledVector(player.vel, -lagSec) : player.pos;
}

function consumeKbEcho(deps: CombatDeps, pos: THREE.Vector3, impulse: number, horizon: number, now: number): boolean {
  const rkb = deps.world.recentKb;
  const dupCands: number[] = [];
  for (let k = 0; k < rkb.length; k += 1) {
    const s = rkb[k]!;
    if (now - s.t < horizon && Math.hypot(s.x - pos.x, s.y - pos.y, s.z - pos.z) < 18) {dupCands.push(k);}
  }
  const dup = dupCands.length === 0 ? -1
    : dupCands.reduce((a, b): number => Math.abs((rkb[a]!.f ?? impulse) - impulse) <= Math.abs((rkb[b]!.f ?? impulse) - impulse) ? a : b);
  if (dup === -1) {return false;}
  rkb.splice(dup, 1);
  return true;
}

function settleShoveStamps(deps: CombatDeps, stamps: CombatDeps['world']['selfBlastStamps'], player: ReturnType<CombatDeps['lazyPlayer']>, now: number, horizon: number): void {
  for (let i = stamps.length - 1; i >= 0; i -= 1) {
    if (now > kbStampDeadline(stamps[i]!, horizon)) {
      if (!stamps[i]!.self) {
        const s = stamps[i]!;
        const wa = s.wireAt;
        // Echo arrived AND agrees - confirmed, not a miss. The consume
        // path lives in the replica explode, so a wire-pop shell
        // (pop: 'wire') never spends its stamp and every confirmed
        // shove expired as a false kb-echo with offM ~0.
        if (wa && Math.hypot(s.x - wa.x, s.y - wa.y, s.z - wa.z) < 6) {stamps.splice(i, 1); continue;}
        // Refused verdict - undo the predicted impulse before the next
        // eval reads the drifted body.
        if (s.iv && player.vel) {player.vel.x -= s.iv.x; player.vel.y -= s.iv.y; player.vel.z -= s.iv.z;}
        const kind = s.pid && !wa ? 'kb-pop-div' : 'kb-echo';
        parityMiss(kind, kbMissFields(s, now));
      }
      stamps.splice(i, 1);
    }
  }
  if (stamps.length > 8) {stamps.shift();}
}

function applySelfSplash(deps: CombatDeps, a: BlastArgs, player: ReturnType<CombatDeps['lazyPlayer']>, dpx: number,
  scales: ReturnType<typeof getWeaponStats>['aoeScales'] | undefined): void {
  const { pos } = a;
  const selfHit = a.directHitTargetId === 'local';
  const enemyBlast = a.shooterId && a.shooterId !== 'local';
  const selfDmg = selfSplashDmg(a, dpx, scales, player.mods.selfDamage, selfHit, enemyBlast);
  if (selfDmg < 1 || player.isDead) {return;}
  // Shield soaks self-splash too - the server holds health steady so
  // the only thing to report is the energy burn + its flash.
  if (player.isShielded) {
    player.absorbShieldDamage(selfDmg);
    deps.lazyHud().showShieldDamage(null, selfDmg);
    sfx.shieldHit();
    return;
  }
  player.lastDamageSource = enemyBlast
    ? `${a.shooterId!.replace('bot:', '')} blast`
    : 'cooked by your own blast'; // suicide reads as suicide, not "a crawler"
  // Own blast: server applies the self-splash now - claiming it
  // too would double-charge. Keep the local flash; yourHealth
  // echo corrects the bar. Enemy blasts: the same is true on
  // authoritySims() rooms - splashOne already applyDamage'd us -
  // so the claim only rides P2P (a host has no blast sweep).
  if (enemyBlast && deps.lazyNetworkManager?.()?.authoritySims?.() !== true) {
    deps.lazyNetworkManager?.()?.sendEnvironmentDamage(selfDmg, a.shooterId ?? undefined);
  }
  deps.lazyHud().showDamage(pos, selfDmg);
}

export function createBlastForce(deps: CombatDeps, hooks: BlastForceHooks): {
  applyExplosionForce: (a: BlastArgs) => void;
  applyForceToRemotes: (a: BlastArgs) => void;
  predictLocalShove: (pos: THREE.Vector3, radius: number, force: number, forceMode: 'push' | 'pull', shooterId?: string, meta?: { pid?: string; wt?: number; pop?: string; untracked?: boolean }) => boolean;
  applyForceToPrey: (pos: THREE.Vector3, radius: number, force: number, forceMode: 'push' | 'pull', wireTrue?: boolean) => void;
} {

  // Nuggets are light pickups - blast throws them at a boosted force so
  // explosions visibly scatter loot instead of it hovering through the blast


  // Splash actually hurts enemies - falloff-scaled like players, with
  // the same damage number + health bar feedback as direct hits
  // (without it, splash damage was invisible and read as "no damage").


  // Remote players: damage preview + predicted knockback. Prediction mirrors
  // the server's impulse math (T1 surface-distance ramp) and only bridges the
  // ~1 RTT before the victim's real trajectory streams back - RemotePlayer
  // runs it as dead reckoning and clears stale pre-hit snapshots so there's
  // no snap-back when interpolation resumes.
  // The authority's rewind is shallower by the victim's own transit:
  // epoch = view + (victimPing - shooterPing)/2 - pass the shooter's
  // transit so a fat-pipe victim is judged where the server sees them.


  /** Predicted splash for one remote: envelope + occlusion at the GHOST
   *  epoch (the server judges wirePosition rewound ~0.7·renderDelay, not
   *  the ~150ms interp-stale rendered body - live-vs-ghost eval was the
   *  orphan/dmg-echo driver), then feedback, numbers, echo stamp. */


  /** Feedback + echo stamp for a connected remote splash. Friendly splash
   *  deals nothing in team rooms (the server's rule) - the number/
   *  predicted dip must not lie ahead of it, so that check precedes ALL
   *  feedback, not just the echo stamp it used to gate. */


  // My blast predicted splash the server may whiff - stamp it like the
  // direct-hit path does or a silent splash miss reads as clean damage.
  // The server skips friendly damage in team rooms, so a stamped
  // teammate would be a false ghost - only stamp plausible victims.


  function applyForceToRemotes(a: BlastArgs): void {
    const scales = a.weaponType === undefined ? undefined : getWeaponStats(a.weaponType).aoeScales;
    for (const [playerId, rp] of deps.world.remotePlayers) {
      splashRemote(deps, playerId, rp, a, scales);
    }
  }

  /** The point the server judges this blast at: our movement SHADOW -
   *  pos ~uplink-transit ago, not the live render pos. Evaluating the
   *  envelope there stops rim hits flipping on the live-vs-shadow gap
   *  (the kb-echo class). Server rewind = shooterTransit + shooterViewLag
   *  - myTransit: the shooter's viewLag alone undershoots the ghost by
   *  (shooterPing - myPing)/2 - a fat-pipe shooter's server judges me
   *  ~90ms deeper than their rendered epoch (the f:30 pop:wire refuses).
   *  Bot shooters have no render pipeline - their rewind short-circuits
   *  to the victim's live wire pos (~uplink behind live), so the
   *  human-shooter model mispredicts rim blasts by ~vel*80ms (BOT rows).
   *  +75ms on the transit fallback covers the input interval + tick
   *  quantization the shadow sits behind even at LAN ping. */


  /** Reverse dedup: a wire `knockback` echo can beat its blast's replica
   *  explode (handlers run on arrival, the predicted shove waits for the
   *  next projectile tick). A recorded raw echo at this center means the
   *  shove already landed - consume it, don't re-apply. Same center+time
   *  identity rule as the stamp consume; force only disambiguates
   *  multiple same-spot echoes - a hard veto double-shoves. 18m +
   *  falloff-impulse match: replica centers diverge from the server's
   *  detonation by trajDiv's p95 (~25m tail), and recentKb carries the
   *  wire's APPLIED impulse, not the raw blast force. */


  /** Settle older stamps: a predicted shove the server never echoed back
   *  (~700ms past the consume window) was rejected server-side - loud
   *  parity miss, not a silent expiry. The recorded impulse reverses out
   *  so a phantom shove can't displace the body and poison later evals.
   *  pid without wireAt = the replica popped where the server shell
   *  never detonated (replica lifecycle, not a refusal) - 'kb-pop-div'. */


  /** Predicted shove for the LOCAL body - shared by authored blasts
   *  (applyExplosionForce) and remote-blast replicas (impact.ts). Returns
   *  true when the player sat inside the envelope - whether this call
   *  applied the impulse or a raced wire echo already spent it. */
  function predictLocalShove(pos: THREE.Vector3, radius: number, force: number, forceMode: 'push' | 'pull', shooterId?: string, meta?: { pid?: string; wt?: number; pop?: string; untracked?: boolean }): boolean {
    const player = deps.lazyPlayer();
    // Ledger the blast itself, not just the shove: when the wire
    // knockback arrives, net/players.ts can tell 'the blast rendered but
    // its envelope math said I was out' from a shove that truly came
    // from nowhere - only the second deserves the anomaly log.
    deps.explosionTracker.addExplosion(pos, force, shooterId ?? 'remote');
    // Dead body: the server judges at the respawn position, not where the
    // corpse lies - a predicted shove here can only be a phantom miss.
    if (player.isDead) {return false;}
    // The server judges this blast at its movement SHADOW - our position
    // ~uplink-transit ago - not at the live render pos. Evaluating the
    // envelope at the rewound pos is what the authority will see, so rim
    // hits stop flipping on the live-vs-shadow gap (the kb-echo class).
    // serverPingMs (reliable lane) is the truer uplink proxy than the
    // datagram ping; +75ms covers the input-processing interval + tick
    // quantization the shadow sits behind even at LAN ping.
    // The server's rewind depth isn't a fixed transit - splashOne judges
    // the victim at shooterTransit + the shooter's render lag - victim
    // uplink, i.e. roughly the shooter's viewLagMs of me. A skier at
    // 40m/s sits ~4m differently between the shallow fixed 75ms rewind
    // and the real ghost epoch - that gap IS the measured kb-echo miss
    // (offM:0 - same blast center, wrong victim point). Fall back to the
    // transit estimate when the shooter isn't a tracked remote.
    // Server rewind = shooterTransit + shooterViewLag - myTransit - the
    // shooter's viewLag alone undershoots the ghost by (shooterPing -
    // myPing)/2 - a fat-pipe shooter's server judges me ~90ms deeper
    // than their rendered epoch, the f:30 pop:wire refuse class.
    const evalPos = shadowEvalPos(deps, player, shooterId, nmPingMs());
    const dpx = evalPos.distanceTo(pos);
    const margin = radius - (dpx - t1Minbox(player.appliedClass));
    if (blastAbstains(shooterId, player, margin, pos, evalPos)) {return false;}
    const now = performance.now();
    const impulse = shoveImpulse(force, pos, evalPos, radius, player);
    if (margin < 1.5) {
      stampRimCarry(pos, now, shooterId, margin, meta);
      return false;
    }
    // Dedup, reverse direction: the knockback echo can beat its blast's
    // replica explode (handlers run on arrival, the predicted shove waits
    // for the next projectile tick). A recorded raw echo at this center
    // means the shove already landed - consume it, don't re-apply.
    const kbNm = deps.lazyNetworkManager?.();
    // Horizon extends while the wire starves - a stalled echo isn't a
    // refusal (a 1.4s inbound gap delays every echo past a flat 700ms).
    const horizon = echoHorizon(kbNm);
    if (consumeKbEcho(deps, pos, impulse, horizon, now)) {return true;}
    applyShoveStamped(player, pos, impulse, forceMode, shooterId, { meta, kbNm, horizon, now, margin });
    return true;
  }

  // Rim carry: the envelope edge genuinely can't be called client-side,
  // so the wire verdict carries the shove ~one transit late - by design.
  // But an UNstamped abstain leaves the echo unmatched, and the ledger
  // screams kb-unpredicted over designed behavior (prod: forces 0.2-7,
  // all rim-distance partial impulses). Stamp a zero-impulse carry: the
  // echo consumes it, applies whole as residual, and only a truly
  // unmatched echo ever reaches the unpredicted ledger.
  // self:true - expiry must stay silent in BOTH outcomes: an echo
  // consumes the carry, no echo means the server agreed we were out.
  // f:0 because the residual math tops up by (wire force - stamp.f)
  // and a carry applied nothing - the echo must land whole. iv=0
  // likewise keeps the expiry reversal a no-op.
  function stampRimCarry(pos: THREE.Vector3, now: number, shooterId: string | undefined, margin: number, meta?: { pid?: string; wt?: number; pop?: string }): void {
    deps.world.selfBlastStamps.push({ x: pos.x, y: pos.y, z: pos.z, ox: pos.x, oy: pos.y, oz: pos.z, t: now, by: shooterId, self: true, f: 0, m: Number(margin.toFixed(1)), iv: { x: 0, y: 0, z: 0 }, pid: meta?.pid, wt: meta?.wt, pop: meta?.pop });
  }

  // serverPingMs (reliable lane) is the truer uplink proxy than the
  // datagram ping.
  function nmPingMs(): number {
    return deps.lazyNetworkManager?.()?.serverPingMs ?? deps.lazyNetworkManager?.()?.getPing?.() ?? 0;
  }

  // Horizon extends while the wire starves - a stalled echo isn't a
  // refusal (a 1.4s inbound gap delays every echo past a flat 700ms).
  function echoHorizon(kbNm: ReturnType<NonNullable<CombatDeps['lazyNetworkManager']>> | undefined): number {
    return kbEchoHorizon(kbNm?.serverPingMs ?? kbNm?.getPing?.() ?? 0, kbNm?.msSinceLiveRx?.() ?? 0);
  }

  // Spawn shield: the server refuses enemy-blast shove/damage during the
  // window - predicting it anyway flies the protected player until the
  // silent resync snaps them back. Self blasts still predict.
  function blastAbstains(shooterId: string | undefined, player: ReturnType<CombatDeps['lazyPlayer']>, margin: number, pos: THREE.Vector3, evalPos: THREE.Vector3): boolean {
    const shielded = shooterId !== undefined && shooterId !== 'local' && performance.now() < player.protectedUntil;
    return shielded || margin < 0 || occluded(pos, evalPos);
  }

  /** Apply the impulse, stamp the prediction, settle older stamps. The
   *  server echoes this same shove back as a `knockback` message ~RTT
   *  later; net/players.ts consumes the stamp so the blast can't land
   *  twice. The wire force is the APPLIED impulse (falloff + perk + cap),
   *  not the raw blast force - stamping the raw value mismatched every
   *  non-point-blank echo, which both stranded the stamp (kb-echo) and
   *  let the echo double-shove. */
  function applyShoveStamped(player: ReturnType<CombatDeps['lazyPlayer']>, pos: THREE.Vector3,
    impulse: number, forceMode: 'push' | 'pull', shooterId: string | undefined,
    ctx: { meta?: { pid?: string; wt?: number; pop?: string; untracked?: boolean };
      kbNm: ReturnType<NonNullable<CombatDeps['lazyNetworkManager']>> | undefined;
      horizon: number; now: number; margin: number }): void {
    const { meta, kbNm, horizon, now, margin } = ctx;
    // Record the applied delta - a refused verdict (stamp expiry with no
    // echo) reverses exactly this, so a phantom shove can't displace the
    // body and poison every later envelope eval.
    const iv = applyAndMeasureShove(player, pos, impulse, forceMode);
    const stamps = deps.world.selfBlastStamps;
    // self: my own blast - the server deliberately skips shove() for
    // humans on their own blast (combatBlast splashTargets: shoveOnly
    // skips the wire echo - "humans self-predict their displacement").
    // No echo will ever arrive: confirmation-free by protocol design,
    // so expiry is silent. Remote blasts (by=shooterId) still audit.
    // Offline has no echo lane either - a bot-shooter blast stamped as
    // 'remote' can never be confirmed, so treat it self/silent or the
    // expiry reports a phantom kb-echo.
    // Untracked remote children (cluster bomblets): the server's scatter is
    // room.rng, not this replica's flight - a predicted shove's echo can't be
    // audited to a blast the authority never placed here. Still stamp for
    // center+time dedup, but expire silent like a self-shove.
    const echoless = isEcholessShove(meta?.untracked === true, shooterId, kbNm?.isConnected?.() ?? false);
    const stamp: (typeof stamps)[number] = { x: pos.x, y: pos.y, z: pos.z, ox: pos.x, oy: pos.y, oz: pos.z, t: now, by: shooterId, self: echoless, f: Math.round(impulse * 10) / 10, m: Number(margin.toFixed(1)), iv: { x: iv.x, y: iv.y, z: iv.z }, pid: meta?.pid, wt: meta?.wt, pop: meta?.pop };
    // Wire fate may already be in hand - a wire-destroyed replica pops
    // inside the destroy handler, AFTER the attach sweep ran, so the
    // stamp must look the point up itself or it sits unpaired till expiry.
    const fate = stamp.pid ? projWireAt.get(stamp.pid) : undefined;
    if (fate) {stamp.wireAt = fate.at; stamp.wireT = fate.t;}
    stamps.push(stamp);
    // Offline has no echo lane - stamping 'kb-echo' just reports the
    // self-shove as a parity miss at expiry; same reason `self` is set.
    if (kbNm?.isConnected?.() ?? false) {parityStamp('kb-echo');}
    settleShoveStamps(deps, stamps, player, now, horizon);
  }

  /** Self-AOE damage: a tiny fraction of what an enemy would take at the
   *  same distance - rocket jumps should be viable, not lethal. Faint
   *  vignette only, no hurt sound (JP: the grunt is too much for this).
   *  A bot-authored blast (shooterId set) is ENEMY fire, not a rocket
   *  jump - it deals full falloff damage and reports the bot as attacker.
   *  A direct hit already claimed its damage through the impact path
   *  (botHit → hurtLocal → envDamage). Remote targets dedupe on
   *  directHitTargetId; the local branch didn't - a direct hit claimed
   *  direct + splash (double damage, double rate-limit spend).
   *  A self direct hit can't go through sendShot - 'local' resolves
   *  to nothing server-side, so zeroing this meant shooting your feet
   *  cost nothing. My own shell pays the direct amount scaled by
   *  selfDamage through the env claim below (the splash pass is
   *  skipped so it can't double-pay). An ENEMY shell that direct-hit
   *  me is server-paid already - stay silent. */


  // Apply push/pull force to local player, balls, and remote players
  function applyExplosionForce(a: BlastArgs): void {
    // NaN center/params make every `d >= radius` compare FALSE - every
    // Forceable resolves the envelope against NaN and eats a NaN dir.
    if (!Number.isFinite(a.pos.x + a.pos.y + a.pos.z + a.radius + a.force)) {return;}
    const { pos, radius, force, forceMode, aoeDamage } = a;
    const scales = a.weaponType === undefined ? undefined : getWeaponStats(a.weaponType).aoeScales;
    const applyTo = (t: Forceable, f: number): void =>
      forceMode === 'push' ? t.applyKnockback(pos, Math.min(f, BLAST_IMPULSE_MAX)) : t.applyPull(pos, Math.min(f, BLAST_IMPULSE_MAX));

    const player = deps.lazyPlayer();
    const dpx = player.pos.distanceTo(pos);
    if (predictLocalShove(pos, radius, force, forceMode, a.shooterId,
      { untracked: a.shooterId !== undefined && a.shooterId !== 'local' && a.shotId == null })) {
      applySelfSplash(deps, a, player, dpx, scales);
    }
    const kbForce = force * KNOCKBACK_SCALE;
    applyForceToBalls(deps, hooks, Object.assign({}, a, {force: kbForce}), applyTo);
    applyForceToNuggets(deps, pos, radius, kbForce, forceMode);
    applyForceToRemotes(a);
    splashStructures(a, radius, aoeDamage, scales);
  }

  /** Deployables in the envelope - the offline mirror of the server's
   *  applyBlast sweep (connected, remote hurt is a no-op so the call is
   *  cheap prediction-side noise; blastRemotes early-outs anyway). Solo
   *  conquest nodes eat the same blast stream the Room's lattice listens
   *  to - presence-raze's ranged sibling, link-gated inside. */
  function splashStructures(a: BlastArgs, radius: number, aoeDamage: number,
    scales: ReturnType<typeof getWeaponStats>['aoeScales'] | undefined): void {
    const wStats = a.weaponType === undefined ? undefined : getWeaponStats(a.weaponType);
    const direct = wStats ? (wStats.directDamage || wStats.aoeDamage) : aoeDamage;
    deps.lazyDeployables?.()?.blastRemotes(a.pos, direct, aoeDamage, radius, { scales, weapon: a.weaponType, shooterId: a.shooterId });
    deps.world.soloConquest?.applyBlast(a.pos, aoeDamage, radius, a.shooterId, scales);
  }

  /** Blast knock on the replayed prey sims (balls + nuggets) for REMOTE-
   *  authored explosions. The authority shoves them instantly via the
   *  'prey' knock event, so a client that waits for the next segment
   *  eats ~0.5s × force of divergence - the 'segment rubberband' bursts
   *  whenever a bot blast salted a swarm. Players aren't here: the wire
   *  knockback echo + predictLocalShove own them. Damage stays server-
   *  declared (aoeDamage 0 → feedback skipped, kill edges confirm). */
  function applyForceToPrey(pos: THREE.Vector3, radius: number, force: number, forceMode: 'push' | 'pull', wireTrue = false): void {
    if (!Number.isFinite(pos.x + pos.y + pos.z + radius + force)) {return;}
    const kbForce = force * KNOCKBACK_SCALE;
    // No BLAST_IMPULSE_MAX here - the server's prey knock is the flat,
    // uncapped dir*force envelope (knockbackForce reaches 45 on the heavy
    // launchers). The player cap exists for feel, not authority: capping
    // the prediction under-shoved prey on exactly the blasts big enough
    // to rubberband hardest.
    const applyTo = (t: Forceable, f: number): void =>
      forceMode === 'push' ? t.applyKnockback(pos, f) : t.applyPull(pos, f);
    applyForceToBalls(deps, hooks, { pos, radius, force: kbForce, forceMode, forceMultiplier: 1, aoeDamage: 0, directHitTargetId: null }, applyTo, false);
    // Nuggets only on a wire-true center: a remote replica pops at its
    // painted contact, which can sit tens of meters off the authority's
    // detonation (offM≤84m in dumps) - a phantom-center knock rests the
    // gem where the server never moved it, a silent desync the rest edge
    // then snaps as nugrest. The server's own pickup-knock re-anchor
    // (pos+vel edge → relaunch) converges the tumble one transit later.
    if (wireTrue) {applyForceToNuggets(deps, pos, radius, kbForce, forceMode);}
  }

  return { applyExplosionForce, applyForceToRemotes, predictLocalShove, applyForceToPrey };
}
