# Subtick Input Lag — the CS2 Analysis Applied to Anabatic

Written 2026-12-20. Source: the r/GlobalOffensive post "Here's why 64 and
128 tick still feel so different, and how to completely eliminate input lag"
(JP's link). Verdict up front: **Anabatic already implements the end-state
the post begs Valve for, and the post's thesis independently validates the
permanent 20Hz decree: feel problems at fixed tickrate are bugs, not rate
problems.**

## What the post claims

1. CS2 runs 64 ticks but records *when inside a tick* an input happened
   (subtick input), so partial-tick inputs are processed correctly.
2. Despite this, the game interpolates the **local player's own view**
   between ticks — adding up to one full tick (15.6ms at 64Hz) of input lag
   before you see the effect of your own inputs.
3. Their proposed fix: use the subtick system to process local input *every
   frame* on the client, eliminating interpolation of the local player —
   "effectively zero input lag... better than any 128 tick server ever
   could," at unchanged bandwidth and server cost.
4. A separate bug class: visual state updating at tick cadence (their
   example: recoil angle) instead of frame cadence — feels bad on high
   refresh rate, fixable by interpolating that visual state.
5. Enemy models must always be interpolated — inherent to networked games;
   the post explicitly excludes them.

## How Anabatic compares, point by point

### Local-player interpolation: we never had it

The post's core complaint does not exist here. The local player is simulated
client-side at frame rate through the shared MoveSim — full client-side
prediction with invisible server reconciliation (reseats absorb drift
without interrupting the sim). Input-to-response for your own movement is
zero network-influenced frames. A tick-quantized design at 20Hz would cost
up to 50ms; we pay nothing. This is exactly the architecture the post
proposes as CS2's fix.

### Subtick input timing: already built, both ends

- **Client side**: inputs are change-only edge events (`inputMove`), not
  tick-quantized samples, with prev/prev2 piggyback redundancy so a single
  lost packet costs nothing (GGPO/X-Wing pattern).
- **Exact timestamps**: every edge carries `fireAt` — the sender's
  server-clock estimate of the instant the edge fired.
- **Server side**: the shadow sim places each edge on its own timeline at
  that exact sub-tick position, converting via the measured clock bias
  rather than estimating packet transit from an EMA — jitter cancels out of
  edge placement entirely (protocol.ts; RoomMoveSim.queueInput). This is
  precisely the sub-tick processing the post says CS2 queues but fails to
  exploit.
- **Hitreg**: paint evidence carries exact intra-tick epochs
  (exactVictimBackMs, projContact.ts), which is why victim validation lands
  centimeter-exact (`sxAvg ~0.12m`) despite a 20Hz tick.

### Enemy interpolation: same as everywhere, correctly

Victim positions render ~100ms behind the wire through interpolation of
arrival-stamped tick history — unavoidable and correct per the post itself,
and it is the basis of the favor-shooter WYSIWYG design rather than a defect.

## The one transferable lesson: the tick-cadence visual bug class

The post's recoil bug is the audit worth doing here. Anything the player
*feels* must update per frame, not per tick:

- **Immune by architecture**: own movement, own shells (client-predicted
  per frame), camera.
- **Correctly tick-interpolated**: remote players, remote shells — inherent,
  no action.
- **Audit candidates** (never explicitly swept): camera kick / view punch
  on hits, hit indicators, deployable and effect animations, HUD feedback
  driven by tick-truth rather than local events. If any of these step at
  20Hz they will read as sluggishness on a high-refresh monitor — and the
  fix is interpolation or local-event-driven animation, never tickrate.

## Bottom line for the 20Hz decree

The post is third-party evidence for the standing call: CS2's feel
difference between 64 and 128 tick comes from *fidelity bugs* (tick-cadence
visuals, input processing quantized to ticks) — not the rate itself.
Anabatic already processes inputs sub-tick and predicts locally per frame,
so the rate-increase lever buys nothing a bug-fix can't, at max-ccu cost we
refuse to pay. The decree stands, now with external corroboration.

Open action: the tick-cadence visual audit above — small, client-side,
worth doing once, has never been done deliberately.
