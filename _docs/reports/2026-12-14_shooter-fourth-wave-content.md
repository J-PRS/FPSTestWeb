# Fourth-wave shooter future-content dig - Anabatic

**Date:** 2026-12-14  
**Status:** research menu, not an implementation plan  
**Companion to:** `_docs/reports/2026-12-14_tribes-future-content.md`, `_docs/reports/2026-12-14_adjacent-shooter-content.md`, `_docs/reports/2026-12-14_shooter-second-wave-content.md`, and `_docs/reports/2026-12-14_shooter-third-wave-content.md`

This is the fourth pass over relevant shooters. The first pass covered competitive and movement shooters. The second covered horde, extraction, roguelite, destruction, stylish combat, and reward loops. The third covered movement communities, sport modes, MOBA hybrids, objective rotation, heists, systemic shooters, coordination shooters, territory games, mechs, survival, loot, social modes, and failure lessons.

This pass fills the remaining large gaps: modern co-op PvE, round-based zombie/robot economies, authored wave defense, raid communication design, dynamic MMO-shooter events, asymmetric hunter/stealth games, squad-command tactical shooters, mass-scale command structures, spawn-insertion shooters, mobile-base sieges, systemic sandbox shooters, immersive sims, extraction stress design, current hero-shooter mutations, modular weapon crafting, and recent live-service failures.

The question remains narrow: what can strengthen Anabatic's movement-first projectile combat, low-population resilience, base/objective play, browser readability, and clip culture without inflating server cost or adding permanent power?

## Fit constraints

1. **Movement multiplication.** It should create route, speed, positioning, or momentum decisions.
2. **Projectile readability.** Slow or visible projectiles are a feature. Hitscan twitch, autoaim, and instant deletion are not.
3. **Cold-start resilience.** It must work with one player, bots, or creatures.
4. **Cheap authority.** The server must own outcomes without continuously streaming expensive state.
5. **Drop-in comprehension.** New browser players should understand feedback without reading a manual.
6. **Clip generation.** It should produce moments worth auto-extracting, watching, or sharing.
7. **No power-grind trap.** Unlocks can shape a match or a room; they must not become permanent stat superiority.

Priority marks:

- **S** - strong fit, high interaction multiplier, plausible near-term pilot.
- **A** - valuable but dependent on a system decision or another feature.
- **B** - useful later, narrow, or best as a room/mode variant.
- **C** - risky, redundant, high-cost, or mostly anti-fit.

## Internal truth checked for this pass

The fourth wave exposed several places where prior menus were either too optimistic or missing a seam:

- `client/src/ui/commandmap.ts` already exists as a T2-style full-field command map: hillshaded terrain, flags, conquest nodes, player blips, and debug spawn pools. It is not merely hypothetical. What is missing is player-authored ping/waypoint creation, spawn selection, squad-order context, and richer objective state.
- `server_bun/src/spawnPicker.ts` already scores spawn points by enemy clearance, own-base proximity, and objective pull. This is smart automatic spawning, not player choice. There is no Section 8-style burn-in map pick, drop insertion, or player-authored forward spawn selection.
- `server_bun/src/respawn.ts` is an automatic respawn timer with die-and-spectate holds. There is no reinforcement pool, respawn ticket economy, objective-triggered reinforcement wave, or teammate revive interaction.
- `shared/protocol.ts` uses `reviveOnly` as protection against dead-client liveness desync. It is not a teammate revive mechanic.
- `server_bun/src/RoomDeployables.ts`, `CombatHandler.ts`, and `MessageHandler.ts` already implement server-authoritative repair-beam target resolution and payment. Build/repair gameplay therefore has a real base. What is missing is a mode-level fortification economy, material scarcity, and phase rhythm.
- `server_bun/src/botCommand.ts` already assigns named responders to chase/return/escort/push/siege jobs. It is still an invisible automation layer, not a player-facing squad command system.
- `server_bun/src/Room.ts` already interprets team VGS objective calls for bots, but there is no contextual hotspot command language in the Republic Commando sense: secure this, breach this, snipe here, focus target, repair this, resupply here.
- `server_bun/src/modeModules.ts` is still a thin but real pluggable seam. Only `conquest` is registered today. New co-op, reinforcement, and rotation experiments should use this seam rather than mutate Room directly.
- `client/src/game/waveDirector.ts` is a hybrid offline wave director with scripted beats and a credit pool. It currently belongs to the offline client loop, not a server-authoritative multiplayer co-op mode. Treat server co-op waves as missing infrastructure, not as already solved.
- Mortar deployables, artillery-flavored weapons, sensors, jammers, shields, inventory pads, warp beacons, creatures, and repair tools exist. There is no unified support-call budget or commander/team-voted strike system behind them.
- No reinforcement/stratagem input combo system exists. This is probably good for core movement play: Helldivers-style directional input rituals would fight skiing and aiming. The useful lesson is deliberate commitment, not button gymnastics.
- No persistent extraction inventory, gear-loss insurance, raid loot value, trader economy, hideout, or permanent wounded-body simulation exists. Those remain anti-fit.
- No hero roster, hero team-up matrix, champion-specific hitboxes, card-token round economy, or modular stat weapon crafting exists. Those are direction changes, not content additions.
- No cross-game persistent metawar exists. Dust 514 is a warning against promising strategic persistence before the core FPS is excellent.
- No downed-but-not-out state, execution restore loop, nonlethal arrest loop, fire propagation surface, or general manipulable object ecology exists. Some are useful in bounded forms; none should be silently treated as already present.

## External references consulted

Representative public sources for the exact mechanics being mined:

- Helldivers 2 watering-hole cooperation, shared resupply, sample drops, reinforcement placement, team weapons, always-on friendly fire, and stratagem loadout coordination: https://blog.playstation.com/2024/03/12/helldivers-2-how-arrowhead-turned-the-twin-stick-shooter-original-into-a-bombastic-ps5-sequel/ and https://www.arrowheadgamestudios.com/2023/07/dive-into-the-co-op-and-combat-of-helldivers-2/ and https://blog.playstation.com/2024/02/02/helldivers-2-hands-on-report-chaotic-co-op-and-empowering-stratagems/
- Call of Duty Zombies round scaling, essence/door buys/wall buys/mystery box/perks/Pack-a-Punch, armor and enemy mutation telegraphy, traps, jump pads, and main-quest Easter eggs: https://en.wikipedia.org/wiki/Call_of_Duty_Zombies and https://www.callofduty.com/uk/en/blog/2025/09/call-of-duty-black-ops-7-zombies-deep-dive
- TF2 Mann vs Machine bomb-carrier escalation, money collection roles, tank pressure, upgrade stations, canteens, path holograms, and wave-specific preparation: https://wiki.teamfortress.com/wiki/User:Toomai/MvM_strategy_overhaul and https://www.pcgamer.com/team-fortress-2-guide-how-to-tackle-mann-vs-machines-expert-mode/ and https://steamcommunity.com/sharedfiles/filedetails/?id=317975919
- Titanfall 2 Frontier Defense authored wave compositions, harvester retries, attack routes, mortar/nuke/cloak enemy roles, shop purchases, turret placement, and role readability: https://www.griffindean.com/frontier-defense-20.html and https://titanfall.wiki.gg/wiki/Frontier_Defense and https://www.pcgamer.com/titanfall-2s-horde-mode-brings-warmth-and-teamwork-to-a-brilliant-if-strangely-forgettable-fps/
- Destiny raid goals: communication, accountability, role responsibility, encounter teaching, minimal UI, environment-first mechanics, and strikes as low-cooperation relaxation: https://gameinformer.com/b/features/archive/2015/08/27/bungie-talks-destinys-raid-philosophy-for-kings-fall- and https://www.gamedeveloper.com/design/how-world-of-warcraft-inspired-destiny-s-raids and https://gameinformer.com/b/features/archive/2016/08/22/raiders-of-the-lost-art-destinys-developers-explains-their-raid-development-process
- Starship Troopers Extermination base building, ore budget, build/defense phases, mutators, node-based mission planning, and horde-mode lessons: https://www.starshiptroopersextermination.com/game-features/strategic-base-building and https://www.kentnoble.com/starship-troopers-extermination and https://starshiptroopersextermination.wiki/horde-mode/
- Outriders aggressive healing, anti-cover incentives, class-specific aggression loops, and mobility/power identity: https://www.polygon.com/guides/22369899/outriders-cover-how-to-heal-survive-health/ and https://www.unrealengine.com/developer-interviews/outriders-features-high-mobility-combat-coupled-with-deep-rpg-mechanics
- Space Marine 2 horde/elite target division, executions restoring armor, telegraphed parry/dodge/gun-strike feedback, and operations class composition: https://www.wargamer.com/warhammer-40k-space-marine-2/enemies and https://news.xbox.com/en-us/2024/08/07/warhammer-40000-space-marine-iis-pve-operations-mode-feels-like-a-whole-separate-game/ and https://store.epicgames.com/en-US/news/warhammer-40000-space-marine-2-guide-campaign-operations
- Firefall dynamic event rules, environment-shaped events, event consequences, Activity Director pacing/order/teaching, feature rollback, and overcomplicated progression warnings: https://www.greenstorm.net/games/firefall/ and https://www.pcgamesn.com/firefall/red-5-on-fixing-firefall-usually-the-right-decisions-are-the-toughest and https://www.pcgamer.com/firefall-review/
- Global Agenda sidegrade equipment, respec freedom, class flexibility, jetpack transport, too-many-modes feature overload, and Hi-Rez's own retrospective lesson: https://www.gamesradar.com/global-agenda-review/ and https://www.engadget.com/2011-02-01-global-agenda-year-one-retrospective.html and https://steamcommunity.com/app/444090/discussions/0/343787283746608691/
- Evolve 4v1 implementation burden, monsters and hunters playing different games, role-locking pain, monster loneliness, and telemetry-driven balance: https://www.gamedeveloper.com/design/-i-evolve-i-dev-4v1-gameplay-caused-more-problems-that-we-ever-imagined- and https://www.gamedeveloper.com/design/why-evolve-is-dead and https://www.gamesradar.com/what-evolves-monster-taught-me-about-failings-4v1-multiplayer/
- Dead by Daylight real fear, asymmetric goals, helplessness, hide-and-seek prototype, first-person constrained killer vision, and procedural disorientation: https://www.gamedeveloper.com/design/crafting-an-asymmetric-multiplayer-horror-experience-in-i-dead-by-daylight-i- and https://cjleo.com/blog/scare-tactics-game-design-of-fear-in-dead-by-daylight/
- Depth's diver/shark iteration, objective escort anchor, heartbeat/sonar/flare information games, and abandoned one-versus-four inconsistency: https://www.gamedeveloper.com/business/a-personal-post-mortem-on-depth and https://www.polygon.com/2014/11/5/7163455/depth-overview-gameplay-video/
- Predator Hunting Grounds fireteam objectives against AI, mud counter-thermal play, sound bubbles, clicking cloak audio, spotting, extraction, and hunter/hunted inversion: https://blog.playstation.com/2019/09/11/everything-we-learned-about-predator-hunting-grounds-at-gamescom-2019/ and https://predator.illfonic.com/about/
- Splinter Cell Spies vs Mercs first-person versus third-person asymmetry, terminal pressure, both-sides round switching, light/shadow/verticality, and three-entrance room guidance: https://blog.playstation.com/2013/05/07/splinter-cell-blacklist-spies-vs-mercs-detailed/ and https://www.huffpost.com/entry/project-stealth-the-futur_b_5507986
- Nosgoth asymmetric human/vampire combat, side switching as fairness, supply-cache forced movement, Siege objective adaptation, and vertical vampire map cost: https://www.thesixthaxis.com/2014/04/14/interview-william-beacham-on-nosgoth-balance-the-legacy-of-kain-community/ and https://www.mmorpg.com/interviews/nosgoth-design-director-talks-alpha-siege-mode-and-more-2000103195 and https://www.siliconera.com/nosgoth-proof-everything-balance/
- Aliens vs Predator rock-paper-scissors species handicaps, vision modes, marine vulnerability, infestation cohesion, and asymmetric class-play difficulty: https://sites.google.com/site/avpclassic2000/information/development-history and https://www.sknr.net/2008/06/19/aliens-vs-predator-2-interview/
- Republic Commando one-button contextual maneuvers, squad stances, sniping/slicing/demolition/breach hotspots, and focus-target commands: https://www.gamespot.com/articles/star-wars-republic-commando-designer-diary-1-building-the-squad/1100-6112330/ and https://www.gamespot.com/articles/star-wars-republic-commando-feature-preview/1100-6117700/
- SWAT 4 rules of engagement, compliance, nonlethal scoring, context-sensitive door commands, reporting, evidence, and deliberate movement: https://www.gamespot.com/reviews/swat-4-review/1900-6121423/ and https://scientificgamer.com/thoughts-swat-4/
- Brothers in Arms find/fix/flank/finish, fire team versus assault team, command ring, suppression state, and deliberate player inaccuracy: https://www.gamesradar.com/brothers-in-arms-earned-in-blood-review/2/ and https://en.wikipedia.org/wiki/Brothers_in_Arms:_Road_to_Hill_30
- Ghost Recon Advanced Warfighter cross-com shared battlefield views, support-unit nodes, tactical map orders, and co-op leader waypoint assignment: https://www.gamespot.com/articles/tom-clancys-ghost-recon-advanced-warfighter-qanda-the-cross-com/1100-6144983/ and http://xbox360.gamespy.com/xbox-360/tom-clancys-ghost-recon-3/689298p1.html
- Rising Storm/Red Orchestra asymmetric commander abilities, anti-air information windows, ambush spawns, morale, banzai suppression, squad-leader spawning, territories/countdown modes, and suppression as psychological pressure: https://www.gamedeveloper.com/design/game-design-deep-dive-the-asymmetric-multiplayer-of-i-rising-storm-2-vietnam-i- and https://ready-up.net/2010/12/30/red-orchestra-2-heroes-of-stalingrad/
- MAG nested squads/platoons/company, FRAGO bonuses, leadership channels, strike assets, tutorial failure, and command structure collapse when players do not understand it: http://ps3.gamespy.com/playstation-3/socom-4/1070155p2.html and https://www.warpzoned.com/2011/01/the-g-spot-looking-back-at-mag-one-year-later/ and https://blog.playstation.com/2010/02/25/mag-developer-tips-platoon-leader/
- Section 8 burning-in spawn choice, requisition vehicles/turrets/supplies anywhere, dynamic combat missions triggered by player behavior, and unpredictability as design goal: https://www.gamedeveloper.com/game-platforms/interview-i-section-8-i-producer-siwiak-on-reinventing-the-multiplayer-fps and https://www.destructoid.com/interview-robert-siwiak-producer-of-section-8/
- Battlefield 2142 Titan mode missile-silo map layer, shield failure, boarding as faster risky path, console/core destruction, and competing task tension: https://battlefield.fandom.com/wiki/Titan_(Game_Mode) and https://www.gamespot.com/articles/battlefield-2142-updated-hands-on-and-qanda-gameplay-the-history-of-2142-titan-mode-and-much-more/1100-6153080/
- Starhawk Build and Battle structure drops without leaving combat, limited per-map structure portfolios, vehicle garages, spawn-camping line-of-sight lessons, and battlefield reshaping: https://blog.playstation.com/2011/05/17/building-and-battling-dylan-jobe-discusses-starhawk/ and https://andrew-weldon.design/starhawk-multiplayer.htm
- Dust 514 orbital bombardment promise, cross-game scope failure, lobby-shooter reality, gear loss without a compelling core FPS, and persistence warnings: https://www.pcgamesn.com/project-nova/how-the-inherent-problems-of-dust-514-gave-rise-to-project-nova-the-new-eve-fps and https://www.engadget.com/2013-11-03/eve-evolved-what-dust-514-should-have-been.html
- STALKER A-Life online/offline simulation, global navigation, NPC goals, faction ecology, cascading encounters, day/night behavior, and player-independent world events: https://www.gamedeveloper.com/game-platforms/interview-inside-the-ai-of-i-s-t-a-l-k-e-r-i- and https://soc.stalker-game.com/cms.php?page=gameplay and https://www.gamedeveloper.com/design/a-life-an-insight-into-ambitious-ai
- Far Cry 2 fire propagation, chaos surfing, systemic danger, player-agnostic systems, and the cost of deep simulation focus: https://www.gamedeveloper.com/game-platforms/interview-how-i-far-cry-2-i-s-fire-fuels-spreads and https://www.theexaminedgame.com/hell-broke-loose-the-making-of-far-cry-2-clint-hocking-creative-director/
- Prey 2017 Gloo Cannon dual combat/traversal purpose, Mimic object paranoia, holistic station topology, recycler interactions, and multipurpose props: https://www.pcgamer.com/the-making-of-preys-gloo-cannon/ and https://www.gamedeveloper.com/design/how-prey-succeeds-in-giving-players-space-to-tell-their-own-stories and https://bethesda.net/en-US/news/prey-mimic-madness
- Dishonored Blink transforming slow stealth into fast stealth, differentiated powers, analog AI awareness, view cones, route choice, lethal/nonlethal expression, and free baseline movement power: https://www.gamesradar.com/making-dishonored/ and https://blog.playstation.com/2012/08/21/dishonoreds-harvey-smith-reboots-the-stealth-genre/
- BioShock plasmid/environment interactions, security cameras/turrets/bots as hackable systems, vending machine subversion, adam as integrated fiction/economy, and shooter customization without forced RPG framing: https://www.gamespot.com/articles/bioshock-qanda-final-impressions-from-gamespot-and-final-thoughts-from-ken-levine/1100-6176698/ and https://www.feralinteractive.com/en/manuals/bioshockremastered/latest/steam/
- Void Bastards dual-layer planning, ship-class layout literacy, abort decisions, procedural missions with logical patterns, and System Shock-style interacting systems: https://www.gamedeveloper.com/business/road-to-the-igf-blue-manchu-s-i-void-bastards-i- and https://www.dualshockers.com/void-bastards-interview-jonathan-chey-pc-xb1/
- Deathloop information as progression, four districts by four time periods, player-authored campaign order, invasion as boss fight, Reprise asymmetry, escape valve, and open sightline level design: https://blog.playstation.com/2021/10/26/arkane-on-creating-deathloops-unique-pvp/ and https://bethesda.net/en-US/news/the-design-of-deathloop-developer-ama-highlights and https://www.gamedeveloper.com/design/to-support-two-players-arkane-made-i-deathloop-s-i-levels-more-open-than-ever
- Superhot one-core-rule clarity, readable red/black/blue affordance language, improvisation, and why a strong gimmick must resonate through the whole game: https://www.gamedeveloper.com/design/road-to-the-igf-superhot-team-s-i-superhot-i- and https://www.polygon.com/2016/3/15/11230922/superhot-designer-drops-the-mic-at-gdc/
- Escape from Tarkov raid topology, rat/chad/casual risk profiles, trader/hideout metagame, gear fear, forced spatial literacy, no dead loot, and extraction pressure: https://fischerdesign.medium.com/tarkov-breaking-the-rules-ae67fde10848 and https://occybyte.com/src/tarkov_final.pdf
- Delta Force Warfare/Operations dual-mode philosophy, tactical preparation plus fluid execution, large-map identity, combat density, and cross-platform scope warnings: https://store.epicgames.com/en-US/news/delta-force-behind-the-scenes-interview-cover-story and https://gamingtrend.com/interviews/team-jades-ricky-liao-reveals-map-design-philosophies-2/
- Deadlock soul orb last-hit/deny as shooter interaction, vertical lanes, movement/parry/stamina, shared income, lane redesign lessons, and map exploration mode: https://www.pcgamer.com/games/moba/deadlock-s-lanes-are-utterly-fascinating-when-it-comes-to-moba-design-and-it-s-because-of-its-shooter-elements-not-in-spite-of-them/ and https://www.deadlock-hq.com/patches/2025-02-25-map-rework-update
- FragPunk shard cards as rule-breaking suspense, sports-rule inspiration, card tokens, ban/pick regulation, dynamic investment, and round novelty: https://news.xbox.com/en-us/2025/04/25/fragpunk-shard-cards-break-the-rules-first-person-shooters/ and https://www.pcgamer.com/games/fps/in-a-sea-of-copycat-hero-shooters-fragpunk-is-doing-it-right/
- Marvel Rivals team-up abilities, class composition, hero fantasy versus fairness, environmental destruction, and tactical synergy expectations: https://www.unrealengine.com/en-US/developer-interviews/unreal-engine-powers-marvel-rivals-to-create-a-new-multiverse-of-marvel-heroes and https://sea.ign.com/marvel-rivals/222400/interview/marvel-rivals-designer-dishes-on-environmental-destruction-and-hero-synergy-ign-first
- Spectre Divide duality as density solution, integration through maps/weapons/abilities, onboarding burden, launch server failure, pricing frustration, and shutdown: https://80.lv/articles/nate-mitchell-and-matt-hansen-on-the-death-of-spectre-divide-mountaintop-studios and https://gamesbeat.com/it-took-four-years-to-find-the-fps-fun-with-spectre-divide-interview/
- Concord product-market failure: no unique hook, generic characters, paid entry in a free genre, crowded forever-game market, weak marketing, and forgettability: https://www.theverge.com/2024/9/4/24235163/concord-cancellation-live-service-games and https://www.midiaresearch.com/blog/concord-has-been-taken-offline-what-went-wrong
- XDefiant failure: engine/netcode debt, content starvation, live-service resource mismatch, strong acquisition but weak retention, and inability to correct fundamental architecture: https://www.gamespot.com/articles/why-did-xdefiant-fail-game-director-weighs-in-as-he-quits-gaming-industry/1100-6532127/ and https://news.ubisoft.com/en-us/article/1EywTnGrZdDqCoxKs2zNhZ/ubisoft-discontinues-development-on-xdefiant
- Gotham City Impostors movement gadgets as role selection, gliders/roller skates/grapples/jump shoes, vertical map affordances, challenge-mode teaching, and body-type tradeoffs: http://pc.gamespy.com/pc/batman-gotham-city-imposters/1226230p1.html and https://www.gamesradar.com/gotham-city-impostors-preview-jokers-take-multiplayer/
- Loadout modular weapon crafting, test-before-buy loop, viable experimentation, health/tesla/pyro payload identity, mode mutations, and server-trouble warning: https://www.gamespot.com/reviews/loadout-review/1900-6415663/ and https://www.pcgamer.com/loadout-review/

## Executive answer

The fourth wave adds one major correction and one new structural conclusion.

The correction: **Anabatic already has a command map, objective-aware automatic spawn picking, server-authoritative deployable repair, and an offline wave director.** The prior sequencing should stop talking as if every information/defense layer is greenfield. The missing pieces are precise: player-authored command/pings, player-influenced insertion, server-authoritative co-op waves, reinforcement rules, and squad-command visibility.

The structural conclusion: **the best fourth-wave imports are about shared scarcity and re-entry, not more weapons.** Helldivers, Zombies, MvM, Frontier Defense, Section 8, Titan mode, and extraction shooters all create meaning by forcing players to decide how they return, what they spend, where they regroup, what they carry, and which objective risk is worth it.

The strongest new imports are:

1. **Player-influenced insertion.** Section 8's burn-in is unusually close to Anabatic: choose a safe insertion envelope, drop into the fight, and make re-entry itself a movement play. The existing spawn picker can remain the safety authority, but players need agency over base-versus-forward insertion.
2. **Reinforcement as a visible co-op resource.** Helldivers proves shared respawn/reinforcement pressure creates cooperation without permanent power. This is stronger than adding a downed state. Make lives, reinforcements, or objective-triggered waves visible in PvE/PvPvE modes.
3. **Build/repair rhythm around shared budgets.** MvM, Frontier Defense, Starship Troopers, and Starhawk all show that defense is interesting when players choose what to repair, move, replace, or abandon. Anabatic already owns repair authority; it lacks the economy and pacing wrapper.
4. **Watering-hole cooperation.** Helldivers' resupply, samples, reinforcement placement, and team weapons gather players naturally. Anabatic already has inventory pads/stations, repair targets, beacons, and base assets. These should become visible regrouping anchors instead of isolated equipment interactions.
5. **Dynamic events need a director, not randomness.** Firefall's hard lesson is that environment-shaped events destroy pacing unless an activity director sequences, teaches, and spaces them. Anabatic can do this cheaply with contracts/public events because its world is room-local rather than a persistent MMO.
6. **Contextual squad commands are the missing bot interface.** Republic Commando's one-button hotspot model fits Anabatic far better than RTS control. Look at a thing, issue one context action, and let TeamCommand assign named responders. This completes the third-wave visible-bot-command conclusion.
7. **Objective sieges need two pressure paths.** Battlefield 2142 Titan mode is a strong template: hold map objectives for slow pressure or board/breach for fast risky progress. Anabatic base raid/conquest can use this dual-path structure without massive vehicles.
8. **Systemic worlds should be level-of-detail simulations.** STALKER's online/offline A-Life lesson is directly compatible with cheap authority: distant war events can be abstract edges and outcomes; nearby events become fully simulated. Do not stream a living world continuously.
9. **Interactive denial economies fit projectiles.** Deadlock's soul orb is valuable because resource denial is a shooting skill. Anabatic should not import lanes or farm, but floating objective energy/cargo that can be secured or denied by projectile fire is highly compatible.
10. **Rule modifiers belong in transparent mutator slots.** FragPunk and Back 4 Blood both show that suspense comes from known rule bends. Anabatic should expose room/mode mutators as readable cards/modifiers, not silently tune hidden knobs.

Strong anti-imports from this wave:

- gear fear, insurance, raid inventory, permanent extraction loss, and trader economies,
- persistent cross-game strategic wars or orbital-link promises,
- full one-versus-many competitive asymmetry with a lone player role,
- tactical high lethality, arrest rules, suppression aim punishment, and slow clearing as core play,
- directional-input stratagem rituals while skiing/fighting,
- hero-specific movement/health/hitbox asymmetry and team-up dependency matrices,
- procedural/modular weapon stats as power progression,
- universal time manipulation in multiplayer,
- fire propagation or rich physics chaos as always-on core systems,
- feature breadth for its own sake. Global Agenda, Dust 514, Concord, XDefiant, and Spectre Divide all warn that a shooter dies when the core loop is not deep, stable, and legible before expansion.

## Family findings

### 1. Helldivers 2 - cooperation comes from gravity wells, not instructions

**What it proves.** Helldivers 2 forces cooperation by creating watering holes: shared resupply drops, samples left on corpses, reinforcement placement, team weapons, and mission objectives that are easier when players converge. Friendly fire and chaotic stratagems make players think about each other's bodies. The design goal is not "tell players to cooperate"; it is to make being near another player emotionally safer and mechanically useful.

**Current overlap.** Anabatic already has inventory/healing pads, deployables, repair tools, beacons, base assets, sensors, shared objectives, and bot fill. It does not yet have a server-authoritative co-op mission shell where these objects become scarce shared lifelines. It also has no reinforcement pool or mission-carried samples/cargo.

**Import candidates.**

- **S - reinforcement budget.** In co-op contracts or defense modes, dead players consume a visible shared reinforcement pool. Completing objectives can add reinforcements. This creates stakes without gear loss.
- **S - regrouping anchors.** Make stations, ammo/repair caches, forward beacons, and extraction points explicitly visible as team watering holes on command map and HUD.
- **A - dropped mission cargo.** Important samples/cores/power cells drop where a carrier dies. Retrieval becomes a route decision and creates heroic recoveries.
- **A - paired heavy equipment.** One player carries or deploys the weapon/frame, another carries power/ammo/stabilizer, or one marks while another fires. This is more Anabatic-compatible than literal assist-reload animation.
- **A - deliberate support calls.** Support strikes/resupply should require commitment: stand still briefly, hold a channel, paint a target, or survive a delay. Do not copy directional-code inputs that fight movement.
- **B - friendly-fire pressure in PvE mutators.** Explosive self/team consequences already matter through knockback. Full friendly damage in casual browser rooms would create griefing, so use it as a clearly labeled hardcore contract modifier.
- **C - stratagem dance input.** Requiring directional combos while moving/aiming is anti-fit for a ski shooter.
- **C - always-on chaotic orbital spam.** Spectacle must be rare, telegraphed, and budgeted.

**Why it matters.** This is the clearest modern proof that co-op players do not need classes or complex roles. They need shared scarcity, physical reasons to converge, and recoverable mistakes.

### 2. Call of Duty Zombies and Mann vs Machine - round economies make defense legible

**What they prove.** Zombies turns survival into an economy of doors, wall buys, perks, traps, mystery risk, Pack-a-Punch timing, and map expansion. MvM turns defense into an objective chase: bomb path, carrier escalation, tank pressure, money collection, upgrades, canteens, and wave-specific preparation. Both create a repeating loop of earn, spend, prepare, defend, and relocate.

**Current overlap.** Anabatic has repair, deployables, waves only offline, stations, energy, and base assets. It lacks server-authoritative wave progression, shared round currency, map-unlock decisions, bomb-carrier pressure, and prepare/defend phase presentation.

**Import candidates.**

- **S - visible defense phases.** Preparation, wave active, cleanup, and breach/emergency states should be explicit. Players need to know when repair/resupply is safe.
- **S - wave-preview composition.** Show icons or silhouettes of incoming pressure: runners, shielded, artillery, swarm, elite, carrier, tank analogue. MvM's preparation depends on this.
- **A - shared defense currency.** Kills/objectives feed a team pool spent on repair, gates, turret overcharge, ammo, reinforcement, or one support call. Avoid personal upgrade power.
- **A - carrier escalation objective.** A bomb/core/creature carrier that grows stronger the longer it lives creates target priority without needing high enemy count.
- **A - trap and route ownership.** Doors, gates, jump pads, barriers, and base power can be activated for a cost. Map expansion should be a tactical decision in defense modes, not just static geometry.
- **B - mystery-box analogue.** A random support drop is acceptable in PvE if cost, table, and outcome are visible. It should not replace authored loadout clarity.
- **B - perk-like temporary boons.** One-life or one-wave boons are fine. Permanent stat perks are not.
- **C - endless zombie scaling as core retention.** Endless scaling becomes numerical sponge combat. Anabatic needs authored pressure shapes and extraction/end conditions.
- **C - price-of-entry PvP economy.** These economies belong to co-op/PvPvE, not competitive CTF.

**Why it matters.** Wave defense is not "spawn more creatures." It is a budgeting game with a clock, a route, and a visible threat.

### 3. Titanfall 2 Frontier Defense - authored waves create teachable mastery

**What it proves.** Frontier Defense's strongest pieces are authored wave compositions per map, clear enemy roles, harvester retries, between-wave shop purchases, positioning roles, and low-intensity room for learning the combat system. Mortar units demand roamers, nuke units demand spacing, cloak drones demand target priority, and harvester pressure forces role coverage.

**Current overlap.** Anabatic already has creature species, bot roles, deployables, repair, and offline scripted/credit wave logic. It lacks server-authoritative wave composition, defense object health/reset rules, and role-readable enemy behavior in multiplayer.

**Import candidates.**

- **S - authored wave recipes.** Each defense map should have named compositions and route intentions, not only adaptive randomness. Director variation should remix within legible recipes.
- **S - pressure-role taxonomy.** Enemies should be introduced by what they force: spread out, focus fire, leave the objective, defend the repairer, intercept, or silence a lane.
- **A - limited retries as match texture.** Letting a failed wave reset once or twice is kinder than instant game over and creates dramatic repair/recovery rounds.
- **A - defense-score decomposition.** Score objective health retained, deaths, repairs, wave clear speed, rescue/retrieval, and reinforcements remaining. This is stronger than kill count.
- **A - low-intensity learning mode.** Co-op defense can be the safest place to teach movement, deployables, repair, base power, and objective reading.
- **B - player-placed light turrets per wave.** Anabatic already has deployable caps/TTL; wave mode can grant bounded placement permits rather than free permanent accumulation.
- **C - Titan-scale power fantasy as normal infantry play.** Heavy frames should be temporary reinforcement content, not baseline.

**Why it matters.** This is the best model for turning Anabatic's systems into a co-op mode players can learn, repeat, and discuss.

### 4. Destiny raids and strikes - communication mechanics must be visible in the world

**What they prove.** Destiny raids deliberately challenge coordination and accountability, not just aim. Bungie learned that MMO-style buff-stack UI fails in first person. Mechanics must be expressed through environment, objects, enemy behavior, positioning, and concise state. Strikes intentionally require less coordination and provide low-stress combat flow.

**Current overlap.** Anabatic already has strong environmental/objective objects: flags, generators, nodes, sensors, deployables, repair targets, carriers, creatures. It does not yet have multi-stage co-op encounter mechanics or explicit role responsibility.

**Import candidates.**

- **A - one mechanic at a time.** A contract encounter should have one central rule, one complication, and one escalation. Never five simultaneous icons.
- **A - distributed physical responsibilities.** Carry a core, stand on a plate, repair a relay, paint a target, defend a carrier, break a shield. Roles should be verbs in the world.
- **A - teach then test.** First exposure is safe or low pressure, second exposure adds combat, final exposure adds movement/time pressure. This suits contracts.
- **B - low-cooperation strike track.** Not every co-op mission should demand raid communication. Some should be relaxing combat movement with light objectives.
- **B - accountability moments.** Let a player visibly succeed or fail at a role without blame-heavy UI: the carrier dropped the core, the repairer restored the relay, the painter enabled the strike.
- **C - six-player raid complexity.** Browser room size, session length, and voice assumptions do not support full raid design.
- **C - hidden buff/debuff icon mechanics.** If the world cannot show it, Anabatic should not use it.

**Why it matters.** The lesson is not raid size. It is that cooperative mechanics must be legible through spatial action.

### 5. Starship Troopers, Space Marine 2, Outriders - co-op pressure should force forward decisions

**What they prove.** Starship Troopers uses build/defense phases, ore budgets, base structures, and extraction pressure. Space Marine 2 divides targets into horde clear, elite duel, and execution armor restoration. Outriders makes aggression the healing mechanism so cover is for enemies, not players. All three punish passive play differently.

**Current overlap.** Anabatic movement already punishes passivity in PvP. Co-op PvE needs systems that reward advancing, retrieving, repairing, or repositioning instead of turtling forever.

**Import candidates.**

- **S - aggression-linked recovery in PvE.** Health/energy pickups, armor restore, or reinforcements should be tied to objective progress, close-range finishes, retrieval, or forward pressure. Do not make passive corner defense the optimal loop.
- **A - execution/finisher resource restore.** In PvE, a visible staggered elite can be finished for armor/energy. This creates risk-reward movement into danger. Keep it out of core PvP.
- **A - horde/elite target division.** Some enemies pressure area denial, others demand focused burst, others threaten the objective. Players can naturally divide labor without classes.
- **A - build budget plus extraction decision.** In defense contracts, players choose whether to spend resources for one more wave or extract with what they earned. The chicken-out decision is good drama.
- **B - continuous pressure escalation.** World War Z-style constant trickle can replace strict rounds late in a defense, taxing ammo/repair rather than simply raising health.
- **C - melee execution invulnerability.** PvP fairness forbids hidden invulnerability; PvE animations must not freeze shared time.
- **C - class-locked operations.** Anabatic should use equipment/mission roles, not hard class composition requirements.

### 6. Firefall - dynamic events fail without pacing, order, and teaching

**What it proves.** Firefall's best dynamic-event definition remains useful: valid in many locations, shaped by the environment, and shaping the environment afterward. Its failure lesson is equally important: once events can happen anywhere, the developer loses control of pacing, order, and teaching. The Activity Director existed to rebuild those arcs. Firefall also warns against overcomplicated progression/crafting and feature churn.

**Current overlap.** Anabatic does not need persistent MMO events. It does have room-local public events, creatures, conquest, contracts, and adaptive pressure opportunities. Because rooms reset, it can control event sequencing far more cheaply.

**Import candidates.**

- **S - event director.** A small server-side scheduler chooses event type, location, warning, escalation, success/failure consequence, and cooldown. It should know recent intensity and player distribution.
- **A - environment-shaped event templates.** A creature nest, crashed pod, power surge, sensor storm, or bounty target should behave differently in open field, base, canyon, or node territory.
- **A - consequences outlive the event.** Winning or losing changes the local war for a few minutes: node exposed, creature pressure reduced, forward spawn enabled, artillery path opened, extraction route marked.
- **A - teaching order.** Introduce simple event types before compound events. Do not drop players into maximum chaos as the first impression.
- **B - thumping analogue.** Players can choose to activate a noisy resource/objective harvester that attracts escalating pressure. This is a self-selected risk event and fits extraction/contract play.
- **C - endless random event soup.** Random without sequencing becomes noise.
- **C - crafting/progression complexity.** Firefall's own rollback is the warning.

### 7. Global Agenda - sidegrades and respecs fit, feature sprawl does not

**What it proves.** Global Agenda mixed jetpacks, aimed shooting, classes, instanced PvE/PvP, raids, open zones, crafting, agencies, and AvA. Its strongest idea was sidegrade equipment plus freely reassigned skills: higher level meant more options, not simple superiority. Its own developers later said the game had too many features and modes to maintain depth.

**Current overlap.** Anabatic already follows the correct sidegrade philosophy in most equipment/perk design. It also already risks feature sprawl across modes, creatures, deployables, transports, mutators, labs, and meta systems.

**Import candidates.**

- **S - sidegrade rule restated.** Any new unlock should change role, route, information, or timing, not numerical superiority.
- **S - respec-friendly experimentation.** Loadouts should be editable within clear station/mode rules. Players should never feel permanently locked into a mistake.
- **A - classless role presets.** Global Agenda's class clarity can become editable presets: assault, medic/support, recon, technician/robotics. Presets teach contribution without hard classes.
- **A - feature-depth gate.** No new mode ships unless it can state its unique objective verb, bot behavior, failure state, score evidence, and first-minute player answer.
- **C - five half-deep modes at once.** The mode seam makes adding modes cheap; the design cost remains high.
- **C - MMO feature gravity.** Crafting, auction, persistent agencies, world map, raids, and quest zones are not content merely because they are possible.

### 8. Evolve, Dead by Daylight, Depth - one-versus-many creates loneliness and implementation explosions

**What they prove.** Evolve's hunters and monsters practically played different games, making content and balance expensive. The monster also lacked teammates to learn from or share the moment with. Dead by Daylight works because asymmetric goals, constrained information, helplessness, and hide-and-seek tension are the core, not a side mode. Depth only found coherence after anchoring the divers to an escort robot objective and simplifying earlier uncertain prototypes.

**Current overlap.** Anabatic has creatures and species behavior, but its competitive core is symmetric teams. It has bots that can occupy monster/hunter roles without requiring a lonely human. This is an advantage.

**Import candidates.**

- **A - AI-first monster role.** If a powerful monster exists, let it be server/bot-controlled by default. Players can hunt it together. This avoids queue dependence and social isolation.
- **B - rotating hunter mutator.** If players control the monster, rotate the role frequently, keep rounds short, and side-swap. Do not build permanent ranked roles around it.
- **A - objective anchor.** Asymmetric hunts need a noncombat clock: escort robot, generators, nests, extraction, samples, or base destruction. Pure hide-and-seek stalls.
- **A - fear through constrained information, not helplessness.** Audio cues, motion memory, partial intel, cloak clicks, heartbeat-like proximity hints, and environmental disturbances can create dread while preserving counterplay.
- **B - constrained vision as monster balance.** A first-person limited view or sensor dependency can make a powerful hunter escapable without weakening its damage.
- **C - separate mechanics per side.** Evolve's implementation explosion is the warning. Shared movement/projectile physics should remain intact.
- **C - lone-player responsibility for match quality.** If one bad player can end everyone's round in one minute, the format is anti-fit.

### 9. Predator, Spies vs Mercs, Nosgoth, AvP - asymmetry works through information and side switching

**What they prove.** Predator Hunting Grounds gives the fireteam AI objectives while the predator hunts; mud, cloak clicks, sound bubbles, spotting, and extraction create counterplay. Spies vs Mercs uses first-person power versus third-person stealth control, then switches sides. Nosgoth accepts faction imbalance inside a half because both teams play both sides. AvP shows three-way asymmetry can be rock-paper-scissors but is extremely hard to balance.

**Current overlap.** Anabatic already has cloak, motion sensors, intel memory, base sensor sweeps, and radar/minimap information layers. It does not have a structured hunter/infiltrator mode or explicit side-swap scoring.

**Import candidates.**

- **A - side-swap asymmetric rounds.** If teams use different tools, fairness comes from mirrored halves and combined score, not perfect within-half equality.
- **A - detection/counter-detection verbs.** Mud analogue: moving slowly, staying low, killing motion, jamming sensors, or using terrain cover reduces detection signatures at a cost. Counter: sound, motion memory, sensor sweep, cloak ripple/audio.
- **A - objective pressure for the hunted.** The hunted side should infiltrate, hack, steal, plant, escort, or extract against AI/timer pressure. They should not simply wait to be found.
- **B - terminal hack pressure.** A hack can require initiating exposure followed by area control while progress continues. This creates cat-and-mouse without forcing the attacker to stand visible forever.
- **B - three-faction party chaos.** AvP-style three-way hunts are better as party mutators than core modes.
- **C - species-specific traversal as core.** Wall-crawling aliens or flying vampires break map cost and movement equality.
- **C - stealth without noise.** Information asymmetry only works when actions leak clues.

### 10. Republic Commando, SWAT 4, Brothers in Arms - contextual squad commands beat RTS control

**What they prove.** Republic Commando made squad control fast by putting contextual maneuvers in the world: breach, snipe, slice, demolish, heal, focus fire. SWAT 4 shows context-sensitive door/stack/clear commands and scoring consequences can create deliberate tactical behavior. Brothers in Arms abstracts fire and maneuver into find/fix/flank/finish with fire teams and assault teams.

**Current overlap.** Anabatic's TeamCommand already deconflicts bots but cannot be deliberately steered except through broad VGS calls. This is a major unfinished seam.

**Import candidates.**

- **S - context command lens.** Aim at a thing and get one relevant command: bots secure here, repair this, attack target, escort carrier, breach structure, defend pad, resupply here, retreat to me.
- **S - named responder feedback.** The command response should name or mark the bots accepting it. No response means no valid responder, not silent failure.
- **A - squad stances.** Simple team/squad stances: form up, hold position, push objective, defend home, free hunt. These map directly onto existing command kinds.
- **A - focus target with evidence.** A player marks a target; bots bias fire/approach. The mark expires and is visible to everyone on the team.
- **B - suppression as AI behavior.** Suppressive fire can pin or degrade creature/bot aggression without blurring player aim. It is an enemy behavior state, not a player input handicap.
- **B - nonlethal compliance in PvE contracts.** Rare surrender/capture outcomes can add variety and scoring, but they are contract flavor rather than a core combat model.
- **C - door-by-door tactical clearing.** Slow lethal room combat is anti-fit for Anabatic scale and movement.
- **C - full fire-team micromanagement.** Contextual delegation is enough.

### 11. GRAW, MAG, Rising Storm - command information must be legible before hierarchy

**What they prove.** GRAW's cross-com made friendly units nodes on an information network: see what they see, assign support, retain situational awareness. MAG created squads/platoons/company leaders with FRAGO bonuses and strikes, but the command structure collapsed because players did not understand it or did not care. Rising Storm made commanders asymmetric strategic players, but also depended on player competence and communication.

**Current overlap.** Anabatic already has command map, sensor intel, VGS, and automated TeamCommand. It lacks shared view/intent display and structured optional leadership. It does not need full military hierarchy.

**Import candidates.**

- **A - cross-com intent panel.** On command map or a compact HUD strip, show friendly bot/player assignments and current objective states. GRAW's lesson is shared awareness, not picture-in-picture spectacle.
- **A - optional squad waypoints.** A squad leader or any player in small rooms can place one team-visible waypoint. Bots treat it as a command; humans treat it as information. Expire quickly.
- **A - leadership as amplification, not requirement.** If a leader exists, good calls add clarity and small score incentives. If absent, TeamCommand still functions.
- **B - asymmetric support calls.** Rising Storm-style faction differences can inspire room/mode variants: one side has artillery/recon, the other has ambush spawn/stealth. Keep out of symmetric core.
- **B - leader death consequence in contracts.** In hard contracts, losing the designated carrier/leader can force adaptation. Do not use instant fail.
- **C - nested hierarchy.** Squads/platoons/companies require populations Anabatic does not target.
- **C - command voice channels as the only explanation.** MAG failed because the structure was invisible. UI and world markers must explain it first.

### 12. Section 8 - spawning is a gameplay decision

**What it proves.** Section 8 rejected fixed spawn predictability. Players burn in from above at chosen battlefield locations, then requisition vehicles, turrets, and supply structures where needed. Dynamic combat missions spawn in response to player behavior, making matches less repetitive.

**Current overlap.** Anabatic's spawn picker is already objective-aware and camp-aware, but automatic. Player insertion is currently passive. High-speed skiing means a chosen insertion can immediately become a route, not a walk simulator.

**Import candidates.**

- **S - insertion choice.** On death/respawn, offer two to four safe insertion options on command map: home, forward node, beacon, objective flank, or high drop. The server validates safety.
- **A - burn-in arrival.** Spawn as a short controllable drop/dive rather than appearing on the ground. This creates skill expression and readable arrival audio/visual warning.
- **A - insertion counterplay.** Arrivals are visible/audible for a short window. They cannot be free assassinations, but defenders can react.
- **A - forward insertion cost.** Safer/slower/free at home, faster/riskier/limited at forward positions. Do not make forward spawning unconditional.
- **B - dynamic combat missions.** Behavior-triggered side objectives can appear in PvPvE: sniper pressure triggers a bounty, heavy deployable use triggers a sabotage mission, repeated creature kills trigger a nest retaliation.
- **C - unrestricted anywhere spawning.** It destroys frontlines, territory value, and defensive readability.

**Why this is high priority.** It improves moment-to-moment re-entry without changing combat stats, and it produces immediate movement clips.

### 13. Battlefield 2142 Titan mode - dual-path sieges create real strategic tension

**What it proves.** Titan mode gives teams two interacting paths: hold missile silos for slow pressure or board the enemy Titan for faster but riskier core destruction. Once shields fall, committing attackers to boarding can expose the silo layer. The mode creates competing tasks and role choice.

**Current overlap.** Anabatic already has base assets, generators, conquest nodes, deployables, siege bot jobs, and base-raid ambitions. It lacks a crisp two-layer win structure where map control and direct infiltration are both viable.

**Import candidates.**

- **S - shield/grid layer plus breach layer.** Map objectives weaken or expose the enemy generator/core. Direct breach can damage it faster once exposed but risks overcommitment.
- **A - partial persistent damage.** If attackers damage consoles/cores during a breach, some progress persists even if repelled. This prevents repeated all-or-nothing frustration.
- **A - retreat/extraction moment.** After core destruction or a successful steal, attackers must escape. This creates the best clip phase.
- **A - defenders can stabilize.** Repairing/restoring shields or repelling boarders should buy time but not erase all progress. Defense needs comeback verbs.
- **B - moving base analogue.** A mobile carrier/ship is expensive. Start with fixed base/core geometry and let terrain/conquest create the moving front.
- **C - giant vehicle simulation.** Titan itself is not the import. The two-path objective structure is.

### 14. Starhawk and Dust 514 - battlefield building is valuable, cross-game persistence is not

**What they prove.** Starhawk's Build and Battle let players call down walls, towers, garages, launchpads, turrets, and bunkers without leaving the fight. It also learned that unrestricted structures create spawn camping and line-of-sight abuse. Dust 514 promised cross-game orbital interaction and persistence, but scope, execution, platform, and weak core FPS undermined it.

**Current overlap.** Anabatic already has real-time deployables with caps, cost, health, repair, and terrain placement. It does not need a separate building fantasy; it needs better structure portfolios and counter-abuse rules.

**Import candidates.**

- **A - curated per-map structure portfolios.** Starhawk's limit of about eight structure types is a useful UI/level lesson. Different maps/modes can expose different deployable sets.
- **A - anti-spawn-camp placement constraints.** Deployables need line-of-sight, distance, coverage, and terrain rules that prevent permanent base-locking positions.
- **A - structure roles beyond turrets.** Garage/launchpad analogues can become vehicle/equipment pads, forward repair, sensor relay, shield projector, or insertion beacon.
- **B - build while moving.** Reduce UI friction so placing a deployable does not feel like opening a construction menu. Preselected pack plus ghost placement already points this way.
- **C - freeform base construction.** Replication/griefing/balance cost is high.
- **C - cross-game persistent metawar.** Do not promise orbital linkage or strategic persistence before the core room loop is saturated.

### 15. STALKER and Far Cry 2 - simulate the world at the right level of detail

**What they prove.** STALKER's A-Life simulates distant entities abstractly and nearby entities fully. Player-independent factions pursue goals, collide, and create stories. Far Cry 2's fire propagation makes the world dangerous because systems do not care whether the player is ready. The player surfs chaos rather than consuming scripted events.

**Current overlap.** Anabatic's cheap-authority rule already aligns with online/offline simulation. Its creatures, conquest nodes, influence maps, and room-local war state can produce a convincing battlefield without persistent MMO cost.

**Import candidates.**

- **S - online/offline event LoD.** Distant creature packs, patrols, public events, and node battles can exist as abstract state edges. Only entities near players become fully simulated bodies.
- **A - faction/ecology pressure.** Creature species can have territories, prey/predator relationships, and retaliation states that create ambient events without scripting every encounter.
- **A - consequence propagation.** If players destroy a nest, nearby patrol pressure drops but retaliation rises elsewhere. If they ignore a convoy/event, enemy reinforcement pressure increases.
- **B - bounded chaos surfaces.** Fire propagation should not be copied wholesale, but a bounded burning grass patch, spreading energy fire, or volatile hazard zone can create Far Cry-like risk in contracts.
- **B - player-agnostic systems.** Traps, explosions, creatures, and base defenses should hurt everyone under the same rules where possible. Consistency creates believability.
- **C - always-simulated dense world.** Server cost and browser render cost reject it.
- **C - random chaos without counterplay.** Systemic danger must still be readable enough to route around.

### 16. Prey, Dishonored, BioShock, Void Bastards - multi-use tools and planning literacy beat more verbs

**What they prove.** Prey's Gloo Cannon is combat, traversal, barrier, and puzzle tool. Dishonored's Blink made fast stealth possible because it was universally available and reshaped routes. BioShock turns security systems into hackable participants rather than static enemies. Void Bastards separates planning from action and teaches ship layout literacy, including when to abort.

**Current overlap.** Anabatic already has movement freedom closer to Blink than most shooters. It lacks multi-use support tools that alter space/systems in non-damage ways. Its contracts do not yet have meaningful pre-mission planning or abort logic.

**Import candidates.**

- **A - multi-use support tool.** One tool should do several legible things: repair/weld, seal a small breach, freeze a creature briefly, anchor a shield slab, or overcharge a deployable. Do not add five single-use gadgets.
- **A - system flipping.** Hacking/overloading can turn a turret, sensor, shield, or door to the other side temporarily. This is more useful than damage-only interaction.
- **A - layout literacy.** Contracts should reuse understandable site archetypes: refinery, sensor station, nest, relay yard, crashed ship. Players learn where power, health, exit, and danger usually live, then mutators change details.
- **A - abort as valid play.** Leaving with partial cargo/objective progress should sometimes be a win. Not every mission should be forced to total completion.
- **B - universal movement utility baseline.** Dishonored's lesson is already embodied in skiing/jetpack. New movement gadgets must not become mandatory power creep.
- **C - immersive-sim clutter.** Hundreds of interactive props and RPG systems do not fit server-authoritative browser multiplayer.
- **C - slow stealth as the default.** Stealth can be an opening or contract branch, not the whole game.

### 17. Deathloop and Superhot - information can be progression, but time manipulation is not multiplayer-safe

**What they prove.** Deathloop makes knowledge the real progression: which target is where, which route opens, what item solves which problem, and how the same four spaces change over time. Its invasion design treats the invader as a boss fight, gives the victim extra resilience, and offers escape valves. Superhot proves a single strong rule can define a game when every visual and level decision serves readability and improvisation.

**Current overlap.** Anabatic already has demo evidence, map knowledge, route mastery, contracts, and readable projectile combat. It has no information-based progression layer and no opt-in invader structure.

**Import candidates.**

- **A - contract intel as progression.** Within a room/session, discovering codes, routes, weak points, creature behavior, or objective order unlocks better options. Reset between rooms; no account power.
- **A - repeated-space mastery.** Run the same base/contract at different phases or threat states rather than needing infinite unique maps.
- **B - opt-in invader boss.** In PvPvE contracts, a human invader can enter only with room/mode consent, visible warning, bounded lives, and meaningful reward for repelling them. Never silently ruin a casual co-op run.
- **B - escape valve.** A targeted player/team can extract, jam the invader beacon, or complete a counter-objective instead of being forced into a duel.
- **A - affordance color language.** Superhot's red/black/blue clarity reinforces a lesson Anabatic should enforce: enemies, interactives, hazards, objectives, and neutral decor need distinct visual families.
- **C - time-moves-when-you-move multiplayer.** Shared time is foundational. Do not manipulate it per player.
- **C - hidden invasion opt-out friction.** If players cannot understand or control invasion, it becomes harassment.

### 18. Tarkov and Delta Force - extraction is risk budgeting, not inventory pain

**What they prove.** Tarkov creates meaning through gear fear, route choice, spatial literacy, trader/hideout goals, and extraction. Its raid topology supports rats, aggressive hunters, and struggling casuals. Delta Force deliberately separates extraction Operations from large-scale Warfare while pursuing fluid combat plus tactical planning. Both show modern audiences accept slower strategic loops when the stakes are clear.

**Current overlap.** Earlier waves already rejected full extraction loot loss for Anabatic. That rejection stands. The useful piece is risk budgeting inside a match: what you carry, how noisy you are, when you leave, and what you risk for one more objective.

**Import candidates.**

- **A - raid-local cargo value.** Samples/cores/power cells carried in the current contract increase score/reward only if extracted or banked. They never become persistent inventory.
- **A - extraction noise.** Calling extraction creates a visible/audible event. Other players/creatures can contest it. This is the drama without gear fear.
- **A - risk profiles.** Objectives should allow cautious avoidance routes, aggressive hunting routes, and objective-speed routes. Do not force one correct playstyle.
- **B - secure partial banking.** A small portion of objective credit can be banked mid-raid at stations/beacons; the rest rides on extraction. This softens loss without removing tension.
- **B - tactical pause then fast execution.** Delta Force's philosophy fits contracts: observe, plan, commit, then move fast. The planning layer should be short and legible.
- **C - death drops of actual player gear.** Anti-fit.
- **C - trader/hideout/permanent wound simulation.** Persistent MMO extraction architecture is a different game.

### 19. Deadlock - interactive economies can be shooter skill, but lanes remain anti-fit

**What it proves.** Deadlock makes last-hitting mechanical: troopers drop soul orbs that players shoot to secure or deny. Income sharing lets support players participate. Vertical lanes, movement, stamina, and parry make escapes and chases interesting. Valve also simplified last hitting over time, suggesting the mechanic's friction was real.

**Current overlap.** Anabatic already rejects MOBA lanes, gold, items, and stat leveling. But floating deny/secure objects are extremely compatible with projectile shooting and objective escort play.

**Import candidates.**

- **A - denyable resource orbs.** Creatures/objectives can drop floating energy/cargo orbs. Players secure them by shooting or touching; enemies can deny or steal them with projectile fire. This turns economy into aim and positioning.
- **A - shared objective income.** Nearby teammates share credit for objective resource events. Do not reward only the last hit.
- **B - melee/full-contact exception.** Melee or close interaction can secure instantly without orb denial, giving close-range builds a unique economic role in PvE.
- **B - vertical lane pressure without lanes.** Use routes and objective corridors, not mirrored farm lanes.
- **C - last-hit farming.** Repetitive farming is anti-fit.
- **C - item shop/stat scaling.** Already rejected.

### 20. Marvel Rivals and FragPunk - synergy and rule-bending must stay transparent

**What they prove.** Marvel Rivals uses team-up abilities to make hero composition matter beyond individual kits. FragPunk uses shard cards to break rigid competitive rules and create suspense, but regulates them through token cost, ban/pick visibility, and short rounds.

**Current overlap.** Anabatic has no hero roster, which is good. It does have equipment/deployable/skill combinations and mutator infrastructure potential. It also has a readability advantage if modifiers are explicit.

**Import candidates.**

- **A - equipment synergies, not hero team-ups.** Examples: sensor sweep improves turret target acquisition; repair beam overcharges a shield field; warp beacon reduces insertion cost; mortar strike reveals survivors for motion sensors. Synergies must be visible in tooltips/world feedback.
- **A - transparent round/mode mutators.** Offer one to three visible modifiers for a room/phase: low gravity, fast energy regen, heavy projectile drop, creature frenzy, no cloak, double cargo, fragile deployables. Everyone sees them before play.
- **A - ban/pick or vote for high-impact mutators.** Competitive or public rooms should consent to rule breaks. Hidden random modifiers are betrayal.
- **B - escalating investment cards.** In PvE drafts, teams can spend shared resources to strengthen a modifier. This is Back 4 Blood/FragPunk language without deck account power.
- **C - hero dependency matrix.** Do not create combinations that require specific heroes/classes to function.
- **C - chaotic rule breaks in ranked/core CTF by default.** Mutators belong in labs, rotation phases, contracts, and voted rooms first.

### 21. Gotham City Impostors and Loadout - movement accessories and crafting are teaching tools, not power systems

**What they prove.** Gotham City Impostors made mobility gadgets the role choice: glider, grapple, skates, jump shoes, smoke. Its challenge mode taught strange movement gradually. Loadout made modular weapon crafting satisfying because testing was frictionless and configurations changed behavior rather than simply raising stats. It also suffered server problems at launch.

**Current overlap.** Anabatic already has a strong universal movement baseline and weapon families. It also has labs/test spaces. More movement accessories risk diluting skiing; modular stats risk power creep.

**Import candidates.**

- **B - movement accessory slot experiment.** One bounded accessory could modify movement style: glide efficiency, hook behavior, jump/pad synergy, ski friction, or aerial control. Baseline skiing must remain strong without it.
- **S - challenge-mode movement teaching.** GCI's gradual challenges align with Route Proof: teach one verb, combine two, then test under light pressure.
- **B - weapon test bench.** Before entering a match or station-locked loadout, players can fire a kit in a lab. This reduces menu anxiety without changing balance.
- **A - behavior-differentiated weapon families.** Loadout's useful lesson is that barrels/payloads should create recognizably different behavior, not tiny numeric variation.
- **C - modular stat crafting.** It creates unreadable balance and grind.
- **C - body-type hitbox/health tradeoffs.** Anti-fit for shared competitive baseline.

### 22. Spectre Divide, Concord, XDefiant - a hook cannot outrun core depth, stability, or market clarity

**What they prove.** Spectre Divide's duality was a genuine density solution and was woven through maps/weapons/abilities, yet onboarding difficulty, launch server failure, pricing frustration, and content/market pressure killed it. Concord was polished but forgettable, paid in a free genre, and lacked a reason to migrate. XDefiant acquired players quickly but could not retain them through engine/netcode debt and insufficient content resources.

**Current overlap.** Anabatic's hook is strong: Tribes movement in a browser with bots and fast access. But these failures directly warn that hook plus ambition is not enough. Server trust, onboarding, first-minute clarity, and stable combat feel are existential.

**Import candidates.**

- **S - core-stability gate before content expansion.** Any hit registration, spawn, movement authority, or deployable parity defect outranks new modes. XDefiant is the warning.
- **S - first-minute differentiation.** A new player must immediately feel skiing, projectile inheritance, objective direction, and a successful contribution. If the first match feels like generic deathmatch, the hook is wasted.
- **A - integrated hook rule.** If a new gimmick cannot be integrated into movement, objectives, bots, UI, and scoring, it is a distraction. Spectre's positive lesson is integration; its negative lesson is cognitive cost.
- **A - launch-slice honesty.** It is better to ship two deep modes with bots, evidence, and stable authority than eight thin modes.
- **C - chasing the forever-game market.** Anabatic should be easy to enter and leave, not demand daily grinding.
- **C - content promises before architecture.** Dust/Concord/XDefiant all show versions of this failure.

## Anti-import list

Do not import these as core systems:

1. Gear fear, raid inventories, insurance, permanent extraction loss, traders, hideouts, or persistent wound economies.
2. Persistent cross-game strategic wars, orbital-link promises, or multi-product metagames.
3. Full one-versus-many asymmetry with a lone human role as a ranked/core format.
4. Tactical-shooter high lethality, suppression aim punishment, arrest rules, or slow door-clearing as core combat.
5. Directional-input stratagem rituals that occupy hands/attention during skiing.
6. Hero-specific movement, health, hitboxes, or team-up dependency matrices.
7. Procedural/modular weapon stats as account power.
8. Universal time manipulation or per-player time scaling in multiplayer.
9. Always-on fire propagation, dense physical chaos, or hundreds of fully simulated distant entities.
10. Freeform base construction or persistent offline bases.
11. MMO crafting/auction/quest-world gravity.
12. Feature breadth without a unique objective verb, bot behavior, failure state, evidence trail, and first-minute answer.
13. Hidden mutators, hidden director rules, or random competitive rule breaks without consent.
14. Any system whose match quality depends on one rare volunteer commander/monster/leader being good.

## Content packs

These packs combine fourth-wave findings with existing systems. Letters continue after Pack Z.

### Pack AA: Reinforcement Circuit

- shared reinforcement pool for co-op/PvPvE,
- objective-triggered reinforcement grants,
- visible lives/reinforcement HUD state,
- insertion choice on respawn,
- burn-in/drop arrival presentation,
- forward insertion cost and counterplay,
- extraction/reinforcement debrief evidence.

Why it coheres: it makes death and return a team resource and a movement decision without importing gear loss.

### Pack AB: Fortress Economy

- server-authoritative defense wave shell,
- prepare/defend/cleanup/breach phases,
- shared defense currency,
- repair/move/replace/abandon choices,
- wave composition preview,
- build budget and anti-solved-placement rules,
- defense-score decomposition.

Why it coheres: it wraps the existing repair/deployable authority in a mode where those systems matter.

### Pack AC: Command Lens

- contextual aim-at-object bot commands,
- squad stances,
- named responder feedback,
- focus-target marks,
- command-map waypoints,
- cross-com assignment/intent panel,
- VGS integration rather than a parallel interface.

Why it coheres: it exposes and completes the bot command infrastructure Anabatic already owns.

### Pack AD: Dynamic War Director

- server event scheduler,
- event templates shaped by location,
- online/offline simulation level of detail,
- teaching order and intensity spacing,
- consequences that persist for minutes,
- thumping-style self-selected risk events,
- telemetry on why events fired.

Why it coheres: it turns Firefall's best idea into a cheap room-local system while avoiding random event soup.

### Pack AE: Siege Breach

- map-control shield/grid layer,
- direct breach as faster risky path,
- partial persistent core/console damage,
- defender stabilization/repair counterplay,
- post-breach escape/extraction beat,
- dual-path score evidence.

Why it coheres: it upgrades base raid/conquest with Titan-mode tension without vehicle simulation.

### Pack AF: Extraction Lite

- raid-local cargo/sample value,
- noisy extraction event,
- partial banking at stations/beacons,
- dropped cargo retrieval,
- abort-with-partial-progress rules,
- cautious/aggressive/speedrun route support,
- no persistent inventory or gear loss.

Why it coheres: it captures extraction drama while preserving Anabatic's match-local fairness.

### Pack AG: Mutator Draft

- visible round/room modifiers,
- consent/vote/ban rules for competitive rooms,
- PvE counter-modifier draft,
- transparent director notices,
- shared investment or one-of-three choices,
- mutator-specific evidence and replay tags.

Why it coheres: it gives variety and suspense without hidden tuning or account-grinded card power.

## Recommended merged sequencing

Across all four shooter reports, the recommended order now becomes:

1. **Core stability and first-minute differentiation** - hit/movement/spawn/deployable trust and immediate ski/projectile identity outrank all new content.
2. **Command map completion plus smart comms** - the map already exists; finish player-authored pings, objective state, waypoints, and insertion integration.
3. **Inventory station and base rules** - still required before deep base/economy/siege play.
4. **Director 2.0 as a server co-op authority** - not just offline waves: pressure intensity, peaks, valleys, phase states, and telemetry.
5. **Style Evidence** - semantic medals, clip titles, attribution, post-match awards.
6. **Route Proof** - validated movement mastery remains a high-value completion target.
7. **Overtime, announcer urgency, end-of-match presentation** - cheap competitive drama.
8. **Warzone Rotation skeleton** - scheduler and two simple objectives inside one room.
9. **Mission contract shell plus Heist Contract branching** - replayable PvE/PvPvE structure.
10. **Reinforcement Circuit** - insertion choice and visible reinforcement budget now look like the strongest fourth-wave addition.
11. **Fortress Economy** - server defense waves become meaningful once contracts/director/reinforcement exist.
12. **Command Lens** - contextual bot commands after command map and TeamCommand presentation are ready.
13. **Public events plus Dynamic War Director** - event scheduling, LoD simulation, and consequence propagation.
14. **Sport Ball pilot** - still a high-value new objective verb.
15. **Extraction Lite** - noisy endings, cargo, abort decisions, no gear loss.
16. **Siege Breach** - after inventory/repair/power/base-mode clarity.
17. **Objective Arsenal battle points** - only after objective scoring/attribution is trustworthy.
18. **Horde Foundry completion** - movable fortification, corruption notices, combat-range enemies, anti-solved bases.
19. **Mutator Draft** - once consent, presentation, and evidence systems are strong enough.
20. **Warp beacon completion and one projectile combo** - finish existing verbs before adding more.
21. **Physics Lab** - bounded experiment after contracts prove the need for manipulation.
22. **Seeded Run Lab** - solo/co-op replayability experiment.
23. **Element Lab** - one surface and one interaction only.
24. **Equipment pickups, forward logistics, vehicles, creator tools** - still later.

## Validation additions for fourth-wave imports

In addition to all prior proof, queue-cohesion, visible-coordination, gate-legibility, failure-branch, power-expiry, mode-ownership, first-minute, movement-core, and no-lying checks:

1. **Re-entry check.** Does death create a meaningful return decision without long downtime or permanent loss?
2. **Watering-hole check.** Does the feature give players a physical reason to gather, protect each other, or share resources?
3. **Shared-scarcity check.** Is scarcity team-visible and recoverable, rather than hidden personal punishment?
4. **Pacing-control check.** If events are dynamic, can the director control order, spacing, intensity, and teaching?
5. **Insertion-safety check.** Does player-influenced spawning preserve camp protection, front readability, and defender reaction time?
6. **Lone-role check.** If one player gets a unique monster/commander/leader role, can bots replace them and can the match survive a bad volunteer?
7. **Side-swap fairness check.** If sides are asymmetric, does every team play both sides under comparable objective pressure?
8. **LoD simulation check.** Can distant events be abstract and nearby events fully simulated, with no continuous expensive world streaming?
9. **Scope-depth check.** Does the new feature deepen an existing objective verb, or merely lengthen the feature list?
10. **Consent check.** Are rule-breaking mutators, invasions, friendly fire, or high-punishment contracts clearly opted into?
11. **Extraction-fairness check.** Is extraction tension created by visible contested events, not by opaque inventory loss?
12. **First-match hook check.** Does a new player experience Anabatic's distinct movement/projectile/objective identity within the first minute?

## Bottom line

The first pass said the best imports were coordination, overtime, route mastery, public PvPvE pressure, timed powerups, and completion of existing movement/projectile tech. The second pass said the largest multiplier was recognizing, pacing, framing, and naming interactions Anabatic already simulates. The third pass said Anabatic already owned more hard infrastructure than assumed: validated demos, leaderboard pilot, mode seam, territory-linked spawns, bot assignments, and player-to-bot calls.

The fourth pass sharpens that conclusion:

**Anabatic's next major content multiplier is not another shooter feature. It is the re-entry and shared-scarcity loop: how players return, where they regroup, what they repair, what they carry, when they extract, and how bots are directed.**

The highest-value fourth-wave additions are therefore:

- player-influenced insertion and burn-in re-entry,
- visible reinforcement budgets in co-op/PvPvE,
- server-authoritative defense waves with shared build/repair economies,
- watering-hole anchors that make regrouping natural,
- contextual bot commands through a Republic Commando-style lens,
- dynamic events controlled by a real pacing director,
- dual-path siege objectives inspired by Titan mode,
- extraction-lite cargo tension without persistent inventory loss,
- transparent mutator drafts rather than hidden rule changes,
- online/offline battlefield simulation for cheap living-world texture.

Everything else should wait behind the same hard rule: deepen movement, projectiles, objectives, evidence, and bot-filled low-population play before adding breadth.
