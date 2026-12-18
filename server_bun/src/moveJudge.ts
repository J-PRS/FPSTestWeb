/**
 * MoveJudge - compares client position reports against the shadow sim.
 * Honest drift tops out ~15m steady; corrections resync the client (not
 * the sim), and N teleport-scale gaps inside a window fire the cheat
 * hook. Split out of RoomMoveSim so the shadow bookkeeping (track/energy/
 * input journal) stays separate from the verdict logic.
 */
import { MoveSim, ENERGY, type MoveInput, type MoveState, type SimSnapshot, type Vec3Like } from '../../shared/movement.ts';
import { FieldSurface } from '../../shared/fieldSurface.ts';
import { logger } from './logger.ts';
import { CONFIG } from './config.ts';
import { wallNow } from './wallClock.ts';
import { dhypot2, dhypot3 } from '../../shared/dmath.ts';

export { FieldSurface };

export interface Shadow {
  sim: MoveSim;
  /** Server-driven bot - its sim grounds on the chord surface (the
   *  rendered mesh), not the smooth field clients predict against. */
  bot?: boolean;
  /** Scratch sim for seq-anchored compares - stepped ahead by the inputs
   *  the report reflects but the shadow hasn't consumed yet. */
  probe?: MoveSim;
  divergences: number;
  /** Timestamps of teleport-scale divergences in the rolling window -
   *  honest drift tops out ~15m, so repeated >SEVERE_M gaps mean a
   *  client reporting positions its own inputs can't produce. */
  severeT: number[];
  /** Fired once - kick isn't retried every report while teardown runs. */
  cheated: boolean;
  /** Spawn seed is the server's guess - the first position report snaps the
   *  sim to the client's actual landing spot instead of flagging it. */
  seeded: boolean;
  /** Corrections throttle - a client fighting the snap reports divergent
   *  positions every tick; one correction per window is enough. */
  lastCorrection: number;
  /** Last server-applied impulse - a knocked client's report and shadow
   *  apply the shove at different sim phases, so mid-arc reads diverge
   *  ~40m for ~2s without anyone cheating. */
  lastImpulseAt: number;
  /** Last judged report position - the report-to-report step is the
   *  teleport signal: a forge shows the REPORT jumping (production's
   *  plausible() gate already rejects these upstream), while an honest
   *  drift shows a normal step beside a stuck shadow. */
  lastRepPos: Vec3Like | null;
  /** Arrival time of the last report that actually faced the verdict -
   *  the step credit's dt must span the same interval the jump measures,
   *  or defer chains under-report the rate a stall honestly earned. */
  lastStepAt: number;
  /** Teleport dispute: armed when a step-function report refuses the
   *  reseat (the jump IS the teleport evidence), cleared when the client
   *  complies with the correction (dist returns inside tolerance) or a
   *  server-ordered resync resets position truth. While armed the
   *  continuous-motion reseat is suppressed - otherwise a teleport-
   *  then-coast cheater's next continuous report adopts the cheat
   *  position into world truth after a single strike. Honest frozen
   *  offsets never arm it (no step evidence precedes them), so the
   *  way-1 convergence property is untouched. */
  dispute: boolean;
  // ---- Energy model ---------------------------------------------------
  // The wire `jet` bit is a claim the tank has fuel; the sim must model
  // the same economy or infinite-jet claims read as valid trajectories.
  // Skill drains (cloak/shield/mend) and activation antes are inferred
  // from the status bits the client already sends on inputMove.
  energy: number;
  jetDrain: number;   // perk multipliers - declared at join
  jetRegen: number;
  energyRegen: number;
  /** Pool-size perk multiplier (airtank = 1.5). */
  energyMax: number;
  /** Raw claimed jet bit - the sim sees it gated by modeled energy. */
  jetWanted: boolean;
  /** Sputter lock - tanks that hit zero refuse jets briefly (T2 rule,
   *  modeled client-side too so replayed trajectories line up). */
  jetLockT: number;
  /** Sum of active per-second skill drains from claimed status bits. */
  skillDrainPerSec: number;
  /** Cloak/shield/mend all suppress the tank recharge client-side too. */
  skillSuppressRegen: boolean;
  /** For ante deduction on 0→1 bit transitions. */
  lastStatus: number;
  /** Armor tier - scales the cloak upkeep (class-cost doctrine); class
   *  swaps rewrite it through applyClassScale. */
  armorClass: string;
  /** inputMove ordering - change-only events on unordered transports
   *  (RTC/WT datagrams) can land out of order; regressions are dropped. */
  lastInputSeq: number;
  /** Persistent merge scratch for setInput calls - every field is
   *  rewritten per edge so an absent field reads undefined (skipped by
   *  setInput) instead of applying the previous edge's stale value. */
  mergeIn: Partial<MoveInput>;
  /** Single-field scratch for the per-tick jet-gate setInput. */
  jetIn: Partial<MoveInput>;
  /** Sim state per consumed input seq, stamped with the sim tick it was
   *  captured at. A report stamped seq N behind the shadow's consumed seq
   *  must compare against the journal entry at N replayed to now - the
   *  live sim applied inputs the report predates (e.g. a jump), which
   *  reads as a divergence otherwise. Insertion-ordered; bounded. */
  seqStates: Map<number, { snap: SimSnapshot; tick: number; inp: MoveInput; e: number }>;
  /** Number of 1/30 sim quanta the shadow has integrated. */
  simTicks: number;
  /** EMA of uplink transit (rttMs/2 from position reports) - how stale
   *  the shadow's input stream is. Feeds the broadcast lead so
   *  observers aim at client-now, not client-transit-ago. */
  transitEma: number;
  /** Raw per-channel estimates behind transitEma: client-reported
   *  (position-frame rttMs) and server-measured (ping/pong echo). The
   *  effective value is min(client, server+slack) - a forged ping
   *  can't buy tolerance since it must fool BOTH channels. */
  clientTransitEma: number;
  serverTransitEma: number;
  /** Ping/pong-only uplink channel (rtt/2), kept unblended so fireAt
   *  claims can be measured against an independent estimate. */
  pongTransitEma: number;
  /** Ring of recent pong transit samples (min-filtered window feeds the
   *  uplinkBias reference - the EMA carries the client's render-stall
   *  artifact, the minimum does not). */
  pongRing: { at: number; tr: number }[];
  /** EMA of (fireAt-derived uplink - pongTransitEma): the client's
   *  serverNowMs offset error. ~0 on a symmetric synced link; a
   *  persistent sign means every clock-bounded gate skews that way. */
  uplinkBias: number;
  uplinkBiasN: number;
  /** Wall time of the last uplink sample - a multi-second gap means a
   *  frozen tab or dropout and every converged statistic is suspect. */
  lastUplinkAt: number;
  /** EMA of |sample - transitEma| on the active channel - link jitter.
   *  The correction lead scales DOWN as variance rises: the EMA is the
   *  best guess for a stable link, but on a jittery one the snap
   *  overshoots as often as undershoots. */
  transitVar: number;
  /** EMA of |inter-report dt - reportEma| - report-arrival jitter, the
   *  link-stability signal that's always populated (reported ping can be
   *  constant on a jittery link). */
  reportVar: number;
  /** Input seq consumed at the last resync() - reports stamped at or below
   *  it are provably pre-respawn/pre-teleport traffic still in flight; the
   *  journal was cleared so they have no anchor to compare against and
   *  would read the discarded trajectory as a blow-through divergence. */
  resyncSeq: number;
  /** Position of the last declared discontinuity (respawn/teleport) -
   *  the adoption guard's anchor: for a short post-resync window a live
   *  client physically cannot be farther from this point than speed x
   *  elapsed, so any report outside the bound is wrong-life truth
   *  (in-flight corpse stragglers past the mute) and must not adopt. */
  resyncPos?: Vec3Like;
  /** Wall time of the last resync(). Reports for ~1 RTT after it are
   *  causally pre-respawn - the respawn message is still in flight to
   *  them so they honestly report the corpse position with fresh seqs
   *  the stale-epoch check can't catch. */
  resyncAt: number;
  /** Divergence-forensics rate limiter - one 'shadow divergence' line/sec/player. */
  divLogAt?: number;
  reseatRefLogAt?: number;
  adoptLogAt?: number;
  /** Step-count residue - simTicks counts MoveSim.STEP quanta; the
   *  fraction of a step dt didn't complete carries into the next tick. */
  acc: number;
  /** Command queue: inputMove edges waiting for the next tick's phase-0
   *  drain, applied in seq order across the tick window. A FIFO, not a
   *  slot - the client replays EVERY journaled edge on correction, so a
   *  co-tick edge the server drops is a guaranteed divergence (tap-jump
   *  under autoHop's hold-to-jump can never exist in a one-slot world).
   *  Bounded: a spam burst drops the oldest edge, not the newest. */
  pending: { input: Partial<MoveInput>; status: number; seq?: number; est?: number }[];
  /** Consecutive reports whose inputSeq outran our consumed watermark -
   *  a transient gap is just queue latency; a sustained one is a lost
   *  input edge (hard-tolerance trip). */
  gapStreak: number;
  /** Wall time the current gapStreak began - strike banking resumes
   *  once an uncovered gap outlives INPUT_GAP_DEFER_MS (corrections
   *  never stop; only divergences/severe hits defer). */
  gapAt: number;
  /** Wall time the streak last closed + how long it had run - the
   *  catch-up report that closes a gap is the one the free-run deficit
   *  mostly explains, so the severe credit outlives the streak (see
   *  GAP_CLOSED_GRACE_MS). */
  gapClosedAt: number;
  gapRunMs: number;
  /** Consecutive reports deferred by the pending-coverage gate. Sparse
   *  edges defer one report while the producing inputMove sits parked;
   *  a client streaming edges faster than reports stamps every report
   *  at the moving frontier, and an unbounded defer there starves
   *  corrections entirely - the streak caps the wait, then we judge. */
  deferStreak: number;
  /** Cooldown on the inputSync hint so one dead lane can't spam it. */
  lastHintAt: number;
  /** Cooldown on the uplinkStall nudge - same one-warn-per-window rule
   *  as lastHintAt, separate clock so the two hints can't mask each
   *  other. */
  stallNudgedAt: number;
  /** Wall time of the last position report - a throttled client reports
   *  (and sims) slower than the server tick. */
  lastReportAt: number;
  /** EMA of report inter-arrival ms. Reports flow one per client frame,
   *  so below ~4fps the shared MoveSim's MAX_DT clamp makes the client's
   *  sim advance at reportHz × 0.25 of wall time - the cadence is the
   *  only honest proxy for its sim rate the wire already carries. */
  reportEma: number;
}

/** Cap on the transit estimate - a lying ping over-leads the broadcast,
 *  so bound it like REPORT_VEL_CAP bounds claimed velocity. */
export const TRANSIT_EMA_CAP_MS = 300;

export interface JudgeHost {
  /** Judge mode tolerates prediction noise; authority mode is truth -
   *  the client needs tight, frequent acks or its prediction drifts for real. */
  authoritative(): boolean;
  /** Judge tolerance sits above the systematic offset a different-rate
   *  predictor produces (server steps 30Hz; clients step at frame rate -
   *  live soaks measure honest 20Hz clients drifting up to ~15m steady,
   *  a 60Hz human drifts less). Real cheats diverge by orders of
   *  magnitude more - 60m+ reads teleport. */
  divergenceM(): number;
  correctMs(): number;
  /** Room heartbeat map - the judge counts corrections + worst gap here
   *  so 'Room health' lines show rubberbanding pressure, not just logs. */
  health(): Map<string, number> | undefined;
  /** Fires when a shadow accumulates SEVERE_N teleport-scale divergences
   *  inside SEVERE_MS - the kick wiring lives at the Room level (this
   *  sim only knows movement truth). */
  onCheat(playerId: string, dist: number, detail?: Record<string, unknown>): void;
  surface(): FieldSurface | null;
}

/** Per-step integration noise scales with speed - a skier at 35m/s
 *  legitimately drifts ~60% farther per tick than a walker, and
 *  contact-timing differences (crest lips) widen it more. Scale the
 *  tolerance so honest speed doesn't produce count=1 warn clips;
 *  real teleports are still an order of magnitude past. */
const SPEED_TOL_REF = 60; // m/s at which tolerance doubles
/** Honest judge-mode drift measured ~15m on live traffic; a 60m gap
 *  between report and input replay is teleport territory. */
const SEVERE_M = 60;
const SEVERE_N = 3;
const SEVERE_MS = 60_000;
/** How long an uncovered input-seq gap is treated as in-flight before
 *  the edge is judged lost: comfortably past the slowest legal input
 *  lane (netbots heartbeat at 400ms) plus a recovery RTT. */
const INPUT_GAP_DEFER_MS = 600;
/** While an input-seq gap is open the shadow replays stale input, so the
 *  honest report↔sim deficit keeps growing at roughly the player's speed.
 *  Severe banking credits that starved-input deficit (gap age × speed,
 *  capped) - a blackout doesn't read as a teleport (the 60 - 99m warns a
 *  congested-RTC soak produced). Corrections and divergence counting are
 *  unaffected, and a real teleport still clears the bar: it arrives as a
 *  step function while the credit only grows linearly. */
const GAP_SEVERE_CREDIT_S = 2;
/** How long after an input-seq streak closes the gap credit stays alive.
 *  The catch-up report - the one that CLOSES the streak - is the report
 *  the deficit mostly explains: while its frame stream stalled the
 *  shadow free-ran the stale input, so it lands speed×stall-behind
 *  (~99m at ski speed) exactly when the streak drops to zero and the
 *  open-gap credit vanishes. Without the grace that single report banks
 *  a strike, the >severeM no-reseat rule leaves the standing offset in
 *  place, and the same offset banks two more - 64-client soak tremor.
 *  Neither edge is forgeable: the streak opens only on a server-measured
 *  watermark lead and closes only when a report stops leading it, so the
 *  credit is bounded by real starvation (and still capped by GAP_SEVERE_CREDIT_S). */
const GAP_CLOSED_GRACE_MS = 2000;
/** Cap on the self-reported RTT credited as link-transit tolerance - a
 *  forged multi-second ping widens the divergence budget by at most
 *  speed×RTT_CAP/2 (~6m at ski speed), far under the SEVERE_M trip. */
const RTT_TOL_CAP_MS = 300;
/** The wire's 1000 m/s velocity bound is codec generosity - it stops
 *  coordinate-infinity poisoning but a claim past ~200 is still forged
 *  (terminal fall caps at 100; disc+ski momentum tops out ~150). The
 *  judge adopts reported vel into the shadow AND scales lag/transit
 *  tolerance by it, so an unclamped 1000 m/s claim buys ~150m of free
 *  transit tolerance plus ~900m of throttled-client lag tolerance.
 *  Clamping keeps both anchored to plausible motion. */
const REPORT_VEL_CAP = 200;

/** Reported velocity adoption - client truth for the shadow's momentum
 *  (the report stream owns vel; the sim integrates it forward). */
function adoptVel(s: MoveState, velClamped: Vec3Like | undefined): void {
  if (!velClamped) {return;}
  s.vel.x = velClamped.x; s.vel.y = velClamped.y; s.vel.z = velClamped.z;
}

/** Parked-defer bookkeeping: a deferred report banks a streak tick and
 *  ends judging here (true); any fresh input seq clears the streak. */
function noteDefer(sh: Shadow, phase: string, reportInputSeq: number | undefined): boolean {
  if (phase === 'parked-defer') {
    sh.deferStreak += 1;
    return true;
  }
  if (reportInputSeq === undefined || reportInputSeq <= sh.lastInputSeq) {
    sh.deferStreak = 0;
  }
  return false;
}

/** Clamp the claimed velocity before it touches the shadow or the
 *  tolerance math (REPORT_VEL_CAP - past it the report is a forge the
 *  upstream plausible() gate already owns). */
function clampReportVel(vel: Vec3Like | undefined): Vec3Like | undefined {
  if (!vel) {return vel;}
  const m = dhypot3(vel.x, vel.y, vel.z);
  if (m <= REPORT_VEL_CAP) {return vel;}
  const k = REPORT_VEL_CAP / m;
  return { x: vel.x * k, y: vel.y * k, z: vel.z * k };
}

/** Report-to-report cadence EMA + variance - the simRate proxy for
 *  throttled clients and the tolerance math both read these. */
function noteReportCadence(sh: Shadow, reportNow: number): void {
  if (sh.lastReportAt <= 0) {return;}
  const dt = reportNow - sh.lastReportAt;
  if (dt <= 0 || dt >= 5000) {return;}
  if (sh.reportEma > 0) {sh.reportVar = sh.reportVar * 0.9 + Math.abs(dt - sh.reportEma) * 0.1;}
  sh.reportEma = sh.reportEma === 0 ? dt : sh.reportEma * 0.8 + dt * 0.2;
}

/** First-report seed: snap the sim to the client's actual landing spot.
 *  The guess-run during the mute built momentum the client never had -
 *  adopt the reported velocity too or the leftover vel carries the
 *  shadow ~10m ahead for one divergence blip. */
function applySeed(sh: Shadow, s: MoveState, pos: Vec3Like, velClamped: Vec3Like | undefined): void {
  sh.seeded = true;
  s.pos = { x: pos.x, y: pos.y, z: pos.z };
  if (velClamped) {s.vel = { x: velClamped.x, y: velClamped.y, z: velClamped.z };}
  s.onGround = true;
  sh.seqStates.clear(); // pre-seed journal anchors the discarded guess
  sh.lastRepPos = { x: pos.x, y: pos.y, z: pos.z };
}

/** Self-admitted step credit: the report-to-report jump is motion the
 *  CLIENT itself claims, so at a rate the wire already treats as
 *  adoptable (<= REPORT_VEL_CAP) it explains up to that much of the
 *  report-vs-shadow offset. Time-capped like the gap credit so it can't
 *  become a pause-then-hop licence; a forged jump arrives past the rate
 *  cap, earns nothing, and still banks. */
function repStepCreditOf(repJump: number, repDtMs: number, speed3d: number): number {
  const repRate = repDtMs > 0 ? repJump / (repDtMs / 1000) : Infinity;
  if (repRate > REPORT_VEL_CAP) {return 0;}
  return Math.min(repJump, speed3d * Math.min(repDtMs / 1000, GAP_SEVERE_CREDIT_S));
}

/** Starved-input credit: an open gap banks nothing (the producing input
 *  may still be in flight), and a just-closed streak's catch-up report
 *  is the one the free-run deficit explains, so the credit outlives the
 *  close (GAP_CLOSED_GRACE_MS). */
function gapCreditOf(sh: Shadow, reportNow: number, speed3d: number): number {
  if (sh.gapStreak > 0) {
    return speed3d * Math.min((reportNow - sh.gapAt) / 1000, GAP_SEVERE_CREDIT_S);
  }
  if (reportNow - sh.gapClosedAt < GAP_CLOSED_GRACE_MS) {
    return speed3d * Math.min(sh.gapRunMs / 1000, GAP_SEVERE_CREDIT_S);
  }
  return 0;
}

export class MoveJudge {
  constructor(private host: JudgeHost) {}

  /** The shadow's report phases, in gate order. Each early return in
   *  reconcile used to be an unnamed special case; naming them makes the
   *  lifecycle explicit: every report lands in exactly one phase, and
   *  only 'judge' reads the divergence math. 'gap-young' still judges -
   *  it only suppresses banking (see below). */
  /** Divergence forensics (2026-12-18): the echo-loop primer hunt needs
   *  the growth curve, not just the severe-end snapshot. vgap is the
   *  discriminator: velocity adoption re-syncs every judged report, so
   *  a zero vgap with large dist means a frozen positional offset the
   *  open-loop design never reclaims - the measured signature so far. */
  private logDivergence(playerId: string, s: MoveState, pos: Vec3Like, m: { vel: Vec3Like | undefined; dist: number; tol: number; phase: string; repJump?: number; repDtMs?: number }): void {
    const { vel, dist, tol, phase } = m;
    const vgap = vel ? dhypot3(vel.x - s.vel.x, vel.y - s.vel.y, vel.z - s.vel.z).toFixed(1) : '?';
    logger.warn('shadow divergence', {
      playerId, dist: dist.toFixed(1), tol: tol.toFixed(1), vgap,
      simPos: `${s.pos.x.toFixed(1)},${s.pos.y.toFixed(1)},${s.pos.z.toFixed(1)}`,
      repPos: `${pos.x.toFixed(1)},${pos.y.toFixed(1)},${pos.z.toFixed(1)}`,
      simVel: `${s.vel.x.toFixed(1)},${s.vel.y.toFixed(1)},${s.vel.z.toFixed(1)}`,
      repVel: vel ? `${vel.x.toFixed(1)},${vel.y.toFixed(1)},${vel.z.toFixed(1)}` : '?',
      repJump: m.repJump?.toFixed(1), repDt: m.repDtMs?.toFixed(0),
      phase,
    });
  }

  private gatePhase(sh: Shadow, reportInputSeq: number | undefined): 'grace' | 'seed' | 'stale-epoch' | 'parked-defer' | 'gap-young' | 'judge' {
    // Stale in-flight reports after a re-seat (room hop): the old seat
    // kept reporting until the client saw gameState - those frames would
    // seed the fresh shadow at the old position and flag the real spawn
    // landing ~60m away as a cheat. The hop grace mutes them; the first
    // post-gameState report seeds at the true spawn instead.
    if (wallNow() - sh.resyncAt < CONFIG.reportGraceMs) {return 'grace';}
    if (!sh.seeded) {return 'seed';}
    // Stale-epoch reports: the client sent this before it saw the respawn/
    // teleport that reseated the shadow. Judging it against the new anchor
    // flags a phantom blow-through (a guaranteed ~100m spike per respawn).
    if (reportInputSeq !== undefined && reportInputSeq <= sh.resyncSeq) {return 'stale-epoch';}
    if (reportInputSeq !== undefined && reportInputSeq > sh.lastInputSeq) {
      const parked = reportInputSeq <= (sh.pending.length > 0 ? sh.pending[sh.pending.length - 1]!.seq ?? 0 : 0);
      // Journal coverage gate: a report stamped seq N was produced by the
      // input whose seq is N. When that inputMove has arrived but is still
      // parked in the pending slot (drains at the next tick's phase 0), the
      // journal lacks the edge that produced this position - a jet toggle
      // inside the window reads as a phantom ~10-30m climb, so defer one
      // tick; coverage is guaranteed. A report stamped ahead of everything
      // RECEIVED is different: its input is lost (inputSync recovers it)
      // or forged to dodge the journal - judging it raw is the only
      // authority-preserving answer.
      if (parked && sh.deferStreak < 2) {return 'parked-defer';}
      // Uncovered-but-young gap: the producing inputMove is plausibly
      // still in flight - join-burst clients push inputs on a change/
      // heartbeat lane slower than the report cadence (seen: netbots at
      // 30Hz burn gapStreak 3 in ~100ms, well inside their 400ms input
      // heartbeat). Judging still runs (corrections must flow - starving
      // them for the window is what let honest drift crest unboundedly),
      // but nothing is BANKED: divergences/severe strikes wait until the
      // edge is judged lost. A sustained gap past the window resumes
      // banking - a forger can't hold the frontier past it, and the
      // window itself bounds strike starvation.
      if (!parked && sh.gapStreak > 0 && wallNow() - sh.gapAt < INPUT_GAP_DEFER_MS) {return 'gap-young';}
    }
    return 'judge';
  }

  /** Compare a client position report against the shadow sim. Returns the
   *  sim's own state when the report is past the divergence tolerance -
   *  the caller turns it into a client correction (witness → judge). */
  /** Judge mode: the client report is truth (no corrections flow), so a
   *  shadow left standing on a stale position measures the SAME offset
   *  on every report - one systematic blip snowballs into teleport-scale
   *  strikes on honest play. Reseat when the report's own step is
   *  sub-severe - the client's motion stayed continuous and only the
   *  shadow is lost. A step-function report never reseats: that split
   *  IS the teleport evidence. Way-1 (2026-12-18): authority mode no
   *  longer exempts itself - the continuous-motion reseat is the
   *  convergence mechanism in both modes, and the correction below is
   *  the residue for step evidence only. */
  private maybeReseat(sh: Shadow, s: MoveState, pos: Vec3Like, repJump: number, severeM: number, evidenceValid = true): boolean {
    // Authority parity (2026-12-18, the way-1 pilot): the mode no longer
    // exempts itself. The old authority bypass made corrections the ONLY
    // convergence mechanism, and corrections cannot carry it: every
    // replay mismatch writes a fresh positional offset that then freezes
    // in place forever (measured: vgap 0.0, parallel trajectories 180m
    // apart). Continuous-motion reseat is what closes the loop - small
    // divergences heal as they develop instead of snowballing into
    // severe strikes. The guards are the cheat evidence: a step-function
    // report jump never reseats (that IS the teleport) - and with the
    // dist guard dropped, step evidence is the ONLY thing that ever
    // walks the correction path now. Speed-rate cheating was never the
    // shadow's job - the plausibility layer caps it upstream regardless.
    // Dist guard dropped in the way-1 pilot (2026-12-18): the measured
    // disease IS the large frozen offset - corrections fire at them but
    // never converge (client snaps, replay lands, offsets re-freeze),
    // so a dist cap on reseating just selects which offsets stay
    // immortal. Continuous motion is the only reseat key: the report
    // stream's own step size is the teleport evidence, and the upstream
    // plausibility layer caps report-to-report speed independently of
    // anything the shadow does. A cheater moving continuously within
    // those caps was never separable from fast legit play by the shadow
    // anyway - inputs are client-claimed either way.
    if (repJump > severeM && evidenceValid) {
      // Refusal forensics: the only path corrections still ride. If
      // honest play lands here the step measurement is lying about
      // something - one line per second per shadow names the numbers.
      if (wallNow() - (sh.reseatRefLogAt ?? 0) > 1000) {
        sh.reseatRefLogAt = wallNow();
        logger.warn('reseat refused', { repJump: repJump.toFixed(1), severeM: severeM.toFixed(1) });
      }
      // Arm the dispute: until the client complies with the correction
      // (dist back inside tolerance) continuous reports may not adopt -
      // this refusal is proof the position stream is in contention.
      sh.dispute = true;
      return false;
    }
    // Dispute suppression: a continuous report is only adoption-eligible
    // when no teleport dispute is outstanding. Honest frozen offsets
    // never carry one (nothing step-like preceded them); a teleport-
    // then-coast cheater does, and this is what keeps the cheat position
    // out of world truth while strikes accumulate on any further hops.
    if (sh.dispute) {return false;}
    const adoptDist = dhypot3(pos.x - s.pos.x, pos.y - s.pos.y, pos.z - s.pos.z);
    s.pos = { x: pos.x, y: pos.y, z: pos.z };
    s.onGround = true;
    // Anchors captured pre-reseat replay over the discarded trajectory
    // and read every next report as phantom divergence.
    sh.seqStates.clear();
    // Adoption is world-truth moving to client claim - the event the
    // whole enforcement posture rides on, so it is never silent. It is
    // also the NORMAL convergence path now (way-1: honest frozen offsets
    // heal here instead of snapping), so the line is rate-limited per
    // shadow - a flood would hide the refusals it exists to contrast.
    if (wallNow() - (sh.adoptLogAt ?? 0) > 5000) {
      sh.adoptLogAt = wallNow();
      logger.warn('reseat adopted', { dist: adoptDist.toFixed(1), repJump: repJump.toFixed(1) });
    }
    return true;
  }

  /** The correction truth: sim position led by the stability-scaled
   *  transit so the snap lands where the client actually is (a nudge,
   *  not a teleport). The sim keeps its own position - resyncing onto
   *  the rejected report would ping-pong corrections forever; convergence
   *  comes from the client snapping. A clean link gets the full one-way
   *  transit; a jittery one falls back toward the conservative half. */
  private buildCorrection(sh: Shadow, s: MoveState, yaw: number): MoveState & { inputSeq: number } {
    const transit = Math.min(Math.max(sh.transitEma, 0), TRANSIT_EMA_CAP_MS);
    const jit = Math.max(
      transit > 0 ? sh.transitVar / transit : 0,
      sh.reportEma > 0 ? sh.reportVar / sh.reportEma : 0,
    );
    const stability = transit > 0 ? Math.max(0.5, 1 - 2 * jit) : 0.5;
    const lead = transit * stability / 1000;
    return {
      pos: { x: s.pos.x + s.vel.x * lead, y: s.pos.y + s.vel.y * lead, z: s.pos.z + s.vel.z * lead },
      vel: { x: s.vel.x, y: s.vel.y, z: s.vel.z },
      yaw, pitch: s.pitch, onGround: s.onGround,
      // Which client input event the sim consumed last - the correction
      // anchor so the client replays only what the server never saw.
      inputSeq: sh.lastInputSeq,
    };
  }

  /** The divergence bar: base tolerance scaled by speed, plus the
   *  throttled-client sim deficit (a client under ~4fps sims slower than
   *  wall time - MAX_DT caps catch-up at 0.25s/frame - so its honest
   *  state trails the full-rate shadow by speedx(1-rate) every second)
   *  plus the transit staleness band (the report is ~RTT/2 stale when
   *  judged; only the TRANSIT share is credited - upstream jitter past
   *  the mean still diverges honestly). */
  private toleranceOf(sh: Shadow, speed: number, speed3d: number, rttMs: number | undefined): number {
    const simRate = sh.reportEma > 0 ? Math.min(1, 250 / sh.reportEma) : 1;
    const lagTol = speed3d * (1 - simRate) * (this.host.correctMs() / 1000 + 0.25);
    const transitTol = speed3d * Math.min(Math.max(rttMs ?? 0, 0), RTT_TOL_CAP_MS) / 2000;
    return this.host.divergenceM() * (1 + speed / SPEED_TOL_REF) + lagTol + transitTol;
  }

  reconcile(sh: Shadow, playerId: string, pos: Vec3Like, yaw: number, opts: { vel?: Vec3Like; reportInputSeq?: number; rttMs?: number } = {}): (MoveState & { inputSeq: number }) | null {
    const { vel, reportInputSeq, rttMs } = opts;
    const s = sh.sim.state;
    const reportNow = wallNow();
    // Clamp the claimed velocity before it touches the shadow or the
    // tolerance math (see REPORT_VEL_CAP).
    const velClamped = clampReportVel(vel);
    noteReportCadence(sh, reportNow);
    // Report-to-report interval BEFORE the stamp moves - the rate test
    // below needs the real elapsed time between two client snapshots.
    const repDtMs0 = sh.lastReportAt > 0 ? reportNow - sh.lastReportAt : 0;
    sh.lastReportAt = reportNow;
    s.yaw = yaw; // facing is client truth - sim only needs it for input dir
    const phase = this.gatePhase(sh, reportInputSeq);
    // Muted phases leave the jump anchor untouched: the resync paths
    // seat it at server truth (moveResync/markReseated), which IS the
    // correct chain restart - the first post-window report measures its
    // jump against the reseat point and reads continuous for compliant
    // clients. Nulling it here (the old epoch-aware fix) blinded the
    // chain exactly when enforcement needs it live: every correction
    // nulls the anchor, so a teleport's step evidence can never be
    // measured inside the correction-grace churn the teleport itself
    // generates (cheatprobe 2026-12-18: repJump 0.0 on every divergent
    // judgment, zero refusals on three memory-write teleports).
    if (phase === 'grace' || phase === 'stale-epoch') {return null;}
    if (phase === 'seed') {
      applySeed(sh, s, pos, velClamped);
      sh.lastRepPos = { x: pos.x, y: pos.y, z: pos.z };
      return null;
    }
    adoptVel(s, velClamped);
    // Report-to-report step - read-only here, committed below ONLY for
    // reports that actually face the verdict. A parked-defer report
    // returns without judging, so letting it move the anchor (the old
    // trackRepJump ordering) consumes the step evidence it never faces:
    // the first post-teleport report defers on the input-journal lag,
    // the 150m jump is measured-and-discarded, and the next report reads
    // continuous - zero refusals on a memory-write teleport (measured
    // live, cheatprobe 2026-12-18: 3x 150m hops, not one refusal).
    // Wrong-life judgment gate: inside the post-resync window a report
    // outside the physics bound cannot be live truth (the client is
    // physically at or near the reseat point) - it is a dead life's
    // straggler, muted entirely: no chain commit, no verdict, no
    // correction. Judging it would fire corrections at positions the
    // live client never stood in and measure corpse-side jumps as steps.
    if (sh.resyncPos) {
      const sinceResync = reportNow - sh.resyncAt;
      if (sinceResync < 1500) {
        const bound = 25 + 100 * (sinceResync / 1000);
        if (dhypot3(pos.x - sh.resyncPos.x, pos.y - sh.resyncPos.y, pos.z - sh.resyncPos.z) > bound) {return null;}
      }
    }
    const repJump = sh.lastRepPos ? dhypot3(pos.x - sh.lastRepPos.x, pos.y - sh.lastRepPos.y, pos.z - sh.lastRepPos.z) : 0;
    if (noteDefer(sh, phase, reportInputSeq)) {return null;}
    // Judged-to-judged elapsed for the step credit - spans the same
    // interval the jump measures, so defer chains can't under-report
    // the rate a stall honestly earned (nor a forge over-claim it).
    const repDtMs = sh.lastStepAt > 0 ? reportNow - sh.lastStepAt : repDtMs0;
    sh.lastStepAt = reportNow;
    sh.lastRepPos = { x: pos.x, y: pos.y, z: pos.z };
    const gapYoung = phase === 'gap-young';
    const dx0 = pos.x - s.pos.x, dy0 = pos.y - s.pos.y, dz0 = pos.z - s.pos.z;
    const distSq = dx0 * dx0 + dy0 * dy0 + dz0 * dz0;
    // Fast path: avoid the sqrt for the common case (report close to
    // shadow). If the squared distance is within tol², skip the tol
    // calculation entirely - the report is within tolerance.
    // tol is computed below; use a conservative 1m² threshold here.
    if (distSq <= 1) {sh.dispute = false; return null;}
    let dist = Math.sqrt(distSq);
    const speed = dhypot2(s.vel.x, s.vel.z);
    // A client throttled below ~4fps sims slower than wall time (MAX_DT
    // caps catch-up at 0.25s/frame), so its honest state trails the
    // full-rate shadow by speed×(1-rate) every second - growing until
    // the next correction snaps it. Report cadence is the rate proxy:
    // under 4Hz the client still burns the whole clamp budget each
    // frame, so simRate ≈ fps × 0.25. Forgive up to that accumulated
    // deficit over the correction window; a teleport is still far past.
    const speed3d = dhypot3(s.vel.x, s.vel.y, s.vel.z);
    const tol = this.toleranceOf(sh, speed, speed3d, rttMs);
    if (dist <= tol) {sh.dispute = false; return null;}
    // Divergent against the live shadow - but the journal replay may
    // still line it up at the report's own epoch (the compare is the
    // benefit-of-the-doubt pass; it only lowers dist, so it can't change
    // an already-converged verdict - hence it waits behind the cheap
    // check instead of replaying on every report).
    if (reportInputSeq !== undefined) {
      const cmp = this.anchoredCompare(sh, s, reportInputSeq, pos);
      const d = dhypot3(pos.x - cmp.pos.x, pos.y - cmp.pos.y, pos.z - cmp.pos.z);
      if (d < dist) {dist = d;}
    }
    if (dist <= tol) {sh.dispute = false; return null;}

    return this.verdictDivergent(sh, playerId, pos, yaw, {
      dist, tol, repJump, repDtMs, speed3d, gapYoung, reportInputSeq, reportNow,
      vel: opts.vel, phase,
    });
  }

  /** The verdict path for an over-tolerance report - forensics, strike
   *  bookkeeping, the reseat attempt, and the correction throttle. Cut
   *  out of reconcile() for the complexity ratchet; the measurement
   *  head (gating, repJump, tolerance, anchored compare) stays there. */
  private verdictDivergent(sh: Shadow, playerId: string, pos: Vec3Like, yaw: number, v: {
    dist: number; tol: number; repJump: number; repDtMs: number; speed3d: number;
    gapYoung: boolean; reportInputSeq?: number; reportNow: number;
    vel?: Vec3Like; phase: string;
  }): (MoveState & { inputSeq: number }) | null {
    const s = sh.sim.state;
    const { dist, tol, repJump, repDtMs, speed3d, gapYoung, reportInputSeq, reportNow, phase } = v;
    // Divergence forensics (2026-12-18): the echo-loop primer hunt needs
    // the growth curve, not just the severe-end snapshot. Rate-limited
    // per player - one line per second at most, only past 20m where
    // honest drift (15m documented) stops explaining it. velGap is the
    // discriminator: velocity adoption re-syncs every judged report, so
    // a large velGap means the adoption itself is being skipped/undone,
    // while a small velGap with large dist means a frozen positional
    // offset the open-loop design never reclaims.
    if (dist > 20 && reportNow - (sh.divLogAt ?? 0) > 1000) {
      sh.divLogAt = reportNow;
      this.logDivergence(playerId, s, pos, { vel: v.vel, dist, tol, phase, repJump, repDtMs });
    }

    // Young-gap reports get corrected like any over-tolerance drift but
    // bank nothing - the producing input may still be in flight, and a
    // strike counted on a phantom gap is a false positive the client
    // can't defend against. An OPEN gap past the defer window keeps
    // banking divergences but the severe bar scales by the starved-input
    // deficit (see GAP_SEVERE_CREDIT_S).
    const gapCredit = gapCreditOf(sh, reportNow, speed3d);
    // Self-admitted step: the gap between this report and the last is
    // motion the CLIENT itself claims. At a rate the wire already treats
    // as adoptable (≤ REPORT_VEL_CAP) it also *explains* up to that much
    // of the report↔shadow offset - a client that stalled and jumped
    // forward admits the whole jump, so the offset it leaves behind is
    // stale-shadow, not teleport. Bounded by the same time-capped shape
    // as the gap credit (speed × elapsed, cap GAP_SEVERE_CREDIT_S) so the
    // credit can't become a pause-then-hop licence: a hop a real stall
    // didn't pay for still lands past the bar and banks. Nor can it hide
    // a teleport - a forged jump arrives as a rate past what the sim can
    // produce, earns nothing, and (being past the bar) still blocks the
    // reseat. This subsumes the stall case even when the gap machinery is
    // still pulsing open/closed.
    const repStepCredit = repStepCreditOf(repJump, repDtMs, speed3d);
    const severeM = SEVERE_M + Math.max(gapCredit, repStepCredit);
    // Evidence validity horizon: the step measurement is only teleport
    // evidence while the interval keeps it physically meaningful. When
    // judgments stretch past ~2s (input starvation at loss, defer
    // chains), honest ski-speed motion covers hundreds of meters between
    // measurements - the catch-up jump is indistinguishable IN PRINCIPLE
    // from a teleport-then-coast (measured live, harsh soak: repJump 261
    // in 4.5s = honest 57m/s skiing refused), and the endpoint-speed
    // credit structurally under-credits a client that slowed by report
    // time. Past the horizon only a physically impossible RATE still
    // convicts: REPORT_VEL_CAP is the wire's own adoptability bar, so
    // nothing honest ever averages past it over any interval. Big hops
    // are upstream plausibility's catch regardless - the rate gate here
    // is the second layer, not the first.
    const repRate = repDtMs > 0 ? repJump / (repDtMs / 1000) : Infinity;
    const evidenceValid = repDtMs < 2000 || repRate > REPORT_VEL_CAP;
    if (!gapYoung && evidenceValid) {
      this.noteDivergence(sh, playerId, pos, { reportInputSeq, dist, tol, severeM, credit: {
        gapC: Math.round(gapCredit), repC: Math.round(repStepCredit),
        repJump: Math.round(repJump), repDt: Math.round(repDtMs),
      } });
    }
    // Judge mode: the client report is truth (no corrections flow), so a
    // shadow left standing on a stale position measures the SAME offset
    // on every report - one systematic blip (crest timing, transit skew,
    // a knockback event the link dropped) snowballs into teleport-scale
    // strikes on honest play; the soak's 'Movement cheat' warns were
    // exactly this. Reseat when the report's own step is sub-severe -
    // the client's motion stayed continuous and only the shadow is lost.
    // A step-function report (>severeM between reports) never reseats:
    // that split is the teleport evidence itself and the shadow must
    // keep measuring it. Way-1: both modes reseat continuous motion -
    // the correction below rides step/dispute evidence only.
    if (this.maybeReseat(sh, s, pos, repJump, severeM, evidenceValid)) {return null;} // healed - divergence reclaimed, no correction owed
    // Snap budget scales with speed: at cruise (~50m/s) a 5m offset is
    // 0.1s of travel - invisible; at standstill even 1.5m reads. The
    // snap ships only past the floor; divergences still bank at tol.
    if (dist <= Math.max(tol, Math.max(1.5, speed3d * 0.1))) {return null;}
    const now = wallNow();
    if (now - sh.lastCorrection < this.host.correctMs()) {return null;}
    sh.lastCorrection = now;
    return this.buildCorrection(sh, s, yaw);
  }

  /** Divergence bookkeeping - counter for future kicks, health metrics,
   *  and the log gate: a single just-over-tolerance clip is a crest-lip
   *  contact-timing gap (the next correction converges it), so WARN only
   *  on repeats or blow-throughs; count=1 marginal clips are the known
   *  noise floor and stay INFO for later review. */
  private noteDivergence(sh: Shadow, playerId: string, pos: Vec3Like, v: { reportInputSeq?: number; dist: number; tol: number; severeM: number; credit?: Record<string, number> }): void {
    const { reportInputSeq, dist, tol, severeM, credit } = v;
    sh.divergences += 1;
    // Health buckets mirror the log gate: impulse-window skew is the
    // journal-blind transient the severe counter already excuses, and
    // sub-1.5x-tolerance clips are the crest-lip noise floor - both get
    // their own counts so the headline diverge number reads as real
    // gaps only. gapMax records only the real class.
    this.noteHealth(dist, wallNow() - sh.lastImpulseAt < 2000, dist < tol * 1.5);
    // The severe counter gets the same grace the log line does: inside
    // the impulse window the journal can't reproduce the shove (see
    // anchoredCompare's own comment), so a >severeM gap is unverifiable
    // knockback skew, not teleport evidence. Without this, three blasts
    // a minute on one honest player banks a guaranteed cheat trip - the
    // nb_57/nb_63 warns the 64-client soak produced on the 5%-loss
    // quartile. Strikes already banked keep decaying on SEVERE_MS; the
    // window just can't add new ones.
    if (wallNow() - sh.lastImpulseAt >= 2000) {
      const s = sh.sim.state;
      // The bar and both credits, so a warn is triage-able from the log
      // alone: severeM vs dist says whether the credit fell short, and
      // gapC/repC/repJump/repDt say which net failed to cover it.
      const detail: Record<string, unknown> = {
        simPos: `${s.pos.x.toFixed(1)},${s.pos.y.toFixed(1)},${s.pos.z.toFixed(1)}`,
        repPos: `${pos.x.toFixed(1)},${pos.y.toFixed(1)},${pos.z.toFixed(1)}`,
        simVel: `${s.vel.x.toFixed(1)},${s.vel.y.toFixed(1)},${s.vel.z.toFixed(1)}`,
        inp: `${sh.sim.input.forward},${sh.sim.input.right},${sh.sim.input.skiHeld ? 1 : 0},${sh.sim.input.jetHeld ? 1 : 0}`,
        simTicks: sh.simTicks, inSeq: sh.lastInputSeq, repSeq: reportInputSeq,
        gapStreak: sh.gapStreak, impAgo: sh.lastImpulseAt > 0 ? Math.round(wallNow() - sh.lastImpulseAt) : -1,
        severeM: Math.round(severeM),
      };
      Object.assign(detail, credit);
      // Way-1 strike semantics (2026-12-18): a continuous-motion report
      // stream never banks, no matter how big the standing offset - the
      // reseat adopts it as legitimate in the same breath, and the
      // offset is a past-discontinuity artifact, not present evidence
      // (measured: honest frozen offsets of 180m with vgap 0.0 - three
      // such events in a minute would false-kick). The ONLY strike
      // evidence left is the step function: repJump past the severe bar
      // is the client moving further between two reports than physics
      // and every credit explain - that is the teleport itself.
      if ((credit?.repJump ?? 0) > severeM) {
        this.noteSevere(sh, playerId, dist, severeM, detail);
      }
    }
    // Mid-arc knockback skew is transient by construction - the severe
    // counter no longer banks inside the impulse window (above), but the
    // log line stays informational. Same for permissive mode: without
    // sim authority nothing ever corrects the shadow, so two honest
    // sims drifting on cresty terrain is the expected steady state,
    // not a warn - the plausibility gate is the real judge there.
    const transient = !this.host.authoritative() || dist < tol * 1.5 || wallNow() - sh.lastImpulseAt < 2000;
    if (sh.divergences !== 1 && sh.divergences % 20 !== 0) {return;}
    const s = sh.sim.state;
    logger[transient ? 'info' : 'warn']('Move sim divergence', {
      playerId, dist: dist.toFixed(1), tol: tol.toFixed(1), count: sh.divergences,
      simTicks: sh.simTicks, inSeq: sh.lastInputSeq, repSeq: reportInputSeq,
      inp: `${sh.sim.input.forward},${sh.sim.input.right},${sh.sim.input.skiHeld ? 1 : 0},${sh.sim.input.jetHeld ? 1 : 0}`,
      simPos: `${s.pos.x.toFixed(1)},${s.pos.y.toFixed(1)},${s.pos.z.toFixed(1)}`,
      repPos: `${pos.x.toFixed(1)},${pos.y.toFixed(1)},${pos.z.toFixed(1)}`,
    });
  }

  private noteHealth(dist: number, impWindow: boolean, marginal: boolean): void {
    const h = this.host.health();
    if (!h) {return;}
    let key = 'diverge';
    if (impWindow) {key = 'diverge.kb';}
    else if (marginal) {key = 'diverge.marginal';}
    h.set(key, (h.get(key) ?? 0) + 1);
    if (!impWindow && !marginal && dist > (h.get('gapMax') ?? 0)) {h.set('gapMax', Math.round(dist * 10) / 10);}
  }

  /** Rolling severe-blow counter - N overshoots inside the window flags
   *  the shadow as a teleporter, not a drifter. */
  private noteSevere(sh: Shadow, playerId: string, dist: number, severeM: number, detail?: Record<string, unknown>): void {
    if (dist <= severeM || sh.cheated) {return;}
    const now = wallNow();
    sh.severeT = sh.severeT.filter((t): boolean => now - t < SEVERE_MS);
    sh.severeT.push(now);
    if (sh.severeT.length >= SEVERE_N) {
      sh.cheated = true;
      this.host.onCheat(playerId, dist, detail);
    }
  }

  /** Pick the sim state a seq-stamped report should be compared against.
   *  reconcile() guarantees reportSeq ≤ lastInputSeq before this runs -
   *  replay from the journal anchor at/below the report seq up to now:
   *  the live sim applied inputs the report predates, which reads as
   *  divergence otherwise. */
  private anchoredCompare(sh: Shadow, s: MoveState, reportSeq: number, reportPos: Vec3Like): MoveState {
    // Entries after the anchor (sorted) define input segments: each runs
    // its recorded input until the next entry's sim tick - a jet toggle
    // mid-window then replays correctly instead of being applied to the
    // whole span.
    let anchorSeq: number | undefined = undefined;
    const after: { snap: SimSnapshot; tick: number; inp: MoveInput; e: number }[] = [];
    for (const [k, e] of sh.seqStates) {
      if (k <= reportSeq && (anchorSeq === undefined || k > anchorSeq)) {anchorSeq = k;}
      else if (k > reportSeq) {after.push(e);}
    }
    after.sort((x, y): number => x.tick - y.tick);
    const anchor = anchorSeq === undefined ? undefined : sh.seqStates.get(anchorSeq);
    if (!anchor) {return s;}
    sh.probe ??= new MoveSim(this.host.surface()!, anchor.snap.st);
    const {probe} = sh;
    // The probe replays the SAME body - a heavy's weaker jets would
    // replay as a phantom climb if mass/eye fell back to defaults.
    probe.mass = sh.sim.mass; probe.eyeHeight = sh.sim.eyeHeight;
    probe.waterLevel = sh.sim.waterLevel;
    probe.tether = sh.sim.tether;
    probe.restore(anchor.snap);
    // The report is a snapshot from one uplink-transit ago - replaying to
    // simTicks overshoots the probe past the report's true comparison
    // point and the excess reads as divergence at speed.
    const targetTick = sh.simTicks - Math.round(sh.transitEma / (MoveSim.STEP * 1000));
    const segs = [...after, { snap: anchor.snap, tick: Math.max(targetTick, anchor.tick), inp: sh.sim.input }];
    // transitEma is an EMA - on a jittery link the report's true age
    // wanders ±tens of ms either side of it, which at speed reads as
    // ±a meter of phantom divergence (and phantom corrections). Judge
    // the report against the BEST alignment inside a ±1-tick window
    // instead of the point estimate: a real divergence doesn't line up
    // anywhere in the window; jitter just picks a different tick. (±2
    // forgave a real post-reseed divergence in the soak.)
    let best: MoveState | null = null;
    let bestD2 = Infinity;
    this.replayWindow(sh, probe, anchor, segs, (tick): void => {
      if (tick < targetTick - 1) {return;}
      const st = probe.state;
      const dx = reportPos.x - st.pos.x, dy = reportPos.y - st.pos.y, dz = reportPos.z - st.pos.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < bestD2) { bestD2 = d2; best = Object.assign({}, st, {pos: Object.assign({}, st.pos),vel: Object.assign({}, st.vel)}); }
    });
    return best ?? probe.state;
  }

  /** Replay the anchor→now input segments through the probe, mirroring
   *  the tank's energy gating. Cap TOTAL replay work, not each segment -
   *  a per-segment cap leaves the probe stale mid-window and reads the
   *  truncation as divergence (journal is ≤32 entries, window is small). */
  private replayWindow(
    sh: Shadow, probe: MoveSim,
    anchor: { snap: SimSnapshot; tick: number; inp: MoveInput; e: number },
    segs: { tick: number; inp: MoveInput }[],
    onStep?: (tick: number) => void,
  ): void {
    let {tick} = anchor;
    let {inp} = anchor;
    let budget = 128;
    // The probe must mirror the tank: the live sim gates jetHeld off when
    // energy drains - replaying raw input keeps the probe jetting where
    // the real sim ran dry (~18m false divergence at spawn jet windows).
    let {e} = anchor;
    let lockT = 0;
    for (const seg of segs) {
      const steps = Math.min(seg.tick - tick, budget);
      if (steps > 0) {
        Object.assign(probe.input, inp);
        for (let i = 0; i < steps; i += 1) {
          if (lockT > 0) {lockT -= MoveSim.STEP;}
          const jetting = inp.jetHeld === true && e > 0 && lockT <= 0;
          probe.input.jetHeld = jetting;
          if (jetting) {e -= ENERGY.jetDrain * sh.jetDrain * MoveSim.STEP;}
          else if (!sh.skillSuppressRegen) {e = Math.min(ENERGY.max * sh.energyMax, e + ENERGY.jetCharge * sh.jetRegen * sh.energyRegen * MoveSim.STEP);}
          if (sh.skillDrainPerSec > 0) {e -= sh.skillDrainPerSec * MoveSim.STEP;}
          e = Math.max(0, e);
          if (e <= 0) {lockT = ENERGY.jetLockout;}
          probe.update(MoveSim.STEP);
          onStep?.(tick + i + 1);
        }
        tick += steps;
        budget -= steps;
      }
      if (tick >= sh.simTicks || budget <= 0) {break;}
      ({inp} = seg);
    }
  }

}
