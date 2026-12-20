/**

 * Impact handling - projectile exploded: effects, AOE claim, cluster pop,

 * ball/player hit resolution, kill pipeline. Split from combat.ts which

 * now only owns fire -> spawn -> per-frame update.

 */

import * as THREE from 'three';

import { Projectile } from '../../projectiles/Projectile.js';

import { BOLT_CONFIG, BOMBLET_CONFIG, DISC_CONFIG, computeAccuracy, shotScore, getProjectileConfig } from '../../projectiles/index.js';
import { EMBED_DEPTH } from '../../projectiles/projStuck.js';

import { Explosion } from '../../effects/explosion.js';

import { BallDebris } from '../../effects/debris.js';

import { SplatDecal } from '../../effects/splat.js';

import { Nugget } from '../../entities/Nugget.js';
import { PICKUP_ACCENT, pickupParts } from '../../entities/PickupModel.js';
import { tokenTier } from '../../../../shared/pickups.js';
import { waterSubmerged, WATER_KINETIC_TAKEN, WATER_SHOCK_TAKEN } from '../../../../shared/deployItems.js';

import { burstGibs } from '../../entities/swarms.js';

import { screenShake } from '../../effects/screenShake.js';
import { edgeFeel } from '../../effects/edgeFeel.js';

import { dirtGeyser } from '../../effects/vfx.js';

import * as sfx from '../../core/sfx.js';
import { fxJobSample } from '../loopPerf.js';

import { EXPLOSION_VFX_RADIUS, CHAINGUN_RATE, } from '../../core/config.js';

import { WeaponType, directHitAoeBonus, roomDirectDamage, getWeaponStats, serverSimmed, IGUN_AOE_MULT, PROJVAR_TIPPED, tipSourceWeapon, AOE_VFX_SCALE } from '../../../../shared/weapons.js';
import { flyRampMult, mergeChamber } from '../../../../shared/perks.js';

import { expectDamageEcho, projWireAt, noteWysiwygHit } from '../parity.js';

import { validateAoeClaim, validateHitClaim, type TrackedProjectile, type HitClaimVerdict } from '../../../../shared/combat.js';
import { classCapsule } from '../../../../shared/botClasses.js';
import { segCapsuleDist } from '../../../../shared/projSim.js';

import { isBotId } from '../../../../shared/botNames.js';

import { HIT_TARGET_NONE, targetDemoId } from '../../demo/types.js';
import type { DemoManager } from '../../demo/DemoManager.js';

import { lgDischarge } from './lightning.js';

import { AoeGizmo } from '../../effects/aoeGizmo.js';

import { urlParams } from '../../core/params.js';

import type { CombatCtx, CombatDeps } from './types.js';

import type { Targetable } from '../../entities/balls.js';
import type { RemotePlayer } from '../../entities/RemotePlayer.js';
import { simRand } from '../../../../shared/simRand.js';

/** Chambered fly-time multiplier on a direct hit - shared by player and
 *  ball payment so predicted numbers stay identical to the verdict. */
function chamberedMult(deps: CombatDeps, p: Projectile): number {
  return flyRampMult(mergeChamber(deps.lazyPlayer().mods, getWeaponStats(p.config.weaponType)), p.directHit ? p.hitAge : undefined, getWeaponStats(p.config.weaponType).fireInterval ?? 0.5, getWeaponStats(p.config.weaponType).burst);
}

const _splatPos = new THREE.Vector3();
const _embedDir = new THREE.Vector3();
const _embedPt = new THREE.Vector3();
const _claimTarget = new THREE.Vector3();
let _kbWirePos: THREE.Vector3 | undefined;



const CHAIN_WINDOW = CHAINGUN_RATE * 1.5;

const CHAIN_RAMP_CAP = 8;

const CHAIN_STAGGER_FORCE = 6; // juggles the target, doesn't melt it



const _debrisDir = new THREE.Vector3();

const _ichorCol = new THREE.Color();



/** Pre-flight a claim through the SAME validator the server runs - a

 *  verdict of !ok means the claim is dead on arrival, so predicting its

 *  damage (health bars, numbers, remote knockback) would be a ghost hit

 *  and sending it just spends a reject. The server's `projectile` record

 *  is rebuilt from the shell's own launch data: ownerId is unused by the

 *  checks and spawnAt mirrors the spawn-claim stamp on our clock. */

function claimRecord(c: CombatCtx, p: Projectile): TrackedProjectile {

  return {

    ownerId: c.deps.lazyNetworkManager()?.getLocalPlayerId() ?? 'local',

    weaponType: p.config.weaponType,

    origin: p.shotOrigin,

    velocity: p.launchVel,

    spawnAt: p.spawnedAtMs,

    clientShotId: p.shotId ?? undefined,

  };

}



function shooterVel(c: CombatCtx): { x: number; y: number; z: number } {

  const v = c.deps.lazyPlayer().vel;

  return { x: v.x, y: v.y, z: v.z };

}



function aoeVerdict(c: CombatCtx, p: Projectile, pos: { x: number; y: number; z: number }, airtime: number): HitClaimVerdict {

  return validateAoeClaim({

    projectile: claimRecord(c, p), blastPos: pos, airtime,

    shooterVel: shooterVel(c), now: performance.now(), solids: p.solids(),

    shooterTeam: c.deps.world.localTeam,

  });

}



function hitVerdict(c: CombatCtx, p: Projectile, hitPos: { x: number; y: number; z: number }, targetPos: { x: number; y: number; z: number }, airtime: number, targetClass?: string): HitClaimVerdict {

  return validateHitClaim({

    projectile: claimRecord(c, p), hitPos, targetPos, airtime,

    shooterVel: shooterVel(c), now: performance.now(), solids: p.solids(),

    shooterTeam: c.deps.world.localTeam,

    targetClass,

  });

}



function splatAt(c: CombatCtx, x: number, z: number, opts: { r: number; hex: number; intensity?: number; dx?: number; dz?: number }): void {

  const {deps} = c;


  _splatPos.set(x, 0, z);

  // Smear the stain along the droplet's landing velocity - a streaked

  // splash, not a round dot. Slow drops stay roundish pools.

  const dx = opts.dx ?? 0, dz = opts.dz ?? 0;

  const sp = Math.hypot(dx, dz);

  const ux = sp > 0.01 ? dx / sp : 0, uz = sp > 0.01 ? dz / sp : 0;

  const stretch = Math.min(sp * 0.18, 1.6);

  deps.world.splats.push(new SplatDecal(

    deps.lazyScene(), deps.lazyTerrain(), _splatPos, { radius: opts.r, hex: opts.hex, intensity: opts.intensity, dx: ux, dz: uz, stretch },

  ));

}





// Creature hits bleed tinted ichor: a directional droplet spray (rides the

// pooled debris system) + a projected ground stain. Absent on mechanicals

// (Turretter) and props (Tumbleweed) - they leave ichor undefined.

// Droplets paint their own stain where they land (the Wendigo model) -

// a spray arcing over a ridge stains THAT ground, not the shooter's feet.

function ichorSpray(c: CombatCtx, ball: Targetable, dir: THREE.Vector3, scale: number): void {

  if (ball.ichor === undefined) {return;}

  const {deps} = c;

  const hex = ball.ichor;

  deps.world.debrisList.push(new BallDebris(

    deps.lazyScene(), deps.lazyTerrain(), ball.pos,

    _ichorCol.setHex(hex), scale,

    { impulseDir: dir, kind: 'goo', paintBudget: 4,

      onDropletLand: (x, z, r, dx, dz): void => splatAt(c, x, z, { r: r * (4 + Math.random() * 2.5), hex, intensity: 0.5, dx, dz }) },

  ));

}





function ichorSplat(c: CombatCtx, ball: Targetable, radius: number): void {

  splatAt(c, ball.pos.x, ball.pos.z, { r: radius, hex: ball.ichor! });

}



// Instanced body-part gib burst when the species has one, else the generic

// shard debris - same visual contract either way.

function corpseBurst(c: CombatCtx, ball: Targetable, dir: THREE.Vector3): void {

  if (burstGibs(ball, ball.pos, dir, ball.vel)) {return;}

  c.deps.world.debrisList.push(new BallDebris(

    c.deps.lazyScene(), c.deps.lazyTerrain(), ball.pos,

    ball.color, ball.scale,

    { bodyRadius: ball.radius, impulseDir: dir, inheritVel: ball.vel, kind: ball.debrisKind, shardGeos: ball.debrisGeos },

  ));

}



// The body pops AND the ground keeps the stain - death reads as a wound,

// not a despawn.

function ichorDeath(c: CombatCtx, ball: Targetable, dir: THREE.Vector3): void {

  if (ball.ichor === undefined) {return;}

  ichorSpray(c, ball, dir, 0.55);

  ichorSplat(c, ball, ball.radius * 2.4);

}

const _bombDir = new THREE.Vector3(); // cluster bomblet scatter

const _bombVel = new THREE.Vector3();

const _coneAxis = new THREE.Vector3();

const _coneQuat = new THREE.Quaternion();

const _coneUp = new THREE.Vector3(0, 1, 0);



export function handlePlayerHit(c: CombatCtx, p: Projectile, playerId: string): void {

  const {deps} = c;

  const targetPlayer = deps.world.remotePlayers.get(playerId);

  const hitPos = targetPlayer ? targetPlayer.position : deps.lazyPlayer().pos;

  // WYSIWYG measure: shell-center vs victim-center distance on screen at
  // the moment the hit registers, plus collider-edge gap (negative =
  // overlap). Edge uses the capsule axis: closest point on the spine to
  // the shell, minus shell hit radius and capsule radius.
  if (targetPlayer) {
    const cap = classCapsule(targetPlayer.armorClass);
    const cx = hitPos.x, cy = hitPos.y + cap.centerOff, cz = hitPos.z;
    const center = Math.hypot(p.pos.x - cx, p.pos.y - cy, p.pos.z - cz);
    // Contact-exact edge: closest approach of this tick's swept segment
    // (prevPos -> pos) to the victim capsule axis, minus the envelope.
    // End-of-tick position overstates the gap for fast shells - the
    // contact happened mid-segment.
    const sd = segCapsuleDist(p.prevPos, p.pos, cx, cy - cap.half, cy + cap.half, cz);
    noteWysiwygHit(center, sd - p.hitRadius - cap.radius, playerId, p.config.weaponType);
  }

  const directDamage = roomDirectDamage(p.config.weaponType, deps.world.instagib, p.directHit ? p.hitAge : undefined, deps.world.igun) * deps.lazyPlayer().mods.directDamage * (p.directBonus ?? 1) * chamberedMult(deps, p);

  // Personal feedback (numbers/marker/score) is for shells I fired - a

  // bot-authored hit isn't my frag. Player shells leave shooterId unset.

  const mine = !p.shooterId;

  // 'local' is a client sentinel - the server can't resolve it, so the

  // claim would only earn a reject. Self-damage reports through the

  // blast's env-damage channel instead (blastForce handles it once).

  const willClaim = playerId !== 'local'

    && deps.lazyNetworkManager()

    && !(p.shooterId && isBotId(p.shooterId));

  // Same gate as the blast: a hit the shared validator calls illegal is

  // dead on arrival - predicting its damage (numbers, bars, score) is

  // the ghost-hit feedback the reject warn complains about.

  if (!claimAdmitted(c, p, mine, willClaim, targetPlayer, hitPos)) {return;}

  // Stale-ghost honesty: the painted contact vs the victim's wire pos is
  // the same staleness the echo logs as aimOff - past ~4m the lag-comp
  // arc can't reach it (slack floor is ~6m minus contact radius), so the
  // number would promise damage the server demonstrably won't pay. The
  // burst/healthbar/log still fire - the hit LOOKED like a hit; only the
  // damage promise is withheld.
  const aimStale = targetPlayer ? Math.hypot(hitPos.x - targetPlayer.wirePosition.x, hitPos.y - targetPlayer.wirePosition.y, hitPos.z - targetPlayer.wirePosition.z) : 0;
  if (mine && aimStale <= 4) {deps.lazyDamageNumbers().spawn(hitPos, directDamage, p.config.damageColor, deps.lazyCamera());}

  creditPredicted(c, p, playerId, targetPlayer, hitPos, directDamage);

}



/** Same gate as the blast: a hit the shared validator calls illegal is
 *  dead on arrival - predicting its damage (numbers, bars, score) is
 *  the ghost-hit feedback the reject warn complains about. */
function claimAdmitted(c: CombatCtx, p: Projectile, mine: boolean, willClaim: unknown, targetPlayer: RemotePlayer | undefined, hitPos: THREE.Vector3): boolean {
  if (!mine || !willClaim) {return true;}
  const {deps} = c;
  // Authority rooms emit no claim at all - the server flies its own
  // shell and the painted report rides the ghost slot regardless of what
  // this gate decides. Suppressing here therefore never saves a reject:
  // it only hides the hitmarker/stamp for hits the server then pays
  // anyway (the measured phantom fork: paint fired at sweep time, the
  // report converted with slack, the player saw nothing). The validator
  // stays for claim rooms where it actually pre-flights a claim.
  if (deps.lazyNetworkManager()?.authoritySims()) {return true;}
  // The sweep that scored this hit ran on the ghost - the buffer pos at
  // the shooter's view epoch, which is what the server rewinds to.
  // Validating against the rendered `position` suppresses honest claims
  // whenever the two diverge (converge/drift episodes, 6-14m observed).
  // The server's rewind is (victimPing-myPing)/2 shallower than the
  // view ghost - validate at the adjudicated epoch, not the painted one.
  const myTransit = (deps.lazyNetworkManager?.()?.serverPingMs ?? deps.lazyNetworkManager?.()?.getPing?.() ?? 0) / 2;
  const claimTarget = targetPlayer ? targetPlayer.ghostPosition(_claimTarget, myTransit) : hitPos;
  const verdict = hitVerdict(c, p, p.hitPointValid ? p.hitPoint : p.pos, claimTarget, p.hitAge, targetPlayer?.armorClass);
  if (!verdict.ok) {
    deps.logger.info(`[Shot] hit claim suppressed pre-flight: ${verdict.reason}`);
    return false;
  }
  return true;
}

/** Mirror of the serverHit water kinetic tax: bullets/shell bodies die
 *  in water within a meter or two, so a submerged victim pays half. */
function waterTaxedDirect(dmg: number, target: RemotePlayer | undefined, weapon: number | undefined): number {
  if (!target || Projectile.waterDomes.length === 0 || !waterSubmerged(target.position, Projectile.waterDomes)) {return dmg;}
  // Lightning in water is the shock, not a kinetic round - it amplifies.
  return dmg * (weapon === WeaponType.Lightning ? WATER_SHOCK_TAKEN : WATER_KINETIC_TAKEN);
}

/** Payment tail for a credited hit: bot authority applies real damage
 *  and ends it; my hits get bar prediction, the authority echo stamp,
 *  and the feedback pass. */
function creditPredicted(c: CombatCtx, p: Projectile, playerId: string, targetPlayer: RemotePlayer | undefined, hitPos: THREE.Vector3, directDamage: number): void {
  const {deps} = c;
  // The water kinetic tax, mirrored from serverHit: a submerged victim
  // pays half on direct (non-blast) damage. Offline authority and the
  // bar prediction read the same taxed figure.
  const pay = waterTaxedDirect(directDamage, targetPlayer, p.config.weaponType);
  if (deps.botHit?.(playerId, pay, p.pos, p.shooterId ?? undefined, p.config.weaponType, p.hitAge)) {return;} // bot authority: real damage, no claim
  if (p.shooterId) {return;} // another shooter's frag - the claim/feedback split already ran
  deps.lazyHealthBarSystem().predictDamage(playerId, pay);
  // Authority rooms give this hit no claim - stamp it so a server whiff
  // (no playerHit echo within ~RTT) counts as a ghost hit in the dump.
  // P2P/claim rooms already ledger the outcome through claimSeq instead.
  if (deps.lazyNetworkManager()?.authoritySims()) {
    expectDamageEcho(playerId, pay, { wt: p.config.weaponType, shotId: p.pullShotId ?? p.shotId, at: { x: p.pos.x, y: p.pos.y, z: p.pos.z },
      vWire: targetPlayer ? { x: targetPlayer.wirePosition.x, y: targetPlayer.wirePosition.y, z: targetPlayer.wirePosition.z } : undefined,
      vSpd: targetPlayer?.vel.length(),
      vWireAgeMs: targetPlayer && targetPlayer.lastUpdateTime > 0 ? Date.now() - targetPlayer.lastUpdateTime : undefined,
      vSim: targetPlayer?.isSimulating, vCap: targetPlayer?.atCap });
  }
  hitFeedback(c, p, playerId, targetPlayer, hitPos);
}

/** Predicted feedback tail for a credited hit: embed voice, airborne
 *  read, score log, and the unbound-ghost warn past the bind grace. */
function hitFeedback(c: CombatCtx, p: Projectile, playerId: string, targetPlayer: RemotePlayer | undefined, hitPos: THREE.Vector3): void {
  const {deps} = c;
  // Embed shells (javelin) plant their thunk on terrain but on flesh
  // only the shooter's marker tick played - the skewer itself needs a
  // voice at the victim or a hit reads as silent.
  if (p.config.embeds !== undefined) {sfx.fleshHitAt(hitPos);}
  const airborne = targetPlayer
    ? targetPlayer.feetY - deps.lazyTerrain().getHeight(hitPos.x, hitPos.z) > 0.6
    : false;
  logHitScore(c, p, 'player', airborne, playerId);
  if (playerId === 'local') {return;}
  // A predicted server-simmed shell still unbound past the bind grace is
  // a ghost - the authority knows nothing about it and will never pay the
  // damage. Under the grace it's a benign race: close-range hits land
  // before the projectileCreated echo round-trips, while the server-side
  // shell exists and adjudicates its own contact regardless.
  if (serverSimmed(p.config.weaponType) && deps.lazyNetworkManager()?.authorityShells() && !p.serverProjectileId && p.age > 0.6) {
    deps.logger.warn(`[Shot] ghost shell hit ${playerId}: ${p.config.displayName} never bound to a server shell (shotId=${p.shotId}, age=${p.age.toFixed(2)}s) - hit is prediction-only, no damage`);
  }
  // Server-simmed shells never claim their hit - predicted feedback
  // (damage numbers, bars, hitmarker) already ran above; the authority
  // declares the outcome via playerHit/projectileDestroyed.
}





export function handleBallHit(c: CombatCtx, p: Projectile, ball: Targetable): void {

  const {deps} = c;

  // Airtime ramp is body-contact only - wake hits pay flat directDamage.

  const dmg = roomDirectDamage(p.config.weaponType, deps.world.instagib, p.directHit ? p.hitAge : undefined, deps.world.igun) * deps.lazyPlayer().mods.directDamage * (p.directBonus ?? 1) * chamberedMult(deps, p);

  if (p.config.weaponType === WeaponType.Chaingun) {chaingunBank(c, p, ball);}

  deps.reportTargetDamage?.(ball, dmg);

  // Shell contact is server-paid - the authority's creatureSweep pays

  // this hit already; a claim would double it (feedback still local).

  const destroyed = ball.takeDamage(dmg, { serverPaid: true });

  detonateCharge(p, ball, dmg);

  // Numbers + crosshair marker are MY-hit feedback - bot shells carry

  // shooterId and shouldn't fire them (damage itself still applies).

  const mine = !p.shooterId;

  if (mine) {deps.lazyDamageNumbers().spawn(ball.pos, Math.round(dmg), p.config.damageColor, deps.lazyCamera());}

  if (!destroyed && !ball.hideHealthBar) {

    deps.lazyHealthBarSystem().spawnBall(ball, dmg, ball.health);

  }

  const airborne = ball.pos.y - ball.radius - deps.lazyTerrain().getHeight(ball.pos.x, ball.pos.z) > 0.6;

  if (mine) {logHitScore(c, p, 'ball', airborne, `ball#${ball.id}`);}

  if (destroyed) {onTargetDestroyed(c, ball, p.vel, p.config.weaponType, p.shooterId ?? undefined);}

  else if (ball.ichor !== undefined) {

    // Non-lethal hit: a thin spray along the shot direction - the stains

    // come free wherever the droplets land (ichorSpray paints them).

    _debrisDir.copy(p.vel).normalize();

    ichorSpray(c, ball, _debrisDir, 0.28);

  }



  const demoManager = deps.lazyDemoManager();

  if (demoManager?.isRecording && !destroyed) {

    demoManager.recordTargetHit(targetDemoId(ball), { x: ball.pos.x, y: ball.pos.y, z: ball.pos.z }, { x: ball.vel.x, y: ball.vel.y, z: ball.vel.z }, ball.variant, ball.health);

  }

}





// Demo recording + cool-shot logging for any hit (terrain, ball, or player)

/** Demo record for a landed shell: targetId is the ball id for ball
 *  hits, 0xFFFF for the anonymous player hit; targetType carries the
 *  ball variant so playback looks the victim up in the right map. */
function recordHitDemo(demoManager: DemoManager | null, p: Projectile): void {
  if (!demoManager?.isRecording || !p.demoProjectileId) {return;}
  let targetId = 0;
  if (p.hitBall) {targetId = p.hitBall.id;}
  else if (p.hitPlayerId) {targetId = 0xFF_FF;}
  const targetType = p.hitBall ? p.hitBall.variant : HIT_TARGET_NONE;
  demoManager.recordProjectileHit(p.demoProjectileId, { x: p.pos.x, y: p.pos.y, z: p.pos.z }, targetId, p.config.weaponType, targetType);
}

export function recordProjectileHit(c: CombatCtx, p: Projectile): void {

  const {deps} = c;

  const demoManager = deps.lazyDemoManager();

  recordHitDemo(demoManager, p);

  // CoolShot/auto-clip is MY highlight reel - a bot's air shot isn't mine

  // to bank. Player shells leave shooterId unset; bots carry 'bot:*'.

  // demoProjectileId is the hard lane check: only locally-fired shells
  // carry one (remote/deploy/bot shells go through the serverId lane and
  // never set it), so !shooterId alone can't be bypassed by a spawn path
  // that forgot to stamp ownership.
  if ((p.hitBall || p.hitPlayerId) && !p.shooterId && p.demoProjectileId) {

    if (demoManager?.isRecording && p.hitAge > 0.2) {
      const hitWho = p.hitBall ? `ball#${p.hitBall.id}` : (p.hitPlayerId ?? '?');
      deps.logger.info(`[CoolShot] ${p.config.displayName} hit ${hitWho} airtime=${p.hitAge.toFixed(3)}s dist=${p.hitDistance.toFixed(1)} direct=${p.directHit}`);

      p.coolShotFired = true;
      demoManager.autoClipOnHit(p.hitAge, 0.2, undefined, undefined, undefined, {
        weapon: p.config.displayName, distance: p.hitDistance,
        // Same acc·dist·air·refire the HUD frag score uses - the tile ranks by it.
        score: shotScore(computeAccuracy(p.hitAccuracy, p.directHit), p.hitDistance, p.hitAge, p.config.weaponType),
      });

    }

  }

}





// Cluster pop: scatter bomblets in an upward cone - OFFLINE-ONLY visual

// rain. Online the server's burst spawns real simmed bomblet shells
// (bounce + fuse) whose replicas render the rain; these local children
// would double it. Offline they stay visual-only - bomblet damage never
// existed offline either (the retired instant scatter was server-side).

export function spawnClusterBomblets(c: CombatCtx, p: Projectile): void {

  const {deps} = c;

  // Online the rain is REAL: the server births the bomblets as simmed
  // shells at the carrier's validated burst and their wire replicas
  // render here - spawning local fakes would double the rain and paint
  // bounces the authority never flew. Offline there is no authority, so
  // the visual-only children below stay the whole show (their damage
  // never existed offline - the instant scatter was server-only too).
  if (deps.lazyNetworkManager()?.authorityShells() === true) {return;}

  const { count, spread, fuse, sphere } = p.config.cluster!;

  const at = p.hitPointValid ? p.hitPoint : p.pos;

  // The scatter cone rides the carrier: axis = the carrier's heading

  // (up when it's parked), plus 80% momentum inheritance below - a

  // forward-flying shell rains its bomblets ALONG its arc instead of

  // popping a static fountain that ignores where it was going.

  // sphere mode (MRV) instead: full carrier velocity + a uniform random

  // direction, so the cloud keeps the arc's momentum and rains out.

  if (p.vel.lengthSq() > 1) {_coneAxis.copy(p.vel).normalize();}

  else {_coneAxis.set(0, 1, 0);}

  _coneQuat.setFromUnitVectors(_coneUp, _coneAxis);

  for (let i = 0; i < count; i += 1) {

    const yaw = simRand() * Math.PI * 2;

    if (sphere) {

      // Uniform sphere: cos(tilt) uniform in [-1,1], not tilt uniform.

      const u = simRand() * 2 - 1, s = Math.sqrt(1 - u * u);

      _bombDir.set(s * Math.cos(yaw), u, s * Math.sin(yaw));

    } else {

      const tilt = simRand() * spread; // 0..spread off the cone axis

      _bombDir.set(Math.sin(yaw) * Math.sin(tilt), Math.cos(tilt), Math.cos(yaw) * Math.sin(tilt))

        .applyQuaternion(_coneQuat);

    }

    // Per-instance config clone only carries the jittered fuse - and only

    // when the carrier SETS one: fuseless clusters (MRV) drop contact bombs

    // that pop on whatever they land on, not mid-air timers.

    const base = p.config.bomblet ?? BOMBLET_CONFIG;

    const cfg = fuse ? ((((((Object.assign({}, base, {maxLifetime: fuse * (0.6 + simRand() * 0.8)}))))))) : base;

    // Bomblet speed lives in the "playerVel" ctor arg: config.speed is 0 and

    // the ctor adds half the inherit term - so pass final velocity × 2.

    // Sphere: carrier velocity in FULL + uniform random kick; cone: 0.8×

    // carrier + cone scatter (unchanged).

    if (sphere) {

      _bombVel.copy(p.vel).addScaledVector(_bombDir, 6 + simRand() * 12)

        .multiplyScalar(2);

    } else {

      _bombVel.copy(_bombDir).multiplyScalar((9 + simRand() * 6) * 2)

        .addScaledVector(p.vel, 1.6);

    }

    const b = new Projectile(deps.lazyScene(), at, _bombDir, _bombVel, cfg);

    // Inherit the carrier's authorship: a remote shell's bomblets are
    // remote-authored too - unset reads as MINE downstream and every
    // pop stamps a dmg-echo the server can never confirm (the parity
    // spam). shotId deliberately does NOT ride: bomblets stay
    // untracked children that never claim.
    b.shooterId = p.shooterId;

    deps.world.projectiles.push(b);

  }

}





/** Kinetic (noExplosion) impact: bullet impact at the exact sweep
 *  intersection point (terrain hits use the bisected hitPoint; ball/
 *  player hits use pos). Bullet hole on terrain hits only - enemy/
 *  player hits already get damage numbers, bars, and spark feedback; a
 *  crumbled shell leaves shards, not a decal. */
function kineticImpact(c: CombatCtx, p: Projectile): void {
  const {deps} = c;
  let hitPos = p.hitPointValid ? p.hitPoint : p.pos;

  // An embedding shell plants EMBED_DEPTH past the tip's first touch, so
  // the hole it visibly enters is where the shaft crosses the surface -
  // back along the flight line. Bisect the shaft axis for the exact
  // crossing so the mark sits under the planted mesh, not at the graze.
  if (p.config.embeds !== undefined && p.worldContact && p.hitPointValid
      && p.vel.lengthSq() > 0.01) {
    const terr = deps.lazyTerrain();
    _embedDir.copy(p.vel).normalize();
    const above = (s: number): boolean => {
      _embedPt.copy(p.hitPoint).addScaledVector(_embedDir, EMBED_DEPTH - s);
      return _embedPt.y > terr.getHeight(_embedPt.x, _embedPt.z);
    };
    let lo = 0, hi = EMBED_DEPTH;
    while (!above(hi) && hi < 4) {hi *= 2;}
    if (above(hi)) {
      for (let k = 0; k < 8; k += 1) {const mid = (lo + hi) / 2; if (above(mid)) {hi = mid;} else {lo = mid;}}
      above(hi); hitPos = _embedPt;
    }
  }

  kineticHitFx(c.deps, p, hitPos);

  if (!p.hitBall && !p.hitPlayerId && !p.config.crumbles && !p.config.dirtKick) {deps.lazyEffects().spawnBulletMark(hitPos);}
}

/** Blast claim resolution: whether this shell may claim at all, the
 *  client-side pre-flight verdict, and the sendAOE closure (or a no-op
 *  for unclaimable/server-simmed shells).
 *  Untracked client-local children (cluster bomblets) skip the claim -
 *  their damage is the server's WeaponStats.cluster scatter, so a claim
 *  would just bounce off projectile resolution. Unarmed sticky failsafe
 *  pops (never attached - fuseAge -1) claim no blast: the shell was
 *  inert, so this explosion is cosmetic only.
 *  Server-simmed weapons predict the blast (FX/knockback/numbers stay
 *  local) but never send the claim - the authority's shell arrives at
 *  the same contact and declares it via broadcasts. */
function resolveBlastClaim(c: CombatCtx, p: Projectile, blastPos: THREE.Vector3, weaponType: number, networkManager: ReturnType<CombatCtx['deps']['lazyNetworkManager']>): {
  claimLegal: boolean | undefined;
  sendAOE: (pos: { x: number; y: number; z: number }, targetId: string | null) => void;
} {
  const airtime = p.hitAge > 0 ? p.hitAge : p.age;

  const claimable = !(p.config.sticks && p.fuseAge() < 0)
    && p.config.needsServerTracking !== false
    && (p.serverProjectileId !== null || p.shotId !== null);

  // Claim dead on arrival = the server WILL reject - suppressing the
  // claim alone isn't enough: the blast's predicted damage on remote
  // players (numbers, bars, knockback) would be ghost feedback for a
  // blast the authority never applies.
  const claimLegal = claimable ? aoeVerdict(c, p, blastPos, airtime).ok : undefined;

  if (claimable && claimLegal === false) {
    // Client verdict says the server will reject - but pre-judging and
    // staying silent is how "hit him, no damage" happens: the blast FX
    // played while the authority never heard of it. Send the claim
    // anyway - the server's own judge is the only verdict that counts,
    // and a real reject echoes back for prediction cleanup. Predicted
    // damage still stays off (applyExplosionForce gate below), so a
    // rejection leaves no ghost numbers.
    c.deps.logger.info(`[Shot] aoe claim pre-flight fail - sending anyway, server decides: ${p.config.displayName} air=${airtime.toFixed(2)}s`);
  }

  const sendAOE = !claimable || (serverSimmed(weaponType) && networkManager.authorityShells())
    ? (): void => { return; }
    : (pos: { x: number; y: number; z: number }, targetId: string | null): void =>
    networkManager.sendAOEShot({
      position: pos, weaponType, excludeTargetId: targetId,
      // hitAge is 0 when the projectile detonated without a swept hit
      // (terrain, fuse) - 0 isn't nullish, so `??` never fell back and
      // claims went out with airtime=0 → reach check rejected them all.
      projectileId: p.serverProjectileId ?? null, airtime,
      directHit: p.directHit || undefined, shotId: p.shotId ?? undefined,
    });

  return { claimLegal, sendAOE };
}

export function spawnImpactEffect(c: CombatCtx, p: Projectile): void {

  const {deps} = c;

  // Tipped arrow: the kinetic-only hull is a lie for this shell - the
  // impact nade riding the bodkin pops on death. Blast presentation,
  // radius, force and splash all come off the tip source's stats; the
  // claim stays the host weaponType so the server's funnel (which reads
  // the same variant) is the only authority either way.
  const tipWt = p.variant === PROJVAR_TIPPED ? tipSourceWeapon(p.config.weaponType) : undefined;
  if (p.config.noExplosion && tipWt === undefined) {
    kineticImpact(c, p);
    return;
  }

  // Crumble weapons (bombard) present a shard burst, not a blast dome -
  // spawn it here and flag the blast presenter to skip the dome. Claim,
  // force and splash still ride the standard path below.
  if (p.config.crumbles) {spawnCrumbleShards(c.deps, p, p.hitPointValid ? p.hitPoint : p.pos);}

  // One AOE message for all weapons - the shared weapon table carries

  // weaponType, server resolves stats from it (no per-weapon message types)

  const networkManager = deps.lazyNetworkManager();

  const {weaponType} = p.config;

  // Canonical launchers bloom on a direct hit - the blast reach AND its

  // VFX dome grow together so the visual never lies about the damage area

  const bloom = p.directHit ? directHitAoeBonus(weaponType) : 1;
  const tipStats = tipWt === undefined ? undefined : getWeaponStats(tipWt);
  const tipCfg = tipWt === undefined ? undefined : getProjectileConfig(tipWt);

  // Untracked client-local children (cluster bomblets) skip the claim -

  // their damage is the server's WeaponStats.cluster scatter, so a claim

  // would just bounce off projectile resolution.

  // Unarmed sticky failsafe pops (never attached - fuseAge -1) claim no

  // blast: the shell was inert, so this explosion is cosmetic only.

  const blastPos = p.hitPointValid ? p.hitPoint : p.pos;
  // Shooter identity for perk scaling: my predicted shells carry no
  // shooterId (fire.ts leaves it null; bot shells stamp theirs at spawn).
  const mine = !p.shooterId || p.shooterId === 'local';

  // burstShards: shell bursts spherically ON TOP of the dome the blast
  // presenter draws - the ball's mass visibly goes somewhere. Spherical
  // (no impulseDir/inheritVel): reads the same from any hit angle.
  if (p.config.burstShards) {
    deps.world.debrisList.push(new BallDebris(
      deps.lazyScene(), deps.lazyTerrain(), blastPos,
      _crumbCol.setHex(p.config.meshColor), p.config.bodyRadius,
      { bodyRadius: p.config.bodyRadius, kind: 'rock' },
    ));
  }

  const { claimLegal, sendAOE } = resolveBlastClaim(c, p, blastPos, weaponType, networkManager);

  c.processExplosion({

    pos: blastPos,

    crumbles: p.config.crumbles,

    claimLegal,

    // Gameplay radius = server truth (incl. perk). Shooter-owned: MY
    // shell scales by my mods (the server folds the same factor into
    // its adjudication). A bot shell already carries ITS OWN perk scale
    // baked into config.aoeRadius at spawn (botFire) - multiplying my
    // mods in here was a sharpshooter player shrinking every bot blast
    // that hit them offline.
    radius: (tipStats?.aoeRadius ?? p.config.aoeRadius) * bloom * (mine ? deps.lazyPlayer().mods.aoeRadius : 1),

    force: tipStats?.knockbackForce ?? p.force,

    forceMode: p.forceMode,

    // Splash amount = the direct hit's damage (banded by ring in shared

    // aoeDamage) - the stat-block aoeDamage only backs zero-direct specials.

    // igun: splash pays table aoeDamage ×5 (same law as server
    // combatBlast) - ordnance pops stay lethal, rapid pops stay chip.
    aoeDamage: deps.world.igun === true
      ? (getWeaponStats(weaponType).aoeDamage || p.config.aoeDamage) * IGUN_AOE_MULT
      : (tipStats?.aoeDamage || getWeaponStats(weaponType).directDamage || p.config.aoeDamage),

    forceMultiplier: p.config.forceMultiplier,

    directHit: p.directHit,

    directHitTargetId: p.hitPlayerId,

    age: p.age,

    sendAOE,

    explosionTint: tipCfg?.damageColor ?? p.config.damageColor,

    // The recipe is the tip's too - weaponType stays the host's for
    // attribution, so blastFx's config lookup alone would never find it.
    vfx: tipCfg?.vfx === 'impact' ? 'impactTipped' : tipCfg?.vfx,

      vfxRadius: (tipStats === undefined ? p.explosionRadius : tipStats.aoeRadius * AOE_VFX_SCALE) * bloom * (mine ? deps.lazyPlayer().mods.aoeRadius : 1), // dome/ring/scorch track the damage edge - an unscaled paint read as a blast far outside the real aoe under sharpshooter

    weaponType,

    sfxWeaponType: tipWt,

    shooterId: p.shooterId ?? undefined, // authorship - without it a bot's blast reads as MINE (marker/numbers/self-splash scale)

    air: p.hitAge > 0 ? p.hitAge : p.age, // same fallback the AOE claim uses

    shotId: p.shotId,

  });

}





// Visual effect only - no AOE, no damage, no server traffic

export function spawnVisualOnly(c: CombatCtx, p: Projectile): void {

  const {deps} = c;

  // Prefer the swept hitPoint - on a bounce-fail the integrated pos is

  // already inside the terrain and the blast would render underground

  const pos = p.hitPointValid ? p.hitPoint : p.pos;

  // Tipped arrow: the kinetic hull is a lie for this shell - presentation
  // (recipe, tint, size) resolves off the tip source's config, the same
  // substitution the own-shell path makes in spawnImpactEffect.
  const tipWt = p.variant === PROJVAR_TIPPED ? tipSourceWeapon(p.config.weaponType) : undefined;
  const tipCfg = tipWt === undefined ? undefined : getProjectileConfig(tipWt);

  if (p.config.noExplosion && tipWt === undefined) {

    kineticHitFx(c.deps, p, pos);

    if (!p.hitBall && !p.hitPlayerId && !p.config.crumbles && !p.config.dirtKick) {deps.lazyEffects().spawnBulletMark(pos);}

    return;

  }

  if (p.config.crumbles) {

    // Crumble weapons present shards, not a dome - on remote replicas too.
    spawnCrumbleShards(c.deps, p, pos);

    return;

  }

  // Disc/bolt wake (proxy) hits get a toned-down compact pop; direct hits keep the full blast.
  const wakeOnly = !p.directHit && Boolean(p.hitBall || p.hitPlayerId);
  const toned = wakeOnly && (p.config === DISC_CONFIG || p.config === BOLT_CONFIG);
  const sizeScale = (tipCfg?.explosionRadius ?? p.explosionRadius) / EXPLOSION_VFX_RADIUS * (toned ? 0.55 : 1);
  const tipVfx = tipCfg?.vfx === 'impact' ? 'impactTipped' : tipCfg?.vfx;
  const vfxKind = toned ? 'bolt' : (tipVfx ?? p.config.vfx);
  deps.world.explosions.push(new Explosion(deps.lazyScene(), pos, p.directHit, p.age, deps.lazyTerrain(), sizeScale, tipCfg?.damageColor ?? p.config.damageColor, vfxKind));

  // burstShards: the ball comes APART in the blast - a spherical shard
  // burst on top of the dome so the shell's mass visibly goes somewhere.
  // No impulseDir/inheritVel: the detonation owns the spray, not the
  // flight line - a side-on hit reads the same as a nose-on one.
  if (p.config.burstShards) {
    deps.world.debrisList.push(new BallDebris(
      deps.lazyScene(), deps.lazyTerrain(), pos,
      _crumbCol.setHex(p.config.meshColor), p.config.bodyRadius,
      { bodyRadius: p.config.bodyRadius, kind: 'rock' },
    ));
  }

  sfx.explosionAt(pos, p.directHit);

}





// Projectile exploded: spawn effect, apply AOE, score hits, notify server/demo

/** Victim-side reels: true when the connect was a body hit and the
 *  hook is fully handled (or deferred to the wire). Remote victims ride
 *  the wire; a dart that caught ME offline reels me toward the thrower. */
function hookVictimReel(c: CombatCtx, p: Projectile, anchor: THREE.Vector3, force: number): boolean {
  const {deps} = c;
  if (p.hitPlayerId && p.hitPlayerId !== 'local') {
    // My dart connected with a remote body - the wire carries the real
    // reel; a wrong predicted launch reads as sling-then-warp.
    return true;
  }
  if (p.hitPlayerId === 'local') {
    // A bot's dart caught me offline - I get reeled toward the thrower.
    const atk = deps.world.remotePlayers.get(p.shooterId ?? '');
    deps.lazyPlayer().applyPull(atk?.position ?? anchor, force * deps.lazyPlayer().mods.knockbackTaken, true);
    return true;
  }
  return false;
}

/** Rope-dart connect - the Hook's whole payload. The dart's ribbon trail
 *  IS the rope; nothing extra paints. The IMPULSE is authority-split:
 *  terrain/ball anchors reel the owner toward the contact (local predict
 *  + wire echo deduped by the stamp), a body connect yanks the victim
 *  toward the shooter (local dead-reckon on remotes - the server wire is
 *  law), and a hook landing on ME pulls me toward the attacker. A whiff -
 *  no body, no contact point - is a snapped line: nothing happens. */
const _hookFxDir = new THREE.Vector3(); // hookshot connect scratch - no per-throw alloc

function hookConnect(c: CombatCtx, p: Projectile): void {
  const {deps} = c;
  if (!p.hitPlayerId && !p.hitPointValid) {return;}
  // Creature contacts are a snapped line, never an anchor: a ball lunging
  // through the air IS empty sky to the eye - the dart pops mid-flight and
  // the owner reels toward nothing visible (the 'hook pulls on air' class).
  // Mirrors RoomProjectiles.hookPayload's preyContact gate.
  if (p.hitBall) {return;}
  const stats = getWeaponStats(WeaponType.Hook);
  const anchor = p.hitPointValid ? p.hitPoint : p.pos;
  const player = deps.lazyPlayer();
  const mine = !p.shooterId;
  // Bite tell for EVERY observer - spark + clang at the anchor, the same
  // language the chain bite speaks: a good catch reads vs a whiffed dart.
  deps.lazyEffects().spawnImpact(anchor, _hookFxDir.copy(anchor).sub(player.pos).setLength(12));
  sfx.at(anchor, 'hg_clang', 0.7, 1.3);
  if (p.isRemote) {return;} // wire knockback carries the reel for non-mine shells
  if (hookVictimReel(c, p, anchor, stats.knockbackForce)) {return;}
  if (mine) {
    // Terrain/structure anchor - reel myself toward the contact.
    // Stamp the prediction so the server's knockback echo dedupes instead
    // of double-yanking (same contract predictLocalShove keeps).
    const mag = stats.knockbackForce * player.mods.knockbackTaken;
    player.applyPull(anchor, mag, true);
    // The yank IS the payload - streaks along the reel path, an edge
    // punch and a dash whoosh sell the launch the impulse can't show.
    deps.lazySpeedLines?.().surge(player.pos, anchor, 0xFF_CC_66, 16);
    deps.lazySpeedLines?.().burst();
    edgeFeel.add(0.6);
    screenShake.add(0.25);
    sfx.dash();
    // Offline has no echo lane - same `self` contract predictLocalShove
    // keeps, or expiry reports a phantom kb-echo that could never exist.
    deps.world.selfBlastStamps.push({ x: anchor.x, y: anchor.y, z: anchor.z, ox: anchor.x, oy: anchor.y, oz: anchor.z, t: performance.now(), by: 'local', f: mag,
      self: !(deps.lazyNetworkManager()?.isConnected?.() ?? false) });
  }
}

export function handleProjectileImpact(c: CombatCtx, p: Projectile): void {

  // Remote shells are server-authoritative: render the effect locally,

  // but never report AOE/destroy/hits - that's the shooter's client's job.

  // (GL shells explode on their 2.5s fuse on every observing client.)

  if (p.isRemote) {handleRemoteImpact(c, p); return;}

  // Chain dart: contact anchors a rope, and the AUTHORITY owns the
  // attach - the wire 'chain' edge arrives ~RTT later and is the only
  // source of truth (a predicted anchor the server whiffed would rope
  // the player to a phantom). Local paint is just the bite spark; no
  // blast, no victim claim - the chain is mobility-only.
  if (p.config.chain) {
    kineticHitFx(c.deps, p, p.hitPointValid ? p.hitPoint : p.pos);
    sendDestroyLast(c, p);
    return;
  }

  const fx0 = performance.now();
  presentImpactFx(c, p);
  fxJobSample('piFx', performance.now() - fx0);

  recordProjectileHit(c, p);

  if (p.config.cluster) {
    const cl0 = performance.now();
    spawnClusterBomblets(c, p);
    fxJobSample('piCluster', performance.now() - cl0);
  }



  if (p.hitBall && !p.config.hook) {handleBallHit(c, p, p.hitBall);}

  if (p.config.hook) {hookConnect(c, p);}

  else if (p.hitPlayerId) {handlePlayerHit(c, p, p.hitPlayerId);}



  sendDestroyLast(c, p);

}



/** Premature-detonation split (Reitich's bPredictFX): a contact on a
 *  remote BODY is the only mispredictable pop - the victim moved in the
 *  transit gap and the wire blast lands where the server actually saw
 *  the blast (offM 55-90m in dumps). Painting our ghost blast would lie twice;
 *  the wire 'gone' still owns the true detonation. The CLAIM still
 *  fires below - the server adjudicates the hit from real aim data.
 *  Terrain hits are provably identical both sides - predict them fully. */
function presentImpactFx(c: CombatCtx, p: Projectile): void {
  const {deps} = c;
  const ghostBodyPop = p.hitPlayerId !== null && p.hitPlayerId !== 'local' &&
    (p.serverProjectileId !== null || (p.shotId !== null && deps.lazyNetworkManager()?.isConnected() === true));
  if (ghostBodyPop) {
    p.ghostBodyPop = true;
    // The full dome still waits for the wire's real detonation point -
    // but a predicted body contact paints its small kinetic tell NOW or
    // a server-whiffed hit reads as "damage number, world silent". On a
    // confirm the dome lands ~RTT later and reads as the same blast.
    kineticHitFx(deps, p, p.hitPointValid ? p.hitPoint : p.pos);
  }
  else {spawnImpactEffect(c, p);} // flag it - the wire 'gone' owes us the real blast
}



/** Destroy LAST - this tombstones the server-tracked id. WS is ordered,
 *  so sending it ahead of the aoeShot/shot claims above used to make
 *  every blast arrive at a projectile the server no longer knew
 *  ("blast with no known projectile" - splash silently never applied).
 *  Server-simmed shells never claim: the authority's own sim owns the
 *  lifecycle and its projectileDestroyed echo does the tombstoning. */
function sendDestroyLast(c: CombatCtx, p: Projectile): void {
  const {deps} = c;
  if ((p.serverProjectileId || p.shotId) && !(serverSimmed(p.config.weaponType) && deps.lazyNetworkManager().authorityShells())) {
    deps.lazyNetworkManager().sendProjectileDestroy(p.serverProjectileId ?? '', p.shotId ?? undefined);
  }
}



/** Remote-shell impact: visuals + predicted shove only, never claims.
 *  The replica is visual-only for DAMAGE (server declares it), but the
 *  blast still physically shoves the local player - predict the shove
 *  here so its knockback echo dedupes on the stamp instead of landing
 *  raw and late. Without this every enemy blast felt like a grab. */
function handleRemoteImpact(c: CombatCtx, p: Projectile): void {
  const sv0 = performance.now();
  spawnVisualOnly(c, p);
  fxJobSample('piVisual', performance.now() - sv0);
  // Hook replicas: observers see the rope snap; impulses arrive on the wire.
  if (p.config.hook) {hookConnect(c, p);}
  // Bomblets are visual-only anyway - remote viewers still need the
  // rain, or an airburst reads as a midair pop with no payload.
  if (p.config.cluster) {
    const cl0 = performance.now();
    spawnClusterBomblets(c, p);
    fxJobSample('piCluster', performance.now() - cl0);
  }
  if (!p.config.noExplosion && p.config.aoeRadius > 0 && p.force > 0) {
    // The wire's detonation point beats the painted contact when the
    // destroy already landed - a self-popped replica drifts meters off
    // the server's true blast, and the stamp/echo center has to live
    // where the authority judged it or the shove registers against a
    // phantom center (the kb-echo miss class).
    const wireAt = p.serverProjectileId ? projWireAt.get(p.serverProjectileId)?.at : undefined;
    let blastPos: THREE.Vector3;
    if (wireAt) {blastPos = (_kbWirePos ??= new THREE.Vector3()).set(wireAt.x, wireAt.y, wireAt.z);}
    else {blastPos = p.hitPointValid ? p.hitPoint : p.pos;}
    const bloom = p.directHit ? directHitAoeBonus(p.config.weaponType) : 1;
    const pf0 = performance.now();
    // Remote hook whiffs yank nobody - the generic pull is for real
    // blasts; the rope's reel only exists on a wire grapple.
    if (!p.config.hook) {c.predictLocalShove(blastPos, p.config.aoeRadius * bloom, p.force, p.forceMode, p.shooterId ?? undefined, { pid: p.serverProjectileId ?? undefined, wt: p.config.weaponType, pop: p.popClass });}
    // Replayed prey sims (balls/nuggets) get the same predicted shove --
    // the authority knocks them on the blast tick, so without this they
    // flew ballistic until the next segment re-anchored them (~0.5s of
    // visible rubberband per remote blast near a swarm).
    c.applyForceToPrey(blastPos, p.config.aoeRadius * bloom, p.force, p.forceMode, wireAt !== undefined);
    fxJobSample('piForce', performance.now() - pf0);
  }
}



const _crumbCol = new THREE.Color();

/** Subset of CombatDeps the kinetic-pop path touches - also satisfied by
 *  NetDeps so the wire 'gone' repaint can share it. */
type ImpactFxDeps = Pick<CombatDeps, 'lazyEffects' | 'lazyScene' | 'lazyTerrain' | 'world'>;



/** Kinetic-hit feedback for noExplosion shells - the bullet puff is the

 *  floor; an embedding spear (javelin) earns a compact kinetic burst and

 *  its own thunk voice so a 60dmg dart doesn't feel like a pistol hit. */

/** Crumble weapons (bombard): the ball IS the ordnance - it bursts into
 *  rock shards at the contact point, riding the same pooled debris a
 *  creature death would. No dome, just the mass coming apart. Shared by
 *  the local impact path (which also runs the standard splash) and by
 *  remote replicas. */
function spawnCrumbleShards(deps: ImpactFxDeps, p: Projectile, pos: THREE.Vector3): void {

  deps.lazyEffects().spawnImpact(pos, p.vel);

  _debrisDir.copy(p.vel).normalize();

  deps.world.debrisList.push(new BallDebris(

    deps.lazyScene(), deps.lazyTerrain(), pos,

    _crumbCol.setHex(p.config.meshColor), p.config.bodyRadius,

    { bodyRadius: p.config.bodyRadius, impulseDir: _debrisDir, inheritVel: p.vel, kind: 'rock' },

  ));

  // ?debug: show the (small) splash reach like every blast - a crumble
  // draws no dome, so this is the only read on the damage envelope.
  if (urlParams.debug && p.config.aoeRadius > 0) {

    deps.world.aoeGizmos.push(new AoeGizmo(deps.lazyScene(), pos, p.config.aoeRadius));

  }

  sfx.explosionAt(pos, false, p.config.weaponType, p.vel);

}

export function kineticHitFx(deps: ImpactFxDeps, p: Projectile, pos: THREE.Vector3): void {

  if (p.config.crumbles) {spawnCrumbleShards(deps, p, pos); return;}

  if (p.config.dirtKick) {
    // Heavy solid shot: clods + dust + a short spark spit, no explosion
    // layer at all - the cannon round moves dirt, it doesn't pop.
    dirtGeyser(pos, p.vel);
    sfx.explosionAt(pos, false, p.config.weaponType, p.vel);
    return;
  }

  deps.lazyEffects().spawnImpact(pos, p.vel);

  // noExplosion shells can still declare a VFX pop - energy bolts get the
  // compact 'bolt' snap instead of nothing, embedding spears keep 'punch'.
  const vfx = p.config.vfx ?? (p.config.embeds === undefined ? undefined : 'punch');

  if (vfx === undefined) {return;}

  deps.world.explosions.push(new Explosion(

    deps.lazyScene(), pos, p.directHit, p.age, deps.lazyTerrain(),

    3.4 / EXPLOSION_VFX_RADIUS, p.config.damageColor, vfx,

  ));

  sfx.explosionAt(pos, false, p.config.weaponType, p.vel);

}



// Score breakdown is an AIRSHOT reward - grounded hits get the plain

// hit marker, not a stat sheet. `airborne` = target's feet >0.6m over

// terrain at the moment of the hit (same threshold the anim code uses).

export function logHitScore(c: CombatCtx, p: Projectile, target: 'ball' | 'player', airborne: boolean, targetId?: string): void {

  const {deps} = c;

  const acc = computeAccuracy(p.hitAccuracy, p.directHit);

  const dist = p.hitDistance;

  const air = p.hitAge;

  const score = shotScore(acc, dist, air, p.config.weaponType);

  deps.lazyPlayer().score += score;

  deps.logger.info(`[Hit] ${target}${targetId ? ` ${targetId}` : ''} direct=${p.directHit} air=${airborne} accRaw=${p.hitAccuracy.toFixed(2)} acc=${acc.toFixed(1)} dist=${dist.toFixed(1)} air=${air.toFixed(2)}s score=${score}`);

  if (airborne) {deps.fragMessages.showScore(`${acc.toFixed(1)} · ${Math.round(dist)} · ${air.toFixed(2)}s\n${score}`, air);}

  deps.lazyHud().showHitMarker();

  sfx.hitMarker(p.directHit);

}



// Shared death pipeline for direct hits AND splash kills - debris,

// nuggets, kill credit, elite split. Without this a blast kill would

// silently delete the entity with no payout.

/** Loot drop on creature death. Connected, the server's RoomPickups
 *  drop is the backed loot - a local nugget here collects into a heal
 *  claim the server never minted credit for (nocredit reject →
 *  predicted health desyncs). authoritySims - not isConnected: a P2P
 *  host has no RoomPickups, so the loot economy falls back to local
 *  nuggets there too. Headhunt hunts tokens - creature drops feed the
 *  hold economy the same way gems feed the bank economy in nuggets
 *  (server parity). */
function dropLoot(c: CombatCtx, ball: Targetable): void {
  const {deps} = c;
  if (ball.lootless || deps.lazyNetworkManager().authoritySims()) {return;}
  const token = deps.world.mode === 'headhunt';
  const tier = token ? tokenTier(1) : null;
  for (let n = 0; n < Math.round(ball.scale); n += 1) {
    const ng = new Nugget(deps.lazyScene(), ball.pos, ball.vel.clone().multiplyScalar(0.5),
      tier?.color ?? PICKUP_ACCENT.gem, token ? pickupParts('token') : null, tier?.scale ?? 1);
    if (token) {ng.kind = 'token';}
    deps.nuggets.push(ng);
  }
}

export function onTargetDestroyed(c: CombatCtx, ball: Targetable, impulse?: THREE.Vector3, weaponType?: number, shooterId?: string): void {

  const {deps} = c;

  // Railgun reward: any kill (direct or its splash) instantly reloads -

  // the "not useless" payoff that turns a slow precision weapon into a

  // chain-kill tool against clusters. Only when the kill is MINE -

  // a bot's railgun shouldn't refund my trigger.

  const mine = !shooterId || shooterId === 'local';

  if (mine && weaponType === WeaponType.Railgun) {deps.lazyPlayer().refundWeaponCooldown();}

  if (impulse) {_debrisDir.copy(impulse).normalize();} else {_debrisDir.set(0, 0.5, 0);}

  ichorDeath(c, ball, _debrisDir);

  corpseBurst(c, ball, _debrisDir);

  screenShake.blast(ball.pos, 1.6, deps.lazyPlayer().pos);

  sfx.enemyCue(ball.pos, ball.dieCue ?? 'die');

  // kills++ is personal credit - bot-authored kills still reach the

  // referee via onCreatureKilled(shooterId), just not my counter.

  if (!ball.scoreless) {

    if (mine) {deps.lazyPlayer().kills += 1;}

    deps.onCreatureKilled?.(shooterId);

  }

  dropLoot(c, ball);

  ball.onDeath?.(ball); // elite split - entities.ts spawns the children

  // Record here, not in handleBallHit - splash kills need it too

  if (deps.lazyDemoManager()?.isRecording) {

    // Wire id for net balls - Spawned/Bounce key on it; recording the client

    // namespace id here leaves the kill invisible to replay.

    deps.lazyDemoManager()!.recordTargetDestroyed(targetDemoId(ball), { x: ball.pos.x, y: ball.pos.y, z: ball.pos.z }, ball.variant, ball.health);

  }

}



// Per-target chaingun ramp state: targetId → last hit time + chain count.

// Entries prune lazily on write - the map stays small.





/** A non-beam direct hit invests its damage into the victim's banked pop

 *  charge - the rest of the charge stays smoldering, not wasted. */

export function detonateCharge(p: Projectile, ball: Targetable, dmg: number): void {

  if (p.config.weaponType !== WeaponType.Lightning) {lgDischarge(ball.id, dmg, ball.pos);}

}



/** Wind the chaingun's bank on a hit: at the cap the shot dumps a

 *  stagger shove into the victim and the bank resets for another

 *  wind-up - sustained tracking pays in displacement, not damage. */

export function chaingunBank(c: CombatCtx, p: Projectile, ball: Targetable): void {

  const now = performance.now() / 1000;

  const st = c.chainRamp.get(ball.id);

  const n = st && now - st.t <= CHAIN_WINDOW ? st.n + 1 : 0;

  c.chainRamp.set(ball.id, { t: now, n: n >= CHAIN_RAMP_CAP ? 0 : n });

  if (n >= CHAIN_RAMP_CAP) {

    const dir = _bombDir.copy(p.vel).normalize();

    ball.vel.x += dir.x * CHAIN_STAGGER_FORCE;

    ball.vel.y += CHAIN_STAGGER_FORCE * 0.6;

    ball.vel.z += dir.z * CHAIN_STAGGER_FORCE;

  }

  // Cheap sweep: drop entries past the chain window when the map grows

  if (c.chainRamp.size > 32) {

    for (const [id, s] of c.chainRamp) {if (now - s.t > CHAIN_WINDOW) {c.chainRamp.delete(id);}}

  }

}



/** Nugget Wars bots damaging creatures: the identical funnel a

 *  projectile hit runs - aggro report, damage numbers, kill pipeline.

 *  attackerId set ⇒ not mine: apply damage but skip the floating number

 *  (personal feedback is for damage I dealt). */

export function hitTargetLocal(c: CombatCtx, t: Targetable, dmg: number, attackerId?: string): boolean {

  const {deps} = c;

  deps.reportTargetDamage?.(t, dmg);

  if (!attackerId || attackerId === 'local') {

    deps.lazyDamageNumbers().spawn(t.pos, Math.round(dmg), '#ffe08a', deps.lazyCamera());

  }

  // Server-owned damage (bot swings, deployable attacks): the authority

  // settles the same hit - claiming would double-dip.

  if (t.takeDamage(dmg, { serverPaid: true })) { onTargetDestroyed(c, t, t.vel, undefined, attackerId); return true; }

  if (!t.hideHealthBar) {deps.lazyHealthBarSystem().spawnBall(t, dmg, t.health);}

  return false;

}

