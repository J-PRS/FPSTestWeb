import type { ClientMessage, ServerMessage, Vec3, ClaimVerdict,PlayerState,HitVerdict } from './types.ts';
import type { PlayerManager } from './PlayerManager.ts';
import { POWERUP } from '../../shared/pickups.ts';
import { MELEE_FLAVORS, isMeleeFlavor } from '../../shared/meleeFlavors.ts';

import { logger } from './logger.ts';
import { classCanFire } from '../../shared/botClasses.ts';
import { chargeFrac, serverSimmed, isInstagibWeapon, BELT_THROW_WEAPONS, beltThrowCost, BELT_MAX, WeaponType, getWeaponStats, REPAIR_RANGE, WEAPON_FIRE_INTERVAL_S, LANCE_RANGE, LANCE_CADENCE_S, HEALBEAM_RANGE, HEALBEAM_PER_TICK, HEALBEAM_ENERGY, HEALBEAM_MIN_TICK_S, HEALBEAM_DETACH, HEALBEAM_HOLD_COS2, PROJVAR_LOADED, PROJVAR_TIPPED, TIP_FLAT_DIRECT, payShotCost, spendAmmo, startReload, magReloadS, reloadOf, jitter01, coneDir, bloomRadius, bloomGrow, IGUN_DIRECT_MULT , isSidearm, AMMO_AUTHORITY_SLACK_S} from '../../shared/weapons.ts';
import { gunGameAllows } from '../../shared/gunGame.ts';
import { waterSubmerged, WATER_KINETIC_TAKEN, WATER_SHOCK_TAKEN, type WaterDome } from '../../shared/deployItems.ts';
import { MELEE_REVEAL_S } from '../../shared/status.ts';
import type { RoomMods } from '../../shared/protocol.ts';
import { idSeed } from '../../shared/weaponTable.ts';
import { finiteVec, encodeShotEv } from '../../shared/wire.ts';
import { dhypot3 } from '../../shared/dmath.ts';
import type { StructureCollider } from '../../shared/ballSim.ts';
import { ColliderIndex } from '../../shared/solidWorld.ts';
import { rewindFrame, claimOrigin, ownerVelOf } from './claimLedger.ts';
import { KillFeed } from './killFeed.ts';
import { RespawnManager } from './respawn.ts';
import { ChargeBank } from './combatCharge.ts';
import { BlastRunner, FORCE_SEND_MS } from './combatBlast.ts';
import { AoeClaims } from './combatAoe.ts';
import type { RoomEventSink } from './roomEvents.ts';
import { HitLedger } from './hitLedger.ts';
import { handleEnvironmentDamage, handleHeal } from './envClaims.ts';
import { healPool } from './healPool.ts';
import { crawlerAttack, botAttack } from './serverAttacks.ts';
import { simNow , simMs} from './simClock.ts';
import type { InfluenceMap } from './influenceMap.ts';
import { weaponStats } from './weaponStats.ts';
import { wallNow , wallMs} from './wallClock.ts';
import { tauntRand } from '../../shared/botRand.ts';
import { lgTickDamage, lgChargeAt, LG_RANGE, LG_CHAIN_DMG_SCALE, LG_POP_CHARGE_MULT } from '../../shared/combat.ts';
import { perkMods, chamberedEligible, blastPairedDirect } from '../../shared/perks.ts';


/** What a beam intent's honest ray struck - the room resolves earliest
 *  contact; CombatHandler pays it. `contact` is the surface point (pop
 *  blasts and relays anchor there). Chain ids ride a second contact
 *  when the fork arcs to another creature. */
export interface BeamContact {
  /** Rewind-ghost gap (rewind pos vs live victim) - same semantics as the
   *  blast path's gd, so the rewind-squeeze evidence covers beams too. */
  gd?: number;
  playerId?: string;
  ballId?: number;
  crawlerId?: number;
  contact: Vec3;
  chainBallId?: number;
  chainCrawlerId?: number;
  chainContact?: Vec3;
  /** Damage multiplier - the terrain-bounce leg pays half. */
  dmgScale?: number;
  /** The beam terminated at this dome's surface - lightning electrifies
   *  the whole volume; other beams just stop there. */
  water?: { x: number; y: number; z: number; r: number };
}

type BroadcastFn = (msg: ServerMessage, excludePlayerId?: string) => void;
type SendToPlayerFn = (playerId: string, msg: ServerMessage) => void;
type ShotMsg = Extract<ClientMessage, { type: 'shotFired' }>;

/** Mirror of client fire.ts's MUZZLE_LEAD: the claim's pos is the
 *  muzzle point (eye + dir*1), so a derived spawn frame applies the
 *  same lead or the server's arc starts behind the painted shell. */
const MUZZLE_LEAD = 1;

/** Paint-capable browsers own the WYSIWYG contract for victim body
 *  contact: strict server geometry must never manufacture a hit the
 *  shooter did not paint, even on an ordinary 40ms uplink. World splash
 *  remains positional, but a victim cannot trigger or take a body hit
 *  merely because the server's diverged arc says so. Legacy clients
 *  without exact paint evidence keep the old strict lane. */
function paintedOnlyBirth(player: PlayerState, msg: ShotMsg): boolean {
  return player.paintEvidence === true && typeof msg.fireAt === 'number';
}

/** Optional room wiring - mirrors the subset of RoomInfo combat needs. */
export interface CombatDeps {
  /** Domain-event sink - kill/hit/fire/botSpoke notifications fan out
   *  to the room's subscribers (scoring, bot senses, influence). */
  emit?: RoomEventSink;
  /** Team-mode rooms block damage between teammates (knockback still
   *  applies - boosting off a teammate's splash is intentional). */
  teams?: boolean;
  /** Server option: set = teammates CAN damage each other - friendly()
   *  returns false even in team rooms. Splash knockback is unaffected. */
  friendlyFire?: boolean;
  /** Rabbit rooms: returns the flag carrier's id (null when the flag is
   *  loose). Presence of the dep IS the mode check - friendly() blocks
   *  damage unless one side of the pair is the rabbit. */
  rabbitCarrier?: () => string | null;
  /** Rabbit: true once the flag exists (first corpse spawned it). Before
   *  that the mode is deliberately open season - hunters can't fight a
   *  rabbit that doesn't exist yet; after, a loose flag still enforces
   *  the pairing law. */
  rabbitFlagLive?: () => boolean;
  /** Rabbit tie-in: id sitting in last place - the bottom-feeder rule
   *  lets the worst-ranked hunter brawl with anyone. */
  rabbitBottom?: () => Set<string>;
  /** Jet-tank access for heal-beam ammo - the beam burns movement energy,
   *  server-side truth so a bot/client can't heal for free. */
  drainEnergy?: (playerId: string, amount: number) => void;
  energyOf?: (playerId: string) => number | null;
  /** Shadow-sim grounded state - groundedOnly weapons refuse otherwise. */
  groundedOf?: (playerId: string) => boolean;
  /** Bow-draw ground-speed tax - stamps the shadow sim's bowDrawing
   *  flag so validation walks the same 0.7x cap the client predicts. */
  setBowDrawing?: (playerId: string, drawing: boolean) => void;
  /** Dome occlusion for blast sweeps - the shell dies at the shield's
   *  edge, so its splash must not reach anyone inside that dome. */
  shieldBlocked?: (from: Vec3, to: Vec3, shooterId: string) => boolean;
  /** Live water domes (watersphere packs) - blast flat-shock and the
   *  submerged kinetic tax both test membership. Room.deployables. */
  waterDomes?: () => readonly WaterDome[];
  /** Server-driven respawn is a declared discontinuity - reseat the
   *  shadow at the spawn or the corpse→spawn jump reads as divergence. */
  moveResync?: (playerId: string, pos: Vec3, yaw: number, fullEnergy?: boolean) => void;
  /** Objective-item truth for stealth gates - a flag carrier never cloaks,
   *  claimed or smoke-granted. */
  carriesFlag?: (playerId: string) => boolean;
  /** Room mode tag for balance telemetry ('ctf', 'nuggets', ...). */
  mode?: string;
  /** Live room-modifier reader - instagib's weapon whitelist + rail
   *  overrides, gungame's per-player ladder gate (gunRungOf), igun's
   *  flat ~200 damage. A function because roomFactory can flip the
   *  flags on a reused Room after this deps snapshot was taken - a
   *  boolean here would be stale forever. */
  mods?: () => RoomMods;
  gunRungOf?: (playerId: string) => number;
  /** Bucket-pick edge: a passed gungame claim names the member the
   *  player actually shouldered - Room syncs roster weapon + igun
   *  chassis. Called from every admit site (shot/aoe/attacks). */
  gunGameHeld?: (playerId: string, weaponType: number) => void;

  /** A bot chat line hit the wire - Room relays it as a 'reply' notice
   *  so squadmates can answer back. Emitted as 'botSpoke'. */
  /** Room heartbeat counters - claims/rejects/applied damage tally here
   *  so the periodic 'Room health' line shows the funnel at a glance. */
  health?: Map<string, number>;
  /** A real fire claim passed the gates - the sheep meter's ignore
   *  debit needs fire recency for humans (bots report their own).
   *  Emitted as 'fire'. */
  /** Nearest-creature distance for env-damage plausibility (melee-from-
   *  afar flagging). Absent = no creature sim to check against. */
  envRange?: (playerId: string) => number;
  /** Distance of the nearest ball / crawler to a point - self-frag
   *  autopsy discriminates a terrain lip from a body that hopped into
   *  the shell. */
  preyNear?: (pos: Vec3, shooterId?: string) => { ball: number; crawler: number; foe: number };

  /** Spatial memory: hits and kills deposit danger scent on the victim's
   *  team layer; the map itself lives on Room. */
  influence?: InfluenceMap;
  /** Seeded room rng - absent = ambient Math.random (production). */
  rng?: () => number;
  /** Fire-intent → authoritative shell spawn (RoomProjectiles). Only
   *  SERVER_SIMMED_WEAPONS route here; returns the LiveProj id. */
  fireProjectile?: (ownerId: string, weaponType: number, origin: Vec3, dir: Vec3, ownerVel: Vec3, ext?: { shotId?: string; lagS?: number; fireAt?: number; fireWallAt?: number; dmgMult?: number; speedMult?: number; variant?: number; paintedOnly?: boolean }) => string | null;
  /** Chambered perk: any admitted pull fades the shooter's live shells. */
  fizzleProjectiles?: (ownerId: string) => void;
  detonateSticks?: (ownerId: string, weaponType: number) => void;
  /** Beam-intent resolution - the honest ray against terrain, walls,
   *  players, and creatures; earliest contact wins. Absent = beam
   *  intents stay cosmetic relays only. */
  beamSweep?: (shooterId: string, muzzle: Vec3, dir: Vec3, range: number, beam?: { includeTeammates?: boolean; snapPad?: number; coneCos2?: number }) => BeamContact | null;
  /** Creature damage sinks for beam contacts - BallSim/CreatureSim
   *  handleHit; absent when the room runs no creature sims. */
  ballHit?: (playerId: string, id: number, damage: number) => HitVerdict | null;
  crawlerHit?: (playerId: string, id: number, damage: number) => HitVerdict | null;
  /** Repair-beam intent: the server picks the weldable deployable the
   *  ray touches, then `repair` pays it (Room.deployables.repair). */
  repairTarget?: (playerId: string, muzzle: Vec3, dir: Vec3, range: number, onlyId?: number) => number | null;
  repair?: (playerId: string, targetId: number) => ClaimVerdict | void;
  /** Target uplink-transit estimate (ms) - blast lag-comp subtracts the
   *  same lead the tick broadcast shows shooters, so a point-blank-
   *  looking pop validates against the position actually rendered. */
  transitOf?: (playerId: string) => number;
  /** Link jitter EMA - bounds the shooter's claimed render lag. */
  transitVarOf?: (playerId: string) => number;
  /** Claim-declared trigger instant (server-clock estimate) - feeds the
   *  measured-uplink channel the transit EMA approximates. */
  uplinkNote?: (playerId: string, fireAt: number, arrivedAt?: number) => void;
  /** Per-player clock-offset error (ms, + = client serverNow behind
   *  true) measured against the unforgeable pong channel - the exact
   *  inflation inside every arrival-fireAt uplink sample. */
  uplinkBiasOf?: (playerId: string) => number | undefined;
  /** Binary playerHit lane (wireIds resolve → encodeHit once per event).
   *  Returns false when either id lacks a wireId - caller falls back to
   *  the JSON broadcast so test harnesses and env shooters still land. */
  wireHit?: (e: { shooterId: string; targetId: string; damage: number; health: number; armor?: number; seq?: number; shotId?: string; gd?: number; lane?: string; weapon?: number; br?: number; serverMs?: number }) => boolean;
  /** Room wireId lookup for S→C binary relays (u16 on the wire). */
  widOf?: (playerId: string) => number | undefined;
  /** Broadcast one pre-encoded binary frame (broadcastBinaryReliable). */
  wireCast?: (data: Uint8Array, journaled?: boolean | 'volatile', exclude?: string) => void;
  /** Single-recipient reliable binary (knockback - victim-only). */
  wireTo?: (playerId: string, data: Uint8Array, journaled?: boolean | 'volatile') => void;
  /** Arrival-time cosmetic relay already flashed this shotId - skip the
   *  drain's own emit or observers see a double muzzle. */
  earlyRelayed?: (playerId: string, shotId?: string) => boolean;
}

/**
 * Everything that can hurt a player: shot hit-claims, AOE blasts,
 * environmental damage, projectile tracking/destroy, and respawn timers.
 * Split from MessageHandler so the dispatch surface (movement, presence,
 * snapshots) stays a thin routing file. The projectile book-keeping lives
 * in claimLedger - this file keeps the damage policy.
 */
/** Beam-intent weapons resolve through the sweep, never spawn shells. */
const BEAM_INTENT_WEAPONS = new Set<number>([WeaponType.Lightning, WeaponType.Shocklance, WeaponType.Repair, WeaponType.HealBeam]);

/** Server-simmed non-beam weapons route through fireProjectile; beams
 *  resolve through the sweep, melee/hitscan have no shell body. */
function simmedFirePick(weaponType: number | undefined): boolean {
  return weaponType !== undefined && serverSimmed(weaponType) && !BEAM_INTENT_WEAPONS.has(weaponType);
}

/** The death race: a pull predating the death write is a live shot
 *  that outran its echo - honor it (Tribes in-flight rule). fireAt
 *  rides the synced server clock, so the comparison is exact; the 2s
 *  recency cap keeps an old corpse from shooting back with a forged
 *  stamp while covering any honest RTT. */
function preDeathShot(player: PlayerState, msg: ShotMsg, now: number): boolean {
  const { diedAt } = player;
  return diedAt !== undefined
    && typeof msg.fireAt === 'number' && msg.fireAt <= diedAt
    && now - diedAt < 2000;
}

/** Weapon gate, in order: gungame's ladder owns the check outright
 *  (it crosses class tiers on purpose); every other room keeps the
 *  class lock + instagib whitelist. Beams and melee can't dodge it. */
function weaponDenyReason(deps: CombatDeps, player: PlayerState, playerId: string, weaponType: number, mods: { gungame?: boolean; igun?: boolean; instagib?: boolean }, gg: boolean): string | null {
  if (gg) {return gunGameAllows(deps.gunRungOf?.(playerId) ?? 0, weaponType, mods.igun === true) ? null : 'gun-game weapon';}
  if (!classCanFire(player.armorClass, weaponType)
    || (mods.instagib === true && !isInstagibWeapon(weaponType))) {return 'class-locked weapon';}
  // Kit gate: the 3-slot carry constraint. Only primaries - belt throws
  // ride the charge economy, sidearms/melee are gear, not slots. A seat
  // that never declared a kit (probes, netbots, legacy) stays ungated:
  // enforcement starts with the first announce, which honest clients
  // send in the join handshake.
  if (player.kit !== undefined && isPrimarySlot(weaponType) && !player.kit.includes(weaponType)) {return 'weapon outside kit';}
  return null;
}

/** Primary-slot weapon = not a belt throw, not a hold-out sidearm, not
 *  the melee swing - those economies gate themselves. */
function isPrimarySlot(weaponType: number): boolean {
  return !BELT_THROW_WEAPONS.has(weaponType) && !isSidearm(weaponType) && weaponType !== WeaponType.Melee;
}

/** Evidence copies retransmit for ~2.5s after the paint plus transit,
 *  and payment can land at the paint instant itself: a horizon shorter
 *  than the copy window lets tail copies outlive the ledger and
 *  re-adjudicate as fresh misses, manufacturing false unresolved
 *  outcomes in the proof census. The terminal re-check stretches the
 *  requirement further: an early copy can birth its outcome row BEFORE
 *  the payment lands, and the prune's 1s accumulation granularity means
 *  the re-check fires as late as row-birth + 5s = payment + ~4.7s. 6000
 *  covers the whole chain with margin; entries are bounded regardless. */
const EXACT_PAID_HORIZON_MS = 6000;

/** Window clamp, pure for the complexity ratchet: floor guards bias
 *  noise, the ceiling bounds dodge compression at 1.5s of shell age.
 *  capFloor scales with the link: on a zero-loss link a flat floor
 *  over-aged shells visibly past the painted arc; 40ms covers tick
 *  quantization and OS batching residue there. */
/** Floor scale law (convicted in production 2026-12-20): batching is
 *  real flight time, so the corrected window's only error source is
 *  clock-bias error. A converged bias caps the floor at 10ms of EMA
 *  noise guard - a transit-scale floor there manufactured over-aging
 *  (truthful 24.7ms claim force-aged to 83.6ms). The transit-scale
 *  floor survives only in the unconverged-bias window, where a
 *  collapsed reading can be a wrong clock rather than a fast claim. */
function windowFloor(bias: number | undefined, transit: number, tvar: number): number {
  const scale = Math.max(transit - 2 * tvar, 0);
  if (bias === undefined) {return scale;}
  return Math.min(scale, 10);
}

function clampWindow(corrected: number, floor: number, transit: number, tvar: number): number {
  const bound = transit + 3 * tvar + 60;
  const capFloor = Math.max(40, transit * 2 + 30);
  return Math.min(Math.max(corrected, floor), Math.max(bound, capFloor, 1500));
}

export class CombatHandler {
  /** The blast sweep - claimed AOE resolutions, trusted server blasts,
   *  plating sweeps, mine pops. Own file (combatBlast.ts) via BlastHost. */
  blast: BlastRunner; // public - aoeClaims drives it via AoeHost
  /** Cosmetic relay gate for shotFired - a hitscan pull has no damage
   *  semantics, so excess ones are silently dropped instead of rejected. */
  private lastFireNotify = new Map<string, number>();
  /** 1s sliding window of server-simmed fire intents - the flood gate. */
  private simmedFireTimes = new Map<string, number[]>();
  /** In-progress bow draws (chargeDraw weapons): playerId -> weapon +
   *  server-clock draw start. The stamped start is causal truth: bowDraw
   *  rides the reliable JSON lane while the loose rides the fast shot lane,
   *  so comparing arrival times compresses honest draws by the lane skew.
   *  Consumed by the loose; cleared on death/swap so a banked draw never
   *  survives into a later tap. */
  private draws = new Map<string, { wt: number; start: number }>();
  /** Beam intents (LG/Repair) get their own window - they already pay in
   *  the beam branch and never own a shell, so they must not also
   *  consume the projectile-spawn flood/cadence budget below. */
  private beamFireTimes = new Map<string, number[]>();
  /** Weapons whose shotFired resolves in the beam branches - never
   *  reach the projectile spawn gate (they'd double-count the window
   *  and only spawn-refuse anyway). */
  /** Post-reclaim intent replays: shotId → wall time the pull spawned.
   *  A resend inside the window is a no-op (the first verdict already
   *  flew); outside it the intent is simply new. */
  private seenShots = new Map<string, Map<string, number>>();
  /** Per-player+weapon causal shot streams. Volatile delivery may reorder
   *  claims; a future claim waits briefly for its predecessor so pool ammo
   *  debits happen in trigger order instead of manufacturing dry rejects. */
  private shotOrders = new Map<string, { next: number; pending: Map<number, { msg: ShotMsg; firstAt: number }> }>();
  private static readonly SHOT_ORDER_WAIT_MS = 400;
  private static readonly SHOT_ORDER_PENDING_CAP = 8;
  private static readonly SHOT_DEDUPE_MS = 10_000; // resync replays ride the whole journal - >5s hidden gaps are normal
  /** Future-stamp tolerance in bloomTick - clock-error scale, not transit
   *  scale: beyond this the stamp is garbage, not fast. */
  private static readonly BLOOM_STAMP_SLACK_MS = 250;
  /** Cadence gate (registerMiss uses it): per `${playerId}:${weaponType}`
   *  burst window - start time + claims seen inside it. The client fire
   *  timer is feel; this is the law. A window holds up to `burst` spawn
   *  claims (fan weapons fire all pellets in one pull); hits don't need
   *  gating - the ledger already caps them at one per registered
   *  projectile. */
  fireWindows = new Map<string, { start: number; count: number; lastTs?: number; arr: { t: number; id?: string }[]; violations: number }>();
  /** Heal-beam tick law - per `shooter|patient` pair last-tick stamp,
   *  the same rate shape the repair beam enforces. */
  healTicks = new Map<string, number>();
  /** Heal-beam latch (hysteresis): the latched patient sweeps at the
   *  wider HEALBEAM_DETACH pad before falling back to a fresh SNAP
   *  trace - a patient hovering at the snap edge can't flip-flop the
   *  beam every tick. Client mirrors in healbeam.ts. */
  private readonly healLatch = new Map<string, string>();
  /** Weld latch: the repair beam holds its item at the wider REPAIR_HOLD_*
   *  pad/cone before falling back to a fresh acquire scan - same contract
   *  as healLatch, but targets are static items so the key is the wire id.
   *  Client mirrors in combat/repair.ts. */
  private readonly repairLatch = new Map<string, number>();
  /** The LG bank/ramp economy - own file (combatCharge.ts); this handler
   *  only supplies the detonation (a real processAOE blast). */
  chargeBank: ChargeBank; // public - aoeClaims banks LG ticks through it
  private aoe: AoeClaims;
  /** First-hit timestamps per shooter|victim pair - kill-side applies it
   *  as the engagement time (TTK), hit-side only refreshes it. */
  /** Map-structure colliders - claim validation rejects flights that
   *  would have to pass through a wall to reach their end point.
   *  solidIndex is public - BlastRunner marches through it too. */
  _solids: readonly StructureCollider[] = [];
  solidIndex: ColliderIndex | null = null;
  get solids(): readonly StructureCollider[] { return this._solids; }
  set solids(list: readonly StructureCollider[]) {
    this._solids = list;
    this.solidIndex = list.length > 0 ? new ColliderIndex(list) : null;
  }

  killFeed: KillFeed;
  private hitLedger = new HitLedger();
  respawner: RespawnManager;
  /** Splash payments the room's blast sweep just made - scanned by the
   *  drawn-ghost top-up when a painted-direct report arrives too late
   *  for the shell it describes (the dominant real-ping case: the report
   *  rides a 20Hz position frame plus uplink transit, the shell pops
   *  first). Entries live ~1s; written in combatBlast.splashPay. */
  payLedger: { shooterId: string; victimId: string; dmg: number; pos: Vec3; wt?: number; air?: number; at: number; upgraded: boolean; vel?: Vec3; shot?: string }[] = [];
  /** Direct-line payments by exact pull: a late paint report for a shell
   *  that already strict-hit is fulfilled evidence, not a missing shell. */
  private readonly exactDirectPaid = new Map<string, number>();
  /** Splash payments by exact pull: corpse rescue must never double-pay
   *  after the short top-up ledger has expired. */
  private readonly exactSplashPaid = new Map<string, number>();

  exactDirectPaidAt(shooterId: string, victimId: string, shot: string): number | undefined {
    const at = this.exactDirectPaid.get(`${shooterId}|${victimId}|${shot}`);
    return at !== undefined && wallNow() - at <= EXACT_PAID_HORIZON_MS ? at : undefined;
  }

  exactSplashPaidAt(shooterId: string, victimId: string, shot: string): number | undefined {
    const at = this.exactSplashPaid.get(`${shooterId}|${victimId}|${shot}`);
    return at !== undefined && wallNow() - at <= EXACT_PAID_HORIZON_MS ? at : undefined;
  }

  /** WYSIWYG retro top-up: a splash payment the shooter proves was a
   *  painted direct (the drawn spot + blast point both inside the direct
   *  envelope, victim position gated by the same rewind/live slack the
   *  ghost path already uses). Pays only the tier difference - the splash
   *  partial already landed. Same funnel as every other hit. */
  ghostTopUp(shooterId: string, targetId: string, diffDamage: number, weaponType: number, airtime?: number, shotId?: string): void {
    const target = this.playerManager.getPlayer(targetId);
    if (!target || target.isDead || diffDamage <= 0) {return;}
    if (this.friendly(shooterId, targetId)) {return;}
    const result = this.playerManager.applyDamage(targetId, diffDamage);
    this.applyHit(shooterId, targetId, diffDamage, result, { label: 'Ghost top-up', weapon: weaponType, air: airtime, shotId, direct: true, lane: 'topup' });
  }

  /** AoeHost surface - seeded rng rides deps so bomblet scatter replays
   *  under scenario seeds; ambient dice when uninjected. */
  rng(): number { return (this.deps.rng ?? Math.random)(); }

  constructor(
    public playerManager: PlayerManager,
    public broadcast: BroadcastFn,
    public sendToPlayer: SendToPlayerFn,
    public deps: CombatDeps = {},
  ) {
    // Late binding on the static - tests reassign tauntDelayMs after
    // construction and must still steer the delay.
    this.killFeed = new KillFeed(playerManager, broadcast, (): number => CombatHandler.tauntDelayMs(),
      (id, vgs): void | undefined => this.deps.emit?.({ type: 'botSpoke', id, vgs }), sendToPlayer);
    this.respawner = new RespawnManager(playerManager, broadcast, (pid, pos, yaw, full): void | undefined => this.deps.moveResync?.(pid, pos, yaw, full));
    this.blast = new BlastRunner(this);
    this.chargeBank = new ChargeBank((ownerId, target, amount): void => this.blast.pop(ownerId, target.position, amount));
    this.aoe = new AoeClaims(this);
  }

  hb(key: string, n = 1): void {
    if (this.deps.health) {this.deps.health.set(key, (this.deps.health.get(key) ?? 0) + n);}
  }

  /** The claim's measured uplink age (ms) - sendShotFired stamps fireAt
   *  on the client's server-clock estimate; absence = 0 (bot/legacy).
   *  Bounded by the MEASURED path, not the stamp itself: a forged deep-
   *  past fireAt would otherwise rewind the attack origin across the
   *  whole journal (peek, retreat, keep beaming "from" the exposed
   *  spot). transit is capped at TRANSIT_EMA_CAP_MS and jitter is pong-
   *  measured only (feedUplink never touches transitVar), so a claim
   *  can't inflate this bound; the floor covers join grace + resend
   *  slack on a clean link. */
  private uplinkMsOf(playerId: string, msg: { fireAt?: number; arrivedAt?: number }): number {
    if (typeof msg.fireAt !== 'number') {return 0;}
    // wallNow, not arrivedAt: spawn + rewind both happen at PROCESSING
    // time, so the window must include the tick-drain queue wait the
    // shell actually waited (up to a tick) - excluding it under-rewinds
    // the birth frame by exactly that queue wait (meters at ski speed).
    const age = Math.max(wallNow() - msg.fireAt, 0);
    const bound = (this.deps.transitOf?.(playerId) ?? 0)
      + 3 * (this.deps.transitVarOf?.(playerId) ?? 0) + 60;
    return Math.min(age, Math.max(bound, 100));
  }

  /** The rewind/fast-forward window for one claim: raw uplink (SIGNED -
   * a client clock running ahead stamps the future, and that negative
   * reading is exactly the signal) minus the pong-measured clock bias,
   * zero-clamped only AFTER the correction. The old order clamped first
   * and subtracted second: for an ahead-clock client the raw negative
   * floored to 0 and the window collapsed outright (prod: srvAge=0.00
   * echoes, server arcs trailing the painted arc by the full transit -
   * the 20-110m bind-splice class). Both the rewind and the fast-forward
   * must read THIS one number or the shell is born aging the wrong
   * epoch. Counters decompose every collapse by cause. */
  /** Birth-age decomposition counters, per stage: raw splits into
   *  claimed uplink (arrival - fireAt, carries client clock error) plus
   *  tick-drain queue (wallNow - arrivedAt, pure server truth). */
  private noteBirthDecomposition(msg: { fireAt?: number; arrivedAt?: number }): void {
    if (typeof msg.arrivedAt !== 'number' || typeof msg.fireAt !== 'number') {return;}
    this.hb('shot.qSumMs', Math.max(wallNow() - msg.arrivedAt, 0));
    this.hb('shot.upSumMs', msg.arrivedAt - msg.fireAt);
  }

  private lagWindowMs(playerId: string, msg: { fireAt?: number; shotId?: string; weaponType?: number; arrivedAt?: number }): number {
    if (typeof msg.fireAt !== 'number') {
      // Pre-sync claims (post-reconnect before the clock re-converges)
      // omit fireAt entirely: zero fast-forward births the shell trailing
      // the painted arc by the full transit+queue - meters at bolt speed.
      // The transit EMA is the best available age estimate in exactly
      // that window; the claim still cannot forge ahead because the
      // value is server-measured.
      return this.deps.transitOf?.(playerId) ?? 0;
    }
    const raw = wallNow() - msg.fireAt;
    // Birth-age decomposition, per stage, exact and server-measured:
    // raw splits into claimed uplink (arrival - fireAt, carries client
    // clock error) plus tick-drain queue (wallNow - arrivedAt, pure
    // server truth). The phantom over-age verdict needs to know which
    // stage inflates - the sums average out per dump via lagN.
    this.noteBirthDecomposition(msg);
    const bias = this.deps.uplinkBiasOf?.(playerId);
    if (bias === undefined) {this.hb('shot.lagBiasMissing');}
    if (raw < 0) {this.hb('shot.lagRawNeg');}
    const corrected = raw - (bias ?? 0);
    this.hb('shot.corrSumMs', corrected);
    // Unforgeable floor: the converged server-side transit estimate minus
    // a jitter margin. Per-shot fireAt noise can still push the corrected
    // window negative even after bias convergence (worker/OS batching
    // residue), and a zero window is catastrophic - the server arc trails
    // the painted arc by the full transit (the 20-110m splice class) -
    // while over-aging by a few ms sits inside the slack gates. The risk
    // is asymmetric, so the per-shot measurement may only ADD excess over
    // the floor, never subtract below it. The floor is 0 until the transit
    // EMA converges, so join behavior is unchanged, and it only ever
    // reflects physical transit: raising it requires a genuinely slower
    // link, which buys the forger nothing.
    const transit = this.deps.transitOf?.(playerId) ?? 0;
    const tvar = this.deps.transitVarOf?.(playerId) ?? 0;
    // Floor scale convicted in production (2026-12-20): a claim that
    // truthfully measured 24.7ms was force-aged to 83.6ms because the
    // transit EMA ran hot - permanent speed-proportional shell
    // displacement, the exact plasma terminal shape. The window's only
    // error source is clock-bias error (batching is real age - the shell
    // truly flew it), so once the bias has converged the floor is a
    // small guard against EMA noise, not the transit scale. The
    // transit-scale floor survives ONLY in the unconverged-bias window,
    // where raw carries the unmeasured clock offset and the collapse
    // catastrophe (server arc trailing paint by the full transit) is
    // the live risk.
    const floor = windowFloor(bias, transit, tvar);
    if (corrected < floor) {this.hb('shot.lagFloored');}
    // Over-aging cap: honest transit + jitter + slack, since over-aging
    // races the server arc ahead of the painted arc (JP's bombard/
    // cannon class) - but a tight cap misreads loss-inflated TRUE
    // transit as inflation: degraded-tier claims really transit
    // 550ms-2s in blackout tails (postscript 28 decomposition) and
    // truncating under-ages the birth by exactly the truncation
    // (measured: bind-splice 25m pure along-track, phantoms). The
    // forgery the tight cap targeted - aging shells past terrain - is
    // structurally dead: birthFastForward sweeps the aged arc WITH
    // collision resolution. Residual exposure is dodge compression,
    // bounded at 1.5s of shell age.
    const lagMs = clampWindow(corrected, floor, transit, tvar);
    const bound = transit + 3 * tvar + 60;
    const upMs = typeof msg.arrivedAt === 'number' ? msg.arrivedAt - msg.fireAt : undefined;
    const queueMs = typeof msg.arrivedAt === 'number' ? Math.max(wallNow() - msg.arrivedAt, 0) : undefined;
    this.noteLagForensics(playerId, msg, { raw, bias, corrected, transit, tvar, floor, bound, lagMs, upMs, queueMs });
    return lagMs;
  }

  /** Throttled per-player decomposition warns for the lag-window edge
   *  cases - inflation past 80ms (never physical on a good link, the
   *  wt46 phantom-age class), floor rescues, collapses. Extracted from
   *  lagWindowMs for the complexity ratchet; pure observability, no
   *  verdict logic. */
  private noteLagForensics(playerId: string, msg: { shotId?: string; weaponType?: number }, w: { raw: number; bias?: number; corrected: number; transit: number; tvar?: number; floor: number; bound: number; lagMs: number; upMs?: number; queueMs?: number }): void {
    const { raw, bias, corrected, transit, floor, bound, lagMs, upMs, queueMs } = w;
    const tvar = w.tvar ?? 0;
    // Warn threshold scales with the link: flat 80ms fired constantly on
    // benign batching (input-flush wait + transit honestly totals
    // 90-200ms at 20Hz, and batching is REAL flight time the aging
    // compensates exactly) - the noise buried every genuine anomaly in
    // prod. The suspicious shape is age beyond what batching + transit
    // + jitter can explain: the resend/reorder/clock-garbage classes.
    const suspicious = Math.max(150, transit + 3 * tvar + 100);
    if ((lagMs > suspicious || corrected > suspicious) && this.lagLogThrottle(playerId, 3000)) {
      this.warnInflated(playerId, msg, { raw, bias, corrected, transit, bound, lagMs, upMs, queueMs });
    }
    this.hb('shot.lagSumMs', lagMs);
    this.hb('shot.lagN');
    if (corrected < 1 && floor >= 1) {
      // The floor just rescued a collapsed window - the decomposition
      // names which input lied; raw/bias/corrected are the evidence.
      this.hb('shot.lagZero');
      if (this.lagLogThrottle(playerId, 5000)) {
        logger.warn('lag window rescued by floor', { playerId,
          raw: Number(raw.toFixed(1)), bias: Number((bias ?? 0).toFixed(1)),
          corrected: Number(corrected.toFixed(1)), floor: Number(floor.toFixed(1)),
          biasMissing: bias === undefined ? 1 : 0 });
      }
    } else if (lagMs < 1) {
      this.hb('shot.lagZero');
      if (this.lagLogThrottle(playerId, 5000)) {
        logger.warn('lag window collapsed', { playerId,
          raw: Number(raw.toFixed(1)), bias: Number((bias ?? 0).toFixed(1)),
          corrected: Number(corrected.toFixed(1)), biasMissing: bias === undefined ? 1 : 0 });
      }
    }
  }

  /** Inflated-window warn, extracted for the complexity ratchet: the
   *  up/queue decomposition convicts which stage inflated - uplink
   *  carries client clock error, queue is pure server truth. */
  private warnInflated(playerId: string, msg: { shotId?: string; weaponType?: number }, w: { raw: number; bias?: number; corrected: number; transit: number; bound: number; lagMs: number; upMs?: number; queueMs?: number }): void {
    const { raw, bias, corrected, transit, bound, lagMs, upMs, queueMs } = w;
    logger.warn('lag window inflated', { playerId, shot: msg.shotId, wt: msg.weaponType,
      raw: Number(raw.toFixed(1)), bias: Number((bias ?? 0).toFixed(1)),
      corrected: Number(corrected.toFixed(1)), transit: Number(transit.toFixed(1)),
      capped: corrected > Math.max(bound, 100) ? 1 : 0, lagMs: Number(lagMs.toFixed(1)),
      ...(upMs === undefined ? {} : { upMs: Number(upMs.toFixed(1)) }),
      ...(queueMs === undefined ? {} : { queueMs: Number(queueMs.toFixed(1)) }) });
  }

  /** Per-player warn throttle for the lag forensics - true when the
   *  window since the last emission exceeds ms (and re-stamps it). */
  private lagLogThrottle(playerId: string, ms: number): boolean {
    const last = this.lagZeroLogAt.get(playerId) ?? 0;
    if (wallNow() - last <= ms) {return false;}
    this.lagZeroLogAt.set(playerId, wallNow());
    return true;
  }

  private readonly lagZeroLogAt = new Map<string, number>();

  /** Claim refused: server-side warn plus a shotRejected to the shooter so
   *  their client can log WHY predicted damage never happened. */
  reject(playerId: string, kind: string, reason: string, targetId?: string, weaponType?: number, shotId?: string): void {
    this.hb('rej');
    // Record rejected shots too - a journal replay of a REFUSED pull
    // must no-op, not re-arrive, heat the cadence window, and reject the
    // next legal pump (the shotgun cascade: rejected→resent→rejected).
    if (kind === 'Shot' && shotId) {
      let seen = this.seenShots.get(playerId);
      if (!seen) {seen = new Map(); this.seenShots.set(playerId, seen);}
      if (!seen.has(shotId)) {seen.set(shotId, wallNow());}
    }
    this.hb(`rej.${kind}`);
    // The verdict is expected traffic - a spray of out-of-reach claims
    // from one player is one signal, not N log lines (16-bot soak:
    // ~200 warns/4min, all stamped by a handful of senders). Throttle
    // per player+kind like notifyDrop does for the wire side; the exact
    // counts still land in the rej.* heartbeat keys.
    if (reason === 'shooter dead') {
      // A late volley is netcode working - verdict + drop.deadShot carry
      // the signal; a warn per race reads as soak jank at 64 clients.
      logger.debug(`${kind} rejected: ${playerId}: ${reason}`);
    } else {
      this.rejectWarn(`${playerId}:${kind}`,
        `${kind} rejected: ${playerId}${targetId ? ` → ${targetId}` : ''}: ${reason}`);
    }
    // Rejected claims can leave predicted self-damage stuck client-side -
    // ship our health value so the shooter resyncs instead of drifting.
    // armorClass rides too: on a class-locked verdict the shooter's seat
    // tier is the truth their client has to adopt mid-life.
    const shooter = this.playerManager.getPlayer(playerId);
    const ammoSpent = this.ammoSpentOnRejectedShot(shooter, kind, weaponType, shotId);
    this.sendToPlayer(playerId, { type: 'shotRejected', reason: `${kind}: ${reason}`, targetId, weaponType, health: shooter?.health, shotId, ammoSpent, armorClass: shooter?.armorClass });
    // A ladder verdict means the shooter's mirror diverged - a rung edge
    // lost to a lane stall leaves them firing the old rung's weapon and
    // reject-spamming every pull. Re-send the authoritative edge so the
    // band reseats at detection instead of the next matchState.
    if (reason === 'gun-game weapon') {
      this.sendToPlayer(playerId, { type: 'gunRung', rung: shooter?.gunRung ?? 0, wt: shooter?.weapon });
    }
  }

  private ammoSpentOnRejectedShot(shooter: PlayerState | undefined, kind: string, weaponType: number | undefined, shotId: string | undefined): boolean | undefined {
    if (kind !== 'Shot' || weaponType === undefined || shotId === undefined) {return undefined;}
    return shooter?.ammoDebitLog.get(weaponType)?.includes(shotId);
  }

  /** Honest-lag drop, not a reject - but the shooter's client already
   *  predicted the damage, so it needs a clearing signal or its
   *  pending-hit ledger warns phantom. Throttled per player+kind+target:
   *  a beam held on a corpse would otherwise spam the channel at tic
   *  rate. Distinct from reject(): no warn, no rej counter - these are
   *  the drops the health map already tallies as drop.*. */
  /** Per player+kind warn throttle for reject() - see the comment there.
   *  Keyed like lastDropNotify and cleaned with it on disconnect. */
  private lastRejectWarn = new Map<string, { at: number; n: number }>();
  /** 2s coalescing warn: repeats inside the window count up and land on
   *  the next emitted line, so a claim flood is one signal, not N lines. */
  private rejectWarn(key: string, msg: string): void {
    const now = wallNow();
    const w = this.lastRejectWarn.get(key);
    if (w && now - w.at < 2000) {
w.n += 1;
    } else {
      const suppressed = w?.n ?? 0;
      this.lastRejectWarn.set(key, { at: now, n: 0 });
      logger.warn(`${msg}${suppressed > 0 ? ` (+${suppressed} suppressed)` : ''}`);
    }
  }
  private lastDropNotify = new Map<string, number>();
  notifyDrop(playerId: string, kind: string, reason: string, targetId?: string, weaponType?: number, shotId?: string): void {
    const key = `${playerId}:${kind}:${targetId ?? ''}`;
    const now = wallNow();
    if (now - (this.lastDropNotify.get(key) ?? 0) < 1000) {return;}
    this.lastDropNotify.set(key, now);
    const health = this.playerManager.getPlayer(playerId)?.health;
    this.sendToPlayer(playerId, { type: 'claimDropped', reason: `${kind}: ${reason}`, targetId, weaponType, health, shotId });
  }

  friendly(shooterId: string, targetId: string): boolean {
    if (this.deps.rabbitCarrier) {return this.rabbitFriendly(shooterId, targetId);}
    // friendlyFire server option opens the gate entirely; self-splash
    // stays allowed regardless (rocket jumps).
    if (!this.deps.teams || shooterId === targetId || this.deps.friendlyFire) {return false;}
    const t = this.playerManager.getPlayer(targetId);
    // Map-authored assets shoot under the virtual `base:<team>` owner -
    // no player row exists, so the team's own bodies must be exempted here
    // or a base turret's splash would chew its defenders.
    if (shooterId.startsWith('base:')) {return t?.team === shooterId.slice(5);}
    const s = this.playerManager.getPlayer(shooterId);
    return Boolean(s?.team && t?.team && s.team === t.team);
  }

  /** Rabbit law: pre-flag (first corpse hasn't spawned it) the lobby is
   *  open season - there is no rabbit to hunt yet. Once the flag exists,
   *  the only legal pairings include the carrier - hunter-vs-hunter is
   *  friendly fire, a dropped flag does NOT reopen the season. The
   *  bottom-feeder is exempt: last place can hit/be hit by anyone.
   *  Self-splash stays legal (rocket jumps). */
  private rabbitFriendly(shooterId: string, targetId: string): boolean {
    if (shooterId === targetId) {return false;}
    const c = this.deps.rabbitCarrier!();
    if (c && (shooterId === c || targetId === c)) {return false;}
    if (!c && !this.deps.rabbitFlagLive?.()) {return false;}
    const bottom = this.deps.rabbitBottom?.();
    return !(bottom?.has(shooterId) || bottom?.has(targetId));
  }

  /** Drop live projectiles when a player is fully removed (grace timeout /
   *  idle reap) - NOT on socket close, so a rejoining player keeps theirs. */
  onPlayerRemoved(playerId: string): void {

    this.killFeed.forget(playerId);
    // A pending respawn is part of the player's teardown too - removal
    // paths that skip onPlayerDisconnected (kick, room hop, admin reload)
    // would otherwise leave a zombie timer firing into a gone player.
    this.onPlayerDisconnected(playerId);
  }

  private deleteKeys<T>(map: Map<string, T>, drop: (key: string) => boolean): void {
    for (const key of map.keys()) {
      if (drop(key)) {map.delete(key);}
    }
  }

  onPlayerDisconnected(playerId: string): void {
    this.respawner.cancel(playerId);
    // Grace keeps the player entity alive, but the flag must not ride a
    // ghost: a disconnecting carrier fumbles on the spot, same as a dead
    // one. Rejoin or not, the objective stays in play.
    this.deps.emit?.({ type: 'flagDrop', playerId });
    // Per-player fire-throttle state is per-connection like the room's
    // warn keys - a leaver's entry otherwise sits in the map for the
    // room's life.
    this.lastFireNotify.delete(playerId);
    this.simmedFireTimes.delete(playerId);
    this.deleteKeys(this.fireWindows, (key): boolean => key.startsWith(`${playerId}:`));
    this.deleteKeys(this.shotOrders, (key): boolean => key.startsWith(`${playerId}:`));
    this.lastHeal.delete(playerId);
    this.deleteKeys(this.lastEnvCredit, (key): boolean => key.endsWith(`>${playerId}`) || key.startsWith(`${playerId}>`));
    this.chargeBank.delete(playerId);
    this.draws.delete(playerId);
    this.deleteKeys(this.healTicks, (key): boolean => key.startsWith(`${playerId}|`) || key.endsWith(`|${playerId}`));
    this.healLatch.delete(playerId);
    this.repairLatch.delete(playerId);
    this.deleteKeys(this.lastDropNotify, (key): boolean => key.startsWith(`${playerId}:`));
    this.deleteKeys(this.lastRejectWarn, (key): boolean => key.startsWith(`${playerId}:`));
  }

  /** Hitscan fire leaves no projectile for observers to see - relay a
   *  cosmetic 'playerShot' so other clients render muzzle audio/visual.
   *  Origin is server-stamped (rewound to fire time, like spawn sanity
   *  checks) so a forged claim can't paint shots from arbitrary points;
   *  dir stays cosmetic - observers only use it to aim a beam flash. */
  /** Fire-DOWN on a chargeDraw weapon: stamp the draw start. Validation
   *  is deliberately thin - the stamp costs nothing and pays nothing on
   *  its own; all the money gates live on the loose (shotFired). A draw
   *  for a non-charge weapon, or one the player doesn't hold, is noise:
   *  ignored rather than rejected, since the loose validates again. */
  handleBowDraw(playerId: string, msg: { weaponType?: number; fireAt?: number }): void {
    const player = this.playerManager.getPlayer(playerId);
    if (!player || player.isDead || msg.weaponType === undefined) {return;}
    if (getWeaponStats(msg.weaponType)?.chargeDraw === undefined) {return;}
    if (player.weapon !== msg.weaponType) {return;} // draws only bank for the held weapon - the held-edge clears on swap
    const bias = this.deps.uplinkBiasOf?.(playerId) ?? 0;
    const stamped = typeof msg.fireAt === 'number' && Number.isFinite(msg.fireAt) ? msg.fireAt + bias : undefined;
    this.draws.set(playerId, { wt: msg.weaponType, start: stamped ?? simNow() });
    this.deps.setBowDrawing?.(playerId, true); // ground-speed tax - cleared on the loose
  }

  /** Weapon swap (held edge) or any lifecycle teardown: drop the draw so
   *  a banked full charge never survives into a later tap-loose. */
  clearDraw(playerId: string): void {
    this.draws.delete(playerId);
    this.deps.setBowDrawing?.(playerId, false);
  }

  /** The loose's charge fraction in [0,1]. New clients carry the causal
   *  draw duration on the loose itself because bowDraw and shotFired use
   *  different network lanes; older clients fall back to the stamped draw
   *  edge, then to the honest tap floor. Consumes the draw. */
  private consumeCharge(playerId: string, weaponType: number | undefined, drawMs?: number): number {
    const st = weaponType === undefined ? undefined : getWeaponStats(weaponType);
    const cd = st?.chargeDraw;
    if (cd === undefined) {return 1;}
    const d = this.draws.get(playerId);
    this.draws.delete(playerId);
    this.deps.setBowDrawing?.(playerId, false); // the loose frees the feet
    if (drawMs !== undefined && Number.isFinite(drawMs)) {
      return chargeFrac(cd, Math.max(0, Math.min(5000, drawMs)) / 1000);
    }
    if (d === undefined || d.wt !== weaponType) {return 0;}
    return chargeFrac(cd, (simNow() - d.start) / 1000);
  }

  handleShotFired(playerId: string, msg: ShotMsg): void {
    const gate = this.shotOrderGate(playerId, msg, wallNow());
    if (gate && !gate.process) {
      this.flushShotOrder(playerId, gate.st);
      return;
    }
    this.handleShotFiredNow(playerId, msg);
    if (gate) {
      gate.st.next += 1;
      this.flushShotOrder(playerId, gate.st);
    }
  }

  /** Admit only the next causal pull per player+weapon. The first stamped
   *  pull a connection shows us is the stream start - an inversion before
   *  that is unknowable - but sustained fire self-orders after it. Held
   *  claims are driven by the client's ordinary shot resends: after the
   *  wait budget we skip forward once rather than deadlock the stream. */
  private shotOrderGate(playerId: string, msg: ShotMsg, now: number): { st: { next: number; pending: Map<number, { msg: ShotMsg; firstAt: number }> }; process: boolean } | undefined {
    const seq = msg.shotSeq;
    if (seq === undefined || !Number.isSafeInteger(seq) || seq <= 0) {return undefined;}
    if (!msg.shotId) {return undefined;} // no resend driver - holding it could deadlock the stream
    const key = `${playerId}:${msg.weaponType ?? -1}`;
    let st = this.shotOrders.get(key);
    if (!st) {
      st = { next: seq, pending: new Map() };
      this.shotOrders.set(key, st);
    }
    if (seq === st.next) {return { st, process: true };}
    if (seq < st.next) {
      if (!this.shotDup(playerId, msg.shotId, now) && msg.shotId !== undefined) {
        this.hb('drop.shotOrderStale');
        this.reject(playerId, 'Shot', 'order stale', undefined, msg.weaponType, msg.shotId);
      }
      return { st, process: false };
    }
    const held = st.pending.get(seq);
    if (held) {
      if (now - held.firstAt < CombatHandler.SHOT_ORDER_WAIT_MS) {return { st, process: false };}
      st.pending.delete(seq);
      st.next = seq + 1;
      this.hb('drop.shotOrderLost');
      this.reject(playerId, 'Shot', 'order timeout', undefined, msg.weaponType, msg.shotId);
      return { st, process: false };
    }
    if (st.pending.size >= CombatHandler.SHOT_ORDER_PENDING_CAP) {
      st.next = seq + 1;
      this.hb('drop.shotOrderCap');
      this.reject(playerId, 'Shot', 'order backlog', undefined, msg.weaponType, msg.shotId);
      return { st, process: false };
    }
    st.pending.set(seq, { msg, firstAt: now });
    this.hb('shot.orderHeld');
    return { st, process: false };
  }

  private flushShotOrder(playerId: string, st: { next: number; pending: Map<number, { msg: ShotMsg; firstAt: number }> }): void {
    for (;;) {
      const held = st.pending.get(st.next);
      if (!held) {return;}
      st.pending.delete(st.next);
      st.next += 1;
      this.handleShotFiredNow(playerId, held.msg);
    }
  }

  private handleShotFiredNow(playerId: string, msg: ShotMsg): void {
    // Bloom bookkeeping consumes ONE seed per unique claim: the client
    // grows its predicted cone per pull whether the intent is accepted
    // or refused, so a reject that skipped the counter desynced every
    // later shot's jitter (the parity-dmg-echo class). Deduped replay
    // claims already paid their seed on first arrival.
    const pre = this.playerManager.getPlayer(playerId);
    if (pre && !this.shotDup(playerId, msg.shotId, wallNow())) {this.bloomTick(pre, msg, wallNow());}
    const admit = this.shotAdmit(playerId, msg);
    if (admit === null) {return;}
    const { player, now, dir, fireProjectile } = admit;
    if (this.intentFanout(playerId, player, msg, dir, now)) {
      // Intents resolved here (melee sweep, beam ticks) never reach the
      // spawn path's noteShot - stamp so a ledger resend/reclaim replay
      // carrying this shotId dedupes instead of double-adjudicating.
      this.noteShot(playerId, msg.shotId, now);
      // Intent weapons ARE fire for the decloak contract - the fanout
      // early-return used to skip the emit below, so cloaked melee and
      // lightning beams never opened the reveal window at all. Melee
      // pays a flash, not the full window: close-range commitment, not
      // sustained fire. Repair/heal beams stay silent - support work is
      // not aggression (MEND never decloaked either).
      this.emitIntentFire(playerId, msg.weaponType);
      return;
    }
    if (fireProjectile) {
      // Intents spawn real sims + broadcasts, so they need a real flood
      // gate - the fastest legit simmed weapon is ~13/s; 20/s is spam.
      if (!this.simmedFireGate(playerId, msg, now)) {return;}
    // Cosmetic relay only - throttled: a dropped relay costs a muzzle
    // flash, but a dropped intent would orphan a predicted shell.
    // The stamp lands at the relay emit below so the intent
    // fall-through shares ONE throttle per player.
    } else if (now - (this.lastFireNotify.get(playerId) ?? 0) < 50) {return;}
    this.deps.emit?.({ type: 'fire', playerId });
    // Spawn epoch from the CLAIM, not a transit heuristic: the shooter
    // reports the muzzle pos it drew from + a fireAt stamp; uplinkMs is
    // the measured claim age (also the lagS lead below).
    const spawn = this.spawnFrame(playerId, player, msg, dir);
    // Claimless pilot: a server-simmed intent spawns an authoritative
    // shell - the intent IS the whole claim; contact/blast outcomes
    // arrive as broadcasts, never as client claims. projectileCreated
    // covers observers' visuals, so the playerShot relay is skipped.
    if (fireProjectile && this.simmedShot(playerId, player, msg, { dir: dir!, ...spawn }, now, fireProjectile) === 'stop') {return;}
    this.relayShot(playerId, msg, spawn.at, now);
  }

  private emitIntentFire(playerId: string, weaponType: number | undefined): void {
    if (weaponType === WeaponType.Melee) {
      this.deps.emit?.({ type: 'fire', playerId, revealMs: MELEE_REVEAL_S * 1000 });
    } else if (weaponType === WeaponType.Lightning || weaponType === WeaponType.Shocklance) {
      this.deps.emit?.({ type: 'fire', playerId });
    }
  }

  /** Post-admission intent fanout. Chambered: ANY admitted pull (beam,
   *  melee, hitscan, or the simmed spawn, which re-checks for direct-
   *  spawn callers) fades the owner's in-flight shell before the new
   *  shot resolves - except sub-0.35s weapons, which the perk leaves
   *  untouched entirely. True = resolved as a non-spawn intent. */
  private intentFanout(playerId: string, player: PlayerState, msg: ShotMsg, dir: Vec3 | undefined, now: number): boolean {
    if ((perkMods(player.perk, player.perk2).singleChamber > 0 || (getWeaponStats(msg.weaponType)?.singleChamber ?? 0) > 0) && chamberedEligible(getWeaponStats(msg.weaponType)?.fireInterval, getWeaponStats(msg.weaponType)?.burst)) {this.deps.fizzleProjectiles?.(playerId);}
    if (msg.weaponType === WeaponType.Melee && dir) {
      this.meleeIntent(playerId, player, msg, dir);
      return true;
    }
    return this.beamIntents(playerId, player, msg, dir, now);
  }

  /** Position reports stream ~20Hz; a journal whose newest sample is
   *  older than this predates a lane stall (hidden tab, dead datagram
   *  tier) and can't verify the shooter's now. */
  private static readonly SHADOW_STALE_MS = 900;

  /** C7 derive-don't-arbitrate: when the shooter's shadow journal
   *  reaches back to the fire instant, the spawn frame is derived -
   *  the claim's pos is ignored, not bounded. A thin journal (join,
   *  reconnect, tab-resume) falls back to the gated claim; the
   *  frameThin counter says how often the fallback still carries
   *  shots. dir stays a sanitized claim either way - the journal
   *  doesn't archive aim yet. */
  private spawnFrame(playerId: string, player: PlayerState, msg: ShotMsg, dir: Vec3 | undefined): { at: Vec3; vel: Vec3 | undefined } {
    const uplinkMs = this.uplinkMsOf(playerId, msg);
    const newest = player.history[player.history.length - 1];
    if (newest && wallNow() - newest.t > CombatHandler.SHADOW_STALE_MS && msg.pos && finiteVec(msg.pos)) {
      // Shadow blind: every journal sample predates a position-lane
      // stall, so both the derived frame and claimOrigin's bound clamp
      // to where the shooter was SECONDS ago - the server shell then
      // flies a phantom arc hundreds of meters off the painted contact
      // (post-hidden-tab dmg-echoes, offM ~350). The claim pos is the
      // freshest measurement we have; the body itself stays gated by
      // the move-claim path.
      this.hb('shot.frameStale');
      return { at: { x: msg.pos.x, y: msg.pos.y, z: msg.pos.z }, vel: undefined };
    }
    // Rewind the FULL bias-corrected claim age: the backdated input
    // replay makes the shadow time-accurate, so the fire instant is
    // exactly (processing - trueUplink) back. The old subtraction of
    // transitEma double-corrected - transitEma is fed by the SAME
    // arrival-fireAt samples, so rewind collapsed to ~0 and births
    // spawned at the arrival-time position, transit-ms of shooter
    // motion ahead of the painted muzzle. What DOES need subtracting
    // is the clock bias inside the stamp (uplinkBias: client serverNow
    // error measured against the unforgeable pong channel) - the rest
    // of the age is real elapsed time the shadow must reach back.
    const rewindMs = this.lagWindowMs(playerId, msg);
    const frame = rewindFrame(player, rewindMs);
    if (frame) {
      this.hb('shot.frameDerive');
      // The claim's pos was the muzzle point (eye + dir*MUZZLE_LEAD) -
      // apply the same lead to the derived eye or the server's arc
      // starts a meter behind the shell the client painted. No dir =
      // eye it is - a derived eye still beats the gated claim.
      const eye = dir ? ((): Vec3 => {
        const l = dhypot3(dir.x, dir.y, dir.z) || 1;
        return { x: frame.at.x + (dir.x / l) * MUZZLE_LEAD, y: frame.at.y + (dir.y / l) * MUZZLE_LEAD, z: frame.at.z + (dir.z / l) * MUZZLE_LEAD };
      })() : frame.at;
      // The shadow trails client truth by transit + report cadence +
      // tick quantization - more than the EMA sees (bigSoak: 1.5-8m
      // residual after transit-shifted rewind). A claim inside the
      // physics-plausible window of the derived frame is the shooter's
      // own painted muzzle: spawning there is exact visual parity AND
      // still journal-bounded - outside the window the claim is a
      // teleport/stall and the derived frame takes the spawn whole.
      const claimAt = this.claimWithinWindow(playerId, msg, eye, frame);
      if (claimAt) {return { at: claimAt, vel: frame.vel };}
      // Muzzle-divergence forensics: the claim fell outside the plausibility
      // window, so the shell spawns at the reconstructed frame muzzle - the
      // whole arc shifts laterally by this gap and painted victims along the
      // client arc miss the server tube by exactly it. This is the lateral
      // divergence class the arc-tube closure cannot cover. Measured, not
      // guessed: the distribution decides whether the fix is widened claim
      // acceptance (union-of-evidence corridors) or shadow accuracy.
      if (msg.pos && finiteVec(msg.pos)) {
        const gap = dhypot3(msg.pos.x - eye.x, msg.pos.y - eye.y, msg.pos.z - eye.z);
        if (gap > 2) {
          logger.warn('muzzle phantom: claim outside window', { shooter: playerId,
            gap: Number(gap.toFixed(1)), winMs: Math.round((this.deps.transitOf?.(playerId) ?? 0) + 2 * (this.deps.transitVarOf?.(playerId) ?? 0) + 150),
            wt: msg.weaponType, shot: msg.shotId });
        }
      }
      return { at: eye, vel: frame.vel };
    }
    if (msg.pos !== undefined) {this.hb('shot.frameThin');}
    return { at: claimOrigin(player, uplinkMs, msg.pos), vel: undefined };
  }

  /** The shadow trails client truth by transit + report cadence +
   *  tick quantization - more than the EMA sees (bigSoak: 1.5-8m
   *  residual after transit-shifted rewind). A claim inside the
   *  physics-plausible window of the derived frame is the shooter's
   *  own painted muzzle: spawning there is exact visual parity AND
   *  still journal-bounded - outside the window the claim is a
   *  teleport/stall and the derived frame takes the spawn whole.
   *  Null = outside the window (or no claim pos). */
  private claimWithinWindow(playerId: string, msg: ShotMsg, eye: Vec3, frame: { at: Vec3; vel: Vec3 }): Vec3 | null {
    if (!msg.pos || !finiteVec(msg.pos)) {return null;}
    const speed = dhypot3(frame.vel.x, frame.vel.y, frame.vel.z);
    const winMs = (this.deps.transitOf?.(playerId) ?? 0) + 2 * (this.deps.transitVarOf?.(playerId) ?? 0) + 150;
    const bound = 1 + (speed * winMs) / 1000;
    const gap = dhypot3(msg.pos.x - eye.x, msg.pos.y - eye.y, msg.pos.z - eye.z);
    if (gap <= bound) {
      this.hb('shot.frameClaimWin');
      return { x: msg.pos.x, y: msg.pos.y, z: msg.pos.z };
    }
    this.hb('shot.frameClaimOut');
    return null;
  }

  /** Admission gates, in order: dead shooter, uplink stamp, dir
   *  sanitize, shotId dedupe, the simmed-weapon predicate, and the
   *  class lock that beams/melee can't dodge. Null = the intent is
   *  dead (verdict or silent drop already emitted). */
  private shotAdmit(playerId: string, msg: ShotMsg): { player: PlayerState; now: number; dir: Vec3 | undefined; fireProjectile: NonNullable<CombatDeps['fireProjectile']> | undefined } | null {
    const player = this.playerManager.getPlayer(playerId);
    const now = wallNow();
    // Dedupe BEFORE the dead-check: a reclaim replay arriving post-death
    // for a shot already credited must silent-drop like an alive dup -
    // rejecting it screams "predicted damage never applied" over damage
    // that was in fact applied (2026-11-14 dead-shot replay report).
    this.hb('shot.intent');
    if (this.shotDup(playerId, msg.shotId, now)) {this.hb('drop.dup'); return null;}
    // A dead-shooter claim is a client dead-gate breach - counted on the
    // handler ledger (inv stays out: handler-level tests legitimately
    // exercise this path, the breach signal is the reject verdict).
    // The death race: the pull predating the death write is a live
    // shot that outran its echo - honor it (Tribes in-flight rule).
    // fireAt rides the synced server clock, so the comparison is exact;
    // the 2s recency cap keeps an old corpse from shooting back with a
    // forged stamp while covering any honest RTT.
    if (!player) {
      this.hb('drop.deadShot');
      this.reject(playerId, 'Shot', 'shooter dead', undefined, msg.weaponType, msg.shotId);
      return null;
    }
    if (player.isDead) {
      if (!preDeathShot(player, msg, now)) {
        this.hb('drop.deadShot');
        this.reject(playerId, 'Shot', 'shooter dead', undefined, msg.weaponType, msg.shotId);
        return null;
      }
      this.hb('drop.deadShotPreDeath');
    }
    if (typeof msg.fireAt === 'number' && Number.isFinite(msg.fireAt)) {
      this.deps.uplinkNote?.(playerId, msg.fireAt, (msg as { arrivedAt?: number }).arrivedAt);
      this.hb('shot.fireAtYes');
    } else {
      // Clock-unsynced claims omit fireAt - counting the gap because a
      // silent absence starves uplinkBias, collapses lag windows, and
      // strict-refuses painted hits downstream (2026-12-12 forensics).
      this.hb('shot.fireAtNo');
    }
    const dir = msg.dir && finiteVec(msg.dir) ? msg.dir : undefined;
    const fireProjectile = dir && simmedFirePick(msg.weaponType) ? this.deps.fireProjectile : undefined;
    // Weapon gate, in order: gungame's ladder owns the check outright
    // (it crosses class tiers on purpose); every other room keeps the
    // class lock + instagib whitelist. Beams and melee can't dodge it.
    if (msg.weaponType !== undefined && !this.gateWeapon(playerId, player, msg)) {return null;}
    return { player, now, dir, fireProjectile };
  }

  /** Weapon admission: rejects + notes the breach, or holds the gun-game
   *  rung. False = rejected, caller drops the claim. */
  private gateWeapon(playerId: string, player: PlayerState, msg: ShotMsg): boolean {
    const mods = this.deps.mods?.() ?? {};
    const gg = mods.gungame === true;
    const deny = weaponDenyReason(this.deps, player, playerId, msg.weaponType!, mods, gg);
    if (deny !== null) {
      this.reject(playerId, 'Shot', deny, undefined, msg.weaponType, msg.shotId);
      return false;
    }
    if (gg) {this.deps.gunGameHeld?.(playerId, msg.weaponType!);}
    return true;
  }

  /** shotId replay gate: true when this nonce already spawned inside
   *  the dedupe window (reclaim resend = no-op, not a second shell). */
  private shotDup(playerId: string, shotId: string | undefined, now: number): boolean {
    if (!shotId) {return false;}
    const seenAt = this.seenShots.get(playerId)?.get(shotId);
    return seenAt !== undefined && now - seenAt < CombatHandler.SHOT_DEDUPE_MS;
  }

  /** Melee intent: the blast anchors at the shooter origin itself, so a
   *  forged position can't widen the arc - the old aoeShot claim carried
   *  a client position for exactly this math. WYSIWYG (2026-12-15): the
   *  client predicts contact as victim-within-MELEE_RANGE+hitRadius of
   *  the PLAYER CENTER inside a wide aim cone; anchoring the blast at
   *  the same center makes the server envelope a superset of that cone
   *  (cone subset sphere), so a painted hit can never strand outside it.
   *  The old forward-offset point (dir x reach*0.7, +1.2y) missed most
   *  facehug paints: a victim hugging beside/behind the fist's forward
   *  point passed the client cone but landed outside the offset sphere,
   *  worse after the ~115ms lag-comp rewind slid strafing victims ~1.5m
   *  further off-axis - measured 15/15 env-gate refusals in one match,
   *  1 of 9 swings paying (rim-band 25 vs painted 50/75). */
  private meleeIntent(playerId: string, player: PlayerState, msg: ShotMsg, dir: Vec3): void {
    this.clearDraw(playerId); // the swing throws the bow hand forward - no draw survives a melee lunge
    const l = dhypot3(dir.x, dir.y, dir.z) || 1;
    const mpos = claimOrigin(player, this.uplinkMsOf(playerId, msg), msg.pos);
    // The creature half of the swing pays here too - same derived
    // origin, same dir - so the client's predicted contact never
    // needs a creatureHit claim.
    // Flavor rows resolve once here - creature/ball consumers read the
    // event, never the shared row, so the pick's reach/arc/force is the
    // whole truth everywhere the swing lands. dmgScale scales the flat
    // creature damage by the flavor's player-damage ratio (mace = 1).
    const mf = isMeleeFlavor(player.meleeFlavor) ? MELEE_FLAVORS[player.meleeFlavor] : MELEE_FLAVORS.mace;
    this.deps.emit?.({ type: 'meleeSweep', playerId, pos: mpos, dir: { x: dir.x / l, y: dir.y / l, z: dir.z / l },
      reach: mf.reach, arcDot: mf.arcDot, force: mf.knockback, dmgScale: mf.damage / MELEE_FLAVORS.mace.damage });
    this.aoe.handleAOEShot(playerId, {
      type: 'aoeShot',
      position: { x: mpos.x, y: mpos.y, z: mpos.z },
      dir: { x: dir.x / l, y: dir.y / l, z: dir.z / l },
      weaponType: WeaponType.Melee, excludeTargetId: null,
    });
    const meleeWid = this.deps.widOf?.(playerId);
    const muzzle = { x: mpos.x, y: mpos.y, z: mpos.z };
    if (this.deps.earlyRelayed?.(playerId, msg.shotId)) { /* flashed at arrival */ }
    else if (meleeWid !== undefined && this.deps.wireCast) {
      this.deps.wireCast(encodeShotEv(meleeWid, msg.weaponType, muzzle, msg.dir), 'volatile', playerId);
    } else {
      this.broadcast({
        type: 'playerShot', id: playerId, weaponType: msg.weaponType,
        pos: muzzle, dir: msg.dir,
      }, playerId);
    }
  }

  /** The four beam intents - each tick IS the shot for these weapons:
   *  the room's honest ray decides the contact and the economy pays
   *  here, so neither a creatureHit claim nor a per-tick aoeShot is
   *  needed. Returns true when a flood/cadence gate ate the intent
   *  (the handler must not relay it); false lets the cosmetic tail
   *  run. weaponType is single-valued, so at most one block fires. */
  private beamIntents(playerId: string, player: PlayerState, msg: ShotMsg, dir: Vec3 | undefined, now: number): boolean {
    if (this.lightningIntent(playerId, player, msg, dir, now)) {return true;}
    if (this.shocklanceIntent(playerId, player, msg, dir, now)) {return true;}
    if (this.repairIntent(playerId, player, msg, dir, now)) {return true;}
    if (this.healBeamIntent(playerId, player, msg, dir, now)) {return true;}
    return false;
  }

  /** Shared 30/s flood gate for the beam intents - a burst of beam
   *  ticks is a flood, not a stream of shots. True = intent refused. */
  private beamFloodGate(playerId: string, now: number): boolean {
    const recent = (this.beamFireTimes.get(playerId) ?? []).filter((t): boolean => now - t < 1000);
    if (recent.length >= 30) { this.hb('drop.beamFlood'); return true; }
    recent.push(now);
    this.beamFireTimes.set(playerId, recent);
    return false;
  }

  /** Beam intent (Lightning): each tick IS the intent - the room's
   *  honest ray decides the contact and the ramp/bank economy pays
   *  here, so neither a creatureHit claim nor a per-tick aoeShot is
   *  needed. Falls through to the cosmetic playerShot relay below. */
  private lightningIntent(playerId: string, player: PlayerState, msg: ShotMsg, dir: Vec3 | undefined, now: number): boolean {
    const sweep = this.deps.beamSweep;
    if (msg.weaponType !== WeaponType.Lightning || !dir || !sweep) {return false;}
    if (this.beamFloodGate(playerId, now)) {return true;}
    player.protectedUntil = simMs(0);
    const mpos = claimOrigin(player, this.uplinkMsOf(playerId, msg), msg.pos);
    const l = dhypot3(dir.x, dir.y, dir.z) || 1;
    this.beamPay(playerId, player, sweep(playerId,
      { x: mpos.x, y: mpos.y, z: mpos.z },
      { x: dir.x / l, y: dir.y / l, z: dir.z / l }, LG_RANGE));
    return false;
  }

  /** Beam intent (Shocklance): one zap per pull-out cycle - the intent
   *  IS the shot; the honest ray resolves the contact and pays the flat
   *  lance damage. No ramp/bank economy - that's the LG's business. */
  private shocklanceIntent(playerId: string, player: PlayerState, msg: ShotMsg, dir: Vec3 | undefined, now: number): boolean {
    const sweep = this.deps.beamSweep;
    if (msg.weaponType !== WeaponType.Shocklance || !dir || !sweep) {return false;}
    const lastL = this.lastLance.get(playerId) ?? 0;
    // The gate sits 150ms UNDER the client's cadence (the old pair was
    // 1.0s client / 850ms server) - arrival jitter must never refuse a
    // shot the honest trigger just released.
    if (now - lastL < LANCE_CADENCE_S * 1000 - 150) { this.hb('drop.lanceCadence'); return true; }
    this.lastLance.set(playerId, now);
    player.protectedUntil = simMs(0);
    const mpos = claimOrigin(player, this.uplinkMsOf(playerId, msg), msg.pos);
    const l = dhypot3(dir.x, dir.y, dir.z) || 1;
    this.lancePay(playerId, player, sweep(playerId,
      { x: mpos.x, y: mpos.y, z: mpos.z },
      { x: dir.x / l, y: dir.y / l, z: dir.z / l }, LANCE_RANGE));
    return false;
  }

  /** Beam intent (Repair): same shape - the tick is the intent and the
   *  server names the weld target off the honest ray, so the per-tick
   *  `repair` claim isn't needed. Falls through to the cosmetic relay. */
  private repairIntent(playerId: string, player: PlayerState, msg: ShotMsg, dir: Vec3 | undefined, now: number): boolean {
    const { repairTarget } = this.deps;
    if (msg.weaponType !== WeaponType.Repair || !dir || !repairTarget) {return false;}
    if (this.beamFloodGate(playerId, now)) {return true;}
    const mpos = claimOrigin(player, this.uplinkMsOf(playerId, msg), msg.pos);
    const l = dhypot3(dir.x, dir.y, dir.z) || 1;
    const origin = { x: mpos.x, y: mpos.y, z: mpos.z };
    const dN = { x: dir.x / l, y: dir.y / l, z: dir.z / l };
    // Weld latch hysteresis - the heal beam's contract: keep paying the
    // latched item while it connects at the wider HOLD pad/cone; only a
    // wider miss falls through to a fresh acquire scan (which may latch
    // anything, the same item included). Items are static, so this is
    // purely an anti-flicker measure for edge-hovering aim.
    const latchId = this.repairLatch.get(playerId);
    if (latchId !== undefined) {
      const held = repairTarget(playerId, origin, dN, REPAIR_RANGE, latchId);
      if (held === latchId) {
        this.deps.repair?.(playerId, latchId);
        return false;
      }
      this.repairLatch.delete(playerId);
    }
    const id = repairTarget(playerId, origin, dN, REPAIR_RANGE);
    if (id !== null) {
      this.repairLatch.set(playerId, id);
      this.deps.repair?.(playerId, id);
    }
    return false;
  }

  /** Beam intent (HealBeam): same tick-is-intent shape, but the honest
   *  ray's first contact must be a TEAMMATE - anything earlier (enemy,
   *  creature, wall) shadows the patient and the tick pays nothing.
   *  The ammo is the shooter's own jet tank: pocket-healing a push
   *  costs the medic their climb out. healTicks paces per shooter|
   *  patient pair - the same rate law the repair beam enforces. */
  private healBeamIntent(playerId: string, player: PlayerState, msg: ShotMsg, dir: Vec3 | undefined, now: number): boolean {
    const sweep = this.deps.beamSweep;
    if (msg.weaponType !== WeaponType.HealBeam || !dir || !sweep) {return false;}
    if (this.beamFloodGate(playerId, now)) {return true;}
    const mpos = claimOrigin(player, this.uplinkMsOf(playerId, msg), msg.pos);
    const l = dhypot3(dir.x, dir.y, dir.z) || 1;
    // includeTeammates: the honest ray must CONTACT the patient - damage
    // beams skip friendly bodies, but the heal contact IS a teammate.
    const dN = { x: dir.x / l, y: dir.y / l, z: dir.z / l };
    // Hysteresis: keep paying the latched patient while it connects at
    // the wider DETACH pad; only a wider miss falls through to a fresh
    // SNAP trace (which may re-acquire anyone, latch included).
    const latchId = this.healLatch.get(playerId);
    if (latchId) {
      const lc = sweep(playerId, { x: mpos.x, y: mpos.y, z: mpos.z }, dN, HEALBEAM_RANGE, { includeTeammates: true, snapPad: HEALBEAM_DETACH, coneCos2: HEALBEAM_HOLD_COS2 });
      if (lc?.playerId === latchId && this.friendly(playerId, latchId)) {
        this.healBeamTick(playerId, latchId, now);
        return false;
      }
      this.healLatch.delete(playerId);
    }
    const c = sweep(playerId, { x: mpos.x, y: mpos.y, z: mpos.z }, dN, HEALBEAM_RANGE, { includeTeammates: true });
    if (c?.playerId && this.friendly(playerId, c.playerId)) {
      this.healLatch.set(playerId, c.playerId);
      this.healBeamTick(playerId, c.playerId, now);
    }
    return false;
  }

  /** Chamber toggle (stats.loadable): a belt press while the host
   *  weapon is held loads the shell (paying its belt charge); pressing
   *  again with the same shell chambered unloads and refunds it - the
   *  round trip is free bookkeeping, the shell was never a physical
   *  object. Client mirrors the gate in fire.ts's onBelt. */
  loadItem(playerId: string, weaponType: number): void {
    const player = this.playerManager.getPlayer(playerId);
    const spec = getWeaponStats(weaponType)?.loadable;
    if (!player || player.isDead || spec === undefined || player.weapon !== spec.into) { this.hb('drop.loadItem'); return; }
    const cost = beltThrowCost(weaponType);
    if (player.loadedShell === weaponType) {
      player.loadedShell = undefined;
      player.beltCharges = Math.min(BELT_MAX, player.beltCharges + cost);
      this.hb('loadItem.unload');
    } else if (player.loadedShell === undefined && player.beltCharges >= cost) {
      player.beltCharges -= cost;
      player.loadedShell = weaponType;
      this.hb('loadItem.load');
    } else { this.hb('drop.loadItemFull'); }
  }

  /** Magazine reload intent (reloadMult rows). The stamp is arrival
   *  MINUS the measured uplink transit: the client starts its own
   *  reload at trigger time, so both end clocks finish together and
   *  the first post-reload shot passes the spend gate instead of
   *  racing the intent's transit. The transit is server-measured
   *  (pong/claim channels), never claim-declared, so the backdate
   *  isn't a cheat lever - capped at half the reload for sanity. */
  reload(playerId: string, weaponType: number | undefined, fireAt?: number): void {
    const player = this.playerManager.getPlayer(playerId);
    if (!player || player.isDead || weaponType === undefined) { this.hb('drop.reload'); return; }
    this.clearDraw(playerId); // reload cancels the draw - the client already dropped its prediction, the shadow's speed tax dies here
    const totalS = magReloadS(weaponType);
    if (totalS <= 0) { this.hb('drop.reload'); return; }
    this.manualDetTrigger(playerId, weaponType);
    let backMs = this.deps.transitOf?.(playerId) ?? 0;
    // Per-claim age when stamped: a resend-lane reload arrives tens of ms
    // behind the transit EMA (1% loss links measure 40-100ms gaps), and the
    // client started its own reload at trigger time - the EMA-only backdate
    // finished the server mag late and rejected the first post-reload pull
    // (JP's GL reloading rejects, 2026-12-06). The stamp is bias-stripped
    // and bounded exactly like the shot window, so forging it needs the
    // pong channel poisoned first and buys at most the cap either way.
    if (fireAt !== undefined) {
      const bias = this.deps.uplinkBiasOf?.(playerId) ?? 0;
      const tvar = this.deps.transitVarOf?.(playerId) ?? 0;
      const claimAge = wallNow() - (fireAt + bias);
      const bound = Math.max(backMs + 3 * tvar + 60, 100);
      if (claimAge > backMs) {backMs = Math.min(claimAge, bound);}
    }
    const backdateS = Math.min(backMs / 1000, totalS / 2);
    if (startReload(player.ammoPool, weaponType, wallNow() / 1000 - backdateS)) { this.hb('reload'); }
  }

  /** Manual-det trigger pull (Hornet): the reload key IS the detonator.
   *  Every live stuck charge pops before the mag cycle starts, so the
   *  boom is committed ahead of the escape-window reload downtime. */
  private manualDetTrigger(playerId: string, weaponType: number): void {
    if (getWeaponStats(weaponType)?.manualDet === true) { this.deps.detonateSticks?.(playerId, weaponType); }
  }

  /** One heal tick on a resolved teammate contact: pair-paced, tank-
   *  paid, and only lands on a living patient. */
  private healBeamTick(playerId: string, patientId: string, now: number): void {
    const key = `${playerId}|${patientId}`;
    if (now - (this.healTicks.get(key) ?? -1) < HEALBEAM_MIN_TICK_S * 1000) { this.hb('drop.healPace'); return; }
    this.healTicks.set(key, now);
    if ((this.deps.energyOf?.(playerId) ?? 0) < HEALBEAM_ENERGY) { this.hb('drop.tankDry'); return; }
    this.deps.drainEnergy?.(playerId, HEALBEAM_ENERGY);
    const target = this.playerManager.getPlayer(patientId);
    if (target && !target.isDead) {
      healPool(target, HEALBEAM_PER_TICK);
      target.forceSendUntil = wallMs(wallNow() + FORCE_SEND_MS);
      this.hb('heal.beam');
    }
  }

  /** Simmed-intent flood + cadence gates. Returns false when a reject
   *  already went out (the handler must not relay the shot). */
  private simmedFireGate(playerId: string, msg: ShotMsg, now: number): boolean {
    const recent = (this.simmedFireTimes.get(playerId) ?? []).filter((t): boolean => now - t < 1000);
    if (recent.length >= 20) { this.reject(playerId, 'Shot', 'fire rate (flood)', undefined, msg.weaponType, msg.shotId); return false; }
    recent.push(now);
    this.simmedFireTimes.set(playerId, recent);
    // Per-weapon cadence law - revived from the retired shotClaims: the
    // flat 20/s flood gate alone lets a mortar (2.0s interval) claim
    // ~13 simmed shells/sec. Rolling-second bound per
    // `${playerId}:${weaponType}`; 0.85× interval slack absorbs input
    // bunching under loss, so legit burst catch-up passes.
    // The window judges the DECLARED fire instant (fireAt, client
    // server-clock estimate), never arrival time: a stall-and-drain
    // link delivers seconds of legit-paced shots in one burst, and
    // arrival judging rejected every one of them (2026-11-20 report,
    // ping>1200ms jitter spikes). fireAt clamps into [now-3s, now] - a
    // constant or deep-past stamp still crowds the same window and
    // rejects, and the 20/s flood gate above stays the spam bound.
    const interval = msg.weaponType === undefined ? undefined : WEAPON_FIRE_INTERVAL_S[msg.weaponType as WeaponType];
    if (interval !== undefined) {
      const key = `${playerId}:${msg.weaponType}`;
      const win = this.fireWindows.get(key) ?? { start: now, count: 0, lastTs: undefined, arr: [] as { t: number; id?: string }[], violations: 0 };
      this.fireWindows.set(key, win);
      const t = typeof msg.fireAt === 'number' && Number.isFinite(msg.fireAt)
        ? Math.min(Math.max(msg.fireAt, now - 3000), now)
        : now;
      win.arr = win.arr.filter((v): boolean => t - v.t < 1000 && v.t <= t);
      // A resend/wire-dup of an already-judged claim re-enters this gate
      // (noteShot only stamps spawned shells) - the same shotId must
      // count once or a retry burst inflates the window into self-rejects.
      // fireAt is the second dedupe key: a multi-lane dup whose id didn't
      // survive the lane (the cadence log's '?' entries) still collapses
      // onto its twin instead of double-counting the pull. Distinct pulls
      // never share a millisecond-stamped trigger instant in practice -
      // the fire interval is two orders of magnitude wider.
      // Stamped claims only: an unstamped claim's t is the arrival-now
      // fallback, not a trigger instant - collapsing on it merged every
      // distinct pull of a same-ms delivery burst into one window entry
      // and blinded the cadence gate entirely.
      const stamped = typeof msg.fireAt === 'number' && Number.isFinite(msg.fireAt);
      if (!win.arr.some((v): boolean => (msg.shotId !== undefined && v.id === msg.shotId) || (stamped && Math.abs(v.t - t) < 1))) {
        win.arr.push({ t, id: msg.shotId });
      }
      if (win.arr.length >= Math.ceil(1000 / (interval * 850)) + 2) {
win.violations += 1;
        // Name the colliding claims in the reject - a dup-minted pull and a
        // genuinely-fast trigger read identically without the shotIds.
        const ids = win.arr.slice(-6).map((v): string => v.id ?? '?').join(',');
        this.reject(playerId, 'Shot', `fire rate (cadence: ${win.arr.length}/s ids=${ids})`, undefined, msg.weaponType, msg.shotId);
        return false;
      }
    }
    return true;
  }

  /** Launcher recoil (howitzer): authority applies the same kick the
   *  client predicted - aimed up off dirt it's the shooter's own
   *  fall damage. Rides the impulse event so the moveSim shadow AND
   *  the sim journal see the delta, not just the wire position. */
  private emitRecoil(playerId: string, weaponType: number | undefined, base: Vec3): void {
    const recoil = weaponType === undefined ? 0 : (getWeaponStats(weaponType).recoilImpulse ?? 0);
    if (recoil > 0) {
      this.deps.emit?.({ type: 'impulse', playerId,
        dv: { x: -base.x * recoil, y: -base.y * recoil, z: -base.z * recoil }, fallBoost: 3 });
    }
  }

  /** The simmed spawn path: cost gates then shell shaping + the
   *  authoritative fireProjectile call. 'stop' = spawned or hard-
   *  rejected (handler ends); 'relay' = spawn declined, fall through
   *  to the cosmetic playerShot tail. */
  private simmedShot(playerId: string, player: PlayerState, msg: ShotMsg, aim: { dir: Vec3; at: Vec3; vel?: Vec3 }, now: number, fireProjectile: NonNullable<CombatDeps['fireProjectile']>): 'relay' | 'stop' {
    if (!this.shotCosts(playerId, player, msg, now)) {return 'stop';}
    player.protectedUntil = simMs(0); // firing breaks your own spawn shield
    const l = dhypot3(aim.dir.x, aim.dir.y, aim.dir.z) || 1;
    const base = { x: aim.dir.x / l, y: aim.dir.y / l, z: aim.dir.z / l };
    // Launcher recoil (howitzer): authority applies the same kick the
    // client predicted - aimed up off dirt it's the shooter's own
    // fall damage. Rides the impulse event so the moveSim shadow AND
    // the sim journal see the delta, not just the wire position.
    this.emitRecoil(playerId, msg.weaponType, base);
    const ndir = this.bloomAim(playerId, msg, base);
    this.noteSpawnWarp(playerId, msg, aim, base, ndir);
    const ownerVel = ownerVelOf(player, msg.vel, aim.vel, (k): void => this.hb(k));
    // Arc continuity: the fast-forward window must be the SAME window
    // the birth frame was rewound by - this claim's own measured uplink
    // age, bias-stripped. The transit EMA is a smoothed average of OTHER
    // claims: jitter skews it ±a frame either way, and every ms of
    // rewind/ff mismatch parks the server shell that many ms of flight
    // ahead/behind the painted arc PERMANENTLY (slow pellets: meters of
    // victim motion by the time the arc arrives). Per-claim is also the
    // honest anti-forgery posture - the window is exactly what this
    // claim measured, bounded by uplinkMsOf, shrunken only by the
    // server-measured clock bias.
    // lagWindowMs IS the same call the rewind made - same-signed raw,
    // same bias, clamped after the correction (see the method essay).
    const lagMs = this.lagWindowMs(playerId, msg);
    const lagS = lagMs / 1000;
    const spawn = this.loadedSpawn(player, msg);
    // Charge draw (Longbow): the server-measured fraction scales muzzle
    // speed AND damage together - speed rides the launch vector through
    // speedMult, damage through the existing dmgMult plumbing. minSpeed/
    // minDamage are absolute row values, so the multipliers are the
    // lerp endpoints normalized against the full-charge row figures.
    const cdw = getWeaponStats(spawn.wt)?.chargeDraw;
    let speedMult = 1;
    let {dmgMult} = spawn;
    if (cdw !== undefined) {
      const frac = this.consumeCharge(playerId, msg.weaponType, msg.drawMs);
      const st = getWeaponStats(spawn.wt)!;
      speedMult = (cdw.minSpeed + (st.speed - cdw.minSpeed) * frac) / st.speed;
      dmgMult *= (cdw.minDamage + (st.directDamage - cdw.minDamage) * frac) / st.directDamage;
    }
    // Tipped shell: the flat direct rides as a dmgMult addition AFTER the
    // charge scaling - payment multiplies row direct by this scale, so
    // +flat/row pays exactly charge-scaled + flat. The grenade does not
    // care how hard the string was pulled.
    if (spawn.variant === PROJVAR_TIPPED) {
      dmgMult += TIP_FLAT_DIRECT / (getWeaponStats(spawn.wt)?.directDamage ?? 1);
    }
    const biasMs = this.deps.uplinkBiasOf?.(playerId) ?? 0;
    const paintedOnly = paintedOnlyBirth(player, msg);
    if (paintedOnly) {
      this.hb('shot.paintedOnlyBirth');
      const debtMs = now - (msg.fireAt ?? now) - biasMs - lagMs;
      if (debtMs > 150) {
        logger.warn('painted-only shell birth', { playerId, shot: msg.shotId, wt: spawn.wt,
          lagMs: Number(lagMs.toFixed(1)), debtMs: Number(debtMs.toFixed(1)) });
      }
    }
    const id = fireProjectile(playerId, spawn.wt,
      { x: aim.at.x, y: aim.at.y, z: aim.at.z },
      ndir,
      ownerVel, { shotId: msg.shotId, lagS, fireAt: msg.fireAt, fireWallAt: typeof msg.fireAt === 'number' ? msg.fireAt + biasMs : undefined, dmgMult, speedMult, variant: spawn.variant, paintedOnly });
    // '' = stillborn: the shell died inside its birth fast-forward
    // (point-blank contact in the uplink window). detonate() already
    // emitted the gone edge that reconciles the shooter's predicted
    // shell - resolved, not refused. noteShot stamps it anyway: the
    // dedupe ledger is not claim credit, and an unstamped stillborn
    // re-admits every client resend as a fresh counted arrival -
    // each one heating the flood/cadence windows and re-running the
    // spawn until legit close-range fire rejects as 'fire rate
    // (flood)' (2026-12-06 chaingun point-blank cascade).
    if (id !== null) {
      this.noteShot(playerId, msg.shotId, now);
      this.hb('shot.serverSim');
      if (msg.weaponType !== undefined) {weaponStats.recordShot(this.deps.mode ?? '', `w${msg.weaponType}`);}
      return 'stop';
    }
    // spawn() declined - a silent no-spawn leaves a predicted shell
    // waiting forever. Hitscan-class (speed<=0) never owns a shell:
    // its damage settled in the beam intent above, and the reject
    // would misreport a refused shot, so it falls through to relay.
    const hs = msg.weaponType === undefined ? undefined : getWeaponStats(msg.weaponType);
    if (hs === undefined || hs.speed > 0) {this.reject(playerId, 'Shot', 'spawn refused', undefined, msg.weaponType, msg.shotId);}
    return 'relay';
  }

  /** Spawn-shaping forensics: the claim->spawn deltas are the honest-miss
   *  autopsy - a painted replica contact vs the arc the server actually
   *  flew. bloomAim rotating the dir or claimOrigin clamping the point
   *  shifts the whole shell arc; counters give the population, the
   *  throttled sample names a shotId to pair with the client's echo. */
  private noteSpawnWarp(playerId: string, msg: ShotMsg, aim: { dir: Vec3; at: Vec3 }, base: Vec3, ndir: Vec3): void {
    const warpDeg = Math.acos(Math.min(1, Math.max(-1, base.x * ndir.x + base.y * ndir.y + base.z * ndir.z))) * 57.29577951308232;
    const ogap = msg.pos ? dhypot3(aim.at.x - msg.pos.x, aim.at.y - msg.pos.y, aim.at.z - msg.pos.z) : 0;
    // Bloom rotation is SHARED - the client prediction draws the same
    // seeded coneDir (fire.ts), so a jitter inside this shot's cone
    // radius is parity-perfect by design, not warp. Warp is rotation
    // BEYOND the cone (or any rotation on a bloomless weapon) - that's
    // a client/server seed or radius desync.
    const coneDeg = (this.bloomPre.get(msg)?.radius ?? 0) * 57.29577951308232;
    if (warpDeg - coneDeg > 0.5 || ogap > 1.5) {
      this.hb('shot.spawnWarp');
      this.rejectWarn(`${playerId}:spawnWarp`, `spawn warp: ${playerId} shot=${msg.shotId ?? '?'} dirDeg=${warpDeg.toFixed(2)} originGap=${ogap.toFixed(1)}`);
    }
  }

  /** Chambered shell (stats.loadable): a belt item rammed into the
   *  host weapon claims AS the host but spawns the loaded type -
   *  javelin out of a BoltLauncher at dmgMult direct. Consumed by this
   *  shot only; a weapon the row doesn't declare can't fire it, so
   *  holstering keeps the chamber until swap-back (or unload). */
  private loadedSpawn(player: PlayerState, msg: ShotMsg): { wt: NonNullable<ShotMsg['weaponType']>; dmgMult: number; variant: number } {
    const ld = player.loadedShell;
    if (ld !== undefined) {
      const lspec = getWeaponStats(ld)?.loadable;
      if (lspec !== undefined && lspec.into === msg.weaponType) {
        player.loadedShell = undefined;
        // tip inversion: no substitution - the host spawns its OWN shell
        // stamped tipped; the payload rides the variant (blast) and the
        // dmgMult addition (flat direct) downstream.
        if (lspec.tip === true) {return { wt: msg.weaponType!, dmgMult: 1, variant: PROJVAR_TIPPED };}
        return { wt: ld, dmgMult: lspec.dmgMult ?? 1, variant: PROJVAR_LOADED };
      }
    }
    return { wt: msg.weaponType!, dmgMult: 1, variant: 0 };
  }

  /** Cost gates for a simmed intent - belt charges, jet-tank energy,
   *  pool ammo, grounded-only. False = a reject already went out. */
  private shotCosts(playerId: string, player: PlayerState, msg: ShotMsg, now: number): boolean {
    // Belt throws pay the same charge the spawn claim would deduct -
    // skipping it would make free ordnance a forged intent away.
    if (msg.weaponType !== undefined && BELT_THROW_WEAPONS.has(msg.weaponType)) {
      const cost = beltThrowCost(msg.weaponType);
      // Silent drops orphan the shooter's predicted shell - it binds
      // nothing and reads as a ghost hit. Verdict back so the ledger
      // closes instead of waiting out the bind grace.
      if (player.beltCharges < cost) { this.hb('drop.beltDry'); this.reject(playerId, 'Shot', 'belt charges dry', undefined, msg.weaponType, msg.shotId); return false; }
      player.beltCharges -= cost;
    }
    // Energy-paid weapons (Blaster): the jet tank IS the magazine -
    // one shared cost formula (payShotCost) so bots, clients and the
    // server never disagree on the bill. Verdict back so the shooter's
    // predicted bolt doesn't ghost.
    if (!payShotCost(msg.weaponType, playerId,
      (id): number | null => this.deps.energyOf?.(id) ?? 0,
      (id, n): void => this.deps.drainEnergy?.(id, n))) {
      this.hb('drop.tankDry'); this.reject(playerId, 'Shot', 'energy dry', undefined, msg.weaponType, msg.shotId); return false;
    }
    if (!this.checkAmmo(playerId, player, msg, now)) {return false;}
    // Deploy weapons (howitzer): grounded and not skiing, or the pull
    // is dead - the predicted gate is on the same row, so a refused
    // intent never costs ammo either way.
    const st = msg.weaponType === undefined ? undefined : getWeaponStats(msg.weaponType);
    if (st?.groundedOnly && (!(this.deps.groundedOf?.(playerId) ?? false) || player.skiing !== 0)) {
      this.hb('drop.notGrounded'); this.reject(playerId, 'Shot', 'needs ground', undefined, msg.weaponType, msg.shotId); return false;
    }
    return true;
  }

  private noteAmmoDebit(player: PlayerState, weaponType: number | undefined, shotId: string | undefined): void {
    if (weaponType === undefined || shotId === undefined) {return;}
    const log = player.ammoDebitLog.get(weaponType) ?? [];
    log.push(shotId);
    if (log.length > 32) {log.shift();}
    player.ammoDebitLog.set(weaponType, log);
  }

  private poolWeaponType(weaponType: number | undefined): number | undefined {
    if (weaponType === undefined) {return undefined;}
    return (getWeaponStats(weaponType)?.ammoCap ?? 0) > 0 ? weaponType : undefined;
  }

  /** Pool ammo gate (PlasmaGun pilot + mag rows): lazy fractional regen
   *  on the claim's own arrival clock - a dry pool rejects the intent
   *  and the verdict closes the shooter's predicted ledger instead of
   *  ghosting a bolt. False = a reject already went out. */
  private checkAmmo(playerId: string, player: PlayerState, msg: ShotMsg, now: number): boolean {
    // Ammo is a time-based ledger, so it must debit the stamped trigger
    // instant, not the jittered arrival instant. The stamp is bias-
    // corrected and bounded to the same 3s claim window the cadence law
    // already trusts; backwards stamps cannot farm regen because accrual
    // is monotone inside the pool cell.
    const bias = this.deps.uplinkBiasOf?.(playerId) ?? 0;
    const debitMs = typeof msg.fireAt === 'number' && Number.isFinite(msg.fireAt)
      ? Math.min(Math.max(msg.fireAt + bias, now - 3000), now)
      : now - this.lagWindowMs(playerId, msg);
    const debitS = debitMs / 1000;
    const poolWt = this.poolWeaponType(msg.weaponType);
    if (poolWt !== undefined) {this.hb(`ammoPool.wt${poolWt}`);}
    if (msg.weaponType === undefined) {return true;}
    if (spendAmmo(player.ammoPool, msg.weaponType, debitS, AMMO_AUTHORITY_SLACK_S)) {
      this.noteAmmoDebit(player, poolWt, msg.shotId);
      return true;
    }
    // Mag weapons: a dry trigger pull IS the auto-reload signal - the
    // client starts its own reload on the same edge, so mirroring it
    // here keeps both ends convergent even when the explicit reload
    // intent was lost. Stamped at arrival (no transit backdate - this
    // is the fallback path, not the primary signal).
    const mag = magReloadS(msg.weaponType) > 0;
    // 'reloading' vs 'ammo dry' matter apart in the reject tally: the
    // first is lane-skew/reorder noise around a legit reload, the
    // second is a real ledger desync. Read BEFORE the auto-start
    // below or every dry reports as reloading.
    const why = mag && reloadOf(player.ammoPool, msg.weaponType, debitS) !== undefined ? 'reloading' : 'ammo dry';
    if (mag) {startReload(player.ammoPool, msg.weaponType, debitS);}
    this.hb('drop.ammoDry');
    if (poolWt !== undefined) {this.hb(`drop.ammoDry.wt${poolWt}`);}
    this.reject(playerId, 'Shot', why, undefined, msg.weaponType, msg.shotId); return false;
  }

  /** Server-owned bloom cone (chaingun): the client claims a RAW aim
   *  dir - we draw the seeded cone its predicted shell used, so a
   *  forged "center" claim still lands inside the same scatter.
   *  No shotId = no shared seed = no cone (old clients, relays). */
  private bloomAim(playerId: string, msg: ShotMsg, base: Vec3): Vec3 {
    const pre = this.bloomPre.get(msg);
    let ndir = base;
    if (pre && pre.radius > 0) {
      // Server-side sequence seed, NOT the claimed shotId - a client
      // that brute-forces favorable seeds gains nothing (the CSGO
      // random_seed hole). It predicts the same counter per pull.
      const [u1, u2] = jitter01(idSeed(playerId) ^ pre.seq);
      ndir = coneDir(base, u1 * Math.PI * 2, Math.sqrt(u2) * pre.radius);
    }
    return ndir;
  }

  /** Per-claim bloom bookkeeping: radius/seed stashed for bloomAim,
   *  the cone itself decayed→grown→stamped exactly like the client's
   *  per-pull prediction. Runs once per unique shot claim. */
  private readonly bloomPre = new WeakMap<ShotMsg, { radius: number; seq: number }>();
  private bloomTick(player: PlayerState, msg: ShotMsg, now: number): void {
    if (msg.weaponType === undefined) {return;}
    const st = getWeaponStats(msg.weaponType);
    if (!(st.bloomMax || st.spreadBase)) {return;}
    // Decay measures the STAMPED trigger instant, not claim arrival: on
    // a jittered uplink an arrival gap > fireInterval bled the cone
    // while the trigger was still held (the client never lazy-decays
    // mid-hold), and every echo then healed bloom down - the mid-burst
    // reset. Two corrections keep the stamp truthful on real links:
    // uplinkBias strips the client clock error the pong channel measured
    // (an ahead-clock stamps the future), and the future clamp carries
    // slack instead of collapsing to `now` - a hard clamp re-imposes
    // arrival judging on every stamp that lands even 1ms fast, which is
    // half of them once the clock feedback converges (RTT/2 noise never
    // dies), and arrival judging IS the bleed this gate exists to kill.
    // Forgery buys nothing either way: bloom only shrinks on real quiet
    // time, and a future stamp cannot manufacture it.
    const bias = this.deps.uplinkBiasOf?.(player.id) ?? 0;
    const stamped = msg.fireAt === undefined ? now : msg.fireAt + bias;
    const fireS = Math.min(stamped, now + CombatHandler.BLOOM_STAMP_SLACK_MS) / 1000;
    const bs = bloomRadius(player.bloom, player.bloomAt, msg.weaponType, fireS);
    this.bloomPre.set(msg, { radius: bs.radius, seq: player.bloomSeq });
    player.bloomSeq += 1;
    player.bloom = bloomGrow(bs.bloom, msg.weaponType);
    // Stamped claims can reorder across the wire; a backward stamp must
    // not inflate the NEXT claim's gap into phantom decay.
    player.bloomAt = Math.max(player.bloomAt, fireS);
  }

  /** shotId → spawn bookkeeping: dedupe record, stale-entry trim,
   *  64-entry cap. */
  private noteShot(playerId: string, shotId: string | undefined, now: number): void {
    if (!shotId) {return;}
    let seen = this.seenShots.get(playerId);
    if (!seen) {seen = new Map(); this.seenShots.set(playerId, seen);}
    for (const [k, t] of seen) {if (now - t >= CombatHandler.SHOT_DEDUPE_MS) {seen.delete(k);}}
    seen.set(shotId, now);
    if (seen.size > 64) {seen.delete(seen.keys().next().value!);}
  }

  /** The cosmetic relay tail: one 50ms throttle per player shared by
   *  the intent fall-through and refused spawns, then wireCast when a
   *  wireId exists else the playerShot broadcast. pos.y IS the eye
   *  (screen center) - the muzzle relays right off it, Quake-style,
   *  no bump (a +1.6 would double-offset over the crosshair). */
  private relayShot(playerId: string, msg: ShotMsg, at: Vec3, now: number): void {
    // Same 50ms cosmetic gate for the intent fall-through: a refused
    // spawn relaying every claim would spam the room (claimless combat
    // moved simmed weapons off the else-branch throttle).
    if (now - (this.lastFireNotify.get(playerId) ?? 0) < 50) {return;}
    this.lastFireNotify.set(playerId, now);
    const shotWid = this.deps.widOf?.(playerId);
    if (this.deps.earlyRelayed?.(playerId, msg.shotId)) {return;} // flashed at arrival
    if (shotWid !== undefined && this.deps.wireCast) {
      this.deps.wireCast(encodeShotEv(shotWid, msg.weaponType, { x: at.x, y: at.y, z: at.z }, msg.dir), 'volatile', playerId);
    } else {
      this.broadcast({
        type: 'playerShot', id: playerId, weaponType: msg.weaponType,
        pos: { x: at.x, y: at.y, z: at.z }, dir: msg.dir,
      }, playerId);
    }
  }

  /** Slam landing intent - the client's dive speed is never trusted;
   *  power comes off the move shadow's own velocity (the landing claim
   *  lands while the pre-impact speed is still the freshest sample).
   *  Position gets a loose plausibility gate against the shadow - a
   *  slam teleported across the map is rejected, not adjudicated. */
  handleSlam(playerId: string, msg: Extract<ClientMessage, { type: 'slam' }>): ClaimVerdict {
    const player = this.playerManager.getPlayer(playerId);
    if (!player || player.isDead) { this.hb('drop.deadSlam'); return 'shooter dead'; }
    if (!Number.isFinite(msg.position.x + msg.position.y + msg.position.z)) { this.hb('drop.slamNonFinite'); return 'landing non-finite'; }
    const dx = msg.position.x - player.position.x, dy = msg.position.y - player.position.y, dz = msg.position.z - player.position.z;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > 60 * 60) { this.hb('drop.slamFar'); this.reject(playerId, 'Slam', `landing ${Math.sqrt(d2).toFixed(0)}m from shadow`, undefined, WeaponType.Slam); return `landing ${Math.sqrt(d2).toFixed(0)}m from shadow`; }
    const speed = dhypot3(player.velocity.x, player.velocity.y, player.velocity.z);
    const power = Math.min(Math.max((speed - 30) / 50, 0.2), 1.8);
    this.blast.serverBlast(playerId, msg.position, WeaponType.Slam, null, { power });
    this.hb('slam.server');
    return true;
  }

  handleAOEShot(playerId: string, msg: Extract<ClientMessage, { type: 'aoeShot' }>): void {
    if (this.playerManager.getPlayer(playerId)?.isDead) {
      this.hb('drop.deadShooter');
      this.notifyDrop(playerId, 'AOE', 'shooter dead', undefined, msg.weaponType, msg.shotId);
      return;
    }
    if (typeof msg.fireAt === 'number' && Number.isFinite(msg.fireAt)) {this.deps.uplinkNote?.(playerId, msg.fireAt, (msg as { arrivedAt?: number }).arrivedAt);}
    this.deps.emit?.({ type: 'fire', playerId });
    this.aoe.handleAOEShot(playerId, msg);
  }

  /** Server-owned blast - the room's projectile/deployable sims decided
   *  where this pops, so the shooter-distance sanity check doesn't apply. */
  serverBlast(ownerId: string, position: Vec3, weaponType: number, excludeTargetId?: string | null, opts?: { shotId?: string; attribWeaponType?: number; power?: number; air?: number; radiusScale?: number; vel?: Vec3; dmgScale?: number; staticBlast?: boolean; stuckVictim?: string }): void {
    this.blast.serverBlast(ownerId, position, weaponType, excludeTargetId, opts);
  }

  retroSplashVictim(ownerId: string, targetId: string, blast: { pos: Vec3; weaponType: number; attribWeaponType?: number; radiusScale: number; dmgScale?: number; shotId?: string; air?: number; vel?: Vec3; stuckVictim?: string }): boolean {
    return this.blast.retroSplashVictim(ownerId, targetId, blast);
  }

  /** Rope-dart contact - the projectile sim resolved the hook's connect
   *  point; blast owns the impulse. */
  grapple(ownerId: string, anchor: Vec3, victimId: string | null): void {
    this.blast.grapple(ownerId, anchor, victimId);
  }

  // Client-reported environmental damage (crawler pounces, etc.) - self-only,
  // clamped so it can never be aimed at another player or one-shot anyone.
  handleEnvironmentDamage(playerId: string, msg: Extract<ClientMessage, { type: 'environmentDamage' }>): ClaimVerdict {
    return handleEnvironmentDamage(this, playerId, msg);
  }

  /** Heal claim cadence gate - see envClaims.handleHeal. */
  lastHeal = new Map<string, number>();
  /** Per-attacker env-splash credit clock - see envClaims EnvHost. */
  lastEnvCredit = new Map<string, number>();

  // Client-claimed heal - self-only; team-mode needs a server-granted
  // credit, elsewhere the claim stays free-form.
  handleHeal(playerId: string, msg: Extract<ClientMessage, { type: 'heal' }>): ClaimVerdict {
    return handleHeal(this, playerId, msg);
  }

  handleProjectileDestroy(playerId: string, msg: Extract<ClientMessage, { type: 'projectileDestroy' }>): void {
    // Every shell is server-simmed - the sim owns its lifecycle end to
    // end, so a client projectileDestroy can never be legal. Drop it
    // (heartbeat so a forged client shows in the health map).
    this.hb('drop.destroy');
    logger.debug(`projectileDestroy dropped - shells are server-owned`, { playerId, projectileId: msg.projectileId, shotId: msg.shotId });
  }

  // One funnel for the hit-or-kill outcome: broadcast the damage, or credit
  // the kill and start the respawn timer. Keeps the three damage paths in
  // lockstep - a fix here can't drift between shot/AOE/environment.
  /** Server-bot hitscan - no wire claim to validate, the server IS the
   *  shooter, so this goes straight to damage. Distance/hit-chance live in
   *  ServerBots; this just runs the shared outcome funnel so bot kills,
   *  knockback bookkeeping and respawns match player-caused ones. */
  /** Server-owned sentry hit - owner is the shooter for scoring/friendly
   *  checks, but the sim drives the trigger, not a client claim. */
  /** Server-owned mine blast - owner is the shooter for scoring/friendly
   *  checks, but the sim decided to detonate. Position check skipped: the
   *  blast center is the mine's own spot, not the owner's. */
  mineBlast(ownerId: string, pos: Vec3, maxDamage: number, radius: number, knockback: number): void {
    this.blast.mineBlast(ownerId, pos, maxDamage, radius, knockback);
  }

  /** Single-target server-authored hits (bot shots, sentry bolts, creature
   *  bites) share one funnel: target liveness, optional friendly gate, dd
   *  multiplier off the shooter, applyDamage + forceSend + applyHit.
   *  'environment' = no shooter, no friendly check - a crawler bites
   *  whoever it landed on. */
  /** The submerged-victim direct-damage dial. Reads the victim's live
   *  position: direct payments judge contact truth, not a rewind ghost,
   *  and the tax is about where the body IS. Two water rules:
   *  - kinetic rounds die in water within a meter or two -> x0.5
   *  - the lightning gun is the classic electrocution trope: water
   *    conducts, a submerged victim takes the BONUS instead of the tax */
  private waterTax(target: PlayerState, weapon?: number): number {
    const domes = this.deps.waterDomes?.();
    if (!domes || domes.length === 0 || !waterSubmerged(target.position, domes)) {return 1;}
    return weapon === WeaponType.Lightning ? WATER_SHOCK_TAKEN : WATER_KINETIC_TAKEN;
  }

  serverHit(
    ownerId: string, targetId: string, damage: number, label: string,
    opts: { hb?: string; weapon?: number; shotId?: string; air?: number; gd?: number; direct?: boolean; lane?: string } = {},
  ): void {
    const target = this.playerManager.getPlayer(targetId);
    if (!target || target.isDead) { this.hb('drop.deadTarget'); return; }
    if (ownerId !== 'environment' && this.friendly(ownerId, targetId)) { this.hb('drop.friendly'); return; }
    if (opts.hb) {this.hb(opts.hb);}
    const owner = ownerId === 'environment' ? null : this.playerManager.getPlayer(ownerId);
    // The water kinetic tax rides the multiplication: bullets, beams
    // and shell bodies die in water within a meter or two (a .50cal
    // spends all its energy in the first three feet), so a submerged
    // victim pays half on every non-blast funnel. Blast never rides
    // serverHit - it takes the flat-shock amplification instead.
    const dmg = damage * (owner ? this.ddMult(owner) : 1) * this.waterTax(target, opts.weapon);
    const result = this.playerManager.applyDamage(targetId, dmg);
    target.forceSendUntil = wallMs(wallNow() + FORCE_SEND_MS);
    this.applyHit(ownerId, targetId, dmg, result, { label, weapon: opts.weapon, shotId: opts.shotId, air: opts.air, gd: opts.gd, direct: opts.direct, lane: opts.lane });
  }

  /** Beam tick payout - the contact is already the honest earliest, so
   *  this only runs the economy: player victims ride ChargeBank like a
   *  bot beam (ramp → tick → bank → serverHit); creatures bank their
   *  withheld charge on a per-creature map and pop it on a beam kill,
   *  the same corpse-burst players get. */
  private creatureCharge = new Map<string, { charge: number; t: number }>();

  /** Lightning-gun tick on a player contact: ramp damage with the
   *  charge-bank economy; igun pays the direct law on ticks too - the
   *  beam economy is its own funnel, so the x10 lands here, not in
   *  roomDirectDamage. */
  private beamPayPlayer(playerId: string, player: PlayerState, c: BeamContact): void {
    const n = this.chargeBank.step(playerId, c.playerId!);
    const victim = this.playerManager.getPlayer(c.playerId!);
    const scale = c.dmgScale ?? 1;
    const dmg = lgTickDamage(n) * blastPairedDirect(perkMods(player.perk, player.perk2).directDamage, getWeaponStats(WeaponType.Lightning)?.aoeRadius) * scale
      * (this.deps.mods?.().igun === true ? IGUN_DIRECT_MULT : 1);
    if (victim && !victim.isDead && !this.friendly(playerId, c.playerId!)) {
      this.chargeBank.bank(victim, this.chargeBank.withheldFor(n) * scale);
    }
    this.serverHit(playerId, c.playerId!, dmg, 'Lightning', { hb: 'beam.lg', weapon: WeaponType.Lightning, gd: c.gd });
  }

  private beamPay(playerId: string, player: PlayerState, c: BeamContact | null): void {
    if (!c) {return;}
    if (c.water) {this.electrifyWater(playerId, player, c.water); return;}
    if (c.playerId) {this.beamPayPlayer(playerId, player, c); return;}
    const s = c.dmgScale ?? 1;
    if (c.ballId !== undefined) {this.creatureTick(playerId, 'ball', c.ballId, c.contact, s);}
    if (c.crawlerId !== undefined) {this.creatureTick(playerId, 'crawl', c.crawlerId, c.contact, s);}
    if (c.chainBallId !== undefined && c.chainContact) {this.creatureTick(playerId, 'ball', c.chainBallId, c.chainContact, LG_CHAIN_DMG_SCALE * s);}
    if (c.chainCrawlerId !== undefined && c.chainContact) {this.creatureTick(playerId, 'crawl', c.chainCrawlerId, c.chainContact, LG_CHAIN_DMG_SCALE * s);}
  }

  /** The discharge: the beam died at the dome surface, so the whole
   *  volume conducts - every submerged body eats the tick, the shooter
   *  included (firing lightning underwater is the classic mistake).
   *  Teammates ride the same friendly gate splash does. The damage
   *  climbs the same ramp economy a held beam does, keyed to a fixed
   *  target id so sweeping dome to dome keeps the ramp. serverHit
   *  applies WATER_SHOCK_TAKEN on top because every victim IS wet. */
  private electrifyWater(playerId: string, player: PlayerState, dome: { x: number; y: number; z: number; r: number }): void {
    const n = this.chargeBank.step(playerId, 'water');
    const dmg = lgTickDamage(n) * blastPairedDirect(perkMods(player.perk, player.perk2).directDamage, getWeaponStats(WeaponType.Lightning)?.aoeRadius)
      * (this.deps.mods?.().igun === true ? IGUN_DIRECT_MULT : 1);
    for (const [pid, victim] of this.playerManager.getAllPlayers()) {
      if (victim.isDead || this.friendly(playerId, pid)) {continue;}
      if (!waterSubmerged(victim.position, [dome])) {continue;}
      this.serverHit(playerId, pid, dmg, 'Lightning', { hb: 'beam.shock', weapon: WeaponType.Lightning });
    }
  }

  /** Shocklance - flat zap on the swept contact: player pays
   *  directDamage (perk-scaled), creatures take the same number through
   *  the standard hit deps. No ramp - the cadence gate IS the economy. */
  private lastLance = new Map<string, number>();

  private lancePay(playerId: string, player: PlayerState, c: BeamContact | null): void {
    if (!c) {return;}
    const stats = getWeaponStats(WeaponType.Shocklance);
    const dmg = stats.directDamage * perkMods(player.perk, player.perk2).directDamage * (c.dmgScale ?? 1);
    if (c.playerId) {
      this.serverHit(playerId, c.playerId, dmg, 'Shocklance', { hb: 'beam.lance', weapon: WeaponType.Shocklance, gd: c.gd });
      return;
    }
    if (c.ballId !== undefined) {this.deps.ballHit?.(playerId, c.ballId, dmg);}
    if (c.crawlerId !== undefined) {this.deps.crawlerHit?.(playerId, c.crawlerId, dmg);}
  }

  private creatureTick(playerId: string, kind: 'ball' | 'crawl', id: number, at: Vec3, scale: number): void {
    const key = `${kind}:${id}`;
    const n = this.chargeBank.step(playerId, key);
    const nowS = simNow() / 1000;
    const prev = this.creatureCharge.get(key);
    const acc = (prev ? lgChargeAt(prev.charge, prev.t, nowS) : 0)
      + this.chargeBank.withheldFor(n) * scale * LG_POP_CHARGE_MULT;
    this.creatureCharge.set(key, { charge: acc, t: nowS });
    if (this.creatureCharge.size > 64) {
      for (const [k, e] of this.creatureCharge) {
        if (nowS - e.t > 30) {this.creatureCharge.delete(k);}
      }
    }
    const verdict = kind === 'ball'
      ? this.deps.ballHit?.(playerId, id, lgTickDamage(n) * scale)
      : this.deps.crawlerHit?.(playerId, id, lgTickDamage(n) * scale);
    if (verdict?.killed) {
      this.creatureCharge.delete(key);
      if (acc > 0) {this.blast.pop(playerId, at, acc);}
      this.hb('beam.kill');
    }
  }

  /** Deliberate respawn (the client's K bind) - routed through the same
   *  self-hit funnel as a self-frag so the kill feed, corpse charge-pop,
   *  respawn timer, and any pending class/perk all behave identically.
   *  Damage is far over the kill line on purpose: shield/regen buffs
   *  shouldn't half-eat a player's own respawn request. */
  respawnRequest(id: string, hold = false, reviveOnly = false): void {
    const p = this.playerManager.getPlayer(id);
    if (p?.isDead) {
      // Dead press releases a die-and-spectate hold - it never skips a
      // live countdown (a click-beats-timer hole made the delay decorative).
      this.respawner.respawnNow(id);
      return;
    }
    // A dead-state press landing in an ALIVE window is liveness desync,
    // never suicide intent (the presser can't mean "kill me" - they
    // already think they're dead). The dead-click/K path marks presses
    // reviveOnly; without this guard every reconnect flap ended in a
    // phantom self-frag the instant the user touched the mouse.
    if (reviveOnly) {return;}
    // Arm BEFORE the kill so the timer the death schedules inherits it.
    if (hold) {this.respawner.hold(id);}
    this.serverHit(id, id, 99_999, 'Respawn', { hb: 'respawn.req' });
  }

  /** Server-authored creature bite (CreatureSim). */
  crawlerAttack(targetId: string, damage: number, species = 'crawler', from?: { x: number; y: number; z: number }): void {
    crawlerAttack(this, targetId, damage, species, from);
  }

  turretAttack(ownerId: string, targetId: string, damage: number): void {
    this.serverHit(ownerId, targetId, damage, 'Turret hit');
  }

  botAttack(shooterId: string, targetId: string, weaponType: number, airtime?: number, opts: { shotId?: string; gd?: number; dmgScale?: number } = {}): void {
    botAttack(this, shooterId, targetId, weaponType, airtime, opts);
  }

  // Double-damage pickup: multiplies OUTGOING damage while the buff lasts.
  // Applies to every path that already routes through applyHit.
  ddMult(shooter: PlayerState): number {
    return shooter.ddUntil > simNow() ? POWERUP.ddMult : 1;
  }

  applyHit(shooterId: string, targetId: string, damage: number, result: { killed: boolean; newHealth: number; newArmor: number; endedStreak?: number }, opts: { label: string; extra?: Record<string, unknown>; weapon?: number; shotId?: string; air?: number; gd?: number; direct?: boolean; lane?: string; br?: number }): void {
    if (opts.shotId !== undefined && damage > 0) {
      const now = wallNow();
      const key = `${shooterId}|${targetId}|${opts.shotId}`;
      if (opts.direct === true) {
        this.exactDirectPaid.set(key, now);
        while (this.exactDirectPaid.size > 200) {
          const first = this.exactDirectPaid.entries().next().value as [string, number] | undefined;
          if (first === undefined || now - first[1] <= EXACT_PAID_HORIZON_MS) {break;}
          this.exactDirectPaid.delete(first[0]);
        }
      }
      if (opts.lane === 'splash') {
        this.exactSplashPaid.set(key, now);
        while (this.exactSplashPaid.size > 400) {
          const first = this.exactSplashPaid.entries().next().value as [string, number] | undefined;
          if (first === undefined || now - first[1] <= EXACT_PAID_HORIZON_MS) {break;}
          this.exactSplashPaid.delete(first[0]);
        }
      }
    }
    this.hitLedger.applyHit(this, shooterId, targetId, damage, result, opts);
  }

  // Spree callouts ride matchNotice (system chat line). killTotal()===1 pins
  // first blood exactly - stats are wiped at match boundaries, so a 1 can
  // only mean the opening frag.


  /** Room teardown - pending respawns and queued taunts die with the
   *  room or a hibernating room fires broadcasts into an empty world. */
  dispose(): void {
    this.respawner.dispose();
    this.killFeed.dispose();
  }

  /** Typing-beat delay - a scenario test steps sim-time only, so it
   *  stubs this to 0 to see taunts inside the frag loop. */
  static tauntDelayMs: () => number = (): number => 1200 + tauntRand() * 1800;

  ensureRespawn(playerId: string): void {
    this.respawner.ensure(playerId);
  }

  ensureRespawnScheduled(playerId: string): void {
    this.respawner.ensureScheduled(playerId);
  }
}
