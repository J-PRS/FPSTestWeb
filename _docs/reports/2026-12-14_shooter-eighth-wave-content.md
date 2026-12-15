# Eighth-wave shooter future-content dig - Anabatic

**Date:** 2026-12-14  
**Status:** research menu, not an implementation plan  
**Companion to:** `_docs/reports/2026-12-14_tribes-future-content.md`, `_docs/reports/2026-12-14_adjacent-shooter-content.md`, `_docs/reports/2026-12-14_shooter-second-wave-content.md`, `_docs/reports/2026-12-14_shooter-third-wave-content.md`, `_docs/reports/2026-12-14_shooter-fourth-wave-content.md`, `_docs/reports/2026-12-14_shooter-fifth-wave-content.md`, `_docs/reports/2026-12-14_shooter-sixth-wave-content.md`, and `_docs/reports/2026-12-14_shooter-seventh-wave-content.md`

This is the eighth pass over relevant shooters. It fills the remaining gaps left by the first seven waves: arcade light-gun and shmup pressure design, low-spec global free-to-play shooter ecosystems, deeper Enemy Territory lineage, systemic stealth/outpost shooters, physical and puzzle-shooter craft, movement/mech oddities, heist-shooter evolution, and the 2026 raid-shooter lesson of Highguard.

The question remains narrow: what can strengthen Anabatic's movement-first projectile combat, browser accessibility, low-population resilience, objective play, mastery culture, and clip generation without inflating server cost or adding permanent power?

## Fit constraints

1. **Movement multiplication.** It should create route, speed, positioning, or momentum decisions.
2. **Projectile readability.** Slow or visible projectiles are a feature. Hitscan twitch, autoaim, and instant deletion are not.
3. **Cold-start resilience.** It must work with one player, bots, or creatures.
4. **Cheap authority.** The server must own outcomes without continuously streaming expensive state.
5. **Browser-first access.** Fast guest entry, low-end performance, no install, and no manual-first onboarding are structural advantages.
6. **Clip generation.** It should produce moments worth auto-extracting, watching, or sharing.
7. **No power-grind trap.** Unlocks can shape a match or a room; they must not become permanent stat superiority.

Priority marks:

- **S** - strong fit, high interaction multiplier, plausible near-term pilot.
- **A** - valuable but dependent on a system decision or another feature.
- **B** - useful later, narrow, or best as a room/mode variant.
- **C** - risky, redundant, high-cost, or mostly anti-fit.

## Internal truth checked for this pass

This pass again corrected what is already present:

- `client/src/effects/projectileVisuals.ts` already treats projectile readability as presentation infrastructure: bright bodies, glow shells, ribbon trails, cone silhouettes, shared pools, instance tinting, and flash states. The eighth-wave lesson is therefore not "make projectiles visible." It is "author threat patterns, commit windows, and counterplay around that visibility."
- `shared/weaponRows.ts` already contains deliberate projectile-speed tradeoffs. The plasma gun is documented as a visible projectile players can dodge; the missile row was tuned upward because a 48 m/s shell was too easy to avoid. Dodgeability is already a balance axis.
- `shared/creatureTotem.ts` is a strong internal proof of pressure choreography: peak relocation, a 0.65 second charge telegraph, a committed line, a visible beam, and a live-position sidestep counter. It is the closest existing House of the Dead/bullet-hell pattern object.
- `shared/botEscape.ts` already gives bots a shell-dodge sense. Bots react to inbound shells with lateral hops. This means pressure readability is not only for humans; it can feed AI behavior too.
- `server_bun/src/serverSenses.ts` already contains legal-information bot senses: visible enemies, inbound shells, noises, hostile gear, damaged friendly gear, shared spot boards, routing memory, and objective context. A stealth/alarm layer can build on honest sensory state instead of magical AI knowledge.
- `client/src/game/intel.ts` already implements a server-owned contact feed: fresh contacts ride live bodies, remembered contacts ghost at last-known positions, and hacked clients only render what the server stamped. Blacklight-style information pulses should extend this authority model rather than add client-side wallhack logic.
- `shared/movement.ts` already prices cloak, shield, mend, sprint, and burst skills against the jet tank. Cloak drain scales with motion. This is exactly the kind of unified commitment economy that Strinova, Crysis, Jedi Knight, and Rage 2 all point toward.
- `client/src/entities/player/touchControls.ts` already provides narrow.one-style split-screen touch input: floating movement stick, drag look, tap fire, FIRE/JET/JMP buttons. Low-spec/mobile access is real but still shallow; the missing work is coaching, performance, session shape, and touch-appropriate objective presentation.
- `server_bun/src/leaderboard.ts` already verifies server-witnessed matches through signed receipts and challenge-bound solo seeds. Geometry Wars-style score modes can use this infrastructure rather than trusting client score claims.
- `client/src/ui/commandmap.ts` remains display-only. It hillshades terrain and stamps flags, nodes, players, spawns, and heading, but it does not author plans. Wave 7 already identified plan ink; Den of Wolves strengthens the case by moving approach decisions out of live debate.
- `server_bun/src/modeConquest.ts` and `shared/conquestSim.ts` already provide a real node lattice with world state, bot objectives, structures, spawn linkage, blast interaction, and reset hooks. Highguard should not be copied as a separate huge mode first; its raid beats should be tested as a bounded objective-chain layer over existing base/conquest machinery.
- `server_bun/src/roomStructures.ts` already merges authored structures, hullboxes, power-state shield panes, and module-owned solids into one collider/wire path. That is a good foundation for deterministic interaction sockets: alarms, gates, power lines, destructible covers, objective props.
- `shared/mapSpec.ts` already carries standing rooms, ambient bots, bot fill, authored deployables, structures, interiors, creatures, arena bounds, kill volumes, water, weather, terrain, and mode modifiers. A five-minute outpost contract does not need a new open world. It needs a mission shell over existing spec fields.
- There is still no alarm/reinforcement layer. Deployables can be damaged, repaired, powered, and destroyed, but there is no "enemy runs for the alarm" behavior, no reinforcement budget, and no bonus for disabling communications before violence.
- There is still no general pressure-pattern editor or vocabulary. Creature telegraphs exist individually, but there is no shared taxonomy for windup, commit, cancel window, weak point, projectile pattern, exposure beat, and recovery beat.
- There is no guided first-session chamber sequence using Portal-style checklisting: safe rule demonstration, controlled twist, then a live mixed trial. Current labs are powerful but developer-facing.
- There is no local power-cell decision object that can be spent as ammo, equipment power, objective fuel, or extraction juice. Metro's ammo-currency lesson is absent.
- There is no mounted/vehicle layer, and none should be added casually. Highguard's mounts are attractive traversal, but Anabatic already owns skiing; the useful import is raid-phase escalation geometry, not animal/vehicle simulation.
- There is still no true projectile interception/parry system. Wave 7 already recommended a projectile interaction lab. Jedi Knight force push and Doom: The Dark Ages strengthen the same conclusion: active defense should be directional, costly, and legible.
- There is no weapon ideal-range teaching layer. Armored Core 6 makes range bands central to build literacy; Anabatic has projectile speed/drop/fuse differences that players mostly learn by feel.

## External references consulted

Representative public sources for the exact mechanics being mined:

- Time Crisis cover pedal, exposure-as-commitment, automatic reload in cover, ticking pressure clock, enemy repositioning while hidden, and physical decision theater: https://www.bfi.org.uk/features/time-crisis-30-how-peekaboo-with-guns-put-cabinet-gaming-back-target and https://www.gamesradar.com/why-i-love-time-crisis-foot-pedal-20-years-later/ and https://www.mygaime.com/post/interview-with-bandai-namco-development-team-members-who-worked-on-the-original-time-crisis
- House of the Dead weak-point blueprints, cancel bars, critical-shot ranks, accuracy/headshot grading, manual reload pressure, and action-dependent branching routes: https://pekoeblaze.wordpress.com/2021/11/19/counter-intuitive-game-design-in-the-house-of-the-dead-2-1998/ and https://thehouseofthedead.fandom.com/wiki/Branching_paths and https://thehouseofthedead.fandom.com/wiki/The_House_of_the_Dead_4
- Bullet-hell readability, macro/micro dodging, chunking patterns, bright slow enemy bullets, dark outlines, low-conflict colors, and understandable failure: https://paperdino.com/2009/09/23/imperishable-lessons-what-i-learned-from-touhou/ and https://sparen.github.io/ph3tutorials/ddsga4.html and https://gamedevwithoutacause.com/?p=1260 and https://shmups.wiki/library/Boghog's_bullet_hell_shmup_101
- Enter the Gungeon hand-designed rooms inside procedural structure, dodge-roll commitment, blanks as projectile deletion, boss-pattern iteration, and readable enemies: https://www.gamedeveloper.com/design/q-a-the-guns-and-dungeons-of-i-enter-the-gungeon-i- and https://blog.playstation.com/archive/2016/04/05/the-gungeoneers-guide
- Geometry Wars enemy-shape behavior grammar, geom pickups forcing dangerous movement, score multiplier pressure, King/Pacifism/Deadline mode variants, and tiny-enemy-set combinational depth: https://www.gamespot.com/reviews/geometry-wars-retro-evolved-review/1900-6140318/ and https://arstechnica.com/gaming/2008/08/geometry-wars-2-how-to-add-complexity-to-a-classic/ and https://jasonzchristie.blogspot.com/2021/04/the-simple-but-effective-design-of.html
- Nuclear Throne big readable projectiles, punchy audio, rapid iteration, scarce ammo forcing adaptation, lethal attacks needing fair telegraphs, instant retry, and reactive run drafting: https://web.archive.org/web/20151210182646/http://www.rockpapershotgun.com/2013/10/21/interview-jan-willem-nijman-on-nuclear-thrones-feel/ and https://hayao.dev/docs/codex/anchor-nuclear-throne
- CrossFire low-spec pivot, easy-to-learn hard-to-master tuning, fast play, regional localization, two-week update cadence, billion-account scale, mutation/infection mode evolution, and lightweight pickup-game structure: https://www.invenglobal.com/articles/15041/how-was-crossfires-shot-heard-around-the-world and https://gamesbeat.com/ina-jang-interview-how-smilegate-built-crossfire-into-the-worlds-top-shooter-game/2/ and https://crossfirefps.fandom.com/wiki/Mutation_Mode
- Point Blank localization, stable low-spec client, content volume, esports/offline-event support, and country-specific service planning: http://www.zs-g.jp/post/entry/1444
- Sudden Attack low-spec Pentium III targeting, short-session accessibility, simple interface, community systems, clan/voice/message features, and opinion-leader cultivation: https://www.4gamer.net/news/history/2007.06/20070614222936detail.html
- Combat Arms huge mode/map count, zombie/fireteam variety, weapon rental friction, permanence conversion, daily missions, and new-player confusion under hundreds of weapons: https://www.gamewatcher.com/2017-10-07-how-nexon-have-tried-to-make-combat-arms-reloaded-more-inviting-to-newcomers and https://mmos.com/review/combat-arms
- Warface low-spec scalability, co-op corridor missions, slide movement, respawn tokens/rentals/store pressure, regional free-to-play cultural differences, and storefront fatigue: https://www.pcgamer.com/warface-review/ and https://www.gamedeveloper.com/business/with-i-warface-i-free-to-play-is-like-starting-from-scratch-says-crytek
- Blacklight Retribution Hyper Reality Visor, perfect-information pulses with no firing while active, decoys/jammers, match-point weapon depots, PC configurability, free-to-play structure, and eventual shutdown: https://tvtropes.org/pmwiki/pmwiki.php/Analysis/BlacklightRetribution and https://www.destructoid.com/reviews/preview-going-free-to-play-with-blacklight-retribution/ and https://www.gamedeveloper.com/production/hardsuit-shutting-down-i-blacklight-retribution-i-to-focus-on-new-projects
- Wolfenstein: Enemy Territory constructibles, command posts accelerating power-bar recharge, engineer/covert-ops division, stopwatch side swapping, offensive-biased map structure, spawn progression, doc-run recovery, and class-task map design: https://etmanual.wolffiles.eu/en/Manual/html/manual.html and https://forums.splashdamage.com/t/et-competition-maps-guidelines/116254 and https://www.simonoc.com/pages/design/games_pro/et_oasis.html
- Enemy Territory: Quake Wars asymmetric faction complexity, chained military objectives, front progression, 2-5 objective guidance, story-logic continuity, permanent attacker progress, vehicle-to-infantry phase shifts, and balancing difficulty: http://pc.gamespy.com/pc/enemy-territory-quake-wars/717741p2.html and http://channie.rootmotion.net/2006/09/10/et-quake-wars-le-guide-de-level-design-8-2/ and https://www.gamespot.com/articles/qanda-paul-wedgwood-on-quake-wars/1100-6165848/
- Dirty Bomb escort objective vehicles, fast readable gunfeel, higher-ttk lifebars, wall-jump movement, quick-chat coordination, class necessity, long respawn/objective timer tension, movement underuse, low-ttk complaints, and card-loadout friction: http://ageron.net/wp-content/uploads/2021/02/the_art_of_dirty_bomb.pdf and https://www.pcgamer.com/dirty-bomb-nails-the-most-important-details-for-shooters-is-that-enough/ and https://forums.splashdamage.com/t/most-likely-final-thoughts-on-dirty-bomb/207445
- Metal Gear Solid V outposts, predictable patrols plus unpredictable reactions, radio/power disruption, reinforcement calls, revenge/preparedness categories, scouting/tagging, adaptive equipment counters, extraction, and living with mistakes: https://www.vice.com/en/article/metal-gear-solid-v-the-phantom-pain-is-the-perfect-stealth-game-101/ and https://metalgear.fandom.com/wiki/Revenge_System_(enemy_preparedness) and https://www.gamedeveloper.com/design/level-design-in-mgsv-blood-runs-deep
- Far Cry outposts as five-minute 360-degree arenas, approach/first/main challenge rings, roughly eight enemies plus two alarms, alarms calling reinforcements, systemic wildlife/AI anecdote factory, and systemic-balance constraints: https://www.adrienmillot.com/far-cry-5-outpost and https://www.gamedeveloper.com/programming/the-definition-of-artificial-insanity-the-systemic-ai-of-far-cry and https://gameindustrylibrary.com/documents/360-approach-for-open-world-mission-design-in-far-cry-and-assassin-s-creed
- Metro 2033 vision cones, illumination/speed-aware sensing, layered alertness, patrol/search behaviors, military-grade ammo as both currency and power ammo, stealth/combat route choice, scarcity, atmosphere, and immersive HUD tradeoffs: https://www.digitalfoundry.net/articles/digitalfoundry-tech-interview-metro-2033?page=3 and https://www.gamedeveloper.com/design/comparing-player-motivation-in-the-metro-series and https://www.escapistmagazine.com/metros-bullets-make-a-better-currency/
- System Shock functional station spaces, vulnerability, energy-powered equipment, cameras lowering security, rewiring, cyberspace, multifunctional in-world interfaces, compact intentional backtracking, and believable working environments: https://www.pcgamer.com/revisiting-system-shock-and-the-birth-of-immersive-sim-design/ and https://www.pcgamer.com/system-shock-was-the-fps-that-changed-pc-games-forever/ and https://hardcoregaming101.net/system-shock/
- Dead Space strategic dismemberment, limb-reading as tactical information, diegetic UI, health on suit, ammo projected by weapons, sound/silence rhythm, scarcity making pickups meaningful, and hiding exact enemy health: https://www.polygon.com/2013/3/31/4166250/dead-space-user-interface-gdc-2013/ and https://deep-matrix.com/blog/what-dead-space-did-right/ and https://giantbomb.com/users/3929/articles/markers-ii-where-are-all-the-dead-space-uis
- Portal 2 checklisting, clean-room mechanic introduction, later rule inversion, visible goals, portalable/nonportalable surface literacy, momentum conservation, propulsion/repulsion/conversion gels, and artificial-difficulty avoidance: https://gameinformer.com/b/features/archive/2010/03/17/thinking-with-portals-making-a-test-chamber and https://theportalwiki.com/wiki/Portal_2_developer_commentary and https://thinking.withportals.com/topic/portal-2-level-design-guidelines
- Boneworks full-body physical presence, predictable object weight, every movable object as potential tool, physical reloading, interaction expectation matching, and the cost of unpredictable physics: https://www.gamedeveloper.com/design/how-classical-game-mechanics-and-physics-converge-in-vr-hit-i-boneworks-i- and https://www.uploadvr.com/boneworks-feels-like-the-first-next-generation-vr-game/
- Half-Life: Alyx gravity-glove pull/catch rhythm, physical reload mastery under pressure, off-hand tool reservation, enemy lifetime adjusted to human physical actions, one-handed accessibility, and safe early combat teaching: https://combineoverwiki.net/wiki/Developer_commentary/Half-Life%3A_Alyx and https://www.uploadvr.com/valve-interview-half-life-alyx/ and https://gameinformer.com/interview/2020/03/23/valve-talks-half-life-alyx-and-why-arms-dont-work-in-vr
- Dark Messiah kick/environment interactions, ice as both enemy control and surface modifier, ropes/fires/spikes/ledges, improvised chains, exaggerated first-person feedback, and authored rooms reminding players that physics is a verb: https://www.gamedeveloper.com/game-platforms/analysis-paradoxes-in-i-dark-messiah-of-might-magic-i- and https://www.pcgamer.com/kicking-guards-in-dark-messiah-of-might-and-magic/ and https://www.gamedeveloper.com/gdc-arkane-s-colantonio-takes-on-first-person-melee
- Strinova stringification, 3D-to-2D hitbox movement, no shooting while transformed, wall climbing/gliding, longer ttk enabling reaction, hero roles plus universal movement, and the need to build modes around the signature verb: https://www.engadget.com/gaming/pc/strinovas-2d-stringify-mechanic-breathes-some-new-life-into-hero-shooters-140043155.html and https://gaming-age.com/2025/01/strinova-launch-event-interview-a-2024-must-play/
- Gundam Evolution universal damage capability, auto-repair, no strict support-only role, boost/hover dash resource, mode-specific maps, one-unit-per-team constraints, unlock/matchmaking/monetization fatigue, and shutdown after roughly fourteen months: https://www.digitaltrends.com/gaming/gundam-evolution-interview/ and https://www.digitaltrends.com/gaming/gundam-evolution-review-pc/ and https://www.gamedeveloper.com/business/bandai-namco-s-i-gundam-evolution-i-to-shut-down-in-november
- Virtual On fixed-length dashes, end-of-dash recovery vulnerability, dash-cancel mastery, lock-on loss as positioning counterplay, directional weapon variants, and technical constraints becoming tactical depth: https://www.gamedeveloper.com/game-platforms/analysis-the-passion-behind-sega-s-i-virtual-on-i-series and https://www.mechadamashii.com/reviews/reviews-virtual-on-1010/ and https://kurokoproject.com/writing/two-sticks/
- Armored Core 6 build/movement compatibility, ideal/effective range bands, predictive projectile interception, circular movement defeating prediction, energy/load budgets, quick-boost evasion, missile-boat low-agency warnings, and stagger windows: https://www.dualshockers.com/armored-core-6-best-multiplayer-builds/ and https://www.dualshockers.com/armored-core-6-tips-tricks-for-pvp/ and https://ntgame.com/en/armored-core-6/pvp-advanced/
- Highguard 3v3 raid loop, fortify/gather/raid escalation, Shieldbreaker reverse-CTF pressure, mounts, ziplines, raid tools, speed arches, scoped-down team size after chaotic large tests, strong raid phase, large-map emptiness, performance/queue problems, mode repetition, and 97k-to-under-20k launch drop: https://news.xbox.com/en-us/2026/01/26/highguard-preview/ and https://www.polygon.com/highguard-raid-shooter-wildlight-entertainment-interview/ and https://www.polygon.com/highguard-launch-rocky-start/ and https://sea.ign.com/high-guard/237884/review/highguard-review-so-far
- Den of Wolves pre-mission planning, entry/tool/escape choices moved into loadout, blueprint selection constraining the loaded mission, mid-game join guidance, replayable non-linear heists, and the desire to avoid real-time plan debate friction: https://gamerant.com/den-of-wolves-interview-10-chambers-payday-gtfo-heist/ and https://press-start.com.au/features/2025/04/02/10-chambers-den-of-wolves/
- Payday 3 disastrous launch, always-online solo failure, missing offline mode, no preplanning map, poor lobby browser/matchmaking, challenge-only progression distorting play, slow patching, content regression, and split-personality rescue lessons: https://www.pcgamer.com/games/fps/payday-3-dev-reflects-on-disastrous-launch-the-game-just-felt-unfinished-it-was-a-bad-experience/ and https://gamingbolt.com/the-fall-of-payday-3 and https://www.pcgamer.com/payday-3s-server-problems-reveal-a-deeper-issue-for-solo-players-that-an-offline-mode-cant-solve/
- Jedi Knight force powers opening level design and multiplayer dynamics, push/pull/speed/jump as spatial powers, projectile defense, directional lightsaber input, low barrier plus high ceiling, stance pacing, and power freedom: https://www.gamesradar.com/making-of-dark-forces-jedi-knight-star-wars-games/ and https://www.gamedeveloper.com/design/tales-from-the-making-of-i-jedi-knight-ii-jedi-outcast-i- and https://strategywiki.org/wiki/Star_Wars_Jedi_Knight_II:_Jedi_Outcast/Force_powers
- No One Lives Forever strong mission statement, flexible systems, spy gadgets as ordinary objects, stealth/action choice, overheard guard conversations, mandatory-detection failure regret, unused systemic content, and content discipline: https://www.gamedeveloper.com/design/postmortem-monolith-s-i-no-one-lives-forever-i- and https://www.pcgamesn.com/no-one-lives-forever-s-cutting-room-floor-revealed and https://johnmulkey.wordpress.com/projects/no-one-lives-forever/
- Rage 2 fast ability/gun control arrangement, push-forward combat, situational weapons, ability combos, Overdrive reward loop, training areas proving ability literacy, open-world integration weakness, and ability cooldown/economy contradictions: https://www.digitaltrends.com/gaming/rage-2-interview-tim-willits-doom-combat-influence-no-sniper-rifles/ and https://www.pcgamer.com/rage-2-has-id-quality-shooting-but-i-wish-the-world-had-more-personality/ and https://www.wired.com/story/rage-2-review/

## Eighth-wave verdict: bounded pressure literacy

The eighth wave points to **bounded pressure literacy**.

Anabatic already has the hard parts: visible projectiles, deterministic creatures, server-owned sensory information, energy-priced powers, functional base assets, bots that understand objectives, low-friction browser entry, touch controls, demos, and verified score receipts. The missing layer is a game-readable language for pressure:

- when an attack is coming,
- when the player is committed,
- when a defense or dodge must happen,
- which object is the weak point,
- which route or alarm changes the next minute,
- what a pickup can be spent on,
- what the room expects a new player to do,
- and how a raid escalates from preparation to breach to collapse.

The best eighth-wave imports are not new weapons, heroes, vehicles, or permanent loot. They are **pressure choreography, interaction sockets, bounded outposts, explicit range/commitment teaching, pre-committed raid plans, and small-room variant packaging**.

The worst lessons are equally clear: high-fidelity ambition does not rescue a thin core mode, low-spec scale does not excuse rental power, systemic abundance becomes noise without constraints, physical interaction becomes chaos without prediction, and a large beautiful map can feel empty if the team count and escalation loop do not fill it.

## 1. Arcade pressure design - make danger readable, rhythmic, and interruptible

### What the games prove

**Time Crisis** turns exposure into a physical commitment. The player cannot shoot without becoming vulnerable; ducking reloads but cannot clear the room; the timer punishes cowardice. Its power is not cover as terrain. It is a repeated rhythm: expose, read, act, retreat, recover.

**House of the Dead** shows that explicit weak-point information does not automatically remove depth. Under heavy time and ammo pressure, the puzzle is execution: reload timing, target priority, critical-shot streaks, cancel bars, civilians, and branching consequences.

**Bullet hell** design proves that a screen can be dense and fair if projectiles are bright, slow enough to read, visually distinct by behavior, chunked into patterns, and rarely hidden behind decorative effects. Players accept lethal difficulty when they understand why they died.

**Geometry Wars** shows how a tiny enemy vocabulary becomes deep through combination. Each shape has a simple behavior. The challenge is several behaviors overlapping. Geom pickups then force the player to move through danger instead of camping in a safe pocket.

**Enter the Gungeon** and **Nuclear Throne** both show the value of committed defensive tools. The dodge roll and blank are powerful because they are limited, legible, and timed. Big bullets, strong sound, rapid retry, and clear enemy windups make lethal play feel honest.

### Anabatic translation

Anabatic is already unusually close to this family because projectiles are real objects. What is missing is pattern authorship:

- **S - Pressure Pattern Taxonomy.** Define a shared creature/turret/objective vocabulary: `tell`, `commit`, `fire`, `cancel window`, `recovery`, `reposition`, `weak point`, `enrage`. The totem already implements several pieces; make it a reusable pattern format rather than a one-off creature behavior.
- **S - Readable enemy projectile pass.** Audit enemy/creature/turret projectiles like danmaku: bright core, dark rim or high-value contrast, distinct shapes for distinct behavior, no decorative effect hiding lethal objects, no random unchunked spray.
- **S - Weak-point/cancel objects.** Add creatures or objective guardians whose attacks can be interrupted by hitting a visible weak component during a short window. This is more interesting than raw health because it creates shared focus fire and clip moments.
- **A - Exposure clock encounters.** For PvE contracts and wave rooms, use a Time Crisis-shaped clock: the team loses if it only hides; accurate hits, objective interactions, or controlled exposure extend the clock. This discourages passive camping without spawn rushing.
- **A - Blank pulse equipment.** A rare match-local pickup or deployable that deletes/hostile-burns projectiles in a radius. It must be visible, limited, server-owned, and expensive enough not to invalidate the projectile game. Best as a mutator or siege tool, not default kit.
- **A - Arcade grading.** End PvE encounters with accuracy, critical hits, damage taken, civilians/allies preserved, alarms prevented, and time. House of the Dead grading is a natural fit for short repeatable browser sessions.
- **B - Geom pickup greed.** Nuggets or score motes should sometimes sit inside threat lanes and decay. Players must choose route speed versus pickup greed. This is already close to nugget logic; presentation and decay can make the decision sharper.
- **B - One-arena variant rules.** Geometry Wars's King/Pacifism trick is cheap: the same micro arena can host several rulesets by changing fire permission, safe zones, scoring objects, or time pressure. This is a room-variant pattern, not a new map pipeline.

### Anti-lesson

Do not copy bullet-hell density blindly. Density is fair only after readability. Anabatic's first job is not more projectiles; it is better authored meaning per projectile.

## 2. Low-spec global F2P shooters - access is an ecosystem, not a spec sheet

### What the games prove

**CrossFire** became enormous by pivoting toward the hardware players actually had. It was easy to learn, hard to master, fast to enter, heavily localized, stable, and updated relentlessly. Its mutation modes created social asymmetry without needing cinematic production.

**Point Blank** and **Sudden Attack** reinforce the same pattern: stable low-spec clients, short sessions, simple interfaces, community features, regional culturalization, offline events, and clan identity can outperform raw technical ambition.

**Combat Arms** and **Warface** show the failure edge. Huge mode and weapon counts create surface variety, but rentals, permanence conversion, hundreds of overlapping guns, respawn tokens, storefront pressure, and progression complexity poison trust.

**Blacklight Retribution** is the most interesting mechanical outlier. The Hyper Reality Visor gave everyone perfect battlefield information for a short pulse, but disabled firing while active. It removed minimap eye travel, punished long-term camping, created mind games, and enabled decoys/jammers. It was a centralized information mechanic rather than a cheat-like privilege.

### Anabatic translation

Anabatic already owns the strongest structural advantage in this family: browser access. The lessons are operational and social as much as mechanical:

- **S - Stable low-spec promise.** Treat low-end stability as content. A new feature is not done if it breaks the laptop fantasy. CrossFire's pivot is the proof that reach can be a design feature.
- **S - Fast small mutations.** Ship tiny rule mutations on a cadence rather than rare huge modes. Mutation, infection, one-weapon, low-gravity, hunter, retake, and sport variants keep the game socially alive without permanent power.
- **S - Room/community identity.** Wave 7 already recommended niche room cards. The low-spec ecosystem strengthens it: rooms need names, regular rules, stable expectations, and a clubhouse feel. Browser rooms should feel like the modern equivalent of lightweight PC-cafe servers.
- **A - Active information pulse.** Extend the existing server intel system into a player-triggered scan pulse: short duration, no firing while active, visible to enemies, team-limited or self-limited information, and countered by sensors/jammers/decoys. Do not implement as passive wallhack.
- **A - Weapon-count discipline.** More guns are not content if they are statistically indistinct. Prefer clear families, visible projectile behavior, and role memory. Combat Arms's hundreds of weapons are a warning.
- **A - Regional social packaging.** Lightweight text, language-ready announcements, clan/room tags, low-bandwidth UI, and replay links matter more for global access than cosmetic realism.
- **B - Offline-event presentation.** Point Blank's offline support suggests a cheap browser equivalent: tournament-ready room presets, spectator links, result receipts, and clip exports. Do not build esports infrastructure before community demand, but keep the room packaging compatible.
- **C - Rental/permanent weapon economies.** Reject. Time-saving convenience may be culturally variable, but permanent statistical advantage is anti-fit for Anabatic.

### Anti-lesson

Do not confuse free-to-play generosity with endless inventory. The winning low-spec games made access fast and stable; the losing patterns made ownership confusing, rented, or predatory.

## 3. Enemy Territory lineage - objectives are infrastructure chains

### What the games prove

**Wolfenstein: Enemy Territory** remains one of the best objective-shooter references because its objectives are not abstract markers. Engineers construct bridges, command posts accelerate team power-bar recharge, covert operations open team doors or steal uniforms, dynamite creates timed attack windows, and stopwatch side-swapping solves map-side fairness by comparing completion speed.

Its competitive map guidance is crucial: attackers should be favored, progress should move spawns forward, optional objectives must matter, and doc-run style objectives let defenders recover. The A-B-C spawn/front structure is simple but powerful.

**Enemy Territory: Quake Wars** deepens the chain. Valley is not "capture point one then two." Repair the bridge, escort the mobile command post, hack the shield generator, launch the missile, breach the entrance, destroy the contaminator. Each objective changes the next phase and often changes the interaction domain from vehicles/outdoor combat to infantry/interior combat. The guidance of two to five linked objectives per map is a useful complexity bound.

**Dirty Bomb** shows both the value and failure of modernizing that lineage. Escort vehicles focus combat and can open routes. Readable gunfeel, fast movement, health bars, quick chat, and class necessity are strong. But low ttk plus long objective timers and slow respawns create stalemates; movement is underused if maps do not demand it; card-based loadout randomness fights player agency.

### Anabatic translation

Wave 7's Objective Parts Kit is the right prerequisite. The eighth-wave addition is that the kit must support **infrastructure state**, not just carriers and zones.

- **S - Objective chain mission shell.** Implement a mode-module contract for ordered steps: build/repair, escort/carry, hack/convert, breach/destroy, extract/escape. Each step can reuse existing primitives, but the mission presents them as a story-logical chain.
- **S - Constructible infrastructure.** Generalize deployable repair into neutral or team constructibles: bridge, gate, lift, sensor mast, command post, shield pane. Builders advance progress by channeling; attackers destroy or delay; the object changes routes or team recharge when complete.
- **S - Stopwatch raid wrapper.** For asymmetric raid/assault modes, use side-swapping completion-time comparison. This is the fairest competitive wrapper for base attack and avoids pretending one side is symmetric.
- **A - Command post power routing.** A constructed/hacked command post can accelerate team energy regen, deployable repair, scan pulses, or respawn wave timing in a small radius. It should be visible, attackable, and not a global passive statstick.
- **A - Recoverable carried objective.** Prefer document/carrier objects for some chains because defenders can recover after a mistake. Pure bomb plants are readable but can snowball; mixed chains can use both.
- **A - Phase-domain shift.** One mission should move from open ski terrain into a compact interior or base. ETQW's vehicle-to-infantry phase shift maps naturally to Anabatic's open slope versus base asset contrast.
- **B - Attacker-biased operation maps.** If stopwatch is the wrapper, lean attackers slightly forward. Full-time defense should feel possible but costly; otherwise both teams produce no completion time and the round is dead.
- **C - Strict class-required objectives.** Avoid making only one hero/class capable of progress. Use equipment or station-swapped kits so any player can choose the needed infrastructure role.

### Anti-lesson

Do not add objective chains as text lists. If step two does not change the tactical meaning of step three, it is not an Enemy Territory chain; it is a checklist.

## 4. Systemic outposts and stealth shooters - pressure must react, not merely spawn

### What the games prove

**Metal Gear Solid V** is the strongest systemic outpost reference. Players scout, tag, disrupt radios and power, choose angle/time/equipment, and live with mistakes. Enemies adapt through preparedness categories: helmets against repeated headshots, night equipment against repeated night infiltration, stronger responses to visible extraction. The loop is not perfect stealth; it is causal adaptation.

**Far Cry** outposts are compact 360-degree arenas: an approach area for observation, an outer challenge ring, a main challenge core, roughly a squad of enemies, and a small number of alarms. Alarms are the key object. They are visible decisions: disable them, protect them, or race the reinforcement call.

**Metro 2033** adds sensory literacy and scarcity. Vision cones, light, movement speed, sound, and layered alertness make stealth readable. Military-grade ammo as both superior ammunition and currency creates a brutal conversion decision: spend power now or save capability for later.

**System Shock** contributes functional environment logic. A space station feels like a working machine because rooms have purposes, cameras/security/energy matter, backtracking recontextualizes space, and equipment consumes shared power.

**Dead Space** contributes body-as-interface. Weak limbs are tactical information, suit health is diegetic, ammo is projected by the weapon, exact enemy health is hidden, and sound/silence pacing creates pressure without constant spawns.

### Anabatic translation

Anabatic does not need an open world to use these lessons. It needs bounded outposts and reactive pressure objects.

- **S - Five-minute outpost contract.** One authored base/compound becomes a solo/co-op contract: approach vantage, outer patrol, two alarm nodes, generator/core, bonus objective, extraction or holdout. Use existing structures, bots, creatures, deployables, and terrain. This is a mission shell, not a persistent world.
- **S - Alarm/reinforcement sockets.** Alarms are interactable structures. If a bot reaches one or a player triggers noise nearby, a visible countdown starts. Players can destroy, hack, or preemptively disable it. Reinforcements are bounded and announced.
- **S - Sensory presentation.** Bots and guards need external suspicion states: idle, curious, searching, alert. Metro's lesson is that stealth is only fair if sensing is externally expressed through animation, audio, icons, or radio chatter.
- **A - Scouting/tagging action.** Use the existing server intel authority. A scoped/binocular/scan action can mark contacts for the team for a bounded time. This rewards observation before violence and creates a nonlethal support role.
- **A - Adaptive opposition knobs.** In PvE contracts, repeated player behavior shifts enemy preparation: more helmets or shielded weak points after repeated precision kills, more sensor coverage after cloak use, more airburst/area pressure after repeated skiing routes. Keep this transparent and match-local.
- **A - Power-cell conversion object.** Metro's ammo-currency idea, without extraction loot: a match-local cell can charge a weapon shot, power a station, repair a generator faster, open a route, or fuel extraction. Every use is visible and irreversible.
- **A - Functional base literacy.** Base interiors should read as machines: generator powers shields, sensor mast feeds scan, command post speeds support, alarm calls reinforcement, pad consumes energy. System Shock's lesson is consistency, not visual clutter.
- **B - Limb/component damage.** Dead Space dismemberment is expensive as full body simulation, but component hits are cheap: totem eye, turret barrel, generator coolant, shield emitter, creature sac. They create weak-point decisions without gore.
- **B - Diegetic loadout readouts.** Ammo/energy/heat can live on viewmodels or pack elements. This is presentation polish, not core interface replacement. Critical combat information must remain legible under pressure.

### Anti-lesson

Do not make detection an instant fail state. NOLF's own retrospective regrets unrecoverable mandatory stealth. Anabatic should let mistakes cascade into alarms, adaptation, and improvisation rather than reload.

## 5. Physical and puzzle-shooter craft - teach one rule, then turn it

### What the games prove

**Portal 2** is the cleanest teaching reference. Designers choose one mechanic, isolate its components in a clean safe room, then enumerate twists once the player understands the rule. Surface color communicates portalability. Momentum conservation turns falling into lateral motion. Gels modify surfaces in consistent ways. Good chambers make the goal visible before the solution.

**Boneworks** proves the power and danger of universal physical interaction. If something looks movable, it should move; if it looks heavy, it should behave heavy. Predictability invites creative problem solving. Unpredictable physics breaks trust quickly.

**Half-Life: Alyx** turns physical actions into mastery. Reloading is easy in a quiet room and difficult under pressure. Gravity gloves use pull/catch rhythm rather than automatic attachment. Enemies live longer because human physical actions take time. Early enemies are deliberately fair while players build muscle memory.

**Dark Messiah** shows how a simple force verb can activate the whole room. The kick is not just damage; it connects enemies to spikes, fires, ledges, ice, props, and traps. The room becomes a machine the player improvises with.

### Anabatic translation

Anabatic is not a physics sandbox and should not become one. The fit is **bounded interaction literacy**.

- **S - Portal-style mastery chambers.** Build a short sequence of safe rooms: ski acceleration, downhill preservation, jet burst cost, disc jump, projectile lead, incoming-shell dodge, deployable repair, scan use, flag touch, route finish. Each room teaches one rule, then a compact twist. End with a live mixed trial.
- **S - Surface language.** Make movement-relevant surfaces visually consistent: ski-fast snow/ice, bounce pads, no-ski metal, shielded walls, destructible panels, alarm glass, power conduits. Portal's white/metal distinction is the lesson: affordance must be readable before contact.
- **S - Environmental force credit.** Anabatic already has blast force. Strengthen the Dark Messiah loop by crediting environmental displacement kills: knock enemies into hazards, off routes, through shield panes, or into fall zones. This creates clips without adding a melee system.
- **A - Physical catch/return verb.** Alyx's pull/catch rhythm can translate to sports/objects: a visible object is pulled or recalled, but the player must catch/time it. Do not auto-attach. This is especially relevant to the future JACK sport object.
- **A - Reload/commit training.** Even without manual physical reloading, use reload/cadence windows as mastery: fire, reposition during recovery, re-engage. Time Crisis and Alyx both show that downtime becomes skill when framed as a rhythm.
- **B - Bounded physics props.** A few consistent props beat universal physics: explosive barrels, rolling stones, hanging icicles, breakable braces, pressure plates. They should be deterministic, server-owned, and sparse.
- **B - Interaction expectation audit.** If a door, switch, lever, crate, or panel looks interactive in a base, either make it interactive or visually demote it. Boneworks's trust lesson applies even outside VR.
- **C - Full freeform physics.** Reject for competitive play. Unbounded object physics is expensive, noisy, and hard to author fairly.

## 6. Movement and mech oddities - movement needs commitment cost, not more verbs

### What the games prove

**Strinova** makes one signature movement transformation central. Stringify shrinks the player into a paper-like 2D state, enables wall movement/gliding/dodging, and disables shooting while active. Longer ttk gives the movement time to matter. The important lesson is not "add transformation." It is that a signature movement verb must be integrated into ttk, visibility, routes, and mode design.

**Gundam Evolution** tried to soften hero-role rigidity by making every unit capable of damage and giving universal repair. That is healthy in principle. It still shut down quickly under unlock friction, matchmaking weakness, monetization pressure, and live-service reality. Good mechanics do not survive a thin ecosystem.

**Virtual On** is the deepest movement-commitment lesson. Fixed-length dashes end in recovery vulnerability. Dash attacks reorient but still commit. Players wrong-foot each other by predicting the end state. Technical constraints became tactical depth because recovery was readable.

**Armored Core 6** turns range into a build language. Weapons have ideal/effective bands; movement builds try to hold or break those bands; energy and load constrain evasion. Predictive shooting can be defeated by circular or erratic movement. Its missile-boat problem is also a warning: low-aim automated pressure can win while reducing active play.

### Anabatic translation

Anabatic already has a superior core movement verb: skiing. It does not need wallrunning, paper forms, or mech dashes. It needs better commitment expression and range literacy.

- **S - Commit windows, not new movement.** Every powerful movement or defensive action should expose cost: jet energy, recovery, noise, visibility, inability to fire, or route commitment. Do not stack free verbs.
- **S - Weapon range literacy.** Training and loadout UI should explain each weapon's ideal envelope: projectile speed, drop, fuse, effective range, burst length, reload rhythm. Armored Core shows that range is a decision language, not a hidden stat.
- **A - Predictive-dodge respect.** Projectiles and bots should reward lateral acceleration, circular movement, and route changes. Avoid perfect predictive aim except on clearly telegraphed turrets or high-level bots.
- **A - Signature-mode fit audit.** Any new movement mechanic must change at least one mode, one map family, one counterplay behavior, and one training path. If it only feels cool in isolation, it is Anthem/Strinova risk.
- **A - Universal capability baseline.** Gundam Evolution's "everyone can fight" is right for Anabatic. Infrastructure roles should be chosen through equipment and actions, not through characters unable to shoot.
- **B - Recovery readability.** If a hard dash/blink/slam exists or is added, its recovery should be visible on the body and predictable to enemies. Virtual On proves vulnerability can create depth when honest.
- **B - Anti-air counterplay geometry.** Since skiing/jetting is core, design weapon/objective interactions that punish predictable airborne arcs without deleting flight: airburst shells, altitude-sensitive blast zones, sonic/no-flight fields, or roofed approaches.
- **C - Lock-on pressure.** Avoid homing or predictive autoaim as a primary competitive tool. If it ever exists, it must be weak, visible, counterable, and mostly PvE.

## 7. Highguard and raid evolution - escalation beats scale

### What the games prove

**Highguard** is the freshest and most relevant warning. Its core idea is strong: two teams of three fortify, ride out, gather, clash over a Shieldbreaker, break the enemy base shield, then raid internal objectives. The raid phase is praised because it is focused and tense. The developers also scoped down from chaos: larger team counts and many bases produced matches without winners.

Its failure shape is equally useful. Large maps with only 3v3 can feel empty. One load-bearing mode becomes repetitive. Technical performance, queues, and first impressions can overwhelm polished gunfeel. A good raid loop still needs density, variation, and a reliable session.

**Den of Wolves** moves heist planning into pre-mission commitment. Players choose entry, tools, and escape before launch; the mission then guides execution. This avoids the worst co-op shooter debate: everyone arguing in first person while one player already climbs the roof.

**Payday 3** is the negative baseline. No offline mode, server failure, missing preplanning, weak lobby browser, poor UI, challenge-only progression, and slow patching made players feel the sequel had forgotten what Payday 2 was. The deepest lesson is not one feature; it is continuity of player trust.

### Anabatic translation

Anabatic should not copy Highguard wholesale. It should extract the escalation spine and bind it to existing base/objective machinery.

- **S - Raid-round pilot.** Small teams, short phases: fortify/plan 20-30 seconds, contest a Shieldbreaker-like neutral object, carry it to the enemy base, drop shield, then attack generator/core/anchor. Use existing deployables, shields, structures, bots, and stopwatch if asymmetric.
- **S - Escalation geometry.** During raid phase, open speed arches, shield gaps, ziplines, or ski gates that pull play toward the base. The escalation should compress the map, not expect players to cross empty space slowly.
- **S - Pre-round plan commitment.** Build on wave 7's plan ink: before a raid/outpost, choose entry lane, breach tool, support tool, and escape route. The game then renders those commitments in-world. This reduces mid-match confusion and teaches roles.
- **A - Shieldbreaker object.** A neutral powerful object that is dangerous to carry, visible on the map, dropped on death, and usable only against enemy infrastructure. It is reverse-CTF plus siege key.
- **A - Base interior raid density.** Bases need enough rooms, routes, panels, alarms, and power objects for a 60-120 second raid to be legible. If the base is a facade, the raid phase cannot carry the mode.
- **A - One mode, many skins.** Highguard's single-mode repetition is a warning. Raid mode can stay structurally stable while mission shells vary objective order, map shape, alarm layout, and end condition. Do not add unrelated half modes to hide weakness.
- **B - Mount-like speed without mounts.** Anabatic already has skiing. If raid traversal needs compression, use terrain lanes, speed arches, jump pads, zip rails, or route gates. Do not simulate animals/vehicles just because Highguard's mounts are charming.
- **B - Fast iteration transparency.** Highguard's launch shows that rapid patches help only if first-session performance and matchmaking survive. Browser deployment is an advantage: small fixes can ship fast, but the public client must remain stable.
- **C - Always-online-only solo.** Reject. Anabatic's offline/bot resilience is strategically important. Solo contracts and practice must never depend on a crowded queue.

## 8. Power-fantasy oddities - abilities are literacy problems

### What the games prove

**Jedi Knight** force powers opened level design rather than merely adding damage. Push/pull/grip/speed/jump created verticality, projectile defense, environmental kills, and multiplayer psychology. The important lesson is that spatial powers are strongest when they interact with bodies, projectiles, and terrain.

**No One Lives Forever** shows the value of a strong mission statement and flexible systems. Gadgets create stealth/action choice, but unused or unintegrated content becomes dead weight. Mandatory stealth failure was a regret precisely because it took away improvisation after detection.

**Rage 2** proves that ability literacy must be trained. Players ignored abilities until training spaces taught them; then the same combat became easier and more fun. Its fast control arrangement is a lesson: powerful kits fail if players cannot fluidly reach them. Its open world also shows that strong combat does not automatically fill empty structure.

### Anabatic translation

Anabatic's equivalent of force powers is the energy skill economy: cloak, shield, mend, sprint, blink/dash/slam/warp/bounce decisions. These should be spatial and interactive rather than numerical.

- **S - Force-push projectile defense.** As part of the projectile interaction lab, test a directional energy burst that can shove bodies and deflect or disrupt incoming projectiles. It should cost heavily, have a visible cone, and require timing. This is Jedi Push filtered through Anabatic's energy tank.
- **S - Ability training rooms.** Rage 2's lesson is direct: players do not use what they were never forced to understand. Movement, cloak, shield, repair, scan, disc jump, projectile dodge, and inventory-station use all need tiny mastery chambers.
- **A - Gadgets as role objects.** NOLF-style disguised ordinary objects are less important than flexible role objects: a scanner that is also a rangefinder, a repair beam that can overcharge, a grenade that can paint or smoke, a deployable that can be repurposed. Every object should have at least two honest uses.
- **A - No dead mechanics.** Before shipping a gadget/perk/object, prove it appears in multiple real situations. NOLF's robot poodle is the warning: content without systemic presence becomes inventory noise.
- **B - Ability combo presentation.** Rage 2 combos are valuable when visible: blast launch into slam, vortex into shotgun, barrier into route control. Anabatic can surface detected combinations in training and Cool Shots without adding explicit combo rules.
- **C - Power creep as fantasy.** Do not equate power fantasy with permanent stat scaling. The fantasy should be control over space, information, and momentum.

## Ranked candidate menu

These are the strongest eighth-wave additions after folding overlap and dependencies:

### Tier S - build or pilot first

1. **Pressure Pattern Taxonomy** - shared tell/commit/cancel/recovery/weak-point format for creatures, turrets, objective guardians, and PvE encounters.
2. **Readable projectile threat pass** - danmaku-inspired visual audit of enemy projectiles, pattern chunking, contrast, trails, and decorative-effect separation.
3. **Alarm/reinforcement sockets** - interactable alarms, visible countdowns, bounded reinforcements, disable/hack/destroy counterplay.
4. **Five-minute outpost contracts** - approach ring, outer defense, core objective, alarm choices, bonus grade, extraction or holdout.
5. **Objective-chain mission shell** - ordered build/escort/hack/breach/extract steps using mode-module machinery.
6. **Portal-style mastery chambers** - one mechanic per safe room, then a twist, then a mixed live trial.
7. **Pre-round plan commitment** - entry/tool/escape choices and plan ink rendered in-world before raid/outpost start.
8. **Raid-round pilot** - Shieldbreaker-style neutral key, fortify/contest/breach/base-collapse phases, compressed escalation geometry.
9. **Stopwatch asymmetric wrapper** - side-swapped completion-time comparison for raid/assault/objective chains.
10. **Weapon range literacy** - explicit ideal-range, projectile-speed, drop/fuse, reload/cadence teaching in training and loadout presentation.

### Tier A - strong after prerequisites

11. **Active scan pulse** - server-owned short information pulse, no firing while active, visible use, counterplay through sensors/jammers/decoys.
12. **Sensory presentation** - external bot suspicion/search/alert states with readable animation/audio.
13. **Power-cell conversion object** - match-local cells spendable on weapon charge, asset repair/power, route opening, or extraction pressure.
14. **Weak-point/cancel boss objects** - interruptible attacks and component damage rather than raw sponge health.
15. **Environmental force credit** - blast/knock displacement into hazards and falls recognized as skillshots.
16. **Constructible infrastructure** - neutral/team bridges, gates, lifts, sensor masts, command posts, shield panes.
17. **Adaptive opposition knobs** - match-local PvE counters to repeated player tactics, presented transparently.
18. **Physical catch/return object** - pulled sport/cargo object requiring timing/catch rather than auto-attach.
19. **Exposure clock encounters** - objective clocks that punish passive hiding and reward accurate decisive action.
20. **Commit/recovery readability** - body/VFX language for powerful action recovery windows.

### Tier B - room variants, presentation, or later experiments

21. **Arcade grading** - accuracy, critical hits, alarms prevented, damage taken, objective time, rescue/no-hit bonuses.
22. **Geom greed lanes** - decaying score/heal motes placed inside threat lanes to reward movement through danger.
23. **One-arena variant rules** - safe-zone, pacifist, deadline, one-weapon, mutation, and hunter variants over the same micro arena.
24. **Component damage** - turret barrels, sensor eyes, generator coolant, shield emitters as targetable parts.
25. **Diegetic weapon/pack readouts** - ammo/energy/heat on equipment where it does not hide critical information.
26. **Bounded physics props** - deterministic barrels, braces, plates, rolling objects, and hanging hazards.
27. **Tournament room packaging** - presets, spectator links, receipts, clip export, stable rules names.
28. **Offline-event/social packaging** - room cards, club tags, regular schedules, language-ready announcements.
29. **Blank pulse mutator** - rare projectile-clearing pulse as a limited siege or sport modifier.
30. **Anti-air counterplay geometry** - roofed approaches, airburst pressure, altitude-sensitive zones, visible no-flight boundaries.

## Anti-imports

1. **Weapon rentals or permanent stat ownership.** Combat Arms and Warface show the trust cost. Anabatic's loadout economy must stay match-local or cosmetic.
2. **Hundreds of overlapping weapons.** Variety without memory is confusion. Prefer distinct projectile behavior and clear envelopes.
3. **Passive perfect information.** Blacklight's HRV worked because it was active, costly, and countered. Passive wallhack is anti-fit.
4. **Paper-thin hitbox transformation.** Strinova is interesting, but hitbox minimization in a projectile shooter risks feeling like cheating unless the mode is built around it.
5. **Lock-on missile pressure.** Armored Core missile boats are effective but low-agency. Anabatic's projectile identity depends on aim, prediction, and dodge.
6. **Huge maps for tiny teams.** Highguard shows how fast emptiness kills a good raid loop.
7. **Mandatory mounts/vehicles.** They duplicate or fight skiing. Use terrain compression instead.
8. **Always-online solo.** Payday 3's failure is clear. Offline bots/contracts/training are cold-start insurance.
9. **Challenge-only progression.** Do not force players to ignore objectives to level. Rewards should amplify correct play, not distort it.
10. **Instant-fail stealth.** Detection should cascade into pressure, adaptation, and improvisation.
11. **Unbounded physics simulation.** Trustworthy sparse props beat universal unpredictable clutter.
12. **Hidden lethal attacks.** Lethality is fair only with readable tells and escape windows.
13. **Diegetic UI that hides urgent information.** Immersion never justifies losing track of energy, objective state, or incoming danger.
14. **Permanent score multipliers as grind.** Arcade multipliers should be match-local risk/reward, not account power.
15. **One load-bearing mode with no variation.** Highguard shows that even a good core loop needs structural variation and reliable technical entry.

## Recommended pilot sequence

### Pilot 1 - pressure taxonomy probe

Use one existing creature or deployable family, probably totem plus one turret type, and express its behavior as explicit states: tell, commit, fire, recover, relocate. Render the tell consistently. Measure whether players dodge more successfully and whether bots/humans produce clearer clips.

Success evidence:

- players can explain why an attack missed,
- deaths feel less arbitrary in replay,
- shell/creature projectiles remain visible in busy scenes,
- no new network stream is required.

### Pilot 2 - alarm outpost

Take one existing base/compound map. Add two alarm objects, one reinforcement budget, one generator/core objective, one approach vantage, and a five-minute solo/bot contract. This can be offline first.

Success evidence:

- players scout or disable alarms before engaging,
- failed stealth escalates instead of ending,
- reinforcements create pressure without infinite spawns,
- completion time and grade are replayable.

### Pilot 3 - mastery chamber chain

Build five to eight tiny rooms with one mechanic each: ski acceleration, disc jump, projectile lead, incoming dodge, jet energy cost, repair, scan, objective touch. Use Portal-style clean room then twist. Connect to session medals and verified solo leaderboard receipts.

Success evidence:

- new players use jets/discs/scanning sooner,
- completion time improves across attempts,
- failures are understood without text explanation,
- rooms generate shareable personal-best ghosts.

### Pilot 4 - stopwatch raid prototype

Use existing base assets and conquest/destruction pieces. Phase one: contest neutral shieldbreaker. Phase two: carrier compresses toward enemy base through speed gates. Phase three: shield drops and attackers destroy generator/core. Swap sides and compare completion time.

Success evidence:

- every player understands current phase within three seconds,
- no long empty traversal phase,
- defenders have meaningful recovery actions,
- raid completion produces clip-worthy collapse moments.

### Pilot 5 - objective-chain mission shell

Implement the reusable chain runner without final content: step list, progress state, map presentation, bot objective hooks, reset, and stopwatch timing. Then author one Valley-like chain using existing primitives.

Success evidence:

- a new chain can be authored mostly through spec/data,
- bots understand the current step,
- attackers progress and defenders recover,
- the base mode does not grow another pile of special cases.

## Merged cross-wave priority after wave 8

The combined research program now has a clearer order:

1. **Legibility before breadth.** Finish objective presentation, pressure patterns, range literacy, sensory states, and surface affordances.
2. **Objective Parts Kit before mode count.** Carriers, zones, plants, conversions, constructibles, alarms, escorts, banks, clocks, previews, and raid keys should be reusable.
3. **Small authored replay before persistent worlds.** Outposts, mastery chambers, stopwatch raids, rotating hills, sport courts, and micro arenas fit browser sessions.
4. **Bots as honest participants.** Bots need legal senses, visible intent, suspicion states, objective understanding, and recovery behavior. They are the cold-start population, not filler.
5. **Movement remains the core verb.** Every import must multiply skiing, jets, route choice, projectile arcs, or terrain reading. Movement verbs that bypass the core are suspect.
6. **Server authority stays cheap.** Favor edges, bounded objects, deterministic sims, match-local budgets, and spatial interaction over streams, full physics, huge persistent worlds, or permanent inventories.
7. **Community packaging matters.** Rooms need identities, mutations need cadence, results need receipts, clips need links, and mastery needs ghosts/medals. This is how a small browser shooter becomes a clubhouse.
8. **No permanent power.** Every wave independently converges here. Power must be match-local, room-local, visible, reversible, or earned per session.

## Bottom line

The eighth wave does not ask Anabatic to become an arcade rail shooter, a stealth immersive sim, a mech game, a VR physics sandbox, or a free-to-play rental grinder.

It says the next big gain is to make pressure **authored and legible**:

- attacks have tells and recovery,
- objectives have infrastructure consequences,
- bases have alarms and power routes,
- movement powers have commitment cost,
- raids have escalation geometry,
- training isolates one rule at a time,
- information pulses cost the ability to shoot,
- and small rooms mutate fast without selling permanent power.

Anabatic already owns the hard substrate. The opportunity is to turn that substrate into readable pressure theater at browser speed.
