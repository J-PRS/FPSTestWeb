# Third-wave shooter future-content dig - Anabatic

**Date:** 2026-12-14  
**Status:** research menu, not an implementation plan  
**Companion to:** `_docs/reports/2026-12-14_tribes-future-content.md`, `_docs/reports/2026-12-14_adjacent-shooter-content.md`, and `_docs/reports/2026-12-14_shooter-second-wave-content.md`

This is the third pass over relevant shooters. The first pass covered the obvious competitive and movement families. The second covered horde, extraction, roguelite, tactical destruction, stylish single-player combat, and mainstream reward loops. This pass fills the remaining gaps: arena movement communities, sport modes, MOBA-shooter hybrids, rotating objective shooters, heist co-op, systemic immersive sims, military coordination shooters, asymmetric base games, territory shooters, mech games, survival persistence, looter shooters, social modes, and high-profile failure lessons.

The same narrow question applies: what can strengthen Anabatic's movement-first projectile combat, low-population resilience, base/objective play, browser readability, and clip culture without inflating server cost or adding permanent power?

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

Several third-wave ideas are closer to existing systems than they first appear:

- `server_bun/src/modeModules.ts` is already a pluggable mode seam. A mode file plus one registry line can own sims, wire traffic, bot objectives, structures, reset, map rotation, terrain snapping, and telemetry. Rotating objective modes should ride this seam rather than fork Room.
- `shared/conquestSim.ts` already implements a territory lattice: adjacent actionable nodes, autonomous builds, presence/blast razes, corner cores, territory-as-score, spawn spheres projected forward by owned nodes, and sticky bot node assignments. This is close to Onslaught/lattice logic and already covers part of the large-scale territory lesson.
- `server_bun/src/botCommand.ts` already has a small commander: contested jobs receive named responders, assignments persist instead of re-rolling every think, escorts lead carriers, and push floods scale with transit distance. Killzone/FEAR-style work should expose and extend this behavior, not invent a commander layer.
- `server_bun/src/Room.ts` already maps team VGS chords to objective positions and treats bot command chatter as a real call. Humans and bots already share a crude command channel.
- `server_bun/src/leaderboard.ts` is already a validated-demo leaderboard pilot: server-witnessed match tokens, challenge-bound solo seeds, event recomputation, duplicate rejection, and a replay-audit path. What it does not yet rank is route time, checkpoint splits, or movement-only runs.
- `client/src/demo/` already records high-fidelity match/event evidence. Momentum Mod-style replay validation is therefore a completion target, not a greenfield system.
- No dedicated race, checkpoint, time-trial, or movement-course mode files were found in client/shared/server gameplay code. Words like checkpoint/ghost exist in unrelated collision, material, and demo contexts.
- `shared/ballSim.ts` is a hostile homing-ball ambient sim with ricochets and damage. It is not a neutral sport ball with carrier rules, passing, goals, or scoring.
- No revive/resurrect interaction was found. Respawn is self/server flow, not a teammate action.
- `shared/movement.ts` already has a shared energy economy for cloak/shield/medkit and prices cloak drain by motion. Crysis-style suit-resource lessons are therefore partially present, but not framed as explicit player-facing suit stances.
- Cloak is not free invisibility: firing reveals the shooter for a window, motion sensors read movement through cloak, and energy drain scales with speed.
- `shared/pickups.ts` has deterministic bounce/rest logic for pickups, but there is no general-purpose physics-prop manipulation weapon in the Half-Life 2 gravity-gun sense.
- No weapon-heat or overheat system was found. Weapon rhythm is handled by cooldown/reload/spinup-style rows, while energy is primarily movement/defense/support.
- No persistent survival world, base ownership across sessions, procedural loot stats, battle-royale loot stripping, or storm circle exists. Those remain architectural direction changes, not content drops.

## External references consulted

Representative public sources for the exact mechanics being mined:

- Xonotic blaster/laser jumping, wall lasering, projectile knockback, projectile-hit behavior, and electro orb combo chains: https://xonotic.org/guide/ and https://github.com/xonotic/xonotic/wiki/Weapons and https://github.com/xonotic/xonotic/blob/master/Docs/guide.md
- Warsow dash/walljump/ramp-slide movement, race checkpoints, prejump rules, practice mode, per-map leaderboards, and freestyle practice: https://hyyking.github.io/wswwiki/gamemodes/race.html and https://hyyking.github.io/wswwiki/beginner/movement.html
- Momentum Mod validated personal-best submissions, replay-backed leaderboards, automatic run recording, replay ghosts, run analytics, and MomentumTV accuracy goals: https://momentum-mod.org/ and https://blog.momentum-mod.org/posts/changelog/0.10.0/
- Unreal Tournament Bombing Run carrier disarmament, passing, healing, hoop scoring, ball reset, and Grifball carrier overshield/speed/passing plus hammer/sword/ball triangle: https://unreal.fandom.com/wiki/Bombing_Run and https://www.halowaypoint.com/news/grifball
- Monday Night Combat bot lanes, only-bots breach the Moneyball shield, escort logic, juice as earned temporary power, and visible lane conflict: https://mondaynightcombat.fandom.com/wiki/Crossfire and https://mondaynightcombat.fandom.com/wiki/Moneyball and https://mondaynightcombat.fandom.com/wiki/Juice
- Brink warnings: SMART movement needs maps built for it, objective wheels without a map fail information clarity, cramped layouts collapse into chokes, and too many simultaneous novelties obscure the core: https://www.gamedeveloper.com/design/brink---first-impressions and https://bitmob.com/articles/bitmob-breakdown-brink.html
- Killzone 2 Warzone rotating missions, continuous round flow, best-of mission scoring, tactical spawn grenades, and objective-driven class value: https://www.videogamer.com/features/killzone-2-what-is-warzone/ and https://gameunder.net/killzone-2-a-decade-of-warzone
- Severed Steel stunt invulnerability, no-reload weapon stealing, accessibility reasoning, destructible-voxel scope, and why it is single-player logic: https://blog.playstation.com/2021/03/15/severed-steel-a-new-fps-big-on-bullet-time-and-stylish-gunplay/ and https://www.unrealengine.com/en-US/developer-interviews/severed-steel-is-an-fps-inspired-by-superhot-and-hotline-miami-made-mostly-by-a-solo-dev
- Payday 2 stealth-to-loud phase transitions, adaptive objective branches, assault phases, recon/reinforce tasks, and replayable layered heist layout: https://www.superjumpmagazine.com/payday-2-so-much-more-than-heists/ and https://steamcommunity.com/sharedfiles/filedetails/?id=267214370 and https://www.gamedeveloper.com/design/designing-highly-replayable-stealth-levels-for-payday-2
- GTFO scarcity-forced cooperation, information deprivation, tool specialization, door/alarm preparation, and refusal to broaden into shallow modes: https://www.gamedeveloper.com/design/q-a-how-steam-co-op-hit-i-gtfo-i-chooses-depth-over-breadth-in-game-design and https://rog.asus.com/articles/gaming/scarcity-leads-to-brilliance-in-the-smash-hit-action-horror-game-gtfo/
- Vermintide/Darktide horde enemies, combat ranges, melee/ranged hybrid design, slot spreading, cover vaulting, and multiplayer melee feel constraints: https://forums.fatsharkgames.com/t/darktide-101-enemy-design-and-prototyping-dev-blog/98452 and https://www.playdarktide.com/news/dev-blog-hybrid-combat
- Back 4 Blood player decks, director-played corruption cards, transparency into director pressure, and roguelite run variation: https://www.gamedeveloper.com/design/behind-back-4-bloods-ingenious-card-system and https://www.gamesradar.com/how-back-4-blood-is-using-a-card-system-to-be-different-from-left-4-dead/
- World War Z swarm-as-one-entity, individual peel-off behavior, massive horde spectacle, and pyramid/tentacle crowd references: https://www.youtube.com/watch?v=U316qh1wpDg and https://www.cgw.com/Publications/CGW/2013/Volume-36-Issue-5-July-August-2013-/Zombie-Tsunami.aspx
- Gears Horde fortification economy, movable Fabricator, power carry friction, wave repair decisions, emergence, and the later turret-in-spawn degeneration lesson: https://stevivor.com/features/interviews/gears-of-war-4-horde-3-0-lets-you-decide-how-to-best-defend-against-wave-after-wave/ and https://www.gamesradar.com/gears-of-war-4s-new-horde-mode-is-a-deep-but-giddy-world-of-tactical-base-building-where-every-single-person-matters/
- Half-Life 2 physical gameplay integration, gravity-gun object combat, live-grenade return, designer/physics interface, and safe training spaces: https://cdn.akamai.steamstatic.com/apps/valve/2006/GDC2006_PhysicalGameplayInHL2.pdf and https://www.gamespot.com/articles/by-design-half-life-2-orange-box/1100-6180884/
- Deus Ex immersive-sim multi-path/multi-solution design, routes/obstacles/methods, method investment, and playstyle cost/benefit: https://www.gamedeveloper.com/design/postmortem-ion-storm-s-i-deus-ex-i- and https://www.pentadact.com/2015-11-08-what-works-and-why-multiple-routes-in-deus-ex/
- Crysis nanosuit armor/speed/strength/cloak tradeoffs, energy costs, cloak degeneracy warnings, and later active-armor redesign: https://strategywiki.org/wiki/Crysis/Nanosuit and https://www.pentadact.com/2008-05-27-crysis-suit-modes-revisited/
- Shadowrun 2007 magic/tech hybrids, glider/teleport movement, resurrect dependency, Tree of Life area healing/blocking, essence/technology tradeoffs, and cheat-like wallhack design: https://hardcoregaming101.net/shadowrun-2007/ and http://pc.gamespy.com/pc/shadowrun/792141p2.html
- F.E.A.R. squad AI, goal-oriented action planning, navmesh spatial reasoning, squad maneuver coordination, and the rule that unseen AI does not matter unless vocalized: https://www.gamespot.com/articles/fear-designer-diary-2-a-study-of-smart-ai-part-ii/1100-6134022/ and http://www.gameaipro.com/GameAIPro2/GameAIPro2_Chapter02_Combat_Dialogue_in_FEAR_The_Illusion_of_Communication.pdf
- Squad/Hell Let Loose logistics, forward spawn structures, squad-leader information duty, commander dependence, suppression feel, and the running-simulator failure mode: https://www.positioniseverything.net/how-squads-logistics-teamwork-and-ticket-system-work-for-new-players/ and https://steamcommunity.com/app/686810/discussions/0/562535204979348964/
- Insurgency Sandstorm objective-triggered respawns, counterattacks, commander/observer fire-support dependency, hardcore teamwork, and clutch reinforcement moments: https://www.youtube.com/watch?v=1nlqH5zReDA and https://www.pcgamesn.com/insurgency-sandstorm-co-op and https://insurgency.fandom.com/wiki/Fire_Support
- Tremulous asymmetric humans/aliens, base structures, staged unlocks, builder rewards, personal evolution/credit economies, and balance difficulty: https://tremulous.net/ and https://en.wikipedia.org/wiki/Tremulous and https://dl.unvanquished.net/docs/20060317-000.tremulous-manual.pdf
- Nuclear Dawn FPS/RTS separation, soldier-captured resource points, commander-built infrastructure, power relays, and commander-practice failure: https://www.indiedb.com/games/nuclear-dawn/news/dev-diaries-on-post-cataclysmic-economies and https://www.pcgamer.com/nuclear-dawn-review/
- Splatoon ink as weapon/terrain/movement/scoring information, valid nonlethal contribution, squid speed/camouflage, and process versus result territory: https://www.gamedeveloper.com/design/the-essence-of-i-splatoon-i-and-what-it-gets-right and http://scottfinegamedesign.com/design-blog/2015/8/30/splatoon-part-1-making-a-shooter-for-a-younger-generation and https://content-eater.com/en/articles/kaigi-splatoon-space
- MechWarrior torso twist, heat capacity/dissipation, shutdown override risk, component damage, and Hawken's faster heat/dodge/brawling adaptation: https://mwomercs.com/news/2012/03/155-dev-blog-5-mech-warfare-part-i and https://mwo.nav-alpha.com/wiki/heat and https://venturebeat.com/games/hawkens-open-beta-shows-a-thoughtfully-designed-mech-combat-game-preview/
- Shadowrun-like cheat mechanics aside, Shattered Horizon/Boundary zero-gravity controls, surface walking versus flight, recoil impulse, orientation problems, and map-design loss of control: https://arstechnica.com/gaming/2009/12/no-gravity-one-gun-no-problem-shattered-horizon-interview/ and https://www.sknr.net/2019/07/30/100791/
- PUBG circle pressure as urgency, random unfairness as tension, and Warzone Gulag self-earned redeploy as a mitigation for single-life passivity: https://www.pcgamer.com/pubg-review/ and https://www.gamespot.com/articles/call-of-duty-warzone-dev-opens-up-on-the-origins-a/1100-6476939/
- Hyper Scape fusion/hacks/crown alternate win/echo revive ideas and its failure lessons: too hard for new players, weak onboarding, unforgiving core mode, no tactics/objectives, arena combat mismatched with slow BR respawn: https://www.pcgamer.com/ubisoft-admits-hyper-scape-is-too-hard-and-kind-of-boring-promises-big-changes/ and https://www.gamepur.com/features/hyper-scape-needs-to-stop-being-a-battle-royale-before-its-too-late
- Rust/DayZ persistence, ownership plus loss as story fuel, wipe cadence, offline vulnerability, and why that is a different game genre: https://www.polygon.com/2013/3/28/4155988/authenticity-vs-reality-designing-dayz/ and https://www.gamespot.com/articles/worlds-apart-how-dayz-and-rust-fill-different-roles-in-the-survival-genre/1100-6417178/
- Borderlands procedural loot identity, manufacturer language, readable rarity, persistent co-op characters, instanced loot, and level normalization as barrier removal: https://www.gamedeveloper.com/game-platforms/analysis-i-borderlands-i-the-anatomy-of-a-gun and https://mcvuk.com/development-news/opening-pandoras-box-how-gearbox-evolved-the-borderlands-franchise/
- Battlefront II Galactic Assault phases and battle points earned through objective/team play, reset each match, then spent on temporary reinforcements/heroes/vehicles: https://battlefront.fandom.com/wiki/Galactic_Assault and https://battlefront.fandom.com/wiki/Battle_Points
- Garry's Mod TTT information roles, traitor information leakage, detective focus, map anti-patterns, Prop Hunt object identity, and social custom-mode lessons: https://gmod.facepunch.com/news/gmod-stories--trouble-in-terro and https://7cr.co/blog/2022/07/27/leveldesign.html and https://www.killscreen.com/hide-and-seek/
- Battleborn/Gigantic MOBA-shooter hybrids, minion lanes, guardian rampage/wound windows, comeback design, mercy ending, and genre-positioning failures: https://www.gamedeveloper.com/design/how-i-battleborn-i-blends-moba-design-into-the-multiplayer-shooter and https://www.pcgamer.com/the-sacrifice-gigantics-team-made-to-save-it-from-development-hell/ and https://claytribune.com/gigantic-review-riding-giants-is-fun-but-matches-fly-by-too-fast/
- LawBreakers/Quake Champions ability-era arena lessons: preserve the core movement DNA, abilities must be additive rather than match-deciding, onboarding/floor matters, and market positioning can kill even solid mechanics: https://www.polygon.com/2016/8/5/12387546/quake-champions-balance-gameplay-beta/ and https://www.vice.com/en/article/does-cliff-bleszinski-understand-why-lawbreakers-bombed/

## Executive answer

The third wave adds one new conclusion: **Anabatic is already much closer to squad-command, territory, replay-validation, and objective-mode infrastructure than the earlier menus implied.** The opportunity is not to import those systems wholesale. It is to expose, finish, and compose them.

The strongest new imports are:

1. **Validated movement-run layer.** Warsow, defrag, and Momentum Mod validate exactly what Anabatic's ski identity needs: checkpoints, splits, practice positions, automatic recordings, replay ghosts, and verified leaderboards. Anabatic already has the demo/leaderboard substrate. This is a completion target, not a speculative mode.
2. **Objective rotation as a mode module.** Killzone Warzone proves rotating objectives can keep one battlefield continuously fresh without fragmenting the player base into separate queues. Anabatic's `ModeModule` seam is built for this. The first version should rotate simple objective types, not invent five full games.
3. **Expose bot command intent.** F.E.A.R.'s lesson is that coordination invisible to the player may as well not exist. Anabatic already assigns chase/return/escort/push/siege responders. The missing content is readable presentation: squad barks, map pings, formation cues, and post-action explanations tied to real assignments.
4. **Sport ball is a high-value standalone pilot.** Bombing Run and Grifball show that a simple ball can create passing, escort, interception, and goal-defense play distinct from CTF. This is not trivial because the existing `ballSim` is a hostile creature, but the mode itself fits movement, clips, bots, and low population unusually well.
5. **Breach gates make PvPvE legible.** Monday Night Combat's key trick is not lanes. It is the rule that only bots breach the shield, turning ambient pressure into a readable objective gate. Anabatic can use creatures or escorted drones as objective keys without importing MOBA lanes, gold, or stat leveling.
6. **Heist phases are a better contract shell than static missions.** Payday shows objectives can branch when stealth fails or timing changes. GTFO shows preparation and scarce distributed tools force real cooperation. These ideas should deepen the second-wave mission-contract pack rather than create a separate heist game.
7. **Director modifiers should be visible.** Back 4 Blood's corruption cards are important because they expose pressure before it arrives. Anabatic's adaptive director should broadcast mutations and pressure modifiers as readable cards/notice lines, not silently tune spawns.
8. **Objective-linked reinforcement is better than plain respawn timers in co-op.** Insurgency's objective capture respawning creates clutch comeback moments. This can strengthen wave defense, staged assault, and contract extraction without copying military lethality.
9. **Temporary power should be objective-earned and match-local.** Battlefront battle points, MNC juice, and care-package deliveries all point the same way. Reward objective/team play with one-life or time-limited power. Never convert raw kills into permanent lethality.
10. **Physics objects deserve a lab, not a core weapon yet.** Half-Life 2 proves physics manipulation creates systemic play. Anabatic already has deterministic pickup motion and explosive impulse culture, but general object grabbing is a new authority and replication surface. Start in contracts/mutators.

Strong anti-imports from this wave:

- full MOBA lanes, gold, item shops, stat leveling, or hero rosters,
- persistent survival bases, offline raiding, permadeath gear loss, and wipe economies as the core game,
- battle-royale loot stripping and storm-circle core play,
- full zero-gravity free flight as a core movement layer,
- tactical-shooter high lethality, suppression blur, long logistics running, or commander-dependent play,
- full RTS commander separation in a low-population browser game,
- procedural weapon stat loot and permanent character power,
- champion-specific movement/health asymmetry that breaks the shared ski/projectile baseline,
- social deduction as a core competitive mode,
- destructible voxel environments,
- stunt invulnerability in PvP.

## Family findings

### 1. Xonotic, Warsow, Reflex, Diabotical - movement communities build mastery tooling

**What they prove.** Arena shooters did not survive on combat alone. Their communities built race modes, practice positions, checkpoint splits, demo recording, replay ghosts, movement courses, and leaderboards. Xonotic's blaster is a movement tool as much as a weapon; Warsow's dash/walljump system is contextual but deliberately taught through race/freestyle; Momentum Mod treats validated replays as the core social object.

**Current overlap.** Anabatic's skiing, projectile inheritance, hook/pads/bounce/blink/warp, demo recording, cool-shot extraction, and leaderboard verification are stronger raw ingredients than most arena shooters have. The missing piece is a movement-specific ruleset that turns those ingredients into practice and competition.

**Import candidates.**

- **S - race/checkpoint mode.** Start/finish triggers, checkpoint splits, personal-best delta, invalid prejump rules, automatic respawn at start, and per-map leaderboards.
- **S - practice positions.** Save a spot, return instantly, fly/noclip only in practice mode, and mark practice runs unranked. This is cheap and directly reduces movement frustration.
- **S - validated replay submission.** Extend the leaderboard pilot with run duration, checkpoint times, movement modifiers, map/version identity, and replay hash. The existing server-token/challenge design is the right base.
- **A - replay ghost racing.** Once replay playback is trustworthy, spawn a noninteractive ghost for personal best and top runs. This overlaps the first report's route ghosts; the third-wave refinement is verification plus instant access.
- **A - movement course authoring.** Small authored courses inside existing maps or lab maps. Do not wait for a full map editor.
- **B - contextual wall/dash verbs.** Warsow's single special key is elegant, but Anabatic already has ski/jet/hook and multiple Q skills. More universal movement verbs raise friction.
- **B - projectile-assisted climb.** Xonotic laser wall-climbing is culturally close to skiing and disk jumping. Test as a route trick only if it does not bypass terrain costlessly.
- **C - hitscan laser movement weapon as a required default.** Anabatic's blaster/knockback ecosystem should stay projectile-readable.

**Warning.** The point is not copying bunnyhop. It is lowering the distance between trying a route, measuring it, proving it, and watching someone better do it.

### 2. Bombing Run and Grifball - ball sports are not CTF with a ball

**What they prove.** Bombing Run makes the carrier vulnerable and useful: disarmed, conspicuous, healing, able to pass, and scoring more for physically entering the goal than throwing through it. Grifball compresses the same idea into a tiny arena with carrier overshield, forward-movement bonus, passing, fast respawns, and a readable rock-paper-scissors melee triangle.

**Current overlap.** CTF already has carriers, drops, returns, escort logic, and bot commander tasks. The hostile `ballSim` is not reusable as a sport object except as proof that deterministic non-player entity replication exists.

**Import candidates.**

- **A - neutral sport ball mode.** Center ball, carrier forced into ball-launcher rules, pass/throw, dropped ball timer, round reset after score, small arena.
- **A - carrier tradeoff.** Carrier cannot fire normal weapons but gains one compensating advantage. Choose one: speed bonus, shield, health regen, or improved hook/jet efficiency. Do not stack them all.
- **A - pass as a first-class action.** Lock-on or soft-target passing creates cooperation even without voice. Passing to space should be legal; passing to a teammate should be more reliable.
- **A - movement scoring distinction.** Carrying through the goal is worth more than throwing through it. This preserves route bravery instead of degenerating into long-range shots.
- **B - tiny Grifball arena mutator.** Fast respawn, low health, short rounds, melee-forward. Useful as a party mode and bot stress test.
- **B - ball interception medals.** Intercepted pass, goal save, carrier stop, Alley-oop, long pass, rebound score. These feed Style Evidence.
- **C - full contact sport as the core competitive mode.** It should be a mode module/rotation member, not a replacement for CTF.

**Why it matters.** This is one of the few genuinely new objective verbs that fits skiing: routes, interception angles, carrier escort, passing anticipation, and goal-line chaos all benefit from speed and projectile readability.

### 3. Monday Night Combat, Battleborn, Gigantic - the useful MOBA piece is the objective gate

**What they prove.** Monday Night Combat made endless cheap bots meaningful because only they could breach the Moneyball shield. Players were escorts, blockers, assassins, and cleanup, not lane farmers. Gigantic made guardian rampages and wound windows into comeback-friendly objective beats. Battleborn shows the opposite danger: simplified lanes, passive gold, turret buying, and character leveling can feel like a lesser MOBA rather than a better shooter.

**Current overlap.** Anabatic already has creatures, deployables, generators, base assets, bot armies, objective modules, and push/flood commander tasks. It does not need minion lanes to have escort pressure.

**Import candidates.**

- **S - breach-key creatures/drones.** Some objective shields or gates can only be cracked by an escorted non-player unit. Players protect, block, redirect, heal, or destroy the key.
- **A - wound window.** After a breach, expose the generator/core/moneyball for a bounded window. Defense can repel and restore shield, but damage already dealt persists.
- **A - visible lane pressure without lanes.** Escorted units should announce their route and state. The fight is over escort geometry, not last-hitting.
- **A - comeback-conscious match end.** Gigantic's short mercy/comeback logic is useful: if the outcome is decided, end quickly; if defense stabilizes, allow a real reversal.
- **B - juice-like temporary overdrive.** Earned through objective support, visible to everyone, match-local, and time-limited. Better as a rare public pickup than personal ultimate.
- **C - lanes as the main mode.** Symmetric lanes read flat and push Anabatic toward MOBA comparisons it cannot win.
- **C - per-match stat leveling.** It creates snowballing and blame without improving movement or projectile decisions.

**Warning.** Battleborn failed partly because every system was half as deep as its source genre. Import the gate and the beat structure, not the spreadsheet.

### 4. Killzone Warzone - rotating objectives without queue fragmentation

**What it proves.** Warzone rotates several mission types inside one continuous match: body count, assassination, search and retrieve, capture and hold, search and destroy. Teams win missions for match points. The map and player positions persist through transitions, so the round feels like a continuing battle rather than separate lobbies.

**Current overlap.** `ModeModule` already exists precisely for extra mode sims, objectives, structures, wire state, and telemetry. Conquest already owns a lattice and node-linked spawns. Bot objective consultation is already in the seam.

**Import candidates.**

- **S - objective rotation scheduler.** One module owns phase list, phase timer, win condition, transition notice, score contribution, and cleanup. Start with objectives already expressible through flags, nodes, deployables, kills, or carryables.
- **S - mission-point scoring.** A mission win is one match point; first to N wins. This gives comebacks and makes mission transitions meaningful.
- **A - asymmetric repeats.** Search-and-destroy style phases can swap attack/defense sides, but the same mission type should not repeat back-to-back.
- **A - carry-over battlefield state.** Some deployables and node states can persist across phases if legible; players should feel continuity, not a hard reset every time.
- **A - phase-specific bot objective provider.** Bots should receive the active objective through the same `ModeModule.objectiveFor` seam. No parallel bot logic.
- **B - tactical spawn points.** Killzone's spawn grenades overlap forward spawn beacons and Conquest node-linked spawns. Complete one spawn-projection system before adding another.
- **C - five bespoke modes at once.** Rotate two or three simple objectives first. Complexity belongs in sequencing, not simultaneous invention.

**Why this is top-tier.** Browser games need population cohesion. Rotating objectives create variety inside one room instead of splitting players across playlists.

### 5. Brink - objective clarity and map-shaped movement are the warnings

**What it proves.** Brink had class objectives, body-type movement, SMART traversal, and an objective wheel, yet players still did not know what to do. The missing map/system read mattered more than the clever selector. SMART also suffered because levels were not shaped around the movement promise.

**Current overlap.** Anabatic already has VGS, map blips, sensors, objective-aware bots, and a tactical-map candidate in the first report. It also has plenty of vertical terrain, so it avoids Brink's flat-map movement mismatch.

**Import candidates.**

- **S - objective state on the tactical map.** Who owns it, what phase it is in, what action is needed, which class/pack/weapon can affect it, and where the next fight is likely.
- **A - objective queue as a list, not a wheel.** Browser players need a legible priority list with distance, state, and reward. Radial selectors are not inherently clearer.
- **A - role-independent contribution.** If the correct specialist is absent, another player should be able to perform a slower or riskier version. Brink's hard class gates created waiting.
- **C - context-sensitive one-key-does-everything.** It hides cause and effect, especially in a game where deterministic movement/input clarity matters.
- **C - more traversal verbs without terrain authored for them.** Movement features must change route choice, not just animation variety.

**Warning.** Brink is not a source of features so much as a checklist of how good features fail when information and level shape do not support them.

### 6. Severed Steel - stunt armor is single-player math, weapon stealing is a mutator

**What it proves.** Severed Steel makes enemy fire miss during stunts, turning movement into defense. The no-reload one-armed constraint forces weapon stealing, throwing, and improvisation. Those systems work because the game is single-player and can lie in the player's favor.

**Current overlap.** Anabatic already rewards airborne movement, speed, projectile evasion, and close-range improvisation. It has weapon drops/pickups in places but no forced no-reload loop.

**Import candidates.**

- **B - stunt-defense PvE modifier.** In solo/co-op contracts, enemies have degraded accuracy while the player chains ski/jet/hook/pad states. This is legible because AI pressure can be tuned around it.
- **B - no-reload weapon-steal mutator.** Weapons have fixed magazines, discarding/throwing is encouraged, and enemy drops matter. This could be a high-intensity arena mutator.
- **A - movement-chain feedback.** Detect and label continuous movement chains for medals/replay. Do not grant invulnerability; grant recognition.
- **C - projectile auto-miss in PvP.** Hidden hit denial destroys trust in server adjudication and makes projectile readability feel fake.
- **C - destructible voxels.** Massive replication, collision, memory, and visual cost for little Tribes-like gain.

### 7. Payday 2 - dynamic heist phases are contract content

**What it proves.** Payday's strongest heists are not static objective lists. If stealth fails at different points, the loud plan branches differently. Assault pressure has phases: anticipation, build, sustain, fade, regroup. Recon and reinforce behaviors fill the spaces between assaults. Objectives are chunked into short subgoals that can be read and assigned.

**Current overlap.** The second-wave report already recommended mission contracts and adaptive director intensity. Payday supplies the branching structure those contracts need.

**Import candidates.**

- **S - branch-on-failure contracts.** If stealth/quiet/progress is lost before a key milestone, replace the objective path rather than merely spawning more enemies.
- **S - assault phases.** Director pressure should have explicit anticipation/build/sustain/fade/regroup states. Players can use fade windows to move, repair, resupply, or extract.
- **A - objective chunking.** Break missions into 1-3 minute subgoals, each with a readable tool or movement requirement. This suits browser session length and drop-in play.
- **A - loud/quiet hybrid scoring.** Reward quiet completion with time/resource efficiency, not exclusive access. Failure should create a different interesting mission, not a fail screen.
- **B - civilian/hostage analogues.** Not literally civilians; use creatures, fragile cargo, or power nodes that enemies try to disrupt and players try to protect.
- **C - full stealth detection simulation.** Anabatic's AI senses are built for combat/objective pressure, not a systemic stealth sandbox.

### 8. GTFO - scarcity and preparation force cooperation, but opacity is dangerous

**What it proves.** GTFO deprives players of ammo, health, information, and independent power. One player carries the tracker, another foam, another mines, another sentry. Alarm doors force preparation. The point is not difficulty; it is interdependence.

**Current overlap.** Anabatic already has deployable support roles, limited energy, station healing, sensors/motion/jammer information tools, and co-op creatures. It does not yet have mission-scale resource scarcity or preparation phases.

**Import candidates.**

- **A - mission tool budget.** In contracts, each player/bot can bring or carry limited mission tools: foam-like barrier, sensor probe, ammo cache, repair kit, decoy, extraction beacon.
- **A - preparation windows.** Before an alarm/defense event, players get a short window to close routes, place deployables, choose fields of fire, and call positions.
- **A - distributed information.** One deployable or tool sees motion, one sees health, one marks the objective. The tactical map then shares discovered information rather than giving perfect omniscience.
- **B - no-reward killing pressure.** In some contracts, kills cost resources and only objective progress pays. This makes avoidance and route choice meaningful.
- **B - synchronized interaction.** Multi-position terminals or simultaneous breach points can force bots/players to commit together.
- **C - opaque objectives in casual browser rooms.** GTFO can demand coordinated voice; Anabatic cannot assume it. Information scarcity should create conversation, not confusion.
- **C - extreme punishment as identity.** Browser drop-in play needs recoverable failure.

### 9. Vermintide/Darktide - hordes need behavior ranges, not just counts

**What it proves.** Fatshark designs horde enemies as mass-first bodies: numerous, varied, fun to kill, and able to vault/overwhelm like a wave. Ranged enemies change behavior by combat range so close-range fights become hybrid melee rather than shooting galleries. Multiplayer melee feel is expensive; enemies need clear silhouettes and slots.

**Current overlap.** Anabatic has species instancing and many creature behaviors, plus a wave director. The hopper/turretter/monster-pack work already shows concern for body readability and deployable/creature parity.

**Import candidates.**

- **S - combat-range behavior switches.** Ranged creatures should switch to melee, flee, deploy, or charge at close range. This creates hybrid fights instead of static shooting.
- **S - horde composition layers.** Define chaff, runner, elite, shielded, disruptor, and anchor roles even if species art stays shared. Composition matters more than count.
- **A - slot-system pressure.** Melee attackers should spread and commit in readable slots rather than stacking inside one another. The wave can still feel dense without unfair simultaneous hits.
- **A - traversal competence.** Horde enemies need vault/climb/slope behaviors that make terrain feel contested, not just navigated around.
- **B - melee hybrid depth.** Anabatic is projectile-first. Melee can be a finisher/utility, not a second full combat system.
- **C - hidden slow motion or hit-stop tricks in multiplayer.** They break shared time and can invalidate fairness.

### 10. Back 4 Blood - director transparency is the card system's real lesson

**What it proves.** Corruption cards tell players what the director is about to throw at them. Player cards let a squad choose how to answer. This creates a visible adversarial conversation instead of invisible randomness.

**Current overlap.** The second wave already recommended adaptive director intensity. Back 4 Blood supplies the presentation and player-agency layer.

**Import candidates.**

- **S - corruption notices.** Before a pressure phase, broadcast a concise modifier: fast swarm, armored elite, low visibility, no energy regen, creature frenzy, artillery escort, extraction surge.
- **A - one-of-three squad answers.** In PvE contracts, offer temporary counter-modifiers: extra barrier kit, faster repair, creature lure, limited ammo cache, movement stamina boost. Match-local only.
- **A - director telemetry in debrief.** Show what the director reacted to. This builds trust and helps players learn.
- **B - deck-building visual language.** Cards/icons are readable, but Anabatic does not need literal deckbuilding; a draft panel is enough.
- **C - account-grinded card power.** Permanent stat cards reproduce exactly the power-trap constraint.

### 11. World War Z and Gears Horde - swarm spectacle plus movable fortification economy

**What they prove.** World War Z treats the swarm as one organism that can peel individuals off for interaction. Gears Horde 3.0 makes the base movable: carry the Fabricator, choose a defensive position, ferry power, place fortifications, repair between waves. Gears also warns that if one optimal placement dominates, the system collapses into turret-in-spawn monotony.

**Current overlap.** Anabatic's deployables already have costs, caps, TTL, health, and terrain placement. The wave director already spawns creatures. What is missing is a mode-level fortification economy and spectacle-oriented swarm composition.

**Import candidates.**

- **A - movable forward fabricator.** A slow carryable/escortable unit mints or repairs fortifications at its location. This turns base placement into a tactical decision.
- **A - carry friction for resources.** Power/ammo/scrap should sometimes be physically carried back, creating escort and route decisions. This overlaps forward logistics from earlier reports.
- **S - build/repair rhythm.** Between assault phases, players decide what to repair, move, abandon, or overcommit to. Do not allow infinite free repair.
- **A - anti-solved-base rule.** Turrets/fortifications should be vulnerable, capped by coverage, or inefficient when stacked. Prevent one solved placement from ending emergence.
- **A - swarm aggregate visuals.** Large creature groups should move as a coherent flow and peel into individuals near players. This is a rendering/behavior presentation trick, not 500 fully independent expensive AI bodies.
- **B - pyramid/breach spectacle.** Rare scripted or emergent creature pileups at walls/objectives can be memorable if cheaply instanced and short-lived.
- **C - hundreds of fully simulated enemies.** Server authority cost and browser render cost dominate the benefit.

### 12. Half-Life 2 and Deus Ex - systemic interaction needs routes, methods, and training

**What they prove.** Half-Life 2's gravity gun worked because physics objects interacted with combat, cover, puzzles, grenades, and training spaces. Deus Ex works because routes, obstacles, and methods differ; players choose what methods to invest in and discover developer-unanticipated solutions.

**Current overlap.** Anabatic has deterministic physics-ish projectiles, knockback, pickups, terrain, deployables, water spheres, tether, and route-centric skiing. It does not have general manipulable physics props or multi-method infiltration objectives.

**Import candidates.**

- **A - physics-object lab.** A small set of replicated props: explosive canister, shield slab, heavy core, bounce pad fragment, movable cargo. Test grab/throw/shove as a contract tool before any core weapon.
- **S - safe training space.** New verbs need low-pressure playground/tutorial spaces. Half-Life 2 learned that players do not experiment under threat.
- **A - route/obstacle/method contract design.** Each contract objective should have at least two meaningful methods: breach versus stealthy disable, carry versus escort, repair versus bypass, combat versus route theft.
- **A - environmental object kills.** Explosive/impact objects can feed environmental kill attribution and highlight clips even before full manipulation exists.
- **B - hacking analogues.** Sensor jamming, generator overload, turret reprogramming, shield weakening. Keep them objective interactions, not a minigame layer.
- **C - immersive-sim sprawl.** Anabatic should not become a systemic RPG. Use multi-method design inside bounded contracts.
- **C - physics fidelity as a selling point.** Gameplay integration matters more than simulation quality.

### 13. Crysis and Shadowrun - unified energy tradeoffs, not random powers

**What they prove.** Crysis's nanosuit is compelling because armor, speed, strength, and cloak compete for one energy economy. Its failure modes are also clear: cloak can become slow cowardice, speed can drain too fast to use, and default armor can discourage switching. Shadowrun turns cheat-like powers (teleport, glider, enhanced vision, resurrect, Tree of Life) into combat verbs constrained by essence and money.

**Current overlap.** Anabatic already prices cloak by movement, reveals firing, uses energy for shield/medkit/cloak, and has universal Q skills rather than champion powers. That is a strong foundation.

**Import candidates.**

- **S - explicit energy stance framing.** Make energy costs legible as tradeoffs: move fast, stay hidden, absorb damage, heal, or power equipment. Players should understand what they gave up.
- **A - visibility-proportional cloak cost.** Crysis's critique suggests cloak should cost more when actively observed or moving through threat, less when truly hidden. This must remain server-legible.
- **A - resurrect with dependency.** A support revive can resurrect a teammate only while the caster/channel remains alive or the deployed anchor survives. This creates a visible counterplay target.
- **B - Tree-of-Life analog.** A deployable healing/cover growth/field that heals anyone near it, including enemies if they control it. Neutral benefit objects create fights.
- **B - cheat-as-mechanic pickups.** Short-lived enhanced vision, wallhack-like motion reveal, teleport, glider, or anti-cloak pulses as timed arena equipment. Never permanent loadout powers.
- **C - buy-menu powers every round.** Round economy clashes with fast drop-in matches and overlaps the rejected CS-style economy.
- **C - unlimited invisibility.** Already avoided by energy/motion/fire reveal; do not regress it.

### 14. F.E.A.R. - bot intelligence must be audible and visible

**What it proves.** F.E.A.R.'s GOAP mattered because squads vocalized intentions and coordinated visible maneuvers. "If the AI did not say it, it did not happen." The dialogue is not decoration; it is gameplay telemetry.

**Current overlap.** Anabatic already has richer systemic bot behavior than F.E.A.R. in places: roles, utility goals, commander assignment, VGS interpretation, chatter personalities, escort leading, push floods, siege pairs, and route memory. Much of that is invisible to players except through outcomes.

**Import candidates.**

- **S - intent-linked barks.** When TeamCommand assigns a job, the assignee calls it: "I have escort," "two chasing thief," "breaching generator," "flooding push." Do not use generic barks for structural events.
- **S - visible squad markers.** Temporary map/HUD markers for bot-accepted jobs, especially when a human issued a VGS call. Show who responded.
- **A - maneuver narration.** Suppression, flank, breach, retreat, revive/resupply, and escort crossing should have distinct lines and positional audio.
- **A - post-fight explanation.** Kill feed or debrief can say what mattered: escort pair arrived, siege pair cracked generator, push flood captured node. This teaches the system.
- **B - enemy squad coordination.** PvE creatures do not need language, but elite bots or enemy squads in contracts should use the same readable coordination cues.
- **C - overtalkative bots.** Chatter becomes noise if every utility decision is voiced. Only structural assignments and reversals deserve speech.

### 15. Squad, Hell Let Loose, Insurgency - coordination structures, not military lethality

**What they prove.** Squad/Hell Let Loose build team play through forward spawn logistics, supplies, leaders, and commander dependencies. They also warn against running-simulator downtime and commander quality deciding whether most players see combat. Insurgency's objective-triggered respawns create dramatic reinforcement moments and make the last survivor's objective play matter.

**Current overlap.** Anabatic already solves much of the scale problem differently: high-speed skiing compresses maps, bots fill roles, conquest projects spawns through owned nodes, and beacons/deployables create forward presence. It should not import military pacing wholesale.

**Import candidates.**

- **S - reinforcement waves tied to objectives.** In co-op assault/defense, dead players return when the team captures, repairs, or survives a phase. This creates clutch cavalry moments.
- **A - paired support actions.** Commander/observer style dependency can inspire two-player interactions: one marks, another deploys/calls; one carries power, another fabricates; one protects, another channels.
- **A - forward spawn logistics.** Conquest already does node-linked spawns. The useful import is physical vulnerability and placement choice, not trucks driving supplies for minutes.
- **B - suppression as information.** Near misses can produce audio/visual pressure without blur/aim punishment. It should signal danger direction and volume, not remove control.
- **C - high lethality.** One-shot unknown-angle deaths fight Anabatic's projectile readability and movement mastery.
- **C - commander-required fun.** A bad or absent commander cannot be allowed to sink a browser room.
- **C - logistics busywork.** If a system is mostly driving/running instead of decision-making, it is anti-fit.

### 16. Tremulous and Nuclear Dawn - asymmetry and commander infrastructure are expensive

**What they prove.** Tremulous shows asymmetric teams can create fundamentally different play: humans buy equipment, aliens evolve, builders matter, stages unlock over time, and destroying spawn/power structures ends games. It also warns that asymmetric balance across player counts and maps is nearly impossible. Nuclear Dawn shows FPS/RTS separation can work, but commanders need practice and ground players need agency; bad commander experience poisons the room.

**Current overlap.** Anabatic already has symmetric team structure, deployable construction, generators/power assets, staged creature pressure, and bot command. It does not need full asymmetry to gain escalation.

**Import candidates.**

- **A - match-stage escalation.** At visible team or objective thresholds, unlock stronger deployables/creatures/support options for the room. This is Tremulous's stage arc without species asymmetry.
- **B - asymmetric mutator.** One side uses agile melee creatures, the other uses projectile humans. Best as bots/PvE or a limited room mode because balance cost is high.
- **B - power-network targets.** Relay/power nodes that enable forward structures create raid targets. Conquest lattice and generators already point this way.
- **C - full-time RTS commander.** Population, onboarding, and browser context all argue against it. TeamCommand can remain invisible automation plus player-callable support.
- **C - full asymmetry as core.** Anabatic's movement/weapon equality is a competitive asset.

### 17. Splatoon - territory can reward process, not only final ownership

**What it proves.** Splatoon makes painting useful even if overwritten: the path helped movement and map control at the time. Nonlethal contribution is valid because painting itself moves the score and enables allies. Squid movement through friendly ink ties traversal, stealth, and territory together.

**Current overlap.** Conquest already makes territory score and spawn projection explicit. Anabatic does not have floor-covering or moment-to-moment territorial assistance. It does have influence/heat systems for bots, but those are not player-visible scoring.

**Import candidates.**

- **A - process credit for territory.** Reward useful presence/control actions even if later overwritten: escorting build progress, denying raze, opening a route, protecting a node during a push.
- **B - movement-buff surfaces.** Temporary team-colored trails/zones that improve ski friction or energy regen could create Splatoon-like pathmaking. This must not become free speed everywhere.
- **B - nonlethal scoreline.** Track control, repair, escort, sensor coverage, and route creation as visible match contribution.
- **C - literal paint simulation.** Mesh/decal coverage, replication, cleanup, and readability cost are high. The lesson is scoring/traversal coupling, not ink itself.
- **C - hiding positions merely because standing in friendly territory.** Cloak/motion rules already occupy that space carefully.

### 18. MechWarrior and Hawken - heat is a pacing budget, components are a different game

**What they prove.** Mech heat turns firepower into a capacity/dissipation decision. Shutdown override is a dramatic risk choice. Component damage and torso twist create positional depth but move the game toward vehicle simulation. Hawken simplifies mech play into faster dodge/heat/brawl combat and shows how heat can enforce burst rhythm.

**Current overlap.** Anabatic already has energy, weapon cooldowns, spinup, grounded-only deploy weapons, and reload rhythm. It does not need a second heat system unless heat is tied to a specific equipment or vehicle-like frame.

**Import candidates.**

- **B - heavy-frame heat mutator.** A temporary exosuit/vehicle/reinforcement uses heat capacity/dissipation instead of normal cooldowns. Match-local and rare.
- **A - overheat risk choice.** If heat exists, allow override at self-damage or mobility loss. The decision is more interesting than a simple lockout.
- **B - weapon-family heat identity.** A few heavy energy weapons can share a visible heat budget. Do not retrofit every weapon.
- **C - component damage.** Limb/system destruction is simulation depth that conflicts with readable fast infantry combat.
- **C - torso-twist control complexity.** Browser FPS accessibility argues strongly against it.

### 19. Shattered Horizon and Boundary - zero gravity is a control and level-design tax

**What they prove.** Zero gravity gives total freedom but breaks inherited shooter map rules. Orientation, cover, flow, and balance all become harder. Shattered Horizon mitigated this with fly-versus-surface-walk modes; Boundary leans into jetpack physics and recoil. Both are ambitious, but neither is evidence that Anabatic should leave gravity behind.

**Import candidates.**

- **B - low-gravity zones/mutators.** Bounded bubbles or moonside maps can create novelty without replacing the core movement model.
- **B - surface-anchor gameplay.** If zero/low gravity is ever tested, surfaces need anchor/walk states. Pure floating aim becomes vehicle combat.
- **C - full 360-degree core movement.** It destroys route clarity, terrain value, and drop-in comprehension.
- **C - recoil as primary propulsion.** It conflicts with deliberate projectile inheritance and anti-exploit weapon rules.

### 20. PUBG, Warzone, Hyper Scape - borrow endings and redemption, not battle royale

**What they prove.** PUBG's circle creates urgency by making real estate uncertain. Warzone's Gulag gives eliminated players a self-earned return and reduces passive fear. Hyper Scape had interesting ideas (crown alternate win, echoes, fusion, vertical mobility) but failed because onboarding, combat floor, mode forgiveness, and purpose were weak.

**Current overlap.** Anabatic already rejects battle-royale loot stripping. It has fast respawn, small sessions, bots, and overtime concepts. It does not need a circle.

**Import candidates.**

- **B - redemption duel side rule.** In elimination or contract modes, dead players can enter a quick mirrored duel or objective trial for one return. It must be fast, spectator-friendly, and unavailable in normal CTF respawn play.
- **A - alternate end condition.** Hyper Scape's crown idea is useful in abstract: end a match either by elimination/score or by completing a bold visible objective. Anabatic already favors objective completion over hiding.
- **A - final-phase compression.** Instead of a damage circle, compress play by opening core shields, revealing positions, spawning public extraction, or empowering the objective.
- **C - storm circle.** It contradicts terrain mastery and creates passive rotation rather than route bravery.
- **C - loot-from-scratch rounds.** Anabatic's readable kits are part of onboarding and fairness.

### 21. Rust, DayZ, Borderlands - persistence and loot create value by loss, which is not this game

**What they prove.** DayZ/Rust stories come from ownership plus possible loss over persistent time. Borderlands creates compulsive loot identity through manufacturers, rarity readability, and character persistence, then removes co-op friction with instanced loot and level normalization.

**Current overlap.** Anabatic's match-local fairness is a feature. Its replay/clip evidence is already a better story artifact than inventory ownership.

**Import candidates.**

- **A - weapon-manufacturer identity lesson.** Weapon families should have instantly readable behavior personalities. Not procedural stats, just strong visual/audio/mechanical authorship.
- **B - season/room narratives.** Post-match recaps and event timelines can produce player-driven stories without persistent loss.
- **B - co-op barrier removal.** If contracts ever scale difficulty, normalize enemies/loot per player or squad like Borderlands, but keep stats match-local.
- **C - permadeath gear loss.** Rejected in wave two and rejected again here.
- **C - persistent bases/offline raiding.** Architectural mismatch: server persistence, moderation, time investment, and browser session length all fight it.
- **C - procedural stat loot.** It destroys readability and creates veteran numerical power.

### 22. Battlefront - battle points are a better killstreak shape

**What it proves.** Battlefront II's battle points are match-local, earned by objective/team play as well as combat, then spent on temporary reinforcements, vehicles, or heroes. They reset every match. This is a healthier version of killstreak power because the reward is access and timing rather than permanent escalation.

**Current overlap.** Anabatic already has score events, match notices, public deliveries, deployables, vehicles only as a future possibility, and no permanent account power. It also has anti-killstreak reasoning from the second wave.

**Import candidates.**

- **A - objective-weighted battle points.** Track match-local points for captures, returns, repairs, escort, node control, saves, assists, and creature/objective damage.
- **A - temporary reinforcement menu.** Spend points on one-life or timed access: heavy armor window, vehicle/equipment drop, powerful deployable, support drone, or public event control.
- **A - price visibility and counters.** Everyone should know what was purchased and where it entered. Counterplay must exist.
- **B - hero moment without hero class.** A temporary power spike can be a suit/frame state using existing movement rules, not a separate hero with unique physics.
- **C - kill-only points.** That recreates snowballing and selfish play.
- **C - points carried across matches.** Match-local only.

### 23. Garry's Mod, TTT, Prop Hunt - social modes are party content, not core retention

**What they prove.** TTT is information design: traitors know more, innocents gather clues, detectives focus investigation, and good maps force movement while avoiding permanent congregation. Prop Hunt works because object identity, position memory, and chase panic are instantly legible.

**Current overlap.** Anabatic's fast movement, small rooms, bots, and browser party accessibility are compatible with light social modes. Its authoritative combat and visual identity systems are not designed for hidden-role trust play.

**Import candidates.**

- **B - Prop Hunt party mutator.** Small map, hiders become simple props/creatures, hunters lose health for false shots, periodic noise hints. Bots can fill hunter/hider roles only if deception is simplified.
- **B - information-leak objectives.** Social modes need corpses/clues/noise/objectives that force movement. Do not make standing still optimal.
- **C - TTT as core competitive content.** Hidden-role randomness conflicts with server-authoritative competitive clarity and bot fill.
- **C - social deduction with public matchmaking.** It depends heavily on voice, moderation, and repeated groups.

### 24. LawBreakers and Quake Champions - preserve the movement DNA before adding abilities

**What they prove.** Quake Champions worked best when abilities were additive and every champion still obeyed core Quake movement/weapon/pickup rules. LawBreakers had strong mechanics but a high floor, weak onboarding, confusing positioning, and a market comparison it could not escape. The lesson is not "never abilities"; it is that abilities cannot compensate for a core that is too hard to enter or too diluted to recognize.

**Current overlap.** Anabatic already has universal weapons plus universal Q skills. That is closer to additive abilities than hero classes. Its ski/projectile DNA is distinct and should remain non-negotiable.

**Import candidates.**

- **S - additive-ability rule.** Any new power must leave ski/jet/projectile inheritance intact and must not decide fights without aiming or movement.
- **S - onboarding floor check.** Every new mode needs a first-minute answer: what do I do, where do I go, how do I contribute, what just killed me.
- **A - ability vocabulary cap.** Keep the number of simultaneous combat-relevant verbs small. Use mode/mutator rotation instead of stacking everything.
- **C - hero/champion asymmetry.** Different base health, movement speed, hitboxes, or unique movement systems fracture the shared skill baseline.
- **C - feature-first marketing.** Modes must make the game more legible, not simply longer on a feature list.

## Anti-import list

Do not import these as core systems:

1. Full MOBA lanes, gold, item shops, last hitting, per-match stat leveling, or hero roster depth.
2. Persistent survival-world bases, offline raiding, permadeath gear loss, or wipe economies.
3. Battle-royale storm circle, loot stripping, or winner-only round structure.
4. Full zero-gravity movement as core play.
5. Tactical-shooter suppression blur, one-hit lethality, or long logistics downtime.
6. Full-time RTS commander dependence.
7. Procedural stat loot or permanent account power.
8. Champion-specific movement/health/hitbox asymmetry.
9. Social deduction as a primary competitive pillar.
10. Destructible voxel environments or full physical destruction.
11. PvP stunt invulnerability, hidden hit denial, or any rule that makes honest shots silently miss.
12. Freeform wallrunning/dash/bunnyhop stacking that makes skiing merely one movement option among many.
13. Complex elemental matrices, physics sandboxes, or object systems launched directly into core PvP without a bounded lab.

## Content packs

These packs combine third-wave findings with existing systems. Letters continue after the first two reports rather than replacing them.

### Pack T: Route Proof

- race/checkpoint mode,
- start/finish and checkpoint wire edges,
- personal-best split deltas,
- practice-position save/return,
- practice-runs-unranked flag,
- validated route leaderboard rows,
- replay-backed ghost playback.

Why it coheres: it turns Anabatic's strongest identity, movement mastery, into measurable progression without stat power.

### Pack U: Sport Ball

- neutral ball entity separate from hostile `ballSim`,
- carrier disarmament and one compensating advantage,
- pass/throw/drop/reset rules,
- goal volume and round reset,
- escort/interception/goal-save medals,
- small arena plus large-field variant.

Why it coheres: it creates a new objective language built from movement, passing, and interception rather than another deathmatch variant.

### Pack V: Warzone Rotation

- objective rotation scheduler as a `ModeModule`,
- mission-point scoring,
- two or three starting objective types,
- phase notices and debrief reasons,
- bot objective provider per phase,
- battlefield continuity where cheap.

Why it coheres: variety stays inside one room, which protects browser population cohesion.

### Pack W: Heist Contract

- stealth/quiet optional opening,
- branch-on-detection objective paths,
- anticipation/build/sustain/fade/regroup assault states,
- preparation windows,
- mission tool budget,
- objective-triggered reinforcement waves.

Why it coheres: it deepens Pack P Contract Raid rather than competing with it.

### Pack X: Horde Foundry

- movable fabricator/forward fortification anchor,
- repair/move/abandon decisions between assaults,
- corruption notices before pressure,
- combat-range enemy behavior switching,
- swarm aggregate presentation,
- anti-solved-base caps/vulnerabilities.

Why it coheres: it combines Gears fortification emergence, Darktide enemy design, Back 4 Blood transparency, and the existing wave director.

### Pack Y: Physics Lab

- small set of replicated manipulable props,
- grab/throw/shove contract tool,
- explosive/impact object kill attribution,
- safe training room,
- no core-PvP commitment,
- strict replication/collision budget.

Why it coheres: it tests systemic interaction upside without pretending Anabatic is a full immersive sim.

### Pack Z: Objective Arsenal

- match-local battle points,
- objective-weighted earning,
- temporary reinforcement/equipment choices,
- visible purchase and entry announcement,
- hard counters and expiration,
- no cross-match persistence.

Why it coheres: it creates exciting power timing without killstreak snowballing or account power.

## Recommended merged sequencing

Across all three shooter reports, the recommended order now becomes:

1. **Tactical map plus smart comms** - still the foundational information layer.
2. **Inventory station and base rules** - still required before deep base/economy/siege play.
3. **Director 2.0** - pressure intensity, peaks, valleys, and explicit phase states.
4. **Style Evidence** - semantic medals, clip titles, attribution, post-match awards.
5. **Route Proof** - now raised sharply because leaderboard/demo verification already exists.
6. **Overtime, announcer urgency, end-of-match presentation** - cheap competitive drama.
7. **Warzone Rotation skeleton** - a scheduler and two simple objectives, not five bespoke modes.
8. **Mission contract shell plus Heist Contract branching** - compose existing creatures/objectives into replayable PvE/PvPvE.
9. **Public events/attrition PvPvE** - builds on contracts and director intensity.
10. **Sport Ball pilot** - high-value new objective verb once the mode seam and event taxonomy exist.
11. **Horde Foundry** - when a real defense mode is prioritized.
12. **Warp beacon completion and one projectile combo** - finish existing verbs before adding more.
13. **Siege geometry** - after inventory/repair/power/base-mode clarity.
14. **Objective Arsenal battle points** - only after objective scoring/attribution is trustworthy.
15. **Physics Lab** - bounded experiment after contracts prove the need for manipulation.
16. **Seeded Run Lab** - solo/co-op replayability experiment.
17. **Element Lab** - one surface and one interaction only.
18. **Equipment pickups, forward logistics, vehicles, creator tools** - still later.

## Validation additions for third-wave imports

In addition to prior overlap, population, information, verb-budget, pacing, attribution, sound-legibility, scaling, no-stat-power, physics-cost, and terrain-respect checks:

1. **Proof check.** If the feature claims mastery, can the server or replay prove it? Route times, passes, objective saves, and squad assignments need evidence.
2. **Queue cohesion check.** Does the mode create variety inside one room, or does it split the population into another playlist?
3. **Visible-coordination check.** If bots or systems coordinate, can players see or hear the coordination? Otherwise it does not exist as far as experience is concerned.
4. **Gate-legibility check.** If a creature/bot/object is required to unlock an objective, is that rule visible before players waste effort?
5. **Failure-branch check.** When players fail stealth, defense, escort, or preparation, does the mission become a different good mission or merely a worse one?
6. **Power-expiry check.** Is temporary power visible, match-local, time/usage bounded, and counterable?
7. **Mode-ownership check.** Does the feature fit behind `ModeModule` seams with bot objectives and worldState replication, or is it secretly a Room fork?
8. **First-minute check.** Can a new player contribute within one minute without voice chat or a manual?
9. **Movement-core check.** Does the feature make skiing/routes more valuable, or does it merely add another way to bypass them?
10. **No-lying check.** Any accuracy/failure/invulnerability assistance in PvP is rejected. PvE assistance must be visible and explainable.

## Bottom line

The first pass said the best imports were coordination, overtime, route mastery, public PvPvE pressure, timed powerups, and completion of existing movement/projectile tech. The second pass said the largest multiplier was recognizing, pacing, framing, and naming interactions Anabatic already simulates. The third pass adds:

**Anabatic already owns more of the hard infrastructure than the feature wishlist assumed: validated demos, a leaderboard pilot, a pluggable mode seam, territory-linked spawns, bot command assignments, and player-to-bot objective calls. The next content wave should finish and expose these systems before importing new genres.**

The highest-value third-wave additions are therefore:

- prove movement mastery with route/checkpoint/replay leaderboards,
- rotate objectives inside one room instead of fragmenting modes,
- make bot command visible through intent-linked communication,
- pilot a true sport ball mode,
- use breach-key units and wound windows to make PvPvE objective gates legible,
- branch contracts on failure instead of merely adding waves,
- show director modifiers before pressure arrives,
- and keep all power temporary, objective-earned, and match-local.
