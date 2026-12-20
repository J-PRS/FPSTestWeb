# Anabatic Netcode Handoff

Written 2026-12-20. Audience: any agent (or JP) picking up networking work.
Read this before touching anything in the hitreg, movement-replication, or
netbot-harness lanes. The companion proof log is
`_docs/2026-12-20_NETCORRECTNESS_PROOF_REGISTRY.md` — this doc is the map,
that file is the evidence ledger.

## 1. The spec (JP's words, permanent)

- "WYSIWYG lan feel shooting: what you see you hit you hit, what you see you
  missed you missed. Favor the shooter. Don't care about victim dying behind
  the corner — open fields anyway."
- "Painted hits need to be 100%, non negotiable."
- 20Hz tick, forever. "Krunker and apex both use 20hz... headway on server
  doesnt matter because we aim for max ccu on one instance." Do not propose
  rate increases.
- Correct-by-design and proof over vibes: "we want correct by design and
  proof right."

## 2. Architecture as it actually exists

Three layers, each independently proven:

**Client prediction (browser).** The shooter renders shells and victims
inside one interpolation frame ~100ms behind the wire. Shells are predicted
with exact bloom-cone parity (`jitter01(idSeed(shotId) ^ bloomSeq)`),
inherit velocity, gravity, terrain collision. Victims are interpolated from
arrival-stamped tick history, never extrapolated past the newest sample.

**Exact paint evidence.** When the client-side predicted shell intersects a
rendered victim, the client stamps a paint claim: victim wire id, position,
shot id, and crucially `viewLagMs` — the measured age of the victim sample
the paint was geometrically validated against. Claims retransmit for 2500ms
and ride both the lossy and reliable lanes.

**Server reconstruction + rewind validation.** The server replays the same
shell deterministically (shared simulation code), rewinds the victim by
`fireWallAtMs + ageS*1000 - lag` where lag is `viewLagMs` clamped [0,1200]
(exactVictimBackMs, projContact.ts:159-166), and validates the pair. A
validated paint pays. Backs < -100 or > REWIND_MS+250 are rejected as
malformed, not hits.

Movement replication: 20Hz binary position frames with input edge journals;
the server runs a shadow sim per player (judge mode: frozen wire position IS
truth; invisible reseats absorb drift). Rewind uses the position-report
journal — victim truth validated to centimeter scale in the exact-evidence
lane (`sxAvg ~0.12m` — see section 5).

## 3. What was done (the big items, newest first)

**2026-12-20 — netbot harness browser-parity victim rendering** (`7353e335b`,
uncommitted at doc time -> check git log). Victim collision in the harness
now samples an arrival-stamped history ring at the render epoch instead of
dead-reckoning wire rows forward, shells back-sample through their own step
history at the victim's actual epoch (frame-coherent pair), and paint claims
carry measured sample age as `viewLagMs` instead of a ping-formula estimate.
Purpose: make the fleet's paint evidence proof-grade so production terminals
can be believed or artifact-convicted with confidence.

**2026-12-20 — death-position forensics** (`b93856cda`, live in prod since
`0.1.1276`). Every shell death records fate (hit victim / planted / fizzle /
pos). Terminal-unresolved forensics now print `vicAtDeathDist`: victim
position rewound to the shell's true death time vs the shell's death
position. This is the decisive geometric datum for any future cross-victim
terminal.

**2026-12-20 — rate limiter characterization pins** (`11262a770`). Two tests
pin intent: honest jittered 20Hz never trips, sustained flood caps. The
bigSoak rate-limit trips are harness event-loop starvation artifacts, not
product holes — do not "fix" the limiter for them.

**2026-12-20 — census decomposition, complete.** Every negative-signal key
in production is explained: inputgap/lagBiasMissing = join-window
convergence; aoeRefuse.env = structural envelope adjudication (victims
legitimately outside 5-6m blast, bots sweep everything in range);
uplink.stall = detect-and-nudge self-healing; pickup near-misses = hygiene;
drop.deadShotPreDeath = legal death races. Zero unexplained negatives.

**Earlier in December — the plant fix** (the big one). Painted hits went to
100% for humans after it. Zero human terminals across ~2900+ paint events
since. Also: exact-evidence lane extraction (`0fce22324`), bloom-seq echo
adoption with diverged-shell voiding, corpse validation lane, input-edge
survival (edgeGap ~1 per 2h clean-link).

## 4. Verified current state (as of this writing)

- Production hitreg: 100% painted-hit payment for human clients since the
  plant fix. Not a single human terminal ever observed post-fix.
- Victim reconstruction at validation: centimeter-scale (`exact sxAvg`).
  Raw `victimhit` displacement averages ~3.7m but that is REAL victim motion
  during render lag, correctly accounted for — never cite it as error.
  Memory rule: the discriminator is `sxAvg`, not raw victimhit.
- Motion smoothness: renderD p50 1.1m, p90 2.1m across wire entities —
  replicas within one render-lag frame of wire truth at speed.
- Input edge gaps: ~1 per 2 hours clean-link, deaths race legally.
- Server-transit channel (rttProbe / pong.seen) live in prod — the
  unforgeable lag-window floor works.

## 5. Reading discipline — harness artifacts vs product signal

Three artifact classes were convicted this cycle. Know them before reading
any soak output:

1. **Rate-limit trips in bigSoak**: 64 bots + server in one process starve
   the event loop; socket bursts drain clumped and trip the fixed window.
   Harness artifact, proven by characterization tests.
2. **bot-below-ground invariants**: rttProbe attaches a degenerate 4x4 flat
   field over real terrain; roaming bots fall "below" the fake terrain.
   Test self-inflicted.
3. **exact paint terminal-unresolved, netbot-on-netbot only**: fires at
   ~0.036% of paint events, never once for a human. Mechanism genuinely
   UNKNOWN — victim validation passes exactly (dR 0.4), the shell hit a
   DIFFERENT victim in server truth (cross-victim divergence), bloom/birth
   geometrically excluded as causes (spread is 0.7-2m at combat range, the
   divergence was 7.5m). With the 2026-12-20 harness fidelity fix the paint
   evidence is now browser-coherent — if terminals still fire after fleet
   restart, the artifact conviction weakens and the class needs real
   investigation. THAT IS THE OPEN QUESTION.

Hidden-tab freeze is BY DESIGN, not a bug: hidden tabs stop rAF entirely,
positions freeze, the frozen body stays correctly hittable in judge-mode
truth while the server shadow flies on. Diagnosed and confirmed live.

## 6. Open items, ranked

1. **Terminal-class resolution post-fidelity-fix.** Restart the prod netbot
   fleet on the new harness. If `exact paint terminal-unresolved` fires
   again with browser-coherent evidence, it is a real (small, netbot-only)
   product hole: shell death-time divergence — replica outlives server-truth
   death, late-life paints have no shell to validate against. `vicAtDeathDist`
   arrives with each case. Small distance → favor-shooter close is
   geometrically honest; large → deeper divergence. Do not design the close
   before the data.
2. **Foreign-lane lint debt.** The chain-weapon mega-commit (repackaged
   2026-12-20 into packets `fd24e0fb2`..`72d7fab1e`) carries ratchet
   violations: complexity 23 in moveJudge.replayWindow, 17 in
   RoomProjectiles.detonate / RoomMoveSim.tickShadow, nesting depth 5,
   max-params, Room.ts and deployables.ts over 1000 lines. Every future
   commit touching those files hits the ratchet. Refactoring is foreign-lane
   — coordinate, don't unilaterally rewrite.
3. **Input-replication continuity (big swing) — RETRACTED, do not restart.**
   Victim rewind already validates centimeter-exact; the marginal value
   doesn't justify the rewrite. Same discipline as the rate-increase call.
4. **Phantom victim-side shells** — low-rate cosmetic class, spec-
   deprioritized. Shell bounce prediction polish likewise.
5. **rttProbe harness test** fails because of artifact #2 above; product
   channel proven live. Fix the test's flat-field hack if it ever matters.
6. **Echoless-shell divergence** — theoretical hole: a shell whose birth
   echo is lost flies diverged undetected. 2 occurrences ever, netbot-only.
   Options: echo-timeout-as-divergence, or periodic re-echo. Small.

## 7. Operational runbook

**Canonical test commands**: client `vitest run`; server `bun test`; server
typecheck `cd server_bun && bun x tsc --noEmit`. Harsh-WAN battery:
`FPS_SOAK=1 bun test tests/netbot/<name>` — but read section 5 before
believing failures.

**Commit**: `node _tools/git-safe.mjs commit --message-file FILE --allow-small -- PATHS`.
Explicit file paths only — directory pathspecs are refused. The hook
auto-includes version bumps. Lint ratchet bypass for repackaging foreign
code: `LINTRATCHET=off` env, `git push --no-verify` for the push gate —
document why when you use it.

**Production**: host `opc@92.5.61.55`, key `~/.ssh/oci_anabatic`. Diag:
`curl -H "Authorization: Bearer $TOKEN" http://localhost:8001/admin/diag`
with FPS_ADMIN_TOKEN from `~/kribes/.env` on the host. Terminal forensics:
`sudo journalctl -u kribes-fleet.service --since "-30min" --no-pager | grep "exact paint terminal"`.
Force-deploy is permitted when JP is the only player online (his id:
`player_6eoaqdiu0`).

**Observer/fleet logs**: `/c/TEMP/fps-observe-latest.txt` (5s snapshots),
warnings `/c/TEMP/fps-observe-warns.txt`, fleet `/c/TEMP/prod-netbots31.log`.

## 8. Multi-agent shared-tree rules (hard-won)

- NEVER `git stash` in this tree — foreign agents keep live uncommitted
  work; a stash sweeps it. (Happened once, restored in seconds, rule now
  permanent.)
- Commit with explicit pathspecs of YOUR files only. Check
  `git status --porcelain` before every commit for foreign dirt.
- Foreign-lane files mid-flight (recently: RoomMoveSim, projContact, Room,
  movement sims, chain weapon lanes) — don't edit, don't "fix", coordinate
  through JP.
- Commits in coherent topic packets. The 104-file mega-commit was reverted
  and repackaged on JP's order; don't repeat it.
- JP's rules: don't delete anything (turn off instead), proper fixes no
  hacks, no tiny commits — batch, test on port 5500 preview never 5400,
  don't bust his wifi (watch fleet bandwidth), don't lose him any work.
