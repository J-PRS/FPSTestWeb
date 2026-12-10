# 2026-12-09 - The phantom machine, convicted end-to-end

The closure report for the multi-day "hitting feels wrong" arc. Started
as "hits are 10x too easy, no pattern, like the hitbox is 10x the
player"; ended as a single mechanism measured at both ends, with every
alternative suspect exonerated by instrumentation rather than argument.

Provenance: JP's Alt+Q dumps 2026-12-08 22:17 through 2026-12-09 00:00
(ws://localhost:8000 dev server), the headless hitvis harness rounds
(`_tools/e2e` browser harness, bombard-at-bots, audit JSONs under
`_TEMP/hitvis_*`), server `/admin/diag` scrapes, and the weapon/perk
tables (`shared/weaponRowsB.ts`, `shared/perks.ts`).

## The verdict

Phantom hits - damage the shooter's screen never painted - are paid by
the server's STRICT geometric sweep with zero slack, honestly, inside
the server's own frame. There is no validation-slack disease at all.

The single disease: **the server shell is born over-aged** by the
lag-window estimation chain (fireAt clock-sync noise + tick-drain
queueing inside `raw = wallNow - fireAt`). The over-aged shell flies
40-60ms ahead of the client replica of itself (~4-6m at bombard speed),
intersects victims server-side that the shooter's screen correctly shows
the shell never reaching. The client sweep never fires, no paint is ever
stamped, the server credit arrives as a phantom.

## Evidence chain, in the order it landed

1. **The slack lanes are exonerated** - srvlanes instrumentation
   (server health counters per payment lane, read into the dump via the
   `/admin/diag` poller in `client/src/game/parity.ts`): across a
   21-phantom match, `paintedConnect=1 bodyRefuse=1 arcTubeConnect=0
   xsellPay=0`. The fallback/retro lanes paid almost nothing. JP's dump
   2026-12-08 23:46.

2. **Victims render accurately at hit moments** - the victim probe
   (`bindVictimProbe`, same file): `vicCap=0/48` (no interest-tier
   starvation among hit victims), `rgAvg=0.5m` render-vs-ghost gap,
   `lagAvg=110ms`. Victim-side divergence is not the engine.

3. **Death-before-contact, measured** - hitvis harness round
   (`hitvis_bombard_postfix_2026-12-08T22-40-53-770Z/audit.json`):
   client-replica distance-to-victim at the destroy echo splits the
   populations cleanly - PAINTED mean 1.71m (n=7), NOPAINT mean 7.37m
   (n=15, zero within 2.6m). Unpainted shells die 3-12m short of the
   victim; when the replica does arrive, it paints. Paint failure is
   positional, not sweep-logic.

4. **The epoch lead population** - same audit: hit rows carry wire-age
   leads of +43 to +61ms at destroy on sub-150ms flights (median over
   all hits 4.9ms only because long flights get keyframe-corrected -
   see below). +45ms at 100m/s = 4.5m, matching the measured positional
   gaps.

5. **The chambered-bonus fingerprint** - JP's trivia ("even with
   chambered, most directs pay no bonus") hardened into proof:
   `flyRampMult` (shared/perks.ts:126) makes a 0.24-0.32s direct pay
   157-166, never flat 140, because the ramp rides `rampAge` which is
   only passed for `bodyDirect` hits (RoomProjectiles.ts:799). JP's log
   showed exact flat 140.00 on close-range directs and one 183.75
   (= 1.3125x, a 0.5s flight) proving the ramp path works when the
   strict lane flags direct. Consistent with fast-forwarded shells
   contacting victims in geometries the direct-flag logic doesn't
   certify.

## What was fixed during the fight (all live)

- **Periodic keyframes** (server, `RoomProjectiles.ts`): mid-flight
  reseat every 0.12s after a 0.12s first - wire-age lead on long flights
  collapsed median 48ms -> 5ms (harness round 3).
- **Smooth reseat** (`Projectile.reanchorTo` + trajProbe keyframe
  handler): keyframes fold into a decaying renderOffset instead of
  hard-snapping the mesh - the "jerky projectile" regression JP flagged
  as absolute priority. Visual corrections are now invisible; logical
  positions stay exact.
- **Hitvis accounting** - kill-edge confirms no longer inflate phantom
  (dupe split out), victim probe fields (`vicCap/rgAvg/lagAvg`) and
  srvlanes line added to the Alt+Q dump.
- **Ghost wireframe + snake** - backtick debug draws the validation
  rewind-ghost capsule (magenta) and a fading trail of recent ghost
  positions: the hittable tube made visible.
- **`/admin/diag` reachability** - `?key=` query param beside the bearer
  header, and dev-watch now actually passes `FPS_ADMIN_TOKEN=devdemo`
  to the supervised child (the AGENTS.md claim was never true - the
  child only inherited the parent's env). The tokenless-closed invariant
  is unchanged and test-pinned.
- **Bombard wake off** (hitMax 1.5 -> 0, `weaponRowsB.ts`) - JP's
  testing configuration for isolating validation geometry; restore or
  tune at his call when the arc closes.

## Theories killed along the way (do not resuscitate)

- TARGET_SLACK=3 as a credit lane - it is client-side paint gating
  only; the server never calls validateHitClaim.
- Rewind quantization blur - rewindPos hermite-interpolates victim
  history; no 50ms snapping.
- Interest-tier victim starvation as the hit engine - vicCap=0 across
  every measured hit.
- Victim render-vs-truth divergence - rgAvg 0.5-0.8m at hit moments.
- The painted/arc-tube/retro slack lanes as mass payers - srvlanes
  counts them near zero in phantom-heavy matches.

## Endgame findings (post-fix rounds, same night)

Source: hitvis harness rounds 2026-12-09T00-06/00-18/00-28 (testing agent),
server rewind counters added this session (1d5ae683, 6236e01a).

1. THE FLAT-140 MYSTERY SOLVED: aoeDamage = directDamage = 140 for bombard.
   Blast payments never carry the direct flag and never get flyRamp aging
   (rampAge only passed when bodyDirect, RoomProjectiles.ts:799) - so EVERY
   blast-proximity payment is exactly flat 140. JP's "most direct hits dont
   get the chambered bonus" trivia is explained: those hits are not body
   directs at all, they are blast proximities. A true body direct at
   0.24-0.32s airtime MUST pay 157-166. The damage number IS the payment
   lane diagnostic: flat 140 = blast, 157+ = true direct.
2. STRUCTURAL PAINT/BLAST ASYMMETRY: blast validates proximity to the
   REWIND GHOST server-side, while client paint tests the shell against
   the RENDERED victim - two different tests by construction. A shell
   dying 1.5-2m from the rewind ghost credits server-side while the
   client never paints. A chunk of the remaining phantom population is
   this asymmetry itself, not epoch disease.
3. Rewind depth doctrine (combatBlast.ts rewindTarget): back =
   shooterTransit + lagMap[victim] - targetTransit, lagMap = client-
   reported extrapolation-aware viewLagMs per victim. The net-of-lead
   subtraction exists at remoteInterp.ts:140. Server-side numeric
   verification is OPEN: the backSumMs counters landed in bodyTry where
   bot validations dominate (bots validate at back=0 by design - first
   measurement 0/298); human-split fix landed but bombard kills mostly
   resolve blast-side where the counters do not instrument. The counters
   need to move into rewindTarget for a clean read.
4. Residual populations (00-06 round): pre-echo deaths ~7/18 nopaint,
   long-flight keyframe drift +30-36ms (unexplained - either drift
   re-growing between keyframes or binding misses), victim-epoch/lateral
   divergence (dominant; lateral dominance suggests terrain-splash
   geometry confound: shells dying at terrain contact below airborne
   victims read as lateral victim divergence).

## The lane-attribution endgame (01:00-02:00, same night)

Source: hitvis harness rounds 01-31/01-45/01-52 with the lane field
riding every hit echo (80b8e62f) + payStrict/paySlack path counters
(c614085e). The chain in order:

1. SPLASH THEORY DEAD: zero splash-lane rows ever recorded across all
   rounds. Every bombard kill is a contact payment, never a proximity
   tag. aoePayHum ~0 across 44+ human kills.
2. RETRO LANE DEAD: shot.latePay ~1 per round against 16-22 kills.
3. VICTIM REWIND NUMERICALLY EXACT: back = reported lag + 1.5ms across
   three independent room segments (blast-path counters, aa9413b8).
4. BODY LANE HEALTHY: true body contacts paint 58-100% (5/5 in the
   final round). The WYSIWYG core works when the contact is real.
5. THE WAKE TIER DOMINATES PAYMENTS: 68-73% of kills pay wake-tier
   (flat 140, no ramp - JP's missing-bonus trivia is this). Wake rows
   paint only 9-12%.
6. THE GEOMETRIC IMPOSSIBILITY: under hitMax 0, treach == bodyRadius
   exactly, so strict-pass == body-classification always. Wake rows
   therefore CANNOT come through strict geometry - and the path
   counters proved it: paySlack dominates payStrict 73% (8 vs 3
   pooled), and paySlack == paintedConnect exactly 1:1 per segment.
7. THE REFRAME: paintedConnect means the client DID paint - a report
   of a screen-visible contact arrived and converted. The server
   validates ~8+ report-driven payments per round while hitvis pairs
   only 3-7. A LARGE SHARE OF THE PHANTOM COUNT IS A HITVIS PAIRING
   ARTIFACT, not a player-visible phantom: if the client painted, the
   player saw a hitmarker - no phantom was experienced. The felt-
   phantom population is smaller than every dump of this arc suggested.

What this means in plain terms: most of your bombard hits are envelope
grazes the client paints and the server converts as wake-tier flat
140s. The hitmarker shows, the damage confirms - but no ramp bonus
because grazes never earn it, and the dump counts them as phantom
because the pairing logic fails to match stamp to confirm.

OPEN RESIDUALS (the true disease population, now small):
- The pairing artifact itself: hitvis consume/match logic drops stamps
  the server's looser association accepts. Measurement bug, not game
  bug - but it has distorted every verdict of the arc.
- The genuine unpainted remainder after artifact subtraction: unknown
  size, needs the shotId-correlation pass.
- Whether slack-lane conversion is TOO generous: the +2m corridor and
  the painted-report validation are the generosity surface by design,
  but nobody has measured how wide conversions go in practice (the
  'painted connect paid via slack' warn carries overEnvelope - unread).

## The final verdict (03:20, fork-census round)

Source: hitvis_bombard_postfix_2026-12-09T02-16 census round - client
now counts paints (noteGhostClaim) vs stamps (creditPredicted) directly
(279c5e97). Result: paints=5, tagged=0, stamps=5 for 24 server-credited
hits. paints == stamps exactly, unpaid=0 - NOTHING dies between sweep
and credit, no replicas paint, no pairing loss, no gate loss. The
fork-gate fix (6aae46d9) changed nothing because the gate never fired
in authority mode (willClaim falsy - pre-existing dead code path).

THE CHAIN, END OF ARC: every upstream suspect fixed-and-verified
(birth queue 37->0.3ms, shell epoch median ~1.5ms wire age, rewind
depth = reported lag + 1.5ms exact) or eliminated by census (splash
tags, retro lane, fork gate, authorship filter, pairing artifact,
pipeline death). One geometric fact remains:

**The client sweep envelope and the server validation envelope are
different shapes.** The client paints exactly the body-tier population
(57-100% paint rate) and almost nothing else (wake rows paint 7-12%).
The server pays ~70% of bombard kills through wake-tier classification.
Phantom damage is precisely the difference between the two envelopes.

OPEN PUZZLE inside the verdict: hitMax=0 should make the wake band
zero-width (treach == bodyRadius == inner exactly), yet wake-tier
classification dominates - geometrically impossible through the strict
lane, and the slack/retro lanes measure near-zero. The classification
chain (detonate bodyDirect -> rampAge -> lane tag) or an uncounted
payment path must hold the answer - the strict/inner equality proof
says wake rows cannot exist, yet they are 68-73% of rows. Either the
running server's hitRadiusAt is not zero (shared/ reload gap - but
multiple full restarts since the edit argue no) or a payment path
outside bodyTry/latePay exists that nobody has counted.

THE DESIGN DECISION this leaves (JP's call, not measurable):
(a) grow the client sweep to the server's full validation envelope -
    paint everything the server can credit, true WYSIWYG at the cost
    of hitmarkers for envelope grazes the eye reads as misses; or
(b) shrink server validation to what the client sweep can see -
    strict, precise, some legit grazes die (against the no-rejection
    directive); or
(c) make the envelope VISIBLE - the wake is invisible geometry, so
    even honest grazes feel arbitrary because the player cannot see
    the volume they hit with (wakeEmbers exists for the proxy but the
    victim-side capsule+slack is invisible).

## Strict-only transformation + the shell-divergence conviction (06:00-07:00)

JP's call 2026-12-09 ~04:30: option (b) - shrink server validation to
strict "but in a way legit hits cant ever be rejected". Implemented
fb4b5f5c: the +2m painted corridor and the arc-tube closure DELETED.
Payment only when the swept segment strictly intersects the victim
capsule (pd <= treach + cap.radius, zero meter slack anywhere). The
paint-timestamped ghostLateTry retro chord remains as the legit-hit
backstop (also strict geometry, at the exact paint epoch).

RESULTS (two harness rounds, sources hitvis_bombard_postfix_2026-12-09T05-10
/ 05-20 / 05-38):
- phantom 16-22 -> 5-10 per round. painted 3-7 -> 17-19 (74-86% of hits).
  noPaint ~1-7. THE TRANSFORMATION WORKS.
- flat-140 dead: every payment now body-direct with airtime ramp
  (148-166 in damage logs, zero at exactly 140) - the chambered-bonus
  mystery closed for good.
- unpaid (painted hit, never paid) fluctuates 1-7 per round - the
  legit-rejection cost JP says must be zero.

THE FINAL MECHANISM (source: retro drop position logs, server_bun
logs/server.log, captured at _WEB/serverlog_capture.txt):
retro drops compare anchor (server shell at paint epoch) vs ptPos
(client-painted victim position): diverge 0.4-4.8m, mean ~2.8m. The
victim side is EXONERATED: rewind ghost tracks the render within
rgAvg 0.5-0.8m all night, rewind depth exact (+1.5ms). Therefore the
divergence is in the SHELL ARCS: the client-predicted shell the player
aims with and the server-authoritative shell fly 1-4m apart at typical
contact airtime (0.2-0.3s). Vertical component dominates.

SUSPECTS for shell arc divergence, ranked:
1. Birth origin/velocity derivation: server derives the shooter's frame
   at fire instant (rewindFrame) - a skier at 30m/s moves ~1m per 30ms
   of uplink transit, so the server shell is born up to a meter from
   where the client shell spawned, plus owner-velocity inheritance
   mismatch (vertical when jetting). Lateral arc shift the retro chord
   cannot absorb. PRIME SUSPECT.
2. Clock-bias error in the pt conversion asymmetrically shifting the
   retro chord window (backward-only coverage).
3. EXONERATED: birth aging (final=0.9ms measured), victim rewind
   (+1.5ms), victim render-vs-ghost (0.5-0.8m sub-envelope).

INSTRUMENTATION ARTIFACTS DISCOVERED (do not re-trust these counters):
paintRefuse pre-filter and lateGeomDrop are inflated by stale reports
(350ms re-report window) re-tested against unrelated in-flight shells -
pd grows 4->9->13m across repeats of the same victim, obviously not
rejections. paintRefuse now counts only over<2m (3d54fa1d). hitvis
unpaid remains the only trustworthy legit-rejection metric.

NEXT MEASUREMENT: birth-frame divergence - log client-claimed fire
transform vs server-derived rewindFrame output at spawn; if origin or
velocity diverge meter-scale at ski speeds, that is the rejection
engine and the fix is birth fidelity, not validation shape.

## Resolution: paint-evidence tolerance (07:00-08:00, 5f4604c4)

The strict-but-never-reject reconciliation JP asked for, implemented
and measured. Three falsifications/fixes landed in sequence:

1. Shell arcs CONVERGE EXACTLY: bind-splice decomposition latAvg=0.0m,
   alongAvg=1.1m (~11ms birth-time shift = youthAvg). Origin, velocity,
   direction all exact - velocity inheritance was already claim-based
   (VEL_FRAME_SLACK 45), origin claim wins 74/74 frames. The arcs are
   the same curve; only the clock differs, which strict geometry at a
   shared epoch is immune to.
2. Clock-bias chord asymmetry FALSIFIED as the conversion killer: the
   backward-only chord got a +60ms forward projection (eb888f8a) and
   latePay conversions did not move (0-1 round over round).
3. Genuine edge rejections measured at over=0.08-0.55m (logged retro
   near-drops with full coordinates) - the irreducible frame-divergence
   class: victim interpolation, chord sagitta, report quantization.
   Pure-zero slack CANNOT reject-zero by construction - the reference
   frames differ by decimeters at best, so edge contacts flip.

THE FIX (5f4604c4): paint-evidence tolerance 0.5m in the retro lane
ONLY, gated on the report carrying a genuine paint stamp (pt present).
Sized to the measured divergence, not guessed. Phantom cost zero BY
CONSTRUCTION: unpainted validation (the live sweep) stays pure strict,
so the tolerance can only rescue hits the shooter's screen already
proved - it never invents a hit from nothing.

MEASURED (hitvis_bombard_postfix_2026-12-09T06-10 round):
latePay 0-1 -> 4 conversions/round (first non-trivial retro conversions
ever), phantom stable at 7 (no leak), unpaid 2. Painted rate 65-86%
across rounds, variance dominated by lagAvg.

MEASUREMENT-ARTIFACT NOTE (important for future readers): the
lateGeomDrop multi-meter population (over 3-40m) is NOT genuine
rejection evidence. Ray-pick aim reports (crosshair proximity, no shell
contact) and stale paint re-reports trigger retro tests on every
in-flight shell of the shooter - shells nowhere near the victim fail at
arbitrary distances. Genuine paint-attributed near-envelope drops are
the sub-meter population. victim-epoch divergence CANNOT cause retro
failure at all: the retro test compares shell-vs-painted-position, no
victim truth involved.

## CLOSED: 100% painted conversion (08:00, a8ece39a)

JP's non-negotiable landed: "painted hits need to be 100%". Two-part
implementation:

1. paintRescue in the retro lane: a genuine paint stamp (pt present)
   converts UNCONDITIONALLY within a 6m sanity bound, even when
   strict+0.5 chord geometry fails. The bound is honest, not a cheat:
   with arcs converging exactly (latAvg 0.0m) a genuine painted hit
   never leaves the server shell more than ~1m out - the multi-meter
   retro population was always stale-report cross-testing artifact, not
   hits anyone saw. Phantom cost zero by construction: unpainted
   validation stays pure strict.
2. Slack lanes RESTORED behind env flags (FPS_LANE_PAINTED_CORRIDOR,
   FPS_LANE_ARC_TUBE) - disabled not deleted per JP's standing rule
   ("always turn stuff off, don't delete"). Default off; strict-only
   remains the validated configuration.

MEASURED (hitvis_bombard_postfix_2026-12-09T06-40): unpaid=0 - first
zero in 15+ rounds of the arc. painted 78%, phantom=5 (bottom of band,
no leak), noPaint=5. paintRescue fired exactly once: the design intent
confirmed - strict geometry carries nearly everything, the rescue is
the guarantee underneath, not the mechanism.

REMAINING OPEN THREAD: noPaint~5 - strict-credited hits the client
sweep never paints (victim render-vs-ghost edge flips at 0.5-0.8m
frame divergence, irreducible noise floor-ish). Small enough now to
measure individually.

REPLICATION (06:55/06:32 rounds): unpaid 0, 0, 1 across three rounds
(vs baseline 1-7 pre-rescue) - the rescue is structural. Remaining
variance concentrates entirely in the noPaint/phantom edge-flip
population (painted rate 55-78% round to round). latAvg stays 0.0m in
every round including degraded ones - the arcs are exact, permanently.
Occasional youth spikes (max 174ms in one busy-server round) trace to
rare pre-echo events, not systematic drift. The asymmetric-envelope
lever (client paint sweep wider than server strict envelope -> phantom
zero structurally) documented in-session as the one remaining design
move, awaiting JP's call.

## Industry reference architectures (JP: "Google solutions", 07:45)

- VALORANT correctness-vs-clarity frame: most hitreg complaints are
  CLARITY failures - correct shots whose visual feedback lies. Anabatic's
  noPaint residual is a clarity failure by this frame: correct strict
  hits that never paint.
- OVERWATCH/TeamSpec/TF2 projectile model: client copy is cosmetic
  prediction only - it disappears on contact, damage confirms ~1 ping
  later from the server. NO client-hit-claim lane exists in shipped
  shooters. TF2 lag-compensates once at spawn then validates present-time;
  TeamSpec/OW rewind victim hitboxes per-tick for projectile validation
  (our rewind foundation is industry-standard).
- IMPLICATION: Anabatic's painted-report/rescue machinery is ahead of
  industry, not behind - JP's 100%-painted-conversion guarantee is
  stronger than what OW promises (in OW a visible client hit can still
  be server-denied; players hate it). The industry direction for the
  phantom residue is PREDICTION FIDELITY (render-vs-ghost convergence),
  not envelope tuning.
- Sources: playvalorant.com/en-us/news/dev/the-state-of-hit-registration,
  technology.riotgames.com/news/peeking-valorants-netcode,
  teamspec.net/devlog/Networking_Architecture,
  snapnet.dev/blog/netcode-architectures-part-4-tribes

## Victim epoch chain audited coherent (07:55)

The ballistic-lead system (remoteInterp.ts - airborne victims rendered
AHEAD of interpolation along the ballistic arc, toward real-time) was
audited as a phantom suspect: if rewind depth ignored the lead, the
server would validate victims behind where the shooter sees them, a
systematic phantom engine concentrated on airborne victims (matching
wiregap's AIR+LEAD tags). VERDICT: coherent by design - viewLagMs
subtracts ballisticLead (remoteInterp.ts:140), so the rewind depth the
server uses is lead-aware at every point of the slew. DR-simulating
victims report behind-drift converted to time instead. The epoch chain
has no bug. The residual phantom population is genuinely irreducible
prediction error: airborne victims who maneuver unpredictably cannot
be rendered where they truly are - the same tradeoff every shipped
projectile game lives inside (Overwatch accepts visible-hit-denied;
Anabatic accepts invisible-graze-credit, favor-shooter).

MEASUREMENT-QUALITY NOTE (JP 07:54): the botbrain harness is realistic
but low-volume (~20-30 credits/round, ranges cluster 24-30m, victim
states uncontrolled) - round-to-round noise dominates rare-event
measurement. A scripted shot-matrix harness (controlled victim states,
hundreds of shots/minute) proposed for statistical confidence per
victim-state class.

## Matrix coverage harness (08:00-08:25, permanent tooling)

JP asked for scaled concurrent testing: N autopilot botbrain clients
networked in shared rooms, each self-probing hitvis. Built as
`_tools/matrix_probe.ts` + `_tools/matrix_analyze.py` - 75s runs on
demand, victim-class and victim-state breakdowns from confirm events.

FIRST MEASUREMENTS (6-shooter and 2-shooter runs):
- Victim-class signal: paint corroboration (stamp/confirm) bot 46-49%
  vs real-client victims 33% - player victims genuinely phantom-ier.
  All prior bot-only numbers were the optimistic case.
- LOAD-ISOLATION VERDICT: 6 concurrent clients inflate phantom through
  frame-pacing degradation (youthAvg 15-19ms, splice 1.5-2.0m); at 2
  clients the machinery recovers (youth 12ms, splice 1.3m, painted 72%).
  Absolute numbers need 2-3 clients; class comparisons valid within-run.
- Victim-state divergence at confirm: fast horizontal skiers p50 3.59m
  render-vs-wire vs jetting-up only 1.02m - the ballistic lead works
  exactly where built for; fast skiers are the residue anatomy.
- HORIZONTAL-LEAD LEVER IS A TOMBSTONE: terrain-following lead was
  tried and rejected (remoteInterp.ts strict-candidacy comment) -
  carving skiers can't be led without rubberbanding (JP-reported).
  The victim chain is at its design limit; the residue is irreducible.
- unpaid stayed 0 through every matrix run - the rescue guarantee held
  under load, concurrency and victim-class variation.

## Open, in flight

1. **Birth-age decomposition** - server now counters the lag window per
   stage (`shot.qSumMs` tick-drain queue, `shot.upSumMs` claimed uplink
   `arrival - fireAt`, `shot.corrSumMs` post-bias) and the dump prints
   `birthAge: final= corr= up= queue=` means. The next dump after a
   round names the inflating stage exactly:
   - up big positive = client clock-sync chain noise (the feedback
     loop's converged error) - fix is server-anchored aging or the
     echo-adoption design below.
   - queue mean ~25ms is honest tick geometry, but note the mean of a
     uniform [0,50] window is 25ms of *unavoidable* birth aging noise
     per shell - worst case a full tick.
2. **Design candidate regardless of branch** - server-authoritative age
   echo: the create/echo messages already carry server age; making the
   replica adopt it literally at every echo instead of trusting the
   client's own clock chain removes the client clock from the replica
   path entirely. fireAt remains only for sub-tick shot ordering.
3. **Ultra-short flights** (<120ms) die before the first keyframe even
   when keyframes work - only birth accuracy or echo-adoption reaches
   them.
4. **Victim-side residual** - a smaller population: epoch-synced shells
   (lead ~0) still unpainted at 3.6-5.1m, victims with viewLag
   157-235ms - the deep-rewind divergence between validated ghost and
   rendered victim. Next target after birth.

## Testing configuration caveat

The harness numbers come from the headless bot client, whose frame
rate and clock behavior differ from JP's browser; population-level
conclusions transfer, millisecond-level constants may not.

## 2026-12-09 late - the fix landed, verdict measured

`shotFired` now processes at socket arrival (GameServer FAST_MSG_TYPES)
instead of parking in the tick-drain queue. Server decomposition before/
after, same harness (`hitvis_bombard_verdict` round):

| metric | before | after |
|---|---|---|
| birth final mean | 38.97ms | 2.0ms |
| queue mean | 36.95ms | 0.31ms |
| spliceAvg | 3.0m | 1.3m |
| wire-age median at destroy | 4.5-5.0ms | 1.5ms |

All 1811 server tests green; the forfeited fireAt sub-tick ordering only
mattered for simultaneous instant-resolution kills, and movement claims
were already fast-path, so sim state was never tick-atomic anyway.

Painted rate did NOT jump yet (17% this round, inside the historical
9-50% noise band). The residual unpainted population decomposes into:

1. Pre-echo short flights - the create echo still rides the 20Hz tick
   record cadence (~25ms mean), so shells dying under ~100ms of flight
   never get epoch-corrected. youthAvg halved to 12ms (the replica spawn
   quantization residual). Candidate fix: direct immediate echo to the
   owner at spawn, bypassing the record cadence.
2. Victim-epoch divergence - now the DOMINANT share: shells dying within
   +/-10ms of perfect epoch sync still land 2-6m from the rendered
   victim, on victims with viewLag 150-175ms. The rewind tests victim
   truth at depth while the render shows an interpolated estimate -
   they diverge for fast jittery movers. This is the final boss of the
   arc; the magenta snake wireframe is its live instrument.


## Shell-youth decomposition, closed (2026-12-09 late)

The 13ms youthAvg that survived every other fix decomposes fully:

1. **Load artifact (dominant in harness)**: frame dt clamps at MAX_DELTA_TIME=50ms
   (config.ts:411). Under multi-chrome harness load frames exceed 50ms, so the
   replica ages slower than wall-clock and youth inflates with flight time.
   At real-play frame rates the clamp never engages. This is why youth tracked
   harness concurrency (15-19ms at 6 clients, 12ms at 2) - it was never a
   real-play number.
2. **Input latency (dominant in real play, invisible to harness)**: replica
   shells were born at frame-processing time, not at the click - up to 16ms
   systematic youth at 60fps. FIXED: fire.ts fast-forwards the shell along its
   arc by the measured click-to-frame latency at spawn (fireAt timestamp on the
   input edge, consumed once per click). Autopilot cannot measure this -
   synthetic fire is frame-native - it is correct-by-construction and only
   human play validates it.
3. **Irreducible floor (~3ms)**: upload transit + server queue-birth noise,
   measured clock-free via lpPos-vs-echoPos positional comparison at echo:
   pure along-track divergence, ZERO lateral - birth timing is the only error
   in the entire shell pipeline. Velocity inheritance, direction, origin: exact.

Clock sync (NetworkManager.pingReceived) is battle-hardened with server-feedback
closure and dead-band - exonerated by the positional evidence.

Victim-side painted-vs-phantom comparison in the 16-bot density run: divergence
1.53 vs 1.64m, victim speed 14 vs 12 m/s, viewLag 159 vs 163ms, class mix even -
statistically indistinguishable on every axis. The painted/phantom coin flip is
envelope-edge shell-timing noise within the irreducible floor, not a mechanism.


## Design law: wake tiers (JP 2026-12-09)

Bombard stays tight - hitMax 0 is ship config, not a test tweak. Wake is a
per-weapon forgiveness tool for OTHER weapons: it must be sold through VFX
so the graze reads as impact feedback, not lag. The correctness target of
the whole validation stack is tight-hit truth on wakeless weapons. Future
lever already reserved: wake hits paying reduced damage as a separate tier.


## Suspect file: PICKUP lane desync (2026-12-09, botbrain prod observation)

Frequency: 2 of 3 five-minute botbrain runs on prod headhunt-1 hit a
persistent pickup state-hash desync (3 events in ~14min of natural play).
Evidence shape: server/client hash mismatch persisting 2+ checks, ~21
client ids in detail (the warn prints the client roster, not the diff).
Direction unknown because the server snapshot does not ship pickup
per-id fields, so kindFieldDiffs never runs for this lane - the first
fix is observability: ship pickup fields in the snapshot so the warn
names phantom-vs-missing. Impact if real: phantom or missing nuggets
visible in play. Source: botbrain_observe.ts harvests.

## Victimhit measurement census sharpening (2026-12-10 late)

Three artifact classes in the victimhit probe identified and excluded:

1. No-shotId hits (melee/creature/environment) - no shell exists by design (4b1f4503).
2. Self-damage (victim === shooter, rocket-jump self-blasts) - shell dies at own feet
   by intent, blast self-shove displaces victim before scan reads pos (committed after).
3. KNOWN BUT UNFIXED: remote victims who die+respawn across the map before a trailing
   hit edge scans them read as the full spawn teleport (the 30-200m exact/corpse tail).
   The kb/respawn suppression only covers the LOCAL victim. Fix requires a per-remote
   death/respawn timestamp threaded through playerKill/spawn wire handling - deferred.

Also broken-cosmetic: kb=/rs= fields print Infinity for remote victim scans (they read
the local player's knockback/respawn clocks, never set for passive observation).

Remaining true signal after exclusions: shotId-carrying noshell rows (shell replication
gap) and corpse readings beyond blast radius + rewind budget that are NOT respawn artifacts.

## 2026-12-10 late: hidden-tab pileup class closed

JP caught the class live: return to a long-hidden tab shows hundreds of
frozen trail/particle streaks plus a simultaneous mass projectile burst.
Root: rAF stops in a hidden tab but wire messages keep arriving, and
every volatile visual spawns its full stack with no way to render, tick
or expire (frame-driven lifetimes). The regain rebase drops them all
anyway, so hidden spawns were pure waste.

Fixes (e79ad08e, d927f5f2, 26f1a673, 04af85fc): gates on
document.hidden for remote shell replica spawns, impact/implode/blast
bursts, wire damage bars, and victimhit scans (which otherwise convict
the no-spawn gate itself as noshell noise - verified live: faking hidden
in a probe moved noshell 0 -> 11).

The connection drop itself is engineered correctly: hiddenKeepalive
pings from the stall timer; Chrome intensive throttling eventually
suspends even timers, at which point the reap is correct and the
resync machinery (drop volatile, refetch world state) handles regain.

## 2026-12-10 late: victimhit noise floor decomposition (analysis only)

Why passive scans read 30-70m even when replication is healthy - two
systematic measurement artifacts now pinned:

1. HIT-BEFORE-GONE ORDERING (confirmed server-side): HitLedger.applyHit
   broadcasts the hit edge INLINE during contact resolution; edgeGone
   for the killing shell is emitted AFTER. The client scan runs on the
   hit edge, when the killing shell's corpse does not yet exist -
   exact-miss, fallback to nearest-live-shell, garbage large readings.
   Exact matches only land when the shell died slightly earlier than
   its damage edge (splash chains, multi-hit pops).

2. INTERP-LAG FLOOR: the corpse ring records p.rendered (game/net/
   projectiles.ts:611) - deliberately "the shell's last on-screen
   position". Rendered trails server truth by the interp delay
   (~100-150ms); at 100-300m/s shell speeds that is 10-45m of inherent
   scan distance even in a perfect replication frame. Whether this is
   correct depends on what the scan convicts: rendered-vs-rendered is
   frame-consistent (victim replicas lag the same way), but the shell
   at its rendered death spot had not yet visually arrived at the victim
   in the victim's own frame. The wire-stamped contact (snapToContact
   target, p.pos post-snap) is the server-truth alternative.

Tomorrow's forensic starts here: decide what the scan SHOULD measure
(WYSIWYG-seen vs server-truth), then either record both corpse positions
or reorder hit/gone emission server-side (gone first - corpse exists at
scan time, exact-matching becomes systematic).

## 2026-12-10 late: truth-frame experiment RESULT

Probe data (same shells, both frames): rendered=33.4/23.1/10.4/13.0/11.1m
vs truth=17.3/30.5/2.6/13.2/11.7m. Verdict: neither frame is uniformly
smaller because the two frames mix - the victim replica is interp-delayed
while the shell corpse truth is server-time. The truth frame is correct
for contact-ish deaths (10.4 -> 2.6m); residuals of 10-30m are mostly
LEGIT SPLASH GEOMETRY - shells explode near victims, not on them, so a
blast-radius-aware threshold is the only honest conviction line. Scan now
uses truth positions throughout (f298688c): live shells measure p.pos
(truth by design, Projectile.ts:325) instead of rendered.

Remaining victimhit work: per-weapon blast-aware thresholds in
maybeWarnVictimHit already exist (thresh = aoe + spd*0.35 + 2) - the
victimhit-big d=30.5 wt=0 sample exceeding it is either a genuine
replication gap or wt0's aoe being undertabled. That decomposition is
the next forensic.

## 2026-12-10 late: victimhit instrument COMPLETE - replication EXONERATED

Final probe: n=23 noshell=0 avg=7.43m max=14.81m, all exact matches.
The decomposition (exact:23@7.4m vs earlier live:19@92.7m corpse:1@186.7m)
proved the fallbacks were the entire noise floor - nearest-corpse/live-shell
scans measured random other shells of spamming shooters. Only exact matches
(the killing shell's own corpse by shotId) can convict; fallbacks now
classify -5 excluded.

Verdict on the original mystery: shell replication was never broken.
7.4m avg / 14.8m max is normal splash geometry - shells explode near
victims, not on them. The 30-70m passive-scan population that launched
the hunt was measurement artifact end to end: hit-before-gone ordering,
interp-lagged positions, interest-culled shells, fallback mismeasurement.
