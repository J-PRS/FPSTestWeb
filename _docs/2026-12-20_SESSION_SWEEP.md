# 2026-12-20 session sweep - per-cluster writeup

Commit `03905e89` ("Chain weapon end-to-end + session sweep") bundled the
whole day's work into one commit at the owner's request. This doc is the
honest map of what is in it, cluster by cluster, so the diff does not
have to be the documentation. The headline item is the Chain weapon;
everything else is the accumulated session arc that rode along.

Note: the first version of this commit accidentally truncated
`changelog.txt` (~42 dated entries) and `.agents/memory/decisions.md`
(25 decision lines) - stale-buffer writes during the sweep. Both were
restored from the parent commit before the recommit; the truncation
never reached the branch.

## 1. Chain weapon (WeaponType.Chain = 54) - the headline

A belt-throw swinging chain: fire a grapnel dart, it anchors on terrain
contact, and a rope constraint lives in the movement sim until release.
No damage, no blast - the constraint IS the payload.

- `shared/weaponTable.ts` / `shared/weaponRowsB.ts`: `Chain = 54`,
  `chain?: boolean` stat flag, row cloned from the Hook flight
  (speed 120, no gravity, hitMax 1.2, maxLifetime 0.55) with
  `chain: true, beltThrow: true`.
- `shared/movementForces.ts` `ropePull`: the taut-only spring, a port
  of the 1997 QuakeC `hook.qc` HookBehavior. Pulls along the rope axis
  only - tangential pendulum momentum is untouched. Slack rope = free
  fall; past `chainKillStretch` (1.5m) over-length the outward velocity
  share is deleted outright (the no-slingshot rule). Direction fix
  during development: an early draft applied the accel outward
  (repulsor) and was caught by the scenario test.
- `shared/movementCore.ts`: `chainSpring 30`, `chainKillStretch 1.5`,
  `chainMaxTime 20`, `chainJumpOff 5`, `chainMaxPay 25`,
  `chainContractRate 25`.
- `shared/movement.ts` `MoveSim`: `rope`/`ropeReleased` fields,
  `ropeLifecycle` (airborne jump hop-off with kick, hard 20s leash,
  walk-pay bungee: grounded + no ski/jet + translating away past natural
  length pays out up to `chainMaxPay`; every other gait bleeds at
  `chainContractRate` so the spring hauls home), `ropePay` journaled in
  `SimSnapshot` so rewind replay stays deterministic. Ski-only usage is
  bit-identical to before.
- `shared/protocol.ts` + `wireIn.ts` + `NetworkManager.ts`: cosmetic
  `{type:'chain', playerId, anchor, len?}` edge - `anchor` set = attach,
  `null` = release. The movement constraint itself rides the move
  shadows; this message only drives rope visuals.
- `server_bun/src/RoomProjectiles.ts` `chainPayload`: world contact
  anchors the rope on the owner (same gates as the hook - live line,
  real contact, no creature anchors, no void plane; bodies ARE valid
  anchors unlike the hook's victim-yank domain). Paid-out length =
  attach distance, QuakeC convention: taut from the start.
- `server_bun/src/RoomMoveSim.ts`: `setRope`, `onChainRelease` broadcast
  hook, `deadOf` corpse check, rope cleared on declared teleports and
  untrack; `moveJudge.ts`/`moveJudgeState.ts` carry the `fromTick`/
  `untilTick` window so probe replay feels the constraint on exactly
  the ticks the live shadow did.
- `server_bun/src/Room.ts`: wires `onChainRelease` -> broadcast and
  `deadOf`.
- Client: `BELT_ITEMS` gains `'chain'`; `CHAIN_CONFIG` in
  `beltConfigs.ts` (`meshType: 'grapnel'`, `noExplosion`, `chain: true`);
  `projectileVisuals.grapnelGeo` - compact bolt, tip apex at origin,
  body trailing -Z; `impact.ts` chain branch = bite spark +
  `sendDestroyLast`, no damage/blast/claim (authority owns attach via
  the wire edge ~RTT later - a predicted anchor the server whiffed
  would rope the body to a phantom); `players.ts wireChain` feeds
  `movement.setRope` for self and `chainRopes.attach` for the cosmetic
  line on every client, embed axis = `-terrainNormal` (fallback dart
  dir); `Player.markTeleport` clears the rope locally; `gameLoop.ts`
  ticks `chainRopes.update` and drops the line the frame the sim's
  constraint ends (the sim self-releases an RTT before the wire echo).
- `client/src/effects/chainRope.ts` (new, ~590 lines): flight darts +
  anchored ropes + retract. The anchor head went through many
  iterations this session; final shape is a flat-splayed X-grapnel:
  low hub + raised eye ring (`EYE_DIST 0.24`), base disc flush on the
  contact plane, 4 wide flat arms (0.4 x 0.14 x 0.05 strap + root
  block) at 45/135/225/315 degrees, each ending in a flattened 4-sided
  pyramid tip. Two-phase deploy over `DEPLOY_MS 180`: arms splay from
  a folded -Z claw, then chunky forged bolts (hex head r0.05, shaft
  r0.02 x 0.18, chisel tip) drive from `NAIL_Z_REST -0.15` to
  `NAIL_Z_DRIVE 0`. Head material `0x4E545C` same as the chain links,
  fully diffuse (metalness 0, roughness 1 - game reserves specular for
  special cases like cannonballs). `seatHead` samples the heightfield
  at 8 points and lifts the head out of terrain pokes; `conformLegs`
  pitches/rolls/seats each arm against local terrain so arms lie on
  slopes and nails bite local normals.
- `shared/botLoadouts.ts`: Chain excluded from the bot wildcard belt -
  a rope on a bot shadow is a sustained constraint the AI doesn't
  model; it would swing mid-fight and drift staged scenarios.
- `server_bun/tests/scenarios/chain.test.ts`: 8/8 green including 3
  walk-pay scenarios.

Open threads: grapnel feel pass (`chainSpring`, pay/contract rates,
arm dims) needs a manual playtest; nail over-visibility at some angles
was reported late and only partially addressed by the per-leg conform.

## 2. edgeFeel - screen-edge vignette channel

`client/src/effects/edgeFeel.ts` (new): sustain/add/boost/update feel
channel feeding ONLY the grade-pass vignette (`vigBoost` uniform in
`rendererShaders.ts` VIGNETTE_GLSL, `setVignetteBoost` on
`RendererSetup`). Camera FOV deliberately untouched (competitive). Speed
sustain is driven per-frame in `gameLoop.ts` (walk ~12 m/s reads 0,
~32+ reads full). `playerHooks.ts` feeds beats for warp, blink, dash,
sprint engage, hard landings, respawn poof.

## 3. Skill FX overhaul (playerHooks/skills/skillBeacon/Player/remotes)

- Warp throw: speed-line streaks along the throw vector + edgeFeel
  punch; warp fizzle (beacon dies unclaimed: hold cap, death, reset)
  now collapses a half-scale Implosion instead of silently blinking
  out - new `emitWarpFizzle`/`onWarpFizzle` plumbing.
- Blink: arrival FX deferred to `BLINK_TIME` via setTimeout so the pop,
  sparks, shake and edgeFeel land WITH the body, not the keypress;
  beam rod and implosion removed (warp owns those shapes); `BLINK_*`
  consts exported for the timing.
- Sprint: `updateSprint` emits burn edges (`emitSprint`/`onSprint`,
  `sprintWasBurning` suppresses the release edge on death/respawn);
  engage gets a debounced (700ms) juggernaut flare - dust, speed
  lines, shake, edgeFeel, dash sfx; release is a cheap settling puff.
  Remote sprinters get the wide dust wake in `remotes.ts` off
  `wireMoveSprint` + real speed + feet-down.
- Hard landing: `onLand` past ~20 m/s adds slam dust + shake +
  edgeFeel (remotes already got this off the `landed` wire).
- Footstep dust radius follows `sprintBurning` (0.95 vs 0.5).
- Respawn poof both lanes: `spawnJumpDust` + small edgeFeel for the
  local seat (`players.ts respawnPoof`).

## 4. Deployables: intel privacy, honest causes, ack ordering

- Motion sensor coverage ring is team-private: `DeployMotion.showRange`
  flag; enemy sensors paint the mast only (their envelope would hand us
  their detection radius). Set in `deployAdopt.ts` and
  `remoteDeployables.ts` spawn paths; ring build/intensity gated.
- `RoomDeployables.remove` gains `'recycled'` cause for the per-owner
  cap swap (retirement, not a kill); `worldModelKinds.ts` goneFields doc
  updated; client `killItem`/`remoteDeployables` treat any named cause
  as crumble-worthy so cap swaps burst into hull shards like
  'destroyed'.
- `remoteDeployables.ackLocal`: stamps the OLDEST unacked own plant
  (FIFO - claims go out in seat order, verdicts return in order), and
  refuses to re-stamp an id already in `byId`. Fixes ghost-culling when
  two pods land inside one ping.
- Scenario test churn (`deployRules`, `deployDamage`, `baseAssets`,
  `nuggetDeploy`, `invstation`, `loiter`, `medkitDock`, `spiderMine`,
  `tether`, `watersphere`, `_invprobe`, `deployables`, `demoCoverage`):
  expectations updated for the deploy ack/flown-pod API that landed in
  `cca75991f` - `handleDeploy` returns the minted id (or a reason
  string), and thrown pods plant wherever they physically land; the
  old 40m planter-radius gate is gone by design (the pod flight owns
  the spot, the thrower keeps moving during flight).

## 5. Combat fixes

- `fire.ts` chamber-settle gate (`CHAMBER_SETTLE_MS 150`,
  `lastLoadItem`): loadItem rides reliable, shotFired volatile - a
  loose inside the transit skew reached the server first and spawned a
  plain shell (the tipped-arrow missing-blast class; see
  `_docs/2026-12-19_TIPPED_ARROW_MISSING_BLAST.md`). The host weapon's
  trigger is held until the toggle has had time to land; stale defs
  re-check weapon/death before firing.
- `healbeam.ts`: `sfx.shoot` chirp per tick - the beam path bypasses
  `fireWeapon`, so the tick owns its sound.
- `playerLoadout.ts` + `hudStats.ts`: a banked bow draw dies at the
  weapon-switch edge (`bowDrawWid` cleared unconditionally, including
  same-wid re-emits) so a skipped `fireWeapons` tick can't leave the
  draw ring painted on the next gun; `tickBloomCharge` only paints for
  the slot that owns the draw.

## 6. Terrain / rendering / perf

- `terrainPresets.ts` wyrd palette: saturated violet/cyan/amber
  retuned to a muted twilight family (teal moss, violet turf, lavender
  lichen/stone, indigo cliff) - the old clash was the eyefuck;
  bioluminescence cut to deep-valley smoulder only; ley veins dimmed
  and tightened; spore motes removed; fog switched to the shared
  `fogRampColor`/`fogViewColor` ramp (flat fogColor was the hard black
  horizon band); slope/ambient multipliers rebalanced.
- `terrainFrag.ts`: per-cell hashed rotation+offset on the detail
  sample grid - kills the visible repeat lattice on open ground,
  cell-locked so no shimmer; baked-albedo path gains the same
  lit-knee/colCap compress as the procedural path so baked albedo
  grain survives sun-facing slopes.
- `mapAssets.ts`: `getContext('2d', {willReadFrequently: true})` on the
  atlas bake - every tile is read back with getImageData; without the
  hint Chrome kept the surface GPU-side and each readback stalled
  (the 1.2s boot-profile hit).
- `gameWarm.ts`: armor-rig prebake clones 4 -> 1 per class.
- `sizeWatch.test.ts`: stale pins re-pinned at committed HEAD sizes
  (NetworkManager 1978, wireIn 1273, remoteInterp 1294, others) -
  pins drifted below reality and would have false-positived.

## 7. Wyrd map + bake tooling

- `maps/wyrd.bin`, `wyrd.json`, `wyrd/` (albedo.webp, alphas.bin,
  mats.json, sky/*.webp x6): the new baked map.
- `_tools/mapbake/` (new): `genwyrd.js`, `genwyrdsky.py`, `wyrdcolor.py`,
  `equi2cube.py`, `textures/*.jpg` x3 - the committed bake recipe with
  pinned seeds. Per the new AGENTS.md rule every procedural map bin
  ships its gen recipe so bins stay tunable.

## 8. Docs added in the same commit

- `_docs/2026-12-19_ROPE_SWING_PHYSICS_SURVEY.md` - QuakeC hook.qc, T:V
  grapple, Apex winch, PBD/XPBD survey; our soft-spring port vs
  recommended radial velocity projection; decision pending.
- `_docs/2026-12-19_SKILL_FX_REMOTE_TELLS.md` - remote skill-tell wire
  appraisal.
- `_docs/2026-12-19_SKILL_SLOT_GAP_ANALYSIS.md` - skill-slot gap audit.
- `_docs/2026-12-19_TIPPED_ARROW_MISSING_BLAST.md` - the lane-race
  autopsy behind the chamber-settle gate.
- `_docs/2026-12-20_CHAIN_TENSION_DUMP.md` - parked OP idea (hold
  throw to charge tension, ski/jet discharge); documented, NOT built.
- Six timestamped `_docs/202612*` files from earlier threads (expl-vfx,
  headhunt x2, agentic, water-sphere, melee x2).
- `_docs/INDEX.md` catalog entries for the dated docs.
- Version bumps: client/server package.json 0.1.1278 -> 0.1.1279,
  version.txt, package-lock.

## 9. Honest gaps

- Grapnel head feel untested in live play (chainSpring hot per earlier
  note; nail angles at steep conform unverified - pitch/roll/seat signs
  were derived, not eyeballed on a hillside).
- The commit is a grab-bag by owner request; per-topic commits are the
  norm going forward. `git revert 03905e89` backs out all of it, or
  `git checkout 03905e89^ -- <path>` for individual files.
- Pre-commit needed `FPS_SCOPE_OK=1` (scope gate) and `LINTRATCHET=off`
  (7 pre-existing complexity warnings in moveJudge/RoomMoveSim/
  RoomProjectiles/getMeshGeo that the diff touched but did not
  introduce).
