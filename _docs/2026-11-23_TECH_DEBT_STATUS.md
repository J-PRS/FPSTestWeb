# 2026-11-23 - Tech-debt status: is the 11-22 audit still true?

Freshness check on `2026-11-22_TECH_DEBT_AUDIT.md` against the current
tree (master `9b350691` + the uncommitted Room-split work). Read-only
verification: `wc -l` census + targeted greps - no test runs.

**Short answer: yes, current - with two items already moving.**

## Changed since the audit

- **Item 2 (big files):** `Room.ts` is now **1627L** (was 1933L) - the
  opportunistic split the audit prescribed is in flight in the dirty
  tree: `roomUnbury.ts` 85L, `roomGunGame.ts` 112L, `roomInfo.ts` 291L,
  `botSelfBlast.ts` 224L, `botTrackAim.ts` 122L. `NetworkManager.ts`
  actually grew to 1552L; `wireIn.ts` 854L. The advice stands for the
  remaining whales.
- **Item 6 (8/IP join cap):** already fixed in the same dirty batch - 
  `GameServer.ts:306-329` now keeps `provenByIp` (completed joins per
  egress IP) and raises the pending cap to `min(8 + proven, 64)`. This
  was the audit's exact suggested fix; once committed, school-NAT join
  spikes stop tripping the guard. Move it off the list when it lands.

## Still true

- **1. Transport matrix = bug factory.** Unchanged - 4 inbound lanes +
  dev-gated RTC/P2P still all present (`RtcServer` 262L, `RtcRelay`
  89L, `UdpLane` 136L, `WtServer` 328L; client `p2p/` + `tiers*.ts` +
  `claimLedger` ~1k lines). The delete-vs-accept decision is still the
  open one. Half-built unified ingest in `handleBinaryFrame` likewise
  untouched.
- **3. Lint ratchet.** No burn-down pass observed; ~1150-warning noise
  floor stands (audit census, `node _tools/health.mjs` 2026-11-15).
- **4. Two bot armies.** Untouched - but note the split just added two
  more bot files server-side (`botSelfBlast`, `botTrackAim`), so the
  army keeps growing on the server side only; the drift risk the audit
  named is worsening slightly, not improving.
- **5. Leaderboard signing dead weight.** `resultSigner.ts` 86L +
  `leaderboard.ts` 167L still present, `KRIBES_SIGN_KEY` still unset on
  prod (health endpoint still reports the disabled reason). Still
  carrying the dead codename in the env var too.
- **7. hitLedger debug probes.** Still live in the prod damage path - 
  `selfKillImpactDist/Pos/Prey/FoeDist/Trades` at `hitLedger.ts:13-25`.
- **8-9. Stray dist files / vite.config.** `native/_tail.ts` is
  deleted in the dirty tree (one down); `wtmin.html` still ships and
  now carries a noindex band-aid instead of a build exclusion.

## Updated ranking (what I'd attack first)

1. Transport matrix decision (unchanged - biggest parity surface,
   ~3.5k-line lean delta still on the table).
2. Land the dirty Room-split + proven-IP batch - two audit items
   completed for free once committed.
3. Shared `botTuning` funnel for the two armies (item 4, worsening).
4. Lint burn-down on top 2-3 rules (item 3).
5. Sign-or-delete leaderboard decision (item 5).

## 2026-11-24 burn-down

- **3. Lint ratchet.** ~1150 -> 527 warnings. Passes: oxlint --fix
  (safe tier only, commit 2e2af3d2), unused-vars sweep (14 sites,
  43cc8574), propSims namespace import (-86 in one line). Rules
  retired as false-positive classes: no-void (9f6690f9 - void expr
  is the deliberate fire-and-forget convention; --fix-suggestions
  gutted ~20 real call sites to bare `undefined`), prefer-math-trunc
  (43cc8574 - all remaining hits are deliberate uint32/int32 wraps
  in PRNG/hash code). NOTE: never run `oxlint --fix-suggestions` -
  it rewrites `void fetch/import/clipboard` to `undefined;` and
  deletes the side effect. Remaining warnings are the structural
  tier: complexity 125, no-conditional-in-test 41, nested ternary 40,
  max-lines-per-function 30 - real refactors, not lint.
- **7. hitLedger probes.** LANDED 9eca5a1c - selfKill* arrays,
  preyNear lookup, foe sweep and recentKills upkeep gated behind
  enableHitProbes(); soak tests opt in, prod skips the work.
- **8-9.** wtmin.html unshipped - moved to _tools/wtmin/ (still
  available manually); dead noindex rule removed from _headers.
- **5. Leaderboard.** Narrowed: getStats() is LIVE (reads
  matches.jsonl); only the signed-submit path (resultSigner +
  leaderboard submit) is dormant on KRIBES_SIGN_KEY. Decision is
  set-the-key vs delete the signer - owner call, not debt.

## 2026-11-24 lint floor reached (cont.)

Second burn-down round same session: warnings 443 -> 271. Fixed
classes: no-multi-assign, import/first, no-shadow, no-restricted-globals
(location.* -> window.location.*), no-plusplus (for-headers + split
expression positions), promise/catch-or-return tails, duplicate +
import() type imports, EventSource on* -> addEventListener, no-lonely-if,
default-case, switch-braces, for-of, hypot, Number.isNaN,
param-reassign, arrow callbacks, throw-literal.

Rules retired this round (verified all-deliberate hits first):
no-empty-function (() => {} stubs are the spy/noop idiom),
no-rest-spread-properties (contradicts prefer-object-spread),
consistent-function-scoping (colocation convention),
always-return (fire-and-forget void .then callbacks),
explicit-module-boundary-types (inference is the house style),
no-conditional-in-test (__tests__ only).

What remains is REAL structure, not lint:
- complexity 125 / nested-ternary 40 / max-lines-fn 30 / max-params 27 /
  max-depth 26 / max-lines 4 - the refactor tier.
- import/no-cycle 4 (combat <-> entities <-> impact cluster) -
  architectural, tracks the C5/lane-unification work.
- promise/no-nesting 7 (mostly main.ts boot chains).
- vitest/no-conditional-expect 8.

Ledger items still ranked: transport matrix (~3.5k delta),
botTuning funnel (two armies), leaderboard sign-or-delete (JP call).

## 2026-11-24 structural burn-down (cont. 2)

Complexity refactors, top offenders (oxlint eslint/complexity, provenance `npx -y oxlint client/src`):
- ballNet.ts `applySeg` 37→20, `tickNet` 34→<15 (94adfbde): probeSegDivergence/applySegState/drainNetCells/foldStepGap
- blastForce.ts `predictLocalShove` 70→45 (2781d78b): shadowEvalPos/consumeKbEcho/settleShoveStamps
- main.ts `connectPhase` 85→47, `init` 79→46 (3789087a): pinServerEntry/applySoloSpec/normalizeBootUrl/primeBootTerrain
- stateDebug.ts `onStateHash` 73→33 (bee5488a): five per-lane check helpers
- Player.ts `update` 50→38 (2e4c5bad): updateObservingCam (killcam/spectate/observer chain)
- combat/projectiles.ts `updateProjectiles` 53→23 (d769c561): primeGhostEpochs/trySpearHarvest
- diagDump.ts roster loops → pushRosterRows (dd40e70d)

All pure extractions - comments moved with code, no behavior change. Gates per commit: tsc clean, targeted vitest green (ball 33, blast 29, stateDebugHealFuzz 10, proj 3, full 792 on main.ts).

## 2026-11-24 structural burn-down (cont. 3)

- blastForce.ts `applyForceToRemotes` 36 -> thin loop + `splashRemote` (3aa90fc4)
- botKill.ts `killChatter` 40 -> 20 via `victimChatter` (3889cd7f)
- bots/index.ts `ctxFor` 40 -> ~15 via `applyObjective`; `fillSenses` -> `fillHeadhuntEconomy` (18a5af5c)
- flagRun.ts `update` 42 -> dispatcher via `collectTouchers`/`tickFlag`/`updateFlagMarkers` (13c17699)
- gameLoop.ts `hudTick` 41 -> below limit via gateHudHold/tickProbes/tickSelfShadow/tickHudState/tickViewModelAndBars (1f9f1fe5)
- PlayerModel.ts `mergeAtlasParts` 42 -> 27 via `bakeAtlasGeometry` (29b9ceea)
- visAudit.ts traverse callback 37 -> 20 via scanLines/scanTrailSlots/scanSkeleton/scanInstances (89c96282)
- mapStructures.ts `buildStructures` 36 -> per-kind builders (68e634ea)
- botFire.ts `resolveShot` 36 -> 19 via `pickShotWeapon` (44e85719)

All pure extractions; gates: tsc clean, targeted vitest green, full 792-suite green on the gameLoop split.

## 2026-11-24 structural burn-down (cont. 4)

- debugPins.ts `dropDebugPin` 34 -> 20 via `connIsBad`; `flushDebugPins` 34 -> thin via `bakeLineSpine`/`bakeQuadStrip` (3aa7a9cf)
- projRemote.ts `tickRemote` 30 -> dispatcher via `hitTerrain`/`popOnBody` (386f9354)
- fire.ts `spawnProjectile` 33 -> 16 via `launchKinematics`/`wireProjectileHooks`/`sendSpawnClaim` (207527a6)
- impact.ts `handleProjectileImpact` 33 -> 20 via `handleRemoteImpact` (9423842a)

All pure extractions; gates: tsc clean, full 792 vitest green on the combat splits.


## 2026-11-25 correction: item 4 (two bot armies) is misdocumented

Verified in-tree: there is ONE shared decision core - `shared/botBrain.ts`
(1258L) consuming `shared/botTuning.ts` (247L) - and BOTH armies already
ride it: server `ServerBots.ts:826` calls `brain.think()` on a
`Map<string, BotBrain>` of the same class the client offline bots use.
The split the audit named is not duplicated DECISION logic; it is the
execution plumbing (server botDrive/botMobility/botArsenal/
serverSenses/serverAttacks vs client bots/* movement-fire glue), which
MUST differ - the two runtimes own different locomotion and hit
resolution. The real residual debt is narrower: tuning literals hardcoded
in the execution layers instead of shared/botTuning (scope unaudited),
plus the ever-growing server-only wrapper surface. The "merge the armies"
framing should be retired; the correct item is an execution-layer
constants sweep. Provenance: grep census of botTuning/BotBrain imports
across server_bun/src + client/src, 2026-11-25.
Sweep verdict same day: the residual is SMALL. botArsenal already imports
BOT_TUNING; botDrive carries no tuning literals (pure arithmetic); the
only hardcoded execution constants are botMobility's SHEEP_* weights +
unstick ladder cadence, which are server-execution-local (anti-passivity
meter + wedge recovery) with no client-side counterpart to drift against.
Item 4 effectively CLOSES as a debt class: one shared brain, one shared
tuning table, execution layers legitimately environment-specific. What
remains open from the original audit: transport matrix (JP decision),
leaderboard sign-or-delete (JP decision), Room-split batch landing
(other session's dirty tree - not ours to commit).


## 2026-11-25 additions - voxel-extraction wave + sweep assessment

**Done**: moveSurfaceContract.test.ts (both surfaces answer one behavioral
suite, 10/10), shared/terrainSweep.ts (unified sweep primitive exists +
tested), shared/voxSurface.ts (voxel surface out of the client lab).

**Corrected assessment - segFieldHit is already the unified heightfield
sweep**: 8+ consumers (projContact, beamSweep, botBeam, ballCombat,
RoomProjectiles, CreatureSim, shared/projSim, lab/simKit) already share it.
The "private ray math everywhere" framing was overstated. What IS true:
segFieldHit returns the first sub-step sample (up to TERRAIN_SAMPLE_STEP
INSIDE the ground) - no bisect refinement, so detonation/blast centers sit
biased up to ~0.5m underground. Fix candidate: upgrade segFieldHit itself
with bisect (one place, all consumers benefit, both sides stay consistent
since client+server share it) - marginal gameplay value (~0.25m avg blast
center shift on 8-14m radii) but exactness is cheap. terrainSweep.ts stays
for the voxel future.

**Dash mass-cleanup is blocked on user-facing copy, not effort**:
dashBaseline pins 13,713 em/en dashes across 676 files. The cleanup is
queued per the watcher comment, but mechanical stripping hits string
literals - and JP approves all user-facing copy. Needs a strings-vs-comments
split pass with JP review of the string subset, not a blanket sed. Also
conflict-prone with other sessions' dirty files in-tree.
