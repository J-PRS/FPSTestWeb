# Smoke Bomb (2026-12-19)

Belt item `WeaponType.SmokeBomb = 53`, cost 2 belt charges (`beltThrowCost`).
Fuse-thrown; no damage, splash, or knockback.

## Behaviour

- **Projectile:** no `terrainBounce`. First terrain or wall contact pops it.
  Player bodies do not detonate it (`armTime == maxLifetime`), so it can't be
  blocked by bodies. Max fuse 1.5s.
- **Cloud (visual, everyone):** `Explosion` with `vfx === 'smoke'`. Up to 18
  billboard puffs from a CC0 Unity Labs `WispySmoke01` 8x8 flipbook
  (`client/public/assets/vfx/wispy_smoke_8x8.png`, source in
  `client/public/ATTRIBUTION.txt`). Puffs spawn in a flattened ellipsoid
  (`spawnSmoke` in `client/src/effects/explosion.ts`), 8.4m base and spread
  so the visible edge sits outside the 10m cloak radius on purpose: wispy
  alpha reads smaller than the quad. Each puff's centre is lifted to half
  its footprint above the highest ground under it, sampled at eight points
  once at spawn. The dense middle stays clear of the dirt, and the
  transparent edges may dip into it. Pop out, lazy near-horizontal drift,
  staggered random lifetimes.
- **Cloud lifetime:** the cloud is one `Explosion` and dies when its last
  puff fades. It sets its own 30s arena backstop and is exempt from the
  48-live overdraw cap (`client/src/effects/arena.ts`), so neither the
  blast clock nor cap eviction can cut it mid-fade.
- **Cloak (server-authoritative):** `combatBlast.smokeAll` sets
  `PlayerState.smokeUntil` for the thrower and friendlies inside radius 10m.
  Skipped: dead players, enemies, flag carriers, and targets behind a wall.
- **Clearing:** any later `fire` event zeroes `smokeUntil` (Room fire handler,
  `botArsenal` for bots). No reveal window, no energy drain.
- **Reveal window:** `stealthHidden` (`shared/status.ts`) and the tick-record
  hide check the smoke grant before the 2s shoot-reveal rule, so smoke works
  right after another weapon fires. The client skips `shootReveal` and
  `lastFireAt` for smoke throws.

## Wire

- `playerCloak` edge (`tickRecords.ts`) fires on every cloak flip and is
  broadcast to the whole room, including the thrower.
- Enemies get the remote hide (`remotes.ts` `applyStatusVisuals`); friendlies
  get the ghost shimmer. The thrower gets `onCloak` (HUD `CLOAKED` plus self
  ghost). Self edges were dropped by `wireIn` before, because the local id is
  never in the remote roster; `wireIn` now passes self edges through and
  `players.ts` routes them to `PlayerStatus.setSmokeCloaked`.
- Self visuals ride the shared cloak paint path: `setSmokeCloaked` sets a
  separate `smokeCloaked` flag that `paintCloak` ORs with the energy-cloak
  toggle, so the smoke grant draws the same body ghost, HUD chip, viewmodel
  ghost and third-person cloak shell without ever setting the claim bit
  (`bits()` still reads `cloaked` only, so no energy drain). The shell and
  mend-bubble visibility sync reads the same combined state.

## Bots

Bots can roll SmokeBomb: it sits in `WILDCARD_SLOTS.belt` and in the
featherjets/overcharge kit belt alts (`shared/botLoadouts.ts`), and
`KNOWN_GAPS.weapons` no longer lists it. Doctrine lives in
`BotBrain.pickSmoke` (`shared/botBrain.ts`):

- **Hurt:** health under 40% or hit within the last 3s pops cover
  immediately, hunt or not.
- **Infiltrating:** pops while closing on the objective inside 50m, so the
  grant is already up at contact range.
- **Hunt approach:** pops when the last-seen target is 20m to beltMax away;
  inside knife range the fight is already on and firing would break the
  grant the same tick.

`BotArsenal.throwBelt` aims smoke at `smokeAim` - a point ~6m ahead along
the bot's velocity (or facing when nearly still). `lobAt` then picks
`smokeDir` instead of the hunt lob: the flat-ground pitch solve overshoots
a 6m self-aim ~3x (muzzle sits ~2.4m over the dirt, so the shell lands
15-20m out, outside the cloak radius), so smoke dives steeply and tags
terrain a few meters ahead. The weapon row also sets `inherit: 0` - the
payload is the cloak around the pop, so the shell must land where it was
thrown; half a ski run's inherited velocity would slide the cloud out of
the thrower's own radius (players benefit too: aim stays honest). Zero-payload throws also skip the
`selfBlastBlocked` march in `lobVetoed` - smoke can't self-frag, and its
10m radius always tripped the veto on a self-aimed pop. A successful belt
throw stamps `lastFireSim`/`smokeUntil` like the human fire claim, so a
cloaked bot can't keep lobbing under the grant. The ServerBots charge
gate reads `beltThrowCost(beltWt)` so smoke's 2-charge cost is honored.

## Verified

- In-game: thrower goes invisibly cloaked (HUD + third-person blue shell,
  matching the energy cloak), enemies lose the player, firing breaks it.
- `E2E_GPU=1 bun _tools/e2e/_smoketp.ts` captures third-person frames for
  smoke vs energy cloak from the same spot.
- Sim: `tests/scenarios/smokeBomb.test.ts` bot case - a smoke-belt bot's
  `throwBelt` dives, pops inside its own 10m radius, `smokeUntil` +
  `cloakHiddenOf` go true for it and a nearby ally, and a later grenade
  lob clears the grant.

## Known gaps

- Offline mode has no smoke grant; it exists only on the server.
