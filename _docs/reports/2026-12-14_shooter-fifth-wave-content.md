# Fifth-wave shooter future-content dig - Anabatic

**Date:** 2026-12-14  
**Status:** research menu, not an implementation plan  
**Companion to:** `_docs/reports/2026-12-14_tribes-future-content.md`, `_docs/reports/2026-12-14_adjacent-shooter-content.md`, `_docs/reports/2026-12-14_shooter-second-wave-content.md`, `_docs/reports/2026-12-14_shooter-third-wave-content.md`, and `_docs/reports/2026-12-14_shooter-fourth-wave-content.md`

This is the fifth pass over relevant shooters. It fills the remaining large gaps: Halo 5 Warzone and Destiny Gambit style PvPvE races, classic base-war and FPS/RTS hybrids, Battlefield's large-scale evolution, co-op scaling and procedural replay shooters, hidden-information stealth, creator/replay ecosystems, extraction betrayal spaces, friendly AI squad support, retro movement shooters, VR movement games, battle-royale variants, and stylish single-player movement combat.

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

This pass again found that Anabatic owns more infrastructure than the surface feature list suggests:

- `client/src/demo/DemoManager.ts` is already a real theater system in embryo: rolling recording, playback, pause/seek hooks, cool-shot auto-recording, local vault rehydration, server clip sync, mp4 capture, offline clip rendering, and a debug handle for deterministic render tools. It is not just a demo-file validator. What is missing is sharing/curation/community discovery, spectator-first presentation, and a stable public clip identity model.
- `server_bun/src/GameServer.ts` already treats spectator seats as first-class read-only connections with ping, stats, snapshot/resync, tickNack, and rejoin handling. Spectators exist; they are not yet a product surface with camera direction, objective narration, voting, or watch-party roles.
- `shared/mapSpec.ts` deploy entries are authored base assets that are destructible, repairable, and respawn on a long fuse. Base functionality loss/repair is real. What is missing is a Renegade-style explicit economy where each building feeds production, power, income, defense, or endgame capability in a way players can read.
- `server_bun/src/modeConquest.ts` already turns lattice nodes into score production, spawn rings, blast-vulnerable objectives, bot objectives, and map structure pieces. It is a strong base-war skeleton, but nodes do not yet produce resources, unlocks, support calls, or local logistics.
- There is no match-local requisition or battle-point economy. No REQ level, personal objective currency, support-call menu, or temporary power expenditure exists in `shared/` or `server_bun/src/`.
- There is no Gambit-style banked-objective resource, blocker interference unit, mirrored arena race, primeval-style rally boss, or human invasion hook.
- There is no freeform destruction system, but controlled destructible/repairable objective states already exist through base assets and structures. Fixed fortification sockets would be an incremental extension, not a new physics paradigm.
- There is no procedural terrain generation. Seeded RNG exists for combat scatter and scenario replay, but maps remain authored. Remnant-style composition would mean rearranging authored encounter/objective slots, not generating the landscape.
- There is no user-facing mode editor, rules editor, forge, workshop, persistent custom-room browser, or curated community-content pipeline. Portal and Halo Forge are therefore strategic warnings and opportunities, not current overlap.
- There is no Dark Zone-style betrayal space. Existing extraction ideas remain match-local cargo drama without inventory loss or team betrayal.
- Friendly bot AI already follows orders and fills objectives, but there is no sync-shot analogue: mark multiple targets, hold fire, execute on the player's timing. Ghost Recon's friendly-AI pillars map directly onto how Anabatic bots should behave.
- There is no match-local pickup-item build system, teleporter-charge event, combo explosion system, or procedural contract slotting. Some pieces are compatible with contracts/mutators, but none are present.
- There is no physical/manual weapon ritual system. Pavlov's lessons are useful only as commitment/embodiment principles; browser flat-screen play should not copy fiddly reload gestures.
- There is no climb-anything or fly-anywhere vertical system. Anabatic already has skiing/jetpacks, so Population One's warning about vertical comfort, visibility, and aim readability matters more than its literal mechanics.

## External references consulted

Representative public sources for the exact mechanics being mined:

- Halo 5 Warzone bases, bosses, victory points, home-core alternate win, REQ levels, REQ stations, energy, and three-way boss pressure: https://www.halopedia.org/Warzone and https://news.xbox.com/en-us/2015/06/24/games-warzone-is-halo-5-guardians-coolest-new-mode/ and https://www.polygon.com/2015/6/29/8846825/halo-5-multiplayer-warzone-future-esports-e3/
- Destiny Gambit mirrored arenas, motes, banking risk, blockers, invasion windows, primeval rally boss, death-heals-primeval tension, and design-pillar compromises: https://www.jonsova.com/work/d2forsaken and https://www.gamedeveloper.com/design/knocking-down-design-pillars-was-key-to-making-i-destiny-2-i-s-gambit-mode-really-shine and https://www.pcgamer.com/the-future-of-pvp-how-destiny-2s-gambit-invented-a-new-game-mode/
- Mass Effect 3 multiplayer wave objectives, devices/assassination/escort-style pressure, infinite objective spawns, extraction wave, class communication, and combo coordination: https://masseffect.fandom.com/wiki/Mass_Effect_3_Multiplayer and https://gamefaqs.gamespot.com/pc/995487-mass-effect-3/faqs/64052
- Risk of Rain 2 item physicality, teleporter event, multiplayer scaling, no competitive multiplayer decision, and item effects as player choices: https://www.gamedeveloper.com/design/how-moving-from-2d-to-3d-shaped-the-design-of-i-risk-of-rain-2-i- and https://riskofrain2.wiki.gg/wiki/Teleporter and https://au.pcmag.com/gaming-4/68039/risk-of-rain-2-demonstrates-the-challenges-of-going-from-2d-to-3d
- Remnant 2 procedural composition, strong biome identity, randomized storyline/dungeon slots, injectables, secrets, and replayability goals: https://www.gamedeveloper.com/design/design-lessons-from-the-procedural-puzzle-pieces-of-remnant-ii and https://news.xbox.com/en-us/2023/07/28/gunfire-games-answers-all-our-remnant-ii-questions/ and https://remnant2.wiki.gg/wiki/World_Generation
- Alien Swarm class support, welding vulnerability, hacking requirements, friendly fire discipline, crossfire spacing, and ammo sharing: https://steamcommunity.com/sharedfiles/filedetails/?id=915086571 and https://steamcommunity.com/sharedfiles/filedetails/?id=911974564 and https://alienswarm.fandom.com/wiki/Strategy
- Command and Conquer Renegade functional base buildings, harvester/refinery income, power plant penalties, purchase terminals, engineer repair scoring, beacon countdown, beacon disarm, and endgame pedestal: https://strategywiki.org/wiki/Command_%26_Conquer:_Renegade/Multiplayer and https://www.gamespot.com/articles/command-and-conquer-renegade-updated-preview/1100-2832823/ and https://cnc.fandom.com/wiki/Command_%26_Conquer_mode
- Savage/Empires FPS/RTS commanders, human-unit order uncertainty, research, command vehicle loss, resource construction, officer rewards, and population/leadership fragility: https://www.empiresmod.com/docs/commanding_and_research.htm and https://www.gamespot.com/reviews/savage-the-battle-for-newerth-review/1900-6075926/ and https://www.s2games.com/savage/
- Battlefield 1 Operations sector retreats, attacker resources, multi-map journey/context, behemoth comeback pressure, weather/destruction readability, and personal battles inside large war: https://www.pcgamesn.com/battlefield-1/new-operations-feature-in-battlefield-1-will-make-multiplayer-a-journey-say-dice and https://www.gamesradar.com/why-the-battlefield-series-needed-to-travel-back-to-ww1-to-truly-evolve/ and https://www.gamereactor.eu/destruction-and-behemoths-keys-to-the-battlefield-1-sandbox/
- Battlefield V fortification sockets, build times, vulnerability while building, neutral use, destruction/reconstruction pairing, squad reinforcement fantasy, and role-speed differences: https://battlefield.fandom.com/wiki/Fortifications and https://www.ea.com/games/battlefield/news/hands-on-gameplay-impressions-ea-play-battlefield-5 and https://www.thegamer.com/battlefield-5-fortifications-guide/
- Battlefield 2042 specialist readability failure, class identity retreat, missing communication context, Portal user-created modes, low-quality custom server dilution, persistence/discovery failures, and XP farm abuse: https://www.psu.com/news/battlefield-2042-developer-explains-why-specialists-didnt-initially-resonate-with-players/ and https://www.ea.com/games/battlefield/battlefield-2042/news/dev-notes-classes-in-battlefield-2042 and https://www.pcgamer.com/games/fps/were-not-doing-a-good-enough-job-with-portal-right-now-battlefield-6-dev-says-players-are-making-fantastic-creations-that-nobody-is-seeing-because-of-a-technical-issue/
- Battlebit low-fidelity systemic scale, 254-player support, near-full destruction, proximity voice, optimization focus, small-team production lessons, and clear silhouettes: https://www.theringer.com/2024/02/02/video-games/destruction-video-games-battlefield-bad-company-red-faction-battlebit-teardown-the-finals and https://www.gamedeveloper.com/game-platforms/behind-i-battlebit-remastered-s-i-seven-year-journey-to-become-a-smash-hit and https://www.pcgamer.com/battlebit-remastered-a-254-player-shooter-with-vehicles-and-destructible-maps-is-out-this-week-for-dollar15/
- Foxhole tactile logistics, scarcity, player-made equipment, communal resource operations, public ownership rules, facilities as strategic targets, and grind/automation tension: https://www.foxholegame.com/post/devblog-67 and https://www.foxholegame.com/post/devblog-foxhole-inferno and https://www.foxholegame.com/post/devblog-81
- Arma Zeus real-time game mastering, creating problems rather than solutions, editing out of sight, adapting to players, avoiding impossible punishment, and player enjoyment as the goal: https://community.bistudio.com/wiki/Arma_3_Zeus and https://reapercrew.co.uk/trg/mission-design:design_principles and https://community.bistudio.com/wiki/Arma_3:_Zeus_Hints_%26_Tips
- Paladins card iteration, RNG unfairness in shooters, loadouts as augmentations rather than power spikes, mounts, item-store complexity, and recommended-build stagnation: https://www.pcgamesn.com/paladins/paladins-open-beta-esports-champions and https://www.pcgamer.com/paladins-lead-designer-talks-balance-iterating-in-beta-for-the-hybrid-fps/
- Crucible failure lessons: trend chasing, no pings/communication, giant-map confusion, three modes splitting balance, low population death spiral, and missing product clarity: https://arstechnica.com/gaming/2020/10/amazon-games-kills-its-ambitious-shooter-crucible-after-only-five-months/ and https://www.nme.com/news/amazons-christoph-hartman-admits-company-did-exactly-the-wrong-thing-with-crucible-3079828
- Echo VR/Lone Echo zero-g movement sport, grab-and-push traversal, wrist micro-boosters, disc passing, positional voice, social presence, and shutdown despite loyal niche: https://www.uploadvr.com/lone-echo-multiplayer-frisbee/ and https://www.uploadvr.com/echo-arena-vr-review/ and https://www.theverge.com/2023/2/6/23588083/meta-shutting-down-echo-vr-john-carmack
- Population One climb/fly/build vertical combat, comfort settings, tradeoff between teleport comfort and aim readability, quick matches, and building as cover rather than dominant combat: https://gamesbeat.com/population-one-hands-on-the-tough-tradeoffs-of-vertical-combat-in-vr/ and https://www.bigboxvr.com/oct222020.html
- Pavlov physical gun handling, manual reload rituals, Search and Destroy economy, training comfort, custom maps, community content, and friction as expressive skill: https://www.uploadvr.com/pavlov-vr-review-straight-shooter-on-psvr-2/ and https://theloadout.com/psvr-2/pavlov-vr-review and https://store.steampowered.com/app/555160/Pavlov_VR
- Realm Royale class/forge uniqueness, Paladins playerbase fragmentation, removal of classes, sudden success pressure, and the danger of deleting the moat: https://www.newsweek.com/entertainment/video-games/realm-royale-interview-producer-hirez-servers-ping-lag-1005170 and https://www.pcgamesn.com/realm-royale/realm-royale-success and https://www.mmobomb.com/realm-royale-removed-classes-simplify-design-players-arent-happy
- Bloodhunt/Naraka/Rumbleverse movement-BR friction, armor/TTK contradiction, weapon-feel inconsistency, first-impression failure, and live-service population math: https://www.dualshockers.com/vampire-the-masquerade-bloodhunt-dead/ and https://theloadout.com/naraka-bladepoint/xbox-game-pass-bloodhunt and https://gamerant.com/rumbleverse-shutdown-february-sudden-inevitable-fortnite-multiversus/
- Darwin Project axe/bow/mobility core trinity, no random weapon power takeover, Show Director, spectator voting, social skill as survival, and sustainability failure: https://www.unrealengine.com/developer-interviews/darwin-project-challenges-players-to-survive-in-an-icy-post-apocalyptic-battle-royale and https://www.gamesradar.com/darwin-project-is-a-game-hungry-for-viewers-as-much-as-players-but-can-this-unique-take-on-battle-royale-actually-work/ and https://massivelyop.com/2020/05/15/the-darwin-project-battle-royale-ends-development-servers-stay-up-for-now/
- Vanquish rocket slide, invulnerability-leaning escape, level compression, enemy pressure preventing pure aggression, slow-mo as precision/damage window, speed plus strategy, and no single right answer: https://www.gamedeveloper.com/design/dissecting-the-core-mechanics-of-vanquish and https://www.platinumgames.com/official-blog/article/2711 and https://www.gamedeveloper.com/design/shinji-mikami-on-mechanics
- Control telekinetic object depth, projectile objects hitting on pickup and release, no reload button forcing ability use, material-tagged destruction, and physics-cost warning: https://usecaddie.app/s/how-games-do-destruction and the Control critique source at https://www.youtube.com/watch?v=hUGi07a0Mi0
- Rollerdrome dual-purpose design, tricks regenerate ammo, enemies force movement, health drops pull players across danger, small mastered moveset, orthogonal enemy differentiation, and removal of excess: https://geekculture.co/geek-interview-rollerdrome/ and https://dreofthedead.com/rollerdrome/
- Sunset Overdrive traversal reshaping world metrics, grinding/bouncing as pillars, iterative surface sticking, interiors failing at speed, and architecture changing to support movement: https://www.gamedeveloper.com/design/how-insomniac-squeezed-last-gen-tech-to-build-the-open-world-i-sunset-overdrive-i- and https://www.gamerevolution.com/originals/9181-interview-sunset-overdrives-drew-murray-and-ted-price-talk-traversal-and-game-design
- Crackdown skills-for-kills, agility orbs, vertical exploration, reward for stunts and altitude, and progression making movement better rather than just numbers: https://consolemonster.com/news/crackdown-q-and-a/ and https://www.gamedeveloper.com/business/game-culture-vultures-parkour
- Deceive Inc social stealth disguises, hacking objects from range, firing as exposure, rival uncertainty, and Dark Souls object-disguise inspiration: https://www.techradar.com/features/how-dark-souls-3-birthed-the-multiplayer-stealth-shooter-deceive-inc
- SpyParty human-among-AI information game, sniper attention scarcity, tells, zoom tradeoffs, and fairness when playing against AI: https://www.gamedeveloper.com/design/ai-hiding-among-ai-chris-hecker-on-i-spyparty-s-i-devious-single-player and https://www.wired.com/story/spyparty-is-ultimate-mind-game/
- Halo Forge/Theater longevity, instant edit/test loop, file share, ratings/tags, community curation, custom games beyond twitch skill, and 80 percent community matchmaking content in Halo Infinite: https://www.gamespot.com/articles/halo-forge-slowly-transformed-what-it-means-to-play-halo/1100-6507776/ and https://www.gamesradar.com/halo-infinite-needs-to-tap-into-its-community-of-creators-and-forge-is-the-way-to-do-it/ and https://okom.one/blog/the-forgers-of-halo-infinite
- The Division Dark Zone extraction ritual, visible loot bag, 90-second helicopter warning, exposed attachment animation, rogue flagging, betrayal incentive problems, and missing communication: https://arstechnica.com/gaming/2016/04/the-division-dark-zone-pvp-dayz/ and http://scottfinegamedesign.com/design-blog/2016/3/23/n2htucifqkfdk6da7cht3msacf6m8l and https://blog.playstation.com/2015/06/26/the-division-tense-multiplayer-in-the-dark-zone/
- Ghost Recon Wildlands systemic open world, player-order freedom, AI agenda, sync shot, and friendly AI pillars of not stealing limelight/supporting where needed/following orders: https://www.gamedeveloper.com/design/why-friendly-ai-cheat-in-ghost-recon-wildlands and https://www.pocket-lint.com/games/news/ubisoft/140495-ghost-recon-wildlands-explored-how-ubisoft-is-pushing-the-envelope-of-online-multiplayer/
- Dusk anti-tutorial, enemy palette pairings, spatial advantage teaching, unscripted fast action, clean throwback design, and enemy introductions through geometry: https://www.gamedeveloper.com/design/more-than-a-throwback-how-i-dusk-i-nails-the-best-parts-of-90s-fps-games and https://www.tylerking.dev/blog/dusk-arsenals-and-encounter-design
- Turbo Overkill projectile bullet-hell pressure, hero time as breathing room, vertical chains, seamless combat/traversal movement, and simple fun-first retro priorities: https://gamingbolt.com/turbo-overkill-interview-inspirations-level-design-weapons-and-more
- Straftat generous 1v1 rounds, fast rematches, huge weird-map pool, movement mastery, no progression bloat, host-owned DLC sharing, and social LAN energy: https://www.pcgamer.com/games/fps/this-new-fps-is-so-good-its-almost-unfair-that-its-free-a-1v1-me-bro-simulator-with-70-maps-and-no-microtransactions-that-feels-like-the-sickest-counter-strike-source-mod-of-2007/ and https://www.pcgamer.com/games/fps/best-fps-2024-straftat/

## Executive answer

The fifth wave produces one major strategic addition and several corrections.

The addition: **Anabatic should treat indirect PvPvE racing as a first-class mode family.** Halo 5 Warzone and Destiny Gambit prove that PvE pressure can structure competitive play without requiring full symmetric deathmatch. Banking, boss races, blockers, interference, and occasional invasion create interaction between teams while letting creatures/bots carry moment-to-moment density. This fits browser low population far better than waiting for large human teams.

The corrections:

1. **Anabatic already has a theater embryo.** The missing work is not recording/playback. It is sharing, curation, spectator presentation, and public clip identity.
2. **Anabatic already has spectators.** The missing work is making them useful: directed cameras, match narration, watch-party flow, bounded audience interaction, and perhaps event voting.
3. **Anabatic already has destructible/repairable base assets.** The missing work is functional meaning. Buildings need to feed power, income, production, sensor coverage, spawn access, and endgame capability in legible ways.
4. **Anabatic already has a lattice skeleton.** Conquest nodes can become logistical/economic objects without inventing territory simulation from scratch.
5. **Anabatic already has bots.** The next bot feature is not more independent intelligence. It is player-triggered precision support: mark, hold, execute, confirm, and never steal the player's moment.

The strongest new imports are:

1. **Banked race objectives.** Players harvest/secure/steal objective energy or cargo, then bank it for score. Holding more creates movement risk and clip moments. Death loses unbanked cargo, not persistent gear.
2. **Interference units.** Banking a large amount sends a bounded problem to the enemy objective: a blocker creature, jammer drone, shielded beast, or power parasite. This is indirect PvP without needing direct invasion every time.
3. **A rally boss end phase.** Once a team reaches the boss threshold, the objective changes from efficient farming to a communal boss kill. Opponents can invade/interfere in bounded windows. This prevents a silent score race from ending flatly.
4. **Functional base-war buildings.** Every base object should have a legible loss consequence: power down, price/cost increase, sensor loss, production delay, spawn denial, beacon unlock, or shield collapse.
5. **Beacon endgame.** A rare, expensive, loud countdown device that can be disarmed. It creates infiltration, defense, escape, and comeback drama without requiring total base destruction.
6. **Sequential frontline operations.** Attackers push sector by sector while defenders fall back. Limited attacker reinforcements make every life/objective matter. This naturally combines Reinforcement Circuit, Fortress Economy, and Siege Breach.
7. **Fortification sockets.** Fixed authored sockets for sandbag analogues, gates, sensor posts, resupply racks, and small cover pieces. Players change the battlefield without freeform building or full destruction.
8. **Friendly-AI sync support.** A player marks one or more targets, bots hold position, and execute on a command. Bots support the player's fantasy rather than independent kill stealing.
9. **Rapid small-map duel rotations.** Straftat shows that generosity, fast rounds, weird arenas, and no progression bloat can create social gravity. Anabatic already has duel infrastructure; a rotating gimmick arena ladder is high fit.
10. **Dual-purpose movement scoring.** Rollerdrome's trick-for-ammo lesson should become mode-local movement-for-resource loops. Do not copy autoaim or slow motion; make motion itself feed repositioning, style evidence, or limited utility.
11. **Composable contracts, not procedural terrain.** Remnant's lesson is that strong authored chunks can be randomized in slots. Anabatic should remix contract objectives, events, enemy compositions, and reward branches inside recognizable bases/terrain.
12. **Creator ecosystems are distribution systems.** Halo Forge and Battlefield Portal show the hard parts are instant testing, sharing, curation, persistence, quality signaling, abuse control, and bot fill. A pretty editor without those fails.

Strong anti-imports from this wave:

- permanent loot inventories, gear fear, betrayal as default team behavior, and hidden extraction value,
- full FPS/RTS commander dependence or research trees controlled by one volunteer,
- persistent weeks-long logistics wars or mining grind,
- freeform destruction or freeform building as core competitive infrastructure,
- random power cards, stat inflation, champion unlock matrices, or shooter RNG that players cannot read/control,
- trend-chasing battle royale or melee-BR formats with no unique hook,
- climb-anything/fly-anywhere vertical freedom that breaks map readability,
- autoaim, per-player slow motion, or movement invulnerability in PvP,
- live game-master powers without consent, limits, and bot/player fallback,
- procedural terrain or endless corridors with no memorable identity,
- UGC without curation, persistence, abuse control, or a way for good creations to be found,
- physical reload rituals copied literally into flat-screen browser play.

## Family findings

### 1. Halo 5 Warzone - PvPvE works when there are two ways to win

**What it proves.** Warzone combines 12v12 PvP, AI armies, base control, periodic bosses, REQ energy, and an alternate home-core destruction win. Bosses create three-way fights. Holding all bases exposes a decisive end condition, so map control matters beyond point accumulation. REQ stations tie power expenditure to controlled space.

**Current overlap.** Anabatic has conquest nodes, creatures, base assets, bots, deployables, and base siege objectives. It lacks AI bosses as score objects, a point race plus core-race dual win, and any requisition energy economy.

**Import candidates.**

- **S - dual win condition.** Objective score wins normally; full lattice/base control exposes the enemy core/generator for a fast decisive end. This directly extends conquest.
- **S - neutral boss events.** Boss creatures or machines appear with visible timers and large score/objective value. Teams must decide whether to fight the boss, third-party the enemy, or defend nodes.
- **A - controlled-space support stations.** REQ-station logic fits Anabatic inventory stations: forward bases unlock support calls or equipment only while controlled.
- **A - match-local energy.** Objective play charges energy, spent on temporary support rather than permanent loadout power. Death can drop powerful equipment as a physical object.
- **B - opening PvE land grab.** Start with teams clearing separate nearby AI-held objectives before collision. It teaches creatures/objectives and gives a low-pressure on-ramp.
- **C - card/pack inventory.** REQ cards as persistent inventory create grind and monetization pressure. Use room/match energy only.
- **C - 24-player requirement.** Design the interaction density so bots/creatures carry it at 2-8 humans.

**Why it matters.** Warzone is close to Anabatic's existing direction: territory, bases, creatures, and high movement. Its most important lesson is structural, not scale.

### 2. Destiny Gambit - indirect PvP is perfect for low population

**What it proves.** Gambit puts teams in mirrored arenas. They kill AI, collect motes, risk carrying them, bank them, send blockers, open invasion windows, and rally around a primeval. Death loses carried motes. Big banks are riskier but send stronger interference. The end phase becomes a tug of war because invader kills heal the opposing boss.

**Current overlap.** Anabatic already has creatures, projectile combat, movement routing, bots, and cargo-like objectives in concept. It does not have mirrored arenas, bankable units, interference units, or bounded invasions.

**Import candidates.**

- **S - carried risk resource.** Kills/objectives drop room-local energy or cargo. Carrying more makes the player visibly valuable. Banking locks it in.
- **S - bank-size decision.** Small frequent banks are safe; large banks send stronger interference. This is a pure risk/reward movement decision.
- **A - interference creatures.** A blocker analogue jams a bank, shields a node, eats energy, or attacks defenders until killed. It must be visible, bounded, and killable.
- **A - timed invasion window.** One player may cross over briefly with clear warning, limited duration, and no persistent stat advantage. In a low-pop room, this can be optional or replaced by a powerful interference creature.
- **A - boss end phase.** At threshold, both teams shift to killing a large objective. Interference can heal/shield the enemy boss, creating comeback tension.
- **B - mirrored arena variant.** Mirrored lanes are easier to balance and spectate but reduce shared-map interaction. Test both mirrored and shared-neutral-bank forms.
- **C - power-enabled invader gear.** Invasion should not import account gear differences.
- **C - opaque enemy progress.** Players must understand enemy bank/boss state at a glance.

**Why it matters.** Gambit is the best known answer to "how do you make competitive PvE dramatic without needing many humans?" That is Anabatic's central cold-start problem.

### 3. Mass Effect 3, Risk of Rain 2, Remnant 2 - co-op replay comes from pressure variety plus physical choices

**What they prove.** Mass Effect 3 interrupts wave clear with timed objectives, infinite pressure until completion, and a final extraction. Risk of Rain 2 makes items physically meaningful: healing orbs pile up and players choose when to expose themselves to collect them. Its teleporter event compresses space, spawns a boss, and creates a clear hold-and-escape phase. Remnant 2 shows replayability through randomized arrangements of strong authored chunks, not homogeneous procedural filler.

**Current overlap.** Anabatic has wave/creature concepts, contract ambitions, projectiles, pickups, movement risk, and authored map/bases. It does not have objective-wave interruption, match-local item builds, teleporter-charge events, or randomized contract slot composition.

**Import candidates.**

- **S - objective waves interrupt kill waves.** Waves 3/6/10 analogues: disable devices, kill marked targets, escort cargo, defend repairer, retrieve cores. Infinite pressure persists until the objective is done, so ignoring the objective is harmful.
- **S - teleporter-charge event.** Activating extraction/uplink creates a visible dome/zone, locks progress to presence, spawns a boss/elite wave, and ends in a movement-heavy escape. This is already aligned with Extraction Lite.
- **A - physical item effects.** Match-local boons should create world objects and choices: healing orbs left by kills, shields that drop as carried crystals, drones that must be escorted, explosive charges that must be planted. Avoid invisible +10 percent stat cards.
- **A - randomized contract slots.** Compose a mission from authored slots: biome/base identity fixed; storyline, side objective, boss, event, mutator, reward branch randomized. Preserve memorable landmarks.
- **A - end-of-wave revive/reset.** Co-op defense can reset downed players at wave boundaries instead of adding a complicated universal revive system.
- **B - power combo explosions.** Mass Effect biotic/tech combos suggest equipment interactions: shock plus blast, slow plus heavy hit, sensor mark plus mortar. Must be readable and limited.
- **C - stat stacking loot builds.** Risk of Rain scaling is fun because it eventually breaks the game; multiplayer fairness and server cost argue against that as a core loop.
- **C - homogeneous procedural corridors.** Remnant specifically warns that forgettable filler fails even if technically infinite.

### 4. Alien Swarm and Ghost Recon Wildlands - support means vulnerability, timing, and not stealing the moment

**What they prove.** Alien Swarm makes welding/hacking/setting up a teammate protection problem. A player using the welder cannot shoot, so the team covers them. Ghost Recon's sync shot lets the player mark targets and have AI execute on command. Its friendly AI is explicitly designed not to steal the limelight, to support where needed, and to follow orders.

**Current overlap.** Anabatic has repair tools, deployables, bots, player-to-bot objective calls, and command-lens ambitions. It does not have multi-target synchronized execution, protected interaction roles, or explicit bot limelight rules.

**Import candidates.**

- **S - sync-mark execution.** Mark one to three targets, bots acknowledge and hold, then fire on the player's trigger or when the player fires. The bots should assist the shot, not independently decide to take it early.
- **S - vulnerable interaction cover.** Repairing, hacking, welding, or planting should expose the player long enough that escort matters. This creates co-op texture without classes.
- **A - crossfire spacing teaching.** Alien Swarm's wall-hugging/crossfire discipline can become bot positioning: bots avoid standing in player lanes and take complementary angles.
- **A - limelight rules.** Bots should prioritize objectives, peels, disables, and cleanup; they should not consistently take high-value boss/objective kills the player clearly set up unless abandonment would fail the mission.
- **B - tech-role pressure without hard classes.** Certain contract interactions can require a tool anyone can equip/carry. This preserves role texture without queue-blocking class requirements.
- **C - friendly AI cheating visibly.** Wildlands AI can relax rules in single-player, but multiplayer authority must remain explainable. Bots may be forgiving, not magical.
- **C - full friendly fire as default.** Again useful only as a labeled hardcore mutator.

### 5. Renegade - base war works when every building is a rule

**What it proves.** Renegade's C&C mode is not just "destroy the base." Each building has a function: refinery income, power plant defense/pricing, barracks infantry unlocks, vehicle factory vehicles, advanced defenses. Engineers repair. Beacons create loud countdown endgames and can be disarmed. Kills and repairs both score, so support play counts.

**Current overlap.** Anabatic already has destructible/repairable/respawning base assets, inventory stations, sensors, generators, turrets, and repair scoring potential. It lacks explicit building-function linkage and a beacon endgame.

**Import candidates.**

- **S - building-function matrix.** Each base asset needs a loss consequence visible on command map: generator powers shields/turrets, refinery/node feeds team support budget, sensor feeds intel, factory/station unlocks equipment, beacon uplink unlocks endgame strike.
- **S - engineer/repair scoring.** Repairing critical structures, disarming beacons, protecting harvesters/convoys, and rebuilding assets must be first-class score events.
- **S - superweapon beacon countdown.** Rare loud device, expensive or unlocked by objectives. It can be disarmed. If it completes inside a key structure, catastrophic damage or instant win depending on mode.
- **A - harvester/convoy income.** An automated or escorted resource unit periodically creates team income. It is attackable and defendable. This creates logistics without Foxhole grind.
- **A - price penalties instead of binary loss.** Destroying power/income should degrade capability before removing it completely. This creates comeback texture.
- **B - endgame pedestal.** A specific protected location for a round-ending beacon creates clear defense responsibility and infiltration routing.
- **C - full purchase progression.** Character/vehicle purchases should be bounded by match-local objective economy, not persistent income.
- **C - permanent building loss with no recovery.** Anabatic's respawning base assets are already kinder; keep repair/recovery paths.

### 6. Savage and Empires - player-commander RTS is a population trap

**What they prove.** Savage and Empires boldly combine RTS command with human soldiers. The commander controls resources/research/buildings but cannot guarantee humans obey. The command vehicle or commander quality can decide the match. This creates high highs but requires population, teaching, voice, and experienced volunteers.

**Current overlap.** Anabatic's TeamCommand already plays the commander role automatically and impartially. That is a structural advantage for browser low population.

**Import candidates.**

- **A - commander as optional advisor.** If a player uses command map well, let them publish recommendations/waypoints. Never give them exclusive economy control.
- **A - officer amplification.** Temporary squad leads can mark objectives and earn small score when teammates respond. This preserves agency without RTS dependence.
- **B - command vehicle analogue.** A deployable command uplink can improve map intel or support-call efficiency while alive. It is a target, not a separate game.
- **B - research as team vote.** If match-local upgrades exist, make them visible one-of-three team choices, not one player's hidden tech tree.
- **C - RTS interface inside the FPS.** Split attention and implementation cost are huge.
- **C - command vehicle instant loss.** Single-point failure is anti-fun at low population.

### 7. Battlefield 1/V/2042 and Battlebit - large scale is pacing, state change, and readability

**What they prove.** Battlefield 1 Operations makes matches a journey across sectors with attacker resources and defender retreat. Behemoths redirect attention when one side falls behind. Battlefield V fortifications pair destruction with reconstruction at fixed sockets. Battlefield 2042 shows that unclear specialist roles destroy readability even when abilities are powerful. Portal shows UGC needs discovery, persistence, and quality control. Battlebit shows low fidelity can buy scale, destruction, performance, and silhouettes.

**Current overlap.** Anabatic already chooses readability/performance over visual fidelity. It has conquest lattice, base assets, deployables, destruction/repair of assets, and spectator/bot infrastructure. It lacks sector retreat operations, fortification sockets, comeback event assets, and custom-mode distribution.

**Import candidates.**

- **S - sector retreat structure.** Attackers must capture a pair/group of objectives before defenders fall back. Each sector changes spawn rings, available fortification sockets, and support access.
- **A - attacker reinforcement budget.** Limited attacker resources make Operations meaningful. This unifies naturally with Pack AA.
- **A - comeback event asset.** When one side is clearly behind, grant a loud temporary event: heavy creature ally, supply drop, shield overcharge, artillery window, or insertion wave. It should create counterplay and spectacle, not permanent stat advantage.
- **A - neutral fortification sockets.** Authored sockets can be built by either team and used by either team after capture. Multi-step structures create commitments.
- **A - destruction/reconstruction pair.** If a wall/gate can be breached, there must be a way to rebuild or repair it. Otherwise the battlefield only degenerates.
- **B - weather as objective modifier.** Sandstorm/fog/night can alter sensor range and visibility. Cheap if treated as bounded mutators; expensive if physically simulated.
- **C - specialist identity confusion.** Any future role/equipment silhouette must communicate what it does before players inspect menus.
- **C - XP-farm UGC incentives.** Community content must not reward idle farming or low-quality spam.

### 8. Foxhole and Arma Zeus - logistics and game mastering are powerful but must be bounded

**What they prove.** Foxhole shows that tactile logistics creates communal meaning when every bullet/vehicle is made and moved by players. It also warns that grinding, ownership, automation, and scale are dangerous. Arma Zeus shows a human game master can create unforgettable dynamic missions, but only if they create problems rather than punish players, edit out of sight, adapt, and prioritize player enjoyment.

**Current overlap.** Anabatic cannot support persistent logistics or trusted human GMs as core. It can support match-local convoys, carryables, supply events, and automated director decisions. Spectator seats could eventually host bounded audience interaction.

**Import candidates.**

- **A - tactile supply carryables.** Crates/cores/cells must be physically carried, loaded, escorted, or delivered. No abstract invoice.
- **A - communal operations.** Mining/harvesting analogues should require roles: one carries, one guards, one scouts, one repairs. Keep operations short and match-local.
- **A - public ownership.** Team supplies belong to the team. Private hoarding inside a co-op room is anti-fit.
- **B - Zeus-lite contracts.** A trusted room host or automated director can trigger bounded events: reinforcements, weather, creature migration, bonus objective. Never arbitrary kill powers.
- **B - spectator event votes.** Spectators can vote on the next public event/mutator in casual rooms. Effects must be visible, delayed, and fair.
- **C - mining grind.** Repetitive resource labor is not movement multiplication.
- **C - live GM as required role.** Low population and abuse risk reject it.

### 9. Paladins, Crucible, and Realm Royale - modifications must be legible, and the hook is sacred

**What they prove.** Paladins learned that random card power feels unfair in shooters. It moved toward loadouts as augmentations rather than spikes. Crucible had no adequate pings/communications, confusing scale, multiple modes, and no clear reason to exist. Realm Royale initially had a class/forge hook, then damaged itself by removing/simplifying the differentiators.

**Current overlap.** Anabatic's hook is stronger and narrower: Tribes movement in a browser. It also already has smart-ping ambitions and no hero roster. These failures validate restraint.

**Import candidates.**

- **S - protect the movement hook.** Never simplify skiing/projectile inheritance away to chase accessibility or a trend. Realm Royale is the warning.
- **S - chosen transparent augmentations.** Any card/mutator/perk effect must be selected, visible, bounded, and explainable in one line.
- **S - pings before more modes.** Crucible shows that a huge game without basic communication is unfinished. Anabatic should finish command map/smart pings before expanding mode count.
- **A - item systems that alter decisions, not damage.** Movement cost, sensor duration, repair efficiency, deployable cooldown, cargo capacity, shield behavior. Avoid raw damage/health.
- **B - mounts/transport as space compression.** Paladins mounts are mostly out-of-combat movement. Anabatic already compresses space through skiing, so vehicles/transports must add combat/objective utility or stay cosmetic.
- **C - random power spikes.** Unfairness is fatal in shooters.
- **C - splitting the playerbase across half-supported modes.** Especially relevant because Anabatic wants bots and low population.

### 10. Echo VR, Population One, and Pavlov - physicality teaches commitment, not literal input imitation

**What they prove.** Echo VR is a pure movement sport: grab, push, drift, pass, score, hear players positionally, and feel socially present. Population One shows vertical freedom can define a game, but comfort and target readability are constant tradeoffs. Pavlov shows manual friction can become expressive mastery when the whole game commits to it.

**Current overlap.** Anabatic is not VR and should not imitate VR input. The useful lessons are momentum-shaped sport, positional audio, comfort/readability tradeoffs, and mastery through embodied commitment.

**Import candidates.**

- **A - sport ball contact rules.** Echo VR strengthens the third-wave sport conclusion: passing, catching, stripping, blocking, and momentum matter more than shooting the ball carrier. Ball physics should preserve carrier momentum.
- **A - positional voice/audio cues.** Browser voice is complex, but positional ability impact audio and callout cues can emulate some social spatial awareness.
- **B - movement comfort/readability budget.** Every new movement verb needs counter-tracking readability. If enemies cannot be followed visually, the verb fails even if fun for the user.
- **B - ritual commitment.** Reloading, planting, hacking, repairing, or support-calling can require deliberate commitment. Do not make it fiddly; make it physically meaningful and interruptible.
- **C - climb-anything.** Breaks map metrics and defensive readability.
- **C - manual multi-step weapon operation.** Flat-screen browser controls do not benefit from VR-style manipulation friction.

### 11. Bloodhunt, Naraka, Rumbleverse, Darwin Project - unique movement BRs still die without combat coherence

**What they prove.** Bloodhunt's fast vertical movement conflicted with armor plating and long TTK. Naraka had strong movement but inconsistent weapon satisfaction. Rumbleverse had solid mechanics but weak first impression and market presentation. Darwin Project had a coherent axe/bow/mobility trinity and novel spectator interaction, yet still could not sustain population.

**Current overlap.** Anabatic already avoids random weapon loot stripping and armor-plate contradictions. It should read these as warnings that movement quality alone does not carry a live service.

**Import candidates.**

- **A - coherent survival mechanics.** If movement is fast, healing/recovery must not require long stationary rituals in core modes. Use movement-compatible energy/health systems or deliberate station anchors.
- **A - consistent weapon feel.** Every weapon family must be satisfying before adding more. One weak or confusing weapon damages trust more than one missing weapon.
- **A - spectator interaction only as enhancement.** Darwin's audience voting is compelling, but it cannot be the core retention plan.
- **B - core trinity discipline.** Define Anabatic's combat trinity clearly: skiing, projectile prediction, objective pressure. Every addition should serve one of these or connect two.
- **C - battle royale pivot.** Already anti-fit; this wave strengthens the verdict.
- **C - melee-first high-speed combat.** Network authority and readability cost are high, and it dilutes projectile identity.

### 12. Vanquish, Control, Rollerdrome, Sunset Overdrive, Crackdown - stylish movement is a system budget

**What they prove.** Vanquish compresses levels with rocket sliding but prevents reckless aggression through enemy pressure and resource limits. Control makes telekinesis deep because the object can hit during pickup and release. Rollerdrome links tricks to ammo and enemy design to movement. Sunset Overdrive shows traversal changes the required shape of the entire world. Crackdown makes progression improve movement expression through agility orbs and skills-for-kills.

**Current overlap.** Anabatic already has the strongest piece: high-speed traversal as baseline. It does not need more speed. It needs better resource loops, enemy pressure that shapes routes, and world/object geometry that supports movement choices.

**Import candidates.**

- **S - dual-purpose movement/resource loop.** In PvE/contracts, stylish movement actions can restore small amounts of energy/ammo or generate style evidence. Never enough to make combat irrelevant.
- **A - movement-shaped enemy pressure.** Enemies should force different routes: one punishes straight lines, one punishes low ground, one forces altitude changes, one punishes orbiting. This is Rollerdrome's orthogonal enemy lesson.
- **A - level metrics audit.** If a new movement accessory/verb appears, map sightlines, base spacing, ceiling heights, slope chains, and objective distances must be re-evaluated. Sunset's warning is that traversal is never just a character feature.
- **A - physical manipulation depth.** Control suggests one future physics/support tool should have multiple stages: pulling can intercept, holding can shield, releasing can attack. Do not implement as hundreds of props; use bounded energy objects.
- **B - movement progression inside a match.** Crackdown-style improvement can be match-local: completing routes/contracts improves jet efficiency or unlocks traversal utility for that room only.
- **C - agility orb account progression.** Permanent movement superiority violates shared baseline.
- **C - autoaim/slow motion.** Rollerdrome can afford them because it is single-player. Anabatic cannot.

### 13. Deceive Inc and SpyParty - hidden information works through attention scarcity, not invisible power

**What they prove.** Deceive Inc makes firing a weapon a disclosure decision. Disguises, hacking, security access, and uncertainty create social stealth before extraction violence. SpyParty reduces the game to attention allocation: the sniper cannot watch everything, zooming narrows awareness, and the spy must imitate AI behavior while completing tells.

**Current overlap.** Anabatic has cloak, sensors, intel memory, jamming, and asymmetric-mode candidates. It does not have crowds/NPC social mimicry or shoot-to-reveal rules.

**Import candidates.**

- **B - shoot-to-reveal infiltration mutator.** In a bounded mode, firing or sprinting through sensor zones drops camouflage/stealth. This turns aggression into information cost.
- **B - attention-scarcity defense.** Defenders cannot watch every lane/camera/sensor at once. Attackers win by forcing attention splits, not by becoming invisible stats.
- **B - behavior mimicry contract.** In PvE, players may need to move slowly, avoid restricted zones, or imitate patrol timing to pass a security area. Keep it as a contract phase, not core combat.
- **A - visible extraction transition.** Deceive Inc's shift from quiet infiltration to loud extraction is the useful structural beat. Once the objective is grabbed, stealth becomes pursuit.
- **C - NPC crowd simulation.** Too expensive and fragile for browser multiplayer rooms.
- **C - one-shot sniper judgment.** SpyParty's psychology is brilliant, but instant hidden assassination is anti-fit.

### 14. Halo Forge/Theater and Battlefield Portal - creator tools are ecosystem tools

**What they prove.** Halo 3 combined Forge, Theater, file share, instant edit/test, ratings, tags, and community sites. Halo Infinite's community maps now supply much of matchmaking content. Battlefield Portal has powerful rules editing, but discovery, persistence, low-quality dilution, and XP farms can prevent good creations from mattering.

**Current overlap.** Anabatic already has a surprisingly strong demo/clip base. It does not yet have public sharing/curation or a creator editor. This means the correct sequence is not "build Forge." It is "finish the distribution and validation loop around evidence first."

**Import candidates.**

- **S - shareable validated clips/demos.** Finish the existing recorder/playback/cool-shot pipeline into durable links, room context, author identity, validation state, and playback reliability.
- **S - curation before creation volume.** Featured clips/routes/contracts need quality filters, abuse control, and small editorial sets. Do not open a firehose.
- **A - instant test loop.** Any future route/arena/contract creator must allow edit, test, reset, and share quickly. Halo's magic was iteration speed, not polygon freedom.
- **A - community route packs.** Before full maps, allow curated movement routes/checkpoint tracks/duel arenas built from existing terrain and objects.
- **A - bot-fill as default.** Every custom mode must declare how it behaves with zero or one human. This is a Portal lesson Anabatic can solve better because bots already exist.
- **B - rule mutation editor.** Start with exposed mode parameters/mutators and win conditions, not visual scripting.
- **C - XP incentives for custom content.** They produce farms and garbage discovery.
- **C - persistent server requirement for a creation to exist.** Creations need durable links and room templates.

### 15. The Division Dark Zone - extraction ritual creates social tension, betrayal does not

**What it proves.** Dark Zone extraction is a ritual: visible loot bag, loud helicopter call, 90-second wait, exposed attachment animation, nearby players converging. That is strong. The betrayal layer is weaker because rogue incentives are uncertain and communication is insufficient. Players often risk much for unknown loot.

**Current overlap.** Anabatic's Extraction Lite already rejects inventory loss. This wave sharpens what to copy: the ritual, visibility, warning, and exposed action. Not betrayal or loot roulette.

**Import candidates.**

- **S - visible cargo silhouette.** Carried mission cargo is physically visible and perhaps bulkier as value increases. Opponents know someone is worth intercepting without knowing exact score.
- **S - extraction call warning.** Activating extraction creates a map/room audible event, timer, and route pressure. Everyone understands the endgame.
- **S - exposed attachment channel.** Loading cargo onto extraction takes seconds and interrupts on damage/movement. This is a movement-defense minigame, not a menu.
- **A - partial bank versus full carry.** Players choose to bank small amounts safely or carry a large visible payload for better reward.
- **B - rogue/betrayal mutator only.** Betrayal can exist in explicit social modes, never default co-op.
- **C - hidden loot value.** Random unknown victim reward makes betrayal noise rather than meaningful tension.
- **C - persistent loot extraction.** Still anti-fit.

### 16. Dusk, Turbo Overkill, and Straftat - simplicity, enemy geometry, and generosity beat bloat

**What they prove.** Dusk uses anti-tutorials and enemy pairs placed in geometry that teaches their threat. Turbo Overkill uses projectile bullet-hell pressure and movement chains with simple fun-first priorities. Straftat offers fast 1v1 rounds, many weird small arenas, movement mastery, no progression bloat, and generous sharing.

**Current overlap.** Anabatic's performance/readability philosophy is aligned. It already has duels, movement depth, projectiles, and small-room resilience. What it lacks is a dense rotation of deliberately weird micro-experiences and enemy introductions tuned as lessons.

**Import candidates.**

- **S - enemy introduction through geometry.** New creatures/enemies should first appear in spaces that teach their counter: hallway projectile enemy, open-field charger, vertical artillery enemy, shielded flanker. No text tutorial needed.
- **S - rapid duel rotation.** Small arenas, instant rematch, rotating weapon/movement twists, 30-120 second rounds. This is cold-start friendly and socially shareable.
- **A - weird map gimmicks.** Mine-only slope, one-weapon obstacle course, low-gravity roof, projectile-only arena, cargo race arena. Make them explicit labs, not silent rules.
- **A - generosity over grind.** Free access, no premium power, no battle-pass pressure. Straftat's goodwill matters more than cosmetic addiction loops.
- **A - projectile bullet-hell readability.** PvE can pressure movement with dense but slow visible projectile patterns. Keep enemy count modest and projectile shapes distinct.
- **B - anti-tutorial onboarding.** Drop players into a safe movement/combat sandbox where the first enemy/flag teaches by placement. Use tooltips only after failure.
- **C - huge weapon count.** Straftat can do it because rounds are tiny and hollow. Anabatic should prioritize family clarity.
- **C - meme randomness in competitive core.** Weirdness belongs in labs/duel rotation/mutators first.

## Anti-import list

Do not import these as core systems:

1. Persistent loot inventories, gear fear, extraction betrayal, or hidden victim value.
2. RTS commander dependence, research trees, or command vehicles whose loss ends the match.
3. Weeks-long persistent logistics, mining grind, or player-produced ammunition economies.
4. Freeform destruction/building as default competitive infrastructure.
5. Random card power, stat spikes, champion unlock power, or opaque loadout RNG.
6. Battle royale, melee BR, or trend-chasing modes without a movement/objective-specific reason to exist.
7. Climb-anything/fly-anywhere vertical traversal that invalidates authored routes.
8. Autoaim, per-player slow motion, movement invulnerability, or PvP power grabs.
9. Arbitrary live game-master powers, especially damage/kill powers or hidden manipulation.
10. Homogeneous procedural corridors or terrain generated without memorable authored anchors.
11. UGC firehoses with no curation, persistence, validation, abuse control, or bot-fill contract.
12. VR-style manual reload gestures or physical inventory fumbling copied literally to flat-screen controls.
13. NPC crowd social-stealth simulation as core infrastructure.
14. Huge weapon rosters whose families are not visually and mechanically distinct.
15. Any specialist/hero/equipment identity that players cannot read in silhouette and behavior.

## Content packs

These packs combine fifth-wave findings with existing systems. Letters continue after Pack AG.

### Pack AH: Banked Pressure

- carried room-local energy/cargo drops,
- visible carrier value and death loss,
- bank-to-score stations,
- small safe banks versus large risky banks,
- interference creature/jammer sent by large banks,
- boss/rally end phase,
- bounded invasion or bot-interference alternative,
- clear enemy progress presentation.

Why it coheres: it creates competitive PvPvE density with bots/creatures and makes movement routes matter without needing many humans.

### Pack AI: Base War Economy

- building-function matrix,
- node/refinery/convoy income,
- generator power consequences,
- sensor/production/station unlock dependencies,
- repair/disarm/protect scoring,
- superweapon beacon countdown and disarm,
- endgame pedestal or core exposure rules.

Why it coheres: it turns Anabatic's existing destructible/repairable base assets into a legible strategic economy.

### Pack AJ: Frontline Operation

- sequential sector capture/retreat,
- attacker reinforcement budget,
- changing spawn rings per sector,
- fortification sockets unlocked/lost by sector,
- comeback event asset for the losing side,
- end-of-sector reset/repair beat,
- operation score evidence by phase.

Why it coheres: it combines Reinforcement Circuit, Fortress Economy, Siege Breach, and conquest lattice into a narrative room-local war.

### Pack AK: Fortification Sockets

- authored neutral build points,
- multi-step construction,
- vulnerable building channel,
- team-neutral capture/use rules,
- breach/rebuild pairing,
- support-only advanced sockets,
- anti-solved placement coverage limits.

Why it coheres: it provides Battlefield-style battlefield mutation without freeform construction or destructive replication cost.

### Pack AL: Community Theater

- durable shareable validated clips/demos,
- spectator presentation layer,
- objective-aware camera cuts,
- author/map/mode/evidence metadata,
- curated route/clip feeds,
- abuse and quality controls,
- eventual custom route/arena packs with bot-fill declarations.

Why it coheres: it finishes the recorder/playback/spectator infrastructure Anabatic already owns before attempting a full creator editor.

### Pack AM: Micro Arena Rotation

- rapid 1v1/2v2 rounds,
- instant rematch and next-map rotation,
- small weird arena gimmicks,
- explicit movement/projectile rule twists,
- no progression or stat rewards,
- spectator queue/call-next social loop,
- movement-route medals and clip extraction.

Why it coheres: it is cheap, cold-start friendly, browser-session friendly, and produces constant clips while reinforcing Anabatic's movement identity.

## Recommended merged sequencing

Across all five shooter reports, the recommended order now becomes:

1. **Core stability and first-minute differentiation** - hit/movement/spawn/deployable trust and immediate ski/projectile identity outrank all new content.
2. **Command map completion plus smart comms** - finish player-authored pings, objective state, waypoints, insertion integration, and Crucible-proof basic communication.
3. **Inventory station and base rules** - still required before deep base/economy/siege play.
4. **Director 2.0 as a server co-op authority** - pressure intensity, peaks, valleys, phase states, and telemetry.
5. **Style Evidence** - semantic medals, clip titles, attribution, post-match awards.
6. **Community Theater foundation** - durable clips/demos, spectator presentation, validation, curation. This rises because the infrastructure already exists.
7. **Route Proof** - validated movement mastery and shareable route evidence.
8. **Overtime, announcer urgency, end-of-match presentation** - cheap competitive drama.
9. **Warzone Rotation skeleton** - scheduler and two simple objectives inside one room.
10. **Mission contract shell plus Heist Contract branching** - replayable PvE/PvPvE structure.
11. **Banked Pressure pilot** - the strongest fifth-wave addition, because it solves competitive density with bots/creatures.
12. **Reinforcement Circuit** - insertion choice and visible reinforcement budget.
13. **Fortress Economy** - server defense waves with shared build/repair economies.
14. **Command Lens plus sync-mark support** - contextual bot commands and player-timed execution.
15. **Public events plus Dynamic War Director** - event scheduling, LoD simulation, consequence propagation.
16. **Sport Ball pilot** - strengthened by Echo VR's proof that movement sport can carry a game when contact/passing/momentum are real.
17. **Micro Arena Rotation** - cheap generous duel/lab content after core stability.
18. **Extraction Lite** - noisy visible cargo endings, no gear loss.
19. **Base War Economy** - building functions, logistics, beacon endgame.
20. **Frontline Operation** - sector retreat, reinforcement pressure, fortification sockets.
21. **Fortification Sockets** - controlled battlefield mutation once base/power/repair rules are clear.
22. **Siege Breach** - after inventory/repair/power/base-mode clarity.
23. **Objective Arsenal battle points** - only after objective scoring/attribution is trustworthy.
24. **Horde Foundry completion** - movable fortification, corruption notices, combat-range enemies, anti-solved bases.
25. **Mutator Draft** - once consent, presentation, and evidence systems are strong enough.
26. **Warp beacon completion and one projectile combo** - finish existing verbs before adding more.
27. **Physics Lab** - bounded manipulation experiment after contracts prove the need.
28. **Seeded Run Lab** - solo/co-op replayability experiment.
29. **Element Lab** - one surface and one interaction only.
30. **Equipment pickups, forward logistics, vehicles, creator tools** - still later, with creator tools now explicitly behind Community Theater evidence distribution.

## Validation additions for fifth-wave imports

In addition to all prior proof, queue-cohesion, visible-coordination, gate-legibility, failure-branch, power-expiry, mode-ownership, first-minute, movement-core, no-lying, re-entry, watering-hole, shared-scarcity, pacing-control, insertion-safety, lone-role, side-swap fairness, LoD simulation, scope-depth, consent, extraction-fairness, and first-match hook checks:

1. **Indirect-interaction check.** If teams are separated or asynchronous, can each team understand and influence the other's progress without constant direct contact?
2. **Banked-risk check.** Does carrying unbanked value create visible route risk, while banking converts it into safe score at a cost or commitment?
3. **Interference-bounds check.** Is interference strong enough to matter but bounded, visible, killable, and unable to permanently lock a team out?
4. **Boss-rally check.** Does the end phase create a communal target and comeback tension rather than a silent scoreboard finish?
5. **Building-function check.** Can a player answer what is lost when each base asset dies, what repair restores, and why defense matters?
6. **Beacon-fairness check.** Is the endgame device loud, expensive/earned, disarmable, and escape-producing rather than an invisible instant win?
7. **Sector-reset check.** Does each frontline sector clearly reset spawns, objectives, fortification availability, and player understanding?
8. **Fortification-socket check.** Is battlefield mutation authored, repairable, neutral/capturable, and resistant to solved permanent placements?
9. **Limelight check.** Does bot support amplify the player's plan without stealing high-value kills, revealing impossible knowledge, or behaving magically?
10. **Creator-distribution check.** Can a creation be tested instantly, shared durably, found by quality, played with bots, and protected from farm/spam abuse?
11. **Spectator-value check.** Can a spectator understand the objective state within seconds and influence only bounded consented events, if anything?
12. **Weapon-coherence check.** Does every weapon in a mode feel satisfying and readable enough that movement innovation is not undermined by weak gunfeel?
13. **Traversal-metrics check.** If movement changes, do map distances, cover heights, sightlines, objective spacing, and enemy pressure still produce readable routes?
14. **Procedural-memory check.** If content is randomized, are the memorable authored chunks strong enough that players remember stories rather than corridors?
15. **Generosity check.** Does the mode create goodwill through fast access, shared play, and no power monetization rather than artificial grind?

## Bottom line

The first pass said the best imports were coordination, overtime, route mastery, public PvPvE pressure, timed powerups, and completion of existing movement/projectile tech. The second pass said the largest multiplier was recognizing, pacing, framing, and naming interactions Anabatic already simulates. The third pass said Anabatic already owned validated demos, leaderboard pilot, mode seam, territory-linked spawns, bot assignments, and player-to-bot calls. The fourth pass said the next multiplier was re-entry and shared scarcity.

The fifth pass adds the missing competitive shape:

**Anabatic does not need more direct deathmatch pressure. It needs banked, boss-rallied, interference-driven PvPvE races and functional base wars that bots/creatures can make dense at any population.**

The highest-value fifth-wave additions are therefore:

- carried/banked objective resources with visible risk,
- interference creatures or jammers sent by big banks,
- boss end phases with bounded invasion/interference,
- dual score/core win conditions,
- functional building loss/repair economies,
- loud disarmable beacon endgames,
- sequential frontline operations with reinforcement budgets,
- authored fortification sockets instead of freeform building,
- sync-mark bot support that never steals the player's moment,
- rapid micro-arena rotations for cold-start social play,
- shareable validated clips and spectator presentation before creator editors,
- composable contracts built from strong authored chunks rather than procedural filler.

Everything else should wait behind the same hard rule: deepen movement, projectiles, objectives, evidence, and bot-filled low-population play before adding breadth.
