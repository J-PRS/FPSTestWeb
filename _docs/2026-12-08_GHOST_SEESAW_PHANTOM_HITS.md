# 2026-12-08 - Ghost seesaw, phantom hits, and the lag-window aging skew

Investigation of the 23:04 localhost diag dump (headhunt, Bombard session,
player_le5w2fjz9). Started from "hitting enemies is too easy" and the
hitvis line `painted=1 noPaint=11 phantom=10`; ended at four distinct
defects, two of them load-bearing under the hitbox envelope debate.

Provenance: client Alt+Q dump 2026-12-08T23:04:30, ws://localhost:8000
dev server v0.1.365, 4ms ping, 0% loss. Code refs as of the working tree
that evening.

## Session anatomy

Timeline reconstruction from the dump logs:

- 23:03:12-23 - tab hidden 10.7s (`tab-wake reseat after hidden freeze
  {"hiddenMs":10718}`). Uplink stalled (server blind >4s), reseat dropped
  6 remote shells, WT datagram lane ended in the reseat.
- 23:03:35 - first GLITCH burst: wire jumps 21-146m = respawn teleports,
  benign (the dbgghost probe does not know about respawns).
- 23:04:16-27 - dense dbgghost-jump storm, ~35 rows in 10s: small
  wire/model deltas (0-1m) but `adj` jumps of 3-7m per frame,
  `underruns=1`, `sim` flipping both ways, `delayMs` inflating
  164 -> 484 across the window.
- 23:04:28 - `wt reliable stream reset: Connection lost`, disconnect
  1006. On a 4ms loopback this is not a network event; most consistent
  with dev-watch restarting the server on same-evening file edits.
  Whether WT seats ride through a supervised restart is unverified
  (the handoff was built for WS).

Meanwhile the shooter's numbers were nominally clean: rejects total=0,
frame 5.11ms, wiregap LEADING=0, and the Bombard flyRamp paid exact
banded tiers live (175 = 1.25x at the 0.4s band, 166.25 = 1.1875x at
0.3s, 183.75 = 1.3125x at 0.5s - banded-airtime math confirmed against
weaponRows Bombard interval 1.6s, flyRamp 1).

## Defect 1 - the adjudication ghost seesaws between reference frames

`ghostPosition` (client/src/entities/RemotePlayer.ts:98) returns the
drawn dead-reckoned position while `interp.simulating`, but the snapshot
buffer sampled at the view epoch when it is not. During an underrun the
dead-reckoner runs ahead of the frozen buffer; when a record lands and
sim stops, the ghost jumps BACK by velocity x underrun-time - at 25 m/s
and a 150ms feed gap, ~4m. The rendered model does not jump (convergence
smooths it - probe rows show model deltas of 0.1-0.6m in the same
frames). Only the ghost teleports.

This is not decorative. The ghost is the sweep target in
client/src/game/combat/projectiles.ts:350 and the claim target in
combat/impact.ts:372 (plus blastForce.ts:166 and lightningTrace.ts).
During feed churn the predicted sweep tests against a target teleporting
3-7m per frame: paints miss, stamps never exist, and the server (whose
rewind is continuous) credits hits the screen never showed. That is the
phantom factory, and it fires on ANY underrun - no tab-hide required,
localhost bots at ski speed need only ~150ms of feed gap.

Honest subtlety: during an underrun NO client-side reference is truly
right - the server's wire history is frozen too, so its rewind and the
shooter's dead-reckoned view genuinely diverge. The fix is picking one
consistent reference (the drawn position - WYSIWYG literal; identical to
the buffer sample in healthy mode, so the change only bites during
churn) plus hysteresis so respawn teleports still jump instantly.

Sizing: half a day to a day. remoteInterp.ts is 1041 lines with five
_simulating transition sites; diff maybe 100-200 lines but the bulk is
scenario tests (bot underrun + phantom census before/after). Risk:
medium - hit pipeline core.

## Defect 2 - the lag-window over-aging skew (root cause, unfixed, documented)

Documented in the echoExactAge essay (client/src/game/net/projectiles.ts:
~352): the server's lagWindowMs systematically over-ages uplink claims by
30-80ms "in every dump row". The client now adopts the wire clock "error
and all" to stay consistent, which keeps the shooter's own shell coherent
but bakes the skew into replica aging.

The dump's shell-traj rows show the fingerprint: `al4.2/lt0` - divergence
purely along-track, zero lateral, which is a timing/age offset, not a
physics mismatch. wt35 (Bombard) avg 3.5m over n=12 on LOOPBACK, where
true transit is 1-2ms. At 100 m/s, 35ms of age error = 3.5m of
along-track shift - exactly the observed magnitude.

This is the highest-leverage defect: it feeds both the phantom count and
the traj divergence, and the fat wake envelope is currently what keeps
it from being felt as hitreg failure. Measurement is cheap because the
probe infrastructure already exists (the a/sa columns in
shell-traj-recent ARE this measurement) and localhost gives ground truth
for free: anything above ~5ms measured lag window is pure bias. The fix
is sized only after root-causing - could be a two-line bias correction,
could restructure claim-age measurement (lagWindowMs at
server_bun/src/CombatHandler.ts:349).

Sizing: 1-2 days, mostly measurement; high uncertainty, highest payoff.

## Defect 3 - datagram lane "degradation" is a phantom state

tiersWebTransport.ts:212 logs "wt datagram lane ended - degrading to
reliable-only" and nulls dgWriter with no recovery path, unlike the bin
lane's retryBinLane. But wt.datagrams is a singleton on the transport
session - there is nothing to reopen short of redialing, and if the pump
ends the session is almost always dying anyway. The dump's lane death
fired BECAUSE the reseat was tearing the old transport down. The defect
is diagnostic honesty, not missing retry logic: the warn pretends a
partial-degradation state that does not exist.

Sizing: 1-2 hours, low value. Reword or let it declare death. Fold into
defect 1's pass as log hygiene.

## Defect 4 - WT seat survival across dev-watch restarts, unverified

The 23:04:28 disconnect is most consistent with a supervised restart
(file edits same evening). Test is minutes: edit a server file
mid-session, watch the seat. If WT does not ride through, the fix lives
in the seat-handoff/re-dial path - 2h to a day, dev-loop ergonomics
only. Defer until it annoys.

## The hitbox connection (why this ordering matters)

The same dump session motivated the hitbox audit: capture radius vs a
medium visual body (~0.5m wide) is capsule 0.65 + max(bodyRadius,
hitRadiusAt(airtime)) - chaingun 1.15m radius grown, Bombard 1.70m core
/ 2.15m full wake, disc-class up to 2.65m. That is a deliberate
forgiveness envelope (Tribes lineage), not a bug - but it is currently
LOAD-BEARING over defects 1 and 2. The envelope masks the divergence:
the shooter gets free hits, the victim dies to shots that missed on
their screen (phantom=10 in one 97s session). Shrinking hitMax before
fixing the ghost seesaw and the aging skew converts free hits into felt
hitreg failure. Order of operations: measure 2, fix 1, THEN retune
hitMax - and the phantom census is the acceptance metric for all three.

## Recommended order

1. Defect 2 measurement (localhost ground truth, probes exist).
2. Defect 1 ghost reference unification + hysteresis, phantom census
   before/after.
3. hitMax retune experiment only after 1+2 land.
4. Defect 3 folded into the defect-1 pass.
5. Defect 4 when annoying.
