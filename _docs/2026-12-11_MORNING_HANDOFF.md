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

## Compile-storm forensics, 09:00-10:30 (JP-approved deep dive)

### SHIPPED: echo-age floor (70a36352)
smoothEchoTransit is an EMA of the TYPICAL echo delay - a genuinely
queue-stalled echo (compile-storm frame hitches, 0.5-1s stalls) got
under-aged and the reseat teleported shells backward by stall x speed:
the 60-501m bind-splice cluster. Floor caps under-aging at 250ms (the
birth-window scale the design already assumes). Prediction-fidelity fix
that matters most exactly when the game stutters.

### Storm decomposition, proven
- Solo vs bot-room A/B: worst hitch 433ms -> 150ms, hitches 31 -> 5.
  REMOTE ROSTER is the amplifier; a small residual exists even solo.
- Full cache-key capture (window.__postVeilProgs already existed - the
  forensic channel was built into bootWarmup): storm cluster at 0.88s
  post-veil = ~9 programs in one frame, same material families in BOTH
  srgb-linear (composer/RT) and srgb (screen) colorspace variants.
- Family attribution: physical:rim (rim-patched bodies), lambert:grunge
  (async bake re-arm), hull material (the `0.25))` key tail = the hull
  shader's sqrt(max(w,0.25))), InstBucket vAlpha (particle buckets),
  depth variants (shadow pass), anonymous basic onBeforeCompile tail.

### Why the warmup doesn't catch them - the open question
Pipeline facts: composer ON by default (fps-postpro true), so scene
materials should only need linear keys. Yet screen keys compile post-veil.
Unresolved candidates: (a) the screen variants are viewmodel/pass/UI
materials that legitimately render to screen, not scene materials;
(b) compileAtSpawn/compileAsync produces linear keys only, so whatever
DOES render to screen compiles live on first draw regardless;
(c) light-count/numeric parameter variance (keys differ in packed
numeric positions, not just colorspace). Decisive next step is
program->object attribution inside the browser (which object each
compiling program serves) - cache keys alone cannot answer it.

### Probe-artifact caveat
Auto-quality ladder sets needsUpdate=true on EVERY material when it
steps (loopPerf.ts ~305) - a forced mass recompile. Probe storms on
loaded/headless machines over-report what real hardware play sees.
JP's felt exposure is the smaller first-visibility residue, scale unknown
until a quality-pinned real-hardware measurement exists.

## Midday addendum (2026-12-11 ~13:30) - live-play verdicts from JP's pastes

**Pileup root cause FINAL (7eff1a4a)**: JP's live screenshot showed hundreds of beams/numbers frozen over the map after returning to an idle window - on fully gated code. The gates never fired because the trigger was an OCCLUDED window (or lock screen), which stops rAF without ever setting document.hidden. Worse, gameLoop's fxDt wall-clock path only engages for document.hidden, so occlusion drains transients in slow-motion sim time (0.05/frame at ~1Hz = 7-20s of visible residue, or forever if rAF fully stops). Root fix: wall-clock starvation purge - beams/particles/damage numbers (all sub-second species) purge wholesale when the update loop resumes after a >1s gap, before render. Mechanism-independent: hidden, occluded, locked, long hitch. shortcut: spawns still allocate while starved, purged on first frame back - a liveness spawn gate is the upgrade if background memory ever matters.

**Plasma victimhit mystery decomposed (no bug)**: victimhit-big rows (wt7 PlasmaCannon corpses 25-58m from JP at damage time) resolve to architecture, not replication: wire shells DO sweep the local body client-side (wireLocalSweep rewind ghost), but victim wire positions err 1-3m at hit time (wiregap census - interpolation lag family) while plasma's hit envelope is ~2m. Client sweeps genuinely miss what the server hits; the bolt visibly flies past, dies at terrain/fuse 25-58m beyond, then damage lands. Same fundamental lag-comp tension as the wiregap LEADING readings. The blast paint still lands on the victim correctly - the incoherence is only the bolt trajectory. Improving it means rewind-epoch accuracy work - deep architecture, decision pending.

**DIVERGED TREE HAZARD**: the FPSWebTest main tree was found checked out on a stale diverged branch missing all of last night's master commits (foreign session residue). A build there silently regressed the 5500 preview for ~20min. Rule going forward (also in memory): verify `git log HEAD..origin/master` is empty before building/editing in FPSWebTest; otherwise work in _cleanbuild and cp dist.

**Open items unchanged**: deploy when JP says; compile residue (50-60ms stalls in first 12s post-join observed in live paste); the 136ms@+0prog stall at 57s in the live paste is NOT a compile stall - unexplained, suspect reseat/rebuild cost.

---

## Afternoon addendum (15:00) - occlusion desync + hitvis noise

### SHIPPED: wall-clock starvation resync (c54faab1)
Root cause of JP's unpickable-gizmo desync convicted: his window was
COVERED, not hidden. Occluded windows/lock screens stop rAF exactly like
hidden tabs but never fire visibilitychange - and the entire rebase
machinery (dropVolatileWorldFx + sendResync world-state refetch) keyed
off that event only. For the whole covered interval no heal ever
engaged. The resync trigger now also fires on wall-clock starvation:
first frame after any >3s render stall runs the identical purge+refetch.
Probe-verified: '[Resync] starved 5.0s - dropped 64 remote shells,
requested world-state replay'. Dedupe guard vs the visibilitychange
double-fire. Also removed the morning's dead orphan-reap in wirePickups
(wiring runs once at boot when nuggets is empty - never fired).

### SHIPPED: hitvis nonProj bucket (6294c5f1)
The noPaint ?:N bucket was instrument noise: lane-less hit confirms are
non-projectile damage by wire construction (deployable bolts/mines,
beams, melee, crawler - never pass the body/wake/splash validation
lanes, never stamp shell echoes). They were guaranteed false noPaint
convictions and could eat real shells' stamps via the unlabeled
fallback. Now bucketed as hitvisNonProj. Soak-verified: noPaint=0
nonProj=5 unpaid=0 phantom=0. noPaint non-zero is a true conviction now.

### Server health discoveries (unactioned)
- reclaimGap=64812 cumulative: journaled events reclaiming clients
  missed and never replayed. Mostly benign-by-design (gameState is the
  final word on every reclaim) but the volume shows how thin the replay
  safety net is.
- pickup.nearmissPlanar=81 / nearmissY=81 after ~1h play. The probe is
  noisy by design (legit near-passes count), so it can't convict
  divergence alone - but the rate is worth a real look.
- Pickup collection is pure server-side proximity sweep (PICKUP_R 2.2m
  planar, yGap 6 tolerance, swept-segment at 10Hz). Client tracking has
  zero role in pickup-ability - unpickable ALWAYS means position
  divergence (or the pickup being legitimately on a ledge).

### OPEN: continuous pickup position divergence
The systematic question: how far do client pickup replicas diverge from
server truth in normal play, and why don't corrections fully converge.
Cheap decisive path convicted but not built: a server ops endpoint
exposing pickup truth positions + probe comparison - REQUIRES SERVER
RESTART (kills live sessions, so do it at a natural break). Alternate
path: extend the pickup hash lane with quantized pos so divergence
self-convicts and triggers the existing auto-heal - touches the shared
world model, medium care. The wall-clock resync covers the occlusion
class wholesale either way.

### Closed as noise
kb=Infinityms in victimhit rows: kb/rs clocks are the local player's,
meaningless for passive scans - master already prints '-' there.

### CONSCIOUSLY SKIPPED: projectile worldState replay
The rebase/refetch design re-seeds balls, crawlers, pickups, flags and
deployables - but not in-flight projectiles (they have no worldState()
frame). After a hidden/starve rebase, remote shells stay invisible until
natural death (max lifetime ~5s, most <2s): a few seconds of possible
invisible damage per rebase. Skipped deliberately: cost is medium-high
(pellet/variant threading, stuck shells, riders, multi-stage carriers)
in the most regression-sensitive pipeline, the hole is seconds-scale
and self-healing, and the victimhit scan already treats the window as
rebase noise (msSinceRebase). Revisit only if JP feels invisible damage
in the seconds right after a tab return.

### OPEN: leakWatch orphan growth - impact-assessed, mechanism unresolved
leakWatch convicts growing off-scene undisposed materials (JP real hw:
291->883 convicted across one afternoon session; probes reproduce in
both combat AND idle rooms). Top sites: explosion shockwave materials
(~40%), shards, model-attach. Static analysis of the shock pipeline
found every death/dispose/pool path correct - the mechanism is either
(a) pinMaterials' neutered dispose interacting with pooled reuse,
(b) leakWatch accounting artifact of pool churn timing, or (c) a real
disposal miss in a path not yet read. IMPACT ASSESSMENT says low either
way: shock/shard programs, geometry and textures are SHARED across all
instances - a leaked material instance costs only its JS object +
uniform state, near-zero GPU memory. Even thousands of leaks are
megabyte-scale over a long session. Deferred: the decider experiment is
renderer.info.memory + per-pool census diffed over time in-browser,
needs a focused session. Revisit if GPU memory actually climbs in real
sessions or if effects visually degrade late-session.

### CLOSED: leak question answered by the GPU decider (2026-12-11 16:10)
Decider experiment: renderer.info memory tracked across 2min heavy bot
combat in a live room. Result: programs FLAT at 119, textures +4,
geometries +53 - while leakWatch convicted grew 0->776. The orphan
growth is INSTRUMENT NOISE, not leakage: pooled-retention churn defeats
the growth heuristic (pool high-water marks rise monotonically under
sustained combat, so "growth = leak" convicts healthy pooling). The
small geometry rise is explainable by design-retained battle scars
(splats/gibs/corpses persist per-match by design). No player-facing GPU
leak. COST OF THE NOISE: the leakWatch alarm is now useless as a
regression tripwire - a real future leak drowns in pooled-churn
conviction. If the instrument is ever wanted back: conviction must
exclude objects reachable from known pool free-lists (or diff
per-callsite population slope, not raw orphan count).

### OPEN-SMALL: geometry count creeps up in sustained combat (+25-30/min)
5.5min bot-combat census: geometries 682->822 with non-monotonic dips
(disposal partially working), no plateau in window. Magnitude estimate
over a 30min match: order +900 geometries, tens of MB GPU - noticeable,
not catastrophic. Not yet attributable without per-geometry census
(which family: rig clones share geometry so it's NOT those; suspects:
shard/decal/ring per-instance geometry). leakWatch fingered a
clone-hierarchy callsite x56 in 2min, matching scale. Instrument noise
verdict from the material census does NOT cover this one - geometry
growth is real GPU memory. Worth one focused session if long matches
degrade; otherwise cosmetic. The dips prove cleanup exists - the
question is which family escapes it.

### UPDATE: geometry creep ATTRIBUTED (evening)
The __leakGeo forensic (shipped, in every future dump) splits the
growth: (a) mesh_0/1/2 rig-part triplets ~1500-2000 verts - the
deathParts/ghost corpse-lifecycle class, dominant memory; (b) small
unlabeled procedural geos v34-63. debris.ts removeShard/dispose read
correct on every path - the miss is upstream in the shard lifecycle
(which shards never reach removeShard: distance-gated update skips,
culled debris, water/off-map falls are the suspects). Rate in probes:
~3 triplets + ~13 small geos per 2.5min dense combat. JP-impact
estimate: tens of MB per long match - real but not urgent. Next step
when prioritized: per-entry age timestamps in the forensic to separate
'leaked forever' from 'slow lifecycle'.

### CLOSED: geometry leak endgame (2026-12-11 17:15) - bounded, understood
The persistence experiment (7 samples over 5min combat) resolved the
thread: leakWatch conviction SATURATES at exactly 30 entries (9 rig
triplets + 21 small geos) by t=90s and never grows again - a ONE-TIME
leak population from join/early-combat, small constant memory. Entries
persist forever (maxScans 2->15) so they are true leaks, but they do
not scale with play. Meanwhile gpuGeo keeps creeping (738->831) while
conviction stays flat - the continuous growth is invisible to the
conviction window, which means it is dominated by POOL HIGH-WATER
RATCHETING (pools grow to combat demand peaks and never shrink, BY
DESIGN) plus whatever churns faster than the 3-scan conviction window.
NET VERDICT: no significant player-facing GPU leak. Memory cost per
long match is bounded tens of MB dominated by intended pool retention;
the true-leak residue is a fixed small constant. The churn-scale
question (is there a continuous leak hiding under pool noise) is
unanswerable with current instruments and not worth building for.

### POSTSCRIPT: leak birth timing (final piece)
The 30-entry population is born in ONE burst 30-45s after room join
(first bot-death wave - before that: zero convicted), then frozen
forever at the same verts signatures. So the true-leak mechanism is
death-linked but only the FIRST wave leaks - subsequent deaths clean
up properly. Saturation means total cost is a bounded small constant
regardless of match length. The continuous gpuGeo creep is a separate
pool-ratcheting phenomenon. This is the empirical bottom of the
thread: the mechanism detail (why first-wave deaths leak) is the only
piece left, and it is worth at most tens of KB-to-MB one-time.

## Evening: zombie-sky convicted + fixed (e7e27c0e)

JP's 18:48 post-restore screenshot (sky full of mortar trails, "thousands of
projectiles and healthbars") convicted the backlog-drain ordering bug: the
volatile purge fires once on the first frame back, then the starved interval's
wire backlog keeps draining stale spawn/fire events for seconds - zombies live
out full TTL, unreapable since gameState omits in-flight projectiles. Fix:
volatile visual spawns (remote projectileCreated, playerShot cosmetic paints)
drop between rebase and gameState re-seat (volatileVisualsSeated, 5s cap).
Own echoes pass. Cost: shells in flight exactly at restore invisible a few
seconds (the documented worldState-projectile hole). Same class covers the
18:13 "zombie beams" screenshot (stale shotFired beam paints).

Also discovered: FPSWebTest and _cleanbuild are worktrees of the SAME repo;
the FPSWebTest working tree carries 23 uncommitted server_bun files of
FOREIGN additive work (dev-restart state handoff fixing zombie-coin class
server-side, pickup roster reseat/reaping, kit gate) that master lacks.
The running server executes that working tree, NOT master - server fixes in
master don't reach production. Awaiting JP's word on review/commit/discard.
