# WYSIWYG Networking Overhaul: Execution and Verification Report

Date: 2026-12-06 (late evening)
Companion to: `2026-12-06_WYSIWYG_LAYER1_STATE.md` (implementation state,
written mid-flight), `2026-12-06_WYSIWYG_THREE_LAYER_ARCHITECTURE.md` (design)
Status: UPDATED 22:44 CET - the shell-side closure (arc-tube
validation) has now LANDED as `a66904ef`, making this report a
two-wave document. Everything committed, tree clean. Server still
runs pre-everything build `9f0deb9c` - the drain-deploy now carries
the entire validation overhaul at once.

---

## 1. One paragraph

The evening's overhaul closed its implementation loop: layer 1 (ballistic
lead) gained its rubberband-proof slew mechanism, the server-side timebase
poisoning bug (render-stall artifacts inflating every lag window uniformly)
was root-caused and fixed, and both bug classes are now pinned by regression
suites rather than design intent. The client is deployed and being
re-deployed with the latest commits as this is written. The critical gap:
the server still runs pre-fix build `9f0deb9c`, so every lag window on prod
is computed with the poisoned-bias logic - the single highest-value action
available is the server drain-deploy. Early prod evidence is encouraging
but confounded: aoe-refuse volume dropped sharply and the remaining
refusals show perfect ghost-live agreement (genuine geometric misses being
correctly refused, not paint-drift artifacts).

## 2. Execution wave since the layer-1 state doc

| Commit | What it closes |
|---|---|
| `bf86dec7` | Asymmetric slew - THE rubberband mechanism. Down-rate capped at 800ms/sec (below the 1000ms/sec victim-speed break-even), so the render target physically cannot reverse along victim motion. Landing victims no longer rubberband as their lead decays. |
| `1b40ff49` | wiregap telemetry committed - signed along-track distance + airborne flag in the Alt+Q dump; LEADING count is the explicit invariant (must stay 0 under 80% under-prediction). |
| `ded2d037` | **The timebase fix.** min-filtered pong reference for `uplinkBias` (`server_bun/src/RoomMoveSim.ts`, `moveJudge.ts`). Client render-stalls previously poisoned the raw RTT stream, inflating every lag window uniformly - the bloom-ahead skew. Min-filtering rejects stall-inflated samples instead of folding them into the reference. |
| `3fa57f9d` | Regression suite `server_bun/tests/scenarios/biasStall.test.ts`: stall in the pong channel must not move a converged bias; windows stay tight on clean clocks; honest offsets still converge. The bug class is test-pinned. |
| `01e6dcd5` | Regression suite `client/src/__tests__/leadInvariant.test.ts`: slew extracted as a pure function; render target may never reverse along victim motion. Trailing-only invariant test-pinned. |

Provenance: `git log --oneline`, `git show --stat` per commit, 2026-12-06
~23:00 CET.

### Wave 2 (22:20-22:44 CET) - the shell-side closure

| Commit | What it closes |
|---|---|
| `82060e4f` | Docs: projectile-end WYSIWYG promoted to active frontier. Server-log decomposition: victim positioning measured SOLVED (drawn=1, dR 2.6-4.9 inside slack 8-17); the residual root of BOTH remaining symptom classes (painted hits refused + hits paying far from the visible model) is shell reconstruction - pd (shell-pass distance) reads 2.6-12.1m, the server shell never transits the space where the client shell met the victim. |
| `ca1e8e1f` | Docs: arc-tube validation sketch - no new protocol needed, the existing paint claim (victim pos + shotId + pt) suffices. Validate the painted victim against the theoretical arc computed from the server's own birth record; pay if within corridor. Cheat surface collapses to a thin tube around the true fire arc - exactly where honest hits live. |
| `a66904ef` | **Arc-tube closure LANDED** (`projContact.ts` +54/-8): painted victim inside the shell-arc corridor pays even when epoch reconstruction passes wide - the birth-time-shift refuse class retires. A counter measures the class so its real-world frequency is visible in journald. Implementation detail caught in review: `birth.v` is the COMPOSED launch velocity (dir x speed + ownerVel x inherit) - adding owv double-counts the throw; gravity applies per weapon stats, not universally. |
| `39aede29` | (Adjacent lane, same window) Self-healing model loader: slow watchdog retry replaces terminal give-up - the invisible-for-the-whole-session class retires. Supersedes the 4-attempt budget fix from earlier in the day. |

With wave 2, the WYSIWYG architecture's victim side AND shell side are
both closed in the report-and-validate style: nothing reconstructed
blind, everything reported and corridor-validated. What remains of the
three-layer design is layer 3 proper (link-scaled corridors, statistical
enforcement) - and the corridors can only be calibrated once prod runs
the new code.

## 3. Deployment state at report time

| End | Deployed | Carrying |
|---|---|---|
| Server (play.jprice.app) | build `9f0deb9c`, started 19:34:53 CET (provenance: `curl https://play.jprice.app/health`, `journalctl -u kribes-fleet`) | pre-fix. Does NOT include `ded2d037` (timebase), `3ce44bb3` (observability noise), or the foreign uncommitted-then-committed work after 19:34 |
| Client (anabatic.gg CDN) | version.txt timestamp within ~140s of report time (provenance: `curl https://anabatic.gg/version.txt` = 1796592667 vs `date +%s` = 1796592806) | actively being deployed during the writing of this report; expected to carry the slew-extraction/invariant commit `01e6dcd5` |

**The server deploy is the critical path, and its cargo keeps growing.**
As of 22:44 the undeployed queue is: `ded2d037` (timebase - poisoned
bias inflates windows, corridors, hit payment), `3ce44bb3`
(observability noise), `a66904ef` (arc-tube closure + its measurement
counter). One drain-deploy ships the entire validation overhaul at
once - and the hour after it lands is the first time prod telemetry
means what the design says it means. Watch in journald: the arc-tube
pay counter (class frequency), aoe-refuse rate and gM distribution,
lag-window-inflated (should die with the bias fix), painted slack-paid
connects (corridor calibration data).

## 4. Early prod evidence (journald since 20:00 CET)

Commands: `ssh opc@92.5.61.55 journalctl -u kribes-fleet --since
"2026-12-06 20:00" | grep -c ...` (counts below).

| Signal | Count | Read |
|---|---|---|
| `aoe-refuse` | 65 since 20:00 vs **587 in 15:00-20:00** | Volume dropped ~5x per hour, BUT confounded by player population - do not read as a ratio yet |
| `lag window inflated` | 2 (both 20:00-20:01) | Silent the rest of the evening - but nothing relevant was deployed server-side, so this is population noise, not credit |
| painted slack-paid connects | 9 | Measurement data accumulating for layer-2 corridor calibration |

### The qualitative shift that matters

Recent aoe-refuse samples show `gM:0` with `ghost == live` exactly:

```
aoe-refuse {"gate":"env","victim":"player_88rb7d06u","shooter":"BOT-PICO-05",
  "dist":8.4,"radius":5,"wt":21,"at":[68,75,-99],"ghost":[75,72,-102],
  "live":[75,72,-102],"gM":0}
```

The ghost no longer diverges from live truth at refusal time. These are
genuine geometric misses (dist 8.4-14.8m vs radius 2-5m) being correctly
refused - the observability working as designed, and evidence the
painted-anchor epoch correction (`545d9590`) is holding. Compare with the
pre-fix samples in the layer-1 state doc where gM ran 3.5-6.8m.

## 5. What is now test-pinned (was design intent this morning)

1. **Trailing-only render**: the slew pure function can never reverse the
   render target along victim motion (`leadInvariant.test.ts`).
2. **Bias immunity to render stalls**: a frozen pong channel cannot move a
   converged uplinkBias; honest clock offsets still converge
   (`biasStall.test.ts`).
3. Both suites green at HEAD (provenance: commit test runs; full suite
   status covered by `check.sh` in the committing sessions).

## 6. Open items, ranked

1. **Server drain-deploy** - carries `ded2d037` (timebase), `3ce44bb3`
   (observability noise: once-per-session close warns, bare-`GET /` URL
   parse). Until this lands, prod lag windows are computed with poisoned
   bias. Highest value, zero risk surface in the combat path.
2. **Playtest wiregap verification** - the user-facing measurement:
   LEADING must be 0, air-gap magnitude should collapse from the ~8m
   class. Client-side, already deployed, awaiting human playtest.
3. **Layer 2 canonical form** - victim positions embedded in shot claims
   (the timing-exact version), replacing the cadence side-channel.
   Epoch-corrected paint anchors already working; this is the protocol
   consolidation.
4. **`killshot` zombie clip** and unwired announcer lines - explicitly
   dropped by the user, noted here only so they stop resurfacing.
5. **replayDeterminism flake at HEAD** - passes/fails run-to-run with and
   without session changes; suspect wall-clock leak in the sim, likely in
   the epoch-correction lane. Unowned. Will bite whoever it bites next.

## 7. Provenance appendix

- Commit table: `git log --oneline -25`, `git show <hash> --stat`
- Server build: `curl https://play.jprice.app/health` ->
  `{"version":"0.1.346","build":"9f0deb9c"}`
- Client deploy freshness: `curl https://anabatic.gg/version.txt` vs
  `date +%s`
- Prod counts: `journalctl -u kribes-fleet --since/--until` with
  `grep -c "aoe-refuse" / "lag window inflated" / "painted connect"`
- Refusal character sample: journald lines from Dec 06 21:20 CET
