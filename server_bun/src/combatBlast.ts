import type { AimGhostReport, ServerMessage, Vec3, PlayerState } from './types.ts';
import type { PlayerManager } from './PlayerManager.ts';
import { WORLD_MODEL, eventPayload } from '../../shared/worldModel.ts';
import { MELEE_ARC_DOT,type WeaponStats, getWeaponStats, WeaponType, ARMORNADE_ARMOR, HEALNADE_HEAL, CONC_JET_DRAIN, IGUN_AOE_MULT, SMOKE_CLOAK_S} from '../../shared/weapons.ts';
import { healPool } from './healPool.ts';
import { perkMods } from '../../shared/perks.ts';
import { classMass } from '../../shared/botClasses.ts';
import { aoeDamage, aoeImpulseT1At, t1Minbox, KNOCKBACK_SCALE, BLAST_IMPULSE_MAX, LG_POP_DMG_CAP, LG_POP_RADIUS_MIN, LG_POP_RADIUS_MAX, SELF_SPLASH_MAX } from '../../shared/combat.ts';
import { STATUS } from '../../shared/status.ts';
import { POWERUP } from '../../shared/pickups.ts';
import {type ColliderIndex, blastOccluded} from '../../shared/solidWorld.ts';
import { waterSubmerged, type WaterDome } from '../../shared/deployItems.ts';
import type { StructureCollider } from '../../shared/ballSim.ts';
import { rewindPos, shooterTransitMs } from './claimLedger.ts';
import { renderLagOf, renderLagBoundOf } from './rewind.ts';
import { simNow, simMs } from './simClock.ts';
import { wallNow, wallMs } from './wallClock.ts';
import { aimGhostFresh } from './aimGhostPolicy.ts';
import { encodeKnock } from '../../shared/wire.ts';
import { dhypot3 } from '../../shared/dmath.ts';
import { logger } from './logger.ts';
import type { RoomEventSink } from './roomEvents.ts';

// How long a hit/knocked-back player stays on the unsuppressed full-rate
// tick path - covers the shooter's predicted-knockback window (~0.6s)
// plus margin so the real trajectory replaces the prediction.
export const FORCE_SEND_MS = 900;

/** One blast's derived envelope - computed once per processAOE, shared
 *  by every target the splash sweep touches. */
interface BlastCtx {
  shooterId: string;
  ping: number;
  lagMs: number;
  /** Per-victim lag map from the shooter's clientStats - overrides lagMs
   *  per target when present (a max-across-remotes rewind overshoots fast
   *  ghosts the shooter tracked at short delay). */
  lagMap?: Record<string, number>;
  /** Server-observed ceiling on the shooter's claimed lag - the map and
   *  lagMs are hints; this bound is what the path actually supports. */
  lagBound: number;
  bot: boolean;
  pos: Vec3;
  radius: number;
  baseDamage: number;
  scales?: readonly number[];
  impulse: number;
  pull: boolean;
  label: string;
  weapon?: number;
  /** Melee cone: the swing's normalized aim - victims outside the
   *  client-prediction cone (MELEE_ARC_DOT) are refused, so a punch
   *  can't phantom-hit someone behind the swinger's back. */
  coneDir?: Vec3;
  /** Flavor-specific cone width (melee picker) - absent reads the shared
   *  MELEE_ARC_DOT default, which is the mace row exactly. */
  arcDot?: number;
  /** Melee backstab multiplier (flavor row) - absent/1 = no bonus. */
  backstab?: number;
  /** Victim a shaped charge is physically glued to (victim-stuck shells):
   *  the stick IS the contact confirmation, so the host measures at live
   *  truth - rewind/ghost divergence is irrelevant for a blast going off
   *  on their own body. Bystanders measure normally. */
  stuckVictim?: string;
  shotId?: string;
  air?: number; // projectile airtime - rides to the kill feed
  /** Terminal shell velocity at detonation - the top-up ledger's chord
   *  test reconstructs the last flight segment from it. */
  shellVel?: Vec3;
  /** Domes the blast center sits inside (snapshot at detonation) - the
   *  flat-shock rule: water carries the blast, victims in water take the
   *  full envelope instead of the banded falloff. Undefined = dry pop. */
  water?: readonly WaterDome[];
}

/** The CombatHandler surface the blast sweep reads. */
export interface BlastHost {
  playerManager: PlayerManager;
  deps: {
    /** Blast aftermath lands as room events - the Room fans each one
     *  out to the subsystem that owns it (deployables, loose flags and
     *  pickups, wildlife, armor sweeps, the move shadow). */
    emit?: RoomEventSink;
    /** Jet-tank access - the concussion payload saps victim energy. */
    drainEnergy?: (playerId: string, amount: number) => void;
    /** Dome occlusion - the shell's flight sweep dies at the field edge,
     *  so the blast it pops into must respect the same boundary: a victim
     *  inside an enemy dome can't be splashed through it. */
    shieldBlocked?: (from: Vec3, to: Vec3, shooterId: string) => boolean;
    /** Live water domes - the flat-shock blast rule tests membership. */
    waterDomes?: () => readonly WaterDome[];
    health?: Map<string, number>;
    /** Target uplink-transit estimate (ms) - the same value the tick
     *  broadcast leads remote positions by. */
    transitOf?: (playerId: string) => number;
    /** Link jitter EMA - bounds the shooter's claimed render lag. */
    transitVarOf?: (playerId: string) => number;
    /** Room wireId lookup + single-recipient binary lane (knockback). */
    widOf?: (playerId: string) => number | undefined;
    wireTo?: (playerId: string, data: Uint8Array, journaled?: boolean | 'volatile') => void;
    /** Room modifiers - igun scales the blast envelope's damage base. */
    mods?: () => { igun?: boolean };
    /** Objective-item truth for stealth grants - flag carriers don't cloak. */
    carriesFlag?: (playerId: string) => boolean;
  };
  sendToPlayer: (playerId: string, msg: ServerMessage) => void;
  solids: readonly StructureCollider[];
  solidIndex: ColliderIndex | null;
  hb(key: string, n?: number): void;
  friendly(shooterId: string, targetId: string): boolean;
  reject(playerId: string, kind: string, reason: string, targetId?: string, weaponType?: number): void;
  applyHit(shooterId: string, targetId: string, damage: number,
           result: { killed: boolean; newHealth: number; newArmor: number },
           opts: { label: string; extra?: Record<string, unknown>; weapon?: number; shotId?: string; air?: number; gd?: number; lane?: string; br?: number }): void;
  ddMult(shooter: PlayerState): number;
  /** Splash payments ledger - every victim a blast pays, so a late
   *  drawn-ghost report can retro-upgrade the tier (WYSIWYG top-up).
   *  Written in splashPay, scanned by ghostTopUpTry, ~1s lifetime. */
  payLedger?: { shooterId: string; victimId: string; dmg: number; pos: Vec3; wt?: number; air?: number; at: number; upgraded: boolean; vel?: Vec3; shot?: string }[];
}

/** Every explosion the server resolves: client-claimed blast sweeps,
 *  trusted server blasts (room sims, charge pops), armor-nade plating,
 *  mine blasts - plus the shared splash/shove/occlusion internals.
 *  Split from CombatHandler so the claim-validation half stays readable. */
export class BlastRunner {
  constructor(private h: BlastHost) {}

  /** Server-observed ceiling for a shooter's claimed render lag -
   *  callers building a BlastCtx outside processAOE (beam ticks) get
   *  the same bound instead of trusting the 800ms wire claim. */
  lagBoundOf(playerId: string): number {
    return renderLagBoundOf(this.h.deps.transitOf, this.h.deps.transitVarOf, playerId);
  }

  processAOE(playerId: string, position: Vec3, excludeTargetId: string | null | undefined, stats: WeaponStats, opts: { weapon?: number; trusted?: boolean; shotId?: string; bound?: boolean; air?: number; vel?: Vec3; dir?: Vec3; stuckVictim?: string; arcDot?: number; backstab?: number } = {}): void {
    const { weapon, trusted = false, bound = false } = opts;
    const player = this.h.playerManager.getPlayer(playerId);
    // Trusted server blasts still run from dead owners - a corpse's
    // in-flight ordnance and its charge-pop both outlive the kill.
    if (!player || (player.isDead && !trusted)) {return;}
    // A NaN blast center fails every `d > radius` skip below - the whole
    // fan-out (splash, plating, heals, flag/pickup punts) would resolve
    // against NaN distances instead of resolving nothing.
    if (!Number.isFinite(position.x + position.y + position.z)) {return;}

    // Projectile-bound blasts already passed validateAoeClaim (airtime,
    // flight reach, occlusion) - the flat shooter-distance gate is for
    // self-positioned claims only, and wrongly rejects legit cross-map
    // lobs on ~1km maps (652m mortar splash on surreal).
    if (!trusted && !bound && !this.blastInReach(playerId, player, position, weapon)) {return;}

    const ctx = this.buildCtx(playerId, player, position, stats, opts);
    ctx.water = this.blastWater(position);

    // Payload-free bursts (the smoke bomb) still owe their specials, but
    // there is no envelope to splash or shove through.
    if (ctx.impulse > 0 || ctx.baseDamage > 0) {
      this.splashTargets(ctx, playerId, excludeTargetId);
      this.emitFanout(playerId, player, position, stats, ctx);
    }

    this.applySpecials(playerId, position, ctx);
  }

  /** The blast's event fanout: deployables in the envelope eat the same
   *  scaled splash (sentries aren't immortal - you clear a stand with
   *  explosives; `damage` is the direct-hit pay, `splash` the aoe line)
   *  and loose physical objects - flags, pickups, wildlife - get punted
   *  through this one funnel. The client predicts each shove; the
   *  server-side impulse is what makes it stick instead of snapping
   *  back on the next truth update. */
  private emitFanout(playerId: string, player: PlayerState, position: Vec3, stats: WeaponStats, ctx: BlastCtx): void {
    // Deployables in the blast envelope eat the same scaled splash -
    // sentries aren't immortal, you clear a stand with explosives.
    // Two damage lines ride the event: `damage` is the direct-hit pay,
    // `splash` the aoe line - deployables inside their contact radius
    // take the first, everyone else the second's falloff.
    this.h.deps.emit?.({
      type: 'blast', pos: position, damage: ctx.baseDamage, radius: ctx.radius, shooterId: playerId, scales: ctx.scales, weapon: ctx.weapon,
      splash: stats.aoeDamage * (this.igunOn() ? IGUN_AOE_MULT : 1) * this.h.ddMult(player),
    });

    // Loose physical objects - flags, pickups, wildlife - get punted by
    // every blast (claimed or trusted) through this one funnel. The client
    // predicts each shove; the server-side impulse is what makes it stick
    // instead of snapping back on the next truth update.
    this.h.deps.emit?.({ type: 'knock', pos: position, radius: ctx.radius, force: stats.knockbackForce, kind: 'flag', pull: ctx.pull });
    this.h.deps.emit?.({ type: 'knock', pos: position, radius: ctx.radius, force: stats.knockbackForce, kind: 'pickup', pull: ctx.pull });
    this.h.deps.emit?.({ type: 'knock', pos: position, radius: ctx.radius, force: stats.knockbackForce, kind: 'prey', pull: ctx.pull });
  }

  /** Payload specials: armor grenade plates EVERY player caught - friend
   *  or foe (arming the enemy is the thrower's cost); heal burst pays
   *  allies the strong heal (enemies got their sting through the normal
   *  splash sweep); EMP drains jet energy and strips shield, timer-
   *  detonated so it can't be spammed - the drain is the punishment. */
  private applySpecials(playerId: string, position: Vec3, ctx: BlastCtx): void {
    if (ctx.weapon === WeaponType.ArmorGrenade) {this.plateAll(playerId, position, ctx.radius, ctx);}
    if (ctx.weapon === WeaponType.HealGrenade) {this.healAll(playerId, position, ctx.radius, ctx);}
    if (ctx.weapon === WeaponType.EMP) {this.empAll(playerId, position, ctx.radius, ctx);}
    if (ctx.weapon === WeaponType.SmokeBomb) {this.smokeAll(playerId, position, ctx.radius, ctx);}
  }

  /** igun ruleset flag - splash pays table aoeDamage x5 under it. */
  private igunOn(): boolean {
    return this.h.deps.mods?.().igun === true;
  }

  /** The blast adjudication context: lag-comp inputs, perk-modified
   *  envelope, banded base damage. One build per blast - every sweep
   *  (splash/plating/heals/emp) reads the same frozen numbers. */
  private buildCtx(playerId: string, player: PlayerState, position: Vec3, stats: WeaponStats, opts: { weapon?: number; shotId?: string; air?: number; vel?: Vec3; dir?: Vec3; stuckVictim?: string; arcDot?: number; backstab?: number }): BlastCtx {
    const pull = stats.forceMode === 'pull';
    // Perk modifies the blast envelope, not the damage numbers - a
    // Sharpshooter's rocket lands tighter, not weaker.
    const radius = stats.aoeRadius * perkMods(player.perk, player.perk2).aoeRadius;
    // igun: splash pays table aoeDamage x5 - ordnance splash stays a
    // kill threat (Bombard's 140 -> 700), rapid-gun pops stay chip.
    const igun = this.igunOn();
    return {
      shooterId: playerId, ping: player.ping, bot: Boolean(player.isBot), pos: position,
      lagMs: player.isBot ? 0 : renderLagOf(player, this.lagBoundOf(playerId)),
      lagMap: player.isBot ? undefined : player.clientStats?.renderLag,
      lagBound: this.lagBoundOf(playerId),
      // Splash pays a banded fraction of the DIRECT hit - aoeDamage on
      // the stat block only survives as the base for damage-only specials
      // (melee arc, injected LG pop charge) that have no directDamage.
      radius, baseDamage: (igun ? (stats.aoeDamage || stats.directDamage) * IGUN_AOE_MULT
        : (stats.directDamage || stats.aoeDamage)) * this.h.ddMult(player), scales: stats.aoeScales,
      impulse: stats.knockbackForce, pull,
      label: pull ? 'disc AOE' : 'AOE', weapon: opts.weapon, shotId: opts.shotId, air: opts.air, shellVel: opts.vel, coneDir: opts.dir, stuckVictim: opts.stuckVictim, arcDot: opts.arcDot, backstab: opts.backstab,
    };
  }

  /** Cheat prevention: bound the blast to plausible projectile range -
   *  legit long shots (mortar arcs, cross-map rockets) fly hundreds of
   *  metres; 200m was rejecting real hits. 500m still catches the cheat
   *  this guards: a blast teleported to a victim across the map. */
  private blastInReach(playerId: string, player: PlayerState, position: Vec3, weapon?: number): boolean {
    const dx = player.position.x - position.x;
    const dy = player.position.y - position.y;
    const dz = player.position.z - position.z;
    const distSq = dx * dx + dy * dy + dz * dz;
    if (distSq <= 250_000) {return true;} // 500m squared
    this.h.reject(playerId, 'AOE', `blast too far from shooter (${((distSq) ** 0.5).toFixed(0)}m)`, undefined, weapon);
    return false;
  }

  /** Every live player except the direct-hit victim takes the splash
   *  roll - including the shooter, but only for bots: a bot's velocity is
   *  server truth so a disc-jump blast must land here, while human
   *  clients self-predict their own displacement and would double-apply. */
  private splashTargets(ctx: BlastCtx, playerId: string, excludeTargetId: string | null | undefined): void {
    for (const [targetId, target] of this.h.playerManager.getAllPlayers()) {
      if (target.isDead) {continue;}
      // The direct-hit victim already paid direct damage through the hit
      // claim - but the blast still launches them: every client predicted
      // the shove on everyone in radius, so skipping the impulse left
      // server-owned bodies unmoved (bots snapped back from the predicted
      // arc) and a knocked human's reports read as divergence.
      if (targetId === excludeTargetId) {
        this.splashOne(ctx, targetId, target, false, undefined, true);
        continue;
      }
      this.splashOne(ctx, targetId, target, targetId === playerId);
    }
  }

  /** Armor-grenade plating sweep: coats EVERY player caught - friend or
   *  foe (arming the enemy is the thrower's cost) - plus the creature
   *  sweep. Same lag-comp + occlusion rules as damage. */
  private plateAll(playerId: string, position: Vec3, radius: number, ctx: BlastCtx): void {
    for (const [targetId, target] of this.h.playerManager.getAllPlayers()) {
      if (target.isDead) {continue;}
      const tpos = this.rewindTarget(target, targetId, ctx);
      const d = dhypot3(tpos.x - position.x, tpos.y - position.y, tpos.z - position.z);
      if (d > radius) {continue;}
      if (this.h.solids.length > 0 && this.blastBlocked(position, tpos)) {continue;}
      target.armor = Math.min(POWERUP.maxArmor, target.armor + ARMORNADE_ARMOR);
      target.forceSendUntil = wallMs(wallNow() + FORCE_SEND_MS);
      this.h.hb('armor.nade');
      logger.info('Armor grenade plated player', { shooter: playerId, target: targetId, armor: target.armor });
    }
    this.h.deps.emit?.({ type: 'armor', pos: position, amount: ARMORNADE_ARMOR, radius });
  }

  /** Heal-grenade sweep: self + allies only - a heal that tops off the
   *  enemy squad is strictly worse than a mortar. friendly() returns
   *  false for self (self-splash law) and for everyone in FFA, so the
   *  thrower is admitted explicitly or a feet-heal - the kit's most
   *  common use - lands nothing. Heal fades with distance like damage
   *  does, same lag-comp + occlusion rules. */
  private healAll(playerId: string, position: Vec3, radius: number, ctx: BlastCtx): void {
    for (const [targetId, target] of this.h.playerManager.getAllPlayers()) {
      if (target.isDead || (targetId !== playerId && !this.h.friendly(playerId, targetId))) {continue;}
      const tpos = this.rewindTarget(target, targetId, ctx);
      const d = dhypot3(tpos.x - position.x, tpos.y - position.y, tpos.z - position.z);
      if (d > radius) {continue;}
      if (this.h.solids.length > 0 && this.blastBlocked(position, tpos)) {continue;}
      // Center-of-blast heals full, the rim heals half - worth leading
      // the throw, not just tossing it over the wall.
      healPool(target, HEALNADE_HEAL * (1 - 0.5 * (d / radius)));
      target.forceSendUntil = wallMs(wallNow() + FORCE_SEND_MS);
      this.h.hb('heal.nade');
      logger.debug('Heal grenade', { shooter: playerId, target: targetId, hp: target.health });
    }
  }

  /** EMP burst: drains all jet energy and strips shield from every
   *  enemy caught. No damage - pure utility. Same lag-comp + occlusion
   *  rules as healAll. Friendly fire: affects enemies only (self-EMP
   *  would be punishing). */
  private empAll(playerId: string, position: Vec3, radius: number, ctx: BlastCtx): void {
    for (const [targetId, target] of this.h.playerManager.getAllPlayers()) {
      if (target.isDead || targetId === playerId || this.h.friendly(playerId, targetId)) {continue;}
      const tpos = this.rewindTarget(target, targetId, ctx);
      const d = dhypot3(tpos.x - position.x, tpos.y - position.y, tpos.z - position.z);
      if (d > radius) {continue;}
      if (this.h.solids.length > 0 && this.blastBlocked(position, tpos)) {continue;}
      // Drain all jet energy - the victim can't jet until regen (8/s).
      this.h.deps.drainEnergy?.(targetId, 999);
      // Strip shield + set EMP disable window (5s).
      target.status = target.status & ~STATUS.SHIELD;
      target.empUntil = simMs(simNow() + 5000);
      target.forceSendUntil = wallMs(wallNow() + FORCE_SEND_MS);
      this.h.hb('emp.blast');
      logger.info('EMP blast', { shooter: playerId, target: targetId, dist: Number(d.toFixed(2)) });
    }
  }

  /** Smoke-bomb sweep: grants timed invisibility to self + allies only.
   *  The grant is a server timestamp, not a claimable status toggle, and
   *  any later shot zeroes it outright. */
  private smokeAll(playerId: string, position: Vec3, radius: number, ctx: BlastCtx): void {
    for (const [targetId, target] of this.h.playerManager.getAllPlayers()) {
      if (target.isDead || (targetId !== playerId && !this.h.friendly(playerId, targetId)) || this.h.deps.carriesFlag?.(targetId) === true) {continue;}
      const tpos = this.rewindTarget(target, targetId, ctx);
      const d = dhypot3(tpos.x - position.x, tpos.y - position.y, tpos.z - position.z);
      if (d > radius) {continue;}
      if (this.h.solids.length > 0 && this.blastBlocked(position, tpos)) {continue;}
      target.smokeUntil = simMs(simNow() + SMOKE_CLOAK_S * 1000);
      target.forceSendUntil = wallMs(wallNow() + FORCE_SEND_MS);
      this.h.hb('smoke.cloak');
      logger.debug('Smoke bomb cloak', { shooter: playerId, target: targetId, until: target.smokeUntil });
    }
  }

  /** Rewind a victim to where it sat on the SHOOTER's screen. The
   *  + vel·lead) and rewind history rides the target's uplink, so the
   *  terms cancel to shooterTransit + interpDelay - targetTransit:
   *  one-way hops only - a full-RTT term validates ~RTT/2 behind the
   *  ghost (hits landing on a model the shooter already left behind). */
  private rewindTarget(target: PlayerState, targetId: string, ctx: BlastCtx): Vec3 {
    const lag = ctx.lagMap?.[targetId] === undefined ? ctx.lagMs : Math.min(Math.max(ctx.lagMap[targetId]!, 0), ctx.lagBound);
    // Bots read live positions - a bot shooter has no render pipeline,
    // so there is no ghost to rewind toward.
    if (ctx.bot) {return { x: target.position.x, y: target.position.y, z: target.position.z };}
    const targetTransit = this.h.deps.transitOf?.(targetId) ?? 0;
    // Full rewind to the shooter's reported view epoch - the client's
    // renderLag map now carries actual sample staleness (extrapolation-
    // aware), so this is the literal rendered ghost, not an estimate.
    const back = shooterTransitMs(this.h.deps.transitOf, ctx.shooterId, ctx.ping) + lag - targetTransit;
    // Victim-epoch decomposition for the lane that actually pays bombard
    // kills (the bodyTry counters starve: blast is where hits validate).
    // blastBack = rewind depth, blastLag = the reported victim staleness
    // component, blastNoRep = validations falling back to the flat lagMs
    // because the shooter's report carried no entry for this victim -
    // report-freshness holes rewind EVERY victim to the generic depth.
    this.h.hb('shot.blastBackSumMs', Math.max(0, back));
    this.h.hb('shot.blastLagSumMs', lag);
    this.h.hb('shot.blastBackN', 1);
    if (ctx.lagMap?.[targetId] === undefined) {this.h.hb('shot.blastNoRep', 1);}
    return rewindPos(target, Math.max(0, back));
  }

  /** Why a refused envelope verdict happened - the client-side stamps
   *  (kb-echo / dmg-echo) name an echo that never arrives, but not
   *  WHICH gate killed it. Logs when the blast could ever be audited:
   *  a human victim (kb-echo) or a human SHOOTER (dmg-echo - the victim
   *  is usually a bot, which is why victim-gating missed them). */
  private refuse(gate: string, ctx: BlastCtx, targetId: string, dist: number, opts: { isBot?: boolean; tpos?: Vec3; live?: Vec3 } = {}): void {
    const { isBot, tpos, live } = opts;
    if (isBot && ctx.bot) {return;} // bot-on-bot sweep noise - the parity-miss population is human-involved
    // 'env' far-misses are routine "the shell went off elsewhere" sweeps -
    // bot spam made thousands/min. Only envelope-edge disputes can be a
    // client/server parity miss; 15m covers rewind + position divergence.
    if (gate === 'env' && dist - ctx.radius > 15) {return;}
    // Volume cap: a soak room of human clients sweeping splash produces
    // thousands of refusals a second (seen: ~67k/50s) - keep the first
    // few per shooter+gate each window with full forensics, count the
    // rest into one suppressed line. Real parity-misses stay readable.
    const h = this.h.deps.health;
    if (h) {h.set(`aoeRefuse.${gate}`, (h.get(`aoeRefuse.${gate}`) ?? 0) + 1);}
    const key = `${ctx.shooterId}:${gate}`;
    const r = this.refuseRate.get(key) ?? { n: 0, at: 0 };
    const now = wallNow();
    if (now - r.at > 2000) {r.at = now; r.n = 0;}
    r.n += 1;
    this.refuseRate.set(key, r);
    if (r.n > 4) {
      if (r.n === 5) {logger.warn('aoe-refuse (flood - further refusals suppressed)', { shooter: ctx.shooterId, gate, wt: ctx.weapon });}
      return;
    }
    // Routine far-misses are counter-only (measured 313/313 correct
    // outside-radius, zero legit blasts eaten) - the WARN channel keeps
    // only the borderline band where a validation casualty would live.
    if (dist - ctx.radius < 5) {
      logger.warn('aoe-refuse', { gate, victim: targetId, shooter: ctx.shooterId, dist: Number(dist.toFixed(1)), radius: ctx.radius, wt: ctx.weapon, at: [ctx.pos.x, ctx.pos.y, ctx.pos.z].map((v): number => Math.round(v)),
        ...(tpos && live ? { ghost: [Math.round(tpos.x), Math.round(tpos.y), Math.round(tpos.z)], live: [Math.round(live.x), Math.round(live.y), Math.round(live.z)],
          gM: Number(Math.hypot(tpos.x - live.x, tpos.y - live.y, tpos.z - live.z).toFixed(1)) } : {}) });
    }
  }

  private readonly refuseRate = new Map<string, { n: number; at: number }>();

  /** Melee cone gate - true when the victim is outside the swing arc.
   *  Split out of splashOne: the blast funnel is branch-heavy enough
   *  without the flavor-picker cone width inlined. */
  private meleeConeRefuse(ctx: BlastCtx, targetId: string, target: PlayerState, tpos: Vec3, dist: number): boolean {
    if (ctx.coneDir === undefined || targetId === ctx.shooterId || dist <= 0.01) {return false;}
    const dot = ((tpos.x - ctx.pos.x) * ctx.coneDir.x + (tpos.y - ctx.pos.y) * ctx.coneDir.y + (tpos.z - ctx.pos.z) * ctx.coneDir.z) / dist;
    if (dot >= (ctx.arcDot ?? MELEE_ARC_DOT)) {return false;}
    this.refuse('cone', ctx, targetId, dist, { isBot: target.isBot, tpos, live: target.position });
    return true;
  }

  /** One target inside (or outside) a blast envelope: lag-comp position,
   *  wall occlusion, scaled damage, knockback impulse, friendly gate. */
  splashOne(ctx: BlastCtx, targetId: string, target: PlayerState, shoveOnly = false, directDmg?: number, impulseOnly = false): void {
    // Lag-comp the victim position the same as hitscan - a rocket
    // that exploded on the shooter's screen should hit the ghost.
    // The SHOOTER is exempt: their own blast already popped under their
    // feet on their screen - rewinding their ghost ~lagMs behind a fast
    // ski drops it outside the envelope, and self-damage silently dies.
    const tpos = this.splashPos(ctx, targetId, target);
    const tdx = tpos.x - ctx.pos.x;
    const tdy = tpos.y - ctx.pos.y;
    const tdz = tpos.z - ctx.pos.z;
    const dist = (tdx * tdx + tdy * tdy + tdz * tdz) ** 0.5;
    // T1 impulse reaches to surface distance = radius (~minbox past the
    // center rim) - the early cut has to use the same envelope.
    if (!Number.isFinite(dist) || dist - t1Minbox(target.armorClass) > ctx.radius) {
      this.refuse('env', ctx, targetId, dist, { isBot: target.isBot, tpos, live: target.position });
      return;
    }
    // Melee cone: the blast center IS the shooter origin, so the cone
    // test is a plain dot against the swing aim - same MELEE_ARC_DOT the
    // client predicts with. Keeps behind-the-back hugs from phantom-
    // hitting victims the swinger never saw (the victim-side WYSIWYG).
    if (this.meleeConeRefuse(ctx, targetId, target, tpos, dist)) {return;}
    if (this.splashGated(ctx, targetId, target, tpos, dist)) {return;}

    const gd = this.ghostDelta(ctx, targetId, target, tpos);

    // Spawn-shielded victim: damage already returns early inside
    // applyDamage, but the shove landed anyway - an "invulnerable" target
    // that still launches reads as a phantom push with zero feedback.
    // Self/friendly assists unaffected: the shooter's own shield dies at
    // trigger-pull, and jump-boosts are beneficial by design. The hit
    // itself still registers (applyHit runs - shooter sees the contact,
    // victim just doesn't move).
    const protectedTarget = targetId !== ctx.shooterId && simNow() < target.protectedUntil && !this.h.friendly(ctx.shooterId, targetId);

    const impulseMag = Math.min(
      aoeImpulseT1At(ctx.impulse, ctx.pos, tpos, ctx.radius, target.armorClass) * KNOCKBACK_SCALE * perkMods(target.perk, target.perk2).knockbackTaken,
      BLAST_IMPULSE_MAX);
    // impulseOnly: the direct-hit victim - damage was paid through the
    // hit claim, but the blast displacement is still owed (wire notify +
    // shadow impulse + forceSend, same as a splash shove).
    if (impulseOnly) {
      if (!protectedTarget) {this.shove(targetId, target, { x: tdx, y: tdy, z: tdz }, impulseMag, { pos: ctx.pos, pull: ctx.pull });}
      return;
    }

    // shared/combat.ts - same formula the client predicts with; beam ticks
    // pass a flat figure (the ramp already IS the falloff)
    let damage = directDmg ?? aoeDamage(ctx.baseDamage, dist, ctx.radius, ctx.scales);
    damage = this.shockAdjust(damage, ctx, tpos, directDmg);
    damage *= this.backstabMult(ctx, targetId, target, tpos);

    this.splashPay(ctx, targetId, target, { tpos, dist, offset: { x: tdx, y: tdy, z: tdz }, impulseMag, gd, protectedTarget, shoveOnly, damage });
  }

  /** Melee backstab: the victim's facing (server truth - rotation.yaw,
   *  forward = (sin, cos)) points AWAY from the attacker, so the swing
   *  lands on their back. XZ-plane dot only: melee is a ground-plane
   *  weapon. */
  /** Domes carrying this pop's shockfront: the blast center must be
   *  wet itself - a shell bursting outside the dome splashes dry rules
   *  even into the water. Undefined = dry pop. */
  private blastWater(position: Vec3): readonly WaterDome[] | undefined {
    const domes = this.h.deps.waterDomes?.();
    if (!domes || domes.length === 0 || !waterSubmerged(position, domes)) {return undefined;}
    return domes;
  }

  /** Water flat-shock: the dome carried the shockfront - everyone wet
   *  takes the FULL envelope, no band falloff. Melee exempt: a swing
   *  is not a pressure wave (its victims sit at ~zero falloff anyway). */
  private shockAdjust(damage: number, ctx: BlastCtx, tpos: Vec3, directDmg: number | undefined): number {
    if (directDmg !== undefined || !ctx.water || ctx.coneDir !== undefined) {return damage;}
    return waterSubmerged(tpos, ctx.water) ? ctx.baseDamage : damage;
  }

  private backstabMult(ctx: BlastCtx, targetId: string, target: PlayerState, tpos: Vec3): number {
    const mult = ctx.backstab;
    if (mult === undefined || mult <= 1 || targetId === ctx.shooterId) {return 1;}
    const yaw = target.rotation?.yaw ?? 0;
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    const rx = ctx.pos.x - tpos.x, rz = ctx.pos.z - tpos.z;
    const rl = Math.hypot(rx, rz);
    if (rl < 0.01) {return 1;}
    return (fx * rx + fz * rz) / rl < 0 ? mult : 1;
  }

  /** Displacement owes a wire echo even outside the damage rim; protected
   *  human targets get the refusal instead of phantom wind. */
  private splashShove(ctx: BlastCtx, targetId: string, target: PlayerState, pay: { tpos: Vec3; dist: number; offset: Vec3; impulseMag: number; protectedTarget: boolean; shoveOnly: boolean }): void {
    if ((!pay.shoveOnly || target.isBot) && !pay.protectedTarget) {
      this.shove(targetId, target, pay.offset, pay.impulseMag, { pos: ctx.pos, pull: ctx.pull });
    } else if (pay.protectedTarget && !target.isBot) {
      this.refuse('shield', ctx, targetId, pay.dist, { isBot: target.isBot, tpos: pay.tpos, live: target.position });
    }
  }

  private splashPaymentKind(ctx: BlastCtx, shoveOnly: boolean, damage: number): 'none' | 'self' | 'pay' {
    if (damage <= 0) {return 'none';}
    if (shoveOnly && ctx.weapon === WeaponType.Melee) {return 'none';}
    return shoveOnly ? 'self' : 'pay';
  }

  /** Blast-payment profile: dist/pay shape separates legitimate rim chips
   *  from wide-miss disease; human shooters split out of bot-room noise. */
  private noteSplashPayment(ctx: BlastCtx, dist: number, damage: number): void {
    const hh = this.h.deps.health;
    if (!hh) {return;}
    hh.set('shot.aoePay', (hh.get('shot.aoePay') ?? 0) + 1);
    if (ctx.bot) {return;}
    hh.set('shot.aoeDistSum', (hh.get('shot.aoeDistSum') ?? 0) + dist);
    hh.set('shot.aoeDmgSum', (hh.get('shot.aoeDmgSum') ?? 0) + damage);
    hh.set('shot.aoePayHum', (hh.get('shot.aoePayHum') ?? 0) + 1);
  }

  /** The owed-payment tail of splashOne: displacement wire echo,
   *  self-blast blood, friendly gate, damage + concussion payload. */
  private splashPay(ctx: BlastCtx, targetId: string, target: PlayerState,
      pay: { tpos: Vec3; dist: number; offset: Vec3; impulseMag: number; gd: number | undefined; protectedTarget: boolean; shoveOnly: boolean; damage: number }): void {
    this.splashShove(ctx, targetId, target, pay);
    const kind = this.splashPaymentKind(ctx, pay.shoveOnly, pay.damage);
    // A swing is not a feet-blast - the punch point sits inside its own
    // envelope by design, so the self-splash tax charged every punch.
    // Slam keeps paying: diving into the ground IS a self-blast.
    if (kind === 'self') {
      this.selfSplash(ctx, targetId, target, pay.dist, pay.damage);
      return;
    }
    // Splash still displaces teammates (jump-boost assists); it just
    // never deals damage to them in team rooms.
    if (kind === 'none' || this.h.friendly(ctx.shooterId, targetId)) {return;}
    const result = this.h.playerManager.applyDamage(targetId, pay.damage);
    this.noteSplashPayment(ctx, pay.dist, pay.damage);
    this.h.applyHit(ctx.shooterId, targetId, pay.damage, result, { label: `Player ${ctx.label} hit`, extra: { dist: Number(pay.dist.toFixed(2)) }, weapon: ctx.weapon, shotId: ctx.shotId, air: ctx.air, gd: pay.gd, lane: 'splash', br: ctx.radius });
    // WYSIWYG top-up ledger: a painted-direct report typically lands
    // ~90ms after the shell already popped as splash - the entry lets
    // the late report prove the shell died inside the direct envelope
    // and pay the tier difference instead of stranding the partial.
    if (ctx.weapon !== undefined && !result.killed) {this.ledgerSplash(ctx, targetId, pay.damage);}
    if (ctx.weapon === WeaponType.Concussion) {this.concussionPayload(targetId);}
  }

  /** Concussion payload: the conc's whole job is stripping the flag -
   *  a carrier clipped by the blast fumbles it like in T2, and the
   *  victim's jet tank takes a bite so the escape is hobbled too. */
  private concussionPayload(targetId: string): void {
    this.h.deps.emit?.({ type: 'flagDrop', playerId: targetId });
    this.h.deps.drainEnergy?.(targetId, CONC_JET_DRAIN);
  }

  /** WYSIWYG top-up ledger write: a painted-direct report typically
   *  lands ~90ms after the shell already popped as splash - the entry
   *  lets the late report prove the shell died inside the direct
   *  envelope and pay the tier difference instead of stranding the
   *  partial. Bounded: 200 entries / 1s, kills don't ledger (nothing
   *  left to upgrade). */
  private ledgerSplash(ctx: BlastCtx, targetId: string, damage: number): void {
    const led = (this.h.payLedger ??= []);
    led.push({ shooterId: ctx.shooterId, victimId: targetId, dmg: damage, pos: Object.assign({}, ctx.pos), wt: ctx.weapon, air: ctx.air, at: wallNow(), upgraded: false, vel: ctx.shellVel, shot: ctx.shotId });
    while (led.length > 200 || (led.length > 0 && wallNow() - led[0]!.at > 1000)) {led.shift();}
  }

  /** Where this blast believes the target stands: lag-comp rewind for
   *  everyone but the shooter, then the drawn-ghost override - a fresh
   *  aim report naming this target puts the capsule where the shooter's
   *  screen drew it, same contract as bodySweep. */
  private paintedGhost(ctx: BlastCtx, targetId: string): AimGhostReport | undefined {
    const owner = this.h.playerManager.getPlayer(ctx.shooterId);
    const exact = ctx.shotId === undefined ? undefined : owner?.aimGhostShots?.get(`${targetId}|${ctx.shotId}`);
    const latest = owner?.aimGhosts?.get(targetId);
    return exact ?? (latest !== undefined && (latest.shot === undefined || latest.shot === ctx.shotId) ? latest : undefined);
  }

  private paintedSplashPos(ctx: BlastCtx, targetId: string, target: PlayerState, tpos: Vec3): Vec3 {
    const g = this.paintedGhost(ctx, targetId);
    if (g === undefined || !aimGhostFresh(g, wallNow())) {return tpos;}
    const spd = Math.hypot(target.velocity.x, target.velocity.y, target.velocity.z);
    const slack = 6 + spd * 0.75;
    const dR = Math.hypot(g.x - tpos.x, g.y - tpos.y, g.z - tpos.z);
    const dL = Math.hypot(g.x - target.position.x, g.y - target.position.y, g.z - target.position.z);
    return dR <= slack || dL <= slack ? { x: g.x, y: g.y, z: g.z } : tpos;
  }

  private splashPos(ctx: BlastCtx, targetId: string, target: PlayerState): Vec3 {
    // Victim-stuck host: the charge is glued to their body - the stick
    // already IS the hit confirmation, so neither the rewind nor the
    // shooter's painted ghost may push the host into a falloff band.
    if (targetId === ctx.stuckVictim) {
      return { x: target.position.x, y: target.position.y, z: target.position.z };
    }
    if (targetId === ctx.shooterId) {return { x: target.position.x, y: target.position.y, z: target.position.z };}
    const tpos = this.rewindTarget(target, targetId, ctx);
    return this.paintedSplashPos(ctx, targetId, target, tpos);
  }

  /** Occlusion gates between blast point and target: walls, then the
   *  dome. true = refused (the refuse warn already went out). */
  private splashGated(ctx: BlastCtx, targetId: string, target: PlayerState, tpos: Vec3, dist: number): boolean {
    // Wall occlusion - a blast outside a structure doesn't splash
    // targets inside it (and vice versa). Blasts can legitimately
    // sit INSIDE geometry (shell popped at the face), so a contact
    // at t≈0 is stepped past rather than counted.
    if (this.h.solids.length > 0 && this.blastBlocked(ctx.pos, tpos)) {
      this.refuse('wall', ctx, targetId, dist, { isBot: target.isBot, tpos, live: target.position });
      return true;
    }
    // Dome occlusion - the shell that popped AT the field edge splashes
    // into it anyway without this: a dome is a blast wall, not just a
    // projectile wall. Victims inside an enemy dome take nothing.
    if (this.h.deps.shieldBlocked?.(ctx.pos, tpos, ctx.shooterId)) {
      this.refuse('dome', ctx, targetId, dist, { isBot: target.isBot, tpos, live: target.position });
      return true;
    }
    return false;
  }

  /** Ghost-forensics: the gap between the rewind ghost this hit was
   *  credited on and the victim's live wire truth - a large delta is
   *  the "hit landed where nobody stood" feel, worth naming in the log
   *  AND on the shooter's wire (playerHit.gd → HUD complaint feed). */
  private ghostDelta(ctx: BlastCtx, targetId: string, target: PlayerState, tpos: Vec3): number | undefined {
    if (targetId === ctx.shooterId) {return undefined;}
    const g = Math.hypot(tpos.x - target.position.x, tpos.y - target.position.y, tpos.z - target.position.z);
    const gd = Number(g.toFixed(1));
    // Stamp ALWAYS (2026-11-27): the victim-rewind squeeze decision needs
    // the full distribution, not the >1.5m tail - wire cost is a smallint
    // on a rare message. The complaint feeds (this log, the client warn)
    // keep the 1.5m gate so their meaning doesn't change.
    if (g > 1.5) {logger.info('ghost hit', { shooter: ctx.shooterId, victim: targetId, deltaM: gd, wt: ctx.weapon });}
    return gd;
  }

  /** Self-propulsion still pays blood: the cost fades with distance
   *  inside the blast radius - a feet blast lands near SELF_SPLASH_MAX,
   *  a rim graze costs scraps. Continuous, so no cliff-edge price. */
  private selfSplash(ctx: BlastCtx, targetId: string, target: PlayerState, dist: number, damage: number): void {
    // Feet blasts pay the full disc-jump price; past 3m the cost
    // falls off linearly to the rim - a stray shell popping a
    // few meters out still costs a real chunk, not a third of
    // the bar (fully quadratic read sterile - humans self-frag
    // sloppier than ~0.5% of kills).
    const near = Math.max(0, 1 - Math.max(0, dist - 3) / Math.max(1, ctx.radius - 3));
    // Perk mods reach this path too - lightfoot's selfDamage:0.5 was
    // client-only, so bots drawing the perk paid full blood for every
    // propel while the roster pin (capper=lightfoot) did nothing.
    const selfDmg = Math.min(damage + SELF_SPLASH_MAX * (1 - dist / ctx.radius), SELF_SPLASH_MAX) * near * perkMods(target.perk, target.perk2).selfDamage;
    if (selfDmg > 0) {
      const result = this.h.playerManager.applyDamage(targetId, selfDmg);
      this.h.applyHit(ctx.shooterId, targetId, selfDmg, result, { label: `Player ${ctx.label} self-blast`, extra: { dist: Number(dist.toFixed(2)), pos: ctx.pos }, weapon: ctx.weapon, shotId: ctx.shotId, air: ctx.air, br: ctx.radius });
    }
  }

  /** One blast shove: velocity impulse + knockback wire notify + the
   *  forceSend flag that makes the next position update authoritative.
   *  `offset` is target-from-blast; `pull` reverses direction and
   *  flattens the up-vector (disc suck). */
  private shove(targetId: string, target: PlayerState, offset: Vec3, impulseMag: number, opts: { pos: Vec3; pull?: boolean; aim?: Vec3 }): void {
    const { pos, pull = false, aim } = opts;
    const dist = dhypot3(offset.x, offset.y, offset.z);
    // NaN comparisons pass below (dist<=0 on NaN is false) - a poisoned
    // impulse or offset would write NaN velocity the shadow never shakes.
    if (!(dist > 0) || !Number.isFinite(impulseMag) || impulseMag <= 0) {return;}
    // Mass is real now - a heavy mech eats 20% less shove, a light sails
    // 33% further. The wire force stays pre-mass: the victim's own
    // applyKnockback divides by its class, so both ends land the same dv.
    const m = classMass(target.armorClass);
    const eff = impulseMag / m;
    // aim: a unit vector - the rope dart flies AT its anchor, so the dv
    // keeps the vertical component and skips the up-pop entirely.
    let dv: Vec3;
    if (aim) {
      dv = { x: aim.x * eff, y: aim.y * eff, z: aim.z * eff };
    } else if (pull) {
      dv = { x: -(offset.x / dist) * eff, y: 0.3 * eff, z: -(offset.z / dist) * eff };
    } else {
      dv = { x: (offset.x / dist) * eff, y: 0.5 * eff, z: (offset.z / dist) * eff };
    }
    target.velocity.x += dv.x;
    target.velocity.y += dv.y;
    target.velocity.z += dv.z;
    this.h.deps.emit?.({ type: 'impulse', playerId: targetId, dv });
    target.forceSendUntil = wallMs(wallNow() + FORCE_SEND_MS);
    this.sendKnock(targetId, pos, impulseMag, pull, aim !== undefined);
  }

  private sendKnock(targetId: string, pos: Vec3, impulseMag: number, pull: boolean, yank: boolean): void {
    const serverMs = (this.h.deps as { tickMsOf?: () => number }).tickMsOf?.();
    const kwid = this.h.deps.widOf?.(targetId);
    if (kwid !== undefined && this.h.deps.wireTo) {
      // Reliable but not journaled: a dropped knockback echo isn't
      // cheap, it's a stranded prediction stamp - the client reverses
      // the shove it already applied and reports a phantom kb-echo.
      // Journaling would be worse: a stale knock replaying on reclaim
      // shoves a body whose velocity was just snapshot-reseeded.
      this.h.deps.wireTo(targetId, encodeKnock(kwid, pos, impulseMag, pull || undefined, yank || undefined, serverMs), false);
      return;
    }
    this.h.sendToPlayer(targetId, eventPayload(WORLD_MODEL.player!, 'knockback', 'targetId', targetId, {
      position: pos, force: impulseMag, pull: pull || undefined, yank: yank || undefined, serverMs,
    }) as ServerMessage);
  }

  /** Rope dart contact - the Hook's whole payload. A body hit reels the
   *  victim toward the shooter; anything else reels the shooter toward
   *  the anchor. One impulse through the blast shove so velocity writes,
   *  the wire knockback, and forceSend all ride the proven path. */
  grapple(ownerId: string, anchor: Vec3, victimId: string | null): void {
    const stats = getWeaponStats(WeaponType.Hook);
    const owner = this.h.playerManager.getPlayer(ownerId);
    if (!owner || owner.isDead) {return;}
    if (victimId === null || victimId === ownerId) {
      // Terrain anchor: reel the owner in - aim AT the contact, vertical
      // included (a high wall is a legal grapple), no sucker-pop.
      const off = { x: owner.position.x - anchor.x, y: owner.position.y - anchor.y, z: owner.position.z - anchor.z };
      const d = dhypot3(off.x, off.y, off.z) || 1;
      this.shove(ownerId, owner, off,
        stats.knockbackForce * perkMods(owner.perk, owner.perk2).knockbackTaken,
        { pos: anchor, pull: true, aim: { x: -off.x / d, y: -off.y / d, z: -off.z / d } });
      return;
    }
    const victim = this.h.playerManager.getPlayer(victimId);
    if (!victim || victim.isDead) {return;}
    // Spawn-shielded enemies don't get yanked - same gate as blast shove;
    // friendlies are fair game (reeling your carrier home is an assist).
    if (simNow() < victim.protectedUntil && !this.h.friendly(ownerId, victimId)) {return;}
    // Reel the victim toward the shooter - the rope aims at the
    // thrower's body, so a skier overhead drags the victim up.
    const off = { x: victim.position.x - owner.position.x, y: victim.position.y - owner.position.y, z: victim.position.z - owner.position.z };
    const d = dhypot3(off.x, off.y, off.z) || 1;
    this.shove(victimId, victim, off,
      stats.knockbackForce * perkMods(victim.perk, victim.perk2).knockbackTaken,
      { pos: owner.position, pull: true, aim: { x: -off.x / d, y: -off.y / d, z: -off.z / d } });
    this.h.hb('hook.yank');
  }

  /** The charge pop itself - a Lightning-stat blast scaled by the amount
   *  detonated, credited to the detonating shooter. ChargeBank decides
   *  when this fires; the blast is ours. */
  pop(ownerId: string, pos: Vec3, amount: number): void {
    const lgStats = getWeaponStats(WeaponType.Lightning);
    this.processAOE(ownerId, Object.assign({}, pos), null, Object.assign({}, lgStats, {aoeDamage: Math.min(amount, LG_POP_DMG_CAP),aoeRadius: Math.min(LG_POP_RADIUS_MIN + amount * 0.12, LG_POP_RADIUS_MAX),knockbackForce: 30}), { weapon: WeaponType.Lightning, trusted: true });
  }

  /** True when a wall stands between blast point and target chest.
   *  The blast point itself may sit inside geometry (a shell that just
   *  kissed a face) - step 0.4m past each t=0 contact, up to 3 hops,
   *  before concluding the target is really occluded. */
  private blastBlocked(from: Vec3, toEye: Vec3): boolean {
    return blastOccluded(from, toEye, this.h.solids, this.h.solidIndex ?? undefined);
  }

  /** Server-owned blast - the room's projectile/deployable sims decided
   *  where this pops, so the shooter-distance sanity check doesn't apply. */
  serverBlast(ownerId: string, position: Vec3, weaponType: number, excludeTargetId?: string | null, opts: { shotId?: string; attribWeaponType?: number; power?: number; air?: number; radiusScale?: number; vel?: Vec3; dmgScale?: number; staticBlast?: boolean; stuckVictim?: string } = {}): void {
    const { shotId, attribWeaponType, power, air, radiusScale, vel, dmgScale, stuckVictim } = opts;
    let base = getWeaponStats(weaponType);
    if (!base || base.aoeRadius <= 0) {return;}
    // Direct-hit blast bloom (shared/weapons.ts): the client predicts the
    // grown envelope for shove + damage + prey/pickup knock - the server
    // must apply the same radius or every annulus entity diverges.
    if (radiusScale !== undefined && radiusScale !== 1) {base = { ...base, aoeRadius: base.aoeRadius * radiusScale };}
    // Power-scaled variants (Slam dive-speed blast) keep the identity
    // fields and multiply the payload envelope - same formula the client
    // predicts with.
    const stats = power === undefined ? base : ((((((Object.assign({}, base, {aoeDamage: base.aoeDamage * power,aoeRadius: base.aoeRadius * power,knockbackForce: base.knockbackForce * power})))))));
    // Damage-only scaling (Hornet victim-chain): the merged cluster pays
    // like shaped charges on the victim's body - radius and knockback
    // stay at the single-charge envelope or a full chain area-wipes.
    const scaled = dmgScale === undefined ? stats : Object.assign({}, stats, { aoeDamage: stats.aoeDamage * dmgScale, directDamage: (stats.directDamage ?? 0) * dmgScale });
    this.processAOE(ownerId, position, excludeTargetId, scaled, { weapon: attribWeaponType ?? weaponType, trusted: true, shotId, air, vel, stuckVictim });
    // Live nuggets are fair game too - a shell near a gem can punt it.
    // Both loose objects' knocks live inside processAOE above.
  }

  /** Retroactive one-victim splash adjudication for exact painted evidence.
   *  Reuses the normal splash funnel so falloff, occlusion, water, perks,
   *  knockback and friendly fire cannot drift, but never replays the blast
   *  against bystanders. */
  retroSplashVictim(ownerId: string, targetId: string, blast: { pos: Vec3; weaponType: number; attribWeaponType?: number; radiusScale: number; dmgScale?: number; shotId?: string; air?: number; vel?: Vec3; stuckVictim?: string }): boolean {
    const owner = this.h.playerManager.getPlayer(ownerId);
    const target = this.h.playerManager.getPlayer(targetId);
    if (!owner || !target || target.isDead) {return false;}
    let stats = getWeaponStats(blast.weaponType);
    if (!stats || stats.aoeRadius <= 0) {return false;}
    if (blast.radiusScale !== 1) {stats = Object.assign({}, stats, { aoeRadius: stats.aoeRadius * blast.radiusScale });}
    const scaled = blast.dmgScale === undefined ? stats : Object.assign({}, stats, { aoeDamage: stats.aoeDamage * blast.dmgScale, directDamage: (stats.directDamage ?? 0) * blast.dmgScale });
    const ctx = this.buildCtx(ownerId, owner, Object.assign({}, blast.pos), scaled, { weapon: blast.attribWeaponType ?? blast.weaponType, shotId: blast.shotId, air: blast.air, vel: blast.vel, stuckVictim: blast.stuckVictim });
    ctx.water = this.blastWater(blast.pos);
    const before = { health: target.health, armor: target.armor, dead: target.isDead };
    this.splashOne(ctx, targetId, target, targetId === ownerId);
    return target.health !== before.health || target.armor !== before.armor || (!before.dead && target.isDead);
  }

  /** Server-owned mine blast - owner is the shooter for scoring/friendly
   *  checks, but the sim decided to detonate. Position check skipped: the
   *  blast center is the mine's own spot, not the owner's. */
  mineBlast(ownerId: string, pos: Vec3, maxDamage: number, radius: number, knockback: number): void {
    const owner = this.h.playerManager.getPlayer(ownerId);
    const baseDamage = maxDamage * (owner ? this.h.ddMult(owner) : 1);
    this.h.deps.emit?.({ type: 'knock', pos, radius, force: knockback, kind: 'pickup' });
    this.h.deps.emit?.({ type: 'knock', pos, radius, force: knockback, kind: 'flag' });
    this.h.deps.emit?.({ type: 'knock', pos, radius, force: knockback, kind: 'prey' });
    // Wildlife isn't mine-savvy - a popping trap catches the swarm too.
    this.h.deps.emit?.({ type: 'preySplash', ownerId, pos, radius, maxDamage: baseDamage });
    for (const [targetId, target] of this.h.playerManager.getAllPlayers()) {
      if (target.isDead) {continue;}
      const dx = target.position.x - pos.x;
      const dy = target.position.y - pos.y;
      const dz = target.position.z - pos.z;
      const dist = (dx * dx + dy * dy + dz * dz) ** 0.5;
      if (dist - t1Minbox(target.armorClass) > radius) {continue;}
      // Spawn-shielded targets take the hit but not the shove - same gap
      // splashOne closes: "invulnerable" targets that still launch read
      // as phantom wind.
      const protectedTarget = targetId !== ownerId && simNow() < target.protectedUntil && !this.h.friendly(ownerId, targetId);
      // Falloff + shove from shared formulas - client predicts the same hit.
      const damage = targetId === ownerId ? 0 : aoeDamage(baseDamage, dist, radius);
      const impulseMag = aoeImpulseT1At(knockback, pos, target.position, radius, target.armorClass) * KNOCKBACK_SCALE * perkMods(target.perk, target.perk2).knockbackTaken;
      if (!protectedTarget) {this.shove(targetId, target, { x: dx, y: dy, z: dz }, impulseMag, { pos });}
      // Owner eats the blast too - mines don't pick friends.
      if (!this.h.friendly(ownerId, targetId) && damage > 0) {
        const result = this.h.playerManager.applyDamage(targetId, damage);
        target.forceSendUntil = wallMs(wallNow() + FORCE_SEND_MS);
        this.h.applyHit(ownerId, targetId, damage, result, { label: 'Mine hit', extra: { dist: Number(dist.toFixed(2)) }, weapon: WeaponType.Mine, br: radius });
      }
    }
  }
}
