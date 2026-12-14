# Tribes future-content dig - Anabatic

**Date:** 2026-12-14  
**Status:** research menu, not an implementation plan

This is a deep inventory of Tribes-genre content worth considering for Anabatic. It is grounded in the current tree plus the real Tribes 1 and Tribes 2 scripts on disk, and it deliberately separates three things:

1. content that makes Anabatic more Tribes-like in a useful way,
2. content that makes Anabatic more itself,
3. Tribes content that looks iconic but would probably hurt this project.

The standing constraint from `_docs/2026-09-27_MARKET_ANALYSIS_KRUNKERIZED_MEGABONKED_TRIBES.md` still applies: the winning game is narrower than a full Tribes revival. Movement feel, fast access, readable projectiles, bots/creatures, and shareable clips are the differentiators. Any future item below should either multiply those strengths or unlock objective play that the current systems cannot express.

## Sources mined

Repo truth:

- `ROADMAP.md` - current landed state.
- `shared/weaponTable.ts`, `shared/weaponRows.ts`, and `shared/weaponRowsB.ts` - 49 weapon rows already shipped.
- `shared/deployItems.ts` - 17 player-plantable kinds plus authored `generator`, `sensor`, and `baseturret` base assets.
- `server_bun/src/RoomDeployables.ts` - base assets already have hp, repair, power-down, respawn, and generator-linked behavior.
- `server_bun/src/deployTicks.ts` - sensor mast, deployable motion sensor, jammer, turret, mortar, chaingun turret, station, hopper, and related behavior.
- `server_bun/src/serverIntel.ts` - the server-authoritative IFF layer: eye LOS sweeps, sensor/mast contacts, cloak/jammer rules, seen-vs-memory contacts, and deployable sightings.
- `client/src/ui/minimap.ts` and `client/src/ui/commandmap.ts` - rotating threat radar plus the existing full-field hillshaded command map.
- `client/src/entities/playerLoadout.ts` and `client/src/ui/loadoutMenu.ts` - per-tier weapon/gear memory and the existing belt, sidearm, PACK, skill, and perk slots.
- `client/src/demo/coolShots.ts`, `client/src/ui/CoolShotsPanel.ts`, and `server_bun/src/serverRoutes.ts` - the existing auto-clip, vault, upload/list, in-game browser, MP4 export, and `/clips` share-link machinery.
- `client/src/game/vgs.ts` and `shared/vgsTree.ts` - existing chorded quick-voice lines and chat/TTS integration.
- `client/src/game/waveDirector.ts` - existing solo/offline creature-wave pacing, escalation, elites, and siege beats.
- `server_bun/src/leaderboard.ts` and `client/src/demo/leaderboardSubmit.ts` - existing verified demo leaderboard pilot and challenge/token submission path.
- `client/src/game/lobbyPanel.ts` and the `switchRoom` declarations in `shared/protocol.ts`/`shared/worldModel.ts` - existing hosted-room and mutator surface.
- `server_bun/src/modeModules.ts` and `server_bun/src/modeConquest.ts` - the pluggable mode seam and the current lattice-conquest implementation.
- `_docs/reports/2026-09-29_tribes2-expansion.md` - older seven-slice expansion plan. Parts are now stale because deployables, sensors, jammers, base generators, and power-linked shields landed after it was written.
- `_docs/2026-10-24_SKILLS_DEPLOYABLES.md`, `_docs/2026-10-24_UNIVERSAL_WEAPONS.md`, `_docs/2026-10-24_CLASS_WEAPON_LOCKS.md` - the existing armor, weapon, perk, skill, belt, and deployable shape.
- `_docs/GAMES/tribes-inspired-browser-fps-strategy.md` - automatic highlights, public demo library, cosmetic-only progression, and the 3-second play constraint.

Tribes reference material:

- Tribes 1 scripts under `D:\[Games]\[Tribes 1]\Tribes 2015\base\scripts\server\` - especially item, pack, station, vehicle, and game-mode scripts.
- Tribes 2 Classic scripts under `D:\[Games]\Tribes2\GameData\Classic\scripts\` - especially `weapons.cs`, `station.cs`, `deployables.cs`, `packs/`, `vehicles/`, `CTFGame.cs`, `SCtFGame.cs`, and `SiegeGame.cs`.
- Tribes 2 manual: https://www.the-flet.com/dynamix/t2/Tribes2Manual.pdf
- Tribes 2 command circuit reference: https://wiki.tribesdepot.com/wiki/Tribes_2/Command_circuit
- Tribes 2 sensor reference: https://wiki.tribesdepot.com/wiki/Tribes_2/Sensor
- Tribes 2 vehicle summary: https://strategywiki.org/wiki/Tribes_2/Vehicles
- PlayT2 mode guide: https://playt2.com/guides
- Tribes Ascend Out Of The Blue patch summary: https://wiki.theexiled.pwnageservers.com/index.php?title=Tribes%3A_Ascend%2FPatches%2Fv1.1

## What the genre is actually made of

Tribes is not primarily a big weapon list. Its durable content pattern is a set of interacting systems:

1. **Movement is the core content generator.** Terrain, skiing, jets, disc jumps, projectile inheritance, and fall risk turn even empty space into a skill puzzle. New content is good when it creates new movement decisions, not just new damage numbers.
2. **Roles emerge from equipment combinations.** Armor mass, weapon slots, belt item, pack, and the map job a player chooses create capper, chaser, sniper, heavy offense, heavy on flag, technician, infiltrator, and support roles. Hard classes are only a convenience layer.
3. **Base infrastructure turns open terrain into war.** Generators power inventory stations, turrets, sensors, shielding, doors, and vehicle systems. Attackers can prepare a cap by destroying or disabling infrastructure; defenders can repair and reconfigure.
4. **Information is a resource.** Pulse sensors, motion sensors, cameras, sensor jammers, cloak, line of sight, IFF markers, and the command map form a detection game. In Tribes 2, red enemy markers are not universal wallhack UI; they are downstream of sensor coverage.
5. **Vehicles are role multipliers, not just faster mounts.** Transport, forward bases, air superiority, bombing, anti-air, escort, and flag extraction all create squad jobs. They also create balance and netcode problems that infantry-only Tribes never has.
6. **CTF is the spine, but base/objective modes are the genre's depth.** Capture and Hold, Defend and Destroy, Siege, Hunters, Rabbit, Find and Retrieve, Arena, and community variants all reuse the same movement and base systems in different risk loops.
7. **Community practice is content.** Ski routes, capper routes, racing, time trials, replays, midair montages, and server-specific customs are as much Tribes culture as official modes.

## Current Anabatic coverage

A lot of the superficial Tribes checklist is already present:

- Signature weapon families are broadly covered: disc/spinfusor-like weapons, chaingun, grenade launcher, mortar, plasma, railgun/laser-sniping, blaster, shocklance, mines, satchel, concussion, EMP, sticky, and many experimental additions. `shared/weaponTable.ts` currently defines 49 weapon rows.
- Armor tiers and caliber locks already create light/medium/heavy silhouettes and rough role boundaries.
- Q skills already cover cloak, shield, medkit, blink, dash, slam, warp, bounce, and sprint.
- Belt charges already price grenades, deployables, satchel, beacon, hook, and other utility.
- A dedicated PACK loadout slot already exists. It selects one player-plantable deployable kind per armor tier, separate from the belt throwable slot, although planting still spends belt charges and the pack has no classic energy/repair/backpack behavior.
- Deployables are much broader than classic Tribes in some directions: missile/chaingun/mortar turrets, mines, healing pad, drones, barrier, targeting beacon, jump pad, tether, loiter munition, spider mine, jammer, motion sensor, hopper, water sphere, and more.
- Authored base assets exist across `maps/raindance.json`, `maps/bastion.json`, and `maps/airarena.json`: generators, sensor masts, base turrets, and healing stations appear in that authored-base layer, though not every map carries every asset type.
- Generator power is real: downed generators make other owned base assets dormant, and team-powered shield panes disappear through `RoomDeployables.powered()`, `teamPowered()`, and `refreshPowerStructures()`.
- Base assets have repair, armor overcharge from welding, destruction, downtime, timed restoration, and power-state wire events.
- Ruleset modes already include CTF, DM, TDM, duel, rabbit, flagrun, headhunt, nuggets, and the custom lattice-conquest mode. Instagib, gun game, and igun are room modifiers rather than standalone `ModeId` entries. Headhunt is the closest current relative of Hunters: held tokens are live score, deaths scatter denomination tokens, and large hoards gain sustain buffs.
- Server-authoritative intel already exists: roughly once per second, living observers sweep hostile players and deployables through terrain/structure line of sight, share sightings with teammates, respect cloak unless firing reveals, feed mast/motion detections through the same table, and send each player fresh `seen` contacts plus lingering `mem` last-known contacts.
- The client already has two map surfaces: a rotating radar minimap for immediate threats and a full-screen north-up command map with baked hillshaded terrain, player blips, flags, conquest nodes, and debug spawn rings.
- The VGS tradition already exists as a substantial static catalog: a chorded quick-voice menu, team/global scoping, chat transcript, printed chord prefixes, and spoken robot voice. It is not yet a full contextual battlefield announcer.
- The cool-shot loop is much further along than "replay substrate": projectile hits already auto-extract clips into a local vault, upload/list through server demo endpoints, render in an in-game top/recent/extracted browser, support demo/MP4 export, and expose `/clips/<file>` share deep links with an OG crawler shell.
- The solo/offline creature ecosystem already has a hybrid wave director: timed siege beats plus an escalating credit-spawn pool with elites and uber variants. What does not exist is a multiplayer objective mode that ties those waves to powered-base defense.
- A verified demo leaderboard pilot already exists: signed match tokens or challenge-bound solo seeds gate submissions, and stats are recomputed from recorded events. It currently ranks kill/shot/spawn outcomes, not movement routes or time trials.
- Bots can ski, cap, use weapons, repair, pursue objectives, and fill empty rooms. This matters because Tribes content must also be legible to bots, not only humans.

## Real gaps

These are the gaps that matter. They are mostly systemic, not cosmetic.

1. **No true inventory station.** The existing `station` is a healing/recharge pad; even its energy top-off is currently a client-side convenience rather than a server-owned resupply economy. It does not sell or apply a full armor/weapon/pack loadout, does not provide a station interface, and does not create the Tribes re-equip loop.
2. **Loadout rules currently weaken the station fantasy.** `kitUpdate` is accepted as an instant weapon-loadout redeclare. Armor-class swaps bank until respawn; stat-affecting perks bank too, while stat-free perks can apply immediately. A station cannot be important unless a mode decides what is freely editable in the field and what requires the pad.
3. **No vehicles.** No vehicle physics, seats, enter/exit, vehicle HUD, vehicle weapons, pads, vehicle hp/energy, locks, flares, or vehicle-aware map layout.
4. **The command map is shallow, not absent.** It already shows terrain, player blips, flags, and conquest nodes, but not the Tribes command-circuit depth: sensor coverage, fresh-vs-memory intel contacts, friendly/base asset health, repair tasks, waypoints/pings, remote cameras, or turret views.
5. **No deployable pulse sensor.** Motion sensors, base masts, and jammers exist, and their contacts already feed server intel, but the classic deployable LOS pulse sensor pack is missing.
6. **No handheld laser designator.** The targeting beacon deployable exists, but a sustained handheld painter that coordinates mortars, missiles, or turret fire is missing.
7. **No camera grenade or remote camera network.** This is a distinctive T1/T2 intel tool and a natural extension of the existing sensor system.
8. **No classic non-deployable backpack identities.** The existing PACK slot chooses which deployable kind the player carries; motion sensors and jammers already appear there as deployables. What is missing is the non-deployable backpack layer: energy, repair, ammo, cloak, shield, personal-jammer, and possible camera roles, plus the still-absent pulse-sensor pack, remote-inventory pack, and barrel-pack identities. Packs also lack physical silhouettes and a clear rules boundary against overlapping Q skills.
9. **No objective mode that fully exploits the base grid.** Conquest is a strong custom territory mode, but it is not Tribes Siege, Defend and Destroy, or asset-linked Capture and Hold.
10. **The highlight library is not yet a full public product surface.** Auto-extraction, local vaults, server upload/listing, in-game browsing, MP4 export, and share links exist. Missing are durable player/profile identity, richer non-projectile moment detection, filters and discovery, moderation, a real public web gallery, and weekly/community curation.

## Future content menu

The sections below are ordered by subsystem, not by recommendation. Priorities are marked as:

- **S** - high interaction multiplier, strong fit, plausible next content.
- **A** - valuable but dependent on a system or balance decision.
- **B** - good later or as a mode/map variant.
- **C** - niche, risky, redundant, or low value compared with cost.

### 1. Base infrastructure and the re-equip loop

#### 1.1 True inventory station - S

The canonical station is a physical place where a player reconfigures armor, weapons, belt equipment, pack, and sometimes vehicle access. Tribes 2's `station.cs` also gates use on team ownership, disable state, power state, deployment state, and player occupancy.

For Anabatic, the useful version is:

- walk-in or interaction-triggered station UI,
- armor class, weapon kit, perk/skill, belt, and future pack selection,
- health, energy, belt, and ammo-pool refill,
- a short busy/vulnerable window so re-equipping mid-fight is a decision,
- ownership, power, damage, and disable states,
- a forward version created by upgrading the existing deployable Healing Pad or adding a distinct remote inventory pad,
- station use audible/readable to defenders.

Important design decision: a station is not meaningful if every loadout element remains freely editable anywhere. The cleanest rule is mode-scoped:

- quickplay/casual rooms keep the current flexible kit editing,
- base-war rooms make armor/pack/perk changes station-only,
- weapon kit can either remain free as the current accessibility concession or become station-only only in hardcore/base-war rules.

Do not make the first version a shopping mall UI. Start with the loadout menu re-skinned as a station interaction, one authored pad per base, one deployable remote pad, and strict server authority.

#### 1.2 Ammo station and resupply economy - B

Tribes has ammo stations and inventory stations because most weapons consume finite ammunition. Anabatic currently uses belt charges, ambient belt regen, energy-cost weapons, and a PlasmaGun ammo-pool pilot. A separate ammo station is only useful if more weapons move to per-weapon pools.

Possible uses:

- instant reload/recharge for ammo-pool weapons,
- belt refill faster than ambient regen,
- premium ordnance charges such as satchel or mortar shells,
- vehicle rearm/refuel later.

If ammo pools remain rare, fold this into the inventory station instead of shipping a second station kind.

#### 1.3 Repair economy and technician identity - S

Repair already exists, but Tribes turns it into a role by scoring and communicating it. The missing content is not the beam; it is the support loop:

- personal score for generator, sensor, turret, station, and vehicle repairs,
- repair announcer/feed lines that do not spam,
- repair-target health view and squad asset status,
- object-focused emergency recovery consumables beyond the existing heal/armor grenades,
- repair objectives surfaced on the tactical map,
- builder/technician loadout preset,
- repair bot assignments already partially exist and should be extended to new base assets.

This is one of the cheapest ways to create a non-fragging hero role.

#### 1.4 Damage states beyond alive/dead - A

Tribes base assets often have operational, damaged, disabled, destroyed, and repairing states. Anabatic has hp, down/up, armor, and respawn timing, but future depth could add:

- disabled-but-repairable state distinct from destroyed,
- partial power behavior: slower turret cadence, reduced sensor sweep, dimmer shields,
- generator subgrid priority after repair,
- alarms when an asset first drops below thresholds,
- controlled shutdown or reboot interaction,
- asset sabotage that requires repair time rather than pure destruction.

Do this only if the states are legible. A hidden spreadsheet of penalties is worse than a simple on/off grid.

#### 1.5 Forcefields, doors, and access control - A

Powered forcefields already exist conceptually through team-powered shield panes. Future content can expand them into:

- interior blast doors controlled by power state,
- one-way team shields,
- generator-room lockdown shields,
- destructible power conduits,
- bridge or tunnel forcefields tied to control switches,
- temporary intrusion after an EMP or successful hack.

This gives infantry infiltration a purpose beyond shooting the generator from the doorway.

#### 1.6 Turret barrel customization - A

T2 Classic has turret barrel packs such as anti-air, plasma, and ELF. Anabatic already has missile, chaingun, mortar, and base-turret behavior, so barrel variants are plausible:

- anti-air barrel: fast projectile or limited lock, strong versus vehicles, weak versus infantry,
- plasma barrel: slow heavy direct-fire bolt,
- ELF barrel: drains jets/vehicle energy instead of high damage,
- mortar barrel: already represented by the mortar deployable,
- indoor close-range barrel: short-range plasma/chaingun,
- sensor barrel or fire-control barrel: extends detection instead of damage.

This should be a station/base-loadout choice or a technician interaction, not ten more inventory clutter items.

#### 1.7 Asset ownership flips - A

Capture and Hold and Siege become much more interesting when touching a control switch transfers local equipment. Required pieces:

- asset team ownership migration,
- IFF/team-color update,
- turret retargeting,
- station access transfer,
- sensor feed transfer,
- a visible capture channel or touch rule,
- bot objective knowledge.

This is infrastructure for modes, not a standalone feature.

### 2. Intel, sensors, and command play

#### 2.1 Tactical map depth - S

This is the strongest near-term Tribes feature because both underlying systems already exist: the server has a real IFF contact table, and the client already owns a full-screen command-map surface. The missing content is depth, not the first map:

- teammate armor/role icons instead of undifferentiated blips,
- friendly deployables and authored base assets with damage/power state,
- fresh intel contacts rendered differently from last-known memory contacts,
- objective states beyond flags/conquest nodes,
- sensor and motion coverage circles,
- player-created ping/waypoint markers,
- repair-needed markers and technician tasks,
- base asset list/detail pane for damaged or unpowered equipment.

The next version should still not be a commander simulation. It should be an excellent full-screen team map driven by the existing server intel. Commander mechanics can come later after players actually use the map.

#### 2.2 Sensor coverage legibility - A

T2's red enemy triangle is powerful because it is earned through detection, not automatic. Anabatic already implements much of that truth server-side: friendly eyes share LOS sightings, sensor masts and motion sensors stamp contacts, cloak stays dark unless firing, jammers hide targets from pulse detection, static deployables receive long-lived memory contacts, and the wire already separates live `seen` contacts from ghosted `mem` contacts.

The remaining content is legibility and tactical use:

- show why a marker exists: eye contact, mast contact, motion contact, memory,
- expose sensor coverage bubbles on the command map,
- make jammer bubbles readable to both sides without becoming perfect wallhack UI,
- surface contact age and uncertainty,
- tune how much of this appears on the rotating minimap versus only the full map,
- use detection state to drive repair/attack/recon tasks and bot decisions.

This can deepen infiltrator and sensor-farmer gameplay without adding a single new weapon, because the authority model is already in place.

#### 2.3 Deployable pulse sensor - S

T2 Classic distinguishes the deployable pulse sensor from the motion sensor: pulse has larger LOS-dependent detection, motion is shorter and movement-based. Current Anabatic has the mast and the motion sensor, but not the classic deployable pulse sensor pack.

Suggested role:

- longer range than motion but LOS/occlusion constrained,
- detects stationary and moving hostiles,
- cloak and jammer counterplay,
- fragile and visually subtle,
- limited per player/team,
- especially valuable along cap routes.

This is high value because it expands the existing intel game with little conceptual duplication.

#### 2.4 Camera grenade or camera pack - A

T1/T2 cameras stick to terrain or structures and provide remote views. Good uses in Anabatic:

- scout a generator room before committing,
- watch a flag stand while roaming,
- pair with satchel or remote strikes,
- feed a small camera viewport in the tactical map,
- give defenders something more interactive than passive sensor pings.

Camera feeds cost bandwidth and client UI complexity, so start with one active camera view and low-resolution rendering or periodic snapshots.

#### 2.5 Ping, waypoint, and task system - S

Before adding a commander role, add lightweight team coordination:

- contextual ping: enemy, asset, repair, defend, attack, escort, route,
- one active personal waypoint,
- squad or team visible objective pings,
- optional accept/complete acknowledgements,
- expire quickly and rate-limit aggressively,
- bots can read major tasks as objective hints.

This fits browser drop-in play better than a rigid commander hierarchy.

#### 2.6 Commander role - B

The full T2 command circuit includes asset health, sensor coverage, waypoints, orders, remote camera views, and remote turret control. A real commander seat could be valuable in large organized rooms, but casual browser players rarely obey hierarchy.

If built, make it opt-in and non-exclusive:

- any player can open the tactical map,
- commander is a temporary volunteer or vote role,
- commander pings are visually stronger, not mandatory,
- no commander-only access to critical information,
- remote turret control is a later feature, not a launch requirement.

#### 2.7 Remote turret control - B

Command-circuit turret control is iconic and technically interesting. It is also easy to make overpowered or frustrating. If implemented:

- occupy the controlling player in first person or map view,
- inherit turret weaknesses and power state,
- limited traverse and ammunition/heat,
- clear enemy counterplay,
- bots do not need to use it in the first version.

### 3. Packs, armor, and role equipment

#### 3.1 Non-deployable backpack identities - A

The structural slot already exists: the loadout has a dedicated PACK picker, remembered per armor tier, and today it means "which deployable kind do I carry on the deploy key?" That is useful, but it is not the classic Tribes backpack ecosystem. The missing content is non-deployable pack identity, not the slot itself.

The right direction is to broaden the existing slot's semantics, not add a second backpack slot or duplicate deployables that already exist there.

Candidate non-deployable packs:

- **Energy pack** - faster energy regeneration or larger effective jet budget. Directly affects movement, so it is the most Tribes-important pack.
- **Repair pack** - hands-free repair aura, stronger object repair at an energy cost, or a passive complement to the existing repair sidearm. Do not make it a second identical repair beam.
- **Ammo pack** - larger belt/ammo reserve. Low excitement unless ammo pools become common, but useful if belt pressure becomes a core base-war constraint.
- **Shield pack** - the current shield channel migrated into equipment form.
- **Cloak pack** - the current cloak channel migrated into equipment form.
- **Personal sensor jammer pack** - mobile anti-pulse bubble, distinct from the static jammer deployable already selectable in the pack slot.
- **Camera pack** - deployable remote camera access, if cameras become more than a one-off belt grenade.
- **Barrel packs** - modify or reconfigure turrets through a technician interaction rather than acting as inventory clutter.

Existing deployable choices should remain deployable choices. A turret pack, mine pack, motion-sensor pack, jammer deployable, healing pad, beacon, hopper, and similar items are already represented by the current PACK picker; do not implement them again as parallel classics. New deployable kinds such as pulse sensor or true remote inventory station can simply join that picker.

Best pilot set: energy, repair, personal jammer. They are readable, mutually exclusive, and create movement/support/infiltration identities without forcing the whole T2 pack catalog at once.

#### 3.2 Resolve Q-skill versus pack overlap - S prerequisite

Before non-deployable packs, decide what the Q slot means. Options:

1. **Packs replace some Q skills.** Cloak/shield/medkit become equipment; Q remains movement tricks only.
2. **Q skills remain powers; packs are additional passive/utility equipment.** Higher power budget, more complexity.
3. **Mode-scoped.** Quickplay keeps fantasy skills; base-war rooms use physical packs.

The third option is the least destructive. The second risks turning every loadout into a stacked superhero. The first is the purest Tribes port but removes content players already know.

#### 3.3 Role presets rather than fixed classes - A

Tribes Ascend's nine classes are not necessary. Anabatic already has armor tiers, perks, weapon kits, skills, and belt/deployable choices. The useful content is curated presets:

- Pathfinder-style capper/chaser: light, speed energy economy, disc/chain/grenade or close equivalent.
- Sentinel-style sniper: light, rail/laser, motion/pulse sensor, jammer or energy.
- Infiltrator: light or medium, cloak/jammer, satchel, shocklance/ELF.
- Raider/Soldier offense: medium, spinfusor/chain/GL, concussion or grenade.
- Technician/Engineer: medium, repair, deployables, inventory/pulse sensor.
- Heavy offense/Juggernaut: heavy, mortar/MRV/howitzer, spam and siege.
- Heavy on flag/Doombringer: heavy, chaingun/autocannon, mines, shield/barrier.
- Pilot/driver: medium or light, repair/energy, vehicle-oriented utility.

These should be editable named loadouts, not locked progression classes. They teach roles and preserve the game's flexible system.

#### 3.4 Backpack and role silhouettes - B

The pack slot exists in the loadout but not on the body. If non-deployable packs arrive, they need readable silhouettes. A jammer, energy pack, repair pack, inventory pack, or deployable station should change the back profile. This is not cosmetic fluff; it is combat information. In Tribes, reading armor and equipment at distance is part of the skill.

### 4. Weapons and utility ordnance

The arsenal is already saturated. Future weapons should be systemic utility, counterplay, or movement interaction. Avoid adding another gun whose only pitch is a different damage-per-second curve.

#### 4.1 ELF projector - S

The T1 ELF gun is a sustained lightning projector that drains energy. T2 also uses ELF behavior on turrets. Anabatic already has a hitscan Lightning Gun, but that weapon is a damage hose, not an energy-control tool; EMP/concussion effects are discrete bursts rather than a sustained counter-beam. ELF is uniquely valuable because energy is already the movement economy.

Possible rules:

- low direct damage,
- drains target jet energy on contact,
- drains vehicle energy once vehicles exist,
- interferes with cloak/shield channels,
- can disable or weaken powered assets rather than destroy them,
- short or mid range, clear beam audio/visual,
- heavy energy cost to the user.

This creates anti-capper and anti-air counterplay without making the weapon a frag hose. It also makes energy pack choice meaningful.

#### 4.2 Handheld laser designator - S/A

T1/T2 targeting lasers are sustained tools that mark targets. In T2 the targeting laser is deliberately ubiquitous: it does not count against the normal weapon-slot cap, and station loadouts grant it as miscellaneous standard kit rather than as one of the selectable primary weapons. Anabatic already has a targeting beacon deployable, but the handheld version creates coordinated team fire:

- paint a player, vehicle, asset, or terrain point,
- painted targets appear on team tactical map,
- mortars/artillery get a shared aim point,
- lock-on missiles require paint or self-lock once those exist,
- designator consumes energy and exposes the user,
- visible beam gives counterplay.

This is high-value because it turns existing mortar/howitzer spam into coordinated skill play instead of random bombardment.

#### 4.3 Lock-on missile launcher - A

The existing `MissileLauncher` is a classic straight-flying RPG, not the iconic Tribes anti-air missile. A true lock-on launcher should only arrive with or just before vehicles.

Suggested constraints:

- lock primarily against vehicles, turrets, or high-energy jetting targets,
- long lock time and clear warning,
- flare or jammer countermeasure,
- dumbfire mode with lower reward,
- poor infantry duelling performance,
- limited ammunition or station resupply.

Do not copy T2's most frustrating player-lock behavior blindly. The goal is vehicle counterplay, not deleting skiers.

#### 4.4 Camera grenade - A

If the camera network exists, a thrown camera is cheaper than a full camera pack. It can stick to walls, terrain, or structures and time out. This is utility content that fits the existing belt economy.

#### 4.5 Flare countermeasure - B/A with missiles

T2 uses flares as missile counterplay. Only build this once lock-on missiles exist. It is a good belt item because it creates an equipment decision: offensive grenade versus defensive countermeasure.

#### 4.6 Flash/whiteout grenade - C/B

Iconic but dangerous in a browser game. Flash effects are accessibility-hostile and easy to abuse. If included, make it a sensor/vision disruption rather than a full-screen blind, or keep it out entirely.

#### 4.7 T1 laser rifle as energy sniper - B/C

Anabatic already has railgun/laser precision weapons. A separate T1 laser rifle is redundant unless its identity is energy-as-ammo. Better option: apply a per-shot energy cost or charge mechanic to a variant of the railgun rather than adding another sniper row.

#### 4.8 Shocklance completion - B

The current shocklance is present but explicitly lacks the deeper energy and infiltration economy. Future polish:

- T2-style energy cost on a successful hit,
- decide whether an Ascend-style rear-arc bonus belongs at all; T2 Classic does not use one,
- weaker frontal duelling if the rear-arc version is chosen,
- cloak/jammer infiltration synergy,
- distinct pullout punishment.

This is completion of existing content, not a new weapon slot.

#### 4.9 Spinfusor and mortar variants - C/B

Light/heavy discs, fast discs, bouncing discs, fusion mortars, and direct-vs-splash variants can be useful, but Anabatic already has disc, fast disc, belt disc, mortar, MRV, howitzer, and many adjacent shells. Only add variants when they fill a clear armor or role hole.

### 5. Vehicles

Vehicles are the largest missing Tribes pillar and also the largest risk. They should not be treated as one feature called "vehicles." Each vehicle is a balance object, a physics object, a UI object, a netcode object, and a map-design requirement.

#### 5.1 Vehicle support layer - S prerequisite

Before any roster expansion, the first pilot needs the full support seam:

- vehicle entity wire kind and interpolation,
- enter/exit rules and seat ownership,
- driver input forwarding and server authority,
- vehicle hp/energy/damage/destruction,
- collision and ramming rules,
- eject velocity inheritance,
- passenger body behavior,
- vehicle pad or spawn authorization,
- per-team cap/respawn/credit/cooldown decision,
- bot awareness at minimum, bot driving later,
- tactical map icon and sensor interaction,
- explosive wreck and debris rules.

One vehicle done completely is worth more than five half-mounted models.

#### 5.2 Wildcat-style grav cycle - S first vehicle

The best first vehicle is the unarmed one-seat ground speeder.

Why first:

- closest to existing skiing and terrain movement,
- no turret or passenger problem,
- clear role: scout, capper transport, rapid repositioning,
- low direct combat power,
- tests vehicle entry, driving, collision, damage, ejection, and map flow,
- naturally creates spectacular crashes, which fits Anabatic.

Design constraints:

- fast but fragile,
- poor armor protection,
- driver exposed or semi-exposed,
- terrain skill remains important,
- collision damage capped enough to avoid cheap roadkill meta,
- flag interaction decided explicitly: either no carrying while driving or slow/fragile enough that it is a gamble.

#### 5.3 Beowulf-style hover tank - A second vehicle

A two-seat hover tank is the best second vehicle because it introduces multi-crew play without flight:

- driver plus gunner,
- chaingun or autocannon secondary,
- mortar/cannon main gun,
- slow and durable,
- strong against base assets and ground pushes,
- vulnerable to infantry boarding, ELF, missiles, and concentrated mortar fire.

It also tests asymmetric seat controls and server-side turret aiming.

#### 5.4 Shrike-style fighter - A/B third vehicle

The Shrike is iconic but dangerous. It is fast, airborne, armed, and notoriously capable of ram kills in T2. It should come only after:

- ground vehicle netcode works,
- anti-air tools exist,
- tactical map and sensor contact rules exist,
- collision/ramming is capped,
- map airspace and out-of-bounds rules are designed.

Role:

- one-seat scout/fighter,
- twin energy blasters,
- strong interception and sensor extension,
- fragile under focused fire,
- energy shared between thrust and weapons,
- not a permanent personal taxi.

#### 5.5 Havoc-style transport - B

A team transport creates real squad moments:

- pilot plus multiple passengers,
- passengers can use personal weapons or protected seats depending on design,
- tailgunner optional,
- slow, large, and vulnerable,
- ideal for organized raids and heavy armor insertion.

This is socially valuable but expensive because passenger seats, protected mounts, personal weapon use, and exit placement all multiply edge cases.

#### 5.6 Thundersword-style bomber - B

A bomber is a base-attack content machine:

- pilot,
- bombardier or bomb release mode,
- tailgunner optional,
- heavy area damage against assets,
- vulnerable to fighters, AA, and sensors.

It should be rare and expensive because unrestricted bombing degenerates into spawn/asset spam. It also depends on anti-air and vehicle counterplay being real.

#### 5.7 Jericho-style mobile base - B/A late

The mobile base is one of the best Tribes ideas because it turns vehicles into territory:

- slow heavily shielded driver-only platform while mobile,
- deploys on suitable terrain,
- deployment reveals or unfolds inventory station, missile turret, jammer, possibly spawn or teleport support,
- creates a forward raid camp,
- high cost/cooldown and big announce presence.

This is not an early vehicle. It becomes excellent only after inventory stations, sensor jamming, base power, and Siege/Defend-and-Destroy exist.

#### 5.8 T1 personnel carriers - C/B

T1 has light/heavy personnel carrier concepts. They may be cheaper visual references than T2 vehicles, but they overlap with grav cycle and Havoc. Use them only if art direction benefits, not because the checklist says so.

#### 5.9 Vehicle pads, garages, and vehicle stations - A

Vehicles need physical infrastructure:

- vehicle pad spawn and respawn timer,
- station UI or quick-use purchase/claim,
- team ownership and power dependence,
- pad destruction/disable/repair,
- vehicle inventory limits,
- forward vehicle pad as a deployable or captured asset,
- tactical map vehicle status.

Without infrastructure, vehicles are menu spawn gimmicks.

#### 5.10 Vehicle counterplay package - S with first armed vehicle

Vehicles need an ecosystem, not just hulls:

- ELF drain,
- lock-on missiles,
- base AA turret barrel,
- sensor detection,
- jammer/flare counterplay,
- mine/satchel/tether interactions,
- projectile inheritance and shell collision verified against moving hulls,
- roadkill damage cap or shielding rule.

Skipping this is how vehicles dominate or become unusable.

### 6. Modes and match structures

Anabatic already has many modes. The future should favor modes that use systems current modes do not.

#### 6.1 Siege - S after inventory/power depth

T2 Siege is asymmetric assault:

- one team defends a base control switch,
- attackers try to touch/capture it,
- round ends on capture or time,
- teams swap sides,
- the faster attacker wins.

This is arguably the best future mode because it uses almost every missing and existing system: generators, inventory stations, sensors, repair, deployables, vehicles, infiltration, base layout, and team roles.

Implementation pilot:

- one purpose-built compound map,
- no vehicles at first,
- one control switch,
- authored spawn waves,
- two short rounds,
- bot attackers/defenders understand the switch,
- power grid matters but is not mandatory for the first rules test.

#### 6.2 Defend and Destroy - S/A

T1 Defend and Destroy uses destructible static objectives inside each base. It is a natural fit because Anabatic already has destructible/repairable generators, sensors, turrets, and stations.

Possible structure:

- each team has 3 to 5 critical assets,
- destroying enemy assets scores points or opens the final objective,
- repair/restoration creates defender counterplay,
- assets are blast-damage only or have weapon-type resistances,
- end condition tied to objective destruction rather than raw kills.

This mode can pilot before Siege because it does not require a control-switch ownership flip.

#### 6.3 Capture and Hold classic - A

Classic C&H uses tower or bunker switches. Holding a switch scores over time and can transfer surrounding assets. It overlaps with Anabatic's lattice conquest, but the feel is different:

- conquest is territorial lattice expansion,
- C&H is discrete asset ownership and defense,
- control switches can move turrets, stations, sensors, and spawn access between teams.

Build only after ownership flips exist. Otherwise it is just a weaker conquest clone.

#### 6.4 Find and Retrieve - A/S cheap mode

T1 Find and Retrieve scatters neutral flags or objectives and rewards returning them to a base or empty stand. It is a good low-cost addition because it can reuse the existing flag/pickup/team-spawn machinery.

Why it fits Anabatic:

- movement-first,
- low rules burden,
- works at low player count,
- produces chaotic multi-route chases,
- can use creature-carried or wildlife-guarded objectives for a native twist.

#### 6.5 Hunters exact variant - B/C

Hunters drops flags on kills; carriers collect multiple flags and score nonlinearly by returning them to a nexus. Anabatic's headhunt already captures much of this risk loop with held tokens and corpse scatter.

Only implement exact Hunters if the nexus-banking rule creates a distinct pattern:

- one central bank location instead of automatic pickup scoring,
- bigger rewards for hoarding,
- team-pooling variant,
- visibility of carried hoards,
- routes and intercepts around the nexus.

Otherwise this is redundant.

#### 6.6 LakRabbit - A

Rabbit already exists. LakRabbit is the community version that emphasizes stylish damage and midair hits rather than passive flag holding. It is very aligned with Anabatic's clip culture.

Possible scoring:

- large bonuses for midair directs,
- smaller carrier survival ticks,
- damage-type or weapon-specific bonuses,
- bouncy or nonlethal out-of-bounds,
- rapid rotation after rabbit death,
- highlight auto-detection built in.

This is a mode variant, not a new ruleset from scratch.

#### 6.7 CTF Blitz - B/A cheap variant

CTF Blitz moves the flag stand after each capture or periodically. It is cheap because the flag system already exists, but it creates fresh routes and reduces static base solving. It can also expose weak map design quickly.

#### 6.8 Arena - B

Small-team round-based elimination or limited-respawn arena is valuable for organized play, duels, and warmups. It does not need base infrastructure. Use existing duel and arena boundary work as the base.

#### 6.9 Vehicle escort or convoy - B/A after vehicles

Once transports and tanks exist:

- escort a slow vehicle or payload across the map,
- attackers destroy/disable it,
- defenders repair it at stops,
- vehicle route creates predictable fights,
- skiing attackers intercept while defenders screen.

Do not make it a generic payload clone; make the vehicle itself meaningful and physically vulnerable.

#### 6.10 Routes, races, and time trials - S/A non-combat content

Tribes culture is built on movement practice. This is a very good fit for Anabatic because it helps onboarding without throwing new players into veteran aim duels.

Possible content:

- authored ski gates/checkpoint routes,
- leaderboard ghosts,
- capper route practice with a real flag stand,
- racing mode using grav cycles later,
- medal times per map,
- route sharing and weekly seeds,
- replay embeds for top runs.

This is both content and tutorialization.

#### 6.11 PUG role templates - B/A competitive social content

The existing 7v7 PUG guide already names roles: heavy on flag, light/medium defense, sniper, offense, capper. Future content could turn that into match structure:

- role queue or volunteer slots,
- simple role icons on scoreboard/tactical map,
- role-specific objectives for bots,
- post-match role stats,
- draft or captain mode later.

This is social/systems content, not a mode by itself.

### 7. Maps, bases, and environmental content

The catalog is already large. Future map value is not "more maps"; it is maps that expose missing systems.

#### 7.1 Base-compound archetypes - S

A real Tribes base needs functional spaces, not just decorative walls:

- generator room with entrances, cover, repair access, and sightline tradeoffs,
- inventory station bay,
- sensor mast or radar high point,
- turret emplacements with blind spots,
- vehicle pad/garage later,
- flag stand with ski-through approach lanes,
- interior corridors large enough for light/medium/heavy silhouettes,
- controlled doors or forcefields,
- exterior standoff positions and counter-sniping lanes.

`bastion` and `raindance` already move in this direction. Future compounds should be authored around modes rather than as static set dressing.

#### 7.2 Vehicle-ready terrain - A

Vehicles need:

- broad valleys and traversable slopes,
- landing and turning space,
- jump/ridge interactions that reward skill,
- vehicle-proof interior spaces so infantry can escape,
- anti-air sightlines,
- roads or natural lanes without making skiing irrelevant,
- water/ice/lava edge cases explicitly designed.

Do not simply spawn vehicles on every existing CTF map.

#### 7.3 Objective towers and switch bunkers - A

Capture and Hold and Siege need reusable objective architecture:

- tower switch with vertical defense,
- bunker switch with close combat,
- bridge control point,
- underground power relay,
- exposed sensor/control mast,
- destructible barricades.

These can be modular map-spec structures rather than bespoke meshes every time.

#### 7.4 Movement-readable environmental hazards - B/A

Environmental variety should serve movement and visibility:

- low-gravity pockets or maps,
- ice friction zones,
- strong wind fields,
- lava/heat floors,
- deep water crossings,
- storm/night visibility constraints,
- moving weather fronts that alter sensor lines,
- vertical canyon up/down drafts.

Avoid random visual noise that hides projectiles or makes skiing unreadable.

#### 7.5 Interactive movement geometry - A

Already partially present through jump pads. More possibilities:

- ski gates that reward speed,
- route rings/checkpoints,
- angled launch ramps,
- momentum-preserving teleporters,
- team-controlled bridges or shortcuts,
- destructible ice/rock bridges,
- vehicle jump ramps.

This is Anabatic-native Tribes content because it makes movement itself the reward.

#### 7.6 Licensing-safe homage maps - S rule

T1/T2 map ports are useful references, but future original maps should borrow structure, not art or naming. Extract what matters: base distance, approach lanes, standoff positions, tower shapes, valley relief, route timing. Do not ship copied assets or trade-dress-heavy recreations as original content.

### 8. Creature and PvE content unique to Anabatic

This is where the market-analysis warning matters most. Anabatic should not become a museum-quality Tribes clone. Its differentiator is that the world is alive even with one player.

#### 8.1 Creature raids on base infrastructure - S/A

Creatures already bite deployables. Extend this into authored ecological pressure:

- wildlife attacks generators or sensors,
- creature waves force defenders to repair,
- jammer/stealth interactions with creature detection,
- base power attracting or repelling certain species,
- third-party creature interference during raids.

This creates memorable chaos no Tribes clone has.

#### 8.2 Creature nests and objective resources - A

Neutral creature nests can guard crystals, nuggets, flags, or temporary buffs:

- clear a nest to access a forward resupply cache,
- destroy eggs to reduce future waves,
- steal a creature egg/objective and carry it like a flag,
- use wildlife zones as route hazards.

#### 8.3 Cooperative PvE siege defense - A/B

The current wave director is ambient solo/offline pressure. The future mode is different: players defend a powered base against escalating creature waves as an explicit objective, using turrets, stations, repair, generator power, and deployables. This is more Anabatic-native than copying another PvP mode, and it gives solo/duo players a reason to care about base infrastructure.

#### 8.4 Wildlife-aware sensors - B

Sensor gameplay can become stranger and more readable if wildlife interacts with it:

- cheap sensors ping wildlife as noise,
- upgraded/base sensors filter them,
- predators trigger motion sensors,
- jammed wildlife behavior changes,
- sensor operators learn to distinguish contacts.

This is only worth doing if it stays readable; noise for its own sake is bad.

#### 8.5 Creature-assisted or creature-hazard routes - B/A

Movement comedy opportunity:

- bouncing off large creatures as improvised route tech,
- creatures guarding cap routes,
- predators disrupting vehicle lanes,
- tame/friendly creature deployables beyond hopper,
- temporary creature mount only if it does not become a vehicle-system bypass.

This is dangerous but highly clip-worthy.

### 9. Meta, social, and retention content

#### 9.1 Highlight library expansion - S

The strategy doc identifies this as a potential killer feature, and the reasoning is still strong. Important correction: the first product loop already exists. Projectile hits are auto-detected against a session-relative bar, compact demo clips extract into a persistent local vault, clips upload/list through server endpoints, the in-game panel browses top/recent/extracted shots, MP4/WebM export exists, and server-hosted clips can copy `/clips/<file>` share links.

The future content is expansion and productization, not creation:

- detect more than projectile shots: flag saves, fast caps, multi-kills, repair saves, vehicle moments later, creature chaos, absurd physics chains,
- stronger event metadata and thumbnails,
- durable per-player public galleries once identity exists,
- a real public web index rather than only in-game browsing/deep links,
- filters by weapon, mode, map, player, event type, and score,
- weekly best-shot boards and seasonal collections,
- moderation/reporting/retention controls for public uploads,
- one-click vertical crop or social-format export.

This remains more valuable than another weapon because every improvement compounds an existing automated marketing machine.

#### 9.2 Route ghosts and replay learning - A/S

Use demos for teaching. The verified demo leaderboard already proves submissions can be authenticated and recomputed, but it currently measures combat outcomes rather than movement lines. Extend that substrate toward:

- watch a top capper's route ghost,
- compare split times,
- follow a recommended route line,
- inspect missed speed points,
- race your own ghost,
- download/share route demos.

This converts expert Tribes culture into onboarding instead of gatekeeping.

#### 9.3 Role-aware scoreboard and match stats - S/A

Tribes matches are not only kills. Track and display:

- flag grabs, captures, returns, carrier kills,
- stand defense and offense time,
- generator damage/destruction/defense,
- repairs and repair amount,
- sensor deploys and intel assists,
- laser-designated assists,
- vehicle damage/destroy/escort,
- fastest routes and top speed,
- midair directs and airtime damage.

This gives non-fragging players visible credit.

#### 9.4 Voice-pack contextual depth - B/A

The VGS tradition is already present as a substantial static catalog: a chord menu, scoped chat lines, printed chord prefixes, robot speech, bot chatter, and an optional typed-chat TTS toggle. The catalog even anticipates generators, sensors, vehicles, and target painting. The missing content is battlefield context and production quality:

- context-sensitive lines for repair, incoming capper, generator down, flag status, sensor contact, and asset lost,
- automatic but rate-limited callouts triggered by objective events,
- a stronger original voice identity rather than the current utility robot stand-in,
- captions/text feed retained as the accessibility baseline,
- per-line cooldowns, flood protection, and muting that remain strict,
- command-map/ping integration so a callout can carry a position.

Do not copy recorded Tribes audio. Expand the original voice system with the same rapid-callout utility.

#### 9.5 Cosmetic progression - A

The strategy doc is right to prefer cosmetics over power progression:

- armor skins,
- ski/jet trails,
- projectile trails,
- flag-carrier auras,
- creature skins or hats,
- repair beam colors,
- base-decoration banners,
- vehicle paint later,
- highlight profile frames.

No weapon stat unlocks, no paid power, no grind wall around loadout variety.

#### 9.6 Custom rooms and mutators - A/B

Some of this already exists: hosted rooms can choose mode/map/bot count and expose creature/ball, instagib, gun-game, and igun toggles. The room-creation wire also supports a creation-time perk-slot cap, although the lobby does not yet surface every rules knob. The expansion is to make mutators more systematic and legible:

- gravity/energy/speed presets,
- weapon whitelist rooms,
- deployable-only or technician wars,
- no-skills toggles now and no-vehicles toggles once vehicles exist,
- rabbit/lak scoring knobs,
- richer bot density, species mix, and role mix controls,
- base-health/power-rate knobs,
- community map seeds and rotations,
- shareable named preset bundles.

These should remain explicit room labels so players know what they are joining. Avoid an unchecked matrix of incompatible knobs; curate combinations that produce real modes.

### 10. Systems intentionally not recommended

These are real Tribes/Tribes Ascend ideas that are poor fits or poor next steps.

1. **Nine fixed Ascend classes.** Anabatic already has flexible armor plus kits. Fixed classes would reduce expression and recreate an unlock-grind problem.
2. **Pre-OOTB in-match credit escalation with orbital strikes, tactical strikes, supply drops, and base upgrades.** Ascend's own OOTB update removed these along with credits. They add noise and snowballing, and they compete with the readable projectile duel.
3. **Paid or grind-locked power progression.** It violates the instant-access browser promise and creates balance debt.
4. **More redundant DPS weapons.** The arsenal is already broad enough that registration and balance are costs. Utility gaps matter more.
5. **The full vehicle fleet at once.** Vehicles are a system layer. Fleet-first development guarantees shallow, buggy vehicles.
6. **64 to 128 player battles as a content goal.** Scale is infrastructure, not content. It should follow interest management, vehicles, and stable 32-player rooms, not precede them.
7. **Freeform base building.** Anabatic already has deployables. A full build system would compete with Fortnite-like games and explode the collision/authority surface.
8. **Exact copied T1/T2 assets, audio, or names as permanent identity.** Useful as reference and internal homage, not as the shipping brand.
9. **Commander-only critical information.** Browser drop-in players need shared legible intel. A commander can amplify coordination but should not own the map.
10. **Full-screen blinding effects.** Accessibility and clip readability matter more than faithfully porting whiteout spam.

## Recommended build order

This order maximizes interaction gain per risk. It is not a promise of dates.

### Phase 1: make existing base infrastructure playable

1. **Tactical-map depth plus ping/waypoint layer.** Uses the existing command-map surface and server intel, helps every mode, no physics risk.
2. **True inventory station pilot on one base map.** Decide station-only versus free-loadout rules explicitly.
3. **Repair scoring, asset status, and technician preset.** Turns existing repair into a visible role.
4. **Deployable pulse sensor.** Completes the basic sensor triangle with motion and jammer.

### Phase 2: make the grid worth attacking

5. **Defend and Destroy pilot.** Uses destructible/repairable authored assets without needing ownership transfer.
6. **Asset ownership flip primitive.** Required for meaningful Capture and Hold and deeper Siege.
7. **Siege pilot.** The strongest full Tribes objective mode once inventory, repair, power, and sensors are live.
8. **Forcefields/doors/control-linked base spaces.** Add only where they create infiltration decisions.

### Phase 3: add systemic weapons, not DPS bloat

9. **ELF projector.** Movement-energy counterplay, anti-air foundation, asset disable potential.
10. **Handheld laser designator.** Coordinated mortar/artillery play and tactical-map target sharing.
11. **Shocklance completion.** Finish the existing weapon's identity.
12. **Camera grenade.** Intel scouting once camera UI exists.

### Phase 4: vehicles in strict order

13. **Vehicle support layer plus Wildcat-style grav cycle.** One unarmed ground vehicle first.
14. **Vehicle counterplay package.** AA barrel, lock-on rules, ELF interaction, sensor/vehicle integration.
15. **Beowulf-style tank.** Multi-crew and armed ground combat.
16. **Shrike-style fighter.** Only after anti-air and ramming rules are proven.
17. **Transport, bomber, and mobile base.** Late, high-cost, high-value organized-play content.

### Phase 5: deepen modes and social loops

18. **Find and Retrieve.** Cheap movement-first mode that can ship earlier if needed.
19. **LakRabbit variant.** Clip-friendly scoring on top of existing rabbit.
20. **Capture and Hold classic.** Only after control-switch asset ownership is real.
21. **Routes, ghosts, races, and capper practice.** Movement culture as onboarding.
22. **Highlight expansion and public web gallery.** Build on the existing auto-clip/share system; it is a marketing feature, not gameplay depth, and need not wait for phase 5 if resources allow.
23. **PvE siege defense and creature/base interactions.** The Anabatic-native use of all this infrastructure.

## Smallest coherent content packs

If the goal is shippable drops rather than a long wishlist, these are coherent bundles.

### Pack A: Command Circuit Lite

- command-map upgrade: roles, assets, contact freshness, objectives,
- team pings/waypoints,
- asset health icons,
- sensor coverage display,
- deployable pulse sensor.

Why it coheres: it turns existing sensor and base systems into player-visible gameplay.

### Pack B: Inventory War

- true inventory station,
- station-use rules,
- forward inventory upgrade for the existing deployable pad or a distinct remote inventory pad,
- refill/repair interactions,
- technician loadout preset,
- repair scoring.

Why it coheres: it makes bases places you fight for, not just spawn decoration.

### Pack C: Base Raid Mode

- Defend and Destroy rules,
- generator/sensor/turret objectives,
- asset damage/destroy/repair score,
- announcer and tactical map integration,
- one purpose-built compound map.

Why it coheres: it immediately uses the infrastructure from Pack B without needing vehicles.

### Pack D: Infiltration Tools

- ELF projector,
- camera grenade,
- sensor jammer pack or revised jammer identity,
- shocklance completion,
- intel legibility and jammer-readability pass.

Why it coheres: stealth and intel counterplay become a real role instead of cloak being a generic magic skill.

### Pack E: Wildcat

- vehicle entity/input/authority seam,
- vehicle pad,
- one unarmed grav cycle,
- eject/crash/damage rules,
- tactical map and sensor integration,
- one vehicle-ready map variant.

Why it coheres: smallest vehicle release that proves the entire vehicle layer.

### Pack F: Siege

- control switch,
- two-round attack/defend,
- ownership/power interactions,
- spawn control,
- authored siege compound,
- bot objectives.

Why it coheres: this is the flagship Tribes mode, but it should ride on the earlier infrastructure rather than carry it all at once.

## Validation rules for future content

Any item adopted from this menu should satisfy these checks:

1. **Movement test.** Does it create a movement decision, route decision, or speed-versus-risk tradeoff?
2. **Interaction test.** Does it interact with at least two existing systems, such as energy, sensors, power, repair, flags, creatures, or terrain?
3. **Browser accessibility test.** Can a new player understand what happened from visual/audio feedback without reading a manual?
4. **Bot test.** Can bots use it or at least react to it without bespoke cheating?
5. **Authority test.** Can the server own every interactive outcome without duplicating truth in the client?
6. **Cost test.** Does it fit the cheap-server model at realistic room sizes?
7. **Clip test.** Does it create moments worth watching in a replay or highlight?
8. **Scope test.** Is there a smallest true pilot that proves the idea before the full catalog version?

## Bottom line

The next valuable Tribes content is not another gun or another cosmetic armor tier. It is completing and exposing the infrastructure loop:

**detect -> infiltrate -> disable -> re-equip -> assault -> repair -> counterattack.**

Detection and sensor authority already exist; the player-facing loop around them does not. That means tactical-map depth, inventory station, deployable pulse sensor, sensor-coverage legibility, repair scoring, base-objective modes, and utility weapons such as ELF and the laser designator before a large vehicle fleet. Vehicles should start with the unarmed grav cycle because it is the smallest complete proof of the vehicle layer.

Anabatic should borrow Tribes' systems, not its exact bulk. The strongest future version is still the market-analysis thesis: Tribes movement comedy in a URL, with creatures and bots keeping the world alive, and base warfare added only where it multiplies movement and team roles.
