# Documentation index - ANABATIC

The project produces a lot of documentation. This file is the map.
**Read this first** before digging in `_docs/` (200+ files).

## Canonical / living (keep current)

| Doc | What it is |
|---|---|
| `AGENTS.md` (root) | Agent guide - commands, layout, rules of the road |
| `client/AGENTS.md` | Client-specific agent guide |
| `server_bun/AGENTS.md` | Server-specific agent guide |
| `ROADMAP.md` | Living manifesto - read first, keep current |
| `changelog.txt` | Prepended `YYYY-MM-DD - <summary>` per settled topic |
| `_docs/TASKS.md` | Project development context |
| `_docs/NOTES.md` | JP's world notes |
| `_docs/2026-11-08_BOT_BRAIN_CODE(../2026-12-19_TRIBES_TERRAIN_REFERENCE.md).md` | **Bot AI living codex** - philosophy (legal humans, wire-legal senses, dial escalation), architecture map, every dial + reader, hero-mode results loop, tests/telemetry, gaps |
| `_docs/2026-09-28_TEST_PLAN_BOTS.md` / `_docs/2026-09-28_TEST_PLAN_DEMO.md` | Test plans |
| `_docs/2026-10-15_CAPPER_STRIKE.md` | **Living capper reference** - scoreboard, mechanics, physics budget, landmines, measured history |
| `_docs/2026-10-22_CARRIER_GATE.md` | Capper carrier-gate fix - park block, airborneBy leak, tactical ski-release, arrival deceleration abandoned (wrong tool) |
| `_docs/2026-10-22_TRIBES_MOVEMENT.md` | **Full Tribes movement report** - physics, energy management, terrain reading, jet system, tactical decisions, bot AI application, landmines |
| `_docs/2026-10-16_CAPPER_REACTIVE_LIMITS.md` | Capper reactive ceiling + TAS floor |
| `_docs/2026-10-16_TEAMSOAK_WARP.md` | Themed team matchups + warp collapse |
| `_docs/2026-10-17_TERRAIN_COMPILE_STALL.md` | The 40s browser hang |
| `_docs/2026-10-22_FRONTEND_AUDIT.md` | Vanilla DOM layer vs published best practice - near-optimal; residual gaps |
| `_docs/2026-12-19_FP_HANDS_VIEWMODEL.md` | **First-person hands reference** - gloves-alone-is-Rayman verdict; forearm+hand minimum, rigid two-segment armored arm beats skinning for hard-surface art; shipped-three.js precedents (Saltline lofted-ring procedural hands + 9-spring sway, CoD layered pose stack + grip IK, 3d-fps authored-clip FP_FRAMING.md); options ladder rung 0-4, dagger spike plan, mount-convention-once rule, agentic MCP scene-inspection tooling for live pose tuning |
| `_docs/2026-12-19_WATER_COMBAT.md` | **Water dome combat rules** - flat-shock blasts inside the dome (UNDE(../2026-12-19_TRIBES_TERRAIN_REFERENCE.md) physics simplified to membership), kinetic x0.5 tax on submerged victims, lightning beams terminate at the surface and electrify the whole volume (x3 payout, damage budget math, trap-not-shield identity); seams server+client, buzz VF(../2026-12-19_TRIBES_TERRAIN_REFERENCE.md) recipe (two-layer LG-style arcs), tuning knobs, deferred submersion gradient |
| `_docs/2026-12-16_UPSCALE_LADDER.md` | **Upscale ladder reference** - cheap-GPU+neat research: MSAA-then-upscale (Epic mobile recipe) blocked on the black-speckle defect + NaN-poisoning theory/hunt plan, TAAU endgame (three TAAUNode ref), xBRZ GPL poison, FSR1 experiment verdict negative; decision state pending |
| `_docs/2026-12-16_SWAP_CADENCE.md` | **Per-weapon fire cadence + backpack reload investigation** - fireTimer is the one global lock, server cadence/ammo already per-weapon; fire-swap-fire is self-limiting; lineage table mined from installs (T1 instant/free, T2+Legions swap-hard-blocked, T:A 0.85s/0.35s-perked and combo-was-meta - nobody used a global cooldown, today's design is the accident); backpack reload cheap-no-wire vs hold-state-rate parity crux; T:A-model recommendation, decision pending |
| `_docs/2026-12-17_PLASMA_LORE.md` | **Plasma weapon lore canon** - bolt = two-phase munition (hot core + sacrificial magnetic-plasma shell); ablation justifies falloff/tracer glow/range role, microsecond membrane collapse justifies lump damage + splash; mesh part-by-part canon (cage/prongs/hex collar cassettes/capacitor cell); failure+maintenance flavor; one budgeted miracle rule |
| `_docs/2026-12-18_TIPPED_ARROWS.md` | **Tipped arrows feature arc** - impact nade rides the longbow: variant-stamp architecture (no substitution), flat+60 direct / flat blast math, teraflint mesh canon, stick-slip draw sound, impact blast recipe + ring honesty model, and the full forensic chain (wid/weaponType namespace, plant lanes, presentation drift, the chamber oscillation latch, the paint-prediction fold) |
| `_docs/2026-12-16_SHOVE_CREDIT.md` | **Shove credit design** - crater kills credit nobody today; research verdict settled (Quake never, UT99 mutator -> UT2004 native, Overwatch standard, Tribes kickBack designed for it); proposed: last-impulse-author within ~2.5s window, [Cratered] tag stays, no wire change; plumbing path verified (RoomMoveSim.applyImpulse + onLanding); user approval pending |
| `_docs/2026-12-16_GRAPHICS_REFERENCE.md` | **Graphics reference dig** - Swarmlake school (treatment over geometry: palette/grade/bloom/fog ingredients + web-native examples), Tribes 1.50 ModernClient deep dive (Jobo/Kingdom of Kronos; 1998 composite-texture terrain baseline vs native GLSL raytracer, DeepBump normal packs, fog-as-atmosphere, planar water, GPU weather), T2 overhaul landscape (shallower: TribesNE(../2026-12-19_TRIBES_TERRAIN_REFERENCE.md)T QoL + hybrid terrain, ReShade, HD packs), Anabatic translation table cheapest-first - lighting coherence is the whole game, zero new geometry; + procedural skybox dig (Preetham grade wrapper, FBM cirrus, coherence-by-construction recipe) and the dusk-frame analysis of where Anabatic actually stands: fog agreement done, missing clouds/sun-with-opinion/matte terrain/value range |
| `_docs/2026-12-16_PROCEDURAL_SKY.md` | **Procedural sky pipeline decision dig** - sun-comfort constraints (golden hour is a palette not a position, T:A was harsh stock and comp configs killed it), authored/AI/procedural options landscape (Asset Store redistribution catch, sdxl-360/SpheRoPE/Text2Light free-agentic survey vs 8GB VRAM), Nubis technique stack (Perlin-Worley, layer cake, phase+powder+multi-scatter), headless-harness-as-bake-farm, runtime hybrid (live scattering gradient + baked cloud shells + grade wrapper + coherence wiring), spike plan |
| `_docs/2026-12-18_SKY_BAKE_PLAN.md` | **Sky bake plan** - live raymarch verdict: does not ship (HZD's naive 20ms version is what we built; production needs quarter-res + temporal + LUTs we don't have); pivot: vol shader becomes offline bake source, runtime = texture fetch + live sun composite + live gradient for the fog seam; SkySwitcher/menu picker already committed as the audition path; baker = existing skyvol.html + headless GPU harness, no new infra; open questions: resolution/memory budget, alpha-composite vs full bake, grain convergence |
| `_docs/2026-10-28_CLASS_ASSET_DUPLICATION.md` | Live class GLBs embed duplicate 32-clip sets (~722 KB redundant); shared-pack option and prerequisites |
| `_docs/2026-11-07_CLIP_STRIP_MIGRATION.md` | **Post-strip clip wiring** - where each rig's clips come from now (scout pack / kevdev / UAL maps), polyart re-sourced, and the unclosed gap: scifisoldier/vexa/polyart have no non-loco bone map |
| `_docs/2026-10-28_LAG_COMP_WYSIWYG.md` | Lag-comp reference: industry practices, our rewind pipeline, ghostsoak numbers, remaining accuracy work |
| `_docs/2026-12-17_WYSIWYG_CONVERGENCE.md` | **Closing the client-server hit discrepancy** - paint<=>pay invariant formalized; five mismatch classes (extrapolation fiction, epoch estimation, smoothing transient, report freshness vs flight time, splash asymmetry) with dump evidence; options ranked: per-shot flight-long reports now, shared deterministic victim render model as the upheaval, ballistic airborne convergence folded in; rewind-cap rejected as spec violation |
| `_docs/2026-10-28_NDC_PROJECTION.md` | Overscan-canvas NDC mapping - why head markers drifted, the ndcScreen contract, what to reuse |
| `_docs/2026-10-23_SERVER_HOTPATH_AUDIT.md` | **Server hot-path footgun audit** - projStep/link allocations, remaining dhypot3 swaps, per-tick grid rebuild, roster builders; ordered by payoff/risk |
| `_docs/2026-10-23_DUEL_CAPACITY.md` | **1v1 capacity report** - measured: duel rooms cost 1.5× more per client than 32-seat rooms (175 vs 266 CCU/core); profile attribution, cost model, L1-L8 levers, industry patterns |
| `_docs/2026-10-28_SERVER_PERF_RESEARCH.md` | **Server perf research** - what's actually left after cpuprof attribution: GC-controller 16ms bug ≈ tickMsMax spikes (Bun upgrade lever), validated architecture, ranked remaining wins |
| `_docs/2026-12-08_CPU_FRAME_REWORK.md` | **CPU frame rework** - gpuperf proven a pipeline-bubble instrument (empty scene still reads 4ms); GPU innocent (all scene content 0.2ms), frame is CPU-bound; phase plan: __cpuFrame attribution, draw-call census, matrix discipline |
| `_docs/2026-12-08_GHOST_SEESAW_PHANTOM_HITS.md` | **Ghost seesaw / phantom hits investigation** - adj ghost teleports 3-7m on sim flips (the phantom factory, hit-pipeline core); lagWindowMs 30-80ms over-aging skew = along-track traj divergence root; sized fix order: measure skew, unify ghost reference, THEN retune hitMax |
| `_docs/2026-12-09_PHANTOM_MACHINE_CONVICTED.md` | **Phantom machine convicted end-to-end** - strict sweep pays honestly in the server frame; the one disease is birth over-aging (+40-60ms on short flights) via the fireAt clock chain; slack lanes exonerated by srvlanes counts; death-before-contact measured (painted 1.7m vs nopaint 7.4m); open: birthAge decomposition experiment, echo-adoption design |
| `_docs/2026-12-11_JANK_HUNT.md` | **Client jank hunt** - debugPins 3.5GB/30s upload whale killed (-84% bufferSubData), respawn material leak, compile-storm killers (straggler precompile + composer pass coverage); ranked remainder: unattributed 200ms non-render spikes, terrain self-query 70%, vfx architectural cost |
| `_docs/2026-12-13_SESSION_CONTINUITY.md` | **Session continuity (C7) - the reconnect cure** - gameState-as-reconcile vs world-replacement; roomEpoch identity, seat reclaim proof, lane convergence, R0-R4 pilot sequence with verdicts |
| `_docs/2026-12-15_LONGBOW_SPEC.md` | **Longbow spec** - medium-tier powered war bow: hold-to-draw inversion, server-measured charge scales speed 60-160 + damage 25-110 over 0.7s, kinetic kill no blast, light-hunter breakpoints, pose-as-state viewmodel, bot draw operation |
| `_docs/2026-12-16_MELEE_FLAVORS_SPEC.md` | **Melee flavors spec** - variety picker as feel-not-power wish fulfillment (Borderlands proof: even non-equipment melee generates the wish), flavor picker not equipment competition, rides gear banking b1a091ffb, five launch flavors incl. momentum-blade exotic, chassis cost already paid, knife pilot |
| `_docs/2026-12-18_CLOAK_SYSTEM.md` | **Cloak/stealth system end-to-end** - wire suppression architecture (per-recipient, real not cosmetic), fire-reveal contract (2s, one predicate everywhere incl. the shooter's own gun telltale), sensor hierarchy, automated weapons blind since 2026-12-18 (mines stay dumb), class-scaled energy economy, visual system (depth twin + polygonOffset + frame-ordering traps documented), victim-honesty checklist state, rejected techniques |
| `_docs/2026-12-19_MOTION_SENSOR_IFF.md` | Motion sensor detects moving hostiles through walls and cloak, shares private server-authorized IFF contacts with the owning team, and uses contact positions for cloaked-target markers without uncloaking or notifying them |
| `_docs/2026-12-19_TIPPED_ARROW_MISSING_BLAST.md` | Tipped-arrow hits paying damage with no explosion - chamber/loose reliable-vs-volatile lane race traced end to end, 150ms client settle gate shipped, claim-carried `loaded` proper fix appraised |
| `_docs/2026-12-19_SKILL_FX_REMOTE_TELLS.md` | Remote skill tells wire appraisal - emit-on-accept `playerSkill` broadcast design (forgery-safe, covers bots), sprint needs zero wire work via `wireMoveSprint`, reduced remote FX kit recommended |
| `_docs/2026-12-19_SKILL_SLOT_GAP_ANALYSIS.md` | Skill-slot gap audit - belt economy already sells all ordnance (Hook/Javelin/EMP), only scan pulse / team aura / cheat-death add uncovered verbs; verdict: roster stays at nine unless recon starves for active intel |
| `_docs/2026-12-20_CHAIN_TENSION_DUMP.md` | Chain hold-to-charge tension dump - parked OP idea: held throw button reels to max tautness then ski/jet discharges stored energy; documented with OP analysis + cheaper capped variants, NOT to be built without a balance pass |
| `_docs/2026-12-20_SESSION_SWEEP.md` | Commit 03905e89 per-cluster writeup - Chain weapon end-to-end (ropePull QuakeC port, walk-pay bungee, X-grapnel head), edgeFeel vignette channel, skill FX overhaul, deployable intel/cause/ack fixes, chamber-settle gate, terrain/renderer changes, wyrd map bake tooling, honest gaps |
| `_docs/2026-12-19_ROPE_SWING_PHYSICS_SURVEY.md` | Rope/grapple physics survey for Chain - QuakeC hook.qc, T:V grapple, Apex winch, PBD/XPBD literature; our soft-spring port vs recommended radial velocity projection (zero constants, exact pendulum); decision pending |
| `_docs/2026-12-17_UNIVERSAL_ACCESS_COST_SCALING.md` | **Edification directive** - 1 Cor 10:23 as balance architecture: all things lawful, profitability + victim-side edification as the two-part test; cost-gates replace class-gates (identity from efficiency not permission); pilot universal cloaking with frame-scaled energy drain x1/x2/x4 vs x1.5/x2 (the multiplier debate is the edification question in disguise); victim-honesty requirements + adoption rule for future systems |
| `_docs/2026-10-18_ADDING_MODES_AND_PICKUPS.md` | Blast surface for new modes/pickups |
|| `_docs/2026-10-29_JOIN_LATENCY_AUTOPSY.md` | **Join latency autopsy** - /metrics.joinMs phases + introDrain prove the herd's multi-second first-gameState tail is WAN delivery, not compute (work ~0.4ms, ELD healthy while drain hit 245s); herd single-link artifact boundary documented |
| `_docs/2026-10-29_WEAPON_ARCHITECTURE.md` | **Weapon system state** - layer map (wire law → derived sets → authority → prediction → presentation), both ammo economies, the hardcoded-wid bug the audit caught, ranked remaining seams, add-a-weapon checklist |
| `_docs/2026-10-30_WEAPON_REGISTRATION_PLAN.md` | **Weapon registration consolidation plan** - the 14-file blast radius of a new weapon, the marker-field/derived-set fix (beltThrow precedent, generalized), config factories, sfxKey/vm families, migration order, risks |
| `_docs/2026-10-30_BOT_MULTITASK_PLAN.md` | **Bot multitask plan** - hunt-target audit (one `st.hunt` drives aim+feet) and the eyes/feet/hands lane split: objective beacon, corridor loot, attention budget, build order |
| `_docs/2026-10-30_SCATTER_AUDIT.md` | **Whole-repo scatter audit** - every per-kind registration domain ranked by files-per-new-member: species ~10 and deployables ~11 are the worst; bot aim tables silently degrade; perks/maps/keybinds are the model domains |
| `_docs/2026-10-29_E(../2026-12-19_TRIBES_TERRAIN_REFERENCE.md)PLOSION_VF(../2026-12-19_TRIBES_TERRAIN_REFERENCE.md)_BIBLE.md` | **Blast VF(../2026-12-19_TRIBES_TERRAIN_REFERENCE.md) reference** - variant architecture, per-weapon recipes, AOE-accuracy rules, layer-timing beats, shellburst (black-powder) recipe, tuning knobs, sources |
| `_docs/2026-10-29_RENDER_ORDER.md` | **Render-order reference** - three.js opaque/transparent pass mechanics, the tier table (-100 sky → 9999 debug), the depthWrite/depthTest rules, terrain's transparent-pseudo-opaque special case, sim-vs-render gap trap |
| `_docs/2026-10-29_PHONE_PROFILING.md` | **Real-device phone profiling** - adb reverse + CDP attach pipeline, profiler/debug scripts, every setup gotcha (intent-URL escapes, 9222 clash, rAF death on nav, screen-off suspension), and the canvas-oversize black-screen bug it found |
| `_docs/2026-10-29_MOBILE_PERF_BUDGET.md` | **Mobile perf budget** - K70 measured (~16fps, 502 calls, 429k tris) vs published targets (Arm/PlayCanvas/DevForge): 3 - 5× over on draw calls, ~1.5× on tris; ranked next steps |
| `_docs/2026-10-26_TTS_DTS_REFERENCE.md` | **TTS/DTS reference** - cold-boot time-to-shoot and data-to-shoot profile, phase breakdown, prediction table, improvement levers |
| `_docs/2026-10-30_NATIVE_ACCEL.md` | **Native acceleration analysis** - wasm/bun:ffi candidates ranked (VF(../2026-12-19_TRIBES_TERRAIN_REFERENCE.md) pools, sweeps, wire encode, moveSim batch); boundary-cost + shared-memory rules; why worker offload and threads beat the port |
| `_docs/2026-10-31_CAPACITY_KNEE.md` | **Capacity knee ~350-370 seats/process** - 368-seat profload: fanout is O(N²) in CPU (dSq per seat×record), intro seats bypass the record cap; spatial-index fix order for thousands-per-box; FPS_MA(../2026-12-19_TRIBES_TERRAIN_REFERENCE.md)_PLAYERS/GLOBAL gotcha for fill runs |
| `_docs/2026-10-31_NETCODE_EFFICIENCY_PLAYBOOK.md` | **Netcode efficiency playbook** - prior-art survey (Tribes/Torque ghosts, Halo Reach priority-fill, Fortnite Replication Graph, Apex tickrate math, PlanetSide 2 culling, Gaffer compression) → parity table vs our stack + ranked P0-P4 plan: spatial index (O(N²) kill), priority fill, intro caps, per-conn budget, zoning; what NOT to copy |
| `_docs/2026-10-31_OCI_CAPACITY_INVESTIGATION.md` | **OCI capacity: Caddy TLS is the box's top process** - production herd + threadCpu + box-top attribution: at ~340/worker the main thread is only ~50% busy (not JS, not GC); box demand ~4.1 cores vs ~3.4 usable (Caddy TLS ~0.9, kernel+softirq ~1.3, steal 14.5% free-tier tax); max CCU ~1000 today, Bun-native TLS path est. ~1.3-1.5k; local dense-room netcode work + honest ~5-11% results |
| `_docs/2026-11-01_MP4_RECORDING_SOTA.md` | **MP4 capture vs browser SOTA** - VideoRecorder audit vs WebCodecs best-practice: measured ~0 frame cost (pump 0.13ms + blit 0.05ms, `_tools/e2e/_vidprof.ts`), AV1/L1T3 landed; mediabunny + encoder-worker both tried and reverted with evidence (worker-side encode stalls on canvas-transferred VideoFrames) |
| `_docs/2026-11-01_PATH_FREE_BOT_DRIVING.md` | **Path-free bot drivers vs MPC** - the stuck-on-track freeze class + 5 ranked alternatives (greedy short-horizon rollout over the shared moveSim, context steering, speed-weighted flow fields, pursuit pointing, policy distillation); recommended architecture + flag-room pilot plan |
| `_docs/2026-11-01_BOT_DRIVE_BENCH.md` | **Bot drive speed-vs-cost bench** - measured armed avg/vmax (greedy 41.6 - 68.4 vs MPC 36.7 - 41.0 m/s, peaks CTF `_greedyab.ts`), per-tick costs (greedy 0.27ms decide+12µs apply ≈25× cheaper than MPC's ~22ms/solve ×101/120s), freeze-class + horizon tradeoffs, hybrid deep-solve recommendation |
| `_docs/2026-11-01_COMMIT_SCOPE_GATE.md` | **pre-commit scope gate reference** - >12 files across >4 areas trips a forced-read: humans get y/N via /dev/tty, agents get exit-1 + decision menu (split / FPS_SCOPE_OK=1 scoped escape / --no-verify); awk area bucketing, gotchas (sed \1 loss, test-the-gate-not-just-lint) + commit-hygiene rules |
| `_docs/2026-11-02_AMMO_POOL_PILOT.md` | **Per-weapon ammo pool pilot** (PlasmaGun): clip+regen mechanic (20 rounds, 0.2s/round paused while firing, dry trickle at half cadence), rejected alternatives on record, implementation map (shared pool → server gate → yourAmmo echo → HUD), clock-domain edge, tuning knobs |
| `_docs/2026-11-03_SPREAD_AUTHORITY.md` | **Server-authoritative spread** (chaingun bloom + sprinkler base cone): per-player `bloomSeq` counter seed (why `idSeed(shotId)` was the CSGO nospread hole), shared `jitter01`/`coneDir`/`bloomRadius` math, implementation map server→client→HUD arms, audit vs published best practice, rejected-intent drift residual |
| `_docs/2026-11-04_ANNOUNCER_CALLOUTS.md` | **Announcer callout density** - classics survey (Q3 ~8 → UT2004 40+) + our 40-chord generated inventory; recommended ~10 regular + 3 apex set, playback gating rules (serial, priority preempt, per-clip cooldown), generator licensing recap |
| `_docs/2026-10-18_CTF_BOT_BRAIN_PUG_AUDIT.md` | CTF bot brain vs PUG guide audit |
| `_docs/2026-10-18_NETCODE_OVERHAUL.md` | Netcode overhaul (2026-10-18) |
| `_docs/2026-10-21_NETCODE_GAP.md` | Netcode gap analysis vs production shooters |
| `_docs/2026-10-26_TRANSPORT_TIERS.md` | **Transport ladder reference** - WS+WT; why RTC left the auto ladder, what still uses it (pinned/netbots, p2p hosting), Firefox caveat |
| `_docs/2026-11-12_REJOIN_REPLAY.md` | **Rejoin replay audit vs SOTA** - journal-for-truth vs resnapshot; per-type truth/presentation table (playerKilled is the only load-bearing replay), cosmetic-TTL fix, roster-reseed path to cosmetic-only replay |
| `_docs/2026-10-26_NATIVE_UDP_LANE.md` | **Native shell + raw-UDP lane** - Electrobun spike verified (ws→UDP relay), composite adopt-don't-race tier design, server UDP scope, prior art (NexQuake/(../2026-12-19_TRIBES_TERRAIN_REFERENCE.md)epsa), LOC estimate |
| `_docs/2026-10-26_NATIVE_SHELL_CAPABILITIES.md` | **Native shell capability inventory** - what the webview wrapper buys beyond fullscreen+UDP: exclusive/GPU control, disk replays, presence/deep-links, PTT, telemetry, attestation; trap cards flagged |
| `_docs/2026-10-26_DESKTOP_ENGINE_STACK.md` | **Pure-desktop engine stack reference** - thin custom verdict: what already ports (MoveSim, shared sims, netcode, instancing), renderer picks (bgfx/wgpu/sokol), Jolt/Rapier physics floor, the "still reasonable" boundary that flips it to Unreal |
| `_docs/2026-10-27_PER_FRAME_INPUT.md` | **Per-frame input streaming for anti-cheat** - bandwidth math (+90% volatile up, still trivial), real costs (server CPU ×7 on hot path, variable cadence), bounded AC value; verdict: journal-on-demand audit beats always-on |
| `_docs/2026-10-25_PROJECTILE_PREDICTION_NETCODE.md` | Projectile prediction research + implementation - fake+real shell model, claim-carried spawn state (pos/dir/vel/fireAt), velocity-scaled reanchor blend, MaxPredictionPing gap |
| `_docs/2026-11-25_VO(../2026-12-19_TRIBES_TERRAIN_REFERENCE.md)EL_MECHANICS_PLAN.md` | **Voxel mechanics integration plan + worth-it verdict** - movement already abstracts ground via GroundSampler/maxTop; static voxels need zero netcode (deterministic SDF); 2-3 weeks full cost; Phase-0 ski probe is the cheap fork |

| `_docs/2026-11-25_VO(../2026-12-19_TRIBES_TERRAIN_REFERENCE.md)EL_TERRAIN_PROTOTYPE.md` | **Voxel terrain maplab prototype - live, visual-only** - surface-nets mesher + heightfield-as-SDF + carved cave/arch/floaters; verified 0.8s full-map rebuild; generation research: isosurface-intersection caves + noise-modulated density are the deterministic-fit techniques |

| `_docs/2026-11-25_BOUNCE_KEYFRAME_SYNC.md` | **Bounce keyframe sync - implemented + verified** - JP's keyframe-at-bounce architecture kills the 27-127m blast-divergence class (live: shell-traj p95 3.1m); first-bounce snaps 3-6m remain (bit-exact spawn sync parked) |
| `_docs/2026-11-25_DEATH_RACE_FI(../2026-12-19_TRIBES_TERRAIN_REFERENCE.md)` (no doc, commits `3008d168`+`095afcb7`) | Pre-death trigger pulls rule in (diedAt vs fireAt, Tribes in-flight); class-join race closed (joinMsg pre-playerCtor settings fallback) - probe-verified smells from the prod botbrain round |
| `_docs/2026-10-22_GRIND_LEADERBOARD.md` | Grind leaderboard design |
| `_docs/2026-10-22_SPECTATE_RELAY.md` | Spectator relay / OBS-server reference |
| `_docs/2026-10-22_REPLAY_DEMO_SYSTEMS.md` | Replay/demo systems across shipped games - Tribes .rec, TrueView, MVD, input replay; two-truth problem |
| `_docs/2026-10-22_DEMO_SOTA_COMPARISON.md` | SOTA replay systems (Dota2, SC2 takeover, Trackmania anticheat, QTV) vs .demo - capability matrix + pilots |
| `_docs/2026-10-23_OFFLINE_DESKTOP_RENDERER.md` | **Desktop demo→MP4 renderer design** - headless-Chrome CLI tier (mostly built), ffmpeg-pipe upgrade, Electron tier; packaging plan + gotchas |
| `_docs/2026-10-27_CLIP_TRUTH_VS_BEAUTY.md` | **Client vs server clip capture** - Cool Shots are prettier client-side but record player beliefs, not truth; CS:GO POV/GOTV split, OW killcam paradox, hybrid input+snapshot standard |
| `_docs/2026-10-27_WAN_EDGE_FORENSICS.md` | **WAN edge forensics** - 3-gate firewall (NSG→firewalld→socket), the silent-WT-death bug (advertise-port vs client's 443-guard), bare-restart env drop, ISP arbitrary-UDP egress filtering + test matrix, remote netbot battery |
| `_docs/2026-10-27_WAN_STRESS_240.md` | **WAN stress report** - 240 bots × 10 rooms on live OCI, join-pacing under the flood guard, measured CPU/RSS/NIC/socket shape, findings (join-burst > combat, HTTP keepalive lane doubles fds, ~2.4MB/conn) |
| `_docs/2026-10-27_NUCLEUS_NETCODE_REFERENCE.md` | **Nucleus (Fish-Net successor) feature-set reference** - full doc-tree dig: interest/Spawn-vs-Stop, spawn pacing, reconcile+replay, lag-comp view clamp, trust model, Pro/Free split; feature map vs ours + 6 ranked stealable ideas |
| `_docs/2026-10-28_BOOT_WATERFALL.md` | **TTS decode via permanent mark chain** - GLB rigParse ~1.7s is the connect starver (not worker boot or compile), wt cold-dial 2.5-3.2s vs 3s cap bug fixed, bin-drain starvation model, lever ranking |
| `_docs/2026-10-28_DEMO_VALIDATION.md` | **Demo validation oracle** - dual-capture demodiff end-to-end: binary-lane server recording, per-event hit/kill pairing, provable-delivery gating (cliStart/cliEnd/KILL-lane), the 6 real bugs it caught, run commands |
| `_docs/2026-10-28_CHEAT_SURFACE.md` | **Cheat surface audit** - netbot-grade fake clients: what authority blocks (fabricated damage/teleports), what works today (aimbots, distance-only ESP, sub-tolerance wiggle), effort table, the hardening ladder (occlusion culling, aim-anomaly, attestation limits) |
| `_docs/2026-10-27_DEMO_HMAP_DELTA.md` | **Demo heightmap greedy-delta design** - coarse u8 grid + sparse worst-error correction list (Garland-Heckbert without the TIN); preserves peaks exactly, rides inside HMAP |
| `_docs/2026-10-23_SKI_FLAT_OVERSPEED.md` | Ski flat-ground overspeed audit - measured per-class, uncapped accel + unscaled gate root cause, fix sketch |
| `_docs/2026-10-23_LOCAL_SHELL_SPAWN.md` | Local projectile spawn epochs - rewind-mirror tried & reverted (ping-dependent spawn feel); server-claims-muzzle is the correct fix if trajDiv regresses |
| `_docs/2026-10-23_REMOTE_THREE_TRUTHS.md` | Remote pos/ghost/wire-head trio - measured relationships, sim viewLagMs defect + p90 jitter estimator fixes; `_posdump.ts` probe |
| `_docs/2026-10-23_HUMANOID_GENERATION.md` | Agentic humanoid generation survey - primitive-plate generators, Blender-agent loops, parametric bodies (MPFB/SMPL), Dust3D implicit graph, AI text-to-3D, auto-riggers (Pinocchio→Make-It-Animatable); ranked for our rig/style |
| `_docs/2026-10-24_CCU_RESOURCE_BREAKDOWN.md` | Single-process CCU soak ladder (32→1024) + full resource breakdown: CPU, tick, memory, ingress/egress, event-loop delay; egress is the binding constraint |
| `_docs/2026-10-24_MINIMIZING_PER_ROOM_OVERHEAD.md` | Per-room overhead minimization for many small matches: multi-match rooms, sim gating, flattened tick path, hibernation, sharding; ordered by impact |
| `_docs/2026-10-24_GUNMETAL_BODY_BAKE.md` | Weapon wear/grime bake on body rigs - the cm-scale hang, uObjScale fix, clone re-arm, and per-asset tuning knobs |
| `_docs/2026-10-24_MECH_SILHOUETTE_TECHNIQUES.md` | Power-armor silhouette grammar for class-rig builders - construction philosophies, armor hierarchy, landmarks, and the variant row |
| `_docs/2026-10-25_MEDIUM_LINEUP_PROPOSAL.md` | Medium-class lineup proposal - rig constraints (82-bone cm-scale skeleton, joint map), four archetypes, build plan. Proposal only |
| `_docs/2026-10-25_IDLE_SLOPE_CREEP.md` | Idle-on-slope downhill creep - traction ran before gravity each step, one residue escaped; idle-only anticipate-gravity fix + non-regression surface |
| `_docs/2026-10-25_TICKRATE_REFERENCE.md` | Measured server tickrates (CS 64, Apex 20 official, Fortnite 30, BF5 60), why powers of two, Battle(non)sense story, KRIBES 60sim/20broadcast positioning |
| `_docs/2026-10-25_MOUSE_SENS.md` | cm/360 survey - Krunker 8.3 default, AAA defaults 10-21cm, pro medians 30-60cm; why we moved 1.0→0.8 (~12.5cm casual default) |
| `_docs/2026-10-25_PREMIUM_TICKRATE.md` | Monetization concept - $10 sub sponsors a 64/128Hz room; per-player/presence models rejected (p2w, AFK-mule); Hetzner cost math €0-27/room; CPU is the real constraint |
| `_docs/2026-10-25_PHANTOM_MOUSE_DELTA.md` | Chromium pointer-lock delta spikes - why magnitude clamps fail at high DPI, the layered fix (unadjustedMovement + neighbor isolation), edge cases |
| `_docs/2026-10-25_WIREIN_QOS.md` | Frozen-bots join bug - early queue's shared 512 cap dropped must-deliver init edges; per-lane QoS fix (JSON never drops, binary capped) |
| `_docs/2026-10-25_HMR_VS_BUILD.md` | Why build+preview beats HMR for a WebGL game - state can't swap, 0.6s rolldown builds, community consensus (Babylon/Parcel/Remix) |
| `_docs/2026-10-24_CHARACTER_TECHNIQUES_DEEP.md` | Round 2 - PS1/Quake-era tricks + 2025 agentic-3D pipelines, mapped to which techniques our builders already use and what's worth adding |
| `_docs/2026-10-24_PROFILING_HOTSPOTS.md` | 512-player soak CPU profile: phase + function hotspots; send/fanout/encoding dominate; prioritized optimization roadmap |
| `_docs/2026-10-24_CLASS_WEAPON_LOCKS.md` | Class-lock design: the caliber ladder (light=precision, medium=mid ordnance, heavy=siege), per-weapon rationale/pros/cons, exact-class vs floor lock choice |
| `_docs/2026-10-24_UNIVERSAL_WEAPONS.md` | Universal arsenal rundown - every non-class-locked weapon verified against weaponRows: signature trio, sidearm floor, belt-pool throws, placement rules + watch conditions |
| `_docs/2026-12-16_MELEE_FLAVORS_SPEC.md` | **Melee variety spec** - flavor picker riding the shared swing chassis: kid-wish demand argument, knife/sword/maul/momentum-blade rows, cleave + killfeed open questions, cost model + pilot order |
| `_docs/2026-12-15_LONGBOW_SPEC.md` | **Longbow weapon spec** - hold-to-draw Hanzo-feel precision bow: 60->160 m/s draw scaling (bolt 120 hole in the ladder), no movement penalty by design (vision is the cost), powered-compound no-arms vm pose state machine, stick-in-player arrows, class placement open, implementation map + open questions |
| `_docs/2026-10-24_SKILLS_DEPLOYABLES.md` | Q-skill slot (8 skills), perks, and belt-priced deployables rundown - shared energy/belt economies, per-item pros/cons, watch list (turtle loops, cloak+satchel, niche overlaps) |
| `_docs/2026-10-24_DUEL_MODE_IDEAS.md` | Duel-mode design: held-token headhunt scoring tradeoffs + "Retribution" fuse (death-lights-a-comeback-fuse mechanic) |
| `_docs/2026-10-24_NETCODE_HEURISTIC_AUDIT.md` | Netcode heuristic audit - every guess/estimate needs a way to unbrick itself if it guessed wrong; per-mechanism fail-safety review |
| `_docs/2026-10-24_REMOTE_WARP_AUDIT.md` | Remote-player warp audit - where visible jumps originate (snapshot starvation, converge reseating) and the fix plan |
| `_docs/2026-10-24_SPRINKLER_CLASS_GATING.md` | Sprinkler stays universal, not light-only - gating rationale + the mobility-hose watch condition |
| `_docs/traps/2026-10-24_remote-interp-chases-fiction.md` | Trap: converge/DR steering chases the extrapolated (fictional) sample instead of server truth |
| `_docs/traps/2026-10-25_sweepStale-mass-reap-on-stall.md` | Trap: wall-clock staleness sweep mass-reaps live ribbons after a hidden-tab stall → zombie pushes + shared-slot trails |
| `_docs/traps/2026-10-31_audio-stop-pop.md` | Trap: bare `stop()` mid-waveform clicks - global 15ms fade patch in `audio.ts` beats patching every call site |
| `_docs/traps/2026-11-08_quat-runaway-aim-pitch.md` | Trap: non-unit bone quats run away exponentially on extreme aim pitch - procedural pose writes must normalize; repro via `_tools/_stretchprobe.ts` |
| `_docs/traps/2026-12-18_classic-mode-leak-frozen-pods.md` | Trap: persisted fps-mode=classic leaks into online sessions via module-const capture - one live getter owns the invariant (a room kills classic); count every sim gate in prod instead of deducing which fires |
| `_docs/traps/2026-11-14_mist-midray-camera-crawl.md` | Trap: camera-tracked mid-ray mist sample paints crawling "caustics" on terrain - sample fog modulation at the ray endpoint; bisect motion artifacts with `?x=off` gates, not screenshots |
| `_docs/traps/2026-11-15_bot-aim-parkinsons.md` | Trap: server bots render the OU aim-error wander in their facing (tr.aim = lag+err+lead) - offline bots hide error in shot rolls; fix = decouple look-point from fire dir, never smooth the wire yaw |
| `_docs/2026-11-15_PROJECTILE_SHADOWS.md` | **Projectile shadow analysis** - javelin reads blocky+detached because it's a real 0.13m/texel caster at 30Hz raster (1.5m lag at 60m/s); options A (sun-projected sliver blob, recommended) / B (bigger map, wrong direction) / C (none) |
| `_docs/2026-11-05_BOT_WEAPON_USE_AUDIT.md` | Bot weapon-use audit - full cycle-table sweep: 16 commits (body-bounce, bodyArmTime gate, far-slot GL/bolt, situational sidearms, hose/disc orbits, flak+splash serves), pinned-bench board, remaining balance items |
| `_docs/2026-11-09_UI_BENCHMARK_AUDIT.md` | **UI benchmark vs browser-FPS greats** (Krunker prime, Narrow One): bones vs skin verdict - we win layout contract/tokens/rebinds, lose type cohesion/icons/restraint/juice; 6-item steal list ordered by impact for the restyle pass |
| `_docs/2026-11-09_CHEAP_GF(../2026-12-19_TRIBES_TERRAIN_REFERENCE.md)_TECHNIQUES.md` | **Aesthetic-per-millisecond GF(../2026-12-19_TRIBES_TERRAIN_REFERENCE.md) survey** - post/material/lighting tricks ranked by cost for our fused-grade WebGL2 pipeline: vignette, rim light, ramp-toon, unlit gradient albedo, analytic occluder AO, cell-noise screen fx, channel packing; plus the SSAO/full-res-bloom/nested-pass traps to avoid |
| `_docs/2026-11-09_ALWAYS_ON_EVOLVING_BOTS.md` | **Always-on + evolving bots plan** - research survey (tiered-sim is the industry pattern; production evolution = stats→smooth→mutate, not RL), inventory of what exists (skill matrix, heroTick, adaptOnRespawn, econOf), 3-phase design: reduced-rate zero-audience standing-room tick → persisted per-callsign ledger (HA%/energy) → clamped mutation of baseAxes/baseMove |
| `_docs/2026-11-09_INDIE_FOOTGUNS.md` | **Indie footgun survey** - compelled-but-harmful features: mechanics-that-don't-multiply, cinematic post defaults (motion blur), options bloat, tutorial machinery, sunk-cost retention, wrong-layer fixes, core-engine conflicts, progression padding; our standing avoids + active watch-items |
| `_docs/2026-11-07_MOAT_AUDIT.md` | Bundle-exposure audit + hardening plan: P2P authority sealed, remaining inventory ranked, import-boundary ratchet + static dev-tool gating as next steps |
| `_docs/2026-11-07_MAPLAB_REGEN_PERF.md` | **maplab regen autopsy** - Alt+Q prof-ring added; 1.9s@449² is all gen.ts math (mesh/shader ~60ms). Python sidecar (`_tools/bench/gen_bench.py`): numba≈WASM≈2 - 8× only, `prange` 29× on synth; priorityFlood heap-encoding bug found; ranked fixes (separable glacier, cached drainage, worker pool, draft grid) |
| `_docs/2026-11-07_SESSION_LOG.md` | Session log: capper fix, foreign-WIP batches, LAN/P2P exclusion, moat ratchet, offline ctx fills - commits, verified state, open items, lessons |
| `_docs/2026-11-07_MAPSHOT_BLIND_SHOTS.md` | check.sh mapshot step runs without E2E_GPU - captured 4KB black JOINING screens while gate passed; GPU rerun renders fine but logs a persistent 123m SNAP-correction storm (staging warp vs authority shadow, journal=0); fix options + bisect note |
| `_docs/2026-11-04_LAUNCH_AUDIT.md` | Launch re-audit vs `2026-10-08_BETA_AUDIT.md` - most Oct-8 items landed; remaining: one legal item, infra provisioning, live-verification debt, thin moderation |
| `_docs/2026-11-08_TECH_DEBT_AUDIT.md` | Full-tree debt audit via repo tooling (knip etc.) - every number names its command; warnings are candidates, verify before deleting |
| `_docs/2026-11-22_TECH_DEBT_AUDIT.md` | **Whole-repo tech-debt audit** - verdict healthy/debt-concentrated: transport matrix (WS+WT+UDP+RTC) is the bug factory, monolith hot files, lint ratchet losing (+182/wk), dual bot armies, dead leaderboard signing, 8/IP join cap vs school NATs; ranked fixes + lean delta (~-3.5k lines) |
| `_docs/2026-11-01_20261101084019_UNWRAP.md` | UV-unwrap SOTA for bake maps - xatlas/xatlas-three, uvunwrap (Rust→wasm, texels-per-unit density), and the in-repo precedent: `vertexAO.ts` wear-mask atlas already does detached per-tri cells |
| `_docs/2026-11-08_AGENT_GATE_SOTA.md` | Agent-gate tooling survey - machine-readable verdicts (verdict.json + hint, strict exit codes), affected-test scoping, latency-layered gate stack vs our check.sh/pre-commit/sweep |
| `_docs/2026-11-08_WEAPON_MODEL_REVIEW.md` | All 27 weapon viewmodels ranked best→worst from gunsheet 4-up sheets - Revolver/Railgun/Chaingun top, Pistol/Mortar/Disc bottom; fast-disc groove+liner fixes, gunlab Implodisc filter, mkWeaponSel `.keys()` bug, rework shortlist |
| `_docs/2026-11-08_VIEWMODEL_AND_MARKER_FI(../2026-12-19_TRIBES_TERRAIN_REFERENCE.md)ES.md` | Session changelog for the viewmodel batch + runtime bugs - Blaster/Pistol reworks (pistol_v1 archived), 512² sheets + bounding-box cell fit, IFF marker flicker (duplicate headhuntBadges writer), frozen-corpse `process.env` crash in shared/botGoals |
| `_docs/2026-11-09_BUZZARD.md` | Buzzard port report - ambient decor made a server-owned fly-family creature: `creatures` pops, shared `stepFlyer` both ends, 6s shooter-grudge brain, `attachField` fix that un-dead creature spawns on terrain maps, stat-fidelity audit + gaps |
| `_docs/2026-11-11_VERIFICATION_AUDIT_TECHNIQUES.md` | SOTA verification-audit survey - mutation testing (blastForce pilot 46.3%), property-based testing (~50x mutants/test), differential replay client-vs-server, executable invariants, semantic-diff gates, protocol fuzzing; ranked adoption order for this repo |
| `_docs/2026-11-13_BLOOM_CONVERGE.md` | Bloom "spread then converge" artifact - client/server `bloomSeq` desync from reject gates made the reanchor blend visibly drag shells onto the aim line; per-claim `bloomTick` fix + the convergent-spread weapon idea it suggests |
| `_docs/2026-11-15_WIRE_FORMAT_REVIEW.md` | Wire-format review - ~85-95% of bytes already binary (estimate; worker socket defeated sniffing); protobuf would net ~5-15% mostly on the join burst, pro games hand-roll binary+delta on the tick lane; recommended: gzip gameState if joins hurt, MessagePack as drop-in |
| `_docs/2026-11-14_LOG_NOISE_AUDIT.md` | Full classification of a 2-human session's WARN flood - 0-byte demo orphans quarantined/deleted, join-gates warn needs explicit request, UDP EADDRINUSE bind retry; aoe-refuse env census + movement-cheat + gun-game rejects verified as working signal |
| `_docs/2026-11-16_HSTS_PRELOAD.md` | HSTS preload eval for anabatic.gg - benefit = one first-visit HTTP hop; cost = permanent all-subdomain HTTPS mandate (removal 6-12wks); regret corpus is always includeSubDomains hitting forgotten HTTP hosts; verdict: keep 1y header, skip preload |
| `_docs/2026-11-20_SEO_AUDIT.md` | SEO audit + plan for anabatic.gg - crawler sees only `<title>Anabatic</title>` + menu skeleton (no meta/OG/robots/sitemap/schema); plan: P0 static files (meta/OG/robots/sitemap/manifest/og.png), P1 crawl-visible copy block in index.html, P2 per-clip OG on /s/ links, P3 portal listings |
| `_docs/2026-11-20_SEO_COPY_DRAFT.md` | SEO copy deck awaiting JP approval - title options, meta description, OG/Twitter tags, VideoGame JSON-LD, webmanifest, crawl-visible body block, portal blurb+tags; zero-copy items (robots/sitemap/canonical/theme-color/preconnect/noindex) already staged in working tree |
| `_docs/2026-11-22_TECH_DEBT_AUDIT.md` | Whole-repo tech-debt audit - debt concentrated in the transport matrix (~60% of week-11-15..21 changelog = lane-semantics fixes), whale files sit where parity bugs live, 1152 oxlint warnings losing ratchet, two bot armies, half-alive leaderboard signing, 8/IP join cap; lean delta ~-3.5k lines (kill RTC/P2P + claimLedger + signing + strays) |
| `_docs/2026-11-23_TECH_DEBT_STATUS.md` | Freshness check on the 11-22 audit - still current; Room split landed (Room.ts 1933→1627L + 5 new room*/bot* files) and proven-IP join-cap fix already in the dirty batch; transport matrix + two bot armies + signing untouched |
| `_docs/2026-11-25_TECH_DEBT_STATUS.md` | Status report post-soak-round-4: dash sweep + bot-armies + join-cap + Room split + hitLedger probes CLOSED; open = transport-matrix decision, C5 client-mirror pilot, C7 hb-counter window, wtmin stray, leaderboard signing, lint ratchet, NEW join-during-restart gap |
| `_docs/2026-11-26_UDP_LANE_UNLOCK.md` | UDP volatile lane unlocked on the native shell - four independent fatal gaps (Chromium loopback block, stale Oct-29 dist from wrong build invocation, zombie relays exhausting the port scan, 0.0.0.0 relay bind), shim-stamp sessionStorage persistence, tcpdump-verified datagram flow both directions |
| `_docs/2026-12-05_GRAVITY_E(../2026-12-19_TRIBES_TERRAIN_REFERENCE.md)PERIMENT.md` | **Gravity knob report** - GRAVITY -28→-20 trial as one-line reversible tunable: height-preserving jump/jet derivations (the naive-ratio trap), both-gravities-green suite conversion, the wildlife pounce overshoot bug it exposed + lungeBrake fix, untunable costs (skiing -29%, +18% float), impulse rescale still open |
| `_docs/2026-12-06_WYSIWYG_LAYER1_STATE.md` | **WYSIWYG implementation state** - layer 1 ballistic-lead pilot landed same-day (velocity extrapolation, 80% trailing-only derate - a design delta vs the doc), layer 2 embryonic in the ghost-paint lane, layer 3 primitive; wiregap LEADING=0 verification harness, open questions ranked, prod aoe-refuse evidence |
| `_docs/2026-12-06_WYSIWYG_E(../2026-12-19_TRIBES_TERRAIN_REFERENCE.md)ECUTION_REPORT.md` | **WYSIWYG execution+verification report** - slew/bias-poison bug classes test-pinned (leadInvariant, biasStall suites), client live on prod, server timebase fix committed but undeployed (critical path), early prod evidence: aoe-refuse volume down, refusals now gM:0 ghost==live (genuine geometric misses, epoch correction holding) |
| `_docs/2026-12-07_ICON_3D_E(../2026-12-19_TRIBES_TERRAIN_REFERENCE.md)PLORATION.md` | **Icon 3D exploration report** - Blender MCP pipeline (community+official servers coexist 9876/9877), icon_master.blend artifact render v21 parked (OG 2D icon still wins at favicon sizes), inverted-normals/fresnel/studio-env findings, icon_diff.py harness |
| `_docs/2026-12-06_INVISIBLE_ENEMIES_INVESTIGATION.md` | Invisible-enemy-bots hunt (markers yes, mesh no, hittable) - six theories ruled out with probe measurements (culling spheres, bone divergence, atlas-black, corpse scale, death-state, networking), the visibility ownership map's three structural weaknesses (dropped writes during GLB load, finishModelLoad never reasserts visible, edge-triggered gates), visDigest capture instrument in Alt+Q, open with repro-dependent capture path |
| `_docs/2026-12-11_THREE_SLOT_KITS.md` | **3-slot weapon kits (was 4)** - KIT_SLOTS single truth, server fire-gate validation scoped to primaries (belt/sidearm/melee exempt, fail-open undeclared), join+kitUpdate wire contract, instant-apply announce coverage map, truncation migration + heavy default curation (mortar kept), revert path |
| `_docs/reports/2026-12-14_tribes-future-content.md` | **Tribes future-content menu** - genre systems analysis grounded in T1/T2 scripts and current Anabatic coverage; inventory station, tactical map, sensor/pack/vehicle/mode/base/PvE/meta candidates, anti-recommendations, recommended build order + coherent content packs |
| `_docs/reports/2026-12-14_adjacent-shooter-content.md` | **Adjacent-shooter future-content menu** - cross-genre scan (Quake/UT/Halo/Titanfall/Apex/TF2/Destiny/The Finals/movement indies/browser shooters) grounded against existing overlap; smart pings, overtime, public events, route ghosts, timed powerups, projectile combos, equipment pickups, anti-imports + merged sequencing |
| `_docs/reports/2026-12-14_shooter-second-wave-content.md` | **Second-wave shooter future-content menu** - horde/co-op/extraction/roguelite/stylish/tactical scan (Bulletstorm/L4D/DRG/Killing Floor/Doom/Serious Sam/Painkiller/Roboquest/Warframe/Hunt/Fortnite/Siege/Spellbreak/COD); adaptive director, skillshot taxonomy, audio ecology, mission contracts, siege geometry, anti-imports + merged sequencing |
| `_docs/reports/2026-12-14_shooter-third-wave-content.md` | **Third-wave shooter future-content menu** - movement-community/sport/MOBA-hybrid/objective-rotation/heist/systemic/military/asymmetric/territory/mech/survival/looter/social scan; validated routes, warzone rotation, visible bot command, sport ball, breach gates, heist branching, anti-imports + merged sequencing |
| `_docs/reports/2026-12-14_shooter-fourth-wave-content.md` | **Fourth-wave shooter future-content menu** - co-op PvE/asymmetric/tactical squad/systemic sandbox/large-scale/modern live-service scan; insertion choice, reinforcement budgets, fortress economy, command lens, dynamic war director, extraction lite, anti-imports + merged sequencing |
| `_docs/reports/2026-12-14_shooter-fifth-wave-content.md` | **Fifth-wave shooter future-content menu** - PvPvE race/base-war/Battlefield/co-op-scaling/creator/VR/stylish-shooter scan; banked pressure, base-war economy, frontline operations, fortification sockets, community theater, micro arenas, anti-imports + merged sequencing |
| `_docs/reports/2026-12-14_shooter-sixth-wave-content.md` | **Sixth-wave shooter future-content menu** - browser/mobile/Roblox, movement-shooter failures, compact time-attack, classic objectives, tactical AI squads, vehicle-power, sport-object, and extraction-oddity scan; control coaching, session bests, mastery trials, command lens, power routing, anti-imports + merged sequencing |
| `_docs/reports/2026-12-14_shooter-seventh-wave-content.md` | **Seventh-wave shooter future-content menu** - community server modes, objective anatomy, sport objects, Onslaught/PlanetSide front shape, infiltration/planning, crew dependency, modern extraction, live-service postmortems, 2025 releases, boomer/immersive indies; objective parts kit, plan ink, room cards, course club, JACK sport, anti-imports + merged sequencing |
| `_docs/reports/2026-12-14_shooter-eighth-wave-content.md` | **Eighth-wave shooter future-content menu** - arcade/shmup pressure, low-spec F2P ecosystems, Enemy Territory lineage, systemic outposts, Portal/physical craft, movement/mech oddities, Highguard/Den of Wolves raid lessons; pressure taxonomy, alarms, outposts, mastery chambers, raid pilot, anti-imports + merged sequencing |

## Agent memory (append-only, one line each)

- `.agents/memory/corrections.md` - "got this wrong → rule"
- `.agents/memory/decisions.md` - "chose (../2026-12-19_TRIBES_TERRAIN_REFERENCE.md) over Y because Z"

## Concepts (design philosophy - mostly stable)

`concepts/` - 17 files + `README.md`: `movement.md`, `skiing.md`, `bots.md`, `netcode.md`,
`demo-system.md`, `enemies.md`, `feel-vfx.md`, `footprint-conforming.md`,
`projectile-inheritance.md`, `proxy-hitbox.md`, `skills.md`,
`terrain-gen.md`, `turretter.md`, `ballistic-solver.md`, `killcam.md`,
`netcode-remote-render-truth.md`, `anim-rig-conventions.md`.
Mostly 2026-09-27 baseline; `terrain-gen.md` updated 2026-10-16;
`killcam.md`, `netcode-remote-render-truth.md`, `anim-rig-conventions.md`
added 2026-10-22; `netcode.md` rewritten 2026-10-31 (master reference:
tick pipeline, sub-tick claims, shadow sims, rewind, fanout, lanes).

## Traps (gotchas - read before touching the area)

`_docs/traps/` - 13 files: bloom black frames, T2 map porting, updateRanges
first-shot-only, bloom composite is raw, filter-repo eats worktree,
hip-yaw local-vs-world (rotated armature parents break local-quat facing
measures), remote-interp-chases-fiction (converge steering toward the
extrapolated sample = model sprints ahead of wire truth during starves),
quat-runaway-aim-pitch (non-unit bone quats self-amplify into 1e10m
skeleton stretch on near-vertical aim - normalize procedural quat writes).

## Workflows

`_docs/workflows/beta-launch.md`, `_docs/workflows/robustify-round.md`.

## Client design reports

`client/reports/` - 8 files: architecture-review, decoupled-sim-rate,
demo-anti-tampering-design, demo-system-robustness-plan, hybrid-demo-format-design,
lean-anti-tamper-validation, server-side-recording-efficiency. Plus
`client/src/demo/FORMAT.md` (the .demo file format).

## _docs/ research archive (point-in-time, NOT current)

`_docs/` holds ~200 top-level files. **Treat anything dated before the latest
session as historical research, not ground truth** - the living docs above
supersede them. Subdirectories:
- `_docs/GAMES/`, `_docs/OLD/`, `_docs/ROBUSTIFY/`, `_docs/UPHEAVAL/` - archived batches
- `_docs/reports/` - ~20 dated point-in-time reports (June - July: naia, demo
  system, backend evals, multiplayer reviews)
- `_docs/reference/` (incl. `tribesxt/`) - external reference material
- `_docs/2026-06-*.md` ... `2026-10-*.md` - dated research reports and session notes

Highlights still worth reading: `NETCODE_DEEP_DIVE_2..9`, `BOT_NAV_ORBITS`,
`BOT_EVOLUTION_RESEARCH`, `JET_ENERGY_ECONOMY`, `TERRAIN_COMPILE_STALL`,
`UNIFY_OFFLINE_NET`. The `SESSION_*.md` and `2026-06-*` files are the
most likely to be stale.

## Reference / external

- `_reference/tribes-physics`, `_docs/reference/tribesxt` - Tribes physics reference
- Tribes installs on disk (see AGENTS.md "Tribes reference installs")

## _tools/

`_tools/README.md` (pipeline vs scratch), `io_dif/README.md`,
`animpacks/README.md`. The rest of `_tools/` is scripts + scratch output
(mostly gitignored: `devin_scratch/`, `sweeps/out/`, `e2e/shots/`, etc.).

## _zzz/

Archived reference projects (babylon, rundot, sprunk, colyseus, fastapi) - 
not part of the game.

## Missing / known gaps

- **No master index existed before this file** - that's why it was added.
- `concepts/` and `client/reports/` have no "current vs superseded" markers.
- `docs/SESSION_2026-10-01.md` and `SESSION_2026-10-10.md` are stale
  session notes superseded by the living docs and changelog.
- `_docs/NOTES.md` and `_docs/TASKS.md` are loose scratchpads; prefer ROADMAP.md +
  `_docs/2026-10-15_CAPPER_STRIKE.md` for current state.

## Stale / superseded (review before relying)

- `docs/SESSION_2026-10-01.md`, `docs/SESSION_2026-10-10.md` - **archived** to
  `_docs/OLD/` (session notes superseded by ROADMAP + changelog +
  `_docs/2026-10-15_CAPPER_STRIKE.md`).
- `docs/BOT_AI_REFERENCE.md`, `docs/BOT_SOTA_PLAN.md` (2026-10-02) - 
  **archived** to `_docs/OLD/` (point-in-time bot plans).
- `concepts/` - design philosophy, mostly 2026-09-27 baseline; treat
  specifics as stale until re-verified. Now has a `README.md`.
- `client/reports/` - 8 design reports (Oct 16), point-in-time. Now has a
  `README.md`.
- `_docs/` dated research reports (`2026-06-*`, `2026-09-*`,
  `2026-10-0[1-9]`) are historical; prefer the `2026-10-1[5-9]` and
  `2026-10-2[0-2]` entries plus the living docs above.
- `_docs/GAMES/`, `_docs/OLD/`, `_docs/reference/`, `_docs/ROBUSTIFY/`,
  `_docs/UPHEAVAL/` - archived batches; read only for historical context.- [2026-12-08 WebGPU evaluation](2026-12-08_WEBGPU_EVALUATION.md) — async pipeline compilation kills the compile-hitch class structurally, but 23 GLSL shader files + 13 onBeforeCompile sites must be re-authored in TSL; pilot-first recommendation
- [2026-12-19 Tribes terrain reference](2026-12-19_TRIBES_TERRAIN_REFERENCE.md): how Tribes maps are built (route layout, speed sculpting, Terraformer stack, erosion last); the workflow Wyrd should follow
- `traps/2026-12-19_phantom-seat-targeting.md` - never-spawned seats are alive+static+invisible; sentryFoe needed the in-world gate (targetability must share renderability's epoch)
