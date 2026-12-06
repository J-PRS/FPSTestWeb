# WYSIWYG Three-Layer Architecture: Implementation State Report

Date: 2026-12-06 (evening)
Companion to: `2026-12-06_WYSIWYG_THREE_LAYER_ARCHITECTURE.md` (the design),
`2026-12-06_WYSIWYG_REWIND_REPORT.md` (industry prior art)
Status: layer 1 pilot landed same-day, mid-verification, nothing deployed to prod

---

## 1. Where the work stands, one paragraph

Layer 1 (victim ballistic prediction) went from design doc to implemented
pilot in a single evening - four commits plus uncommitted verification
telemetry, all client-side, none deployed. The implementation is the
cheap version of the doc's vision: velocity extrapolation with gravity,
not a full deterministic sim, deliberately derated to 80% so prediction
error is trailing-only. Layer 2 (position reporting) exists in embryonic
form that predates the doc - the ghost-claim paint lane matured tonight
in parallel (epoch-corrected painted anchors, slack-paid connect
logging). Layer 3 (corridor validation) is primitive: a flat drift slack,
not link-scaled, no statistical enforcement. The critical measurement -
does the wiregap on airborne victims actually collapse - is being
collected now via upgraded wiregap telemetry.

## 2. Layer 1 as built (differs from the doc in important ways)

Commits, all 2026-12-06 22:03-22:14, all `client/src/entities/remoteInterp.ts`:

| Commit | What |
|---|---|
| `8b4077b3` | Ballistic lead: airborne+fast+non-jetting victims render forward along the arc |
| `885a830a` | Converge churn fix - fast remotes snapped in perpetual correction loops; release at 0.75m, snap to buffered sample |
| `0215eb84` | Strict candidacy + hysteresis - skiers cresting terrain rubberbanded on the loose gate |
| `1e59c3e7` | 80% derate - trailing-only error, corrections always move forward |

### Design deltas vs the architecture doc

1. **Not a sim, an extrapolation.** No terrain interaction, no input
   modeling, no shared-sim stepping. The led position is
   `pos + v*t + g*t^2/2` on the current wire velocity. Drift is absorbed
   by each 20Hz snapshot. This is much cheaper than the doc's ballistic
   sim and covers the same dominant term; it cannot cover victim input
   during flight at all (see open questions).

2. **Trailing-only by construction** - NOT in the doc. Lead is capped at
   `min(250ms, viewLagMs * 0.8)`. Under-prediction means corrections only
   ever move the victim forward along its path (invisible in practice);
   over-prediction would correct backward (reads as rubberbanding and -
   worse - pays hits ahead of truth). This is a real refinement of the
   original design and should be folded back into the architecture doc.

3. **Candidacy is wire-derived and hysteretic**: feet-above-terrain
   engages at 2.5m, stays engaged down to 0.8m; requires speed > 12 m/s,
   no jet input bit, and a non-starved snapshot buffer (`atExtCap` -
   leading extrapolated fiction would invent motion wholesale). Lead
   slews at ~5x/sec so engagement never pops the body along the path.

4. **Validation feedback loop is already wired**: `viewLagMs` reports
   net of the lead (`max(0, viewLag - ballisticLead)`), so the server
   rewinds less for led victims - the rewind window shrinks exactly as
   the doc predicted, without any protocol change.

## 3. The measurement harness (what proves or kills the pilot)

| Channel | Where | Measures |
|---|---|---|
| `wiregap` | Alt+Q parity dump, `cf6321e1` | victim model-vs-truth distance at each confirmed hit |
| wiregap signed along-track + air flag | uncommitted (`players.ts`/`parity.ts` working tree) | decomposes gap into lead/trail component + airborne flag; dump line carries `LEADING=n` with the explicit invariant **LEADING must be 0** |
| `wysiwyg` probe | `653ad668`/`081facb9` | shell/victim center+edge distances at hit registration, swept-segment contact distance |
| painted-connect slack log | `8ad2ff47` server | hits that ONLY pay via +2m slack, full geometry - the wide-connect class measured not guessed |
| painted-anchor epoch correction | `545d9590` server | painted spot rides rewind delta since paint-time (victim keeps moving after the report froze it) |

Prod evidence the problem is live-fire, not theory: `aoe-refuse` env-gate
refusals for a real human (player_a4q5nsbrx, Dec 05 journald) - blast
refusals at dist 7-17m vs radius 5 with ghost-vs-live divergence
gM 3.5-6.8m, enough volume to hit the flood suppressor.

## 4. Layer 2 state (embryonic, predates the doc)

- **ghostClaim lane**: client stamps victim sweep positions + `direct` +
  `shot` when a local shell sweeps a remote body
  (`client/src/game/ghostClaim.ts`); server validates the painted anchor
  against rewind drift slack and epoch-corrects by victim motion since
  paint (`projContact.ts` ghostSpot).
- **clientStats uplink** already carries per-victim `renderLag` records -
  a continuous staleness channel exists and feeds shell birth aging.
- **Not yet built**: victim positions embedded in shot claims as the
  canonical form (the timing-exact version - the doc mentions it only as
  a parenthetical but sparse-cadence interpolation reintroduces the
  reconstruction error the layer exists to abolish). The paintAt/shotId
  threading is partial: client stamps `shot`, the server type has `pt?`,
  connection unverified.

## 5. Layer 3 state (primitive)

The ghost drift slack `6 + speed * (back + 250) / 1000` is a corridor but
flat - not scaled by measured link quality as the doc requires. No
temporal-consistency validation, no retroactive/statistical enforcement.
Nothing started.

## 6. Open questions, ranked by how much they decide

1. **Input authority during knockback flight** - unmeasured. The pilot's
   answer is implicit: wire velocity extrapolation + 0.8 derate +
   snapshot corrections absorb whatever victims do with air control.
   That works if air control is weak; it degrades gracefully to
   trailing-only error if strong. Nobody has measured how strong victim
   air control actually is in `shared/movement`. An afternoon of
   deterministic-sim archaeology; decides whether the full ballistic sim
   is ever needed.
2. **Projectile-end WYSIWYG** - absent from the architecture doc. The
   shooter's shell spawns client-side at trigger-pull; the server births
   it at claim-arrival minus lag window. The `lag window inflated`
   forensics (11m phantom along-track splices, `fdae0afa`/`9f0deb9c`)
   are projectile-position violations, not victim ones. The reporting
   frame generalizes (client could report rendered shell position at
   contact) but is undesigned.
3. **Verification of the pilot itself** - the wiregap numbers with lead
   active have not yet been collected. LEADING must read 0; avg gap on
   `air` victims should collapse from the multi-meter class. Until that
   dump exists, layer 1 is unproven.
4. **replayDeterminism flake at HEAD** - passes and fails run-to-run
   independent of the announcer work (controlled). A nondeterministic
   determinism test means a wall-clock leak in the sim; prime suspect is
   the epoch-correction work feeding contact adjudication. Unowned.
5. **Deployment lag** - prod client predates all of layer 1. The pilot
   can't produce prod evidence until deployed, and deploying means the
   verification telemetry should ride along (it is additive only).

## 7. Recommended sequencing from here

1. Finish the verification pass: collect wiregap dumps with lead active,
   confirm LEADING=0 and the air-gap collapse. Commit the telemetry.
2. Deploy client so the pilot is live; watch prod journald for the
   aoe-refuse class shrinking (it is the prod-visible symptom).
3. Shot-claim-embedded victim positions as layer 2 canonical form.
4. Only then decide whether input-authority measurement justifies the
   full ballistic sim, or the extrapolation is the final answer.
5. Layer 3 corridor scaling rides the layer 2 protocol work, per the
   original doc.

## 8. Provenance

State assembled from: `git log` `8b4077b3`/`885a830a`/`0215eb84`/`1e59c3e7`/
`545d9590`/`8ad2ff47`/`653ad668`/`081facb9`/`cf6321e1`, the uncommitted
`players.ts`/`parity.ts` working-tree diff, prod journald scan
(`journalctl -u kribes-fleet --since "2 days ago"`), and the prod vitals
telemetry in `~/kribes/logs/vitals/`. Design critique input from the
review of `2026-12-06_WYSIWYG_THREE_LAYER_ARCHITECTURE.md` same day.
