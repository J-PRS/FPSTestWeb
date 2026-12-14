# Sixth-wave shooter future-content dig - Anabatic

**Date:** 2026-12-14  
**Status:** research menu, not an implementation plan  
**Companion to:** `_docs/reports/2026-12-14_tribes-future-content.md`, `_docs/reports/2026-12-14_adjacent-shooter-content.md`, `_docs/reports/2026-12-14_shooter-second-wave-content.md`, `_docs/reports/2026-12-14_shooter-third-wave-content.md`, `_docs/reports/2026-12-14_shooter-fourth-wave-content.md`, and `_docs/reports/2026-12-14_shooter-fifth-wave-content.md`

This is the sixth pass over relevant shooters. It fills the remaining gaps rather than re-covering the first five waves: browser and mobile-native shooters, Roblox and low-end communities, direct movement-shooter failures, compact speedrun/time-attack shooters, classic objective shooters, Build-engine era interaction, tactical AI-squad successors, WW1 frontline modes, vehicle/space power management, physics-sport shooters, and newer extraction oddities.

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

This pass again found existing infrastructure that changes what should be imported:

- `client/src/entities/player/touchControls.ts` already implements a narrow.one-style coarse-pointer layer: floating move stick, right-half drag look, tap-to-fire, FIRE/JET/JMP buttons, and integration through the same input flags as keyboard/mouse. The missing work is not basic touch support. It is control onboarding, progressive disclosure, layout presets, discoverability, aim readability, and deciding which advanced verbs deserve touch UI.
- The repo already has mobile performance evidence in `_docs/2026-10-29_PHONE_PROFILING.md` and `_docs/2026-10-29_MOBILE_PERF_BUDGET.md`. Browser/mobile shooter lessons must therefore be treated as measured product constraints, not aspirational marketing.
- `server_bun/src/botCommand.ts` already has team-level named bot assignments for chase/return/escort/push/siege, with bid selection, distance cost, health penalties, persistent tasks, and escort intercept logic. What is missing is the player-facing tactical layer: a point-and-command lens, visible acknowledgement, contextual orders, and bot support that explains itself.
- `server_bun/src/spotBoard.ts` already maintains shared team sightings with a five-second decay and cloak invalidation. Information sharing exists for bots; it is not yet a strong human-readable spotting/intel product.
- `client/src/entities/playerGhost.ts` is a material ghosting system for players, not a route-time ghost system. Prior waves already covered validated route ghosts and leaderboard pilots. Time-attack lessons should reuse demo/replay evidence, not assume any ghost infrastructure exists just because the filename sounds similar.
- The mode seam, ball sims, rabbit mode, conquest lattice, spectator seats, wave director, demos, and contract/mutator concepts remain real. This wave should extend those systems rather than propose parallel modes that bypass them.
- There is no robust advanced touch tutorial, contextual control coach, loading-screen control lesson, layout preset system, or touch-specific combat readability pass.
- There is no persistent browser account requirement, which is good for access. There is also no strong ephemeral session leaderboard identity layer for guests.
- There is no personal-squad body-swap system. Bots are independent teammates, not expendable extra bodies owned by the player.
- There is no suit power-routing system that lets players shift energy between jets, shields, weapons, sensors, or support systems. Energy exists, but not as a high-level allocation decision.
- There is no directional armor/module-damage model for vehicles because vehicles are still not a core shipped combat system. Base assets do have destructible/repairable functional state.
- There is no objective-difficulty layering in the GoldenEye sense where higher challenge adds objectives and changes the mission rather than merely increasing enemy health.
- There is no TimeSplitters-style tile mapmaker or simple trigger/action logic editor. Maplab exists, but community creation remains behind curation, distribution, bot validation, anti-abuse, and persistence work.
- There is no ambient faction-war ecosystem where AI forces primarily fight each other and treat players as small scavengers. Existing creatures/bots are combatants, but their objectives are still mostly player/match-facing.

## External references consulted

Representative public sources for the exact mechanics being mined:

- Phantom Forces movement, slide-cancel mastery, technical limitations, framework rewrites, community contributors, and low-end Roblox constraints: https://roblox.fandom.com/wiki/User_blog:RBLXDeveloperInterviews/StyLis_Studios:_Phantom_Forces and https://thebloxclub.com/games/phantom-forces-movement/ and https://thebloxclub.com/games/phantom-forces-getting-started/
- Shell Shockers Chromebook/school audience, guest-first web play, short-session design, ads/cosmetics monetization, and web-game economics: https://newsletter.gamediscover.co/p/deep-dive-shell-shockers-multi-million
- Venge.io browser accessibility, heroes/cards, custom games, map editor, social hubs, Poki distribution, and influencer traffic spikes: https://poki.com/blog/meet-onrush-studio
- .io shooter lessons: five-second loads, guest play, mechanics understandable within 60 seconds, ephemeral top-player leaderboards, and school/library sessions: https://gitnation.com/contents/lessons-from-7-years-of-io-games-what-works-what-doesnt-work-where-to-go-from-here and https://www.gamedeveloper.com/business/the-death-of-flash-and-birth-of-io-games
- UberStrike/Contract Wars browser FPS history, Facebook/social distribution, Unity Web Player dependency, plugin death, and standalone migration: https://www.spin.ph/life/cars-and-tech/what-happened-to-uberstrike-a4349-20230803 and https://www.gamedeveloper.com/business/how-kongregate-handled-the-death-of-unity-s-web-player-on-chrome and https://contractwars.fandom.com/wiki/Main_Page
- Call of Duty Mobile/PUBG Mobile control complexity, progressive disclosure, advanced-control confusion, direct-port depth over oversimplification, and responsiveness priorities: https://graspinggames.substack.com/p/cod-mobile-first-time-user-experience and https://www.deconstructoroffun.com/blog/2019/11/20/how-call-of-duty-mobile-left-100m-on-the-table and https://gamesbeat.com/how-activision-designed-call-of-duty-warzone-mobile-chris-plummer-interview/
- Splitgate 2 feature dilution, factions removal, battle-royale retreat, server-cost pressure, population-is-product reality, layoffs, and offline/P2P consideration: https://www.polygon.com/splitgate-arena-reloaded-launch-interview/ and https://www.gamedeveloper.com/business/1047-games-lays-off-developers-ceo-says-he-s-made-many-many-mistakes- and https://zero1.gg/features/splitgate-developer-says-it-s-probably-done-making-arena-shooters
- Starsiege: Deadzone extraction pivot, population shutdown, progression resets, random generation changes, and Tribes 3 resource retreat: https://steamcommunity.com/app/2170420/allnews/ and https://www.pcgamer.com/games/fps/the-latest-attempt-to-revive-tribes-looks-cooked-after-three-months/
- Exoborne dynamic weather, tornado travel, grapple cooldown, exo progression confusion, permanent versus lost gear decisions, and onboarding feedback: https://www.videogameschronicle.com/features/exoborne/ and https://www.gamereactor.eu/exoborne-preview-sharkmob-struggles-in-its-attempt-to-revolutionise-extraction-shooters-1498103/
- Nexuiz mid-match mutators, bot practice, competitive brutality, mutator progression, and arena-shooter population failure: https://www.chithot.com/7702/nexuiz-a-progressive-competitive-shooter-killed-in-its-prime/ and https://ramshankar.org/blog/posts/2019/the-plight-of-arena-fps/
- Diabotical instagib pacing, boost momentum, bot/newplayer brutality, hitbox discomfort, performance complaints, and arena revival limits: https://www.pcgamer.com/free-to-play-fps-diabotical-takes-another-shot-at-reviving-the-arena-shooter/ and https://www.esreality.com/post/2957612/your-fresh-experience-opinion-on-diabotical/
- I Am Your Beast short timed levels, S-rank pressure, bonus objectives, self-competition, tree climbing, gun throwing/catching, environmental kills, scoped production, and speedrun challenge packs: https://news.xbox.com/en-us/2025/06/25/i-am-your-beast-lets-ask-the-developers/ and https://www.polygon.com/review/449563/i-am-your-beast-review/ and https://www.gamedeveloper.com/design/patch-notes-4-strange-scaffold-rejected-a-culture-of-hope-to-resurrect-i-am-your-beast
- Mullet Madjack ten-second life timer, kill-fed dopamine, environmental kill bonuses, roguelite floor choices, short sessions, arcade/racing crossover, and Post Void lineage: https://80.lv/articles/mullet-madjack-developing-publishing-an-arcade-style-game and https://www.destructoid.com/reviews/review-mullet-madjack/ and https://www.gameblast.com.br/2024/07/gamesco-latam-entrevista-alessandro-martinello-mullet-madjack-hammer95.html
- Anger Foot one-hit aggression, door kicks, fixed room memorization, three-star objectives that force playstyle remixes, challenge-driven replay, and one-hit boss-design fragility: https://gamerant.com/anger-foot-interview-development-journey-inspirations-humor/ and https://www.pcgamer.com/games/fps/anger-foot-review/
- Boomerang X single-weapon depth, boomerang recall/teleport, aerial movement, wave arena design, and the lesson that apparent exploits can become taught core mastery: https://www.polygon.com/22600225/boomerang-x-flying-slingshot-boss-arena-shooter-impressions/ and https://checkpointgaming.net/features/2021/04/boomerang-x-devs-show-off-stylish-first-person-boomeranger/
- GoldenEye objective variety, difficulty-dependent objectives, stealth/action alarm fluidity, open mission spaces, accessible controls, and backward-but-effective gadget/level process: https://www.gamedeveloper.com/design/nobody-does-it-better-why-goldeneye-perfect-dark-can-still-teach-us-a-thing-or-two-about-game-design and https://web.archive.org/web/20110718160021/http:/www.zoonami.com/briefing/2004-09-02.php
- Perfect Dark combat simulator customization, simulants, challenge unlocks, weapon sets, mode experimentation friction, and bot personalities: https://www.nintendolife.com/news/2020/12/feature_perfect_dark_turns_20_-_the_definitive_story_behind_the_n64_hit_that_outclassed_james_bond?page=2 and http://twincritics.blogspot.com/2008/09/goldeneye-007-and-perfect-dark.html
- TimeSplitters mapmaker tiles, trigger/action logic, assault phases, bot-friendly geometry, and bots exposing navigation flaws: https://www.gamespot.com/articles/timesplitters-future-perfect-qanda-the-mapmaker/1100-6118189/ and https://gamefaqs.gamespot.com/gamecube/920624-timesplitters-future-perfect/faqs/43420
- Build engine dynamic sectors, overlapping vertical routes, interactive tags, destructible sector tricks, deterministic networking constraints, and render/physics separation: https://retro-replay.com/ken-silverman-build-engine-interview/ and https://archive.3drealms.com/devblog/dev-blog-1-3d-build-engine-and-ion-maiden/ and https://en.wikipedia.org/wiki/Build_engine
- Marathon terminals, objective variety, motion sensor, oxygen/shields, vertical look, network modes, cooperative tricks, and kill-the-ball sport ancestry: http://archives2.bungie.org/manuals/Trilogy_Manual.pdf and https://en.wikipedia.org/wiki/Marathon_(game) and https://marathon.bungie.org/story/coopcarnagebreaklevels.html
- Ready or Not utility AI, commitment time, suspect/civilian behavior variety, use-of-force scoring, arrest over kill incentives, commander consequences, and squad command UI: https://80.lv/articles/ready-or-not-devs-on-the-game-s-mechanics-npc-ai-early-access-experience and https://store.steampowered.com/news/posts/?appgroupname=Ready+Or+Not+-+Alpha&appids=1144200&enddate=1700248169&feed=steam_community_announcements
- Ground Branch no-unlock equipment access, physical Ready Room, insertion planning, deep loadout consequences, training spaces, server/community orientation, and mission objects: https://www.groundbranch.com/about/ and https://www.groundbranch.com/about/faq/ and https://wiki.groundbranch.com/modding/mission-editor
- Six Days in Fallujah procedural uncertainty, GO commands, point-and-tap orders, buddy pairs, leadership under time pressure, and AI teammates as fireteam elements: https://gamesbeat.com/six-days-in-fallujah-gets-documentary-video-game-update-peter-tamte-interview/ and https://forums.sixdays.com/main/viewtopic.php?t=1518
- Enlisted personal AI squads, soldier switching, staying in the fight after death, massive bot-filled battles, role variety, and infantry-first vehicle restraint: https://enlisted.net/en/about/squads/ and https://gaijinent.com/news/280 and https://www.enlisted.net/en/news/show/137-developer-s-q-a-june-en/
- Verdun/Isonzo frontline attack-defense alternation, momentum/foothold overtime, squad roles, forward posts, sector objectives, bots filling frontlines, and multi-map offensives: https://steamcommunity.com/sharedfiles/filedetails/?id=327429794 and https://steamcommunity.com/sharedfiles/filedetails/?id=2862412950 and https://www.ww1gameseries.com/verdun/
- Star Wars Squadrons power management, power conversion, drift, support ships as high-skill specialists, ship swapping, fleet-battle tug-of-war, and lean mode focus: https://www.gamespot.com/articles/star-wars-squadrons-price-a-risk-but-may-get-peopl/1100-6480015/ and https://www.pcgamer.com/star-wars-squadrons-review/
- World of Tanks spotting points, directional armor, hit angle/effective thickness, ricochets, module/crew damage, shell energy, and informational warfare: https://worldoftanks.com/en/content/guide/newcomers-guide/how_to_survive/ and https://wargaming.net/support/en/products/wot/article/10220/
- Crossout/Robocraft modular physical destruction, mass/force handling differences, building creativity, grind pressure, power-creep imbalance, and efficiency-over-fun failure: https://robocraftgame.com/devblog/physics-progress-update/ and https://steamcommunity.com/app/386180/reviews/?browsefilter=toprated
- Knockout City pass-charged balls, catching timing, ball-as-player transformation, team collaboration, small contained maps, analytics uncertainty, shutdown, and private-server preservation: https://arstechnica.com/gaming/2021/05/knockout-city-is-the-best-team-deathmatch-game-weve-played-in-years/ and https://www.gamespot.com/articles/knockout-citys-closure-is-part-of-a-painful-truth-of-the-games-industry-studio-says/1100-6511390/
- Rocket League feature restraint, single-mode focus, training/replay mastery, and the danger of screwing up a simple deep core: https://www.gdcvault.com/play/1023197/Rocket-League-The-Road-From
- Roller Champions strong movement core, pumping, uppercut defense, shallow skill ceiling, identical map shapes, missing requeue flow, live-service mismatch, and repetition: https://www.gamespot.com/reviews/roller-champions-review-keep-rollin-rollin-rollin/1900-6417889/ and https://www.pushsquare.com/features/hands-on-roller-champions-has-a-strong-core-but-struggles-to-maintain-momentum
- The Forever Winter scavenger fantasy, NPC faction war, dynamic tactical deployments, units primarily fighting each other, player insignificance, and avoidance over boss DPS: https://screenrant.com/forever-winter-miles-williams-interview/ and https://www.pcgamer.com/games/third-person-shooter/the-forever-winter-is-a-looter-shooter-set-amid-a-dynamic-war-between-building-sized-mechs-where-firing-your-gun-could-be-the-biggest-mistake-you-make/
- Witchfire extraction as a prepared assault, immortal adversaries, handcrafted plus re-rolled world elements, forgiving roguelite lessons, and genre-label drift: https://www.theastronauts.com/2024/09/witchfire-rpg-shooter/ and https://www.dualshockers.com/witchfire-adrian-chmielarz-interview/
- Call of Duty DMZ accessible extraction, visible extraction points, mission-focused 15-minute runs, no circle, dense AI, insured slots, contraband, and missing tension when loot lacks permanence: https://www.polygon.com/23551852/call-of-duty-modern-warfare-2-dmz-warzone-2-0-mode-open-world/ and https://www.pcgamer.com/call-of-duty-Warzone-2-DMZ-mode-feels-like-Call-of-Dutys-future/
- Arena Breakout/Gray Zone onboarding maps, marked extracts, smaller/faster raids, repeatable session economies, milsim tension, mobile-hardcore adaptation, and monetization warnings: https://www.pocketgamer.com/arena-breakout/interview-yiming-sun/ and https://www.pcgamer.com/games/fps/arena-breakout-infinite-is-a-lightweight-tarkov-clone-thats-fun-to-play-but-has-some-awful-monetisation/ and https://insider-gaming.com/madfinger-ceo-interview-tarkov-extraction-shooter-gray-zone/
- Marathon reboot runner shells, three-player squads, survival decisions, sponsored kits raising the floor, controller-natural interface, intel roles, and persistent progression concessions: https://blog.playstation.com/2025/04/12/marathon-developer-interview-bungie-shares-more-on-its-extraction-fps-action/ and https://press-start.com.au/features/2025/04/13/we-spoke-to-bungie-about-how-marathon-is-set-to-redefine-extraction-shooters/
- Star Citizen unlimited scope, fragmented identity, multicrew immersion, performance/bug risk, planetary procedural cost, and decade-scale feature accumulation warnings: https://www.gamedeveloper.com/business/star-citizen-has-a-huge-development-cost-problem and https://nolatency.co/why-star-citizen-has-taken-so-long/

## Executive answer

The sixth wave changes the emphasis again. Earlier waves established coordination, interaction taxonomy, re-entry, scarcity, PvPvE banking, and functional base wars. This wave says the next strategic multiplier is **accessible mastery density**:

1. **Browser-native access is a game-design constraint, not just distribution.** Fast guest play, low-end readability, ephemeral session goals, progressive controls, and instant rematches are core content. Krunker/Shell Shockers/Roblox/mobile shooters prove players tolerate low fidelity but not confusion, delay, or dead-end sessions.
2. **Movement shooters die when they dilute or hide the core.** Splitgate 2, Starsiege: Deadzone, Tribes 3, Exoborne, Nexuiz, and Diabotical all warn that adding factions, extraction loot, progression confusion, hero layers, or battle-royale pivots does not rescue weak population. Anabatic's bots/creatures/browser access are stronger answers to population than feature pivots.
3. **Compact mastery loops are underused.** I Am Your Beast, Anger Foot, Mullet Madjack, and Boomerang X show that small spaces, strict timers, alternate objectives, and one deeply mastered verb can create huge replay value without massive content cost. This fits browser sessions better than giant persistent modes.
4. **Classic objective games solved replayable objectives before live service.** GoldenEye/Perfect Dark/TimeSplitters used difficulty-added objectives, configurable bots, prebuilt rule variants, open spaces, and trigger logic. Anabatic can mine those ideas inside contracts and labs before building a full editor.
5. **AI should be commanded and shared, not merely present.** Ready or Not, Six Days, Enlisted, and Wildlands all point toward legible, bounded squad agency. Anabatic already has bot command infrastructure; the missing feature is player-facing control and truthful presentation.
6. **Power routing is the best vehicle-game import.** Anabatic should not start with vehicles. It can import the decision layer: temporary allocation between thrust, shields, weapons, sensors, and support. That creates moment-to-moment tradeoffs using systems the game already understands.
7. **Extraction is useful as a ritual, not as inventory loss.** Forever Winter, Witchfire, DMZ, Arena Breakout, and Marathon all show valuable pieces: ambient wars, preparation before noisy extraction, visible exits, mission focus, and floor-raising fallback kits. None justify hardcore gear fear.
8. **Sport modes need depth plus instant continuation.** Knockout City and Rocket League show collaborative object mastery. Roller Champions shows that strong movement is not enough if maps are identical, depth flattens, and requeueing is slow.

The new sixth-wave thesis is:

**Anabatic should turn its browser access, bots, demos, and movement depth into a fast mastery arcade: instant guest entry, compact objective trials, visible personal improvement, one-button bot coordination, sport-object depth, and session-length pressure modes. It should not chase hardcore extraction, full vehicle sims, live-service bloat, or unlimited creation.**

## Wave-specific patterns

### 1. Browser/mobile shooters prove fidelity is not the first bottleneck

Phantom Forces succeeded inside Roblox by delivering unusually deep movement and gunfeel despite platform constraints. Shell Shockers reached school Chromebooks with goofy eggs, fast access, and ad/cosmetic monetization. Krunker and Venge proved browser FPS can support custom games and creator communities. Mobile shooters showed that players often prefer full-depth controls over oversimplified ones, but only when complexity is introduced progressively.

**Current overlap.** Anabatic's entire thesis already targets browser access, low-end performance, guest play, and touch controls. Phone profiling and mobile budget docs make this a measured engineering reality. The basic touch layer exists, but control mastery and onboarding are thin.

**Importable lessons.**

- **S - 60-second comprehension contract.** A new player should understand move, fire, ski/jet, objective, death/respawn, and next-rematch within the first minute without reading settings.
- **S - progressive control disclosure.** Do not teach every verb up front. Introduce advanced movement, pack use, deployables, and commands through small contextual prompts after the player has felt the core loop.
- **S - ephemeral session goals.** Show room/session bests and visible improvement even for guests: longest airtime hit, fastest cap, best route, most repairs, best streak. Do not require a persistent account to feel progression inside a session.
- **A - control preset ladder.** Simple, standard, advanced, and custom touch/control layouts with human-readable explanations. Presets should name what is gained and lost, not expose unexplained abbreviations.
- **A - loading/control microlessons.** Use dead time and respawn cards for one short mechanic tip tied to what just killed or helped the player.
- **A - low-end silhouette priority.** Browser/mobile players forgive simple materials if silhouettes, projectiles, flags, and objective states read. Visual complexity should never compromise those channels.
- **B - social jump-in links.** Browser shooters spread because joining is a link. Room links, spectate links, clip links, and challenge links are content infrastructure.
- **C - ad-driven monetization.** Fits some .io economics, but it is a business decision, not a gameplay import.

**Anti-imports.** Mandatory accounts before play, install/plugin dependencies, permanent unlock grinds, dense mobile HUDs with unexplained duplicate buttons, autoaim that lies about skill, and simplification that removes movement depth.

### 2. Movement-shooter failures are product-shape warnings

Splitgate 2 did not fail because portals were bad. It diluted the hook with factions and large modes, launched before the core was right, then discovered that population itself is the product. Starsiege: Deadzone chased extraction inside a Tribes-adjacent identity and shut down when the population collapsed. Exoborne had impressive movement and weather but repeatedly ran into onboarding/progression confusion. Nexuiz and Diabotical show that pure arena excellence plus brutal onboarding still produces a tiny expert-only room.

**Current overlap.** Anabatic already has the structural answers many of these games lacked: no install, bots, creatures, solo/offline experiments, low-fidelity performance goals, and modes that can run at low population. It also has the same temptation: many possible modes and features competing for attention.

**Importable lessons.**

- **S - protect the core verb.** Any feature that makes skiing/projectile/objective play less legible is a cost even if it adds content breadth.
- **S - population-independent design is mandatory.** Every mode needs a one-player, few-player, bot-filled, or creature-filled shape before it earns a large-player shape.
- **S - onboarding is part of balance.** A fair movement system that new players cannot parse is effectively unfair.
- **A - limited-time core variants, not permanent pivots.** Test extraction, hero, or battle-royale ideas as room variants with explicit expiry and measurement.
- **A - weather as a route modifier.** A tornado/front/jetstream can be a loud temporary movement opportunity and hazard. It should alter routing, not become a visual effect that randomly deletes players.
- **B - offline/LAN resilience.** Splitgate's end-of-life thinking validates offline bot matches, local replays, and LAN/P2P experiments as preservation and cold-start value.
- **C - mid-match mutator triggers.** Nexuiz-style player-triggered rule changes are exciting, but progression-gated or hidden mutators damage fairness. Existing transparent mutator slots are safer.

**Anti-imports.** Sequel-style feature dilution, factions as fixed heroes, battle-royale pivots, extraction inventory loss, paid progression, server-cost-heavy always-online dependency, and mutator power unlocks.

### 3. Compact time-attack shooters are browser-shaped mastery machines

I Am Your Beast builds replay out of short levels, timers, bonus objectives, environmental tools, and self-improvement. Anger Foot uses three-star challenges to force players out of one solved style. Mullet Madjack turns time into health, making aggression and environmental kills a survival economy. Boomerang X proves one weapon can carry a game when every upgrade deepens the same verb.

**Current overlap.** Anabatic already has route culture, demos, clip capture, movement labs, combat labs, flag-run instrumentation, and scenario-test discipline. Prior waves already recommended route ghosts, medals, and validated leaderboards. What this wave adds is the compact session structure: short, ranked, replayable objective slices with alternate constraints.

**Importable lessons.**

- **S - 30-90 second mastery trials.** Small authored slices: cap route, defense hold, repair run, creature cull, escort interception, beacon retake. Score by time plus objective-specific constraints.
- **S - personal-first improvement.** Show personal best and immediate deltas before global ranks. I Am Your Beast's lack of global leaderboard pressure is a useful browser lesson: self-competition is safer and more durable.
- **S - alternate-star remixes.** Each trial gets one completion goal plus two remix goals: no jets, no disc, melee only, all creatures killed, no damage, repair-first, route reversal. Remixes teach the game's width without adding maps.
- **A - pressure-clock PvE.** Time is a resource that kills you when it empties; kills, saves, repairs, captures, and environmental plays add seconds. Strong fit for wave defense or solo lab, poor fit for normal PvP.
- **A - environmental style bonuses.** Reward fan/blast/terrain/deployable interactions because they create route variety and clips. Must be transparent, not random hidden score noise.
- **A - one-verb depth labs.** Build small labs around a single interaction: boomerang-like projectile recall/teleport, disc jump timing, hook redirect, mortar arc, beacon placement. The goal is depth discovery, not new weapon count.
- **B - exploit-to-curriculum conversion.** When players discover a movement trick that feels like cheating but is healthy, teach it through a trial instead of patching it away or leaving it folklore-only.
- **C - one-hit lethality.** Excellent for puzzle-like single-player pressure, but anti-fit for readable projectile PvP and server-authoritative fairness.

**Anti-imports.** Random roguelite stat power, instant-restart rage loops in multiplayer, global-only leaderboards, timer pressure in every mode, and one-hit PvP deletion.

### 4. GoldenEye, Perfect Dark, and TimeSplitters solved configurable replay before live service

GoldenEye layered objectives by difficulty and let stealth/action fluidly escalate through alarms. Perfect Dark made bots and custom combat configurations central, though its menu depth made small variations harder to reach. TimeSplitters put bots, tiles, triggers, actions, and assault phases in player hands; its bot navigation failures also show why creator content must be machine-validated.

**Current overlap.** Anabatic already has bots, scenario tests, mutator concepts, maplab, contracts, and mode modules. It lacks a polished prebuilt-variant browser, bot personality productization, objective-difficulty layering, and any safe public logic editor.

**Importable lessons.**

- **S - difficulty-added objectives.** Higher challenge should add tasks, routes, defense requirements, or optional targets rather than only raising enemy HP/damage.
- **S - prebuilt variant cards.** Perfect Dark failed when every small experiment required deep menu surgery. Ship named variants: LakRabbit, Technician Hold, Mortar Rain, Low Energy, No Beacons, Creature Interference. Players can then inspect/tweak from a readable baseline.
- **A - bot personality roster.** Bots can have legible tendencies: cautious escort, greedy capper, turret technician, revenge hunter, slow anchor. Personalities should affect bids/roles, not grant impossible aim or hidden stats.
- **A - alarm-state mission logic.** PvE contracts can move between quiet, alerted, counterattack, and extraction states. Alerts create pressure without pure wave monotony.
- **A - creator-bot validation.** If a map or logic layout cannot support bots, it is not shippable. Use bots as automated playability probes before quality curation.
- **B - simple trigger/action blocks.** Long after theater/curation: area entered, object destroyed, timer elapsed, wave cleared -> spawn objective, open route, call bots, change score. No free scripting.
- **B - co-op-only secrets.** Marathon's two-player switch/terminal tricks are a strong co-op incentive, but should reward cosmetics/routes/bonus score rather than lock core progression.
- **C - full tile editor.** TimeSplitters proves demand, but distribution/validation/anti-abuse costs remain huge.

**Anti-imports.** Objective lists that require wiki reading, deeply nested custom menus, bots as filler with no personalities, freeform scripting at launch, and difficulty as bullet sponge.

### 5. Build-era shooters are interaction-density lessons, not visual nostalgia

Build games used dynamic sectors, overlapping paths, interactive objects, secrets, vertical connections, destructible tricks, and deterministic simulation discipline. Their worlds felt playful because almost everything did something, not because they were old. Marathon added terminals, objective variety, motion information, oxygen/shields, vertical awareness, and network sport modes.

**Current overlap.** Anabatic already has deterministic shared sims, interactive base assets, structures, transport/moving pieces, projectiles, and a strong reason to avoid expensive physics. It lacks dense playful interaction in ordinary spaces: objects whose purpose is local, readable, repeatable, and cheap.

**Importable lessons.**

- **A - interaction-density pass.** Add small authored interactions that change routes or fights: doors, lifts, breakable vents, temporary bridges, lever-triggered jumps, blast-open shortcuts, moving cover, sensor panels.
- **A - deterministic interactive objects.** Every interactive object should be server-state plus deterministic replay, never client-local physics truth.
- **A - vertical overlap as route texture.** Use ducts, drops, overpasses, underpasses, shafts, and layered routes to create awareness decisions without adding movement verbs.
- **A - secrets that teach.** Hidden switches/routes should teach transferable movement or objective knowledge, not merely hide collectibles.
- **B - terminals as contract fiction.** Interactive terminals can deliver objectives, map lore, enemy state, or base diagnostics. They should be short, diegetic, and skippable.
- **B - oxygen/heat/energy pressure pockets.** Localized zones can create route commitment if visible and escapable. Do not turn the whole map into a survival meter.
- **C - impossible geometry.** Build's portal tricks are interesting but costly to network, understand, and render. Anabatic's real-time scale already supplies spectacle.

**Anti-imports.** Client-nondeterministic physics, invisible switches required for main objectives, keycard mazes, opaque secrets, and gratuitous destructibility.

### 6. Tactical squad successors show how bots become player agency

Ready or Not models suspects/civilians through utility scoring and commitment time, then scores conduct rather than kills alone. Six Days makes commands fast enough to use under fire: point, tap, GO. Ground Branch makes preparation physical through a ready room, firing range, insertion choice, and consequence-based gear. Enlisted makes bots personally meaningful by letting the player inhabit surviving squad members and stay in the fight.

**Current overlap.** Anabatic has roleful bots, team assignments, server senses, spot sharing, VGS/objective hooks, and commander logic. It does not yet expose command agency as a clean player verb. There is also no persistent personal squad or body-swap identity model.

**Importable lessons.**

- **S - point-and-command lens.** Aim at terrain/objective/enemy and issue one contextual order: watch, push, repair, escort, siege, retreat, resupply. This should compile into existing botCommand tasks rather than a separate AI system.
- **S - visible acknowledgement.** Bot replies must identify who accepted, what they will do, and when they abandon it. A silent order is indistinguishable from a broken order.
- **S - conduct scoring in PvE.** Do not score only kills. Reward arrests/disarms if nonlethal systems ever exist, but more relevantly reward repairs, escorts, saves, objective control, low collateral damage, and successful extraction.
- **A - buddy-pair behavior.** Bots should move in complementary pairs for breach/escort/push tasks instead of individual lemming trails. Existing escort/push staffing already hints at this.
- **A - ready room/range staging.** Physical pre-round space where players test equipment, see teammate loadouts, choose insertion, and launch together. Browser sessions need this to be fast and optional.
- **A - uncertainty without procedural sprawl.** Six Days uses procedural architecture because memorized interiors are fake. Anabatic can use randomized objective/enemy slots inside authored maps rather than regenerating terrain.
- **B - body-swap reinforcement.** In a bot-heavy PvE mode, death can let the player inhabit a nearby surviving bot rather than spectating. High value for continuity, but identity/authority complexity makes it a deliberate experiment.
- **B - surrender/cowering AI states.** Not every creature/bot needs to fight to death. Morale states create drama, mercy choices, and less monotonous combat.
- **C - full realism commands.** Deep radial orders, permadeath rosters, stress simulation, and inventory-weight detail do not fit fast browser rounds.

**Anti-imports.** Commands that pause the game, bots with perfect knowledge, AI stealing all kills, one-hit tactical lethality as the default, deep gear simulation, and body-swap in core competitive PvP.

### 7. Verdun and Isonzo are frontline pacing references

Verdun's Frontlines alternates attack and defense, uses momentum and foothold overtime, and lets bots fill large tug-of-war battles. Isonzo makes forward posts constructible, ties multi-map operations to attack/defend tickets, and uses wire/defensive geometry to shape pushes. These are not just WW2/WW1 realism features. They are readable pacing machines.

**Current overlap.** Anabatic's conquest lattice already has nodes, spawns, destructible objectives, and bot objectives. Prior waves recommended frontline operations and fortification sockets. This wave adds the alternating-turn pressure model and explicit foothold overtime language.

**Importable lessons.**

- **S - alternating assault clock.** A sector attack should end into defense/counterattack rather than binary capture noise. Players need to know whose momentum it is.
- **S - foothold overtime.** If attackers are physically inside the objective when time expires, extend briefly. This mirrors contested overtime logic but in sector form.
- **A - forward-post sockets.** Captured or repaired forward positions enable closer spawns. They must be destructible/removable and visible on the command map.
- **A - attacker resource budget.** Tickets/reinforcements make attack commitment legible. Defenders win by exhausting attacks, not only by passive timeout.
- **A - bots as frontline mass.** Bots can create the density of a large battle while humans occupy decisive roles. This is a better use of bots than pretending every bot is a human replacement in duels.
- **B - squad-level role flavor.** Small squads can gain complementary labels and support tools, but fixed rigid classes remain anti-fit.
- **C - multi-map operations.** Strong narrative shape, but expensive. Start with sequential sectors inside one map/room.

**Anti-imports.** Trench lethality, slow walking sim pacing, historically rigid weapon/classes, artillery spam, and multi-map scope before one-sector proof.

### 8. Vehicle/space shooters are decision-layer references

Star Wars Squadrons is relevant because power management turns one craft into a set of live tradeoffs: engines, lasers, shields, boost, drift, conversion. Support ships are high-skill force multipliers rather than beginner pacifists. World of Tanks shows how spotting points, directional armor, hit angle, ricochet, and module damage create information/positioning depth. Crossout/Robocraft show modular creativity and the danger of grind/power creep. Star Citizen is the unlimited-scope warning.

**Current overlap.** Anabatic is infantry-first. It has energy, base assets, deployables, transports as limited pieces, and no core vehicle combat layer. The best imports therefore belong to infantry/base systems first.

**Importable lessons.**

- **S - temporary power routing.** Let players shift a bounded pool among thrust, shields/hardening, weapon output, sensors, and support. Routing is reversible but has a cost/cooldown. It creates visible tradeoffs without permanent builds.
- **A - emergency conversion.** In a critical moment, dump one system into another: weapons into jets for escape, sensors into shields for a hold, shield into cap speed for a final grab. Must be loud and readable.
- **A - directional objective armor.** Base assets/vehicles later can have front/side/rear vulnerability and weak modules. Infantry hitscan-like precision is not required; projectile arcs and positioning benefit.
- **A - spotting as geometry.** World of Tanks spotting points reinforce that information should depend on exposure/position. Extend spotBoard/intel systems so sensors and sightings are positional, not magical wallhack inventory.
- **A - support as high-skill multiplier.** Repair, jam, resupply, shield, route-open, and spotting roles should enable kills rather than replace them. Do not make support the passive beginner bin.
- **B - modular damage without building.** Individual turret/barrel/power/tracker modules can be damaged on large assets. Freeform player-built vehicles remain out.
- **C - full vehicle combat.** Squadrons/Tanks are valuable references, but vehicles would consume movement, networking, map, and balance budgets all at once.

**Anti-imports.** RNG penetration as a core feel, pay-to-win modules, vehicle grind trees, unlimited multicrew simulation, seamless planetary scope, and power routing so complex it requires a spreadsheet.

### 9. Physics-sport shooters are object-mastery references

Knockout City's pass charging makes cooperation mechanical: passing literally increases threat. Catching is timing/risk, ball transformation turns players into objects, and small maps keep encounters dense. Rocket League proves restraint: one simple sport, deep physics mastery, training, replays, and no need to tack on unrelated breadth. Roller Champions proves movement alone is not enough when the skill ceiling is shallow, maps are functionally identical, and match continuation is slow.

**Current overlap.** Anabatic already has balls, Rabbit/LakRabbit ideas, projectile physics, flag objects, route mastery, demos, and sport-mode ambitions. The missing piece is a true sport object with cooperative depth and instant match rhythm.

**Importable lessons.**

- **S - pass-charged ball.** Passing the ball/ball-like flag object increases speed, score potential, or shield-breaking power, but makes the carrier more visible or vulnerable. Cooperation becomes physics.
- **S - catch/intercept timing.** Intercepts should reward timing and positioning, with a whiff cost. This creates projectile-readable sport defense.
- **A - carrier-as-object moments.** In a bounded variant, a player can become the ball or carry a volatile object that teammates can launch. This is high comedy and clip value but needs strong consent/visibility.
- **A - instant rematch loop.** Sport modes live or die on rhythm. End screen -> same lobby -> next round should be nearly frictionless.
- **A - varied objective geometry.** Arenas should differ in meaningful scoring/rotation geometry, not just skins. Roller Champions' identical shapes flattened mastery.
- **A - practice-first sport lab.** Teach throwing, passing, intercepting, carrying at speed, and goal angles before ranked-style play.
- **B - limited-time rule-breaking sport variants.** Rocket League's Knockout mode shows rules can be broken if framed as temporary and mechanically coherent.
- **C - full separate sport game.** The sport mode should feed movement/projectile mastery back into Anabatic, not become a disconnected product.

**Anti-imports.** Random powerups dominating throws, long queues, identical arenas, collision ambiguity, no requeue button, and live-service cosmetic filler before depth exists.

### 10. New extraction oddities are rituals and ecosystem references

The Forever Winter makes players small scavengers inside NPC wars where units primarily pursue faction objectives. Witchfire treats extraction as a prepared assault: stealing value attracts enemies, so players set defenses before pulling the trigger. DMZ proves accessible extraction needs visible exits, short missions, AI density, and reduced punishment. Arena Breakout/Gray Zone show onboarding/maps/markers can lower the genre barrier. Marathon's sponsored kits point at floor-raising progression without removing all stakes.

**Current overlap.** Prior waves already rejected gear fear and persistent extraction loss while recommending extraction-lite cargo. This wave refines the shape: extraction is valuable as a commitment ritual and ambient-war frame, not as inventory deletion.

**Importable lessons.**

- **S - prepare-then-pull extraction ritual.** Harvesting/banking/extracting starts a loud countdown and draws pressure. Teams should have time to place defenses, choose exits, and commit.
- **S - visible exits and timers.** Do not hide extraction logic. The tension should come from commitment and pursuit, not wiki knowledge.
- **S - floor-raising fallback kits.** If players lose a temporary kit/cargo, the next spawn still gives a viable baseline. Raise the floor without flattening the ceiling.
- **A - AI factions with their own wars.** Creatures/bots can fight each other over territory/resources while players interfere. The world feels alive when not every AI exists only to attack the player.
- **A - attention economy.** Firing, exploding, banking, or extracting increases attention. Stealthy players can harvest less but stay beneath faction notice.
- **A - short mission-focused raids.** 10-15 minute contract loops fit browser sessions better than sprawling survival maps.
- **B - insured anchor item.** One chosen item or deployable can be preserved/recovered after a delay. This creates attachment without Tarkov fear.
- **C - persistent wound/economy simulation.** High friction, high UI cost, poor fit for quick public rooms.

**Anti-imports.** Gear fear, inventory loss as the main tension, hidden extracts, monetized stash/secure containers, long travel-to-fight ratios, raid-wipe grinding, and extraction as a permanent genre pivot.

## Concrete content menu

### S-tier pilots

1. **Mastery Trial Shell** - 30-90 second solo/co-op objective slices with completion, personal best, and two remix stars. Uses existing movement, combat, repair, escort, flag, and deployable systems.
2. **Progressive Control Coach** - contextual first-session teaching for movement, objective, pack, deployable, and command verbs. Includes touch layouts and microlessons without front-loading everything.
3. **Session Bests for Guests** - ephemeral room/session medals and personal deltas: best cap, fastest route, longest air hit, most repairs, best defense streak. No account required.
4. **Point-and-Command Bot Lens** - one-button contextual orders that compile into existing botCommand tasks, with explicit acknowledgement and abandonment reasons.
5. **Pressure-Clock PvE Lab** - kills/repairs/objectives add seconds to a capped survival clock. Wave-defense variant, not core PvP.
6. **Alternating Frontline Sector** - attack/defense turns, momentum/foothold overtime, reinforcement budget, forward-post sockets, and bots as mass.
7. **Pass-Charged Sport Ball** - ball/object gains threat through passing, intercept timing creates defense, instant rematch and practice lab included.
8. **Power-Routing Prototype** - bounded live allocation among jets/shields/weapons/sensors/support, first tested in a movement/PvE lab before core PvP.
9. **Prepare-then-Pull Cargo Ritual** - visible extraction/banking countdown attracts pressure; defenses and exits are readable; fallback kits preserve baseline agency.
10. **Prebuilt Variant Browser** - named readable mode variants as cards, with inspectable rules and bot support stated up front.

### A-tier builds

11. **Difficulty-Added Objectives** - challenge levels add tasks/routes/defense requirements instead of bullet sponge scaling.
12. **Bot Personality Roster** - legible tendencies affecting bids/roles, useful for both onboarding and clip storytelling.
13. **Alarm-State PvE Contracts** - quiet/alert/counterattack/extraction phases, with player action controlling escalation.
14. **Interaction-Density Pass** - deterministic doors, lifts, breakable vents, temporary bridges, blast shortcuts, moving cover, and route secrets.
15. **Forward-Post Network** - destructible/capturable spawn/logistics sockets tied into conquest/frontline play.
16. **Ambient Faction War** - creatures/bots fight each other over local goals while players steal, escort, or interfere.
17. **Ready Room Range** - optional fast physical staging area with target range, equipment preview, insertion choice, and launch flow.
18. **Weather Route Event** - loud temporary storm/front/tornado/jetstream that creates movement routes and danger without random deletion.
19. **Directional Asset Armor** - weak modules and side/rear vulnerability on large base assets, not RNG penetration.
20. **Sport Practice and Requeue Flow** - instant rematch plus drills for throw/pass/intercept/carry movement.
21. **Extraction Attention Meter** - noise/value/attention model for PvPvE contracts, visible enough to make stealth/rush decisions.
22. **Body-Swap PvE Trial** - death continuity by inhabiting surviving squad bots in a narrow co-op mode only.

### B-tier experiments

23. **Terminal Contract Fiction** - short diegetic objective terminals, diagnostics, and optional secrets.
24. **Co-op Switch Secrets** - two-player timing doors/routes that reward bonus paths and teach coordination.
25. **Trigger/Action Lab** - internal mission-logic blocks for contracts before any public editor.
26. **Bot-Validated Custom Maps** - automated navigation/objective proof as a prerequisite for creator distribution.
27. **Insured Anchor Item** - one recoverable kit/item inside extraction-lite contracts.
28. **Surrender/Morale States** - creatures or bots cower/retreat/surrender in PvE when morale breaks.
29. **Power-Conversion Moments** - emergency one-way system dumps for escapes, final pushes, or base defense.
30. **Room-Link Challenge Sharing** - challenge/trial links that drop a friend directly into the same room, ghost, or spectator view.

### C-tier / mostly avoid

31. Full hardcore extraction inventories.
32. Player-built modular vehicles.
33. Core vehicle combat layer.
34. Universal one-hit lethality.
35. Fixed hero/runner shell identities.
36. Mid-match player-triggered hidden mutators.
37. Full public scripting editors.
38. Multi-map operations before one-sector proof.
39. Persistent wound/medical/weight simulations.
40. Unlimited persistent-universe scope.

## Mode and feature sketches

### 1. Trial Circuit

**Shape.** A rotating playlist of 30-90 second solo/co-op trials: cap route, repair convoy, creature cull, mortar interception, beacon defense, flag return, escort cut-off. Completion gives one mark; two remix stars force alternate constraints.

**Why it coheres.** It uses the existing movement/projectile/objective depth as content. It creates mastery without requiring large population, long sessions, or permanent unlock power. It also produces measurable data for route design, onboarding, and bot usefulness.

**Main cost.** Trials need authoring, scoring, validation, and anti-cheese. Demo validation and scenario harnesses help, but this is real content work.

**Proof.** Completion rate, retry rate, personal-best improvement rate, remix adoption, abandonment point, bot interference/assistance readability, and whether trial practice transfers to live objective play.

### 2. Pressure Clock

**Shape.** Solo/co-op wave defense where the team has a capped countdown instead of ordinary health-alone survival. Kills, saves, repairs, captures, environmental interactions, and objective completions add seconds. The clock cannot be banked far ahead.

**Why it coheres.** Mullet Madjack's timer economy turns aggression into survival and makes every second meaningful. Anabatic's waves, creatures, repairable assets, and movement give the timer multiple inputs. It avoids extraction gear fear while still producing do-or-die pacing.

**Main cost.** Too many time inputs can become invisible arithmetic. Every gain/loss must be legible.

**Proof.** Players can say why the clock rose/fell, comebacks happen without exploit loops, environmental bonuses do not dominate core combat, and low-population scaling stays fair.

### 3. Frontline Exchange

**Shape.** A sector mode where teams alternate attack and defense. Attackers have a reinforcement budget. A foothold extends the attack briefly. Captured sectors open forward-post sockets and fortification options. Bots fill mass; humans take decisive routes, repairs, sabotage, and counterattacks.

**Why it coheres.** Verdun/Isonzo pacing fits Anabatic's conquest lattice and bot-filled scale ambitions better than open-ended Battlefield chaos. The lattice already knows nodes/spawns; alternating pressure supplies legible drama.

**Main cost.** Spawn, objective, fortification, and reinforcement states must reset clearly per sector. This is a mode-module and UI burden.

**Proof.** Side-swap fairness, sector-reset comprehension, reinforcement-pressure readability, bot mass without kill stealing, and comeback frequency.

### 4. Power Dive

**Shape.** A lab/mode variant where players can route limited suit power among thrust, shield, weapon output, sensors, and support. Routing is temporary and visible. Emergency conversion trades one system hard into another for a short window.

**Why it coheres.** Squadrons proves power allocation creates second-to-second mastery without adding inventory or classes. Anabatic already has energy/jet readability; this extends it into explicit tradeoffs.

**Main cost.** UI complexity and balance multiplication. It must begin in a lab with two or three routing channels, not five.

**Proof.** Players make different decisions in escape/attack/defense, routing is readable to opponents, no dominant always-on setting emerges, and movement skill remains primary.

### 5. Hotball

**Shape.** A compact sport mode built around a physical ball/object. Passing charges it, carrying it at speed creates risk, intercept timing creates defense, and goals/endzones convert charged control into score. Rounds are short and requeue is instant.

**Why it coheres.** Knockout City/Rocket League object mastery fits projectile readability and movement routes. Anabatic already has balls/rabbit culture and ski-speed carrying drama.

**Main cost.** Collision/pass/catch fairness must be server-authoritative and latency tolerant. Ambiguous contacts kill sport trust.

**Proof.** Passes create cooperation rather than ball-hogging, intercepts feel earned, whiff cost is legible, arena geometry changes strategy, and players immediately queue another round.

### 6. Scavenger Front

**Shape.** A PvPvE contract space where bot/creature factions fight over their own objectives. Players harvest, steal, escort, sabotage, or extract while attention rises. Extraction is loud and visible. Fallback kits keep the next attempt viable.

**Why it coheres.** Forever Winter supplies the living-war fantasy, Witchfire supplies the preparation ritual, DMZ/Arena Breakout supply accessible mission/exit clarity, and Marathon supplies floor-raising generosity. None require hardcore inventory loss.

**Main cost.** AI faction goals must be real but cheap. If every unit still targets only players, the fantasy collapses.

**Proof.** Players can avoid or exploit faction conflict, extraction creates preparation choices, attention is legible, and death produces a story rather than pure inventory grief.

### 7. Ready Range

**Shape.** A short pre-round physical staging space. Players test weapons/movement, see team equipment, choose an insertion lane, issue initial bot orders, then launch into the match. In public browser play it must be optional and time-capped.

**Why it coheres.** Ground Branch's Ready Room proves preparation can be embodied rather than menu-only. It also solves onboarding by letting players feel verbs before consequences.

**Main cost.** Browser players hate delay. If it slows time-to-shoot, it fails.

**Proof.** Opt-in rate, time-to-shoot impact, first-death improvement, control retention, team coordination value, and whether players skip it after mastery.

### 8. Command Lens

**Shape.** Aim at a point/objective/enemy and tap the command key. Depending on context, bots receive watch, push, repair, escort, siege, retreat, or resupply tasks through existing botCommand logic. Bots reply with concise acknowledged/abandoned lines.

**Why it coheres.** Six Days GO commands show orders must be as fast as firing. Anabatic already has the hard part: task assignment and role bids. The missing piece is a truthful interface.

**Main cost.** Bots must not become magical perfect followers. They need visible constraints, refusal/abandonment reasons, and bounded authority.

**Proof.** Order usage, task completion, player perceived control, bot lemming reduction, low-population match quality, and no increase in impossible knowledge complaints.

## Strongest anti-import lessons

1. **Do not chase extraction inventory fear.** Starsiege: Deadzone and hardcore extraction economics are poor fits for browser drop-in movement play.
2. **Do not pivot into battle royale or hero factions.** Splitgate 2 is the current proof that movement-shooter cores die when the hook is diluted.
3. **Do not make mobile/touch a simplified separate game.** Preserve depth, disclose progressively, and tune presentation.
4. **Do not add permanent power unlocks to mutators, weapons, or bots.** Nexuiz/Crossout/Paladins-style power systems corrupt fairness quickly.
5. **Do not count population as a solved problem.** Every feature must work with bots, creatures, solo practice, or tiny rooms.
6. **Do not use one-hit lethality as the baseline.** It creates memorization/puzzle appeal but conflicts with projectile-readable multiplayer drama.
7. **Do not ship public editors before validation and distribution.** TimeSplitters inspiration is real, but bot-proofing, anti-abuse, discovery, and persistence are the expensive parts.
8. **Do not import vehicle breadth before decision depth.** Power routing and spotting/angle lessons are valuable now; vehicles are a huge later bet.
9. **Do not hide extraction logic.** Tension must come from visible commitment and pursuit, not wiki-only exits and unexplained attention.
10. **Do not build unlimited scope.** Star Citizen is the terminal warning: every additional simulation domain multiplies identity, perf, network, content, and QA cost forever.

## Sequenced pilot ladder

1. **Progressive Control Coach + Session Bests** - immediate browser access/onboarding multiplier.
2. **Mastery Trial Shell** - convert existing depth into compact replayable content.
3. **Point-and-Command Bot Lens** - expose existing bot intelligence as player agency.
4. **Pass-Charged Sport Ball prototype** - validate object mastery and instant rematch rhythm.
5. **Alternating Frontline Sector prototype** - extend conquest with legible tug-of-war pacing.
6. **Prepare-then-Pull Cargo Ritual** - extraction drama without inventory loss.
7. **Pressure-Clock PvE Lab** - aggressive time economy in co-op.
8. **Power-Routing Lab** - two-channel prototype before any broader suit system.
9. **Difficulty-Added Objectives** - upgrade contracts/missions without bullet sponge scaling.
10. **Interaction-Density Pass** - deterministic route/object interactions in one authored map.
11. **Ready Room Range** - only if it does not damage time-to-shoot.
12. **Ambient Faction War** - after creature/bot objective separation is cheap enough.
13. **Forward-post network, directional armor, weather events** - after sector/frontline proof.
14. **Body-swap PvE trial** - valuable but identity-heavy.
15. **Creator trigger/action logic** - internal first, public only after theater/curation/bot validation exists.

## Validation additions for sixth-wave imports

In addition to all prior proof, queue-cohesion, visible-coordination, gate-legibility, failure-branch, power-expiry, mode-ownership, first-minute, movement-core, no-lying, re-entry, watering-hole, shared-scarcity, pacing-control, insertion-safety, lone-role, side-swap fairness, LoD simulation, scope-depth, consent, extraction-fairness, first-match hook, indirect-interaction, banked-risk, interference-bounds, boss-rally, building-function, beacon-fairness, sector-reset, fortification-socket, limelight, creator-distribution, spectator-value, weapon-coherence, traversal-metrics, procedural-memory, and generosity checks:

1. **Guest-comprehension check.** Can a guest understand what to do within 60 seconds without creating an account or opening a manual?
2. **Progressive-disclosure check.** Does the player learn advanced verbs after feeling the core loop, with no unexplained control abbreviations or duplicate buttons?
3. **Touch-legibility check.** Can touch players understand firing, jetting, skiing, objectives, and command prompts without hiding the battlefield under UI?
4. **Ephemeral-progress check.** Does a guest leave a session with visible personal improvement or room-specific accomplishment even without persistent progression?
5. **Core-dilution check.** Does the feature make skiing, projectile combat, or objective play harder to see, learn, or practice? If yes, reject or isolate it.
6. **Population-independence check.** Does the mode remain coherent with one human, few humans, bots, and creatures before requiring full rooms?
7. **Compact-mastery check.** Does the content create meaningful retries in 30-90 seconds rather than relying on length or grind?
8. **Personal-delta check.** Can the player tell whether they improved before comparing against global leaders?
9. **Remix-teaching check.** Do alternate objectives teach new viable playstyles rather than forcing arbitrary chores?
10. **Command-truth check.** Do bot orders produce visible acceptance, action, abandonment, and limits rather than silent obedience or magical behavior?
11. **Power-tradeoff check.** Is power routing a live readable tradeoff rather than a hidden optimization or spreadsheet?
12. **Sport-contact check.** Are passes, catches, tackles, intercepts, and goals server-fair and understandable under latency?
13. **Requeue-friction check.** Can players enter the next round/session almost immediately after the previous one ends?
14. **Extraction-clarity check.** Are exits, countdowns, attention, and stakes visible before commitment?
15. **Ambient-war check.** Do AI factions pursue goals against each other even when players do nothing, rather than acting only as player-seeking spawns?
16. **Scope-bound check.** Can the feature be piloted inside one lab/mode/map without committing the game to a new permanent genre?

## Bottom line

The first pass said the best imports were coordination, overtime, route mastery, public PvPvE pressure, timed powerups, and completion of existing movement/projectile tech. The second pass said the largest multiplier was recognizing, pacing, framing, and naming interactions Anabatic already simulates. The third pass said Anabatic already owned validated demos, leaderboard pilot, mode seam, territory-linked spawns, bot assignments, and player-to-bot calls. The fourth pass said the next multiplier was re-entry and shared scarcity. The fifth pass said the missing competitive shape was banked, boss-rallied, interference-driven PvPvE racing plus functional base wars.

The sixth pass adds the access and mastery multiplier:

**Anabatic should behave like a fast browser mastery arcade, not a shrunken persistent shooter. Instant guest entry, progressive controls, compact trials, personal bests, legible bot commands, sport-object depth, and session-length pressure rituals are worth more than extraction loot, vehicle breadth, hero identities, or unlimited creator scope.**

The highest-value sixth-wave additions are therefore:

- progressive control coaching and touch/control preset clarity,
- ephemeral session bests for guests,
- 30-90 second mastery trials with remix objectives,
- one-button contextual bot commands with truthful acknowledgement,
- pass-charged sport-object play with instant rematches,
- alternating frontline sectors with foothold overtime,
- prepare-then-pull cargo extraction without gear fear,
- pressure-clock PvE,
- bounded power routing as a decision layer,
- prebuilt readable mode variants,
- deterministic interaction density in authored maps.

Everything else should wait behind the same hard rule: deepen access, movement, projectiles, objectives, evidence, bots, and low-population resilience before adding breadth.
