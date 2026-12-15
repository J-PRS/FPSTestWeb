# Project Development Context

## Current State
- **Project:** ANABATIC - browser multiplayer FPS: Tribes gameplay, Krunker
  performance/accessibility. Skiing, jetpacks, spinfusor, base assets.
- **Architecture:** Client (Three.js) + Bun server (WS + WebTransport
  tiers on the dedicated ladder, auto-probed; RTC off auto, raw-UDP for
  the native shell) + `shared/` deterministic sims run on BOTH ends
  (movement, ballistics, creature families, bot brains).
- **Server-authoritative sims:** players (MoveSim shadow/judge/authority),
  balls (BallSim segment events), creatures (CreatureSim edge stream - 
  crawler/scarab/roller/snake/baneling flyer's gnats rakk/totem families
  all ported), flags, pickups, deployables, bots (virtual clients).
- **Networking:** edges + committed snapshots, not position streams;
  distance-tiered fanout; hot lanes are binary (WIRE_BATCH tick
  coalescing, WIRE_HIT playerHit, claim/event/projectile families);
  sub-tick input edges (C1) + C4 remote edge replay pilot; players are
  the only continuous state stream (20Hz live, quiet-empty heartbeat ~4Hz).
  PROTOCOL_VERSION=16.
  `ROADMAP.md` is the living manifesto - read first.
- **Testing:** `server_bun/tests/` ~1500 bun tests incl. `tests/scenarios/`
  one-file-per-staged-interaction suite (harness.ts); client vitest (99);
  `server_bun/tools/netBot.ts` wire-level soak bots - full client-verb
  coverage, real claim ledger, objective farming (+ `bun run soak`,
  `rtc:relay`, `rtc:punch` scripts); WAN battery `FPS_SOAK=1
  NETBOT_URL=wss://play.jprice.app/ws`;
  `_tools/e2e/` real-browser E2E (headless, locked-PC safe): smoke /
  duo / duo_p2p / lobby / reconnect / perf - `bun _tools/e2e/all.ts`,
  CI runs it on every push; `_tools/pvptest/soakreport.ts` headless
  fleet+server audit; `_tools/profload.ts` capacity ladder
  (`--bots N --secs S --mode`, `--cpuprof`); `_tools/udpShim.ts`
  impairment shim (SHIM_LOSS/SHIM_JITTER_MS) for jitter/loss soaks;
  `_tools/e2e/_vidprof.ts` recorder-cost probe; wire fuzz suite
  `client/src/__tests__/wireFuzz.test.ts` pins the never-throw/finite
  codec contract.
- **Recent Changes (2026-10-23 → 11-08 arc - full detail in ROADMAP.md
  Done + changelog.txt):**
  - **Netcode hardening wave:** binary wire lanes end-to-end (batch tick
    coalescing, binary playerHit/claims/events/projectiles), C1
    sub-tick input edges (C4 edge replay piloted then removed 11-08 - 
    facing-only was unobservable), record-cap
    fairness (strained/engagement/distance gates), claim-driven shell
    origins, WYSIWYG capsule hits, interp WYSIWYG pass validated on an
    impaired UDP ghostsoak. 64-socket CPU 50.1%→36.8% (~175 CCU/core).
  - **Capacity + ops:** duel capacity L1/L5/L6 landed (~259 CCU/core),
    seat knee ~350-370/process, OCI autopsy (Caddy TLS = top process,
    ~1000 CCU today), WAN 240-bot stress + live netbot battery, nft
    DDoS guards, transports decided (WT→WS, no TURN ever, LAN-duel P2P,
    raw-UDP native lane), servers.html + standing duel/headhunt lobbies.
  - **Moat + launch:** P2P authority + dev tooling provably excluded
    from prod bundle (static gates + `_moatcheck.mjs` ratchet),
    LICENSES.md/ATTRIBUTION shipped, launch + tech-debt audits written.
  - **Weapons/content:** registration consolidation done, HealBeam +
    Blaster + PlasmaGun ammo pool, server-authoritative spread
    (bloomSeq), swap draw lock, maps buttes/terraces/crucible/wyrd/
    screefall/lagoon-rework, terrainPresets→9, juggernaut/dreadnought
    rigs, retro post effect.
  - **Bots:** path-free drive bench (greedy vs MPC measured), weapon-use
    audit (16 commits), offline brain full ctx contract, **capper caps
    katabatic again** via MPC arrival-impact pricing.
  - **Client/tooling:** clip-strip migration wired (non-loco bone-map
    gap named), model-stretch quat-runaway fixed + trap doc, MP4
    recorder SOTA (AV1/L1T3 ~0 cost), maplab regen autopsy + Alt+Q ring,
    kindMake factory pilot, commit scope gate, cycle ratchet
    (client→2, server→1 runtime cycles).
- **Recent Changes:**
  - 4 new native maps (whiteout/caldera/hoodoo/lagoon) + per-map look: terrainPreset widened 0..6 (snow/volcanic/badlands/coast in `client/src/world/terrainPresets.ts`), new MapSpec `weather` {dust,embers,ash,snow} (absent = the old default trio, so older maps render unchanged) and `atmosphere` {rayleigh/mie/sunIntensity multipliers + absolute starIntensity}, threaded spec → Room/roomStructures/MessageHandler → gameState/mapUpdate → client. Field generator + measurement loop in `_tools/mapbake/` (genmap.js / terrainstats.js / hillshade.js); verified by `_tools/e2e/weather.ts` + a new map-switch latency spec in `_tools/e2e/mapswitch.ts`
  - Modes arc: all six advertised modes real end-to-end - rabbit (T2
    rules + offline RabbitBridge), duel/tdm offline wiring, FFA bot
    senses fix (dm/duel/rabbit were inert in soaks), 69 map×mode pairs
    pinned by scenarios/modes.test.ts; sprinkler impact VFX rebuilt as
    wet normal-blend droplets + energy core
  - Perf arc: bot brain 20Hz→4Hz phase-staggered; two-axis dynamic
    quality scaler (GPU ladder: shadows→px2→px1→px3→px4; CPU ladder:
    ambient fx off→pixel) driven by sustained fps + JS-phase timing;
    `?px=`/`fps-*` user picks always win
  - GPU offload: volumetric cloud wind moved to vertex shader
    (per-instance windOffset attr + windVector uniform) - kills
    per-frame instanceMatrix churn; cloud undersides shaded for volume
  - Mood on the cheap: `sunShafts.ts` fake god rays (one additive
    sprite, camera-facing-gated), mist banks drift on shared wind
    vector, bloom re-ordered to threshold the HDR frame pre-ACES
    (only over-bright emitters bloom - trails/explosions/sun)
  - `_tools/e2e/` suite + `.github/workflows/ci.yml` - real Chrome vs
    real server: connect/gameState/tick frames/corrections/chat on ws,
    p2p host+guest over a DataChannel, open-lobby quick-join, grace
    reconnect reclaim, frame-time + JS-busy perf baseline diffing
  - Open p2p lobbies: `?lobby`/`HOST OPEN` lists the room at
    `GET /rtc/lobbies`; `?p2p=quick`/`QUICK` joins the oldest - the
    friend-play path needs no code swap
  - VGS menu (V + chords) on the real chat wire: tactical cats team-only,
    VG* global - verified live multiplayer
  - Team chat on Y (`chat{team:true}`), global on T; green `[T]` lines
  - Doppler: one-shots pitch-bend at trigger, sustained loops per-frame
    (listener velocity counts; ±45% clamp)
  - Bot taunts on the real chat wire (kill/death/env-death/spree, delayed
    1.5-3s like typing; `shared/botTaunts.ts`, injectable rng)
  - MoveSim judge: journaled-input segment replay + `min(live, replayed)`
    divergence - soaks now read 0 WARN under full churn
  - netBot legality hardening: corpse-target claims skipped, stale-claim
    expiry, real-airtime claims, respawn/death silence, per-room reset
  - HUD zone-slot contract: every element anchors a named stack slot - 
    no overlapping anchors possible
  - Server creatures raze deployables (`dep:N` targets + gnaw hp pool)
  - Scenario suite: teleportGrace/healthTotals/roomHop/claimLedger/
    teamChat/spawnContract/tickSeq regressions all covered
  - Light wildlife packs on crossfire + stonekeep (PvPvE on real maps)

## Technical Context
- **Dependencies:**
  - Client: Three.js 0.184.0, Vite 8.x, TypeScript
  - Server: Bun runtime, no npm deps except `@types/bun`
- **Key Components:**
  - `client/src/game/bots.ts` - offline bot brains + GameBot (extends RemotePlayer); modes live in `shared/teams.ts` (`?mode=nuggets|ctf|dm|classic`)
  - `client/src/entities/RemotePlayer.ts` - networked/bot player visual; anim states idle/walk/run/jump/ski/hit/shoot/death (RobotExpressive clips)
  - `client/src/core/keybinds.ts` - source of truth for rebindable keys (`fps-keys` setting), consumed by Player input + KEYS menu
  - `_tools/pvptest/bot.ts` - headless WS client: `--fighter` sparring bot, `--test*` assertion suites, `--watch` passive probe
  - `_tools/vmdump/` - weapon bake pipeline: export.js (GLB dump) → bake.py (Blender unwrap+texture-baker maps+numpy composite) → shot.js (screenshots)
  - `client/src/world/atmosphericSky.ts` - custom sky sphere shader, follows camera each frame
  - `client/src/world/terrain.ts` - chunked terrain with custom GLSL shader (height fog, hard cutoff)
  - `client/src/world/scene.ts` - scene setup, fog, lighting
  - `client/src/core/config.ts` - all constants (FOG_COLOR, FOG_DENSITY, camera, sky, clouds)
  - `client/src/demo/DemoManager.ts` - demo record/playback, upload/download, cool shots
  - `client/src/ui/CoolShotsPanel.ts` - ESC menu cool shots tiles (click=play, right-click=download)
  - `client/src/effects/explosion.ts` - particle explosions with additive blending
  - `server_bun/src/server.ts` - Bun.serve entry point, HTTP + WebSocket
  - `server_bun/src/GameServer.ts` - game logic, player management
  - `server_bun/src/DemoStorage.ts` - server-side demo file storage
- **Integration Points:**
  - Client ↔ Server via WS / WebTransport / RTC-DataChannel (auto-probe)
  - JSON join handshake, then binary bit-packed game messages
  - Demo files: local memory OR server upload via HTTP POST /demos
- **Deprecated/Archive:**
  - `server/` - old Node.js server (deprecated)
  - `_zzz/` - old client prototypes (Babylon, Heaps, PlayCanvas)

## Development Guidelines
- **Coding Standards:** TypeScript with implicit any (strict mode not enabled)
- **Required Updates:**
  - Update changelog.txt after each task
  - Update architecture.txt for structural changes
  - Maintain TASKS.md for context
- **Testing Requirements:** `bun test` in server_bun/ (~1500 tests as of 2026-11-05); `npx vitest run` in client/ (~680 tests); `_tools/pvptest/` live E2E (`fleet.ts` honest-bot swarm w/ journal replay + correction metrics + deploy claims + `--drop=N` loss sim, `--test*`/`--watch`/`--balls`/`--spec`), `record.ts`+`replay.ts` wire capture/replay, `netReplay.test.ts` headless replay through real netHandlers, `_tools/poseshot/shoot.js` anim pose gallery on white bg
- **Balance telemetry:** `weaponStats` records per-mode weapon damage/kills (human/bot split), death heatmap (10m cells), duel TTK, flag lifecycle timers, kill-moment speed bins + air share, pickup funnel - `/weaponstats` JSON, `/weaponstats.html` dashboard, `logs/weaponstats.jsonl` rollup
- **Log hygiene:** `logs/*.log|*.jsonl` auto-rotates to `logs/OLD/<name>_<mtime>.<ext>` at server boot
- **Security Considerations:**
  - Server must be authoritative for movement
  - Rate limit critical messages
  - Validate all client inputs

## Current Task
- **Objective:** Continuous overhaul toward Tribes-scale MP (see ROADMAP.md - the living plan). Now landed: multi-room match model (maps/<room>.json: mode/balls/spawns/bases/bots/botFill/ballMix/terrain), server-owned teams+score+CTF flags+nugget pickups+DM frags, match clock w/ OT, match journal→/matches, lobby picker + /join quick-play, server bots w/ shared brain, join throttle + identity cap, wire record/replay harness - plus: bots-as-legal-players (shared MoveSim + BrainCtx senses, energy economy, real projectiles via RoomProjectiles), per-map heightfield pipeline (maps/*.bin → sims + client terrain hot-swap), map rotation, TDM kill-confirmed, server-owned deployables (turret/mine/station/drone), kill feed w/ weapon attribution, RemoteSet entity lifecycle, GameServer → TickLoop + SessionManager split, input-replay corrections + seq-anchored divergence probe + correction grace window. Since then: binary wire lanes + sub-tick input edges + C4 remote edge replay, record-cap fairness, duel-mode capacity work (~259 CCU/core), transports settled (WT→WS dedicated, no TURN, LAN-duel P2P, raw-UDP native lane), prod-bundle moat sealed, weapon registration consolidated, capper caps all three maps again.

## Recently Completed
- **Deployable predation:** server creatures target `dep:N` ids (CreatureSim extraTargets/targetPos), bites drain RoomDeployables hp; depGnaw scenario proves a turret gets eaten
- **Deploy refactor:** sentry rockets extracted to deployRockets.ts; RoomMatch extracted from Room; CombatHandler claimLedger; ServerBots watchdog; bots.ts watchdog/tickBots/resolveShot splits
- **All species families server-authoritative:** crawler/scarab/roller/snake/gnat/rakk/baneling/totem via shared sims + crawl* edges
- **Species-mix map** (): maps/infestation.json proves the ambient-cap channel end-to-end (spec -> gameState.map.ambient -> setAmbientCaps); nuggets room, layered crawler/scarab/gnat/rakk/seeker/strifer ecology + 6 bots on swarm terrain
- **Bot melee actually fires** (): band gate was 3D muzzle->aim (+1.4y made 3m unreachable, now planar 4.5m); botAttack read directDamage=0 for Melee (falls back to aoeDamage). Ledger: w10 11 hits/572dmg/1 kill in pit soak. Remote meleeFlash+swing path verified end-to-end.
- **Full bot kit:** sidearm band (Pistol/Revolver hold-out inside 8m) + melee punch inside 3m via the same combat funnel + broadcast swing - mains/sidearm/melee/belt/deployables/skills/perks/classes all legal paths
- **Perk swaps bank at respawn:** `perkUpdate` wire + `pendingPerk`/`appliedPerk` - mirrors the classUpdate respawn-bank so HP/energy caps can't desync mid-life
- **Gravity is a boolean:** `WeaponStats.gravity: true/false` vs world GRAVITY (-28) - no per-weapon fudge factors; all configs/client+server paths normalize
- **Sprinkler (wid 25):** plasma-cadence arced bolt hose, per-shot cone jitter, lime trail - full checklist wired
- **Class silhouettes:** all tiers wear UAL mannequin at CLASS_MODEL_SCALE 0.92/1.0/1.15; chibi knight dropped from gameplay cast
- **RemoteRailgun flat flight:** speed 40, gravity off - discharge ray tracks the throw line instead of sagging mid-flight
- **Validation arc (standing priority):** live fleet runs clean - 0 shot rejects, 0 sheep/stuck warns, server bots 100% ski/air; residual divergence class reduced to transient ~10m clips at contact events (self-correcting, non-accumulating)
- **Fleet honesty:** test bots replicate real client behavior - 30Hz sim cadence, correction snaps + journaled-input replay, knockback impulses, respawn reseat, correction metrics (count + worst pre-snap gap)
- **Known residual:** authority mode (`FPS_MOVE_AUTHORITY=1`) shows a steady ~2m phase-lag divergence on the synthetic fleet - report-vs-shadow tick offset; corrections bound it. Real clients converge via journal replay.
- **Demo download:** Right-click on cool shot tiles in ESC menu downloads the `.demo` file (local or from server)

## Next Tasks
- **Capacity knee** - `_docs/2026-10-31_CAPACITY_KNEE.md`: spatial
  indexing/staggered far emit and paced intro caps have landed; the current
  measured hot row is socket send/quiet-frame cadence. L8 matchmaker
  placement exists; loopback fleet scaling evidence now exists in
  `_docs/2026-10-23_DUEL_CAPACITY.md` (768 active duel CCU across 8
  workers, zero dropped/held frames). Production deployment evidence remains
  ops evidence, not missing harness proof.
  OCI reality check:
  `_docs/2026-10-31_OCI_CAPACITY_INVESTIGATION.md` (~1000 CCU today,
  Caddy TLS the top process).
- **1v1 capacity** - see `_docs/2026-10-23_DUEL_CAPACITY.md`. Measured baseline: 32 duel rooms × 64 players = 36.6 % of a core (175 CCU/core) vs 2 × 32 = 24.1 % (266 CCU/core). Ordered:
  - [x] **L1 empty-world duel mode** - DONE: ModeSpec `world:'empty'` on duel; `registerSims` skips balls/crawl/pickups/deploy/influence; deploy claims refuse `'nomode'`; profload gains `--mode`. Measured 32×2: 26.6% core, **240 CCU/core** (baseline 36.6%/175, target ≥220).
  - [x] **L2 quiet-room tick** - heartbeat at ~4 Hz when fully suppressed, instead of an unconditional frame per tick. Loss-metric + stateHash semantics pinned in scenario tests; measured 279 CCU/core parked vs 199 active in the fixed 2026-12-15 harness (see `_docs/2026-10-23_DUEL_CAPACITY.md`).
  - [x] **L5 sample phase marks** - DONE: every 10th room-tick (all-or-none). Measured 27.0%/237 CCU vs L1's 26.6%/240 - sub-noise, kept anyway (strictly less work).
  - [x] **L6 frame arena** - DONE (correctness fix): shared frameArena views were retained in outboxes until flush - every queued frame aliased the last-encoded one. Per-conn arenas via `frameArenaFor`. Measured **259 CCU/core**.
  - [x] **L8 matchmaker placement** - DONE: `server_bun/src/fleet.ts` + `fleetDir.ts` place rooms on the least-CCU live non-draining worker, pin first-join placement with short-lived pending claims, release rooms on worker death, and spread tied mints by weighing claims like seats. Targeted validation 2026-12-15: `cd server_bun && bun test tests/fleetDir.test.ts tests/scenarios/fleetFuzz.test.ts` 12/12 green. Loopback scaling evidence 2026-12-15: 768 active duel CCU across 8 workers with zero dropped/held frames; production deployment evidence remains ops evidence.
  - [ ] **Record every run** in the report with command + activity mix (a run without its ball/creature setting is not comparable).
- **Server hot-path footgun audit** - see `_docs/2026-10-23_SERVER_HOTPATH_AUDIT.md`. Suggested order:
  - [x] **#1 `projStep` scratch** - DONE (f7e962bd): `into?: Vec3` in `shared/projSim.ts`; one `stepScratch` per `RoomProjectiles` covers from/detonate.
  - [~] **#2 dhypot3 sweep** - hot paths DONE (f7e962bd): projContact + CombatHandler + combatBlast. Remaining warm/cold: `botArsenal.ts` ~15, `CreatureSim.ts` ~4, `Room.ts` ~4, `claimLedger`/`combatAoe`/`botBeam` 1 each. NOTE: Oct-23 wire wave landed more alloc removals (evScratch ring, rewind sample pool, chord-lattice cache) - re-audit before grinding the tail.
  - [x] **#4 spatial-grid reuse** - DONE (f7e962bd): persistent `gridCells` + `bodyScratch`, per-query sort kept (contact-order parity).
  - [x] **#5 roster builders** - inspected and left as-is: `Room.ts:1168` (`reshuffleBots`) is match-end only and `RoomFlags.snapshot()` is edge-triggered, so both are cold paths (see `_docs/2026-10-23_SERVER_HOTPATH_AUDIT.md`).
  - [ ] **#3 / #6 measure first** - `ConnectionManager.ts:210` JSON envelope and `combatBlast.ts:475` power-scaled AOE stats are tidiness until `/wire` and AOE profiles say otherwise.
  - [ ] **Measure every landed item** - `bun _tools/profload.ts --bots 64 --secs 40` before/after, append a "Measured" subsection per item in the audit doc.
- ~~**Replay through real netHandlers**~~ - DONE: `netReplay.test.ts` feeds committed `.rec` captures through `handleMessage`/`handleBinaryMessage` via a DOM-stubbed harness (`netHarness.ts`).
- ~~**WT tier in tests**~~ - DONE: `FPS_WT_PORT=19443` test server + `fleet.ts --tier=wt` ran 2/2 QUIC joins, 732 tick frames, kills through the claim funnel, 0 shot rejects.
- ~~**Ops items needing JP's domain+VPS**~~ - RESOLVED 2026-10-27/11-07:
  WT is live on play.jprice.app (the "dead WT" was a missing
  FPS_WT_ADVERTISE_PORT env, fixed); UDP volatile lane bound +
  advertising; transports decided WT→WS dedicated, **no TURN ever**
  (metered relay = bankruptcy), RTC off the auto ladder, P2P = LAN duel.
  Remaining ops debt is client hosting: static bundle moves to an
  unmetered CDN (no deploy path scripted yet - see AGENTS.md Deployment).
- ~~**Post-processing fog pass**~~ - DONE differently: `world/directionalFog.ts` tints `scene.fog.color` + sky horizon + terrain fog by camera-vs-sun facing (sunward warm, away cool). Chosen over a depth-buffer post-pass because it works in every pixel-mode including the hard/medium/floyd paths that bypass the composer. Per-fragment sun direction would need patching every material's fog chunk - revisit if the flat-camera tint reads wrong in game.
- **w4 mortar palette** - authored albedo near-black; normalization lifts but it stays darkest. JP's call.
- ~~**Remote fire events for anim**~~ - DONE: `playerShot` relays hitscan/melee trigger-pulls with weaponType; observers get positional audio, recoil anim, weapon-tinted muzzle flash, LG beam flash.
- **Launch audit leftovers** - `_docs/2026-11-04_LAUNCH_AUDIT.md`: one legal item, infra provisioning (CDN for the static client), live-verification debt, thin moderation.
- **Clip-strip gap** - scifisoldier/vexa/polyart have no non-loco bone map after the clip migration (`_docs/2026-11-07_CLIP_STRIP_MIGRATION.md`); they stay clip-less until maps land.
- **maplab regen perf** - exact glacier/drainage fixes landed 2026-12-15 (see `_docs/2026-11-07_MAPLAB_REGEN_PERF.md` follow-up); remaining ranked wins are worker-pool regen and draft-grid scrubbing, not cached-drainage approximations.
- **Tech-debt audit candidates** - `_docs/2026-11-08_TECH_DEBT_AUDIT.md` (knip output; verify before deleting).
- ~~**C4 edge replay graduation**~~ - RESOLVED 11-08: the lane was
  removed end-to-end (2f17566d) after facing-only proved unobservable.
  Revisit only if remote-body fidelity demands a real per-remote sim.
- **Remove deprecated files** - `server/` old Node.js server, `.deprecated`/`.old` files - user's call when to remove

## Painpoint ledger closures 2026-12-14 (zombie/visual-pollution sweep)
- ~~**Reseat-drain cosmetic replay**~~ - CLOSED: during the wake/rejoin drain, cosmetics suppressed while truth applies - gib debris (87e88302), kill-feed/streak fanfares/lifesteal (b8e3d765). Invariant: volatileVisualsSeated() false = no cosmetic spawns; truth (roster dead flags, bookkeeping, own death overlay) unaffected. Tests: gibDrainSuppress 5/5.
- ~~**Pickup park starvation**~~ - CLOSED: re-park kept refreshing the 800ms grace, so roster churn starved rolling drops forever (live-convicted persistent null-pos desync). Re-park now refreshes truth but keeps the original deadline (e9d900e1). Tests: pickupParkChurn 2/2 + corpseDrops regression 6/6.
- ~~**Wake-flush at scale**~~ - VERIFIED e2e: 60s/10s freeze-thaw probes dropped 1300+ frozen shells per wake, zero GPU inflation post-wake, debris delta <=0 through the drain window (55f14ba3 instruments it: __debrisN + WAKE_FREEZE_MS).
- **Visual-pollution audit inventory - EXHAUSTIVE as of 2026-12-14.** Every persistent visual class audited; closure type per class:
  - Gib debris: drain-gated (87e88302) + persistent cap by design.
  - Projectile shells: volatile purge on wake/rejoin - e2e-verified 1300+ dropped per wake, zero post-wake GPU inflation.
  - Pickups: self-healing lane (streak>=2 conviction -> snapshotRequest -> roster replay; heal verified live in probe: convicted ids gone 2 ticks later). Edge loss survives lane rebuilds but heals in seconds - nothing permanent.
  - Scorch/splat decals: shader-projected slot pools with self-eviction + seconds-scale fade.
  - HUD elements of departed players: impossible-by-construction - all entity teardown routes through central onRemove hook (RemoteSet).
  - Kill-feed / shot-feed DOM: bounded - rows hard-remove at 9s (hud.ts) and max-entries eviction + fade-remove (shotFeed.ts).
  - Transient particle FX (puffs/implosions/impacts/lifesteal): incapable of persistent pollution by construction (decay in seconds) - no gate needed or built.
  - ExplosionTracker / corpse-fling rings: time-windowed cleanup + hard caps (12).
  - Session veil layering: z-order verified - covers feed/overlay during rejoin churn.
  - Verdict: no code change remains that buys pollution protection; strongest residual sensor is real-machine Alt+Q dumps.

## 2026-12-14 - rejoin probe: crash-shape reconnect fully verdicted PASS
End-to-end proof in the exact server-death shape (taskkill + restart):
veil max=0 across 113 samples (no blackout ever - the JP steer), and the
bandwidth arc shows detection in 500ms, flap-damper backoff, reseat with
snapshots flowing ~10s after death (re-seat=PASS, final down=30KB/s).
Harness: _tools/e2e/_rejoinprobe.ts; verdicts via window.__netBw expose.
