# Morning Handoff — 2026-12-11 (after the 12-10/11 overnight session)

Master ~205 commits ahead of prod `566b13ff`. Everything validated green.

## Decisions waiting on JP (ordered by value)

1. **DEPLOY** — one word. Brief: `_docs/2026-12-10_DEPLOY_BRIEF.md` (final state section
   accurate as of 01:00). Server+client lockstep (two-perk touches protocol), server first,
   ~2min drain-deploy, then wrangler client. Revert cost: one commit. Path rehearsed:
   script/key/wrangler all verified present.
2. **Bounce-chaos unpaid scope** — the one convicted non-negotiable violation: flak ricochet
   diverged 95m server-vs-client on the terminal segment post-keyframe (`_docs/2026-12-09_PHANTOM_MACHINE_CONVICTED.md`
   final section). Options: (a) accept as ricochet carve-out, (b) paint-deferral on bounced
   shells (latency cost), (c) denser keyframing (diminishing — divergence is intra-segment).
   Rate: ~1 per 7min of dense bot combat. Rare but real.
3. **Feel verdicts** — play a match; the instruments now answer most paste questions in one line.

## Instrumentation now live in every paste (read these first)

- `projectiles: N live r.. xpd.. emb.. old.. oldest=Xs(wtNrXxSs)` — shell census.
  oldest >12s convicts a real zombie; <=11s with x1 on a long-flight weapon is design noise.
  xpd 20-40% in combat is normal churn. emb rising outside plant weapons = wrongly-stuck.
- `hitvis: GOOD/CHECK unpaid=N phantom=N noPaint=N[wt:..]` — unpaid>0 is the non-negotiable;
  phantom/noPaint on blast weapons is benign rim taxonomy; `?` wt = server-spawned submunitions.
- `shellobs: watchdogKills=N(edge:n/...)` — permanent-zombie reaps, named by stranded edge.
- victimhit line: only exact matches convict; 5-15m is legitimate splash geometry.

## Closed this session (do not rewalk)

- Join-compile hitch — composer validated behind veil; probes show zero render stalls at join.
- Hidden-tab pileup — NINE document.hidden gates: shell replicas, impact/implode/blast bursts,
  damage bars, victimhit scans, beams, instanced particles (alloc chokepoint), damage numbers,
  swing swipes. Explosion was already gated; gibs are pool-bounded.
- Shell replication — exonerated end-to-end; destroy edges broadcastBinaryReliable to all conns.
- Zombie state machine — fuse arms at stickAt, tickStuck explodes, failsafes bound everything;
  the "slow-settle" conviction was retracted as design geometry (doc has the details).
- proj-overdue glitch — now measures fuse-time, inert stickies exempt (was noise).
- noPaint — benign blast-rim taxonomy; direct-weapon count zero.

## Open veins (thin)

- kb-echo mortar miss (one sample, m=10.8 no wa) — read through: victim at 10.8m from blast center, NO wire echo arrived at all = server judged the victim outside the shove envelope while the client painted inside. Same blast-rim taxonomy family as noPaint - envelope-edge disagreement, not a distinct bug.
- Ball-spike single-frame 14ms — one contended probe sample, never reproduced.
- vfx GPU-sim architecture — the only big frame-cost vein left; multi-hour upheaval, after deploy.
- noPaint `?` shots — server-spawned submunitions can't resolve wt client-side (interpretation, not bug).

## Morning convictions (07:30-08:00, autopilot combat probes)

### Compile storm, bounded but real
Post-veil 10s pacing: hitches of 200-433ms at 1.2-3.5s post-veil, named programs:
`+9prog[physical:onBeforeCompile(){}, basic:onBeforeCompile(){}, physical:rim, ...]`,
`lambert:grunge` stragglers. Decomposition:
- rim patch IS birth-patched + uniform-driven + order-independent keys already
  (playerMats.ts) - the remaining storms are ANONYMOUS onBeforeCompile materials
  whose cache key is the empty function source, where the distinguishing key
  part is parameter defines (fog/skinning/lights), not the family label.
- `lambert:grunge` = the async grunge bake landing post-veil and re-arming
  materials - inherent timing, not a bug.
- Cost shape: first ~4s of the SESSION only; pin sweep makes each program
  compile at most once per session. Bounded, annoying, not mid-combat.
- Fix complexity: HIGH (per-family forensics on anonymous-key materials).
  Not the felt-cost priority.

### vfx sim/driver spikes - the mid-combat felt cost
vfxSpikes in LOW-FPS perf dump: `total=68 sim=67 systems=27 live=0`,
`total=61 drivers=59`. 27 systems costing 67ms with ZERO live particles is
unexplained by per-particle integration cost - suspects: batcher instance-
buffer rebuild scaling with total population, or per-system fixed overhead.
The far-system decay path (tickSuspended update(1.0) per system per 66ms
bookkeeping pass at 15Hz) is a candidate cost but per-call cost unverified.
**This is the vfx GPU-sim upheaval's first measurement question** - do not
fix blind: profile quarks BatchedRenderer.update cost decomposition first.
Auto-quality dropped to level 1 sustained 25-33fps in probe combat (3070Ti,
800x600, headless - partly environmental, but the spikes are ms-real).

### spliceAvg=16.8m - measurement artifact suspected
bind-splice outliers 15-69m scale exactly as speed x age (78m/s x 0.88s = 68.6m
vs reading 69m; 253m/s wt3 readings similar) - smells like mismatched-age
comparison, not real divergence. Needs the splice instrument read before
trusting either direction.

### Server-side audit: clean (full decomposition in session notes)
tick avg 3ms of 50ms budget, bots dominate cost (1.6ms), zero parked bots,
memory flat, no errors. botParked /metrics key lists full-roster debug rows
regardless of parked state - read botIdle.parked for the truth.
