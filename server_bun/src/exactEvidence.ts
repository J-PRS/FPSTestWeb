/** Exact-evidence lane: the painted-hit adjudication ledger, outcome
 *  tracking, corpse validation, and terminal forensics. Extracted from
 *  RoomProjectiles under the size watch - behavior-preserving move, the
 *  host forwards the four external entry points. */

import { wallNow } from "./wallClock.js";
import { logger } from './logger.ts';
import { CONFIG } from './config.ts';
import { AIM_GHOST_SHOT_MS } from './aimGhostPolicy.ts';
import { ghostLateTry, ghostTopUpTry, topupGateDetail } from './projContact.ts';
import { rewindPos } from './claimLedger.ts';
import type { Vec3, PlayerState } from './types.ts';
import type { RoomProjectiles, LiveProj, GraveyardCorpse } from './RoomProjectiles.ts';

const PAINT_CORPSE_MS = AIM_GHOST_SHOT_MS + 3500;

function exactVerdictName(verdict: number): string {
  if (verdict === 2) {return 'splash';}
  if (verdict === 1) {return 'direct';}
  return 'unlabeled';
}

export class ExactLane {
  constructor(readonly host: RoomProjectiles) {}

  readonly exactOutcomes = new Map<string, { at: number; unresolved: boolean; verdict: number; liveCand?: number; corpseCand?: number }>();
  /** Spawn truth by pull id: exact terminal forensics distinguishes a
   *  shell authority never spawned (refused or lost fire - the causal
   *  split class) from one that flew but never threaded the paint
   *  (trajectory divergence class). Bounded by the same prune clock as
   *  the outcome rows that consult it. */
  readonly shotSpawns = new Map<string, { at: number; wt: number }>();
  exactOutcomeAcc = 0;

  ghostLiveSweep(shooterId: string, victimId: string, victim: PlayerState, pt: Vec3, namedShot: string | undefined,
      unusableEvidence: (proj: LiveProj) => boolean): boolean {
    for (const proj of this.host.projs.values()) {
      if (proj.ownerId !== shooterId || proj.stuck) {continue;}
      if (namedShot !== undefined && proj.pull !== namedShot) {continue;}
      this.exactBump(namedShot, 'shot.exactLiveCandidate');
      if (unusableEvidence(proj)) {continue;}
      if (ghostLateTry(this.host, proj, victimId, victim, pt)) {return true;}
    }
    return false;
  }

  exactKey(shooterId: string, victimId: string, namedShot: string | undefined): string | undefined {
    return namedShot === undefined ? undefined : `${shooterId}|${victimId}|${namedShot}`;
  }

  exactPruneOutcomes(): void {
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
        this.host.room.health?.set('shot.exactTerminalFulfilled', (this.host.room.health.get('shot.exactTerminalFulfilled') ?? 0) + 1);
        this.exactOutcomes.delete(key);
        continue;
      }
      this.host.room.health?.set('shot.exactUnresolvedTerminal', (this.host.room.health.get('shot.exactUnresolvedTerminal') ?? 0) + 1);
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
   *  (hit someone else) from reconstruction voids (terrain/fizzle).
   *  pos is the death position - cross-victim conviction needs it to
   *  measure whether the painted victim was even near the true path. */
  deathFates = new Map<string, { at: number; hit: string | null; planted: boolean; fizzle: boolean; pos: { x: number; y: number; z: number } }>();

  noteFate(proj: LiveProj, hit: string | null | undefined, planted: boolean, fizzle: boolean): void {
    this.deathFates.set(proj.pull, { at: wallNow(), hit: hit ?? null, planted, fizzle, pos: { x: proj.p.pos.x, y: proj.p.pos.y, z: proj.p.pos.z } });
  }

  pruneLedgerRows(map: Map<string, { at: number }>, now: number): void {
    for (const [pull, row] of map) {
      if (now - row.at > 8000) {map.delete(pull);}
    }
  }

  exactFateSummary(shot: string | undefined): Record<string, unknown> | null {
    if (shot === undefined) {return null;}
    return this.deathFates.get(shot) ?? null;
  }

  /** Terminal unresolved is the proof-class hitreg tail: exact painted
   *  evidence arrived, nothing ever paid it, and the retransmission
   *  window is over. Log everything needed to convict the class -
   *  victim state, team admission, whether the shell's corpse still
   *  sits in the graveyard, and which payment ledgers fired. */
  exactTerminalForensics(key: string, now: number, verdict = 0, row?: { liveCand?: number; corpseCand?: number }): void {
    const [shooterId = '', victimId = '', shot] = key.split('|');
    const victim = this.host.room.players.getPlayer(victimId);
    const shooter = this.host.room.players.getPlayer(shooterId);
    const corpse = this.host.graveyard.find((c): boolean => c.proj.pull === shot && c.proj.ownerId === shooterId);
    logger.warn('exact paint terminal-unresolved', {
      shooter: shooterId, victim: victimId, shot, verdict: exactVerdictName(verdict),
      victimDead: victim?.isDead, victimGone: victim == null,
      teamVictim: victim?.team, teamShooter: shooter?.team,
      corpse: corpse === undefined ? null : this.exactCorpseSummary(corpse, now),
      spawn: this.exactSpawnSummary(shot, now),
      graveN: this.host.graveyard.length,
      splashPaid: this.exactLedgerPaid('exactSplashPaidAt', shooterId, victimId, shot),
      directPaid: this.exactLedgerPaid('exactDirectPaidAt', shooterId, victimId, shot),
      topup: shot === undefined ? null : topupGateDetail.get(shot) ?? null,
      liveCandAtFail: row?.liveCand ?? -1, corpseCandAtFail: row?.corpseCand ?? -1,
      fate: this.exactFateSummary(shot),
      vicAtDeathDist: this.exactFateDist(victim, shot, now),
    });
    if (shot !== undefined) {topupGateDetail.delete(shot);}
  }

  /** Victim-to-death-point distance, victim rewound to the shell's true
   *  death time: small means the painted victim stood next to whatever
   *  the shell really hit (divergence is centimeters-to-meters - the
   *  favor-shooter close is geometrically honest); large means replica
   *  and truth parted wholesale. */
  exactFateDist(victim: PlayerState | undefined, shot: string | undefined, now: number): number | null {
    if (victim === undefined || shot === undefined) {return null;}
    const fate = this.deathFates.get(shot);
    if (fate === undefined) {return null;}
    const back = now - fate.at;
    if (back < 0) {return null;}
    const vp = rewindPos(victim, back);
    return Math.round(Math.hypot(vp.x - fate.pos.x, vp.y - fate.pos.y, vp.z - fate.pos.z) * 10) / 10;
  }

  noteSpawn(shotId: string | undefined, wt: number): void {
    if (shotId !== undefined) {this.shotSpawns.set(shotId, { at: wallNow(), wt });}
  }

  /** Spawn-ledger lookup for terminal forensics: null means authority
   *  never spawned the named shell - the painted hit was a causal split
   *  (refused or lost fire), not a geometry miss. */
  exactSpawnSummary(shot: string | undefined, now: number): Record<string, unknown> | null {
    if (shot === undefined) {return null;}
    const row = this.shotSpawns.get(shot);
    return row === undefined ? null : { wt: row.wt, ageMs: now - row.at };
  }

  /** Ledger membership for terminal forensics: did this exact shot's
   *  payment land in the direct or splash ledger before going terminal. */
  exactLedgerPaid(kind: 'exactSplashPaidAt' | 'exactDirectPaidAt', shooterId: string, victimId: string, shot: string | undefined): boolean {
    if (shot === undefined) {return false;}
    const combat = this.host.room.messages?.combat as unknown as Record<string, unknown> | undefined;
    const fn = combat?.[kind] as ((a: string, b: string, c: string) => number | undefined) | undefined;
    return fn?.call(combat, shooterId, victimId, shot) !== undefined;
  }

  exactCorpseSummary(corpse: GraveyardCorpse, now: number): Record<string, unknown> {
    return {
      wt: corpse.proj.weaponType, ageMs: now - corpse.diedAt,
      splash: (corpse.proj.stats.aoeRadius ?? 0) > 0,
      stuck: corpse.proj.stuck != null,
      fuseOnly: corpse.proj.stats.fuseOnly === true,
    };
  }

  exactOutcomeTick(dt: number): void {
    this.exactOutcomeAcc += dt;
    if (this.exactOutcomeAcc < 1) {return;}
    this.exactOutcomeAcc = 0;
    this.exactPruneOutcomes();
  }

  exactUnresolved(shooterId: string, victimId: string, namedShot: string | undefined, verdict = 0): void {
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
      for (const proj of this.host.projs.values()) {
        if (proj.ownerId !== shooterId && shooterId !== '') {continue;}
        if (namedShot !== undefined && proj.pull !== namedShot) {continue;}
        if (!proj.stuck) {liveCand += 1;}
      }
      let corpseCand = 0;
      for (const c of this.host.graveyard) {
        if (namedShot !== undefined && c.proj.pull !== namedShot) {continue;}
        if (c.proj.ownerId === shooterId) {corpseCand += 1;}
      }
      this.exactOutcomes.set(key, { at: wallNow(), unresolved: true, verdict, liveCand, corpseCand });
      this.exactBump(namedShot, 'shot.exactUnresolved');
    }
  }

  exactResolved(shooterId: string, victimId: string, namedShot: string | undefined): void {
    const key = this.exactKey(shooterId, victimId, namedShot);
    if (key === undefined) {return;}
    if (this.exactOutcomes.get(key)?.unresolved === true) {
      this.host.room.health?.set('shot.exactUnresolvedRecovered', (this.host.room.health.get('shot.exactUnresolvedRecovered') ?? 0) + 1);
    }
    this.exactOutcomes.delete(key);
  }

  exactAlreadyPaid(shooterId: string, victimId: string, namedShot: string | undefined, splashEvidence = false): boolean {
    if (namedShot === undefined) {return false;}
    // Splash evidence is fulfilled by the blast's own splash payment, not
    // the direct ledger - checking only exactDirectPaid stranded every
    // correctly-paid splash hit into the unresolved census.
    if (splashEvidence) {
      const combat = this.host.room.messages?.combat as { exactSplashPaidAt?: (shooter: string, victim: string, shot: string) => number | undefined } | undefined;
      if (combat?.exactSplashPaidAt?.(shooterId, victimId, namedShot) === undefined) {return false;}
      this.exactBump(namedShot, 'shot.exactSplashAlreadyPaid');
      this.exactResolved(shooterId, victimId, namedShot);
      return true;
    }
    if (this.host.room.messages?.combat?.exactDirectPaidAt(shooterId, victimId, namedShot) === undefined) {return false;}
    this.exactBump(namedShot, 'shot.exactAlreadyPaid');
    this.exactResolved(shooterId, victimId, namedShot);
    return true;
  }

  exactBump(namedShot: string | undefined, key: string): void {
    if (namedShot === undefined) {return;}
    this.host.room.health?.set(key, (this.host.room.health.get(key) ?? 0) + 1);
  }

  /** Victim/team admission for exact evidence: dead or missing victims
   *  and friendly-fire gates end the sweep before any shell test. */
  exactVictimGate(shooterId: string, victimId: string, namedShot: string | undefined): PlayerState | undefined {
    const victim = this.host.room.players.getPlayer(victimId);
    if (victim === undefined || victim === null || victim.isDead) {
      this.exactBump(namedShot, 'shot.exactSweepVictimGate');
      return undefined;
    }
    const shooter = this.host.room.players.getPlayer(shooterId);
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
    if (evidenceWithheld) {this.host.room.health?.set('shot.unlabeledEvidenceWithheld', (this.host.room.health?.get('shot.unlabeledEvidenceWithheld') ?? 0) + 1);}
    if (this.corpsePay(shooterId, victimId, victim, pt, namedShot, unusableEvidence)) {this.exactResolved(shooterId, victimId, namedShot); return;}
    this.exactLateOutcome(shooterId, victimId, victim, pt, namedShot);
  }

  exactLateOutcome(shooterId: string, victimId: string, victim: PlayerState, pt: Vec3, namedShot: string | undefined): void {
    // A strict direct payment can consume the shell before the proof
    // arrives. That evidence is already fulfilled; counting it as a
    // missing shell would manufacture a false hitreg tail.
    if (this.exactAlreadyPaid(shooterId, victimId, namedShot, (pt as { d?: number }).d === 2)) {return;}
    // No live shell threaded it - the common case at real ping is the
    // shell already popped as splash before the report landed. The blast
    // ledger carries that payment; a direct-bit report upgrades the tier
    // retroactively instead of stranding the partial.
    if (ghostTopUpTry(this.host, shooterId, victimId, victim, pt, namedShot)) {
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

  corpseCandidate(c: GraveyardCorpse, shooterId: string, victimId: string, namedShot: string | undefined, unusableEvidence?: (proj: LiveProj) => boolean): boolean {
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
  corpseSplashPaid(shooterId: string, victimId: string, namedShot: string | undefined, nowW: number, windowMs = 1000): boolean {
    const combat = this.host.room.messages?.combat as { exactSplashPaidAt?: (shooter: string, victim: string, shot: string) => number | undefined; payLedger?: { shooterId: string; victimId: string; shot?: string; at: number }[] } | undefined;
    if (namedShot !== undefined && combat?.exactSplashPaidAt?.(shooterId, victimId, namedShot) !== undefined) {return true;}
    return combat?.payLedger?.some((e): boolean =>
      e.shooterId === shooterId && e.victimId === victimId
      && (namedShot === undefined || e.shot === namedShot)
      && nowW - e.at <= windowMs) === true;
  }

  corpseSplashRescue(c: GraveyardCorpse, victimId: string, pt: Vec3, namedShot: string | undefined): boolean {
    if (namedShot === undefined || (pt as { d?: number }).d !== 2 || c.proj.blast === undefined) {return false;}
    const b = c.proj.blast;
    const combat = this.host.room.messages?.combat as { retroSplashVictim?: (ownerId: string, victimId: string, blast: { pos: Vec3; weaponType: number; attribWeaponType?: number; radiusScale: number; dmgScale?: number; shotId?: string; air?: number; vel?: Vec3; stuckVictim?: string }) => boolean } | undefined;
    const paid = combat?.retroSplashVictim?.(c.proj.ownerId, victimId, { pos: b.at, weaponType: b.weaponType, attribWeaponType: b.attribWeaponType, radiusScale: b.radiusScale, dmgScale: b.dmgScale, shotId: c.proj.pull, air: b.air, vel: b.vel, stuckVictim: b.stuckVictim }) === true;
    if (paid) {this.exactBump(namedShot, 'shot.exactSplashRescue');}
    return paid;
  }

  /** Corpses: the shell that already popped on terrain inside the
   *  report's transit window - exactly the hits the live loop can't see.
   *  `paid` is a per-victim set rather than consuming the corpse because
   *  pierce shells thread several. */
  corpsePay(shooterId: string, victimId: string, victim: PlayerState, pt: Vec3, namedShot: string | undefined, unusableEvidence?: (proj: LiveProj) => boolean): boolean {
    const nowW = wallNow();
    while (this.host.graveyard.length > 0 && nowW - this.host.graveyard[0]!.diedAt > PAINT_CORPSE_MS) {this.host.graveyard.shift();}
    for (const c of this.host.graveyard) {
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
      if (ghostLateTry(this.host, c.proj, victimId, victim, pt)) {
        (c.paid ??= new Set()).add(victimId);
        return true;
      }
    }
    return false;
  }
}
