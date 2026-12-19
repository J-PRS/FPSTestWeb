import { weaponStats } from './weaponStats.ts';
import { WeaponType } from '../../shared/weapons.ts';
import { perkMods } from '../../shared/perks.ts';
import { healPool } from './healPool.ts';
// Debug probe: shooter-to-impact distance on self-kills - answers
// "do bots frag themselves with shots that pop at their own feet".
import { logger } from './logger.ts';
import { WORLD_MODEL, eventPayload } from '../../shared/worldModel.ts';
import type { ServerMessage } from './types.ts';
import type { CombatHandler, CombatDeps } from './CombatHandler.ts';
import { simNow } from './simClock.ts';
import { encodeKill } from '../../shared/wire.ts';
export const selfKillImpactDist: number[] = [];
/** Blast point of each self-frag - lets the soak autopsy classify what
 *  the shell actually struck (lip, stray ball, teammate, open air). */
export const selfKillImpactPos: { x: number; y: number; z: number }[] = [];
/** Nearest ball / crawler distance at each self-frag - a pop <2m over
 *  ground is still a body intercept if a crawler is standing there. */
export const selfKillPrey: { ball: number; crawler: number; foe: number }[] = [];
/** Nearest-enemy range at the moment of self-frag - separates the
 *  "enemy on top of me" splash from the "shell clipped a lip" kind. */
export const selfKillFoeDist: number[] = [];
/** Traded self-frags: the same shooter killed an enemy within the same
 *  blast window - human sacrifice; the rest are pure waste. */
export const selfKillTrades: { trades: number } = { trades: 0 };
const recentKills: { t: number; shooterId: string }[] = [];
const TRADE_MS = 300;
// Soak-only forensics - probe tests opt in; prod never runs the
// self-frag scans (nearest-foe sweep, preyNear call, array upkeep).
let hitProbes = false;
export function enableHitProbes(): void { hitProbes = true; }
// Debug probes below are module-global - a long-lived room pushes one
// entry per self-frag forever. Same tail-cap shape as recentKills.
const PROBE_CAP = 256;
/** Trade accounting runs both directions of the batch: a self-frag
 *  after a same-window enemy kill, or the enemy kill landing first. */
function noteTrade(shooterId: string): void {
  const now0 = simNow();
  if (recentKills.some((k): boolean => k.shooterId === shooterId && now0 - k.t <= TRADE_MS)) {selfKillTrades.trades += 1;}
  recentKills.push({ t: now0, shooterId });
  if (recentKills.length > 256) {recentKills.splice(0, recentKills.length - 256);}
}

/** Deaths are the loudest scent the map gets - the victim's team reads
 *  its own graveyard layer when picking where NOT to walk. */
function graveyardScent(c: LedgerHost, victim: { position: { x: number; y: number; z: number }; team?: string }): void {
  c.deps.influence?.splat(victim.position, c.deps.influence.dangerLayer(victim.team ?? 'alpha'), 2);
  c.deps.influence?.splat(victim.position, 'opportunity', 0.8);
}

function probePush<T>(arr: T[], v: T): void {
  arr.push(v);
  if (arr.length > PROBE_CAP) {arr.splice(0, arr.length - PROBE_CAP);}
}

// Structural slice - the ledger may read hit telemetry deps and write
// through the broadcast/kill/respawn funnels, nothing else. Pick<> keeps
// the fields synced with the handler they slice.
export type LedgerHost = Pick<CombatHandler,
  'broadcast' | 'chargeBank' | 'playerManager' | 'killFeed' | 'respawner' | 'hb' | 'deps'
> & { deps: Pick<CombatDeps, 'emit' | 'influence' | 'mode' | 'preyNear' | 'wireHit' | 'widOf' | 'wireCast'> };

// The hit funnel tail - every damage path converges here so shot/AOE/
// environment can't drift: telemetry (weapon spread, death spot, TTK),
// kill broadcast + spree callouts, corpse charge-pop, respawn timer.
// duelStart bookkeeping lives here too since only noteHit maintains it.
export class HitLedger {
  private duelStart = new Map<string, number>();
  private hitSeq = 0; // per-room monotonic - reconnect replays carry stale seqs

  applyHit(c: LedgerHost, shooterId: string, targetId: string, damage: number, result: { killed: boolean; newHealth: number; newArmor: number; endedStreak?: number }, opts: { label: string; extra?: Record<string, unknown>; weapon?: number; shotId?: string; air?: number; gd?: number; direct?: boolean; lane?: string; br?: number }): void {
    // Corpse hits are pure noise: applyDamage already no-ops them
    // (killed=false), so every ungated path still emitted a wire
    // playerHit + poisoned noteHit/charge bookkeeping - the blast lane
    // was the live offender (~40 hits/30s on a dead client, duelsoak).
    // The kill path stays: killed=true means the victim was alive when
    // the damage landed.
    if (!result.killed && c.playerManager.getPlayer(targetId)?.isDead) {c.hb('drop.deadVictim'); return;}
    // Zero-damage resolves (soaked, immune, out-of-band splashes) must
    // not emit playerHit - every client reads the edge as a white-pop
    // flinch on the victim, so a null hit lies about contact.
    if (damage <= 0) {c.hb('drop.zeroDamage'); return;}
    this.payHitEnergy(c, shooterId, targetId);
    c.hb('hit');
    c.hb('dmg', Math.round(damage));
    if (result.killed) {c.hb('kill');}
    c.deps.emit?.({ type: 'hit', targetId, shooterId, damage });
    const src = opts.weapon === undefined ? opts.label : `w${opts.weapon}`;
    this.noteHit(c, shooterId, targetId, { src, damage, killed: result.killed, dist: opts.extra?.dist as number | undefined, pos: opts.extra?.pos as { x: number; y: number; z: number } | undefined, shotId: opts.shotId });
    // The playerHit wire edge rides BOTH outcomes - lethal included.
    // Historically only survivors emitted it (noteSurvivor), so the
    // killing blow never echoed: the shooter's damage number + hitmarker
    // live on this echo (authority-simmed shells paint nothing predicted)
    // and kill shots showed nothing. Ordering is safe: the hit precedes
    // the kill wire on every client.
    const hitMsg = { shooterId, targetId, damage, health: result.newHealth, armor: result.newArmor, seq: (this.hitSeq += 1), shotId: opts.shotId, gd: opts.gd, lane: opts.lane, weapon: opts.weapon, br: opts.br, serverMs: (c.deps as { tickMsOf?: () => number }).tickMsOf?.() };
    this.emitHit(c, targetId, hitMsg);
    if (!result.killed) {
      this.noteSurvivor(c, shooterId, targetId, damage, result, opts);
      return;
    }
    const corpse = c.playerManager.getPlayer(targetId);
    if (corpse) {c.chargeBank.corpse(shooterId, corpse);} // banked LG charge goes off on the body
    this.creditKill(c, shooterId, targetId, damage, opts, result.endedStreak);
  }

  /** Inverter: every landed damage instance tops the shooter's tank.
   *  Self-hits excluded - splash-jumping is a movement cost, not income. */
  private payHitEnergy(c: LedgerHost, shooterId: string, targetId: string): void {
    if (shooterId === targetId) {return;}
    const shooter = c.playerManager.getPlayer(shooterId);
    const perHit = shooter ? perkMods(shooter.perk, shooter.perk2).energyPerHit : 0;
    if (perHit > 0) {c.playerManager.energyGain?.(shooterId, perHit);}
  }

  /** Emit one hit edge on the binary lane when possible; JSON remains
   *  the compatibility fallback for harnesses and unresolved wire ids. */
  private emitHit(c: LedgerHost, targetId: string, hitMsg: { shooterId: string; targetId: string; damage: number; health: number; armor?: number; seq?: number; shotId?: string; gd?: number; lane?: string; weapon?: number; br?: number; serverMs?: number }): void {
    if (c.deps.wireHit?.(hitMsg) !== true) {
      c.broadcast(eventPayload(WORLD_MODEL.player!, 'playerHit', 'targetId', targetId, hitMsg) as ServerMessage);
    }
  }

  /** Survivor tail: banked-charge pop on the victim + debug telemetry
   *  (the playerHit wire edge moved up to applyHit so lethal hits echo
   *  too). Beams, self-hits and 'environment' never pop (a beam's bank
   *  is still accumulating, and the bank's
   *  owner attacks things, not victimless forces). */
  private noteSurvivor(c: LedgerHost, shooterId: string, targetId: string, damage: number, result: { newHealth: number; newArmor: number }, opts: { label: string; extra?: Record<string, unknown>; weapon?: number; shotId?: string; gd?: number }): void {
    if (opts.weapon !== WeaponType.Lightning && shooterId !== targetId && shooterId !== 'environment') {
      const v = c.playerManager.getPlayer(targetId);
      if (v) {
        const acc = c.chargeBank.of(v);
        if (acc > 0) {c.chargeBank.discharge(shooterId, v, Math.min(acc, damage));}
      }
    }
    if (logger.enabled('debug')) {logger.debug(opts.label, Object.assign({}, {shooter: shooterId,target: targetId,damage,targetHealth: result.newHealth}, opts.extra));}
  }

  /** Telemetry + duel bookkeeping for one applied hit - weapon spread,
   *  death spot, kill speed, and first-hit→kill TTK per pairing. */
  private noteHit(c: LedgerHost, shooterId: string, targetId: string, hit: { src: string; damage: number; killed: boolean; dist?: number; pos?: { x: number; y: number; z: number }; shotId?: string }): void {
    const { src, damage, killed, dist: impactDist } = hit;
    const modeTag = c.deps.mode ?? '';
    // Band the hit by live shooter→victim gap - extra.dist is the
    // optional impact hint; positions are always there and mean the same
    // thing recordShot bins (shooter→aim distance).
    const sp = c.playerManager.getPlayer(shooterId)?.position;
    const tp = c.playerManager.getPlayer(targetId)?.position;
    const gap = sp && tp ? Math.hypot(tp.x - sp.x, tp.z - sp.z) : impactDist;
    const killVictim = killed ? c.playerManager.getPlayer(targetId) : undefined;
    weaponStats.record(modeTag, src, damage, killed, shooterId.startsWith('BOT-'), { dist: gap, shotId: hit.shotId, killKey: killed ? `${targetId}|${killVictim?.deaths ?? 0}` : undefined, victimId: targetId });
    const duelKey = `${shooterId}|${targetId}`;
    if (!killed) {this.noteNonLethal(c, targetId, duelKey); return;}
    this.noteLethal(c, shooterId, targetId, hit, duelKey, modeTag);
  }

  /** Lethal tail: death-spot telemetry, graveyard scent, self-frag
   *  probes, kill speed, and the duel first-hit→kill clock. */
  private noteLethal(c: LedgerHost, shooterId: string, targetId: string, hit: { src: string; dist?: number; pos?: { x: number; y: number; z: number } }, duelKey: string, modeTag: string): void {
    const victim = c.playerManager.getPlayer(targetId);
    if (victim) {
      weaponStats.recordDeath(modeTag, victim.position);
      graveyardScent(c, victim);
    }
    if (hitProbes && shooterId === targetId) {this.selfKillProbes(c, shooterId, hit.dist, hit.pos);}
    if (hitProbes) {noteTrade(shooterId);}
    weaponStats.recordKillSpeed(modeTag,
      c.playerManager.getPlayer(shooterId)?.velocity ?? null,
      victim?.velocity ?? null);
    // Duel engagement: first-hit→kill time per shooter+victim pair.
    const started = this.duelStart.get(duelKey);
    if (started !== undefined) {weaponStats.recordTtk(modeTag, hit.src, simNow() - started);}
    this.duelStart.delete(duelKey);
  }

  /** The non-lethal tail: anchor the duel clock for the pair and bruise
   *  the victim's ground on the danger layer. */
  private noteNonLethal(c: LedgerHost, targetId: string, duelKey: string): void {
    this.duelStart.set(duelKey, this.duelStart.get(duelKey) ?? simNow());
    if (this.duelStart.size > 512) {this.pruneStaleDuels();}
    const v = c.playerManager.getPlayer(targetId);
    if (v) {c.deps.influence?.splat(v.position, c.deps.influence.dangerLayer(v.team ?? 'alpha'), 0.3);}
  }

  /** Self-kill diagnostics: impact distance/pos, nearest prey at the
   *  impact point, and the shooter-to-foe gap - probe-only, no game
   *  state touched. */
  private selfKillProbes(c: LedgerHost, shooterId: string, impactDist: number | undefined, impactPos: { x: number; y: number; z: number } | undefined): void {
    if (impactDist !== undefined) {probePush(selfKillImpactDist, impactDist);}
    if (impactPos) {
      probePush(selfKillImpactPos, { x: impactPos.x, y: impactPos.y, z: impactPos.z });
      const near = c.deps.preyNear?.(impactPos, shooterId);
      if (near) {probePush(selfKillPrey, near);}
    }
    const me2 = c.playerManager.getPlayer(shooterId);
    if (me2) {
      let foeD = Infinity;
      for (const o of c.playerManager.getAllPlayers().values()) {
        if (o.team === me2.team || o.isDead) {continue;}
        const d = Math.hypot(o.position.x - me2.position.x, o.position.z - me2.position.z);
        if (d < foeD) {foeD = d;}
      }
      probePush(selfKillFoeDist, foeD);
    }
  }

  // An entry is orphaned when its duel never finishes (shooter hits once
  // and disengages). Prune by age, not a hard cap - live duels keep their
  // TTK anchor no matter how many pairs are tracked. Iteration order is
  // insertion order, which approximates age order.
  private pruneStaleDuels(): void {
    const cutoff = simNow() - 60_000;
    for (const [k, t] of this.duelStart) {
      if (t > cutoff) {break;}
      this.duelStart.delete(k);
    }
  }

  /** The kill tail: score credit, kill broadcast, spree callouts, and the
   *  respawn timer - every damage path converges here. */
  private creditKill(c: LedgerHost, shooterId: string, targetId: string, damage: number, opts: { label: string; extra?: Record<string, unknown>; weapon?: number; air?: number }, endedStreak?: number): void {
    // Self-frags are deaths, not kills - the kill feed already says so;
    // kills++/killTotal must agree or suicides pad the scoreboard and
    // can even fake "first blood".
    if (shooterId !== 'environment' && shooterId !== targetId) {c.playerManager.addKill(shooterId);}
    const steal = this.stealPaid(c, shooterId, targetId, opts.weapon);
    if (logger.enabled('info')) {logger.info(`${opts.label} → kill`, Object.assign({}, {shooter: shooterId,target: targetId,damage}, opts.extra));}
    const shooterStreak = shooterId === 'environment' ? undefined
      : (c.playerManager.getPlayer(shooterId)?.streak ?? 0) + 1;
    this.sendKill(c, shooterId, targetId, opts, shooterStreak, steal);
    c.killFeed.announce(shooterId, targetId, { weapon: opts.weapon, label: opts.label, air: opts.air, endedStreak, now: simNow() });
    c.deps.emit?.({ type: 'kill', targetId, shooterId, weapon: opts.weapon });
    c.respawner.schedule(targetId);
  }

  /** Lifesteal: a melee frag pays the kill back as health (lance frags
   *  pay half - the zap is easier than the punch but still a closing
   *  weapon). Every hit still deals its listed damage - the
   *  survivability only lands on the kill edge, so hits-to-kill stays
   *  countable. */
  private stealPaid(c: LedgerHost, shooterId: string, targetId: string, weapon?: number): boolean {
    let stealFrac = 0;
    if (weapon === WeaponType.Melee) {stealFrac = 1;} else if (weapon === WeaponType.Shocklance) {stealFrac = 0.5;}
    if (stealFrac <= 0 || shooterId === 'environment' || shooterId === targetId) {return false;}
    const shooter = c.playerManager.getPlayer(shooterId);
    const mh = shooter ? perkMods(shooter.perk, shooter.perk2).meleeHeal : 0;
    if (!shooter || mh <= 0 || shooter.isDead) {return false;}
    healPool(shooter, shooter.maxHealth * mh * stealFrac);
    return true;
  }

  /** Kill wire: binary lane when wireIds resolve - durable journal either
   *  way (kills are the event history a reclaim replays). `at` snaps the
   *  adjudicated death position BEFORE respawn/teleport bookkeeping so
   *  every client anchors corpse↔loot presentation to the same point. */
  private sendKill(c: LedgerHost, shooterId: string, targetId: string, opts: { weapon?: number; air?: number; direct?: boolean }, shooterStreak: number | undefined, steal: boolean): void {
    const killWids = c.deps.widOf;
    const tw = killWids?.(targetId);
    const sw = shooterId === 'environment' ? 0 : killWids?.(shooterId);
    const atPos = c.playerManager.getPlayer(targetId)?.position;
    const at = atPos ? { x: atPos.x, y: atPos.y, z: atPos.z } : undefined;
    const serverMs = (c.deps as { tickMsOf?: () => number }).tickMsOf?.();
    if (tw !== undefined && sw !== undefined && c.deps.wireCast) {
      c.deps.wireCast(encodeKill({ shooterWid: sw, targetWid: tw, weapon: opts.weapon, streak: shooterStreak, air: opts.air, steal, direct: opts.direct, at, serverMs }), true);
    } else {
      c.broadcast(eventPayload(WORLD_MODEL.player!, 'playerKill', 'targetId', targetId, { shooterId, weapon: opts.weapon, streak: shooterStreak, air: opts.air, steal, direct: opts.direct, at, serverMs }) as ServerMessage);
    }
  }

}
