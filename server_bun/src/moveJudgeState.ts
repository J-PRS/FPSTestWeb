// Shadow state contract for MoveJudge - the lifecycle, energy,
// ordering, and link-quality facts the verdict logic reads. Kept apart
// from the verdicts so the enforcement policy file stays navigable.
import type { MoveInput, MoveSim, SimSnapshot, Vec3Like } from '../../shared/movement.ts';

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
  /** Swinging chain (belt Chain): the rope lifecycle record the probe
   *  replay and the release broadcast read. fromTick/untilTick are in
   *  simTicks (MoveSim.STEP quanta); untilTick stays undefined while the
   *  rope is live. The force itself lives on sim.rope - this record is
   *  the wire/judge half, kept after release so replayWindow can gate
   *  the probe's rope window. */
  rope?: { x: number; y: number; z: number; len: number; fromTick: number; untilTick?: number };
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
