/**
 * Server-side ballistic sim - bots-as-legal-players phase 2.
 *
 * A bot fire no longer means "broadcast a tracer, roll damage". It spawns
 * a real projectile the room integrates through shared/projSim.ts: swept
 * segment vs the heightfield and every live player's capsule, then damage
 * through the same CombatHandler funnels a client's validated claim uses
 * (applyHit → kill credit, weapon attribution, friendly gate, respawn).
 *
 * Clients render the replica off the existing projectileCreated /
 * projectileDestroyed pair - remote projectiles already fly
 * deterministically client-side, so nothing new is needed there.
 *
 * Terrain bounce is fully simmed (terrainContact mirrors the client's
 * slide-vs-pop rule); bounce keyframes reseat replicas post-reflection so
 * ricochet chaos can't amplify spawn noise across segments. Stickies DO
 * chain: a blast ages every
 * sibling in its radius to fuse, so server pops match the client's
 * visible cook-off. Ray-burst IS modeled:
 * crossing stats.rayDelay discharges a hitscan beam along the velocity
 * line (dischargeRay) so remote railgun blasts land where the beam hit.
 */
import { projStep, type SimProjectile } from '../../shared/projSim.ts';
import { ColliderIndex } from '../../shared/solidWorld.ts';
import { structureColliders, type StructureCollider } from '../../shared/ballSim.ts';
import type { StructureSpec } from '../../shared/mapSpec.ts';
import { HM_DIVISOR, HM_HEIGHT_SCALE, type Heightfield } from '../../shared/heightfield.ts';
import { getWeaponStats, WeaponType, idSeed, jitteredTtl, roomDirectDamage, directHitAoeBonus, RIDE_CATCH_R, tipSourceWeapon, PROJVAR_TIPPED, canHostRide, BELT_THROW_WEAPONS, isInstagibWeapon, BELT_MAX, beltThrowCost } from '../../shared/weapons.ts';
import { waterDomeDrag, type WaterDome } from '../../shared/deployItems.ts';

import { GRAVITY } from '../../shared/movement.ts';
import { dhypot3, segSegDistSq } from '../../shared/dmath.ts';
import type { Vec3, ServerMessage, PlayerState } from './types.ts';
import type { RoomMods } from '../../shared/protocol.ts';
import { WORLD_MODEL, verbPayload, eventPayload } from '../../shared/worldModel.ts';
import type { PlayerManager } from './PlayerManager.ts';
import type { MessageHandler } from './MessageHandler.ts';
import { stepContact, dischargeRay, ghostLateTry, ghostTopUpTry, topupGateDetail, type ContactEpoch } from './projContact.ts';
import { logger } from './logger.ts';
import { AIM_GHOST_SHOT_MS } from './aimGhostPolicy.ts';
import { emitSpawnEdge, projSpawnReplay, projResendSpawnTo } from './projReplay.ts';
import { manualDetFizzle, victimMergeAbsorb, detonateSticks as detonateSticksCluster, stickyChain, spawnClusterRain } from './projManualDet.ts';
import { perkMods, perkModsReadonly, flyRampMult, chamberedEligible, mergeChamber, projectileInherit } from '../../shared/perks.ts';
import { weaponStats } from './weaponStats.ts';
import { encodeProjGone, encodeProjBounce, SERVER_TICK_MS } from '../../shared/wire.ts';
import { CONFIG } from './config.ts';
import { wallNow } from "./wallClock.js";

export interface LiveProj {
  id: string;
  ownerId: string;
  weaponType: number;
  /** Stats are weapon-table constants - resolved once at spawn instead of
   *  re-looked-up every tick/discharge per projectile. */
  stats: NonNullable<ReturnType<typeof getWeaponStats>>;
  p: SimProjectile;
  /** Age at which the parabola could first reach the terrain ceiling.
   *  Before it, segFieldHit is skipped - provably nothing below. */
  terrainAt: number;
  /** Slugger perk: direct-hit bonus stamped at spawn when the launch
   *  speed was capped down (min(1.5, orig/cap)). 1 = no trade. */
  directBonus: number;
  /** Spawn-time damage scale independent of the slugger trade:
   *  chambered loads (javelin 1.5x) and charge draws (Longbow
   *  0.227-1.0). Player payments read this - directBonus can't carry
   *  it or the slugger term would double-count against shellDamage's
   *  own re-derived slug multiplier. */
  dmgMult: number;
  /** This shell's fuse - maxLifetime jittered per id so burst weapons
   *  (flak) pop raggedly. Client replicas derive the same value from the
   *  projectileId, so both ends' pops line up. */
  ttl: number;
  /** Glue-bomb rest state (stats.stick): set when contact stops the
   *  shell instead of popping it. `playerId` + `off` ride the body it
   *  glued to; undefined = frozen at its landing point. The fuse is
   *  the only trigger left. */
  stuck?: { playerId?: string; off: Vec3; atAge?: number };
  /** Debug: whether this sticky was cooked by a sibling detonation. */
  cooked?: boolean;
  /** Terrain hits taken - maxBounces ends the shell on the Nth. */
  bounces?: number;
  /** This shell's own measured uplink window at birth (the ff window,
   *  bias-stripped, per-claim) - victim rewind uses it instead of the
   *  smoothed transit EMA so jitter doesn't skew the ghost epoch the
   *  same way it once skewed shell births. */
  birthLagMs?: number;
  /** Graveyard stamp - set when the shell dies direct-only; the retro
   *  chord rewinds from this epoch instead of wall-now. */
  diedAt?: number;
  /** Exact sim age at the swept contact - the gone edge otherwise stamps
   *  post-step `p.age`, so the wire contact sits up to a tick of flight
   *  (~speed x dt) behind where same-age replicas project. Set by the
   *  contact sweep when the segment fraction is known. */
  contactAge?: number;
  /** Swept contact fraction inside the integration step that produced
   *  contactAge. The terminal edge carries it so victim reconstruction
   *  can sample the exact intra-tick hit epoch instead of the tick end. */
  contactT?: number;
  /** Milliseconds before the terminal tick/spawn batch end at which the
   *  swept contact happened. contactT is only a fraction; measured tick dt
   *  and birth fast-forward make this absolute back-offset necessary for
   *  exact victim reconstruction. */
  contactBackMs?: number;
  /** Owner's team at spawn - team-filtered solids (shield gates) let the
   *  shell through when it matches. undefined = teamless/owner gone. */
  ownerTeam?: string;
  /** Birth record for divergence forensics: what the server actually
   *  launched - claim origin, composed velocity (dir x speed + ownerVel x
   *  inherit), the ownerVel used, and the lag fast-forward. Logged on
   *  body-refuse so a pasted dump diffs client birth vs server birth. */
  birth?: { o: number[]; v: number[]; owv: number[]; lag: number };
  /** Raw shooter-stamped fire instant (client server-clock estimate) and
   *  the server's reconstructed wall instant for that same fire. Keeping
   *  both lets exact paint evidence use paintAt-fireAt, cancelling clock
   *  offset error instead of comparing client stamps directly to wallNow. */
  fireAtMs?: number;
  fireWallAtMs?: number;
  /** Trigger-pull identity: the intent's shotId when claimed, this
   *  shell's own id when not (bots carry no nonce). All pellets of one
   *  fan share it - the ledger dedupes per-pull connects on it. */
  pull: string;
  /** Spawn-time modifier (PROJVAR_*) - kept on the rec so the resync
   *  replay / roster-fill echo can rebuild the same replica. */
  variant?: number;
  /** Periodic keyframes emitted so far - schedule lives at the tick site. */
  kfCount?: number;
  /** Belt-sticky combo: this shell caught a ridable bomb - no wait,
   *  the other direction: set ON THE RIDER, value = the host shell's id.
   *  A riding projectile stops integrating, centers on the host, and
   *  detonates where the host dies. */
  rides?: string;
  /** fuseOnly carriers: bodies this shell already bonked - each body
   *  reflects it once (no re-trigger next tick inside the capsule). */
  bodyBounced?: Set<string>;
  /** pierce shells: bodies (players by pid, creatures by sim id) this
   *  skewer already paid - same problem as bodyBounced, paid not bounced. */
  pierced?: Set<string | number>;
  /** Severe birth-reconstruction debt: strict server geometry is no
   *  longer evidence of what the shooter saw. Direct-only shells marked
   *  here may pay through shot-exact painted evidence, never strict arc
   *  contact alone. */
  paintedOnly?: boolean;
  /** Victims whose strict contact was already withheld for paintedOnly:
   *  suppresses per-tick census spam while the shell passes through. */
  paintWithheld?: Set<string>;
  /** Terminal blast truth retained on the corpse: exact painted splash
   *  evidence can re-adjudicate its victim without replaying bystanders. */
  blast?: { at: Vec3; weaponType: number; attribWeaponType?: number; radiusScale: number; dmgScale?: number; air: number; vel: Vec3; stuckVictim?: string };
}

// Player aim height - matches where the client sweeps the capsule center.
// Failsafe TTL for weapons that forgot a fuse - nothing should orbit forever.
const HARD_TTL_S = 8;
// Below this altitude the shell is irrecoverably underground / off-map.
const FLOOR_Y = -220;

/** Owner-only spear reclaim: capsule-vs-shaft contact, not point-vs-tip -
 *  the visible spear is a ~3.3m shaft, so brushing the butt counts.
 *  Radius is arm's reach; the client mirror runs the same math. */
const SPEAR_LEN = 3.3;
const SPEAR_PICKUP_R2 = 1;
const PLAYER_CAPSULE = 1.8;

/** Earliest future time (from now, seconds) at which the parabola
 *  y(t) = y0 + vy·t + ½g·t² can descend to `ceiling`. Infinity when the
 *  shell is rising or gravity-free and never returns there. The result is
 *  a floor for skipping terrain sweeps: no heightfield texel exceeds the
 *  precomputed max, so a miss before this time is impossible. */
function timeToCeiling(y0: number, vy: number, g: number, ceiling: number): number {
  if (y0 <= ceiling) {return 0;}                       // already inside - check now
  const target = ceiling - y0;                        // negative drop needed
  if (g === 0) {
    if (vy >= 0) {return Infinity;}                    // flat/rising forever
    return (target / vy);                            // vy<0: linear descent
  }
  // ½g·t² + vy·t + (y0-ceiling) = 0 → smaller root is first descent to it.
  const a = 0.5 * g, c = y0 - ceiling;
  const disc = vy * vy - 4 * a * c;
  if (disc < 0) {return Infinity;}                     // apex never reaches it
  const sq = Math.sqrt(disc);
  const t1 = (-vy - sq) / (2 * a);
  const t0 = (-vy + sq) / (2 * a);
  // First descent = smallest positive root; taking min() picks the
  // negative root whenever vy≈0 and the sweep gets scheduled at Infinity.
  if (t0 > 0) {return Math.min(t0, t1 > 0 ? t1 : t0);}
  return t1 > 0 ? t1 : Infinity;
}

/** The slice of a live authority RoomProjectiles needs: everything a
 *  blast touches in one bag so a Room AND a P2P host can own the sim.
 *  Optional members are the roster sims a host legitimately lacks -
 *  their `?.` sites already degrade (no creature casualties off shells). */
export interface ProjHost {
  players: PlayerManager;
  messages: MessageHandler;
  broadcast(msg: unknown, exclude?: string): void;
  /** Binary edge lane (dedicated). Absent on the P2P host - its edges
   *  stay JSON, small rooms don't need the byte win. */
  connections?: {
    broadcastBinaryReliable(data: Uint8Array): void;
    /** Targeted lanes for the roster-fill answer - both absent on the
     *  P2P host, whose seats ride the every-seat JSON broadcast room
     *  anyway (small rooms don't need the byte win). */
    sendBinToPlayerReliable?(playerId: string, data: Uint8Array): void;
    sendToPlayer?(playerId: string, msg: unknown): void;
  };
  /** playerId → wireId - needed to name the shooter on binary spawns. */
  wireIds?: Map<string, number>;
  rng(): number;
  tickSeq: number;
  /** Measured length of the logical tick being integrated; absent on bare
   *  scenario hosts, where the nominal 50ms record epoch is the model. */
  tickDtMs?: number;
  mode: string;
  /** Room modifiers - instagib whitelists spawned weapons and pays
   *  the flat rail number; gungame gates spawns to the owner's rung
   *  weapon and igun pays the flat ~200 on body contacts. */
  mods?: RoomMods;
  /** Health counters exposed via /metrics - drawn-ghost credits count here. */
  health?: Map<string, number>;
  gunGameAllowsFire?(ownerId: string, weaponType: number): boolean;
  pushNoise(pos: Vec3): void;
  ballSim?: {
    handleHit(ownerId: string, ballId: number, dmg: number): { killed: boolean };
    splashDamage(ownerId: string, at: Vec3, radius: number, dmg: number, excludeId?: number): void;
    sweepHit(a: Vec3, b: Vec3, pad: number, backMs?: number): { id: number; t: number; d: number } | null;
    ballAt(id: number): { radius: number } | null | undefined;
  };
  creatureSim?: {
    handleHit(ownerId: string, crawlerId: number, dmg: number): { killed: boolean };
    splashDamage(ownerId: string, at: Vec3, radius: number, dmg: number, excludeId?: number): void;
    sweepHit(a: Vec3, b: Vec3, pad: number, backMs?: number): { id: number; t: number; d: number } | null;
  };
  deployables?: {
    shieldBlock(from: Vec3, to: Vec3, shooterId: string): number | null;
    /** Live gear hulls - a shell detonates on contact instead of
     *  phasing through a generator and popping on the wall behind it.
     *  hullCols (not the movement lane's solidCols): walk-through gear
     *  like the medkit is still a shootable static body. */
    hullCols?: readonly StructureCollider[];
    /** Live watersphere domes - every shell wades them (environmental
     *  drag, no team check). Absent = dry map. */
    waterDomes?(): readonly WaterDome[];
  };
  moveSim?: { structureTop(x: number, z: number): number; transitOf?(playerId: string): number; transitVarOf?(playerId: string): number };
}

/** Pellet-fan shape: burst count + cone spread, single-shell default. */
function burstShape(stats: ReturnType<typeof getWeaponStats>): { burst: number; spread: number } {
  return { burst: stats?.burst ?? 1, spread: stats?.pelletSpread ?? 0 };
}

/** LiveProj assembly: birth record is the echo/replica truth (launch
 *  vel, not the post-ff gravity-bent one - receivers project the arc
 *  forward through age themselves). ttl scales by the same cut ratio -
 *  capped shells keep range. */
function mkProjRec(id: string, stats: NonNullable<ReturnType<typeof getWeaponStats>>, ext: { ownerId: string; weaponType: number; birthPos: Vec3; vel: Vec3; terrainAt: number; origin: Vec3; launchVel: Vec3; ownerVel: Vec3; lagS: number; shotId?: string; fireAt?: number; fireWallAt?: number; ownerTeam: LiveProj['ownerTeam']; speedRatio: number; capped: boolean; dmgMult: number; variant?: number; ttlScale?: number; paintedOnly?: boolean }): LiveProj {
  const { ownerId, weaponType, birthPos, vel, terrainAt, origin, launchVel, ownerVel, lagS, shotId, fireAt, fireWallAt, ownerTeam, speedRatio, capped, dmgMult, variant, ttlScale, paintedOnly } = ext;
  return {
    id, ownerId, weaponType, stats, p: { pos: birthPos, vel, age: 0 }, terrainAt,
    variant: variant || undefined,
    paintedOnly: paintedOnly === true ? true : undefined,
    fireAtMs: fireAt,
    fireWallAtMs: fireAt === undefined ? undefined : (fireWallAt ?? wallNow() - lagS * 1000),
    birth: { o: [origin.x, origin.y, origin.z], v: [launchVel.x, launchVel.y, launchVel.z],
      owv: [ownerVel.x, ownerVel.y, ownerVel.z], lag: lagS },
    pull: shotId ?? id,
    ownerTeam,
    ttl: ((ttlScale !== undefined && stats.maxLifetime ? stats.maxLifetime * ttlScale : jitteredTtl(stats, idSeed(id))) ?? HARD_TTL_S) * speedRatio,
    dmgMult,
    directBonus: (capped ? Math.min(1.5, speedRatio) : 1) * dmgMult,
  };
}

/** spawnOne's velocity resolution: muzzle math for fired shells, the
 *  given velocity verbatim for mid-air children (cluster bomblets) -
 *  no muzzle speed, no owner inheritance, no cap. */
function resolveLaunchVel(stats: NonNullable<ReturnType<typeof getWeaponStats>>, dir: Vec3, ownerVel: Vec3, ext: { perk: string | null | undefined; perk2: string | null | undefined; speedMult: number; velOverride?: Vec3 }): { capped: boolean; speedRatio: number; vel: Vec3 } {
  const { perk, perk2, speedMult, velOverride } = ext;
  if (velOverride) {return { capped: false, speedRatio: 1, vel: { x: velOverride.x, y: velOverride.y, z: velOverride.z } };}
  const launch = launchVelocity(stats, dir, ownerVel, perk, perk2);
  if (speedMult !== 1) {scaleLaunchDir(launch.vel, ownerVel, projectileInherit(stats.inherit, perkModsReadonly(perk, perk2)), speedMult);}
  return launch;
}

/** Launch velocity with the Slugger cap: cap launch speed, excess pays
 *  back as direct bonus. Same formula as the client's spawn - cap drives
 *  BOTH sim ends. */
function launchVelocity(stats: NonNullable<ReturnType<typeof getWeaponStats>>, dir: Vec3, ownerVel: Vec3, perk: string | null | undefined, perk2?: string | null): { capped: boolean; speedRatio: number; vel: Vec3 } {
  const mods = perkModsReadonly(perk, perk2);
  const inh = projectileInherit(stats.inherit, mods);
  const cap = mods.projSpeedCap;
  const capped = cap > 0 && stats.speed > cap;
  const effSpeed = capped ? cap : stats.speed;
  const speedRatio = stats.speed / effSpeed;
  const vel: Vec3 = {
    x: dir.x * effSpeed + ownerVel.x * inh,
    y: dir.y * effSpeed + ownerVel.y * inh,
    z: dir.z * effSpeed + ownerVel.z * inh,
  };
  return { capped, speedRatio, vel };
}

/** Charge-draw scaling (Longbow): only the dir*effSpeed component of the
 *  launch velocity scales - inherited body velocity is the shooter's own
 *  speed, unaffected by draw. Applied after the cap/speedRatio math so
 *  slugger logic stays charge-agnostic; damage scales separately through
 *  dmgMult, so speedRatio never double-counts either side. */
function scaleLaunchDir(vel: Vec3, ownerVel: Vec3, inh: number, speedMult: number): void {
  vel.x = (vel.x - ownerVel.x * inh) * speedMult + ownerVel.x * inh;
  vel.y = (vel.y - ownerVel.y * inh) * speedMult + ownerVel.y * inh;
  vel.z = (vel.z - ownerVel.z * inh) * speedMult + ownerVel.z * inh;
}

/** Single-chamber perk gate: does this pull fade the owner's previous
 *  shells. */
function chamberedFizzle(stats: NonNullable<ReturnType<typeof getWeaponStats>>, perk: string | null | undefined, perk2?: string | null): boolean {
  return stats.speed > 0 && chamberedEligible(stats.fireInterval, stats.burst)
    && (perkModsReadonly(perk, perk2).singleChamber > 0 || (stats.singleChamber ?? 0) > 0);
}

/** One flight step: stuck shells freeze in place (from = pos, a
 *  zero-length sweep), everything else integrates ballistically.
 *  Watersphere drag is post-integration, pre-contact: this tick's sweep
 *  still sees the full-speed segment, next tick flies slower. The
 *  client applies the identical pass in stepFrame. */
function integrate(proj: LiveProj, stats: NonNullable<ReturnType<typeof getWeaponStats>>, from: Vec3, dt: number, domes: Parameters<typeof waterDomeDrag>[2]): void {
  const { p } = proj;
  if (proj.stuck) {from.x = p.pos.x; from.y = p.pos.y; from.z = p.pos.z;}
  else {projStep(p, dt, stats.gravity ? GRAVITY : 0, from);}
  if (!proj.stuck) {waterDomeDrag(p.pos, p.vel, domes, dt);}
}

/** Fuse/floor expiry: cooked shells pop now, stuck shells measure age
 *  past ATTACH (not birth), everything dies under the world floor. */
function shellExpired(proj: LiveProj): boolean {
  return proj.cooked === true || proj.p.age - (proj.stuck?.atAge ?? 0) >= proj.ttl || proj.p.pos.y < FLOOR_Y;
}

/** Ray-burst discharge gate: this step crossed rayDelay - the shell's
 *  velocity line becomes a hitscan beam at the crossing. */
function rayCrossed(stats: NonNullable<ReturnType<typeof getWeaponStats>>, prevAge: number, age: number): boolean {
  return stats.rayDelay !== undefined && stats.rayDelay > 0 && prevAge < stats.rayDelay && age >= stats.rayDelay;
}

/** Modifier backstops: every spawn path (claims, bot arsenal, deploy
 *  sims) funnels here - a weapon outside the room's rules has no body. */
function spawnGate(room: { mods?: { instagib?: boolean; gungame?: boolean }; gunGameAllowsFire?: (ownerId: string, weaponType: number) => boolean }, ownerId: string, weaponType: number): boolean {
  if (room.mods?.instagib === true && !isInstagibWeapon(weaponType)) {return false;}
  if (room.mods?.gungame === true && room.gunGameAllowsFire?.(ownerId, weaponType) === false) {return false;}
  return true;
}

// Shot-exact paint claims repeat for AIM_GHOST_SHOT_MS and can themselves
// sit behind a congestion/blackhole transit. Corpses must outlive that
// evidence window or a real painted hit becomes structurally impossible to
// adjudicate even though both ends later receive the proof. The second
// window is forensic: terminal outcome pruning reads the graveyard at
// outcome-time + 4s (+1s prune granularity), so a corpse that dies at the
// evidence horizon always reports null there, and the conviction log
// cannot tell a divergent shell from a pruned corpse.
const PAINT_CORPSE_MS = AIM_GHOST_SHOT_MS + 3500;
type GraveyardCorpse = { proj: LiveProj; diedAt: number; paid?: Set<string> };

function exactVerdictName(verdict: number): string {
  if (verdict === 2) {return 'splash';}
  if (verdict === 1) {return 'direct';}
  return 'unlabeled';
}

export class RoomProjectiles {
  readonly room: ProjHost;
  field: Heightfield | null;
  /** Highest terrain height anywhere on the map - a shell above it
   *  cannot touch ground this step, so segFieldHit can be skipped. */
  fieldMax = -Infinity;
  /** Solid map geometry - shells pop on walls like they do on terrain,
   *  so a mortar can't splash through the base roof. */
  solids: readonly StructureCollider[] = [];
  /** Structure occluders - the beam contact check reads the same set the
   *  flight sweep detonates against. */
  get solidColliders(): readonly StructureCollider[] { return this.solids; }
  solidIndex: ColliderIndex | null = null;
  // Cluster-visible (projManualDet writes through) - hands off outside.
  projs = new Map<string, LiveProj>();
  private nextId = 1;
  /** Watersphere domes, refreshed once per tick - the drag pass reads
   *  this for every flying shell. */
  private domes: readonly WaterDome[] = [];
  /** Reused start-of-step position - feeds swept collision + detonate;
   *  read synchronously each iteration, never retained. */
  private readonly stepScratch: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly exactOutcomes = new Map<string, { at: number; unresolved: boolean; verdict: number; liveCand?: number; corpseCand?: number }>();
  /** Spawn truth by pull id: exact terminal forensics distinguishes a
   *  shell authority never spawned (refused or lost fire - the causal
   *  split class) from one that flew but never threaded the paint
   *  (trajectory divergence class). Bounded by the same prune clock as
   *  the outcome rows that consult it. */
  private readonly shotSpawns = new Map<string, { at: number; wt: number }>();
  private exactOutcomeAcc = 0;

  constructor(room: ProjHost, field: Heightfield | null) {
    this.room = room;
    this.field = null;
    this.attachField(field);
  }

  get hasField(): boolean {return this.field != null;}

  /** Map rotation / admin reload can swap the terrain under a live
   *  room - shells must sweep the field players actually stand on. */
  attachField(field: Heightfield | null): void {
    this.field = field;
    // One full scan per field swap; ticks then solve vs this bound.
    let maxByte = 0;
    if (field) {
      const d = field.data, s = field.stride;
      for (let i = 0; i < d.length; i += s) {if (d[i]! > maxByte) {maxByte = d[i]!;}}
    }
    this.fieldMax = (maxByte / HM_DIVISOR) * HM_HEIGHT_SCALE * (field?.heightScale ?? 1);
    // Schedules were solved against the old ceiling - resweep until each
    // arc re-earns its skip against the new field.
    for (const proj of this.projs.values()) {proj.terrainAt = 0;}
  }

  /** Structures ride the same lifecycle as the field - spec load and
   *  admin reload both refresh them. ballOnly fences (invisible ball
   *  walls) must not eat shots - same split the client applies. */
  attachStructures(list: readonly StructureSpec[] | undefined): void {
    this.solids = structureColliders(list?.filter((s): boolean => !s.ballOnly));
    this.solidIndex = this.solids.length > 0 ? new ColliderIndex(this.solids) : null;
  }

  /** Fire a real projectile. `dir` is normalized; muzzle velocity = dir*speed
   *  + 50% of the shooter's velocity (same inheritance the client applies).
   *  Burst weapons (flak/shotgun) fire the whole pellet fan - a pull
   *  registers `burst` shells fanned by golden-angle cone offsets, same
   *  coverage the client spawnFan produces. */
  spawn(ownerId: string, weaponType: number, origin: Vec3, dir: Vec3, ownerVel: Vec3, ext: { shotId?: string; lagS?: number; fireAt?: number; fireWallAt?: number; dmgMult?: number; speedMult?: number; variant?: number; paintedOnly?: boolean } = {}): string | null {
    const { shotId, lagS = 0, fireAt, fireWallAt, dmgMult = 1, speedMult = 1, variant = 0, paintedOnly } = ext;
    if (!spawnGate(this.room, ownerId, weaponType)) {return null;}
    const stats = getWeaponStats(weaponType);
    const { burst, spread } = burstShape(stats);
    // Chambered: the new pull fades the owner's previous shells. Lives
    // here (not spawnOne) so a pellet fan doesn't fizzle its own siblings;
    // CombatHandler also calls fizzleOwner for beam/melee/hitscan pulls.
    if (stats && chamberedFizzle(stats, this.room.players.getPlayer(ownerId)?.perk, this.room.players.getPlayer(ownerId)?.perk2)) {this.fizzleOwner(ownerId);}
    if (burst <= 1 || spread <= 0) {return this.spawnOne(ownerId, weaponType, origin, dir, ownerVel, { shotId, lagS, fireAt, fireWallAt, dmgMult, speedMult, variant, paintedOnly });}
    // One pull = one nonce for every pellet - unclaimed (bot) fans get a
    // minted pull id so the ledger can dedupe connects per trigger pull.
    const pullId = shotId ?? `pf-${(this.nextId += 1)}`;
    return this.spawnFan(ownerId, weaponType, origin, dir, ownerVel, { pullId, burst, spread, lagS, fireAt, fireWallAt, dmgMult, variant, paintedOnly });
  }

  /** Deterministic Vogel-spiral pellet fan: right = dir × up0, up =
   *  right × dir, golden-angle coverage with NO rng - every pellet's
   *  offset is fixed by index, so sim replicas fan identically. */
  private spawnFan(ownerId: string, weaponType: number, origin: Vec3, dir: Vec3, ownerVel: Vec3, fan: { pullId: string; burst: number; spread: number; lagS: number; fireAt?: number; fireWallAt?: number; dmgMult: number; variant: number; paintedOnly?: boolean }): string | null {
    const { pullId, burst, spread, lagS, fireAt, fireWallAt, dmgMult, variant, paintedOnly } = fan;
    let rx = -dir.z, rz = dir.x; const ry = 0;
    const rl = Math.hypot(rx, rz);
    if (rl < 1e-8) { rx = 1; rz = 0; } else { rx /= rl; rz /= rl; }
    const ux = ry * dir.z - rz * dir.y, uy = rz * dir.x - rx * dir.z, uz = rx * dir.y - ry * dir.x;
    const golden = Math.PI * (3 - Math.sqrt(5));
    let first: string | null = null;
    for (let i = 0; i < burst; i += 1) {
      const r = Math.sqrt((i + 0.5) / burst) * spread;
      const a = i * golden;
      const ox = Math.cos(a) * r, oy = Math.sin(a) * r;
      const dx = dir.x + rx * ox + ux * oy, dy = dir.y + ry * ox + uy * oy, dz = dir.z + rz * ox + uz * oy;
      const l = Math.hypot(dx, dy, dz) || 1;
      const id = this.spawnOne(ownerId, weaponType, origin, { x: dx / l, y: dy / l, z: dz / l }, ownerVel, { shotId: pullId, pellet: i, lagS, fireAt, fireWallAt, dmgMult, variant, paintedOnly });
      if (first === null) {first = id;}
    }
    return first;
  }

  /** Mid-air child spawn (cluster bomblets): explicit velocity, no muzzle
   *  math - same record + echo path as a muzzle spawn, so replicas see
   *  ordinary shells. Public for projManualDet's cluster scatter. */
  spawnChild(ownerId: string, weaponType: number, origin: Vec3, vel: Vec3, ext: { ttlScale?: number } = {}): string | null {
    const vl = Math.hypot(vel.x, vel.y, vel.z) || 1;
    return this.spawnOne(ownerId, weaponType, origin, { x: vel.x / vl, y: vel.y / vl, z: vel.z / vl }, { x: 0, y: 0, z: 0 }, { velOverride: vel, ttlScale: ext.ttlScale });
  }

  private spawnOne(ownerId: string, weaponType: number, origin: Vec3, dir: Vec3, ownerVel: Vec3, ext: { shotId?: string; pellet?: number; lagS?: number; fireAt?: number; fireWallAt?: number; dmgMult?: number; speedMult?: number; variant?: number; velOverride?: Vec3; ttlScale?: number; paintedOnly?: boolean } = {}): string | null {
    const { shotId, pellet, lagS = 0, fireAt, fireWallAt, dmgMult = 1, speedMult = 1, variant = 0, velOverride, ttlScale, paintedOnly } = ext;
    const stats = getWeaponStats(weaponType);
    const owner = stats ? this.spawnOwner(ownerId, weaponType, stats, velOverride !== undefined) : null;
    if (!stats || !owner) {return null;}
    const id = `sp-${((this.nextId += 1) - 1)}`;
    const { capped, speedRatio, vel } = resolveLaunchVel(stats, dir, ownerVel, { perk: owner.perk, perk2: owner.perk2, speedMult, velOverride });
    const g = stats.gravity ? GRAVITY : 0;
    // The lag fast-forward must move the shell, not just stamp its age:
    // aging without advancing left the server shell trailing every
    // replica by lag x speed along the flight line - permanently. That
    // was the damage-registration disease: painted contacts validated
    // against a shell meters behind (along-arc divergence scaling
    // exactly with uplink transit). And the ff must be SWEPT: a blind
    // ballistic projection tunnels bounce weapons through the dirt they
    // should skip off - a different arc entirely, not a timing offset.
    const birthPos: Vec3 = Object.assign({}, origin);
    // Launch vel is the echo/birth-record truth - receivers project the
    // arc forward through age themselves, so a post-ff gravity-bent vel
    // would double-count the curvature.
    const launchVel: Vec3 = { x: vel.x, y: vel.y, z: vel.z };
    // Schedule the first age at which this arc could reach the terrain
    // ceiling; spawned inside it → sweep every tick as before.
    const terrainAt = this.field ? timeToCeiling(birthPos.y, vel.y, g, this.fieldMax + stats.bodyRadius) : 0;
    if (this.room.health) {this.room.health.set('shot.spawned', (this.room.health.get('shot.spawned') ?? 0) + 1);}
    const rec = mkProjRec(id, stats, {
      ownerId, weaponType, birthPos, vel, terrainAt,
      origin, launchVel, ownerVel, lagS, shotId, fireAt, fireWallAt, ownerTeam: owner.team, speedRatio, capped, dmgMult, variant, ttlScale, paintedOnly,
    });
    this.projs.set(id, rec);
    this.noteSpawn(shotId, weaponType);
    // Age accrues through the same projStep the tick uses, so the record
    // lands exactly on lagS - the echo's stamped age stays honest.
    if (lagS > 0 && !this.birthFastForward(rec, lagS, g)) {
      // Died inside the window (terrain/player contact) - detonate()
      // already emitted the gone edge, and that edge ALONE reconciles
      // the shooter: its predicted shell is keyed by shotId regardless
      // of any create echo, so it pops at the server's death point.
      // '' marks the stillbirth apart from a hard refusal (null) - the
      // shot is resolved, not rejected; damage really applied.
      return '';
    }
    // Echo the POST-fast-forward state, not the launch state: the swept
    // ff resolves terrain bounces inside the window, and a launch-state
    // echo makes every replica replay a ballistic arc that never bounced
    // (the flak dv~120m/s divergence class - shards skipping off dirt in
    // their birth transit). The age stamp (lagS) names the epoch this
    // state is valid at; receivers project the delta, not the full age.
    // shortcut: a shell STUCK inside the window still echoes as a flying
    // state - the planted/gone edge corrects it a transit later; carrying
    // the stuck flag through the create edge is the upgrade if it shows.
    const echoPos: Vec3 = { x: rec.p.pos.x, y: rec.p.pos.y, z: rec.p.pos.z };
    const echoVel: Vec3 = { x: rec.p.vel.x, y: rec.p.vel.y, z: rec.p.vel.z };
    // shotId/pellet are the intent's nonce - the shooter's predicted
    // shell binds its server identity off this echo (linkOwnProjectile).
    emitSpawnEdge(this.room, { id, ownerId, origin: echoPos, vel: echoVel, weaponType, shotId, pellet, lagS, variant });
    return id;
  }

  /** Spawn validation + the roster gun reveal in one: null refuses the
   *  birth (hitscan-class with no override velocity, or a gone owner).
   *  Belt throws and mid-air children are not held either: stamping one
   *  would advertise a type with no hand model (or swap the shooter to a
   *  bomblet) until the next real gun shot. */
  private spawnOwner(ownerId: string, weaponType: number, stats: NonNullable<ReturnType<typeof getWeaponStats>>, hasVelOverride: boolean): PlayerState | null {
    if (stats.speed <= 0 && !hasVelOverride) {return null;} // hitscan-class - no body
    const owner = this.room.players.getPlayer(ownerId);
    if (!owner) {return null;}
    if (!hasVelOverride && !BELT_THROW_WEAPONS.has(weaponType)) {owner.weapon = weaponType;}
    return owner;
  }

  /** The spawn-time lag window: stamps the shell's own measured uplink
   *  bias and sweeps it through the window. False = stillbirth (died in
   *  the window, edges already emitted). */
  private birthFastForward(rec: LiveProj, lagS: number, g: number): boolean {
    rec.birthLagMs = lagS * 1000;
    return this.fastForwardShell(rec, lagS, g, this.room.tickDtMs ?? SERVER_TICK_MS);
  }

  /** Swept lag fast-forward: sub-stepped projStep + the tick's own
   *  stepContact, so bounces, arming gates, walls and bodies all resolve
   *  inside the window exactly as live flight would. shortcut: no
   *  waterDomeDrag/ray-discharge inside the window - drag is a velocity
   *  rounding error over ≤200ms and rayDelay crossings inside a lag
   *  window are a corner of a corner; upgrade if either ever surfaces.
   *  Returns false when the shell died in the window. */
  private fastForwardShell(proj: LiveProj, lagS: number, g: number, epochBaseBackMs = 0): boolean {
    const from: Vec3 = { x: 0, y: 0, z: 0 };
    let acc = lagS;
    while (acc > 1e-9) {
      const dt = Math.min(0.005, acc);
      acc -= dt;
      // A lodged/stuck shell freezes in place but its fuse keeps burning -
      // same split the tick makes.
      if (proj.stuck) {proj.p.age += dt; from.x = proj.p.pos.x; from.y = proj.p.pos.y; from.z = proj.p.pos.z;}
      else {projStep(proj.p, dt, g, from);}
      // Victim rewind deepens by the remaining window: at this substep the
      // shell sits `acc` seconds in the past, so bodies must be tested at
      // that epoch - else a point-blank victim (inside speed x lag of the
      // muzzle) is measured against positions from the wrong moment and
      // the FF carries the shell untested straight through them.
      if (this.stepContact(proj, proj.stats, from, dt, { ffExtraBackMs: acc * 1000, terminalBaseBackMs: epochBaseBackMs })) {return false;}
    }
    return true;
  }

  /** Join/resync worldState replay + roster-fill answers - emission
   *  machinery lives in projReplay (size ratchet); these are the
   *  cluster-visible entry points. */
  spawnReplay(): ServerMessage[] { return projSpawnReplay(this.projs); }
  resendSpawnTo(playerId: string, ids: string[]): void { projResendSpawnTo(this.room, this.projs, playerId, ids); }

  /** Chambered fizzle: retire every live shell this owner has flying -
   *  gone edge with the fizzle flag, no blast, no noise, no chain pops. */
  fizzleOwner(ownerId: string): void {
    for (const old of this.projs.values()) {
      if (old.ownerId !== ownerId) {continue;}
      this.projs.delete(old.id);
      this.noteFate(old, null, false, true);
      this.edgeGone(old, old.p.pos, old.p.age, true);
    }
  }

  /** Manual detonation (manualDet rows) - machinery in projManualDet. */
  detonateSticks(ownerId: string, weaponType: number): void {
    detonateSticksCluster(this, ownerId, weaponType);
  }

  /** Mid-flight bounce keyframe: the replica reseats to this exact
   *  post-reflection state, so initial-condition noise can't amplify
   *  across the remaining ricochets - chaos bounded to one segment.
   *  Binary reliable, same lane as the spawn/gone pair. */
  bounceKeyframe(proj: LiveProj, ageAt: number): void {
    const bin = this.room.connections;
    const n = proj.id.startsWith('sp-') ? Number(proj.id.slice(3)) : Number.NaN;
    if (bin && Number.isFinite(n)) {
      bin.broadcastBinaryReliable(encodeProjBounce({
        projId: n, age: ageAt, t: Date.now(),
        position: Object.assign({}, proj.p.pos), velocity: Object.assign({}, proj.p.vel),
      }));
    }
    // No JSON fallback: a lane too old for the binary edge is also too
    // old for bounce keyframes - its replicas keep the drift they had.
  }

  edgeGone(proj: LiveProj, at: Vec3, age: number, fizzle = false, planted = false, hit = false): void { // cluster-visible, see projs
    // contactAge beats the stamped arg: callers pass post-step p.age but
    // a swept contact sits dt*(1-t) earlier on the arc.
    const ageAt = proj.contactAge ?? age;
    const bin = this.room.connections;
    const n = proj.id.startsWith('sp-') ? Number(proj.id.slice(3)) : Number.NaN;
    if (bin && Number.isFinite(n)) {
      bin.broadcastBinaryReliable(encodeProjGone({ projId: n, age: ageAt, position: at, shotId: proj.pull, fizzle, planted, hit, contactT: proj.contactT, contactBackMs: proj.contactBackMs }));
      return;
    }
    this.room.broadcast(verbPayload(WORLD_MODEL.projectile!, 'gone', 'projectileId', proj.id, { position: at, shotId: proj.pull, age: ageAt, fizzle: fizzle || undefined, planted: planted || undefined, hit: hit || undefined, contactT: proj.contactT, contactBackMs: proj.contactBackMs }) as ServerMessage);
  }

  /** Planted spear corpses (stats.plants): the terrain/wall contact
   *  killed the shell but left a reclaimable body - owner walks over it
   *  to reclaim the belt charge it cost. ttl counts down in sim time. */
  private readonly planted = new Map<string, { pos: Vec3; dir: Vec3; ownerId: string; weaponType: number; ttl: number }>();
  /** Recently-died shells kept ~600ms for the painted retro-test: a
   *  direct-only shell that pops on terrain in the report's transit
   *  window otherwise can't be adjudicated at all - the voided-hit
   *  design gap (no splash fallback exists to upgrade). Corpses freeze
   *  pos/vel/age at death; diedAt makes the ballistic rewind death-aware. */
  private readonly graveyard: GraveyardCorpse[] = [];;

  plant(proj: LiveProj, at: Vec3): void {
    const vl = dhypot3(proj.p.vel.x, proj.p.vel.y, proj.p.vel.z) || 1;
    this.planted.set(proj.id, { pos: { x: at.x, y: at.y, z: at.z }, dir: { x: proj.p.vel.x / vl, y: proj.p.vel.y / vl, z: proj.p.vel.z / vl }, ownerId: proj.ownerId, weaponType: proj.weaponType, ttl: proj.stats.plants! });
    // The shell is dead - the planted record IS its corpse. Leaving it
    // live let it keep sweeping: every tick re-planted a deeper contact
    // until ttl, so the reclaimable body ended up under the map where
    // no owner could ever walk within reach of it.
    this.projs.delete(proj.id);
    // The planted record is the VISUAL corpse; the validation corpse is
    // separate. Longbow arrows plant on every terrain death, so without
    // this the graveyard never holds them: a painted hit whose arrow
    // embedded in the report's transit window had no adjudication lane
    // left - live sweep empty, graveyard empty, no splash to upgrade
    // (the exactUnresolvedTerminal class, prod forensics 2026-12-20).
    if (proj.stats.fuseOnly !== true && proj.stats.stick !== true && proj.stats.directDamage > 0) {this.graveyardCorpse(proj);}
    this.noteFate(proj, null, true, false);
    this.edgeGone(proj, at, proj.p.age, false, true);
  }

  private spearSweep(dt: number): void {
    for (const [id, s] of this.planted) {
      s.ttl -= dt;
      if (s.ttl <= 0) { this.planted.delete(id); continue; }
      const owner = this.room.players.getPlayer(s.ownerId);
      if (!owner) {continue;}
      // Decor plants (longbow arrows) are never reclaimed - they carry no
      // belt cost, so a scoop would print free charges. They exist only
      // so the `planted` gone flag tells replicas the contact happened
      // (the embed coin-flip fix); the ttl above is their whole life.
      if (!BELT_THROW_WEAPONS.has(s.weaponType)) {continue;}
      // Bounding-sphere early-out first - the shaft midpoint rejects
      // everything beyond arm's reach + half-length before the seg-seg
      // solve runs (broad phase before narrow, per Ericson).
      const mx = s.pos.x - s.dir.x * SPEAR_LEN * 0.5, my = s.pos.y - s.dir.y * SPEAR_LEN * 0.5, mz = s.pos.z - s.dir.z * SPEAR_LEN * 0.5;
      const bx = owner.position.x - mx, by = owner.position.y - my, bz = owner.position.z - mz;
      if (bx * bx + by * by + bz * bz > 21) {continue;}
      // Owner capsule (eye pos down to feet) vs the planted shaft
      // segment (tip at pos, butt a spear-length back along flight dir).
      if (segSegDistSq(owner.position.x, owner.position.y, owner.position.z,
          owner.position.x, owner.position.y - PLAYER_CAPSULE, owner.position.z,
          s.pos.x, s.pos.y, s.pos.z,
          s.pos.x - s.dir.x * SPEAR_LEN, s.pos.y - s.dir.y * SPEAR_LEN, s.pos.z - s.dir.z * SPEAR_LEN) > SPEAR_PICKUP_R2) {continue;}
      this.planted.delete(id);
      owner.beltCharges = Math.min(BELT_MAX, owner.beltCharges + beltThrowCost(s.weaponType));
      this.room.broadcast({ type: 'spearCollect', ownerId: s.ownerId, position: s.pos } as ServerMessage);
    }
  }

  tick(dt: number): void {
    this.exactOutcomeTick(dt);
    this.domes = this.room.deployables?.waterDomes?.() ?? [];
    this.spearSweep(dt);
    // Map iterators tolerate mid-loop delete (detonate) - no snapshot.
    for (const proj of this.projs.values()) {this.tickShell(proj, dt);}
    // Live-shell roster heartbeat: teardown truth for replicas whose
    // destroy edge never ran client-side. Projectile edges are broadcast
    // to everyone (no interest culling on this lane), so the losses are
    // all client-side processing: starved-tab backlogs, join-window
    // bursts, resync purges. Events are lossy by nature; state diffs are
    // not. Ids only - a few hundred bytes at worst, dwarfed by the
    // spawn/bounce stream itself.
    this.rosterTick(dt);
  }

  /** One shell's tick step: rider/stuck follow, integration, expiry,
   *  ray discharge, ride catch, contact, keyframe emission. Extracted
   *  from tick() under the complexity ratchet - the continues become
   *  plain returns. */
  private tickShell(proj: LiveProj, dt: number): void {
    const {stats} = proj;
    const {p} = proj;
    const prevAge = p.age;
    if (this.riderFollow(proj, dt)) {return;}
    this.stuckFollow(proj, dt);
    // stepScratch feeds swept collision + detonate - consumed
    // synchronously each iteration (catchRiders/stepContact/detonate
    // all read fields inline), so one reused Vec3 per room is enough.
    const from = this.stepScratch;
    integrate(proj, stats, from, dt, this.domes);
    if (shellExpired(proj)) {
      from.x = p.pos.x; from.y = p.pos.y; from.z = p.pos.z;
      if (manualDetFizzle(this, proj, stats, from)) {return;}
      this.detonate(proj, from); return;
    }
    if (proj.stuck) {return;} // frozen - only the fuse ends it now
    if (this.ceilingEscape(proj, stats, from)) {return;}

    // Ray-burst discharge (remote railgun): crossing rayDelay turns the
    // shell's velocity line into a hitscan beam - the earliest contact
    // along it is where the payload detonates.
    if (rayCrossed(stats, prevAge, p.age)) {
      this.dischargeRay(proj, stats.rayRange ?? 160);
      return;
    }

    // Combo catch: a same-owner ridable bomb inside this shell's swept
    // step glues on dead-center. Runs BEFORE contact so a shell that
    // dies inside the catch still carries its riders into the blast.
    if (!stats.rides && canHostRide(proj.weaponType, stats)) {this.catchRiders(proj, from);}
    if (this.stepContact(proj, stats, from, dt)) {return;}
    if (!proj.stuck && !proj.rides && stats.speed > 0) {this.midflightKeyframe(proj, stats);}
    // No contact - still flying; survives to the next tick.
  }

  /** Ceiling escape: a shell that can never descend to the terrain
   *  ceiling again is dead ordnance - nothing exists up there to hit,
   *  and the heightmap wraps so "out horizontal" is not a concept.
   *  Flat/upward escapees otherwise orbited the wrapped sky for their
   *  full TTL (up to 8s), a standing population of visible void litter
   *  the roster faithfully re-replicated to every client incl. rejoins -
   *  the reload-proof zombie-shell supply. Killing them mid-void pops
   *  them where a fuse would, seconds earlier. Gravity arcs that still
   *  return (mortar lobs) solve finite and are untouched; the +25m
   *  margin keeps structure tops and high arcs reachable, and the 2.5s
   *  grace is what makes the kill honest: a flat shell in a high jetpack
   *  dogfight is live ordnance for its first seconds (400m+ of travel at
   *  plasma speed - any realistic engagement resolves inside the grace),
   *  only shells still riding the void past it are orbiters. The instant
   *  crossing-kill version murdered exactly those dogfight shells (the
   *  stickyRide/ropeDart scenario tests convicted it). */
  private ceilingEscape(proj: LiveProj, stats: NonNullable<ReturnType<typeof getWeaponStats>>, from: Vec3): boolean {
    const { p } = proj;
    if (!this.field || p.age <= 2.5 || p.pos.y <= this.fieldMax + 25) {return false;}
    if (timeToCeiling(p.pos.y, p.vel.y, stats.gravity ? GRAVITY : 0, this.fieldMax + 25) !== Infinity) {return false;}
    if (this.room.health) {this.room.health.set('shot.ceilingKill', (this.room.health.get('shot.ceilingKill') ?? 0) + 1);}
    from.x = p.pos.x; from.y = p.pos.y; from.z = p.pos.z;
    this.detonate(proj, from);
    return true;
  }

  /** Periodic mid-flight keyframe emission for one shell: non-bouncing
   *  shells otherwise depend on the one-shot birth echo for epoch sync -
   *  any clock-bias error persists the whole flight (the measured +50ms
   *  epoch lead). Slots: 0.12s cadence early, relaxing to ~400ms after
   *  the first reseat; bounce weapons run a tighter 0.15s since the C6
   *  interpolation never renders past the newest arrived keyframe.
   *  Cost: 1-4 extra frames per long flight, binary lane only. */
  private midflightKeyframe(proj: LiveProj, stats: NonNullable<ReturnType<typeof getWeaponStats>>): void {
    const n = proj.kfCount ?? 0;
    const tight = stats.terrainBounce === true;
    let nextAt = 0.52 + (n - 1) * 0.4;
    if (n === 0) {nextAt = 0.12;}
    else if (tight) {nextAt = 0.12 + n * 0.15;}
    if (proj.p.age >= nextAt) {
      proj.kfCount = n + 1;
      this.bounceKeyframe(proj, proj.p.age);
    }
  }

  private rosterAcc = 1.5;

  private rosterTick(dt: number): void {
    this.rosterAcc += dt;
    if (this.rosterAcc < 2) {return;}
    this.rosterAcc = 0;
    this.room.broadcast({ type: 'projRoster', ids: [...this.projs.keys()] } as ServerMessage);
  }

  /** Combo rider: centered on the host shell - no integration, no
   *  contact; the host's detonation cascades into this pop. A missing
   *  host (cleared without detonate) just drops the ride. True = the
   *  tick loop skips every other pass for this shell. */
  private riderFollow(proj: LiveProj, dt: number): boolean {
    if (!proj.rides) {return false;}
    const h = this.projs.get(proj.rides);
    const { p } = proj;
    if (h) { p.pos.x = h.p.pos.x; p.pos.y = h.p.pos.y; p.pos.z = h.p.pos.z; }
    else {proj.rides = undefined;}
    p.age += dt;
    return true;
  }

  /** A glued bomb rides its victim - position follows the player it
   *  stuck to (feet + the contact offset), so the fuse pops wherever
   *  they carried it. Dead victim keeps the last riding point. The fuse
   *  clock still burns either way. */
  private stuckFollow(proj: LiveProj, dt: number): void {
    if (proj.stuck) {proj.p.age += dt;}
    if (!proj.stuck?.playerId) {return;}
    const t = this.room.players.getPlayer(proj.stuck.playerId);
    if (!t || t.isDead) {return;}
    proj.p.pos.x = t.position.x + proj.stuck.off.x;
    proj.p.pos.y = t.position.y + proj.stuck.off.y;
    proj.p.pos.z = t.position.z + proj.stuck.off.z;
  }

  /** Swept terrain + player contact for one flight step; detonates on
   *  first touch and reports whether the shell is gone. */
  private stepContact(proj: LiveProj, stats: ReturnType<typeof getWeaponStats>, from: Vec3, dt: number, epoch?: ContactEpoch): boolean {
    return stepContact(this, proj, stats, from, dt, epoch);
  }

  /** Late drawn-ghost report: a fresh aim spot naming `victimId` just
   *  arrived - retroactively test the reporter's live shells whose
   *  recent flight may have already swept past the body (close-range
   *  pops beat the ~20Hz report + uplink transit to the read window). */
  private ghostLiveSweep(shooterId: string, victimId: string, victim: PlayerState, pt: Vec3, namedShot: string | undefined,
      unusableEvidence: (proj: LiveProj) => boolean): boolean {
    for (const proj of this.projs.values()) {
      if (proj.ownerId !== shooterId || proj.stuck) {continue;}
      if (namedShot !== undefined && proj.pull !== namedShot) {continue;}
      this.exactBump(namedShot, 'shot.exactLiveCandidate');
      if (unusableEvidence(proj)) {continue;}
      if (ghostLateTry(this, proj, victimId, victim, pt)) {return true;}
    }
    return false;
  }

  private exactKey(shooterId: string, victimId: string, namedShot: string | undefined): string | undefined {
    return namedShot === undefined ? undefined : `${shooterId}|${victimId}|${namedShot}`;
  }

  private exactPruneOutcomes(): void {
    const now = wallNow();
    for (const [key, row] of this.exactOutcomes) {
      if (!row.unresolved || now - row.at <= 4000) {continue;}
      const [shooterId = '', victimId = '', shot] = key.split('|');
      const fulfilled = row.verdict === 2
        ? this.exactLedgerPaid('exactSplashPaidAt', shooterId, victimId, shot)
        : this.exactLedgerPaid('exactDirectPaidAt', shooterId, victimId, shot);
      if (fulfilled) {
        // Payment landed after the copy that manufactured the row -
        // a strict in-time hit retires the claim client-side, so no
        // later copy ever arrives to clear it. Fulfilled evidence,
        // never a conviction.
        this.room.health?.set('shot.exactTerminalFulfilled', (this.room.health.get('shot.exactTerminalFulfilled') ?? 0) + 1);
        this.exactOutcomes.delete(key);
        continue;
      }
      this.room.health?.set('shot.exactUnresolvedTerminal', (this.room.health.get('shot.exactUnresolvedTerminal') ?? 0) + 1);
      this.exactOutcomes.delete(key);
      this.exactTerminalForensics(key, now, row.verdict, row);
    }
    // Outlive the full proof chain: retransmission window (~2.5s) plus
    // the terminal outcome window (4s) plus margin - a spawn row that
    // dies before the terminal forensic reads it manufactures the very
    // "never spawned" misclassification it exists to disprove.
    this.pruneLedgerRows(this.shotSpawns, now);
    this.pruneLedgerRows(this.deathFates, now);
  }

  /** Death fate per pull: what the shell actually hit in server truth.
   *  The terminal forensic reads it to split cross-victim divergence
   *  (hit someone else) from reconstruction voids (terrain/fizzle). */
  private readonly deathFates = new Map<string, { at: number; hit: string | null; planted: boolean; fizzle: boolean }>();

  private noteFate(proj: LiveProj, hit: string | null | undefined, planted: boolean, fizzle: boolean): void {
    this.deathFates.set(proj.pull, { at: wallNow(), hit: hit ?? null, planted, fizzle });
  }

  private pruneLedgerRows(map: Map<string, { at: number }>, now: number): void {
    for (const [pull, row] of map) {
      if (now - row.at > 8000) {map.delete(pull);}
    }
  }

  private exactFateSummary(shot: string | undefined): Record<string, unknown> | null {
    if (shot === undefined) {return null;}
    return this.deathFates.get(shot) ?? null;
  }

  /** Terminal unresolved is the proof-class hitreg tail: exact painted
   *  evidence arrived, nothing ever paid it, and the retransmission
   *  window is over. Log everything needed to convict the class -
   *  victim state, team admission, whether the shell's corpse still
   *  sits in the graveyard, and which payment ledgers fired. */
  private exactTerminalForensics(key: string, now: number, verdict = 0, row?: { liveCand?: number; corpseCand?: number }): void {
    const [shooterId = '', victimId = '', shot] = key.split('|');
    const victim = this.room.players.getPlayer(victimId);
    const shooter = this.room.players.getPlayer(shooterId);
    const corpse = this.graveyard.find((c): boolean => c.proj.pull === shot && c.proj.ownerId === shooterId);
    logger.warn('exact paint terminal-unresolved', {
      shooter: shooterId, victim: victimId, shot, verdict: exactVerdictName(verdict),
      victimDead: victim?.isDead, victimGone: victim == null,
      teamVictim: victim?.team, teamShooter: shooter?.team,
      corpse: corpse === undefined ? null : this.exactCorpseSummary(corpse, now),
      spawn: this.exactSpawnSummary(shot, now),
      graveN: this.graveyard.length,
      splashPaid: this.exactLedgerPaid('exactSplashPaidAt', shooterId, victimId, shot),
      directPaid: this.exactLedgerPaid('exactDirectPaidAt', shooterId, victimId, shot),
      topup: shot === undefined ? null : topupGateDetail.get(shot) ?? null,
      liveCandAtFail: row?.liveCand ?? -1, corpseCandAtFail: row?.corpseCand ?? -1,
      fate: this.exactFateSummary(shot),
    });
    if (shot !== undefined) {topupGateDetail.delete(shot);}
  }

  private noteSpawn(shotId: string | undefined, wt: number): void {
    if (shotId !== undefined) {this.shotSpawns.set(shotId, { at: wallNow(), wt });}
  }

  /** Spawn-ledger lookup for terminal forensics: null means authority
   *  never spawned the named shell - the painted hit was a causal split
   *  (refused or lost fire), not a geometry miss. */
  private exactSpawnSummary(shot: string | undefined, now: number): Record<string, unknown> | null {
    if (shot === undefined) {return null;}
    const row = this.shotSpawns.get(shot);
    return row === undefined ? null : { wt: row.wt, ageMs: now - row.at };
  }

  /** Ledger membership for terminal forensics: did this exact shot's
   *  payment land in the direct or splash ledger before going terminal. */
  private exactLedgerPaid(kind: 'exactSplashPaidAt' | 'exactDirectPaidAt', shooterId: string, victimId: string, shot: string | undefined): boolean {
    if (shot === undefined) {return false;}
    const combat = this.room.messages?.combat as unknown as Record<string, unknown> | undefined;
    const fn = combat?.[kind] as ((a: string, b: string, c: string) => number | undefined) | undefined;
    return fn?.call(combat, shooterId, victimId, shot) !== undefined;
  }

  private exactCorpseSummary(corpse: GraveyardCorpse, now: number): Record<string, unknown> {
    return {
      wt: corpse.proj.weaponType, ageMs: now - corpse.diedAt,
      splash: (corpse.proj.stats.aoeRadius ?? 0) > 0,
      stuck: corpse.proj.stuck != null,
      fuseOnly: corpse.proj.stats.fuseOnly === true,
    };
  }

  private exactOutcomeTick(dt: number): void {
    this.exactOutcomeAcc += dt;
    if (this.exactOutcomeAcc < 1) {return;}
    this.exactOutcomeAcc = 0;
    this.exactPruneOutcomes();
  }

  private exactUnresolved(shooterId: string, victimId: string, namedShot: string | undefined, verdict = 0): void {
    const key = this.exactKey(shooterId, victimId, namedShot);
    if (key === undefined) {return;}
    // The bump rides the FIRST classification only: evidence retransmits
    //  in copies for seconds, and each copy re-runs this sweep - counting
    //  per arrival inflated the counter 3-5x over the number of distinct
    //  painted hits it measures, which made quick census reads noise.
    if (!this.exactOutcomes.has(key)) {
      // Shell-side conviction key, captured at FIRST failure - the terminal
      // forensic 4s later reads corpses/shells long gone. liveCand zero means
      // authority's reconstruction never had the shell near the victim at
      // evidence time (birth divergence / never spawned); nonzero means the
      // shell WAS there and still refused - the gate chain is the suspect.
      let liveCand = 0;
      for (const proj of this.projs.values()) {
        if (proj.ownerId !== shooterId && shooterId !== '') {continue;}
        if (namedShot !== undefined && proj.pull !== namedShot) {continue;}
        if (!proj.stuck) {liveCand += 1;}
      }
      let corpseCand = 0;
      for (const c of this.graveyard) {
        if (namedShot !== undefined && c.proj.pull !== namedShot) {continue;}
        if (c.proj.ownerId === shooterId) {corpseCand += 1;}
      }
      this.exactOutcomes.set(key, { at: wallNow(), unresolved: true, verdict, liveCand, corpseCand });
      this.exactBump(namedShot, 'shot.exactUnresolved');
    }
  }

  private exactResolved(shooterId: string, victimId: string, namedShot: string | undefined): void {
    const key = this.exactKey(shooterId, victimId, namedShot);
    if (key === undefined) {return;}
    if (this.exactOutcomes.get(key)?.unresolved === true) {
      this.room.health?.set('shot.exactUnresolvedRecovered', (this.room.health.get('shot.exactUnresolvedRecovered') ?? 0) + 1);
    }
    this.exactOutcomes.delete(key);
  }

  private exactAlreadyPaid(shooterId: string, victimId: string, namedShot: string | undefined, splashEvidence = false): boolean {
    if (namedShot === undefined) {return false;}
    // Splash evidence is fulfilled by the blast's own splash payment, not
    // the direct ledger - checking only exactDirectPaid stranded every
    // correctly-paid splash hit into the unresolved census.
    if (splashEvidence) {
      const combat = this.room.messages?.combat as { exactSplashPaidAt?: (shooter: string, victim: string, shot: string) => number | undefined } | undefined;
      if (combat?.exactSplashPaidAt?.(shooterId, victimId, namedShot) === undefined) {return false;}
      this.exactBump(namedShot, 'shot.exactSplashAlreadyPaid');
      this.exactResolved(shooterId, victimId, namedShot);
      return true;
    }
    if (this.room.messages?.combat?.exactDirectPaidAt(shooterId, victimId, namedShot) === undefined) {return false;}
    this.exactBump(namedShot, 'shot.exactAlreadyPaid');
    this.exactResolved(shooterId, victimId, namedShot);
    return true;
  }

  private exactBump(namedShot: string | undefined, key: string): void {
    if (namedShot === undefined) {return;}
    this.room.health?.set(key, (this.room.health.get(key) ?? 0) + 1);
  }

  /** Victim/team admission for exact evidence: dead or missing victims
   *  and friendly-fire gates end the sweep before any shell test. */
  private exactVictimGate(shooterId: string, victimId: string, namedShot: string | undefined): PlayerState | undefined {
    const victim = this.room.players.getPlayer(victimId);
    if (victim === undefined || victim === null || victim.isDead) {
      this.exactBump(namedShot, 'shot.exactSweepVictimGate');
      return undefined;
    }
    const shooter = this.room.players.getPlayer(shooterId);
    if (!CONFIG.friendlyFire && victim.team !== undefined && shooter?.team === victim.team) {
      this.exactBump(namedShot, 'shot.exactSweepTeamGate');
      return undefined;
    }
    return victim;
  }

  ghostLateSweep(shooterId: string, victimId: string, pt: Vec3): void {
    const namedShot = (pt as { shot?: string }).shot;
    const splashEvidence = (pt as { d?: number }).d === 2;
    this.exactBump(namedShot, 'shot.exactSweepReport');
    if (this.exactAlreadyPaid(shooterId, victimId, namedShot, splashEvidence)) {return;}
    const victim = this.exactVictimGate(shooterId, victimId, namedShot);
    if (victim === undefined) {return;}
    // Per-shell attribution: a report naming its shell tests THAT shell
    // alone - one forged or stale spot can no longer cash in whichever
    // live shell happens to thread the slack, and multi-shell flights
    // stop cross-paying (a bolt in the air never absorbs the disc's hit).
    // Exact-only shells cannot use an unlabeled report at all. Skip them
    // before the per-shell/corpse loops: at Chaingun rates the old inner
    // refusal turned one crosshair frame into dozens of pointless tests
    // and multiplied the health counter into unusable noise.
    let evidenceWithheld = false;
    const unusableEvidence = (proj: LiveProj): boolean => {
      if (namedShot !== undefined || proj.paintedOnly !== true) {return false;}
      evidenceWithheld = true;
      return true;
    };
    // Splash verdict evidence never proves body contact: the corpse lane
    // re-adjudicates its blast envelope. Testing the live shell's contact
    // geometry here could overpay a splash paint as a direct hit.
    if (!splashEvidence && this.ghostLiveSweep(shooterId, victimId, victim, pt, namedShot, unusableEvidence)) {this.exactResolved(shooterId, victimId, namedShot); return;}
    if (evidenceWithheld) {this.room.health?.set('shot.unlabeledEvidenceWithheld', (this.room.health?.get('shot.unlabeledEvidenceWithheld') ?? 0) + 1);}
    if (this.corpsePay(shooterId, victimId, victim, pt, namedShot, unusableEvidence)) {this.exactResolved(shooterId, victimId, namedShot); return;}
    this.exactLateOutcome(shooterId, victimId, victim, pt, namedShot);
  }

  private exactLateOutcome(shooterId: string, victimId: string, victim: PlayerState, pt: Vec3, namedShot: string | undefined): void {
    // A strict direct payment can consume the shell before the proof
    // arrives. That evidence is already fulfilled; counting it as a
    // missing shell would manufacture a false hitreg tail.
    if (this.exactAlreadyPaid(shooterId, victimId, namedShot, (pt as { d?: number }).d === 2)) {return;}
    // No live shell threaded it - the common case at real ping is the
    // shell already popped as splash before the report landed. The blast
    // ledger carries that payment; a direct-bit report upgrades the tier
    // retroactively instead of stranding the partial.
    if (ghostTopUpTry(this, shooterId, victimId, victim, pt, namedShot)) {
      this.exactBump(namedShot, 'shot.exactTopUp');
      this.exactResolved(shooterId, victimId, namedShot);
    } else if (this.corpseSplashPaid(shooterId, victimId, namedShot, wallNow(), 4000)) {
      // Splash-covered shortfall: the blast already paid this pull and only
      // the direct-upgrade diff stranded (victim died of the splash, or the
      // chord gate refused the marginal tier bump). Zero-payment evidence is
      // the WYSIWYG conviction class; a partial shortfall is a degradation
      // of magnitude, not a painted hit that never landed - mixing them
      // dilutes the proof signal with moots.
      this.exactBump(namedShot, 'shot.exactSplashCovered');
    } else {
      // Rewind-floored evidence is neither conviction nor exoneration:
      //  the victim's journal does not reach the paint epoch (died+respawned
      //  inside the window, or the copy outlived the journal), so the server
      //  cannot know whether its track diverged or the world moved on. The
      //  drawnSpot arithmetic in that state is spawn-anchor noise (the 700m
      //  phantom class) - counting it unresolved manufactures false proof.
      const detail = namedShot === undefined ? undefined : topupGateDetail.get(namedShot);
      if (detail?.floor === true) {
        this.exactBump(namedShot, 'shot.exactUnverifiable');
      } else {
        this.exactUnresolved(shooterId, victimId, namedShot, (pt as { d?: number }).d ?? 0);
      }
    }
  }

  private corpseCandidate(c: GraveyardCorpse, shooterId: string, victimId: string, namedShot: string | undefined, unusableEvidence?: (proj: LiveProj) => boolean): boolean {
    if (c.proj.ownerId !== shooterId) {return false;}
    if (namedShot !== undefined && c.proj.pull !== namedShot) {return false;}
    if (c.paid?.has(victimId)) {return false;}
    if (unusableEvidence?.(c.proj) === true) {return false;}
    // Splash-capable corpses are exact-evidence-only: an unlabeled
    // crosshair report cannot prove which of several already-popped
    // shells the screen showed connecting.
    return (c.proj.stats.aoeRadius ?? 0) === 0 || namedShot !== undefined;
  }

  /** A splash payment for this same pull is not unpaid evidence: the
   *  top-up ledger owns its upgrade. Paying full corpse direct too would
   *  count splash once and direct once for one painted contact. */
  private corpseSplashPaid(shooterId: string, victimId: string, namedShot: string | undefined, nowW: number, windowMs = 1000): boolean {
    const combat = this.room.messages?.combat as { exactSplashPaidAt?: (shooter: string, victim: string, shot: string) => number | undefined; payLedger?: { shooterId: string; victimId: string; shot?: string; at: number }[] } | undefined;
    if (namedShot !== undefined && combat?.exactSplashPaidAt?.(shooterId, victimId, namedShot) !== undefined) {return true;}
    return combat?.payLedger?.some((e): boolean =>
      e.shooterId === shooterId && e.victimId === victimId
      && (namedShot === undefined || e.shot === namedShot)
      && nowW - e.at <= windowMs) === true;
  }

  private corpseSplashRescue(c: GraveyardCorpse, victimId: string, pt: Vec3, namedShot: string | undefined): boolean {
    if (namedShot === undefined || (pt as { d?: number }).d !== 2 || c.proj.blast === undefined) {return false;}
    const b = c.proj.blast;
    const combat = this.room.messages?.combat as { retroSplashVictim?: (ownerId: string, victimId: string, blast: { pos: Vec3; weaponType: number; attribWeaponType?: number; radiusScale: number; dmgScale?: number; shotId?: string; air?: number; vel?: Vec3; stuckVictim?: string }) => boolean } | undefined;
    const paid = combat?.retroSplashVictim?.(c.proj.ownerId, victimId, { pos: b.at, weaponType: b.weaponType, attribWeaponType: b.attribWeaponType, radiusScale: b.radiusScale, dmgScale: b.dmgScale, shotId: c.proj.pull, air: b.air, vel: b.vel, stuckVictim: b.stuckVictim }) === true;
    if (paid) {this.exactBump(namedShot, 'shot.exactSplashRescue');}
    return paid;
  }

  /** Corpses: the shell that already popped on terrain inside the
   *  report's transit window - exactly the hits the live loop can't see.
   *  `paid` is a per-victim set rather than consuming the corpse because
   *  pierce shells thread several. */
  private corpsePay(shooterId: string, victimId: string, victim: PlayerState, pt: Vec3, namedShot: string | undefined, unusableEvidence?: (proj: LiveProj) => boolean): boolean {
    const nowW = wallNow();
    while (this.graveyard.length > 0 && nowW - this.graveyard[0]!.diedAt > PAINT_CORPSE_MS) {this.graveyard.shift();}
    for (const c of this.graveyard) {
      if (!this.corpseCandidate(c, shooterId, victimId, namedShot, unusableEvidence)) {continue;}
      this.exactBump(namedShot, 'shot.exactCorpseCandidate');
      if (this.corpseSplashPaid(shooterId, victimId, namedShot, nowW)) {continue;}
      if (namedShot !== undefined && (pt as { d?: number }).d === 2) {
        // Exact absence of the direct bit means the screen painted splash,
        // not body contact. Paying the direct line here would over-credit
        // the hit the shooter saw; the corpse's terminal blast re-pays only
        // the splash envelope, with no bystander replay.
        if (this.corpseSplashRescue(c, victimId, pt, namedShot)) {
          (c.paid ??= new Set()).add(victimId);
          return true;
        }
        continue;
      }
      if (ghostLateTry(this, c.proj, victimId, victim, pt)) {
        (c.paid ??= new Set()).add(victimId);
        return true;
      }
    }
    return false;
  }

  /** Fire the shell's hitscan beam along its velocity line. */
  private dischargeRay(proj: LiveProj, range: number): void {
    dischargeRay(this, proj, range);
  }

  /** Glue a contact-frozen bomb at `at` - on a player it rides them
   *  (`off` in body space), anywhere else it sits until the fuse.
   *  `epochPos` is the victim's position AT THE CONTACT EPOCH when the
   *  sweep rewound them (paint-epoch retro lanes test a victim seconds-
   *  of-skiing behind live truth): without it `off` embeds the rewind
   *  delta and the charge rides meters behind the body it stuck to. */
  attach(proj: LiveProj, at: Vec3, playerId?: string, epochPos?: Vec3): void {
    // Live-play census: victim-vs-world stick registration per weapon.
    // The hornet merge can only group victim sticks - if attachV stays
    // zero in live play while the harness proves the path, the divergence
    // is upstream in the contact sweep, not the merge.
    if (proj.weaponType === 49) {
      const key = playerId ? 'wt49.attachV' : 'wt49.attachW';
      this.room.health?.set(key, (this.room.health?.get(key) ?? 0) + 1);
    }
    // The fuse clock starts at ATTACH, not birth - a lobbed bomb midair
    // is inert by design (same contract the client replica reads), so
    // expiry measures age past this stamp, not raw age. Without it the
    // server cooked every sticky off early by its flight time - the
    // wt18 epoch-divergence class: replicas outliving server shells.
    if (playerId) {
      const t = this.room.players.getPlayer(playerId);
      const ep = epochPos ?? t?.position;
      proj.stuck = { playerId, atAge: proj.p.age, off: ep ? { x: at.x - ep.x, y: at.y - ep.y, z: at.z - ep.z } : { x: 0, y: 0, z: 0 } };
    } else {
      proj.stuck = { atAge: proj.p.age, off: { x: 0, y: 0, z: 0 } };
    }
    proj.p.pos.x = at.x; proj.p.pos.y = at.y; proj.p.pos.z = at.z;
    proj.p.vel.x = 0; proj.p.vel.y = 0; proj.p.vel.z = 0;
    // The stick contact is terminal, not the death - without clearing
    // the stamp, the fuse-death edge ages the shell at its stick moment
    // (~0.1-0.3s) instead of its pop (~attach+3s) and every replica
    // reads a garbage epoch: the wt18 traj-epoch class.
    proj.contactAge = undefined;
    proj.contactT = undefined;
    proj.contactBackMs = undefined;
    // Victim-riding sticks must reach the wire: the ride is terminal and
    // the victim keeps moving, so a replica that missed the contact (or
    // glued at its own stale-capsule point) diverges without bound until
    // the fuse pop - the wt18 90m+ traj-outlier class. Terrain lodges ride
    // the same edge with position instead: wire-driven replicas never
    // self-bounce, so without it a lodged cannonball's replica flies on
    // ballistically until the fuse pop. carrying the stick inside the
    // spawn edge for in-window glues is the upgrade if the pending-stash
    // on the client ever shows in the census.
    this.room.broadcast(eventPayload(WORLD_MODEL.projectile!, 'projStick', 'projectileId', proj.id, {
      playerId: playerId ?? null, off: proj.stuck!.off,
      position: { x: at.x, y: at.y, z: at.z },
    }) as ServerMessage);
  }

  /** Combo catch - a same-owner airborne belt sticky inside the swept
   *  segment glues dead-center onto this shell (Painkiller stake+nade).
   *  The edge tells replicas to parent the same pair, so every client
   *  rides the same combined trail. */
  private catchRiders(host: LiveProj, from: Vec3): void {
    const hx = host.p.pos.x - from.x, hy = host.p.pos.y - from.y, hz = host.p.pos.z - from.z;
    const len2 = hx * hx + hy * hy + hz * hz;
    const r2 = RIDE_CATCH_R * RIDE_CATCH_R;
    for (const r of this.projs.values()) {
      if (r === host || !r.stats.rides || r.stuck || r.rides || r.ownerId !== host.ownerId) {continue;}
      const ax = r.p.pos.x - from.x, ay = r.p.pos.y - from.y, az = r.p.pos.z - from.z;
      const t = len2 > 0 ? Math.max(0, Math.min(1, (ax * hx + ay * hy + az * hz) / len2)) : 0;
      const dx = ax - hx * t, dy = ay - hy * t, dz = az - hz * t;
      if (dx * dx + dy * dy + dz * dz <= r2) {
        r.rides = host.id;
        r.p.pos.x = host.p.pos.x; r.p.pos.y = host.p.pos.y; r.p.pos.z = host.p.pos.z;
        r.p.vel.x = 0; r.p.vel.y = 0; r.p.vel.z = 0;
        this.room.broadcast(eventPayload(WORLD_MODEL.projectile!, 'projRide', 'projectileId', r.id, { host: host.id }) as ServerMessage);
      }
    }
  }

  /** Chambered/direct ramp scale for the terminal shell age. */
  private directFly(proj: LiveProj, rampAge: number | undefined): number {
    const owner = this.room.players.getPlayer(proj.ownerId);
    return flyRampMult(mergeChamber(perkMods(owner?.perk, owner?.perk2), proj.stats), rampAge, proj.stats.fireInterval ?? 0.5, proj.stats.burst) * proj.directBonus;
  }

  /** Blast center ownership: merge absorb first, victim-riding charge
   *  second, plain contact point last. */
  private blastCenter(proj: LiveProj, at: Vec3, merge: { at?: Vec3 } | undefined): { blastAt: Vec3; stuckVictim?: PlayerState } {
    const stuckVictim = proj.stuck?.playerId === undefined ? undefined : this.room.players.getPlayer(proj.stuck.playerId);
    const stuckAt = stuckVictim ? { x: stuckVictim.position.x, y: stuckVictim.position.y, z: stuckVictim.position.z } : undefined;
    return { blastAt: merge?.at ?? stuckAt ?? at, stuckVictim };
  }

  /** Emit the player-facing blast and return the payload weapon row a
   *  tipped shell substituted for its host. */
  private emitServerBlast(proj: LiveProj, blastAt: Vec3, directHitId: string | null, radiusScale: number, dmgScale: number | undefined, stuckVictim: PlayerState | undefined): number | undefined {
    const tipWt = proj.variant === PROJVAR_TIPPED ? tipSourceWeapon(proj.weaponType) : undefined;
    const blastWt = tipWt ?? proj.weaponType;
    const contactAge = proj.contactAge ?? proj.p.age;
    const vel = { x: proj.p.vel.x, y: proj.p.vel.y, z: proj.p.vel.z };
    proj.blast = { at: Object.assign({}, blastAt), weaponType: blastWt, attribWeaponType: tipWt === undefined ? undefined : proj.weaponType, radiusScale, dmgScale, air: contactAge, vel, stuckVictim: stuckVictim?.id };
    this.room.messages.serverBlast(proj.ownerId, blastAt, blastWt, directHitId, { shotId: proj.pull, air: contactAge, radiusScale, vel, dmgScale, staticBlast: proj.stuck !== undefined, stuckVictim: stuckVictim?.id, attribWeaponType: proj.blast.attribWeaponType });
    return tipWt;
  }

  detonate(proj: LiveProj, at: Vec3, hit: { directHitId?: string | null; ballId?: number; bodyDirect?: boolean; crawlerId?: number; gd?: number } = {}): void {
    const { directHitId = null, ballId, bodyDirect, crawlerId } = hit;
    // Riders pop where the host died - collect before deleting, their
    // own detonate() mutates the same map.
    this.riderPop(proj, at);
    this.projs.delete(proj.id);
    // Contact-damage corpse: splash shells already paid their neighborhood,
    // but their victim may still owe the direct line when the exact paint
    // report arrives after death. Corpses never redetonate; payment uses the
    // direct-only path in corpseDirectPay so the original blast is not applied
    // twice. A death that already direct-hit someone is resolved, not a corpse.
    if (proj.stats.fuseOnly !== true && proj.stats.stick !== true && proj.stats.directDamage > 0 && directHitId == null) {this.graveyardCorpse(proj);}
    this.noteFate(proj, directHitId, false, false);
    // `at` rides the edge: a replica's replay drifts past the real
    // contact by ~a transit of flight; exploding AT the wire point keeps
    // every predicted blast centered where the authority put it.
    // hit = body contact in server-truth space - the replica's stale
    // capsules put its own contact ~render-lag behind, so trajDiv on
    // these measures target lag, not arc error. contactAge: the sweep
    // found `at` mid-step - post-step p.age would tell replicas the
    // contact is ~a tick of flight further along than it is.
    this.edgeGone(proj, at, proj.contactAge ?? proj.p.age, false, false,
      directHitId != null || ballId !== undefined || crawlerId !== undefined);
    // Skillshot ramp: sim shells carry their real flight age AT the
    // swept contact - a post-step age would overpay fast shells by up to
    // a tick. Wake contacts still pay flat directDamage; only body hits
    // earn it.
    const contactAge = proj.contactAge ?? proj.p.age;
    const rampAge = bodyDirect ? contactAge : undefined;
    // Chambered fly ramp on direct lines - player hits pay it inside
    // botAttack; creature hits multiply here off the owner's perk.
    const fly = this.directFly(proj, rampAge);

    if (directHitId) {this.payDirectHit(proj, directHitId, hit, rampAge);}
    this.preyHit(proj, rampAge, fly, ballId, crawlerId);
    this.room.pushNoise(at); // a blast is louder than the muzzle that launched it
    // Rope dart: contact IS the payload - a body connect yanks the victim,
    // static world yanks the owner, creatures/expiry are a snapped line.
    if (proj.weaponType === WeaponType.Hook) {
      this.hookPayload(proj, at, directHitId, ballId !== undefined || crawlerId !== undefined);
      return;
    }
    this.resolveBlast(proj, at, hit);
  }

  /** The blast-half of a shell death: center resolution (merge absorb,
   *  victim-live re-centering, plain contact point), the serverBlast
   *  adjudication, and the swarm splashes + sticky chain that ride the
   *  same center. */
  private resolveBlast(proj: LiveProj, at: Vec3, hit: { directHitId?: string | null; ballId?: number; bodyDirect?: boolean; crawlerId?: number }): void {
    const { directHitId = null, ballId, bodyDirect, crawlerId } = hit;
    // Direct-body hits bloom the blast radius 1.5× (Bolt/Disc contract,
    // shared/weapons.ts) - replicas predict the grown envelope for
    // splash/shove/knock, so the server must pay it or every entity in
    // the annulus reads as a prediction miss (kb-echo + nugrest snaps).
    const radiusScale = bodyDirect ? directHitAoeBonus(proj.weaponType) : 1;
    const merge = victimMergeAbsorb(this, proj);
    const dmgScale = merge?.dmgScale;
    // A victim-riding charge blasts AT the victim, not its own position:
    // the stuck offset is a contact-epoch approximation (rewind/ghost
    // witnesses disagree with live truth by victim-speed x rewind-depth),
    // and a shaped charge glued to a body physically goes off on that
    // body. The merge path already centers victim-live for the same
    // reason - solo pops were the trailing-fringe-damage class.
    const { blastAt, stuckVictim } = this.blastCenter(proj, at, merge);
    const tipWt = this.emitServerBlast(proj, blastAt, directHitId ?? null, radiusScale, dmgScale, stuckVictim);
    spawnClusterRain(this, proj, blastAt);
    const splashStats = tipWt === undefined ? proj.stats : getWeaponStats(tipWt);
    if ((splashStats?.aoeRadius ?? 0) > 0) {
      const br = splashStats!.aoeRadius * radiusScale;
      this.room.ballSim?.splashDamage(proj.ownerId, blastAt, br, splashStats!.aoeDamage, ballId);
      this.room.creatureSim?.splashDamage(proj.ownerId, blastAt, br, splashStats!.aoeDamage, crawlerId);
    }
    stickyChain(this, proj, blastAt);
  }

  /** Riders pop where the host died - collect before deleting, their
   *  own detonate() mutates the same map. */
  private riderPop(proj: LiveProj, at: Vec3): void {
    for (const r of [...this.projs.values()].filter((s): boolean => s.rides === proj.id)) {
      this.detonate(r, at);
    }
  }

  /** Contact-damage corpse: keep the dead shell adjudicable for exact
   *  paint evidence still in transit. */
  private graveyardCorpse(proj: LiveProj): void {
    const diedAt = wallNow();
    proj.diedAt = diedAt;
    this.room.health?.set('shot.corpseStore', (this.room.health?.get('shot.corpseStore') ?? 0) + 1);
    this.graveyard.push({ proj, diedAt });
    if (this.graveyard.length > 256) {this.graveyard.shift();}
  }

  /** Late corpse proof pays only the victim's direct line. The corpse's
   *  original terrain/world blast already resolved once; redetonating it
   *  would double splash every bystander. */
  corpseDirectPay(proj: LiveProj, victimId: string, bodyDirect: boolean | undefined, gd: number | undefined): void {
    const rampAge = bodyDirect ? proj.contactAge ?? proj.p.age : undefined;
    this.room.health?.set('shot.corpseDirectPay', (this.room.health?.get('shot.corpseDirectPay') ?? 0) + 1);
    this.payDirectHit(proj, victimId, { bodyDirect, gd }, rampAge);
  }

  /** Direct-hit victim payment + the lane decomposition ledger: body
   *  hits earn the ramp (rampAge defined), wake contacts pay the flat
   *  line. Paired with shot.aoePay this splits every victim payment
   *  into its lane - the flat-140 mystery measured instead of theorized. */
  private payDirectHit(proj: LiveProj, directHitId: string, hit: { bodyDirect?: boolean; gd?: number }, rampAge: number | undefined): void {
    this.room.messages.botAttack(proj.ownerId, directHitId, proj.weaponType, rampAge, { shotId: proj.pull, gd: hit.gd, dmgScale: proj.dmgMult });
    const hh = this.room.health;
    const ownerBot = this.room.players.getPlayer(proj.ownerId)?.isBot === true;
    if (hh && !ownerBot) {hh.set(hit.bodyDirect ? 'shot.payBody' : 'shot.payWake', (hh.get(hit.bodyDirect ? 'shot.payBody' : 'shot.payWake') ?? 0) + 1);}
  }

  /** A shell that lands on a creature deals its direct line, then the
   *  blast splashes the rest of the swarm - same outcome a player-caused
   *  hit + aoeShot pair produces, minus the claims. */
  private preyHit(proj: LiveProj, rampAge: number | undefined, fly: number, ballId: number | undefined, crawlerId: number | undefined): void {
    const dmg = (roomDirectDamage(proj.weaponType, this.room.mods?.instagib === true, rampAge, this.room.mods?.igun === true) || proj.stats.aoeDamage) * fly;
    if (ballId !== undefined) {
      const killed = this.room.ballSim?.handleHit(proj.ownerId, ballId, dmg).killed ?? false;
      weaponStats.record(this.room.mode, `w${proj.weaponType}:prey`, dmg, killed, proj.ownerId.startsWith('BOT-'));
    }
    if (crawlerId !== undefined) {
      const killed = this.room.creatureSim?.handleHit(proj.ownerId, crawlerId, dmg).killed ?? false;
      weaponStats.record(this.room.mode, `w${proj.weaponType}:prey`, dmg, killed, proj.ownerId.startsWith('BOT-'));
    }
  }

  /** Hook pop: a body connect yanks the victim, anything else yanks the
   *  owner - but only while the line was still live AND the anchor is a
   *  real contact. Fuse expiry is a snapped line, and the FLOOR_Y kill
   *  plane is a lost dart: anchoring 200m under the world yanks the
   *  shooter down at the void, not at anything they aimed at. */
  private hookPayload(proj: LiveProj, at: Vec3, directHitId?: string | null, preyContact = false): void {
    // Creature contacts are a snapped line, not an anchor: a ball lunging
    // through the air IS empty sky to the eye - the dart pops mid-air and
    // the owner reels toward nothing they can see (the 'hook pulls on air'
    // class). Only static world anchors (terrain/structure) reel the owner;
    // player bodies reel the victim. Physics agrees: a 20kg critter cannot
    // anchor a line that drags an armored body.
    if (preyContact) {return;}
    if (directHitId != null || (proj.p.age < proj.ttl && at.y > FLOOR_Y + 1)) {
      this.room.messages.grapple(proj.ownerId, at, directHitId ?? null);
    }
  }



  /** Sticky chain: a blast cooks every sibling bomb in its radius - the
   *  client already rips the chain visually; aging siblings to fuse lets
   *  the same cascade happen server-side so blasts land when shown.
   *  Age to sib.ttl (not maxLifetime): jitteredTtl may roll past
   *  maxLifetime, and cooking to the base fuse would leave those stuck. */
  /** Pierce contact (stats.pierce): pay the direct line to ONE body
   *  WITHOUT the blast/death edges - the skewer keeps flying until
   *  terrain, a wall, or a dome takes it. Same damage math detonate
   *  uses for its direct lines, minus the blast. */
  piercePay(proj: LiveProj, playerId?: string, ballId?: number, crawlerId?: number): void {
    const rampAge = proj.p.age;
    const fly = flyRampMult(mergeChamber(perkModsReadonly(this.room.players.getPlayer(proj.ownerId)?.perk, this.room.players.getPlayer(proj.ownerId)?.perk2), proj.stats), rampAge, proj.stats.fireInterval ?? 0.5, proj.stats.burst) * proj.directBonus;
    if (playerId) {this.room.messages.botAttack(proj.ownerId, playerId, proj.weaponType, rampAge, { shotId: proj.pull }); return;}
    const dmg = (roomDirectDamage(proj.weaponType, this.room.mods?.instagib === true, rampAge, this.room.mods?.igun === true) || proj.stats.aoeDamage) * fly;
    if (ballId !== undefined) {
      const killed = this.room.ballSim?.handleHit(proj.ownerId, ballId, dmg).killed ?? false;
      weaponStats.record(this.room.mode, `w${proj.weaponType}:prey`, dmg, killed, proj.ownerId.startsWith('BOT-'));
    } else if (crawlerId !== undefined) {
      const killed = this.room.creatureSim?.handleHit(proj.ownerId, crawlerId, dmg).killed ?? false;
      weaponStats.record(this.room.mode, `w${proj.weaponType}:prey`, dmg, killed, proj.ownerId.startsWith('BOT-'));
    }
  }

  /** Per-tick XZ shell grid - incomingNear ran once per think was
   *  O(projs × thinks); cells prune XZ, the 3D checks below stay exact.
   *  Indices sort back to map order so results are identical to the
   *  flat scan, insertion order included. */
  private shellGrid: { seq: number; cells: Map<number, number[]>; list: LiveProj[] } | null = null;
  // Reused result scratches - shellsNear feeds only incomingNear, which
  // consumes it synchronously per bot think before the next call.
  private readonly shellIdx: number[] = [];
  private readonly shellOut: LiveProj[] = [];
  private shellsNear(pos: Vec3, radius: number): LiveProj[] {
    const seq = this.room.tickSeq;
    if (this.shellGrid?.seq !== seq) {
      const CELL = 16, BIAS = 2048;
      const cells = new Map<number, number[]>();
      const list = [...this.projs.values()];
      for (let i = 0; i < list.length; i += 1) {
        const p = list[i]!.p.pos;
        const k = ((Math.floor(p.x / CELL) + BIAS) << 16) | (Math.floor(p.z / CELL) + BIAS);
        const cell = cells.get(k);
        if (cell) {cell.push(i);} else {cells.set(k, [i]);}
      }
      this.shellGrid = { seq, cells, list };
    }
    const { cells, list } = this.shellGrid;
    const CELL = 16, BIAS = 2048;
    const idx = this.shellIdx;
    idx.length = 0;
    const x0 = Math.floor((pos.x - radius) / CELL), x1 = Math.floor((pos.x + radius) / CELL);
    const z0 = Math.floor((pos.z - radius) / CELL), z1 = Math.floor((pos.z + radius) / CELL);
    for (let cx = x0; cx <= x1; cx += 1) {for (let cz = z0; cz <= z1; cz += 1) {
      const cell = cells.get(((cx + BIAS) << 16) | (cz + BIAS));
      if (cell) {for (const i of cell) {idx.push(i);}}
    }}
    idx.sort((a, b): number => a - b);
    const out = this.shellOut;
    out.length = 0;
    for (const i of idx) {out.push(list[i]!);}
    return out;
  }

  /** Shells inside `radius` that are closing on `pos` - feeds bot threat
   *  sense so brains can sidestep incoming fire like a human reading a
   *  rocket's approach. A shell flying away is no threat regardless of
   *  distance. */
  incomingNear(pos: Vec3, radius: number): Vec3[] {
    const out: Vec3[] = [];
    for (const proj of this.shellsNear(pos, radius)) {
      const dx = pos.x - proj.p.pos.x, dy = pos.y - proj.p.pos.y, dz = pos.z - proj.p.pos.z;
      const d = Math.hypot(dx, dy, dz);
      if (d > radius) {continue;}
      const closing = proj.p.vel.x * dx + proj.p.vel.y * dy + proj.p.vel.z * dz;
      // Parked bomb: a bounced/fused AOE shell sitting in range is still a
      // live threat - closing=0 must not make it invisible to the dodge
      // sense (howitzer shell at your feet).
      const parked = proj.stats.aoeRadius > 0
        && proj.p.vel.x * proj.p.vel.x + proj.p.vel.y * proj.p.vel.y + proj.p.vel.z * proj.p.vel.z < 4;
      if (closing <= 0 && !parked) {continue;} // moving away - ignore
      // vel rides along so the dodge sense can anticipate the launch,
      // not just the splash (BotVec + vel duck type).
      out.push(Object.assign({}, proj.p.pos, { vel: proj.p.vel }));
    }
    return out;
  }

  /** Drop an owner's live shells - disconnect/reap cleanup like the
   *  client-side destroy path. */
  clearOwner(ownerId: string): void {
    for (const [id, proj] of this.projs) {
      if (proj.ownerId === ownerId) {
        this.projs.delete(id);
        this.edgeGone(proj, proj.p.pos, proj.p.age);
      }
    }
  }
}
