# Seventh-wave shooter future-content dig - Anabatic

**Date:** 2026-12-14  
**Status:** research menu, not an implementation plan  
**Companion to:** `_docs/reports/2026-12-14_tribes-future-content.md`, `_docs/reports/2026-12-14_adjacent-shooter-content.md`, `_docs/reports/2026-12-14_shooter-second-wave-content.md`, `_docs/reports/2026-12-14_shooter-third-wave-content.md`, `_docs/reports/2026-12-14_shooter-fourth-wave-content.md`, `_docs/reports/2026-12-14_shooter-fifth-wave-content.md`, and `_docs/reports/2026-12-14_shooter-sixth-wave-content.md`

This is the seventh pass over relevant shooters. It fills gaps left by the first six waves: community/server-browser modes, classic objective-mode anatomy, sport-object design, deeper Onslaught/PlanetSide lessons, tactical infiltration and planning, crew-dependency shooters, modern extraction evolution, live-service postmortems, 2025-era shooter releases, and remaining boomer/immersive indie shooters.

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

This pass corrected several important assumptions:

- `shared/teams.ts` already defines a broad mode spread: nuggets, ctf, dm, tdm, rabbit, duel, flagrun, conquest, and headhunt. `shared/mapSpec.ts` also carries `gungame` and `igun` room modifiers. Anabatic is not mode-starved on paper.
- Most modes are intentionally map-agnostic. `specModes` defaults to every ruleset in `MODES`; ctf auto-places stands, rabbit mints a neutral stand, and spawn pools fall back to flat pools. This is excellent browser-room flexibility, but it also means many modes may be rules-thin rather than authored objective experiences.
- `server_bun/src/modeModules.ts` is the real pluggable-mode seam, but only conquest is registered there. Conquest owns sims, world state, bot objectives, reset hooks, mode structures, terrain attach, and telemetry. Future objective modes should extend this seam rather than grow more booleans in the base mode table.
- `shared/conquestSim.ts` already implements Onslaught-like actionable nodes, autonomous builds, presence/blast razes, cores, territory-as-score, node-linked spawns, and sticky bot node assignments. The deepest missing Onslaught lessons are link-layout variety, front presentation, vehicle/transport logistics, comeback pressure, and multiple simultaneous front roles, not the basic lattice.
- Rabbit already has a strong hidden-information-free social rule: once the flag exists, only pairs involving the carrier are legal damage pairs, with a bottom-feeder exception. This is a genuine community-mode-quality ruleset already inside the game.
- Headhunt already experiments with live carried-token scoring: tokens are held, never banked, and team score moves on grabs and carrier deaths. That is close to Stockpile/Oddball-family thinking, but it is not yet presented as a rotating objective-object ecosystem.
- `shared/ballSim.ts` is not a sport-ball sim. It is the deterministic flight core for ambient ball creatures, with segment events, bounce/teleport/enrage rules, structure collision, and speed/stall guards. It proves cheap ballistic object authority, but it is not a carry/pass/score sport object.
- `client/src/ui/commandmap.ts` is display-only. It hillshades terrain and stamps flags, nodes, players, spawns, and self heading. It has `pointer-events: none`; there is no team drawing, puck placement, route authoring, or shared tactical ink.
- `server_bun/src/botCommand.ts` already has team-level bot assignments. What remains missing is a player-facing plan artifact that humans and bots both read: drawn routes, named roles, waypoints, timing, and acknowledgement.
- Destructible/repairable functional base assets already exist. The Battlefield 6 lesson is therefore not "add destruction." It is "make destruction deterministic, tactical, mastered, and readable, then connect it to routes and asset function."
- Demos, spectator seats, leaderboard embryos, skillshot detection, clip recording, bots, creatures, contract/mutator concepts, and maplab tooling remain relevant existing infrastructure.
- There is no generalized objective-parts kit. Carriers, moving zones, planted devices, held objects, token bundles, objective clocks, rotation previews, conversion interactions, escort rails, and score banking are currently separate mode-specific ideas rather than reusable mode machinery.
- There is no surf/jump-course product with tiers, checkpoints, session medals, validated ghosts, and community clubhouse identity. Prior waves recommended pieces of this; it remains a completion target.
- There is no true PASS Time/Grifball sport object with carrier vulnerability, passing, interceptions, goals, court boundaries, ball-carrier HUD, no-build zones, or pass-range assist.
- There is no projectile parry/deflection/interception mechanic. Anabatic already values visible projectiles and skillshots, but players cannot yet treat incoming projectiles as manipulable objects in a first-class way.
- There is no physical cargo negotiation layer: no emote-mediated trust ritual, no visible high-value object that can be guarded, stolen, split, abandoned, or traded outside formal teams.
- There is no security-system infiltration loop: sensors, cameras, lockpicked routes, hacked objectives, guard/intruder asymmetry, or tamper evidence.
- There is no crew-dependency loop where one role moves, another repairs, another shoots, and all three share one physical asset. Bots are teammates; they are not yet crew members inside a player-directed machine.
- There is no curated community-room identity layer: niche room cards, ruleset discovery, regulars, server-specific progression, moderated map pools, or a browser equivalent of surf/KZ/zombie/retake server culture.

## External references consulted

Representative public sources for the exact mechanics being mined:

- Counter-Strike community servers, surf tiers, KZ timers, zombie escape, retakes, niche specialization, low-pressure drop-in play, and Discord-as-clubhouse reality: https://staffd.gg/blog/start-cs2-community-server-discord and https://hummeljail.de/en/cs2-community-game-modes/ and https://oggo.gg/guides/cs2-community-servers
- Counter-Strike community mode population mix and plugin/map prefixes, including bhop, surf, zombie, retake, KZ, minigames, hide-and-seek, 1v1, and aim maps: https://csbepro.com/counter-strike-2/cs2-tools/cs2-community-servers/modes/
- TF2 jump maps, explosive-jump course structure, regeneration, saves, timers, class-specific movement mastery, and community server format: https://steamcommunity.com/sharedfiles/filedetails/?id=203350873 and https://steamcommunity.com/sharedfiles/filedetails/?id=3838599015
- TF2 community modes including Versus Saxton Hale, Freak Fortress, dodgeball, MGE, prop hunt, jump, surf, jailbreak, x10, and Slender Fortress: https://renode.space/blog/team-fortress-2-mvm-and-community-modes
- TF2 PASS Time carrier vulnerability, pass-range HUD reinforcement, goals, catch-up speed boosts, jump pads, no-build zones, and the Scout/Engineer stalemate problem: https://www.austinthouse.com/team-fortress-2-pass-time.html
- Team Fortress Classic concussion grenade jumping, movement-as-emergent-tech, flagrunning, combat Medic versatility, and class speed/weight interaction: https://spuf.org/2013/10/31/five-things-i-miss-from-team-fortress-classic/ and https://giantbomb.com/wiki/Concepts/Grenade_Jumping and https://spuf.org/2013/11/20/playing-the-team-fortress-classic-medic/
- Halo custom games, Grifball iteration, ball-carrier properties, comedy plus competition, Forge clarity, infection variants, honor rules, and community distribution/discovery: https://grifballhub.com/grifball-history/ and https://jeffhuang.com/papers/RuleVariants_CSCW12.pdf and https://grifballhub.com/why-halo-custom-games-still-matter/
- Halo Infinite competitive principles: individual impact, tactical decision making, concise state communication, earned impermanent power, and Strongholds iteration: https://www.halowaypoint.com/news/ranked-competitive-reveal
- Halo objective rules and mode iterations: King of the Hill timing problems, objective clock, consistent ranked hill sequences, Extraction plant/convert scoring, Oddball hold scoring, Assault bomb carrying, Stockpile collection and raid tension: https://www.halowaypoint.com/news/season-2-modes-preview and https://support.halowaypoint.com/hc/en-us/articles/4407649063316-Guide-to-Halo-Infinite-Multiplayer-Game-Mode-Rules and https://www.halowaypoint.com/news/extraction-overview-season-5 and https://gameinformer.com/b/features/archive/2010/04/30/a-day-in-halo-reach
- Splatoon ranked mode anatomy, Splat Zones lockouts, active scoring proposals, moving zones, Tower Control path control, Rainmaker flexible routing, Clam Blitz attack/defense tension, and objective-versus-kill decisions: https://squidboards.com/threads/why-clam-blitz-is-the-best-ranked-mode-and-how-to-fix-the-others.45024/ and https://oceaninksquids.com.au/wp-content/uploads/Toadsili_T_Splatoon_Territory_Control_v1.2.1.pdf and https://automaton-media.com/en/jini-talks-games/20221015-16186/
- Call of Duty Hardpoint predictable rotation, next-hill preview, contested scoring pause, rotation memory, Headquarters defender respawn denial, and offsite play: https://www.callofduty.com/guides/blackops6/modes/call-of-duty-guides-black-ops-6-multiplayer-mode-guide-hardpoint and https://www.callofduty.com/guides/blackops6/modes/call-of-duty-guides-black-ops-6-multiplayer-mode-guide-headquarters
- Unreal Tournament 2004 Onslaught node/link design, concentrated fronts, node teleport logistics, foot-soldier travel cost, link setup variation, parallel path roles, single-node comeback problems, and Assault chokepoint spam: https://beyondunrealwiki.github.io/pages/mapping-for-ons.html and https://gaming.tombstones.org.uk/creating-new-ons-links-part-1/ and https://beyondunreal.com/articles/bu-interviews-psyonix/?page=2 and https://www.beyondunreal.com/articles/unreal-tournament-2004-anniversary-interview/
- PlanetSide 2 lattice/battleground/facility layer model, visible attackable connections, construction friction, active defense over arbitrary mechanics, and bases as player-created complexity: https://www.xanderclauss.com/ld-of-ps2-a-b and https://www.pcgamer.com/planetside-2-war-story/ and https://www.planetside2.com/news/construction-in-2023
- Anthem flight joy versus systemic consequences, world consumption rate, cover invalidation, 3D pathing, party dispersion, memory/streaming cost, and the danger of a best feature not integrated with the rest of the game: https://kotaku.com/how-biowares-anthem-went-wrong-1833731964 and https://www.pcgamer.com/games/third-person-shooter/former-anthem-lead-producer-says-flying-in-biowares-doomed-live-action-shooter-is-proof-of-the-dysfunction-in-its-development-its-anthems-worst-feature-because-the-consequences-of-flying-arent-adequately-taken-into-account/
- Suicide Squad live-service identity mismatch, fluctuating vision, superhero fantasy flattened into gun stats, repetitive missions, traversal/loot conflict, counter/weakness friction, and the cost of genre switching outside studio strengths: https://www.gamedeveloper.com/business/live-service-dissonance-and-toxic-positivity-thwarted-suicide-squad and https://www.pcgamer.com/suicide-squad-kill-the-justice-leagues-forgettable-enemies-empty-missions-and-incongruous-gun-obsession-prove-why-superheroes-and-live-service-do-not-mix/ and https://www.gamespot.com/reviews/suicide-squad-kill-the-justice-league-review-loot-world-order/1900-6418174/
- Redfall immersive-sim/open-world/co-op/live-service mismatch, uncontrolled encounter placement, progression pressure, unclear direction, staffing problems, and expertise drift: https://www.bnnbloomberg.ca/inside-the-making-of-redfall-xbox-s-latest-misfire-1.1927501.amp.html and https://zero1.gg/features/redfall-arkane-austin-live-service-immersive-sim and https://www.pcgamer.com/games/fps/redfall-co-director-harvey-smith-thinks-arkane-never-should-have-been-working-on-a-games-as-a-service-game/
- Hyenas cancellation, extraction/hero/zero-g ambition, saturated-market timing, engine switch, lack of direction, fast multiplayer prototyping value, and hero-role taxonomy: https://www.gamedeveloper.com/business/hyenas-reportedly-hurt-by-design-changes-lack-of-direction and https://www.videogameschronicle.com/news/cancelled-hyenas-was-segas-biggest-budget-game-ever-its-claimed/ and https://screenrant.com/hyenas-game-sega-interview/
- Arc Raiders approachable extraction, social prisoner-dilemma encounters, emotes without voice, dangerous AI pressure, uncertain alliances, safety nets, free loadouts, non-extraction progress, and PvPvE balance: https://kotaku.com/arc-raiders-review-extraction-loot-shooter-embark-2000642198 and https://kotaku.com/arc-raiders-embark-extraction-virgil-watkins-interview-2000639879 and https://www.polygon.com/arc-raiders-pve-pvp-debate/
- Doom: The Dark Ages slow projectile maze, shield charge replacing dash, single context-sensitive shield button, parryable green projectiles, simpler controls enabling harder combat, and horizontal ground movement: https://www.gamedeveloper.com/business/doom-the-dark-ages-financial-fate-rests-on-a-parry-mechanic and https://arstechnica.com/gaming/2025/01/how-doom-the-dark-ages-draws-from-the-90s-doom-games/ and https://www.gamesradar.com/games/fps/doom-the-dark-ages-team-found-new-inspiration-from-the-original-doom-we-play-it-at-the-start-of-every-project/
- Battlefield 6 class return, tactical destruction as player value, deterministic destruction mastery, combat zones inside large maps, destruction persistence, controlled systemic chaos, and Portal/NPC scripting scope: https://www.ea.com/news/battlefield-6-qa and https://www.gamingbible.com/features/battlefield-6-fasahat-salim-interview-520162-20250810 and https://www.ea.com/news/how-battlefield-6-redefined-destruction and https://www.gamesradar.com/games/fps/i-spent-4-hours-playing-battlefield-6-multiplayer-and-speaking-with-the-creators-and-here-are-my-10-biggest-takeaways/
- FBC Firebreak onboarding and mission-structure drop-off, job-kit compromise, manual task friction, static live-service content, progression confusion, and the importance of first-hour clarity: https://www.gamedeveloper.com/business/-commercially-we-were-unsatisfied-with-the-launch-phase-remedy-says-fbc-firebreak-struggled-on-steam and https://www.polygon.com/review/607291/fbc-firebreak-pc-ps5-xbox/ and https://www.gamespot.com/articles/remedy-is-bringing-major-changes-to-fbc-firebreak-after-launch-backlash/1100-6532591/
- Killing Floor 3 wave structure, trader rhythm, sparse objectives, holdout/circulation tension, mutators, boss finale, and the danger of maps that permit one-room camping: https://bloody-disgusting.com/video-games/3891226/killing-floor-3-has-the-foundation-for-a-great-shooter-but-currently-lacks-meat-review/
- Hawked casual extraction, competitive treasure hunting, glyph/puzzle gates, traps usable against monsters and players, traversal routes, team communication, lower entry threshold, and artifact risk choices: https://www.gamedeveloper.com/design/how-hawked-evolves-extraction-shooters-with-treasure-hunts-and-puzzles and https://me.ign.com/en/pc/210831/preview/hawked-hands-on-preview-its-a-less-serious-extraction-shooter
- Synduality Echo of Ada weighted mechs, AI companion support, danger warnings, player reputation, PvE-heavy PvPvE mix, extraction without fixed party matching, free/default chassis, insurance, and bail-out ritual inspiration: https://www.gamerbraves.com/synduality-echo-of-ada-interview-producer-yosuke-futami-discusses-development-and-design-philosophy/ and https://www.pcgamer.com/games/action/synduality-echo-of-ada-review/
- Off the Grid swappable cyberlimbs, targetable limbs, mid-match modularity, extraction beam readability, rarity/toughness economy correction, jetpack movement, and complexity warnings: https://octoberreport.gunzillagames.com/ and https://www.rollingstone.com/culture/rs-gaming/exclusive-neil-blomkamp-off-the-grid-1235137311/ and https://janniklaskeck.github.io/off_the_grid/
- Intruder stealth-first multiplayer, sensors, owner-only alarms, camera rooms, remote charges, lockpicking, vents/windows/ziplines, finger-snapping teammate identification, tamper evidence, and emergent guard/intruder mind games: https://www.indiedb.com/games/intruder/news/intruder-video-series-005-security-and-sensors and https://wiki.superbossgames.com/wiki/index.php/Intruder and https://respawnisland.com/2021/07/14/intruder-early-access-review/
- Due Process planning phase, blueprint/satellite views, team-only drawn lines that appear in first person, player pucks, procedural maps curated into batches, two-story readability failures, and anti-meta generation: http://dueprocess.info/blog/2020/6/11/60-time-travel and https://www.digipen.edu/showcase/news/digipen-dragons-giant-enemy-crab-debut-due-process and https://www.pcgamer.com/due-process-is-a-procedurally-generated-rainbow-six-siege-with-voxels-to-die-for/
- Guns of Icarus pilot/engineer/gunner dependency, repair triage, perfect-information prototype failure, component states, ammo specialization, shared ship consequences, and teamwork as physical necessity rather than a label: https://www.gamedeveloper.com/business/guns-of-icarus-online-post-mortem-part-ii-starting-over and https://gunsoficarus.com/gameplay/classes/ and https://www.gamedeveloper.com/business/postmortem-muse-games-i-guns-of-icarus-alliance-i-
- Sea of Thieves split ship controls, obscured helmsman view, below-deck map, physical treasure, unopenable chests, social cooperation campaigns, horizontal progression, and friendship-preserving access: https://mcvuk.com/development-news/when-we-made-sea-of-thieves/ and https://www.gamedeveloper.com/design/encouraging-collaboration-among-players-in-i-sea-of-thieves-i- and https://www.digitaltrends.com/gaming/sea-of-thieves-return-to-form-for-rare-studi/
- Selaco dense destruction, persistent wreckage, tactical FEAR-like enemy pressure, squad leaders, flanking AI, deliberate pacing, interactive downtime, secrets within secrets, environmental storytelling, and visual interaction language: https://www.digitalfoundry.net/articles/digitalfoundry-2024-selaco-tech-review-a-brilliant-new-shooter-built-on-the-retro-doom-engine and https://www.destructoid.com/despite-its-best-in-class-action-selacos-pacing-is-where-it-truly-shines/ and https://reload-magazine.net/articles/selaco-feb-2025
- Prodeus clean retro level design, abstract combat spaces, native level editor/workshop, moment-to-moment tool priority, modern presentation over pure nostalgia, and community level-design culture: https://egmnow.com/blast-from-the-past-behind-the-rise-of-the-throwback-shooter/ and https://web.archive.org/web/20210829102907/https:/www.onlysp.com/prodeus-interview/ and https://prodeusguide.miraheze.org/wiki/Level_Design_Best_Practices
- Nightmare Reaper roguelite weapon modifiers, projectile pooling, minigame skill trees, procedural plus handmade levels, novelty density, and upgrade-default friction: https://80.lv/articles/nightmare-reaper-how-an-indie-studio-created-a-retro-inspired-fps-game and https://www.pcgamer.com/nightmare-reaper-is-a-pretty-dang-cool-roguelite-looter-shooter-retro-fps/ and https://www.superjumpmagazine.com/nightmare-reaper-throws-everything-and-the-kitchen-sink-at-the-boomer-shooter/
- Blood West readable stealth AI states, noise/vision uncertainty, multiple passages, patrol observation, sorties, curses, looting, inventory friction, flat intensity, and stealth/action tension: https://www.respawnstation.com/2023/10/blood-west-producer-interview/ and https://therhyswyrill.github.io/reviews/blood-west/ and https://www.theplayeristhething.com/p/blood-west-full-release-re-review
- Boltgun purity of vision, immediate action, retro aesthetic with modern feel, chainsword movement pull, weapon/enemy/level fidelity, flow chaining, and loud readable feedback: https://www.pcgamer.com/as-someone-who-grew-up-playing-doom-and-quake-warhammer-40k-boltgun-is-like-returning-home/ and https://mcvuk.com/business-news/when-we-made-warhammer-40000-boltgun/ and https://www.wargamer.com/warhammer-40k-boltgun/retro-inspiration
- Necromunda: Hired Gun movement/loot mismatch, fixed-point utility failure, overpowered takedown loop, stat-loot dilution of weapon identity, unused wallrunning, floaty movement, and enemy AI failing to exploit player mobility: https://www.pcgamer.com/necromunda-hired-gun-review/ and https://bit-tech.net/features/gaming/pc/necromunda-hired-gun-and-the-problem-of-loot-in-shooters/1/ and https://www.polygon.com/reviews/22523154/necromunda-hired-gun-review-warhammer-40k/
- Borderlands 4 double jump, glide, dash, fixed-point grapple, movement focus, seamless world tradeoffs, boss positioning pressure, loot identity, and the risk that advertised traversal does not become the best tactical option: https://www.videogameschronicle.com/review/borderlands-4-review/ and https://www.gamesradar.com/games/borderlands/borderlands-4-review/ and https://www.forbes.com/sites/paultassi/2025/09/11/borderlands-4-review-an-orange-drop-among-greens/
- Mecha Break 6v6 fuel-managed aerial movement, weak mode/map influence, extraction loot segregation, mod tradeoffs, marketplace/pay-to-win perception, AI compartmentalization, extraction convergence, and unlock-grind removal: https://www.pcgamer.com/games/third-person-shooter/mecha-break-review/ and https://www.gamesradar.com/games/third-person-shooter/mecha-break-review/ and https://gamerant.com/how-mecha-break-listening-to-player-feedback-beta-striker-changes/

## Executive answer

The seventh wave adds a new strategic phrase: **bounded authored replayability**.

The first six waves established coordination, interaction taxonomy, re-entry, scarcity, PvPvE banking, accessible mastery density, and functional base wars. This wave says the next multiplier is not more raw systemic scope. It is a small set of reusable, authored, legible variations that communities can learn, remix, master, and return to:

1. **Community longevity comes from niche mastery plus a clubhouse, not breadth.** CS surf/KZ/zombie/retake servers, TF2 jump/dodgeball/VSH servers, and Halo custom games endure because each niche is understandable, improvable, socially anchored, and drop-in friendly. A browser game can beat them on entry friction, but only if rooms have strong identities rather than generic mode labels.
2. **Objective quality is state-machine legibility.** Hardpoint, Headquarters, Extraction, Strongholds, Oddball, Tower Control, Rainmaker, Clam Blitz, Onslaught, and Stockpile all prove that players need to know what changed, where to go next, what can be contested, what can be converted, and when the state will move. The objective itself should force movement and create windows of reaction.
3. **Anabatic already has enough named modes.** The missing product is a generalized objective-parts kit and better presentation. More labels would make the problem worse. Carriers, moving zones, devices, tokens, passes, conversions, rotation previews, and objective clocks should become shared machinery inside the ModeModule seam.
4. **Physical dependency beats assigned teamwork.** PASS Time, Guns of Icarus, and Sea of Thieves make cooperation necessary through vulnerability, distributed controls, obscured information, repair triage, and physical objects. This is more interesting than class icons or command menus.
5. **Modern winners bound chaos.** Arc Raiders uses safety nets and social ambiguity. Doom: The Dark Ages uses fewer controls and slower heavier projectiles. Battlefield 6 uses deterministic tactical destruction and combat zones. The lesson is controlled consequence, not maximal simulation.
6. **Modern failures are identity and progression mismatches.** Anthem, Suicide Squad, Redfall, Hyenas, Mecha Break extraction, and Necromunda all warn that movement or worldbuilding cannot survive when loot, hero structure, marketplace power, or live-service expectations fight the core fantasy.
7. **Boomer/immersive indies prove density beats sprawl.** Selaco, Prodeus, Boltgun, and Blood West show that interactive spaces, clear feedback, deliberate pacing, authored secrets, readable AI states, and functionally distinct weapons outperform procedural filler and random stat noise.

## Wave-specific patterns

### 1. Community modes are small complete loops, not miniature versions of the main game

**What they prove.** Surf, KZ, bhop, jump, zombie escape, retakes, MGE, dodgeball, prop hunt, infection, Grifball, and deathrun are not successful because they approximate the parent game. They are complete loops with their own mastery, social posture, and session rhythm.

Surf and KZ are low-pressure craft communities. Retakes are compressed clutch practice. Zombie escape is a group migration ritual. TF2 jump is movement mastery with infinite retries. Dodgeball is a tiny projectile-interaction sport. Grifball is one-sentence understandable sport violence. Infection is a social avalanche.

**Current overlap.** Anabatic already has duel, rabbit, headhunt, flagrun, gungame/igun modifiers, bots, demos, and mastery-oriented movement. It lacks the packaging and specialized object design that would make these feel like destination communities rather than rules toggles.

**Import for Anabatic.**

- **S - niche room cards.** Rooms should advertise a sharp fantasy: "ski course", "midair disc duel", "zombie migration", "sport court", "retake drill", "bot war", not just `dm` or `ctf`.
- **S - mastery clubhouse loop.** Every niche room needs a reason to return: session best, course tier, role medal, validated replay, personal ghost, or visible regulars.
- **A - compressed practice rounds.** Retake-like drills can teach objective combat in 60-second rounds without tactical lethality.
- **B - social infection variant.** Rabbit already proves Anabatic can host unusual damage rules; infection could reuse that mode-rule confidence.

**Do not import.**

- A server browser full of undifferentiated rooms.
- Raw workshop chaos without validation, curation, or anti-abuse gates.
- Community modes that require exact player counts or voice coordination to function.

### 2. Objective modes are a parts kit, not a pile of labels

**What they prove.** Hardpoint rotates a scoring zone on a predictable timer and previews the next location. Headquarters makes possession costly by disabling defender respawns. Halo Extraction creates plant, defend, interrupt, convert, score, relocate. Oddball makes holding the object score but strips normal power. Stockpile makes carried objects accumulate risk before a scheduled bank. Tower Control moves along a fixed path. Rainmaker moves along a flexible route. Clam Blitz makes collection, assembly, delivery, and defense simultaneous decisions.

These are combinations of a small parts list:

- held object versus zone versus device
- fixed path versus free route versus rotating site
- hold scoring versus delivery scoring versus conversion scoring
- objective clock versus match clock
- previewed next state versus hidden next state
- carrier burden versus carrier power
- active scoring versus passive ownership
- interruption versus conversion versus destruction
- banked progress versus live score

**Current overlap.** Anabatic already uses pieces of this space: rabbit carrier rules, headhunt live tokens, ctf flags, flagrun circuit, conquest nodes, gem banking, and ModeModule-owned bot objectives. It does not yet treat the parts as reusable machinery.

**Import for Anabatic.**

- **S - Objective Parts Kit.** Define reusable mode primitives: carrier, zone, device, token bundle, escort rail, score clock, rotation preview, conversion channel, bank event, objective spawn.
- **S - objective clock.** A match timer should pause or behave differently when the objective is inactive, if the mode depends on objective uptime. Halo identified the flat-ending problem directly.
- **S - next-state preview.** Rotating objectives need a visible next location before activation. This creates rotation play and prevents the mode from feeling random.
- **A - active scoring.** Passive zone ownership causes lockouts. Require a vulnerable action, carried resource, or moving object to convert control into score.
- **A - conversion over destruction.** Devices that can be flipped create longer contested states than devices that simply die.

**Do not import.**

- Ten one-off modes implemented as separate special cases.
- Hidden objective state that only the server understands.
- Pure memorized rotation as the only skill; predictable rotation should create positioning decisions, not exclude improvisers.

### 3. Sport objects force cooperation through vulnerability and information

**What they prove.** PASS Time deliberately made the ball carrier unable to use weapons, added pass-range HUD indicators, speed boosts, jump pads, no-build zones, and multiple goals to stop Scout solo runs and Engineer stalemates. Grifball works because the carrier is the unique player, the court is simple, the weapons create matchups, and the goal is understandable in one sentence. Knockout City and Roller Champions, covered in wave six, reinforce that passing, catching, possession, and movement depth must all reinforce each other.

**Current overlap.** Rabbit is close in spirit but not a sport. CTF flags are carried objects but not passable sport balls. `ballSim` proves cheap deterministic ballistic object replication, yet it currently belongs to ambient creatures.

**Import for Anabatic.**

- **S - JACK sport object.** A neutral object that can be carried, thrown, intercepted, and scored. Carrier cannot fire or has strongly reduced combat power.
- **S - pass visibility.** Teammates in plausible pass range need a visible affordance. This is not aim assist; it is coordination literacy.
- **A - catch-up geometry.** Jump pads, ski slopes, and speed gates should let defenders catch runners without giving the carrier free speed.
- **A - court boundaries and reset rules.** Sports need immediate out-of-bounds/stall resolution. Tribes-scale open terrain otherwise turns every play into a chase with no shape.
- **B - Grifball microcourt.** A tiny melee/projectile sport arena is cheap, social, clip-rich, and bot-testable.

**Do not import.**

- A carrier who is both fully armed and faster than everyone else.
- Engineer-style static defense that can lock the court without a counter.
- Passing that requires perfect manual timing before basic coordination is readable.

### 4. Onslaught and PlanetSide are front-shape lessons more than scale lessons

**What they prove.** Onslaught concentrates combat around one or two attackable nodes, uses node ownership as teleport/respawn logistics, and uses link layouts to change where fronts form. Smaller maps and fewer nodes often played better. A single lane into the core creates exciting final stands but miserable comebacks. Parallel links naturally split players into attackers, defenders, and blockers.

PlanetSide separates the continent-wide lattice, the battleground between bases, and the facility itself. The lattice answers whether a base is attackable; the terrain answers how the fight approaches; the base answers close combat. Its designers explicitly warned that base mechanics should not compete with players. Shields, generators, and arbitrary locks have a place, but active defense by players should be the real obstacle.

**Current overlap.** Anabatic already has the lattice, node-linked spawns, autonomous build/raze logic, bot assignments, and command-map node display. Missing pieces are link-layout variety, front narration, transport/teleport logistics, multiple front roles, and base layouts that produce multiple player-driven solutions.

**Import for Anabatic.**

- **S - front legibility.** The command map and HUD should answer: which node is actionable, who is attacking, where the next front will form, and what losing it unlocks.
- **A - link setup rotation.** The same territory map can host multiple lattice link graphs. Small layouts for low population, parallel layouts for high population.
- **A - blockers as a real role.** Not every player must capture. Interdicting movement between nodes should be legible and rewarded.
- **A - simple base rules, complex player use.** Avoid stacking shields/generators/locks as mandatory chores. Make bases simple enough that players create complexity through defense, routes, repair, and timing.
- **B - low-intensity construction pockets.** PlanetSide construction warns that player-built bases can be tedious, but small authored construction sockets could create meaningful off-front play if attackers enjoy fighting them.

**Do not import.**

- Persistent continental scale.
- Mandatory mechanic-gates before players can fight players.
- Huge empty travel distances for foot soldiers.
- A single-default lattice that players never see varied.

### 5. Tactical infiltration converts coordination into artifacts

**What they prove.** Intruder creates mind games through sensors, owner-only alarms, camera rooms, lockpicks, vents, windows, ziplines, remote charges, and tamper evidence. Guards look for opened doors, missing packages, broken windows, dead teammates, and partial hacks. Intruders win through route selection and information denial rather than raw aim.

Due Process proves that planning becomes real when it leaves artifacts: team-only drawn lines on a map appear in first person, and player pucks communicate intent. It also proves raw procedural generation is not enough. Good procedural output must be curated, readable, and built from authored spatial grammar.

**Current overlap.** Anabatic has a command map, team bot assignments, base assets, deployables, sensor-like spot sharing for bots, and destructible/repairable infrastructure. It lacks shared planning ink, human-readable tamper evidence, security systems, and infiltration objectives.

**Import for Anabatic.**

- **S - plan ink.** Let players place a small number of team-visible arrows/lines on the command map. Render simplified versions in-world as floor ribbons or directional chevrons. Cheap, high coordination value.
- **A - tamper evidence.** Base assault should leave readable evidence: opened panel, broken shield emitter, hacked terminal progress, missing cargo, disabled sensor.
- **A - security sensor deployable.** A sensor that privately alerts its owner or team when crossed creates information warfare without wallhack cheating.
- **A - infiltration contract.** Attackers hack/steal/disable; defenders patrol, sensor, repair, and respond. Bots can fill guard posts at low population.
- **B - curated procedural bunker rooms.** Generate small interior assault layouts from authored chunks, then validate them. Never ship raw random layouts as competitive core.

**Do not import.**

- One-hit tactical lethality as baseline.
- Exact synchronized team execution as a requirement.
- Multi-floor blueprint confusion. Verticality needs spatially readable representation or it becomes noise.
- Cameras that give perfect ubiquitous information.

### 6. Crew games create roles through dependency, not icons

**What they prove.** Guns of Icarus works because pilot, engineer, and gunner are physically interdependent. The pilot cannot benefit from guns if engineers cannot keep them alive; gunners cannot hit if the pilot cannot position; engineers need information and routing. Its prototype also warned that repair triage fails if players lack readable information about component states.

Sea of Thieves deliberately splits ship controls, obscures the helm view, places the map below deck, and makes treasure a physical object. Horizontal progression keeps friends together. Cooperation is embedded in object layout and friction, not enforced by a class menu.

**Current overlap.** Anabatic has repairable base assets and bot teammates, but no physical crewed asset that several players must operate together. Vehicles are not core. This is good: the lesson should be applied to bases and deployables before vehicles.

**Import for Anabatic.**

- **A - asset crewing.** A forward bastion can have separate interactions: power routing, repair, shield projection, sensor scan, and weapon calibration. One player can technically do all of them, but not simultaneously under pressure.
- **A - visible component triage.** Damage states need priority, consequence, and time-to-failure readouts. Hidden damage makes engineering miserable.
- **A - physical split of information.** The person using a weapon or sensor should not automatically see everything the navigator/repairer sees. This creates communication without forced voice.
- **B - bot crew hands.** Bots can hold a station or perform simple repair when ordered, but players should remain the decision-makers.

**Do not import.**

- A vehicle that is useless without a full crew at low population.
- Role lock-in that prevents solo players from participating.
- Perfect-information engineering UI that removes triage.

### 7. Extraction is evolving toward social ambiguity and safety nets

**What they prove.** Arc Raiders made extraction approachable through free loadouts, non-extraction progress, safe pockets, strong AI pressure, emote-mediated trust, and uncertain alliances. Hawked lowered the threshold with treasure-hunt puzzles, glyphs, traps, traversal, and playful tone. Synduality made an AI companion provide danger awareness and let cooperation with strangers be the default. Off the Grid shows the appeal of mid-match modular abilities and highly visible extraction beams, but also the complexity and economy risk.

**Current overlap.** Prior waves already recommended extraction-lite cargo without hardcore gear fear. This wave sharpens the missing social and safety-net pieces.

**Import for Anabatic.**

- **S - progress even on failure.** Contracts, mastery medals, and session objectives should advance without requiring successful extraction every time.
- **S - visible extraction ritual.** If cargo extraction exists, the beam/noise/progress should be legible to everyone nearby. Extraction should create a conflict window, not a UI surprise.
- **A - trust emotes and object signaling.** Players need a nonverbal way to offer cooperation, show cargo, back off, or propose splitting a fight.
- **A - free baseline kit.** A zero-risk loadout keeps participation possible after failure. It must be viable but not optimal.
- **B - AI reputation/danger hints.** A companion or suit advisor can warn that a route is hot or a player/bot group is hostile. This should be imperfect intelligence, not omniscience.

**Do not import.**

- Marketplace power or pay-to-win extraction gear.
- Full inventory-loss gear fear.
- Permanent stat mods that leak into core arena modes.
- Complex limb/module swapping that overwhelms the base control scheme.

### 8. Live-service failures are identity failures before they are content failures

**What they prove.** Anthem's flight felt incredible but invalidated terrain, cover, enemy design, party cohesion, streaming, and mission structure. Suicide Squad flattened distinctive characters into gun-stat carriers and repetitive live-service missions. Redfall stretched immersive-sim values across co-op, open-world scale, and progression systems the studio was not built to deliver. Hyenas had promising zero-g prototyping but no durable direction, then died to saturation, engine change, and caution. FBC Firebreak had a technically successful launch but lost players to onboarding confusion, static missions, and unclear kit value.

**Current overlap.** Anabatic's identity is stronger than most of these: movement-first projectile combat in a browser with bots, bases, and fast access. The risk is not lack of identity. The risk is diluting it with extraction loot, permanent power, too many verbs, or live-service progression that does not reinforce mastery.

**Import for Anabatic.**

- **S - identity filter.** Any feature must answer: does it make skiing/projectiles/objective coordination better? If it mainly adds inventory, stats, or menu progression, reject it.
- **S - consequence integration test.** A movement feature must be tested against cover, map flow, AI, replication, party cohesion, low-end rendering, and clip readability before adoption.
- **A - first-hour clarity.** New modes must explain the goal visually in the first minute. FBC Firebreak shows that a good core loop can still fail if the first hour is confusing.
- **A - bounded live variation.** Rotating objectives, mutators, and room cards are live variation. Permanent stat treadmills are not required.

**Do not import.**

- Gun-stat loot as the center of progression.
- A battle-pass content treadmill.
- Feature additions because a genre trend demands them.
- A character or vehicle fantasy that movement/core combat cannot support.

### 9. Doom: The Dark Ages and Battlefield 6 show how to bound modern systemic power

**What they prove.** Doom: The Dark Ages slows projectiles, makes them bigger and harder hitting, then gives one context-sensitive shield button multiple coherent uses. Fewer controls enable more demanding combat because players fight enemies rather than inputs. Horizontal projectile mazes replace some vertical complexity without reducing depth.

Battlefield 6 treats destruction as tactical value: remove cover, open a route, drop a floor, reshape a point. Crucially, destruction is deterministic enough to be learned. Random debris chaos would be spectacle without mastery. Combat zones inside large maps also matter: each mode gets spaces shaped for its scale instead of dropping every mode into the whole map.

**Current overlap.** Anabatic already has slow visible projectiles, explosive movement, destructible/repairable base assets, and authored maps. It lacks first-class projectile interaction and deterministic route-opening/destruction rules.

**Import for Anabatic.**

- **S - projectile interaction lab.** Test blocking, deflecting, catching, detonating, or redirecting exactly one projectile family first. The interaction must have clear ownership, timing, and counterplay.
- **S - deterministic tactical destruction.** Any destructible piece should break the same way for the same cause, create a readable route/cover change, and persist long enough to matter.
- **A - combat-zone composition.** Large maps need smaller named arenas or mode-specific lanes. Conquest, sport, duel, and wave defense should not all use identical space.
- **A - fewer-context controls.** If projectile interaction or repair is added, prefer a context-sensitive interaction verb over more simultaneous buttons.

**Do not import.**

- Full freeform destruction.
- Random collapse outcomes as core competitive mechanics.
- More controls to solve problems that should be solved by better context.
- Enemy projectile spam without readability budgets.

### 10. Boomer and immersive indies prove density, pacing, and weapon identity beat stat noise

**What they prove.** Selaco combines dense destruction, tactical enemy pressure, squad leaders, deliberate downtime, secrets, and interactive environmental storytelling. Prodeus treats abstract combat spaces and community level design as strengths. Nightmare Reaper throws systems at the wall, but its strongest warning is that novelty and random weapon modifiers can overwhelm clarity. Blood West shows stealth AI must communicate detection state and patrol pressure clearly; its weaknesses show what happens when intensity never varies and inventory friction dominates. Boltgun succeeds through purity, immediate action, strong feedback, and a movement pull that chains encounters. Necromunda shows the inverse: stat loot dilutes weapon identity, takedowns become optimal cheese, movement verbs go unused, and AI fails to pressure the mobile player. Borderlands 4 shows movement additions can energize combat, but fixed-point grapple and exposed aerial movement may fail to become the best tactical option.

**Current overlap.** Anabatic has strong weapon identity and projectile interactions already, plus secrets/easter eggs are less important than multiplayer objective flow. The main lesson is discipline: dense, readable, functionally distinct interactions beat numeric variation.

**Import for Anabatic.**

- **S - interaction density over item count.** A smaller number of interactable objects, enemy behaviors, and objective states is better than dozens of statistically different guns.
- **S - weapon role preservation.** New weapons or mutators must not blur the spinfusor/explosive/projectile ecosystem into random stat variants.
- **A - downtime as pacing.** Wave defense, extraction, and conquest need regrouping valleys. Constant pressure flatten tactics.
- **A - readable AI state.** If stealth, patrol, or guard behavior is added, players need to know whether they are unseen, suspected, hunted, or no longer pursued.
- **B - secrets inside multiplayer spaces.** Hidden routes, reactive props, and small environmental jokes can create clubhouse culture without affecting balance.

**Do not import.**

- Random stat loot as a substitute for weapon function.
- Procedural filler maps.
- Takedown invulnerability or one-button optimal combat loops.
- Movement verbs that levels and enemies do not require or respond to.

## Concrete content menu

### S-tier pilots

| Priority | Import | Why it fits Anabatic | Main cost / falsifier |
| --- | --- | --- | --- |
| S | Objective Parts Kit | Turns existing mode breadth into reusable machinery inside ModeModule | Requires careful protocol and bot-goal design |
| S | Rotating hill with preview + objective clock | Forces rotation, works with bots, cheap state replication | Must avoid passive lockout and random-feeling movement |
| S | Plan ink on command map | Converts existing tactical display into shared coordination artifact | Abuse/spam control and in-world readability |
| S | Niche room cards | Browser advantage becomes community identity rather than anonymous mode list | Needs room metadata, rotation, and regular-player surface |
| S | Ski/jump course clubhouse | Perfect fit for movement mastery, demos, ghosts, low-population play | Needs validated checkpoints and course authoring rules |
| S | JACK sport object | Uses projectile/ballistic authority culture and creates social non-CTF objective play | Requires pass/carrier/goal rules, not just physics |
| S | Projectile interaction lab | Natural extension of visible projectile combat and skillshot culture | High balance risk; start with one projectile family |
| S | Deterministic tactical destruction sockets | Builds on existing destructible/repairable assets and movement routes | Must prove replication, readability, and cost |
| S | Extraction failure progress | Keeps extraction-like tension without hardcore gear fear | Needs meaningful session progression that is not permanent power |

### A-tier builds

| Priority | Import | Why it fits Anabatic | Main cost / falsifier |
| --- | --- | --- | --- |
| A | Plant/convert extraction device | Creates post-plant retake drama and contested channel play | Needs compact arena or strong respawn logic |
| A | Active scoring anti-lockout rules | Fixes passive zone stalemates before they exist | Requires careful scoring UX |
| A | Link-layout rotation in conquest | Reuses existing lattice while changing front shape | Map authoring and bot validation cost |
| A | Security sensor deployable | Fits base infiltration, deployables, and information warfare | Wallhack/privacy/counterplay balance |
| A | Tamper-evident base states | Makes infiltration readable and creates detective play | Requires state/event presentation discipline |
| A | Asset crew triage | Turns repairable bases into teamwork machines | Must not require exact crew composition |
| A | Trust emotes/cargo signaling | Browser-accessible social negotiation without voice dependence | Moderation and clarity cost |
| A | Free baseline kit | Keeps extraction/PvPvE participation possible after failure | Must not become optimal default |
| A | Combat-zone map composition | Lets large maps host multiple scales intentionally | More authored design cost |
| A | Readable AI detection states | Enables stealth/guard modes without confusion | AI presentation and bot consistency work |

### B-tier experiments

| Priority | Import | Why it fits Anabatic | Main cost / falsifier |
| --- | --- | --- | --- |
| B | Grifball microcourt | Cheap, social, clip-rich, bot-testable | Needs melee/impact rules worth repeating |
| B | Retake drill ladder | Teaches objective combat in compressed rounds | Requires authored plant/device scenarios |
| B | Zombie escape migration | Strong community ritual and crowd movement spectacle | Needs creature/infection authority and route design |
| B | Versus boss mode | Rabbit rules prove asymmetric legal-target logic is possible | Boss fun depends on movement/power balance |
| B | Curated procedural bunker rooms | Anti-meta tactical variety | Validation/readability cost is high |
| B | Secrets inside multiplayer maps | Clubhouse flavor and exploration culture | Must not hide core balance power |
| B | AI companion danger hints | Helps solo extraction/PvE orientation | Must remain imperfect and non-intrusive |
| B | Link-specific blockers medal | Rewards interdiction rather than capture only | Needs truthful attribution and anti-farm rules |
| B | Construction sockets | Low-intensity off-front play | PlanetSide warns it can be tedious and frustrating |

### C-tier / mostly avoid

| Priority | Anti-import | Reason |
| --- | --- | --- |
| C | Permanent stat loot treadmill | Dilutes weapon identity, fragments players, contradicts browser pickup play |
| C | Marketplace-powered extraction gear | Pay-to-win perception and power asymmetry poison social trust |
| C | Free unlimited flight | Anthem proves it consumes terrain, cover, enemy design, party cohesion, and streaming budget |
| C | Full crew-required vehicles | Low-population hostile and duplicative before base crewing works |
| C | Raw procedural competitive maps | Due Process shows curation/readability are mandatory |
| C | Perfect-information security cameras | Removes infiltration mind games and creates passive surveillance dominance |
| C | Random collapse/destruction | Battlefield 6 chose deterministic tactical destruction because mastery needs cause and effect |
| C | Random gun-stat variants | Necromunda/Nightmare Reaper warn that item noise weakens functional weapon identity |
| C | Live-service battle-pass pressure | Identity mismatch and content treadmill risk dominate the benefit |
| C | Exact-role tactical coordination | Browser drop-in sessions cannot depend on voice, composition, and synchronized execution |

## Mode and feature sketches

### 1. Objective Foundry

**Core.** Build reusable objective primitives inside the ModeModule seam: carrier object, capture zone, moving zone, plantable device, token bundle, escort rail, conversion channel, rotation preview, objective clock, bank event.

**Why now.** Anabatic already has too many named modes for each to stay special-case forever. A parts kit turns existing breadth into a platform.

**Cold start.** Bots receive objectives through the module's `objectiveFor` seam. Creature interference is optional.

**Falsifier.** If primitives cannot express rabbit, headhunt, ctf, and one new rotating zone mode cleanly, the abstraction is wrong.

### 2. Circuit Hill

**Core.** A scoring zone rotates between authored positions. Current zone, contested state, next-zone preview, and objective clock are always visible. Control alone does not score; a team must channel, carry a spark into the zone, or defend a moving beacon.

**Lesson base.** Hardpoint rotation, Headquarters stakes, Splat Zones lockout criticism, Halo objective-clock iteration.

**Fit.** Strong bot readability, low replication cost, direct movement rotation play.

**Falsifier.** If players ignore rotation and treat it as TDM, the objective is not valuable enough or the terrain does not reward early rotation.

### 3. JACK Court

**Core.** Neutral ball, carrier disarmed, pass/steal/intercept, one or three goals, jump pads/ski gates for catch-up, no-deploy zone near goals. Court boundary resets stalls.

**Lesson base.** PASS Time, Grifball, Knockout City, Roller Champions.

**Fit.** Sport-object depth, social play, clip generation, projectile/movement mastery.

**Falsifier.** If the optimal play is solo skiing with no passes, carrier vulnerability and catch-up geometry failed.

### 4. Plan Ink

**Core.** Open the command map, draw up to a small budget of team arrows/lines, place one role puck per player. In-world, teammates see low-intensity chevrons or ribbons only when close to the planned path.

**Lesson base.** Due Process planning artifacts, Ground Branch insertion planning, Anabatic command map.

**Fit.** Cheap coordination multiplier; helps humans and bots share intent without voice.

**Falsifier.** If players use it as graffiti or ignore it, reduce clutter, enforce expiry, and test whether routes need mechanical meaning.

### 5. Device Retake

**Core.** One team starts with a device planted or a hack underway. Defenders/attackers fight a compact 60-120 second conversion round. Then sides or sites rotate.

**Lesson base.** CS retakes, Halo Extraction, bomb postplant rituals.

**Fit.** Compressed objective mastery, browser session length, bot fill.

**Falsifier.** If rounds become spawn-camp repetition, site geometry and respawn rules are wrong.

### 6. Bastion Crew

**Core.** A forward base asset has separate power, repair, sensor, and weapon stations. One person can cycle between them, but pressure makes sharing valuable. Bots can occupy simple stations on command.

**Lesson base.** Guns of Icarus repair triage and Sea of Thieves split controls.

**Fit.** Uses existing repairable base assets before risking vehicles.

**Falsifier.** If one player can optimally do everything alone, station friction and information split are too weak.

### 7. Sensor Heist

**Core.** Intruders steal cargo or hack a terminal. Guards place sensors, watch limited cameras, repair tampered systems, and read evidence. No perfect wallhacks; information is local, decaying, and deniable.

**Lesson base.** Intruder, Blood West readable detection, Splinter-cell-adjacent stealth without lethal milsim.

**Fit.** Base assets, deployables, projectile nonlethal tools, bots as guards.

**Falsifier.** If direct combat is always easier than infiltration, objectives need time, noise, or reward shaping.

### 8. Raider Ritual

**Core.** Players collect visible cargo, choose when to trigger a loud extraction beam, and can use emotes/object signals to negotiate with nearby strangers. Failure still advances contracts/mastery; successful extraction pays session prestige and room score.

**Lesson base.** Arc Raiders social ambiguity and safety nets, Hawked casual treasure hunting, Off the Grid extraction beam readability.

**Fit.** PvPvE pressure, social clips, no hardcore inventory loss.

**Falsifier.** If everyone always shoots on sight, incentives do not reward cooperation or uncertainty enough.

### 9. Break Route

**Core.** Certain walls/floors/covers are deterministic destruction sockets. Destroying one opens a route or removes cover in a predictable way; repair crews can restore some states at cost.

**Lesson base.** Battlefield 6 tactical destruction, Selaco persistent interactive wreckage, existing Anabatic base repair.

**Fit.** Movement-route manipulation, base warfare, mastery through cause and effect.

**Falsifier.** If players cannot predict the result before breaking it, it is spectacle rather than tactics.

### 10. Course Club

**Core.** A room identity built around movement courses: ski routes, concussion/jet routes, projectile-jump obstacles, checkpoints, tiers, session medals, validated ghosts, and rotating featured courses.

**Lesson base.** CS surf/KZ, TF2 jump, defrag, Neon White/I Am Your Beast mastery loops.

**Fit.** Browser drop-in mastery, low-population resilience, demos and leaderboards already have embryos.

**Falsifier.** If courses are only offline practice with no social/room identity, the clubhouse layer failed.

## Strongest anti-import lessons

1. **Do not let progression fight the fantasy.** Suicide Squad, Anthem, Redfall, Mecha Break extraction, and Necromunda all show different versions of the same failure: the core fantasy becomes a shell for loot, stats, or live-service structure.
2. **Do not add movement without integrating consequences.** Free flight or fixed-point grapple can feel good in isolation while invalidating terrain, cover, enemy behavior, or tactical choice.
3. **Do not confuse item count with depth.** Prodeus/Boltgun weapon purity and Necromunda loot failure point in opposite directions. Functional difference matters; stat noise does not.
4. **Do not make mechanics the enemy.** PlanetSide's lesson is direct: players should fight players, not a stack of arbitrary shield/generator chores.
5. **Do not ship passive objectives.** Splat Zones lockouts and Halo hill iteration warn that ownership without active burden produces stalemates and flat endings.
6. **Do not depend on exact social composition.** Guns of Icarus dependency is powerful because it is physical, but Anabatic cannot require full crews in a browser drop-in game.
7. **Do not ship raw procedural chaos.** Due Process succeeded only when generation became curated, legible, and grounded in authored room grammar.
8. **Do not make extraction punitive enough to suppress experimentation.** Arc Raiders and Synduality show safety nets; hardcore inventory loss remains an anti-import.
9. **Do not add surveillance without counterplay.** Sensors and cameras must be local, destructible, deniable, and readable or they become wallhack infrastructure.
10. **Do not expand scope because live service demands it.** FBC Firebreak and Redfall show that first-hour clarity and focused evolution matter more than upfront breadth.

## Sequenced pilot ladder

1. **Objective audit first.** Inventory rabbit, headhunt, ctf, flagrun, conquest, gems, gungame, and igun as objective-state machines. Identify which primitives are duplicated and which are missing.
2. **ModeModule objective-parts pilot.** Implement exactly one reusable primitive beyond conquest: rotating zone with preview, objective clock, contested state, and bot objective provider. Prove it in offline and online tests.
3. **Plan ink prototype.** Small line budget, team-only replication, expiry, in-world chevrons. This is cheap and tests whether coordination artifacts matter before building bigger tactical modes.
4. **Course Club packaging.** Reuse demos/replay validation and mastery-trial ideas. Build course identity, tiers, session medals, and room cards before attempting full UGC.
5. **JACK sport prototype.** One court, one ball, pass/carrier/goal rules. Bots only need basic chase, receive, defend, and score logic for the pilot.
6. **Projectile interaction lab.** Pick one projectile family and one interaction, such as shield deflect or midair shot-down. Measure counterplay, readability, and clip value.
7. **Deterministic destruction socket.** One wall/route/cover object with a fixed cause/effect state machine. Validate replication, repair interaction, navigation, and performance.
8. **Device retake drill.** Once conversion and compact objective rounds exist, build the 60-second practice ladder.
9. **Raider ritual.** Add visible cargo, extraction beam, failure progress, and trust emotes in a bounded PvPvE contract.
10. **Sensor heist or Bastion Crew.** Only after plan ink, tamper state, and bot command presentation exist.

## Validation additions for seventh-wave imports

Every pilot needs a falsifier tied to Anabatic's architecture:

- **Wire cost:** objective events should be edges and committed state, not continuous streams.
- **Bot validity:** bots must understand the objective well enough to expose broken geometry and produce pressure at one human player.
- **Drop-in comprehension:** a guest should understand the goal from the HUD/world within one minute without reading text.
- **Rotation proof:** rotating objectives must measurably move combat across the map rather than collapse into one hallway.
- **Anti-lockout proof:** the leading team must have a vulnerable action or upkeep burden; passive ownership cannot be sufficient forever.
- **Counterplay proof:** projectile interaction, sensors, destruction, and carrier mechanics all need an explicit defender answer.
- **Low-end cost:** destruction, decals, course ghosts, sensors, and objective markers must respect browser/mobile budgets.
- **Clip proof:** at least one auto-detectable moment per mode: interception, conversion steal, extraction escape, route break, long pass, overtime hold.
- **Cold-start proof:** one player plus bots/creatures must produce a real session, not a waiting room.
- **Abuse proof:** plan ink, trust emotes, sensors, physical cargo, and room cards need expiry, rate limits, and moderation surfaces.
- **Regression proof:** existing ctf/rabbit/conquest/headhunt behavior must survive extraction into shared primitives; scenario tests should compare mode outcomes before and after.

## Bottom line

The seventh wave does not argue for more shooter features in the abstract. It argues for **bounded authored replayability**: a compact objective-parts platform, strong room identities, visible planning artifacts, sport-object vulnerability, deterministic tactical destruction, safe social extraction rituals, and dense readable interactions.

Anabatic already owns the hard parts that usually kill these ideas: server authority, bots, creatures, demos, spectator seats, mode breadth, a conquest lattice, repairable base assets, projectile culture, and browser access. The gap is not foundational technology. The gap is packaging and generalization.

The sharpest next move is therefore not another isolated mode label. It is the Objective Parts Kit plus one proving mode, most likely a rotating hill with preview and objective clock. In parallel, Plan Ink and Course Club can test the two social pillars that community shooters prove matter most: shared intention and niche mastery. If those three work, JACK sport, projectile interaction, extraction rituals, sensor heists, and crewed bastions become expansions of a coherent platform rather than a pile of borrowed features.
