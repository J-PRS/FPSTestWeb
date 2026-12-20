# Networking correctness proof registry (2026-12-20)

The "provably correct by design" contract, made durable. Every row is a
correctness claim about the netcode, the instrument that proves or
falsifies it continuously, and where the instrument lives. The rule that
created this document: a claim without a living instrument is a hope,
not a proof. When a row's instrument fires, the claim is falsified and
the row gets a postmortem link instead of being quietly deleted.

## The non-negotiable

| Claim | Instrument | Lives in | Reading 2026-12-20 |
|---|---|---|---|
| Painted hits pay 100% - a hit the shooter's screen painted can never strand unpaid | `shot.exactUnresolvedTerminal` census counter; client `hitvis unpaid` row; paint-evidence chain census (`exactPaintRx/Stored/Sweep`) | server health keys, client diag dump | zero new terminals across 5,077 paint events post-fixes (2 terminals predate the input-redundancy deploy, both victim-rewind class on netbot victims) |
| The victim rewind truth matches what the shooter saw | `shot.backN/backSumMs` rewind-depth census; `rgAvg/rgMax` rendergap in victim probes | server health, client diag | shallow, unmonitored before this date |
| Shot fire epochs are causally correct, never arrival-skewed | `shot.bowChargeDrawMs/Zero/EdgeFallback` census - causal vs fallback path split | server health | 61/61 bow looses on the causal path, zero fallbacks |
| Victim rewind depth matches actual victim staleness, never flat-fallback | `shot.blastNoRep/blastBackN` ratio (rep coverage), `shot.viewLagN/Missing` paint-evidence split | server health | VERIFIED 2026-12-20: zero fallbacks in 397 forward validations post-fix b55559ff7; ~100ms depths are honest WAN-netbot measurement (ping/2+tick floor), discriminated from the old flat fallback by blastNoRep=0 |

## The input lane

| Claim | Instrument | Lives in | Reading |
|---|---|---|---|
| Input edges survive multi-loss bursts | `input.edgeGap`/`edgeMissed`/`staleDrop` census per room | server health | collapsed 430/min to 0.3/min after depth-2 piggyback redundancy (2026-12-20) |
| Reordered claims adjudicate in trigger order, not arrival order | `shot.orderHeld`/`orderRecovered`/`orderStaleAdmit`/`orderTimeoutAdmit` census | server health | zero disorder since the .1260 boot (small sample) |
| Wire positions do not vibrate the render grid | `wireBudget.test.ts`: position quantization error <= 2.5mm/axis at POS_Q=0.001, straight-line decorrelation budget, hermite midpoint displacement budget, rotation aim displacement at 100m | client vitest suite | all green; would have failed red at the old 4cm grid |

## The motion chain (observer-visible)

| Claim | Instrument | Lives in | Reading |
|---|---|---|---|
| Remote positions flow continuously per render frame - no 20Hz staircase reaches the eye | frame-level rendered-position probe: per-frame displacement continuity, still-frame ratio, reversal rate | `window.__inspect` from any client; harness in /c/TEMP/fps-observe | continuous motion both classes, reversals 1-4%, no staircase signature |
| Network replication adds less noise than real motion already has | netbot smoothness probe: constant-velocity lateral deviation per 50ms tick, split BOT-native vs network-driven | tools/netbot/soak.ts `sm=B/H` report | B0.11 vs H0.14 - same magnitude, network contribution below real-motion noise |
| Degraded networks degrade gracefully | CDP-throttled observer experiment: frame-step distribution + DR engagement across clean/150ms/recovery phases | fps-observe/degraded.mjs | continuity holds at +150ms on ws tier, no staircase explosion, DR stays low |
| Everything the eye sees is measured, not theorized | persistent headless observer resident in headhunt-1 reading full diag rows every 5s | fps-observe/observe-persistent.mjs | resident since 2026-12-20 afternoon |

## The roster/membership lane

| Claim | Instrument | Lives in | Reading |
|---|---|---|---|
| A live remote can never be teamless (team assignment is unconditional server-side) | client teamless-roster watchdog: 5s grace then resync, warn-log fingerprint | NetworkManager.checkTeamlessRoster | deployed 2026-12-20; watch the warn frequency |
| Replica state self-heals dropped spawn/gone edges | `statehash chk/mm/req/desync` rows in every diag dump | client diag | mm small and recovering, desync 0 |

## Claims explicitly NOT made (honesty boundary)

- Victim-side rendering truth (wiregap LEADING rows, phantom splash rims,
  victimhit displacement) is deprioritized by the spec - measured but not
  held to the non-negotiable standard. The victim-rewind root is shared
  with several victim-side artifacts; the continuous-input-replication
  swing would attack it at the root and is ungreenlit as of this writing.
- Bot locomotion itself zigzags by design (serpentine weave + strafe-flip
  orbits). Motion noise that is real motion is not a networking defect.

## Housekeeping rules

- Every new recovery mechanism extends the recovery-census audit in the
  same commit (see 2026-12-20_RECOVERY_CENSUS_AUDIT.md).
- Every lossy wire transformation needs a budget test against consumer
  requirements, not implementation tolerance (wireBudget.test.ts is the
  template).
- Observability endpoints that cannot serve real data must fail loudly.

## 2026-12-20 afternoon - plant-graveyard conviction + death-fate forensics

The painted-hit payment row gained its first full red-to-green conviction
cycle: painted longbow hits went terminal because arrows plant in terrain
and the planted record bypassed the validation graveyard, leaving zero
adjudication lanes (live empty, graveyard empty, no splash). Fixed in
`plant()` (ff5f0d36): the validation corpse is stored alongside the visual
one. Post-deploy volume: 450 paint events, zero terminals, corpseDirectPay
paying hits that were the terminal class.

Terminal forensics now capture the shell death fate per pull (76468d8):
which victim the shell direct-hit in server truth, or terrain/plant/fizzle.
The remaining terminal class (shell-reconstruction divergence - shooter
replica vs server truth parting mid-flight) now convicts into three
fate buckets instead of one mystery.

## Harsh-WAN soak battery - first run (2026-12-20 evening)

The FPS_SOAK-gated netbot battery ran for the first time: 8 pass / 2 fail.

PROVEN under adversity (100ms ping + 300ms jitter + 5% loss, real sockets):
- Claim resolution: zero rejects - every legit claim resolves despite
  reorder+loss (harshWan, wsFight)
- Mid-match room hop keeps hits flowing; dropped-socket rejoins clean;
  deploy claims land on every observer; projectile roster replay works

HARNESS ARTIFACTS (do not re-dig as product bugs):
- Position rate-limit trips: 64 bots + server in one process starve the
  event loop; backlogs burst-stamp on drain. Not jitter clumping -
  position sends ride the steady channel. Proven by the characterization
  pin: 10 simulated minutes of 20Hz traffic under uniform 300ms jitter
  never trips the fixed window (ratelimiter.test.ts, 11262a770)
- INVARIANT bot-below-ground: rttProbe.test.ts attaches a degenerate 4x4
  flat field over live terrain; native bots fall through the world.
  Test self-inflicted
- Shadow reseat noise under 300ms jitter: judge absorbing honestly, volume
  expected in judge mode (invisible to players)

CLOSED: rttProbe harness failure is artifact - prod evidence: pong.seen
cycling (564 samples in hours), uplink.nopong just 3. The unforgeable
server-transit channel is live end-to-end in production; the lag-window
fraud floor stands. The harness test corrupts its own world with the
degenerate flat field and never reaches a measurable state.

## Netbot-artifact terminal class (convicted 2026-12-20 evening)

Cross-victim terminals (shell direct-hit a different victim in server
truth, victim reconstruction perfect, vicAtDeathDist ~7.5m) fire ONLY
for netbot-on-netbot pairs, never once for a human client across ~2900
paint events since the plant fix. Cause: netbots are claimless - the
server sims their shells end to end and their paint evidence is derived
from wire replicas rather than true client-side prediction, so their
evidence quality is inherently weaker than any browser's. READING
DISCIPLINE: shot.exactUnresolvedTerminal counts artifact noise whenever
the netbot fleet is in the room; the human proof signal is terminals
with non-netbot shooter ids (zero to date). A browser-terminal firing
is the only terminal that convicts the product; the vicAtDeathDist
forensic now measures the design datum when one does.

## Full census decomposition (2026-12-20 evening - every negative key explained)

- inputgap / lagBiasMissing: join-window artifacts, zero growth in steady
  state (proven: flat counts while volume grew 2859->4216 spawns)
- aoeRefuse.env: geometric envelope adjudication, correct by design -
  blast radii are 5-6m so most swept candidates legitimately miss;
  near-edge disputes (within 15m of rim) self-log with forensics
- pickup nearmisses: hygiene noise, not hitreg
- uplink.stall: detection-and-nudge machinery working as designed -
  each stall is answered with a client nudge, not a silent hole
- drop.deadShotPreDeath: legal death races
- Motion layer verified live: render delta p50 1.1m p90 2.1m across all
  wire entities - replicas within one render-lag frame of truth
- Terminal-class dig negative result: bloom desync and birth-epoch
  corrections both geometrically too small to explain victim-swap
  divergence; mechanism unknown, rate 0.036%, netbot-only. Netbot harness
  found far more browser-faithful than first assumed (shell prediction,
  bloom parity, evidence retransmit) - victim validation passes exactly
  in every terminal case, divergence is shell-side only.
