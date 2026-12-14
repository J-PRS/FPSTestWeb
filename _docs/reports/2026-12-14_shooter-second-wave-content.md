# Second-wave shooter future-content dig - Anabatic

**Date:** 2026-12-14  
**Status:** research menu, not an implementation plan  
**Companion to:** `_docs/reports/2026-12-14_tribes-future-content.md` and `_docs/reports/2026-12-14_adjacent-shooter-content.md`

This is the second pass over adjacent shooters. The first adjacent report covered the obvious competitive and movement families: Quake, Unreal Tournament, Halo, Titanfall, Apex, PlanetSide, Battlefield, Enemy Territory, TF2, Destiny, Splitgate, Echo Point Nova, Neon White, Ultrakill, The Finals, Counter-Strike/Valorant, Overwatch, Natural Selection 2, and browser shooters.

This pass fills the larger gaps: horde and co-op shooters, extraction pressure, roguelite FPS design, stylish single-player combat, tactical destruction, elemental interaction systems, and mainstream reward loops. The question remains narrow: what can strengthen Anabatic's movement-first projectile combat, low-population resilience, base/objective play, browser readability, and clip culture without inflating server cost or adding permanent power?

## Fit constraints

Same constraints as the first report:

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

These facts matter because several apparently missing ideas are already half-built:

- `client/src/game/waveDirector.ts` already implements a hybrid Left 4 Dead-like pressure system: scripted beats, escalation, a credit pool, weighted spawn picks, and looping late-game beats. What it does not yet do is estimate player overwhelm/intensity and deliberately relax pressure after a peak.
- `client/src/demo/coolShots.ts` already auto-extracts clips, merges chained hits, carries weapon/distance/score metadata, and uses a dynamic median gate so clips scale with the current session. Bulletstorm-style work should therefore upgrade classification and presentation, not invent clip recording.
- `client/src/core/sfx/weapons.ts` and `client/src/core/sfx/util.ts` already route remote shots and world sounds through positional distance/pan plumbing (`shotAt`, `worldInput`, `at`). Hunt-style audio work should be an information-design and distinctiveness pass, not a new audio engine.
- `shared/weaponTable.ts` already has Painkiller-like combo identity in places: rideable sticky payloads, remote rail discharge, hook rope dart, concussion/EMP/satchel, healer beams, and a large projectile arsenal. There is no broad elemental surface model such as persistent fire/poison/ice/electricity volumes interacting with one another.
- `shared/deployItems.ts` already has barriers, turrets, mines, sensors, healing stations, jump pads, beacons, drones, and hopper-style deployables. That is physical base-building infrastructure, but not freeform structural destruction or player-authored fort geometry.
- No time-scale or shared slow-motion combat mechanic was found in client gameplay code. Killing Floor's exact shared slow-motion trick is therefore not a trivial import.
- The first adjacent report already claimed smart pings, contested overtime, public events, route ghosts/medals, timed arena powerups, cashout/bank objectives, one official projectile combo, and physical equipment pickups. This report deliberately avoids re-claiming those as new.

## External references consulted

Representative public sources for the exact mechanics being mined:

- Bulletstorm skillshots, leash/kick/slide systems, scoring as experimentation feedback, and environmental kill composition: https://bitmob.com/articles/interview-bulletstorms-tanya-jesson-on-the-origins-of-skillshots-how-they-got-their-raunchy-names-and-more.html and https://www.gamedeveloper.com/game-platforms/analysis-high-aspirations-for-high-scores---i-bulletstorm-i-and-how-points-change-play
- Left 4 Dead AI Director dramatic pacing, survivor intensity, peaks/valleys, crescendos, and replayability: https://cdn.akamai.steamstatic.com/apps/valve/2009/ai_systems_of_l4d_mike_booth.pdf and https://cdn.akamai.steamstatic.com/apps/valve/2009/GDC2009_ReplayableCooperativeGameDesign_Left4Dead.pdf
- Deep Rock Galactic traversal-tool class identity, mission-type variety, announced swarms, pressure waves, warnings, and extraction structure: https://deeprockgalactic.wiki.gg/wiki/Missions and https://deeprockgalactic.wiki.gg/wiki/Swarm
- Killing Floor wave rhythm, trader breaks, shared Zed Time, scaling by player count/difficulty, and wave-economy consequences: https://www.pcgamesn.com/killing-floor-2/killing-floor-2-zed-time-trigger and https://wiki.killingfloor2.com/index.php?title=Survival_Mode
- Rainbow Six Siege preparation intel, drones, reinforcement, barricades, material-aware destruction, and new lines of sight: https://www.ubisoft.com/en-us/game/rainbow-six/siege/news-updates/1qBe9DIHhdmclzHegvNZi2/behind-the-wall-series-tools-of-attack
- Fortnite storm pressure, short-match scope, instant-cover building, and the tradeoff that building reduces terrain dependence: https://www.gamedeveloper.com/design/q-a-how-epic-pared-down-i-fortnite-battle-royale-i-to-be-fast-and-approachable and https://gamelab.mit.edu/an-analysis-of-building-in-fortnite/
- Spellbreak elemental spell interactions as universal world rules rather than owner-specific tricks: https://www.gamedeveloper.com/business/the-player-focused-design-and-development-of-battle-royale-breakout-i-spellbreak-i- and https://spellbreak.fandom.com/wiki/Spells_%26_Sorceries
- Hunt: Showdown sound as information, audio traps, extraction pressure, clue shrinking, and uncertainty: https://blog.playstation.com/2020/02/17/listen-closely-insight-into-the-sound-design-of-hunt-showdown/ and https://www.pcgamer.com/lets-hear-it-for-hunt-showdowns-incredible-sound-design/
- Doom Eternal aggressive resource management, weak points, weapon purpose, and push-forward combat: https://www.gamedeveloper.com/design/the-aggressive-resource-management-of-i-doom-eternal-i-
- Serious Sam enemy composition, sound telegraphy, circle-strafe projectile crowds, pierce/bounce cannon identity, and horde pressure: https://en.wikipedia.org/wiki/Serious_Sam:_The_First_Encounter
- Painkiller alternate-fire density, soul/demon mode, tarot-card challenge unlocks, enemy/weapon personality synergy, and physics pinning: http://pc.gamespy.com/pc/painkiller/507189p2.html
- Roboquest movement-first roguelite design, fast perk cadence, weapon communication, co-op tempo, and removal of restrictive weapon categories: https://store.steampowered.com/app/692890/Roboquest/ and https://www.pzenger.com/reviews/roboquest
- Gunfire Reborn possibility-space builds, occult scrolls, ascensions, weapon inscriptions, co-op scaling, and run/meta separation: https://gunfirereborn.wiki.fextralife.com/Gunfire_Reborn_Wiki
- Warframe bullet jump as a community-discovered movement exploit formalized into a core feature, plus movement chaining as the real lesson: https://www.thegamer.com/warframe-bullet-jump-bug-coptering/ and https://wiki.warframe.com/w/Maneuvers
- The Cycle: Frontier as an approachable PvPvE extraction warning: contract tension was not enough when cheaters, friction, and loot-first pacing poisoned the loop: https://www.gamedeveloper.com/business/yager-sunsetting-the-cycle-frontier-after-cheaters-cause-irreparable-damage
- Call of Duty killstreak/deathstreak/care-package/tactical-insertion lessons and the snowballing risk of rewarding success with more combat power: https://www.gamedeveloper.com/design/e-sports-comparison-of-call-of-duty-mechanics and https://web.archive.org/web/20090501191559/http://www.gameinformer.com/News/Story/200803/N08.0305.1634.21173.htm

## Executive answer

The second wave changes the first report's emphasis in one important way: **the cheapest missing wins are presentation, pacing, and event classification, not new combat verbs.**

The strongest new imports are:

1. **Adaptive director intensity.** Anabatic already has scripted beats plus a credit-spawn director. Add a survivor-pressure model that creates peaks and deliberate valleys instead of monotonic escalation. This is directly applicable offline, in wave defense, and in bot-filled living battlefield modes.
2. **Skillshot taxonomy and evidence.** Anabatic already detects cool shots and records clips. The missing layer is a legible event vocabulary: long-air hit, route interrupt, midair chain, environmental kill, deployable assist, objective save, high-speed grab, projectile combo. This improves feedback, highlights, and post-match awards without touching balance.
3. **Readable audio ecology.** Hunt validates audio as information. Serious Sam validates enemy-type audio signatures. Anabatic already has positional plumbing; the next step is distinct creature/deployable/weapon signatures, distance-consistent attenuation, and deliberate audio traps or noise objects in modes that want stealth and anticipation.
4. **Mission contracts as PvPvE shell content.** Deep Rock and extraction shooters show that varied mission frames matter more than raw enemy count. Anabatic can reuse existing carry, deployable, creature, base, and terrain systems to build short contracts: recover the egg, escort the drill, defend the uplink, crack the vault, extract the artifact.
5. **Run-based draft mode, not permanent progression.** Roboquest and Gunfire Reborn show how temporary synergies create replayability. A seeded PvE run mode can draft existing weapons, perks, and room modifiers as build choices, with no permanent stat advantage.
6. **Binary siege geometry.** Siege's lesson is not "destroy everything." It is that controlled breach/reinforce/repair states create information and commitment. Anabatic should consider authored destructible barricades, reinforced gates, and repairable breach points inside base modes, not procedural world destruction.
7. **Aggressive action-resupply loops in PvE.** Doom Eternal's resource loop can inform creature combat: weak-point hits, finisher-style refunds, or creature-dropped energy/ammo bursts. It should not become mandatory melee choreography or a PvP sustain exploit.
8. **Elemental interaction experiments, carefully scoped.** Spellbreak shows the power of universal interactions. Anabatic should test at most one or two persistent surface types and one interaction matrix in a lab or mutator before committing. This is high potential but easy to overbuild.
9. **Movement-friction audit.** Warframe's lesson is not bullet jump. It is that movement systems become iconic when transitions chain cleanly. Anabatic should audit ski/jet/hook/pad/bounce/dash handoffs for animation, input, camera, and state friction before adding another movement verb.
10. **Neutral high-value deliveries.** Call of Duty care packages and Fortnite supply drops point to contested deliveries, but Anabatic already has this in the first report as equipment/delivery events. The second-wave refinement is to make deliveries noisy, audible, stealable, and objective-scoring rather than personal killstreak power.

Strong anti-imports from this wave:

- full extraction-shooter inventory loss as a core loop,
- battle-royale storm-circle and loot-stripping as core systems,
- freeform Fortnite-style building,
- universal bullet-jump/wallrun mobility layered onto skiing without simplification,
- shared real-time slow motion in PvP,
- material-scale procedural destruction,
- killstreak rewards that convert a lead into more lethal power,
- permanent roguelite stat progression that makes veteran accounts numerically stronger,
- dense elemental matrices launched as core combat without a small proof.

## Family findings

### 1. Bulletstorm - skillshots as a language, not just points

**What it proves.** Bulletstorm did not merely reward kills. It named specific interactions and showed the player that experimentation was seen. The leash, kick, slide, environmental props, and weird weapons created independent systems that could combine. Points were feedback first and score second. The important transferable idea is a taxonomy of authored, recognizable interactions.

**Current overlap.** Cool-shot capture is already stronger than Bulletstorm in one way: it records evidence. It already detects long/chained projectile hits, uses a dynamic quality gate, stores weapon/distance/score metadata, and can export/share clips. What is missing is the semantic label layer.

**Import candidates.**

- **S - interaction medals.** Award named medals for interactions the sim can already infer: long-air direct hit, route interrupt, high-speed flag carrier kill, midair chain, deployable-assisted kill, objective save, projectile-combo hit, environmental kill.
- **S - clip titles that say why.** Replace generic best-shot descriptions with event labels: "130m route interrupt," "chain x3 midair stop," "beacon save." This makes the feed useful even before playback.
- **A - style composer.** Aggregate nonlethal movement and objective actions into post-match awards rather than raw style score. Avoid real-time score bloat.
- **A - environmental kill surface.** Mines, jump pads, terrain falls, creature hazards, and moving deployables can already cause deaths indirectly. Detecting and naming those deaths is cheaper than adding new hazards.
- **B - movement setup assists.** Credit hook/pad/shove assists when they create a kill within a short window. Needs careful scoring to avoid assist spam.
- **C - real-time point economy for style.** Do not make trick kills buy power in PvP. That is Bulletstorm's campaign economy, not Anabatic's fair multiplayer economy.

**Warning.** Bulletstorm's creativity depended on tools deliberately designed to reposition enemies. Anabatic's knockback/projectile physics already creates similar moments accidentally. The immediate opportunity is recognition and presentation, not a new leash weapon.

### 2. Left 4 Dead - dramatic pacing is a server-side resource

**What it proves.** The AI Director's core insight was that constant combat is fatiguing and constant quiet is boring. It estimated survivor intensity from damage, incapacitation, nearby deaths, and engagement state, then shaped build-up, peak, and relaxation phases. The result was replayable drama without hand-authoring every spawn.

**Current overlap.** `client/src/game/waveDirector.ts` already combines authored beats and a credit pool. It has escalation and random roster unlocks. It is much closer to the Director than a simple wave spawner. The missing piece is feedback from the player's state back into spawn pressure.

**Import candidates.**

- **S - pressure/intensity estimator.** Track recent damage taken, downs/deaths, nearby enemy deaths, target density, objective urgency, and successful movement escapes. Use it to modulate spawn credits rather than change damage numbers.
- **S - relaxation phases.** After a peak, stop major threats briefly and let players move, resupply, revive, build, or complete objectives. The valley is content because it makes the next peak legible.
- **A - announced crescendos.** Mission-control style warnings: "pack inbound," "elite pressure," "hold for extraction." Deep Rock uses this well too; it gives players agency to prepare.
- **A - squad-based intensity in multiplayer.** Track max intensity and mean intensity separately. Max protects the overwhelmed player; mean avoids punishing the whole squad because one player is farming danger.
- **B - creature composition memory.** If players struggle against one species, rotate rather than endlessly repeating it. This is dramatic adaptation, not difficulty cheating.
- **C - invisible dynamic difficulty.** Do not silently change enemy health/damage. Players should feel the world reacting, not the rules lying.

**Why this is top-tier.** It uses existing creatures and spawn systems, works offline and online, improves low-population matches, and costs little bandwidth. It is pacing software, not new content geometry.

### 3. Deep Rock Galactic - mission shells and traversal jobs

**What it proves.** Deep Rock's replayability is not just procedural caves. It is the pairing of mission type, cave shape, class traversal tools, warnings, swarm announcements, and extraction. Mining expeditions, egg hunts, refinery defense, escort, and point extraction produce different emotional arcs using shared systems.

**Current overlap.** Anabatic has terrain, creatures, carryables, deployables, base structures, wave pressure, and objective modes. It lacks a compact mission-shell layer that composes these into short PvE/PvPvE assignments.

**Import candidates.**

- **S - contract shell format.** A mission spec with phases: insertion, objective reveal, escalation, extraction, debrief. It can run solo, co-op, or inside a wider PvPvE room.
- **S - mission variants from existing objects.** Recover creature eggs/core shards, escort a slow drone, defend a station while it charges, destroy an infestation node, carry a heavy artifact to extraction.
- **A - swarm warning identity.** Announce big waves before they arrive with a short preparation window. The warning is a decision trigger: build, move, reload, kite, or abandon.
- **A - traversal jobs without fixed classes.** Instead of locking zipline/platform/drill tools to heroes, make limited-use deployables or mission equipment. Existing jump pads, barriers, beacons, tether, and hook already form the seed.
- **A - extraction pressure.** Once the objective is complete, spawn pressure rises and the exit route becomes the fight. This is a cheap dramatic arc.
- **B - warnings/anomalies.** Room modifiers such as dense rakk flock, low gravity pockets, elite wildlife, or volatile explosive creatures. Keep them visible in lobby/mission text.
- **C - fixed four-class co-op identity.** Anabatic's flexible kit philosophy should not harden into class lock-in for this.

**Why it fits.** Anabatic already has most ingredients. The missing system is composition and presentation: small mission frames that create a beginning, middle, and end.

### 4. Killing Floor - two-beat pressure and shared spectacle

**What it proves.** Killing Floor's wave structure alternates combat and trader breaks, creating a repeated tactical economy. Zed Time is memorable because it is shared spectacle: one good moment becomes a squad-wide cinematic, while also giving breathing room.

**Current overlap.** Anabatic has wave pressure, deployables, and recharging/regenerating systems, but not a formal wave-break economy or shared cinematic slow motion.

**Import candidates.**

- **A - explicit wave-break objective windows.** In wave-defense modes, show a short "build/repair/reposition" phase with clear timers. This turns chaos into planning.
- **A - room-length selection.** Short/medium/long defense missions are useful for browser drop-in play. A four-wave snack mode matters as much as a ten-wave commitment.
- **B - co-op resource sharing.** Allow dropping credits/ammo/energy packs in PvE so experienced players can bring newcomers up to speed. Server-owned and mode-limited.
- **B - end-of-wave boss or elite cadence.** Already partially present in creature beats; formalize it as a visible objective rather than ambient escalation.
- **C - shared Zed Time in PvP.** Slowing the entire server sim is an authority, fairness, and networking problem. It conflicts with simultaneous movement agency.
- **B/C - local cinematic slowdown in demos.** Time control belongs in playback and clip editing, where it is free of fairness cost.
- **C - trader-economy dependence.** An inventory/economy system can exist, but wave progression should not become the core reason to fight.

**Key distinction.** The valuable Killing Floor import is pacing rhythm, not slow motion. Anabatic can get spectacle from better clip titles, announcer lines, camera work, and post-match evidence.

### 5. Doom Eternal - resources through aggression

**What it proves.** Doom Eternal prevents passivity by making enemies resource pinatas: aggressive actions recover health, armor, and ammo. Weak points and weapon-specific utility make target selection matter. The player is always asking which tool solves which problem while still moving.

**Current overlap.** Anabatic already has energy as a movement resource, regenerating weapon pools, healing deployables, creature drops, and aggressive projectile combat. It does not need a wholesale Doom loop.

**Import candidates.**

- **A - PvE action refunds.** Creature weak-point hits or finishing conditions refund small energy/ammo bursts. Mode-limited and server-owned.
- **A - enemy weak-point readability.** Large creatures or elite bots can carry breakable armor nodes, exposed cores, or disabling hit zones. This fits projectile aim better than generic health sponges.
- **B - target-purpose clarity.** Weapon selection already exists, but PvE enemy cards/HUD hints can teach which archetypes reward splash, pierce, burn, EMP, or direct precision.
- **B - low-resource forward escape.** If a player is dry, killing small wildlife or completing an objective beat can drop movement-energy pickups, encouraging aggressive route play rather than hiding.
- **C - mandatory glory-kill loop.** Do not add melee execution choreography as a core sustain requirement. It would fight skiing speed and PvP fairness.
- **C - dense weapon-specific puzzle armor.** Anabatic's arsenal is large; making every enemy a lock-and-key puzzle would overload readability.

**Why it matters.** This is less about copying Doom than preventing retreat-and-wait behavior in PvE. Small refunds can keep movement forward without changing PvP TTK.

### 6. Serious Sam - horde legibility through composition and sound

**What it proves.** Serious Sam creates pressure with enemy compositions that are readable even when numerous. Straight-line chargers, projectile lobbers, kamikazes, flying pests, and big targets create different spatial problems. Every enemy has a sound signature. Circle-strafing works because projectiles are visible and movement is honest.

**Current overlap.** Anabatic already has creature archetypes and projectile readability, but the archetype composition can be pushed further toward explicit crowd roles.

**Import candidates.**

- **S - crowd-role taxonomy.** Classify every creature as charger, lobber, flanker, swarm filler, artillery, disruptor, tank, or objective hazard. Use this in director picks rather than only species cost/weight.
- **S - unique pre-attack audio signatures.** Players should identify incoming threats by sound before seeing them. This uses existing positional audio plumbing.
- **A - arena wave composition.** Build waves from role recipes: many chargers plus one artillery, swarm filler plus flankers, flying disruption plus ground tank. This is more readable than random species soup.
- **A - pierce/ricochet/bounce weapon identity.** Serious Sam's cannon and Painkiller's physics show how one projectile can create horde-level satisfaction. Anabatic already has many projectiles; a specialized pierce/bounce shell could be a strong future weapon if it stays server-cheap.
- **B - horde movement lanes.** Spawn compositions should pressure routes rather than collapse directly onto the player. Lanes create ski/kite decisions.
- **C - constant screen-filling enemy count.** Cheap authority and browser rendering matter more than enemy-count marketing.

**Fit note.** Serious Sam is spiritually closer to Anabatic than many modern shooters because movement is the defense. The lesson is composition, not scale.

### 7. Painkiller - weapon personality and challenge unlocks

**What it proves.** Painkiller had few weapons, but each had personality, multiple uses, and strong physics feedback. Enemies were memorable because their behavior intersected with weapon behavior. Tarot cards gave replay challenges without turning the player into a permanently stronger account.

**Current overlap.** Anabatic already has a much larger arsenal and several alternate/combo behaviors. It also has perks and mutators. What is missing is a curated challenge layer that teaches mastery of individual weapons and interactions.

**Import candidates.**

- **S - weapon mastery challenges.** Complete specific feats: sticky ride hit, remote rail airburst, route interrupt, creature weak-point streak, hook recovery, disc jump distance. Rewards should be medals/titles/cosmetic evidence, not damage.
- **A - run/match mutator cards.** Temporary room modifiers inspired by tarot cards: low gravity, double creature pressure, projectile-only, fast regen, heavy carry rules. Visible before entry.
- **A - enemy infighting or distraction.** Painkiller's personality often came from enemies interfering with each other. Creature-vs-creature or wildlife-vs-bot grudges could create living battlefield moments cheaply.
- **A - physics pinning or impalement as a weapon experiment.** A stake/spike projectile that pins creatures or players to terrain for a brief control effect is very on-brand but needs strict anti-stunlock rules.
- **B - boss weak-point puzzle moments.** Use sparingly in PvE missions: expose, break, then punish. Avoid bullet-sponge bosses.
- **C - collectible-soul health economy in PvP.** It can snowball and complicate sustain balance. PvE mutator only.

**Warning.** Painkiller proves that fewer, denser weapons can beat large shallow arsenals. Anabatic already has many rows; future weapons must create new interactions, not numeric variants.

### 8. Roboquest and Gunfire Reborn - temporary build possibility space

**What they prove.** Roguelite FPS games stay replayable because each run creates a different build conversation. Weapons, scrolls, perks, class abilities, and random events combine. Roboquest also shows that removing restrictive categories can increase diversity: the build system should open possibilities rather than force class weapons.

**Current overlap.** Anabatic already has weapons, perks, mutators, creature pressure, bots, seedable terrain, and room/mod infrastructure. It does not need a new loot simulation to test a run mode.

**Import candidates.**

- **A - seeded PvE run mode.** Three to five compact encounters, boss/elite finish, extraction, debrief. Works solo and small co-op.
- **A - draft existing power.** At phase breaks, choose one of three temporary modifiers drawn from existing perks, weapon tweaks, deployable boosts, movement bonuses, or mission curses.
- **A - synergy-aware but not build-locked.** Do not force "launcher class" or "precision class" drops. Let players discover cross-weapon synergies.
- **B - cursed modifiers.** Powerful bonus plus visible drawback. Example: faster jets but louder movement, stronger splash but slower reload/regen, extra energy but heavier carry.
- **B - daily seed leaderboard.** This naturally connects to existing leaderboards, demos, and route culture. Seed verification matters.
- **B - rescue/down rules in co-op.** Keep tempo high; no long spectator downtime.
- **C - permanent stat grind.** Meta progression should unlock variety and cosmetics, not numeric superiority.
- **C - procedural loot stats.** Randomized weapon stat soup conflicts with server authority, readability, and balance telemetry.

**Why it is valuable.** It gives solo/co-op players a reason to return without requiring full PvP population. It also produces testable balance data for weird combinations before they enter serious modes.

### 9. Warframe - formalize community movement, but chain before adding

**What it proves.** Bullet jump began as coptering, an exploit players loved. Digital Extremes formalized the feeling into a readable core feature. The deeper lesson is that movement becomes iconic when actions chain smoothly: slide to launch, roll to preserve momentum, wall contact resets options, aim and movement coexist.

**Current overlap.** Anabatic already has skiing, jets, disc jumps, bounce, blink, dash, slam, hook, pads, and explosive impulse culture. It does not need another universal movement verb.

**Import candidates.**

- **S - transition-friction audit.** Measure and tune handoffs: ski to jump pad, blast jump to ski, hook impulse to jet, dash into slope, landing into slide, carry state into movement. The target is fewer dead inputs and fewer invisible state locks.
- **A - movement recovery affordance.** A limited, legible recovery tool for bad falls or missed routes may matter more than a new speed tool. Hook and beacon already point here; finish those first.
- **A - player-discovered tech pipeline.** Watch demos/telemetry for emergent movement, then decide whether to formalize, cap, or remove it. Do not patch away loved speed tech reflexively if it can become readable content.
- **B - movement combo medals.** Recognize no-touch routes, ski-chain distance, pad-to-hook saves, or high-speed recoveries. This is feedback, not new physics.
- **C - universal bullet jump.** A second omnidirectional launch layered onto skiing/jets would blur class, energy, and route design.
- **C - input complexity arms race.** Warframe chains are powerful but demanding. Browser accessibility requires forgiving versions.

**Strategic note.** Anabatic already has the identity Warframe had to discover. The job is to preserve it, formalize emergent tech carefully, and remove friction.

### 10. Hunt: Showdown and extraction pressure - information is the real loot

**What it proves.** Hunt's soundscape is gameplay information: distant shots, animal panic, glass, chains, dogs, crows, boss noise, and player voice all shape decisions. Extraction pressure comes from uncertainty and commitment. The Cycle: Frontier adds the warning that extraction loops die when cheating, friction, and loot-first boredom overwhelm the interesting contract tension.

**Current overlap.** Anabatic already has positional audio plumbing, server authority, creatures, objective carriers, public-event candidates, and clip evidence. It does not need inventory-loss extraction to benefit.

**Import candidates.**

- **S - audio information audit.** Every important threat, objective state, deployable, and weapon should have a distinct signature with coherent attenuation. Quiet players should gain information; noisy actions should reveal it.
- **A - noise traps as physical objects.** Crows, glass, chains, alarm creatures, loose debris, humming sensors. In Anabatic these can be creature/deployable interactions rather than stealth simulation.
- **A - extraction-style contract endings.** Once the carrier grabs the objective or completes the final phase, broadcast noisy directional evidence and make escape the conflict. This creates pressure without inventory loss.
- **A - uncertain player/count information.** In PvPvE events, avoid perfect omniscient UI. Let players infer activity from sound, tracks, sensors, and observed events. This must integrate with the tactical map rather than contradict it.
- **B - clue shrinking.** Completing scouting steps narrows the possible objective location. This is a softer, more organic alternative to a storm circle.
- **C - full loot loss.** Losing hard-earned inventory is hostile to browser drop-in play and attracts cheating incentives.
- **C - extraction camping as a core skill.** Extraction should create chase and route decisions, not stationary ambush dominance.

**Key warning.** Extraction's tension depends on trust in the authority model. Anabatic's server-owned outcomes are an advantage, but any high-stakes mode raises the cost of every desync and exploit.

### 11. Fortnite - pressure clocks and instant cover, not freeform building

**What it proves.** Fortnite keeps matches short and comprehensible. The storm circle forces convergence and guarantees an end state. Building gives instant cover and height control, but it also reduces the importance of natural terrain and creates a massive skill/input burden.

**Current overlap.** Anabatic already has physical deployable barriers, jump pads, bases, and objective pressure. It does not need a storm circle for ordinary modes.

**Import candidates.**

- **A - end-state pressure clock.** Long objective modes need a visible convergence mechanism: overtime, escalating objective damage, shrinking safe objective frontier, or forced final phase. Prefer objective-specific pressure over generic damage circles.
- **A - instant-cover equipment, limited.** A one-piece temporary barrier or dome as equipment can preserve terrain importance while giving newer players recovery. This overlaps with existing barriers and should be treated as completion/exposure.
- **B - short-match session contracts.** A ten-to-eighteen-minute complete mission/match arc fits browser play. Content should state expected duration.
- **B - live map events as spectacle.** Weather fronts, creature migrations, supply convoy crashes, or meteor strikes can reshape a round. Keep them rare and announced.
- **C - freeform building.** The input burden, server authority cost, terrain-erasure effect, and readability cost are all anti-fit.
- **C - default storm-circle battle royale.** It would compete with the core objective/base identity and depends on population density Anabatic cannot assume.

**Design refinement.** The useful part is guaranteed pressure toward conclusion, not the circle itself.

### 12. Rainbow Six Siege - binary geometry and preparation intel

**What it proves.** Siege destruction matters because it changes lines of sight and forces commitment. Reinforcement, barricades, drones, noise, and preparation time create an information war before violence. Not everything is destructible; constraints preserve map meaning.

**Current overlap.** Anabatic has base structures, deployables, sensors, jammers, repair concepts, and objective modes. It lacks authored breach/reinforce geometry and a formal preparation phase in base attack/defense.

**Import candidates.**

- **A - destructible barricade objects.** Specific doors, shutters, gates, thin walls, or covers with binary states. Server-owned health/state only; no continuous debris simulation.
- **A - reinforcement as a finite team resource.** Defenders choose which few approach routes become expensive. This creates visible preparation and counterplay.
- **A - breach tools.** Satchel already exists as an objective killer. Future work can expose it as a deliberate breach interaction with clear timers, sound, and counterplay.
- **A - preparation phase in staged base modes.** Short setup window for defenders, scout window for attackers. Must stay browser-fast: tens of seconds, not minutes.
- **B - attacker scouting drone/camera.** Existing drones and sensors overlap heavily. Complete those before adding a new scout toy.
- **C - procedural material destruction.** Huge cost, huge readability risk, little marginal value over authored binary states.

**Why not higher priority.** It depends on base modes, inventory/repair/power clarity, and tactical-map work. Without those, breach geometry is decoration.

### 13. Spellbreak - universal elemental interactions

**What it proves.** Spellbreak's magic was compelling because projectiles and sorceries interacted under universal rules: fire ignites toxic clouds, wind disperses them, ice freezes surfaces, tornadoes absorb elements. Crucially, interactions were not owner-specific. Anyone could exploit the world state.

**Current overlap.** Anabatic already has projectile interaction seeds: remote rail discharge, catchable/ridable sticky payloads, EMP, concussion, armor/heal grenades, beams, and creature hazards. It lacks persistent elemental surfaces and a universal interaction matrix.

**Import candidates.**

- **A - one persistent surface pilot.** Pick exactly one: fire patch, smoke cloud, conductive wet patch, or ice slick. Define lifetime, owner, friendly interaction, terrain attachment, cleanup, and server replication.
- **A - one interaction, not a matrix.** Example: EMP detonates smoke into a reveal pulse; fire ignites gas; shock electrifies wet terrain; concussion disperses smoke. Test one pair end-to-end.
- **B - universal interaction rule.** Any player or creature can trigger the interaction, regardless of who created the surface. This creates counterplay and comedy.
- **B - creature/environment integration.** Wildlife should react to fire/smoke/electricity in readable ways. This can create emergent hunts and crowd control.
- **C - six-element launch.** Huge VFX, state, balance, and readability burden.
- **C - invisible surface damage.** If the player cannot read the surface boundary and timing instantly, it is unfair.

**Fit note.** This is one of the most promising long-term interaction multipliers, but it should be a lab/mutator after Director 2.0, skillshot taxonomy, and objective-shell work.

### 14. Call of Duty - rewards, care packages, and snowball warnings

**What it proves.** Call of Duty popularized reward loops that keep attention on combat. Killstreaks create drama but also snowball. Support packages and deathstreaks try to flatten that curve. Care packages are interesting because they create a physical contested object. Tactical insertion is interesting because it is player-controlled spawn logic. Modern iterations added line-of-sight requirements to powerful support, reducing free global impact.

**Current overlap.** Anabatic already has beacons, deployables, physical pickups, creature drops, and first-report equipment/delivery ideas. It should not import killstreak lethality.

**Import candidates.**

- **A - contested neutral delivery.** A noisy drop lands physically, takes time to open, and can be stolen. Contents are temporary equipment or objective resources, not permanent power.
- **A - line-of-sight or placement cost for big support.** If artillery/Supply/UAV-like effects ever exist, require exposure, physical placement, or setup time. No free map-click power.
- **B - support streaks separated from kill streaks.** Reward spotting, repair, defense, carrier escort, and objective play separately so support players can participate without turning kills into domination.
- **B - anti-snowball catch-up information.** Losing teams can receive better intel about neutral objectives, not extra damage.
- **C - lethal killstreak chaining.** UAV into airstrike into helicopter logic is anti-fit. It converts movement/objective play into kill farming.
- **C - deathstreak crutches.** They feel artificial and are hard to communicate fairly.

**Key lesson.** Rewards should create contested physical situations, not invisible power accumulation.

## Ranked candidate list

| Candidate | Priority | Why it matters | Main dependency |
| --- | --- | --- | --- |
| Adaptive director intensity + relaxation valleys | S | Makes solo/PvE/bot-filled rooms dramatic with existing creatures | Extend `waveDirector` and server-side equivalents |
| Skillshot taxonomy + better clip titles/awards | S | Converts existing physics into legible mastery and shareable evidence | Demo/cool-shot metadata, combat event attribution |
| Audio information audit + distinct threat signatures | S | Uses existing positional audio to increase depth without UI clutter | Audio mixing, creature/deployable identity pass |
| Mission contract shell | S/A | Composes existing systems into repeatable solo/co-op/PvPvE content | Objective state machine, debrief UI |
| Wave-break build/repair rhythm | A | Gives defense modes planning peaks and browser-friendly pacing | Formal defense mode |
| Extraction-style noisy objective endings | A | Creates chase drama without loot loss | Carry/drop/objective scoring rules |
| Binary destructible/reinforced siege objects | A | Adds tactical geometry without full destruction cost | Base modes, repair/power/inventory foundation |
| PvE action-resupply and weak points | A | Keeps creature combat forward-moving and target-specific | Creature archetype pass, server-owned refund rules |
| Seeded run draft mode | A | High replayability without permanent stat superiority | Mutator/draft UI, seed verification, co-op scaling |
| One persistent elemental surface + one interaction | A/B | Potential interaction multiplier and clip generator | Element state replication and readability proof |
| Movement transition-friction audit | S/B | Protects Anabatic's core identity before adding verbs | Movement instrumentation and test routes |
| Noise traps / audio ecology objects | B | Stealth, anticipation, and map life | Audio pass, object interaction rules |
| Horde role recipes | A | More readable and strategic wave composition | Director role taxonomy |
| Weapon mastery challenge cards | A | Teaches depth, creates medals without power grind | Medals/profile/objective attribution |
| Enemy infighting / grudges | B | Living battlefield comedy and depth | Creature targeting/memory |
| Contested neutral delivery | B/A | Physical drama and temporary equipment contest | Equipment pickup layer |
| Shared slow-motion in PvP | C | Spectacular but unfair and expensive | Do not do |
| Freeform building | C | Erases terrain and adds huge input/server burden | Do not do |
| Full extraction loot loss | C | Hostile to browser drop-in and cheating-sensitive | Do not do |
| Procedural material destruction | C | Cost/readability mismatch | Do not do |
| Killstreak lethal snowballing | C | Converts lead into more lethality | Do not do |
| Permanent roguelite stat grind | C | Violates no power-grind rule | Do not do |

## Smallest coherent second-wave packs

These do not replace packs A-M from the prior reports. They are additional coherent bundles if the second-wave direction is approved.

### Pack N: Director 2.0

- player/squad intensity estimator,
- build-up/peak/relax phases,
- wave composition by role,
- announced crescendos,
- extraction pressure spikes,
- telemetry on overwhelm and idle time.

Why it coheres: all pieces shape pacing using existing creatures rather than adding new models or weapons.

### Pack O: Style Evidence

- interaction medals,
- semantic clip titles,
- combo/movement/objective attribution,
- post-match awards,
- announcer barks for rare events,
- demo playback time controls as the safe version of slow motion.

Why it coheres: it uses existing combat events and recording infrastructure to make mastery visible.

### Pack P: Contract Raid

- mission shell spec,
- recover/escort/defend/destroy variants,
- insertion and extraction phases,
- noisy final objective broadcast,
- audio traps and readable threat signatures,
- short/medium/long duration selection.

Why it coheres: a small mission framework multiplies the value of existing terrain, creatures, deployables, and carry rules.

### Pack Q: Run Lab

- seeded solo/co-op PvE run,
- draft-one-of-three temporary modifiers,
- cursed tradeoffs,
- daily seed leaderboard,
- no permanent stat power,
- unlock variety/cosmetics only.

Why it coheres: replayability comes from temporary combinations, not account power.

### Pack R: Siege Geometry

- authored destructible barricades,
- finite reinforcements,
- satchel/breach interaction,
- repairable breach state,
- preparation phase in staged assault/defense,
- tactical-map state visibility.

Why it coheres: controlled geometry creates information and commitment without full destruction.

### Pack S: Element Lab

- one persistent surface type,
- one universal interaction,
- creature reaction rules,
- strict lifetime/cleanup/replication budget,
- mutator-only rollout,
- highlight taxonomy for interaction hits.

Why it coheres: it tests the elemental-interaction upside without committing to a matrix.

## Recommended merged sequencing

Integrating with the first two reports, the order should be:

1. **Tactical map plus smart comms** - still the strongest team-play foundation.
2. **Inventory station and base rules** - still required before deep base modes.
3. **Director 2.0** - cheap, high-value, uses existing creature pressure and helps every low-population mode.
4. **Style Evidence** - cheap, high-value, uses existing clips/events and strengthens retention/social proof.
5. **Overtime, announcer urgency, end-of-match presentation** - still the cheapest competitive drama.
6. **Route medals/ghosts** - movement onboarding and mastery.
7. **Mission contract shell** - turns existing content into solo/co-op/PvPvE variety.
8. **Public events/attrition PvPvE** - builds naturally on contracts and director intensity.
9. **Wave-break defense rhythm** - formalize only when a real defense mode is built or expanded.
10. **Warp beacon completion and one projectile combo** - finish existing verbs before new verbs.
11. **Siege geometry** - after inventory/repair/power/base-mode clarity.
12. **Seeded Run Lab** - after contracts prove the PvE shell, or earlier as a self-contained experiment if population demands solo content.
13. **Element Lab** - one surface and one interaction only after cheaper recognition/pacing systems land.
14. **Equipment pickups, forward logistics, vehicles, creator tools** - remain later per the first reports.

## Validation additions for second-wave imports

In addition to overlap, population, information, and verb-budget checks from the first report:

1. **Pacing check.** Does the feature create peaks and valleys, or does it only add constant pressure?
2. **Attribution check.** Can the server explain why the medal, kill, refund, or event happened? If not, the highlight will feel arbitrary.
3. **Sound-legibility check.** Can a player identify source type, direction, and urgency without visual confirmation?
4. **Solo/co-op scaling check.** Does the mission or director remain fair at one player, two players, bots, and full rooms?
5. **No-stat-power check.** Is the reward evidence, variety, access, or cosmetics rather than permanent damage/health/speed?
6. **Physics-cost check.** Persistent surfaces, debris, slow motion, and destruction must prove they do not explode replication, collision, or visual-overdraw budgets.
7. **Terrain-respect check.** Any cover/geometry feature should increase use of terrain and routes, not replace them.

## Bottom line

The first adjacent pass said the best imports were coordination, overtime, route mastery, public PvPvE pressure, timed powerups, and completion of existing movement/projectile tech. The second pass sharpens that conclusion:

**Anabatic's biggest missing content multiplier is not another weapon or movement verb. It is a layer that recognizes, paces, frames, and names the interactions it already simulates.**

The most valuable next wave is therefore:

- make the director react like a director,
- make clips and medals say what actually happened,
- make sound carry tactical information,
- wrap existing creatures/objectives in mission-shaped contracts,
- test temporary build synergies without permanent power,
- and only then invest in heavier siege geometry or elemental interactions.

Skipped in this pass: deeper research on extraction-shooter economy specifics, hero-shooter ability design beyond the first report, and vehicle-heavy combined arms. Those are either anti-fit, already covered, or downstream of the base/vehicle sequencing decisions.
