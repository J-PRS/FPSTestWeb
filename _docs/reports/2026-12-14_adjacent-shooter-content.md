# Adjacent-shooter future-content dig - Anabatic

**Date:** 2026-12-14  
**Status:** research menu, not an implementation plan  
**Companion to:** `_docs/reports/2026-12-14_tribes-future-content.md`

This report scans shooters outside the direct Tribes family for mechanics that could become useful Anabatic content. It is not a request to turn Anabatic into a collage of famous features. The question is narrower: which shipped shooter ideas strengthen movement-first projectile combat, browser accessibility, bots/creatures, objective play, and clip culture without exploding server cost or readability?

The direct Tribes report remains the infrastructure spine: inventory stations, tactical-map depth, sensor legibility, base-objective modes, and careful vehicle sequencing. This scan widens the menu around that spine. In particular, several adjacent-shooter ideas are already partially present here under different names, so the correct work is often completion or exposure rather than addition.

## Fit constraints

Every candidate is judged against the same constraints as the Tribes report:

1. **Movement multiplication.** It should create route, speed, positioning, or momentum decisions.
2. **Projectile readability.** Slow or visible projectiles are a feature. Hitscan twitch, autoaim, and instant deletion are not.
3. **Cold-start resilience.** It must work with one player, bots, or creatures. It cannot depend on a full organized lobby.
4. **Cheap authority.** The server must own outcomes without streaming continuous expensive state for every object.
5. **Drop-in comprehension.** A new browser player should understand the visible feedback without reading a manual.
6. **Clip generation.** It should produce moments worth auto-extracting, watching, or sharing.
7. **No power-grind trap.** Unlocks can shape a match or a room; they must not become permanent stat superiority.

Priorities:

- **S** - strong fit, high interaction multiplier, plausible near-term pilot.
- **A** - valuable but dependent on a system decision or another feature.
- **B** - useful later, narrow, or best as a room/mode variant.
- **C** - risky, redundant, high-cost, or mostly anti-fit.

## Sources and reference set

Internal truth checked while writing:

- `shared/weaponTable.ts` - 49 weapon rows already exist, including hook, remote railgun, rideable sticky payloads, concussion, EMP, satchel, and several siege weapons.
- `shared/perks.ts` - 21 perk rows already exist, including movement, energy, projectile-inheritance, chambered, recon, and blast-tradeoff identities.
- `client/src/entities/player/skills.ts` and `client/src/entities/player/skillBeacon.ts` - Q skills already include cloak, shield, medkit, sprint, bounce, blink, dash, slam, and a thrown momentum-preserving warp beacon.
- `shared/pickups.ts`, `server_bun/src/RoomPickups.ts`, and `server_bun/src/Room.ts` - heal, armor, regen, and double-damage powerups already exist as creature drops; authored timed powerup nodes are a different missing layer.
- `shared/deployItems.ts` - the deployable catalog already includes jump pads, barriers, tether, beacons, motion sensors, jammers, turrets, mines, healing pads, drones, hopper, and more.
- `server_bun/src/modeConquest.ts` - the existing lattice-conquest mode is already close in spirit to Unreal Tournament Onslaught's linked-node territory war, though it currently lacks several logistics and presentation layers.
- `client/src/game/waveDirector.ts` - solo/offline creature pressure already has timed siege beats, escalation, elites, and spawn budgeting.
- Existing highlight, demo, leaderboard, VGS, command-map, and lobby surfaces as cataloged in the Tribes report.

External shooter references consulted for mechanics, not for copying assets or branding. Representative links are included where a public source carried the exact mechanic being mined:

- Quake Live/arena item control: armor and mega-health respawn timing, stack control, strafe jumping, and item timing as predictability-versus-survivability play. References: https://tonikwithak.github.io/tarp-wiki/games/quake-live/gametypes/duel and https://arenafps.com/time-fps-duel/
- Unreal Tournament: translocator rules, shock rifle primary/secondary combo, Assault objective chains, and Onslaught node/link logistics. References: https://www.ludo.guide/guide/unreal-tournament-2004/unreal-tournament-2004-part-26 and https://planetunreal.gamespy.com/View3397.html?game=4
- Titanfall: wall-running as easy-to-start movement speed, Attrition AI grunts as low-pressure participation and battlefield noise, and Titanfall 2 battery rodeo as vehicle counterplay. References: https://news.xbox.com/en-us/2014/02/18/games-titanfall-ai/ and https://www.gamedeveloper.com/design/designer-interview-getting-i-titanfall-i-s-controls-just-right
- Apex Legends: contextual smart-comms pings and muted-mic playtesting as proof that pings can replace voice for many coordination needs. References: https://apexlegends.wiki.gg/wiki/Ping and https://www.gamedeveloper.com/design/respawn-played-with-muted-mics-to-get-i-apex-legends-i-smart-comms-system-just-right
- PlanetSide 2: Sunderer mobile spawn, lattice links, construction resources, and logistics as territory pressure. References: https://cmdrcyrious.com/planetside2/vehicles/ and https://planetside.fandom.com/wiki/Lattice_Links
- Battlefield: spotting, squad spawn, commander, ticket bleed, and the danger of commander information asymmetry. Reference: https://battlelog.battlefield.com/bf3/news/view/2955971139751437983/
- Enemy Territory: staged objectives, engineers, ammunition support, command map, team doors, stopwatch rounds, and covert infiltration. References: https://strategywiki.org/wiki/Wolfenstein:_Enemy_Territory/Classes and https://wolffiles.de/etmanual/en/Manual/html/manual.html
- Team Fortress 2: dispenser/teleporter/sentry infrastructure, ubercharged pushes, payload/control-point overtime, and announcer-driven urgency. References: https://strategywiki.org/wiki/Team_Fortress_2/Engineer and https://compendium.tallmove.com/mechanics/contested-overtime
- Halo: equipment pickups/drop-on-death, power-item spawn timers, vehicle/weapon delivery announcements, Forge, Theater, Firefight, and Big Team Battle sandbox pacing. References: https://www.halowaypoint.com/news/halo-infinite-forge-fundamentals and https://support.halowaypoint.com/hc/en-us/articles/10581874119828-Halo-Infinite-Forge-Overview
- Destiny 2: patrol/public-event visibility and hidden-in-plain-sight Heroic triggers. Reference: https://blog.playstation.com/2017/08/24/five-ways-destiny-2-is-reinventing-patrol/
- Splitgate: portal momentum and the huge readability/map-control cost of player-created portals. Reference: https://www.unrealengine.com/developer-interviews/splitgate-arena-warfare-infuses-elements-of-halo-and-portal-to-create-a-new-breed-of-fps
- Echo Point Nova: hoverboard/grapple movement generosity, forgiving recovery, wall riding, and speed-friendly combat projectiles. Reference: https://www.gamedeveloper.com/design/deep-dive-the-movement-of-echo-point-nova
- Neon White: short-route optimization, medals, ghosts, friend leaderboards, and shortcut hints unlocked through replay. References: https://www.polygon.com/23200381/neon-white-leaderboards-platforms-ben-esposito/ and https://www.pcgamer.com/neon-white-review/
- Ultrakill: style scoring, projectile interaction comedy, ricoshots, and aggression as spectacle. Reference: https://ultrakill.wiki.gg/wiki/Style
- The Finals: cashout banking/stealing, multi-team pressure, destruction-driven objectives, and elimination/respawn economy. Reference: https://www.thefinals.wiki/wiki/Cashout
- Counter-Strike/Valorant: round economy, bomb-defusal information scarcity, and why those strengths mostly do not transfer. Reference: https://www.pcgamer.com/why-its-fun-counter-strike/
- Overwatch: accessibility through role variety, ultimate-charge economies, and Play of the Game as both proof and warning about algorithmic cool-moment detection. Reference: https://www.gamespot.com/articles/how-overwatch-picks-play-of-the-game-moments/1100-6440308/
- Natural Selection 2: asymmetric commander/resource lessons and why public-play usability matters more than simulation depth. References: https://unknownworlds.com/en/news/alien-commander-v2-0-2 and https://www.gamedeveloper.com/business/postmortem-unknown-worlds-entertainment-s-i-natural-selection-2-i-
- Krunker and Narrow.one: browser access, custom-map creator ecosystems, slow projectiles, and distribution-first design. Krunker reference: https://www.gamespress.com/Krunker-Editor-makes-game-development-accessible-to-everyone; Narrow.one/Krunker market grounding: `_docs/2026-09-27_MARKET_ANALYSIS_KRUNKERIZED_MEGABONKED_TRIBES.md`.

## Executive answer

The best adjacent-shooter imports are not the obvious big-ticket features. They are mostly interaction and pacing layers:

1. **Contextual smart pings.** Apex proves a ping can carry meaning without voice; Anabatic already needs this for Tribes-style team play. This is the strongest non-Tribes import and should merge with the tactical-map work.
2. **Objective overtime and visible endgame pressure.** TF2's contested overtime is cheap, dramatic, and clips well. It should become a general rules primitive.
3. **Public events and PvPvE battlefield pressure.** Titanfall and Destiny validate what Anabatic's creatures already imply: AI pressure can make low-population matches feel alive and give weaker players useful participation.
4. **Route mastery as first-class content.** Neon White, Quake defrag, and Tribes practice culture all point the same way: medals, ghosts, splits, and route replays convert movement depth into retention.
5. **Projectile interaction combos.** Unreal's shock combo, Painkiller-style payload riding, and Ultrakill's projectile play point toward deliberate shell interactions. Anabatic already has isolated versions; the next step is one legible multiplayer-safe combo, not a combinatorial explosion.
6. **Equipment as physical map loot.** Halo's equipment model fits the existing belt/deployable philosophy better than permanent hero abilities. Limited-use tools that drop on death create contests without adding permanent power.
7. **Timed item control as a mode layer.** Quake armor/mega-health timing can add map-control depth to duel/arena modes, but should not invade every mode or replace the existing creature-drop economy.
8. **Completion of existing warp/grapple ideas.** Anabatic already has a translocator-like warp beacon and a one-impulse rope dart. These need network readability, counterplay, and perhaps mode rules before any new movement gadget is considered.

The strongest anti-imports are equally clear:

- fixed hero classes and hero-locked abilities,
- full battle-royale loot stripping,
- Counter-Strike-style round economy as a core system,
- ultimate abilities that override movement/projectile skill,
- freeform destruction at The Finals scale,
- unrestricted player-created portals,
- smart-pistol style autoaim,
- persistent massive-world scale as a goal in itself.

## What adjacent shooters teach at the genre level

### Direct Tribeslikes: mechanics do not defeat distribution and population failure

The closest modern Tribes descendants mostly reconfirm the existing market report rather than adding a new content menu. Tribes 3: Rivals, Midair, and EMPULSE kept or chased the hardcore multiplayer-first package and died from the compounded cost of install friction, steep skill floor, veteran farming, and empty lobbies. The important lesson is negative: more authentic simulation does not rescue the genre. Anabatic's structural advantages are browser access, creatures/bots at cold start, readable projectiles, and clip comedy. Any mechanic imported from a broader shooter must preserve those advantages.

Legions-style descendants are still useful as tuning references for speed, readability, and restrained weapon sets, but they should not expand the feature checklist. `_docs/2026-09-27_MARKET_ANALYSIS_KRUNKERIZED_MEGABONKED_TRIBES.md` remains the canonical market warning: the winning version is narrower than a full Tribes revival, not larger.

### Arena shooters: control space and time, not just aim

Quake's durable lesson is that item timing creates a second strategic clock. Red armor and mega health are not merely pickups; their respawn times make the controller predictable and create a risk loop for the weaker player. The stronger player gains survivability but must reveal a route; the weaker player can avoid, ambush, or contest on schedule.

Unreal Tournament adds two more lessons:

- Weapons become memorable when their fire modes interact, as with shock core plus shock beam.
- Modes become memorable when objectives change the theater, as with Assault objective chains and Onslaught node front movement.

For Anabatic, this means timed items and objective fronts are valuable. A bigger weapon catalog is not.

### Halo: sandbox readability beats simulation density

Halo's multiplayer strength is not realism. It is a readable sandbox: power weapons on timers, vehicles as events, equipment as physical pickups, grenades and melee as universal verbs, and Theater/Forge as social memory and creativity. Big Team Battle works because infantry, vehicles, power items, and objectives remain legible.

The transferable lesson is physicality: powerful tools should exist in the world, be contested, be visible, and sometimes drop when the carrier dies. That is closer to Anabatic's belt/deployable economy than hero ability kits are.

### Titanfall: generosity and AI pressure widen the skill funnel

Titanfall's wall-running is important because it is easy to start and hard to master. The player jumps toward a wall and the game helps them look skilled. Attrition's grunts matter for the same reason: weak players can contribute, battlefield noise warns about pilots, and the world feels populated even when there are few humans.

Anabatic already has the deeper version of this insight through creatures and bots. The missing content is to formalize it into scoring, events, and objective pressure instead of leaving it as ambient ecology.

### Apex: communication is a gameplay feature

Apex's smart-comms system was deliberately tested with muted microphones. It works because context determines meaning: enemy here, going here, loot here, defending here, watching here. The important part is not the wheel; it is the reduction of ambiguity.

This validates the Tribes-report ping recommendation from outside the Tribes genre. For a browser drop-in game, contextual pings are more valuable than more voice lines because most players will not use voice and many will not type.

### Battlefield and PlanetSide: logistics creates war stories, at scale cost

Squad spawn, mobile spawn vehicles, ticket bleed, territory lattice, forward construction, and commander support all create war stories because logistics turns geography into supply. PlanetSide's Sunderer is not interesting because it is a truck; it is interesting because deploying it changes where the battle can exist.

The cost is population and complexity. Anabatic should steal the smallest logistics primitives - forward respawn, no-deploy zones, reinforcement pressure, visible front movement - only after base/vehicle infrastructure exists.

### Enemy Territory and TF2: roles are infrastructure behaviors

Engineer, medic, field ops, and covert ops are memorable because they manipulate the match state: build, heal, resupply, infiltrate, destroy, open, escort. Their value is legible even when they do not top the killboard.

Anabatic already has repair, healing, deployables, cloak, jammer, and satchel. The gap is the same as in the Tribes report: scoring, presentation, and role packaging.

### Modern movement indies: mastery needs a feedback loop

Echo Point Nova, Neon White, and Ultrakill show that movement/combo depth becomes retention when the game reflects mastery back:

- forgiving movement lets players attempt hard things,
- medals and ghosts make optimization visible,
- style bonuses name spectacular behavior,
- short repeatable challenges invite one more run.

Anabatic already has a stronger multiplayer movement core than most of these. It needs the feedback loop around routes and style, not more raw movement verbs.

### Browser shooters: distribution and creator leverage beat feature checklists

Krunker and Narrow.one prove that browser games win through access, fast boot, legible combat, custom content, and sharing. Their lesson is not to copy their exact hitscan or bow combat. It is that a new feature is only valuable if it preserves instant play and preferably multiplies community content.

## Existing overlap warnings

These are places where the correct answer is completion, not addition.

1. **Warp beacon is already a mini-translocator.** It is thrown, arcs, bounces, preserves momentum, and teleports on release. Unlike Unreal's translocator ecosystem, its remote readability and counterplay are thin: the wire carries the teleport, not a full visible enemy beacon lifecycle. Do not add a second teleport gadget; complete this one.
2. **Hook is already a grapple-adjacent item.** It is a rope dart with one impulse, not Echo Point Nova's continuous steerable grapple. Decide whether the hook should remain a burst utility or become a mode/equipment-grade movement tool before adding a new grapple.
3. **Powerups already exist, but not as arena item control.** Creature kills can drop heal/armor/regen/double-damage pickups. Quake-style authored timed armor/mega/powerup nodes would be a new spawn-control layer, not a new effect system.
4. **Conquest is already Onslaught-adjacent.** Linked nodes, cores, node-linked respawns, and territory beams exist. Missing Onslaught lessons are front legibility, controlled-node teleport/vehicle logistics, link setup variation, and heal/build interaction, not the basic concept.
5. **AI battlefield pressure already exists.** Creatures, bots, wave direction, elites, and deployable interaction already create PvPvE texture. Missing are scoring rules, event framing, and mode-level incentives.
6. **Projectile combos already exist in isolated forms.** Rideable belt stickies, remote railgun discharge, loadable javelin shells, and bounce/fuse/stick physical projectile behaviors are present in pieces. The missing content is a deliberate, teachable, balanced combo rather than accidental tech.
7. **The highlight loop already exists.** Overwatch-style Play of the Game is not a new recording system here; it is a selection, presentation, and social-sharing problem on top of the existing demo/clip pipeline.
8. **Skills already cover many hero-shooter verbs.** Cloak, shield, heal, sprint, dash, blink, slam, bounce, and warp are present. More activated powers should face a high redundancy bar.

## Future content menu

### 1. Communication and coordination

#### 1.1 Contextual smart pings - S

Apex's lesson directly applies: a ping should interpret what is under the reticle or map cursor. Minimum useful vocabulary:

- enemy contact,
- moving here,
- defend here,
- attack here,
- repair this,
- asset damaged,
- flag/objective,
- need escort,
- need resupply,
- watching this lane.

Important rules:

- one press uses context; wheel or chord is optional depth,
- enemy pings feed or reference the server-intel layer rather than becoming universal wallhack,
- acknowledgements are lightweight: accepted, cannot, on my way,
- pings expire quickly and rate-limit aggressively,
- bots can interpret major pings as objective hints,
- VGS voice/text can echo the same event rather than forming a separate system.

This should ship with or immediately after tactical-map depth. It is cheap compared with vehicles and helps every mode.

#### 1.2 Spotting without universal wallhack - S/A

Battlefield spotting is powerful because it creates assist value and team focus. In Anabatic it must respect the existing detection model:

- a manual spot is valid only if the spotter has current eye/sensor contact,
- spotted contacts age into memory like other intel,
- cloak/jammer counterplay still applies,
- spot assists score when a teammate kills or repairs in response,
- spam protection prevents painting the whole field.

This is a scoring/legibility layer over existing truth, not a new wallhack button.

#### 1.3 Objective announcer and endgame urgency - S

TF2's announcer and overtime work because players understand what matters right now. Add or deepen:

- final 30/10 second objective callouts,
- generator low/down/restored,
- flag taken/carrier halfway/stand threatened,
- node/core exposed,
- contested overtime declaration,
- repair-needed and base-under-attack warnings,
- public-event start/heroic escalation once events exist.

This is presentation, but it changes behavior. It also makes clips easier to follow.

### 2. Objective pacing and match rules

#### 2.1 Contested overtime primitive - S

TF2's overtime rule is broadly useful: do not cut off a live objective attempt merely because the clock hit zero.

Possible applications:

- CTF carrier in enemy territory or flag in motion,
- conquest core under attack,
- headhunt/nugget bank in progress,
- cashout-style deposit timer active,
- control point capture progress above a threshold,
- siege final switch channel active.

Keep it strict:

- overtime requires active contest or forward progress,
- decay is faster than normal progress,
- announcer and HUD state are explicit,
- repeated re-contest cannot stall forever.

This is a small rules primitive with high drama value.

#### 2.2 Multi-team cashout/bank raid - A

The Finals' cashout structure is a strong fit for Anabatic because it is movement-first and creates theft/chase drama without copying destruction:

1. a vault or cache opens in the world,
2. a carrier extracts a heavy objective object,
3. the carrier deposits it at a bank/cashout station,
4. a defense timer starts,
5. another team can steal before completion,
6. multiple teams create third-party pressure.

Anabatic twists:

- use creatures guarding caches,
- use skiing routes as the extraction skill,
- make the object throwable like a flag/ball hybrid,
- allow the deposit station to be a powered base asset or neutral machine,
- let bots understand escort/intercept roles.

This is more distinctive than exact Hunters and could reuse headhunt/nugget/flag technology. It should be a mode pilot, not a permanent replacement for CTF.

#### 2.3 Staged assault/objective chain - A after base infrastructure

UT Assault and Enemy Territory both show the value of ordered objectives:

- destroy or hack an outer gate,
- steal or carry a component,
- repair or destroy a bridge,
- escort a vehicle/object,
- activate a final switch,
- forward spawns unlock as objectives fall.

This overlaps with Tribes Siege but is broader. Siege is base-control asymmetry; assault is an authored sequence of changing spatial objectives. It is a strong later mode once base assets, repair, inventory, and power are meaningful.

#### 2.4 Stopwatch rounds - B/A competitive wrapper

Enemy Territory and UT Assault use side-swapping time comparison: if both teams attack, the faster completion wins. This is a strong competitive wrapper for Siege/assault because it avoids arguing about side balance in one round.

It is not urgent for casual browser rooms, but it should shape mode design early. Attack/defend modes should record objective timestamps and support a second-round comparison from the start.

#### 2.5 Ticket bleed and reinforcement pressure - B

Battlefield conquest tickets make deaths and territory both matter. Anabatic's lattice conquest already has node/core logic. A ticket overlay could prevent stalemates:

- controlling majority territory bleeds enemy reinforcements,
- deaths cost tickets only on respawn,
- core pressure accelerates bleed,
- small rooms need low enough tickets to end cleanly.

This is useful if conquest stalemates emerge, but it is not the first missing feature. Presentation and logistics matter more.

#### 2.6 Round-economy shooter rules - C/B mutator only

Counter-Strike/Valorant economy creates tension because deaths are expensive, rounds reset, and purchases carry forward. That conflicts with Anabatic's instant respawn, skiing speed, and drop-in nature.

A limited duel/arena mutator could experiment with round-based equipment scarcity, but it should never become the core economy. The inventory station and belt economy are better native resource systems.

### 3. Arena control, pickups, and equipment

#### 3.1 Timed powerup nodes - A/S in controlled modes

Quake item control can work here if scoped carefully. Do not scatter permanent powerups through every mode. Start with duel, arena, or small objective arenas:

- one armor node,
- one energy/overcharge node,
- one double-damage or speed node,
- visible respawn timer only if the pickup was witnessed,
- pickup sound carries across the arena,
- contest location placed on a movement route, not in a corner.

The current powerup effects already exist as creature drops, so the pilot mostly needs authored spawn nodes, timers, scoring/announcer treatment, and mode scoping.

#### 3.2 Item timer skill without free omniscience - A

High-level arena players time items mentally. A browser game should teach that skill without turning it into automatic perfect information:

- if you see or hear a pickup, your HUD may show its timer,
- if a teammate pings it, your squad gets the timer,
- unseen pickups remain unknown,
- spectating/demo overlays can show full information for learning,
- announcer can warn only for major power items.

This teaches item control while preserving information as a resource.

#### 3.3 Halo-style equipment pickups - A

Physical equipment is a better fit than hero abilities. Candidate one-use or limited-use pickups:

- grappleshot/hook charge bundle,
- drop wall/barrier charge,
- threat sensor/camera charge,
- overshield battery,
- speed orb or jet overcharge,
- vehicle battery once vehicles exist.

Rules:

- pickup occupies a belt/equipment slot or converts into belt charges,
- death drops it,
- spawn timer is visible in the world,
- no permanent unlocks,
- power equipment has a counterplay tell.

This can bridge the gap between permanent Q skills and physical Tribes packs. It also creates map control without needing new weapons.

#### 3.4 Weapon and power-item delivery events - B/A

Halo Big Team Battle makes power-item arrivals legible. Once Anabatic has stronger base/vehicle systems, use explicit delivery events:

- a power weapon pod lands at mid,
- a vehicle pad unlocks after a timer,
- a cache drops near a contested node,
- a creature nest spawns a rare powerup,
- all players receive a map/event warning.

The point is not loot randomness; it is a timed gathering impulse that rotates the fight.

### 4. Movement technology

#### 4.1 Warp beacon completion - S/A

The existing warp already demonstrates the core translocator fantasy. Completion candidates:

- remote-visible beacon entity or wire edge,
- visible team-colored trail and landing ring,
- enemy ability to destroy or camp the beacon,
- flag interaction rule: carrying the flag either drops it, slows teleport, or fizzles warp,
- recall/fizzle rules,
- teleport assist/style detection,
- sound telegraph at both ends,
- demo/highlight recognition for warp escapes and warp interceptions.

This is more valuable than adding another mobility skill because it turns existing tech into a fair multiplayer verb.

#### 4.2 Continuous grapple decision - A/B

Echo Point Nova shows how powerful a forgiving grapple can be, but Anabatic already has skiing, jets, hook, blink, dash, warp, bounce, and jump pads. A continuous grapple risks making terrain irrelevant.

If pursued:

- keep hook as the burst version,
- continuous grapple should be equipment, mode-specific, or energy-hungry,
- it should require anchor visibility and have clear break conditions,
- it should preserve momentum rather than delete it,
- flag interaction must be explicit,
- server authority must simulate the same constraint path.

Pilot in a movement/race room before allowing it in CTF.

#### 4.3 Wall-run or wall-ride strips - B/C

Titanfall wall-running and Echo Point Nova wall riding are attractive, but Anabatic's core maps are open terrain and bases, not dense parkour corridors. General wall-running would be expensive in movement authority and map validation.

A narrow pilot could work:

- authored wall-ride surfaces on specific structures,
- only while above a speed threshold,
- no combat accuracy benefit,
- clear exit boost,
- server and client share the same surface metadata.

Do not make every wall runnable. This is map-authored movement geometry, not a universal verb.

#### 4.4 Momentum-preserving teleport gates - A

Splitgate proves portals are powerful but dangerous. Player-created two-way portals are a readability and authority nightmare in a fast multiplayer shooter. Static or team-controlled gates are safer:

- base-to-forward gate after a node is captured,
- momentum-preserving canyon shortcut,
- one-way drop gate,
- creature-infested portal cave,
- mode-specific teleport pair.

This captures much of the movement novelty without unrestricted portal flanking.

#### 4.5 Agility orbs and movement pickups - A for PvE/routes

Echo Point Nova's agility orbs and Crackdown-like exploration rewards translate well to movement practice:

- temporary speed/energy orbs placed along hard routes,
- collectible route markers that unlock ghosts/medals,
- orb chains that teach capper lines,
- risk orbs near enemy territory worth more than safe orbs,
- session-only route buffs in PvE events.

Do not use permanent account stat boosts.

### 5. Projectile and combat interaction

#### 5.1 One deliberate projectile combo - S/A

Unreal's shock combo is iconic because it is a readable two-stage skill: slow orb plus precise beam. Anabatic already has much stranger isolated projectile tech. Pick one teachable combo and make it official.

Candidate directions:

- beam or rail hit detonates a friendly slow plasma/disc shell into a larger but visible airburst,
- a sticky or satchel can be shot in flight for a shaped early pop,
- hooking a live shell changes its path at a large energy cost,
- a concussion blast can redirect a friendly shell without changing ownership,
- a remote-rail style discharge becomes a generalizable projectile interaction.

Rules:

- the combo must cost time or ammunition,
- enemy players must be able to see the primer,
- the server owns the interaction,
- bot usage is optional but bots should react to the blast,
- do not allow chain reactions that multiply every projectile into a screen-clearing explosion.

Start with one combination and measure whether players understand it.

#### 5.2 Projectile interception as visible counterplay - A/B

Arena shooters and Ultrakill both reward interacting with projectiles. Anabatic already treats some shells as physical objects and has shield/obstacle interception. A formal counterplay layer could make select slow shells shootable:

- mortar/MRV/howitzer shells have larger interaction windows,
- small fast bolts are exempt,
- destroying a shell awards partial style/defense credit,
- explosion occurs at reduced power or as a harmless flash,
- owner sees clear feedback.

This is dangerous because it can invalidate siege weapons. Limit it to a mode or to very slow visible shells.

#### 5.3 Style-event taxonomy - S

Ultrakill's style meter is not right as a direct multiplayer power mechanic, but its named-event feedback is perfect for Anabatic highlights. Define event classes such as:

- blue-plate direct,
- midair mortar intercept,
- warp escape,
- long-airtime shell,
- projectile combo,
- flag-save repair,
- creature-assisted kill,
- high-speed grab,
- base-defense chain,
- vehicle eject kill later.

These events can feed:

- killfeed icons,
- announcer lines,
- end-of-match awards,
- highlight extraction,
- route/style leaderboards,
- cosmetic progression.

Do not grant combat power for style. Use style to select what the game celebrates.

#### 5.4 Aggression-as-healing - C/B PvE only

Ultrakill/Doom-style aggressive healing creates great single-player tempo, but in multiplayer it rewards already-strong duelists and reduces support roles. A PvE creature mode could test a limited version: creature damage drops healing shards, while player-versus-player damage does not. This fits the ecology without destabilizing duels.

#### 5.5 Ricoshot/auto-seeking trick projectiles - C

Ultrakill coin ricoshots are spectacular because they are authored around single-player enemy placement and hitscan rules. In multiplayer they are effectively assisted aiming and would undermine projectile honesty. Do not import weak-point auto-seeking. If ricochet content appears, it should be physical bounce prediction the player aims manually.

### 6. AI battlefield and PvE content

#### 6.1 Attrition scoring mode - S/A

Titanfall Attrition is directly compatible with Anabatic's cold-start thesis. Build a team mode where:

- player kills are high value,
- creature/minion kills are low value,
- elite creatures are medium value,
- objectives multiply pressure,
- creatures call attention to players by behavior or noise,
- bot squads push lanes and create readable fronts.

This gives weak players meaningful contribution without making farming the optimal strategy. It also uses the existing ecosystem rather than demanding full human population.

#### 6.2 Public events on the map - S/A

Destiny's public-event lesson is visibility: players should know where and when the next shared event occurs. Anabatic can do this cheaply with server edge events and existing map UI.

Candidate events:

- creature nest eruption,
- elite beast migration across cap routes,
- meteor/cache crash,
- generator storm or power surge,
- temporary nugget bloom,
- hostile machine/deployable activation,
- rare alpha creature with a visible health bar,
- timed base-defense wave in a multiplayer room.

Rules:

- event appears on command map before it starts,
- participation is opt-in but rewarding,
- no exclusive rewards for high-end players only,
- event interacts with PvP rather than pausing it,
- server cost is bounded by spawn budgets.

#### 6.3 Heroic hidden triggers - A

Destiny's heroic public events work because players can discover a harder branch through world interaction. Good Anabatic versions:

- destroy all eggs before killing the nest guardian,
- keep a generator online through the whole wave,
- kill an elite only with projectile directs,
- protect a harmless creature instead of killing it,
- finish a cache event before a rival team steals it,
- use repair rather than destruction on a malfunctioning machine.

The trigger should be hidden in plain sight and distinct from normal completion. Rewards can be score, cosmetics, powerups, or a harder clip-worthy fight, not permanent power.

#### 6.4 Firefight/base-defense expansion - A/B

Halo Firefight and the existing wave director point the same way. The Tribes report already recommends cooperative siege defense. Adjacent shooters add pacing ideas:

- round breaks for repair/resupply,
- escalating enemy composition cards,
- bonus objective per wave,
- limited lives or shared reinforcement pool,
- end-of-wave score medals,
- enemy waves that target infrastructure rather than only players.

This should remain opt-in PvE or PvPvE pressure, not a replacement for multiplayer CTF.

#### 6.5 Hackable or convertible AI units - B/A

Titanfall spectre hacking suggests a strong creature/bot interaction: convert a machine or creature into a temporary ally. Anabatic already has creature personality and the hopper. A careful version could be:

- technician-only or equipment-costly,
- short duration,
- visible conversion channel,
- obvious counterplay,
- no permanent army building.

This is better as a rare event/equipment interaction than as a default ability.

### 7. Support, logistics, and team infrastructure

#### 7.1 Forward respawn beacon - A after spawn rules

PlanetSide's Sunderer teaches that forward spawn logistics reshape a fight. Anabatic does not need a vehicle to test the primitive. A rare deployable spawn beacon could:

- consume a large belt/credit cost,
- have limited charges or lifetime,
- be visible and destructible,
- enforce a no-deploy radius around objectives,
- spawn only squad/team members who died recently,
- announce first deployment on the tactical map.

This is powerful and dangerous. Test as a mode-specific deployable, not a universal pack.

#### 7.2 Node-linked teleport or forward spawn - A after conquest depth

Onslaught solves large-map travel by letting players spawn or teleport at controlled nodes. Anabatic conquest already has node-linked respawns. The missing next layer could be:

- teleport gates at owned nodes,
- gates disabled while under attack,
- travel preserves momentum,
- enemy can destroy or overload the gate,
- map shows front connectivity clearly.

This strengthens territory meaning without full vehicle logistics.

#### 7.3 Support scoring beyond repair - S/A

TF2/Overwatch lessons reinforce the Tribes-report repair scoring recommendation. Score and display:

- healing,
- repairs,
- ammo/belt resupply,
- spot assists,
- escort time,
- damage absorbed or shielded,
- objective interruption,
- spawn/logistics contribution,
- evacuation or flag-assist escort.

Do not create a support-only class. Make support legible inside the existing flexible kit system.

#### 7.4 Forward logistics dispenser - B/A

TF2's dispenser is a social anchor: teammates retreat to it, engineers defend it, and enemies attack it. Anabatic's healing pad already does part of this. A logistics version could refill belt/energy/ammo slowly, making it a smaller deployable cousin of the inventory station.

It should not duplicate the true inventory station. The station changes loadout; the dispenser sustains the current one.

#### 7.5 Uber-like invulnerability pushes - C/B

TF2 ubercharge creates coordinated pushes but depends on healing classes, invulnerability, and close-quarters map control. In Anabatic, invulnerability would collide badly with high-speed projectile combat and flag captures. If a push ultimate is ever desired, use a short damage-reduction or knockback-resist field with clear counterplay, not literal invulnerability.

### 8. Vehicle-era imports

These are not near-term recommendations. They are noted so the eventual vehicle layer is designed with the right interactions from the start.

#### 8.1 Sunderer-style mobile spawn vehicle - A post-vehicle

After ground vehicles and forward logistics exist, a transport that deploys into a spawn/resupply node is one of the best large-scale ideas. It should be slow, visible, expensive, no-deploy-zoned, and fragile enough that protecting or hunting it becomes a mission.

#### 8.2 Battery theft and vehicle boarding - A post-vehicle

Titanfall 2's rodeo battery loop is valuable because it gives infantry a cat-and-mouse counterplay role against large vehicles. For Anabatic vehicles:

- board only at close range and high risk,
- steal energy/battery rather than dealing free damage,
- carrying the battery slows or exposes the thief,
- vehicle owner can recover it or force a drop,
- teammates can escort either side.

Do this only after vehicle hulls and anti-vehicle weapons are stable.

#### 8.3 Vehicle delivery announcements - B/A

Halo's vehicle/power-drop presentation is a cheap lesson: vehicle spawns should be events with warning, not silent menu outputs. A vehicle pad activation, drop ship, or garage door opening should be visible on the tactical map and audible nearby.

#### 8.4 Squad spawning - B/C

Battlefield squad spawn works in huge battles but can dissolve front lines in small CTF rooms. Anabatic should prefer physical spawn infrastructure. If squad spawn appears, restrict it by mode, team size, combat state, and distance from objectives.

### 9. Mastery, replay, and social content

#### 9.1 Route medals, ghosts, and split times - S

Neon White's strongest lesson is that optimization needs a feedback ladder. Anabatic can implement a multiplayer-native version:

- authored capper routes and checkpoint splits,
- bronze/silver/gold/ace-style times,
- personal ghost and best-friend/room ghost,
- route hints unlocked after completion,
- race your own ghost in practice,
- weekly seeded route challenge,
- verified demo submission through the existing leaderboard substrate.

This is one of the strongest non-combat additions because it teaches skiing rather than merely rewarding veterans.

#### 9.2 End-of-match play replay - S/A

Overwatch's Play of the Game exists because cool moments are socially invisible while they happen. Anabatic already extracts clips. The next step is presentation:

- select one best event per match,
- show it in the post-match screen or room browser,
- include support/objective plays in scoring, not only kills,
- link directly to the full clip or demo,
- let players skip quickly,
- do not force everyone into a long cinematic.

This is cheaper than new gameplay and directly compounds the existing highlight machine.

#### 9.3 Named style awards - S/A

Instead of a single play only, show end-of-match awards such as:

- fastest cap,
- longest direct,
- best repair save,
- most intercepts,
- best creature chaos,
- best route time,
- best denial,
- most objective time.

These awards should be generated from real events and link to clips where possible.

#### 9.4 Forge/Krunker-style editor - B later, C now

Halo Forge and Krunker prove creator tools can become the product. They are also enormous surface area: collision, scripting, publishing, moderation, versioning, discovery, performance, and exploits.

Anabatic's correct stepping stones are:

1. shareable map seeds/spec JSONs,
2. room preset bundles,
3. curated community map rotation,
4. object placement presets or prefab compounds,
5. simple in-browser layout editor,
6. scripting only much later, if ever.

Do not jump straight to a full Forge clone.

#### 9.5 Custom game scripting economy - C/B far later

Krunker's creator economy is impressive but depends on a large audience, mature moderation, and monetization infrastructure. Anabatic does not yet have the population or identity layer to support it. Treat custom scripting as a long-term moat, not near-term content.

### 10. Hero-shooter and tactical-shooter boundary

#### 10.1 Role clarity without fixed heroes - S/A

Overwatch and TF2 show that players enjoy readable team roles. Anabatic should communicate roles through presets, scoreboard icons, equipment silhouettes, and objectives, not hard hero locks.

Good role labels:

- capper,
- chaser,
- heavy offense,
- base defense,
- technician,
- infiltrator,
- sensor/recon,
- pilot/driver later,
- support/logistics.

The Tribes report already recommends editable presets. Adjacent shooters strengthen that recommendation.

#### 10.2 Ultimates as match-reset powers - C/B

Ultimate economies create big moments but also force hero lock-in, charge farming, and binary fight outcomes. Anabatic already has powerful skills priced by energy. A better native equivalent is a team-powered surge tied to objectives:

- holding a node charges a team support action,
- repairing/generator uptime builds defense surge,
- carrying objective builds personal momentum,
- activating surge is visible and counterplayable.

Even this should wait. Do not import per-hero ultimates.

#### 10.3 Smart pistol/autoaim - C anti-fit

Titanfall's smart pistol served AI farming and accessibility, but multiplayer autoaim undermines projectile honesty. Anabatic should use slow projectiles, large readable targets, creatures, and assistive visual design for accessibility instead.

#### 10.4 Tac-shooter information scarcity - C/B

CS/Valorant derive tension from low time-to-kill, incomplete information, tight angles, and one-life rounds. Anabatic derives tension from visible projectiles, movement exposure, objectives, and respawn pressure. Do not mix the two philosophies deeply. Small infiltration modes are fine; the core game should not become a tac shooter.

### 11. Large-scale systems and why they are dangerous

#### 11.1 Persistent territorial world - C

PlanetSide is inspiring because territory and logistics matter continuously. But persistence requires population, faction balance, server infrastructure, antisnowball systems, and content operations far beyond this project. Anabatic can borrow lattice and mobile-spawn ideas inside matches; it should not pursue a persistent world war.

#### 11.2 Full destruction - C/B limited only

The Finals uses destruction to prevent static bunkering and create objective pressure. Anabatic already has destructible deployables and base assets. Full geometric destruction would explode collision authority, rendering cost, memory, replication, and map correctness.

A limited version can still be valuable:

- destructible barricades,
- repairable doors,
- breakable ice/rock bridges,
- destructible cover pieces with binary intact/broken states.

That is enough to create tactical geometry change without becoming a destruction engine.

#### 11.3 Commander/RTS hybrid - C/B

Natural Selection 2 shows both the appeal and the public-play burden of commander design. A commander who controls critical resources or information creates dependency, blame, and onboarding failure in casual rooms. Anabatic's better path is shared tactical-map legibility plus opt-in coordination amplification, as already stated in the Tribes report.

#### 11.4 Massive player counts - C

Large battles are not content if movement, projectiles, bots, vehicles, and bases already strain the simulation. Scale should emerge from efficient systems, not be a feature goal. 32-player stability and good bot fill matter more than 64-128 player marketing.

## Smallest coherent adjacent-shooter packs

These packs deliberately avoid duplicating the Tribes-report packs. They can interleave with that roadmap after the inventory/command-circuit foundation.

### Pack G: Smart Comms

- contextual ping system,
- enemy/asset/objective ping vocabulary,
- acknowledgement and expiry rules,
- spot assist scoring,
- command-map integration,
- announcer lines tied to ping/objective state.

Why it coheres: improves every team mode without changing combat balance.

### Pack H: Arena Heritage

- timed powerup nodes in duel/arena,
- witnessed item timers,
- powerup announcer,
- contested overtime primitive,
- end-of-match awards.

Why it coheres: teaches classic arena map control in a scoped, browser-legible form.

### Pack I: Route Mastery

- authored capper routes,
- checkpoints and medals,
- personal and room ghosts,
- weekly route seed,
- verified route leaderboard,
- demo links for top runs.

Why it coheres: converts skiing into onboarding, practice, retention, and clips.

### Pack J: Living Battlefield

- attrition scoring mode,
- visible public events,
- heroic hidden triggers,
- creature/bot squad pressure,
- wave-defense objective expansion.

Why it coheres: makes low-population rooms feel alive and gives weaker players agency without faking population.

### Pack K: Chaos Bank

- vault/cache spawn,
- heavy carryable objective,
- cashout/bank timer,
- steal/intercept rules,
- multi-team variant,
- creature guard twist.

Why it coheres: movement-first objective drama using existing carry/drop/chase strengths.

### Pack L: Combo Lab

- one official projectile interaction combo,
- combo tutorial/announcer feedback,
- highlight taxonomy for combo hits,
- possible limited shell-interception mutator,
- weapon-combo telemetry.

Why it coheres: creates memorable depth without adding another damage-per-second weapon.

### Pack M: Physical Equipment

- timed equipment pickup nodes,
- drop-on-death equipment,
- grapple/barrier/sensor/overshield charges,
- map-visible spawn timers,
- mode whitelists.

Why it coheres: strengthens map control while preserving flexible loadouts and physical counterplay.

## Recommended sequencing relative to the Tribes report

Do not let this scan displace the Tribes infrastructure spine. A sensible merged order is:

1. **Tactical-map depth plus Smart Comms.** This combines the strongest Tribes and adjacent-shooter recommendations into one coherent surface.
2. **Inventory station and station rules.** Still required for base warfare.
3. **Overtime, announcer urgency, and end-of-match highlight presentation.** Cheap drama and social payoff.
4. **Route medals/ghosts.** Movement onboarding and retention.
5. **Public events/attrition PvPvE.** Uses existing creatures and bots to solve low-population texture.
6. **Timed powerup nodes in duel/arena.** Scoped arena depth without polluting every mode.
7. **Warp beacon completion and one projectile combo.** Finish existing movement/combat tech before adding more verbs.
8. **Defend and Destroy / Siege / staged objectives.** Base modes once station, repair, power, and map intel are real.
9. **Cashout/bank raid.** A distinctive objective mode after carry/drop/team rules are stable.
10. **Equipment pickups and forward logistics.** Physical map control after inventory and base systems are established.
11. **Vehicle-era imports.** Sunderer logic, battery theft, delivery events, and multi-crew roles only after the first vehicle layer proves itself.
12. **Creator tools.** Start with seeds/spec sharing and curated rotation; full editor/scripting only if population justifies it.

## Validation additions for adjacent imports

The Tribes report's validation rules still apply. Adjacent-shooter ideas need four extra checks:

1. **Overlap check.** Does Anabatic already have the mechanic under another name? If yes, complete rather than duplicate.
2. **Population check.** Does it still function in a 1v1, bot-filled, or PvE-heavy room?
3. **Information check.** Does it respect earned intel rather than handing out free omniscience?
4. **Verb budget check.** Does it add a new button or mental cooldown that competes with skiing, jets, weapons, belt, pack, skill, and map awareness? If yes, the bar is very high.

## Bottom line

Adjacent shooters reinforce the same conclusion from a wider angle: Anabatic should not chase feature-size for its own sake. The valuable imports are systems that make existing movement and projectile play more social, legible, and repeatable:

**ping -> coordinate -> contest -> extract -> defend -> replay -> optimize.**

The best near-term non-Tribes additions are contextual pings, contested overtime, route ghosts/medals, public PvPvE events, timed arena powerups, end-of-match highlight presentation, and completion of the existing warp beacon/projectile-combo tech. Hero classes, buy economies, universal wallrunning, unrestricted portals, full destruction, autoaim, and persistent massive scale should stay out of the core game.
