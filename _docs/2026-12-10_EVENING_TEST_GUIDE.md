# Evening test guide - 2026-12-10 batch

Everything below is live on localhost:5400 right now. Nothing is deployed to prod yet - the deploy decision is yours (see bottom).

## 1. Sprint skill (the new toy)

Equip: loadout menu, Q slot, "Sprint". Hold-to-use.

What to feel for:
- Speed builds while held + grounded. No cap - terrain is the only limiter.
- Turning is rate-limited while sprinting (2.5 rad/s): at speed you carve wide arcs, juggernaut-style. Aim stays free - only the velocity vector lags.
- Release or leave the ground and traction normalizes you back to walk cap over ~1-2s. The intended skill expression: build speed on the flat, release into a slope, ski it out.
- Cost: 8 energy/s while held, no activation ante. Regen suppressed while holding.

Tuning knobs if it feels wrong (MOVEMENT_CONFIG / ENERGY in shared/config):
- sprintAccel 18 (m/s^2 build rate)
- sprintTurnRate 2.5 (rad/s - lower = wider arcs, more commitment)
- sprintDrain 8 (energy/s)

Open design question I priced conservatively: drain is while-HELD (cloak mold). Could be grounded-only drain instead - your call after feel.

## 2. Visual regression pass (three r184 -> r187)

The engine upgrade is upstream compile-perf + disposal improvements. Validated by probes (render correct, zero deprecation warnings, tests identical), but your eyes are the sign-off: anything that looks wrong - shadows, reflections, bloom, materials - scream. Revert is one commit.

## 3. IFF deploy dots

Your deployed items get green dots, enemy ones red (intel-gated by a server LOS sweep, 60s linger). Check they read correctly in a fight.

## 4. Leak observability watching you play

leakWatch is live in your client. If a real GPU-resource leak grows during your session, console warnings tagged `[leaks]` fire - paste them to me and I get the exact creation stack. Alt+Q dump has the full census (gib flow delta, orphan convictions by callsite).

## 5. Join experience

The compile storm is dead (worst join frame 611ms -> ~52ms in probes). Joining a match should feel instant-ish after the veil. If you still feel a hitch at spawn-in, say when it happens (first frame? first shots?).

## Deploy decision (your call)

Batch since the last prod deploy (~25 commits): compile-storm fix, terrain-scan offload, RTC excision, sprint, three r187, IFF dots, leakWatch, hitvis echo verdicts, misc drift fixes.

Facts you want:
- Sprint vs the OLD prod server measured zero rubberbanding - client-first deploy is safe for movement. Server deploy still wanted for energy-shadow accuracy.
- Server suite 1815/1815, client vitest 868/9skip, build green, tsc clean - everything pushed through 9e500021+.
- Deploy mechanism: `_tools/_deploy.sh` (server, OCI host). One word and I run it in the right order.


## Late addendum (16:20 machine time): leak verdict + compile regression note
- The leak investigation CLOSED: no active leak. 7min continuous combat probe flat at exactly 115 convicted for 5+ minutes; warnings were pool warm-up artifacts. Verdict recalibrated (strict-rise) - if [leaks] fires for you tonight it is REAL, paste it.
- Known open jank item: first post-veil frame measures ~525ms in probes with a +22 lambert-program compile batch - REGRESSED vs the morning's 52ms verification, r187 upgrade is the prime suspect (landed after). If joining feels hitchier than this morning, that's why - tell me and I'll bisect r184 vs r187 properly.
