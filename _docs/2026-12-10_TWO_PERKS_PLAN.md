# Two-perk loadouts - implementation plan

2026-12-10. Players pick PERK 1 + PERK 2 instead of one perk. Investigation
verdict: wide but shallow. The perk system is already table-driven -
`shared/perks.ts` owns every modifier, and all consumers read
`perkMods(id)` at point of use. Nothing in the sim hard-codes "one perk",
so gameplay logic barely changes; the work is wire/state plumbing
duplication plus UI.

## Layout target

```
KIT row 2:  SIDEARM   BELT    PACK
KIT row 3:  SKILL     PERK 1  PERK 2
```

## Design decisions (settle before coding)

1. **Merge rule**: multiplicative fields multiply, additive fields add,
   "0 = off" numeric fields take the max, linger/ramp multipliers multiply.
   Since each mod field is owned by at most 1-2 perks, real conflicts are
   rare and the rule only matters for them.
2. **No pair bans at ship time.** sharpshooter+bombardier cancels into
   mush (player's loss, their choice). Synergy stacks (chambered+slugger,
   juggernaut+plated, jumpstart+lightfoot) ship open - Tribes tradition is
   free-form inventory. Tune later if a combo dominates; banning pairs in
   validation is a one-line follow-up, not part of this diff.
3. **Same-perk pick SWAPS the slots** - same UX as weapon slots
   (playerLoadout.ts:485 "picking a weapon that's already equipped
   elsewhere swaps the slots instead of duplicating it"). Picking the
   perk the other slot already holds exchanges the two picks rather
   than refusing or no-oping - reordering your slots is a legitimate
   edit, since slot 1 is the primary/announced one. No list exclusion
   needed; the lists stay fully clickable. Server-side no special
   validation needed either: duplicate perks in one life are impossible
   by construction of the client, and even if a hand-crafted packet
   sends the same id twice, the merge would double-dip - so wire
   validation still collapses exact duplicates (perk2 === perk ->
   perk2 = 'none') as a belt line, same as the weapon tier gates.
4. **`none` means empty slot** - perk2 defaults to `none` everywhere, so
   every existing player/bot/test keeps working unchanged.
5. **Perk-count is a room modifier from day one** - because perk2 is
   optional-by-default everywhere, a per-room cap costs almost nothing
   and rides the EXISTING RoomMods seam (instagib/gungame precedent):
   - `RoomMods` in shared/protocol.ts gains `perkSlots?: number` (0/1/2,
     default/absent = 2). Creation-time mod on join/switchRoom, exactly
     like `instagib`.
   - `RoomFactory.gateMods` normalizes it; `gameState` broadcasts it so
     the client knows the room rules.
   - Loadout menu: cap 1 hides the PERK 2 cell, cap 0 hides both - same
     `kitLocked` display machinery instagib already uses, no new UI
     concepts.
   - Wire validation: server drops perk picks beyond the cap (perk2
     clamped to 'none' at cap 1, both dropped at cap 0) - hand-crafted
     packets can't smuggle a second perk into a 1-perk room.
   Custom-game admins then pick 0/1/2 perks per room with zero extra
   plumbing - the cap is data, not code. This is NOT a future
   extensibility promise, it is the cheapest way to build the feature:
   the clamp IS the validation, and single-perk rooms give us a
   rollback/migration story for free.

## Step 1 - shared/perks.ts: merge helper

Add `mergeMods(a: PerkMods, b: PerkMods): PerkMods` with documented
per-field semantics:

- multiply: jetDrain, jetRegen, energyRegen, directDamage, aoeRadius,
  knockbackTaken, healBoost, selfDamage, energyMax, pickupRadius,
  intelLinger
- add: damageResist, maxHealth, meleeHeal, regen, regenRamp, fallSoak,
  jumpstart
- max (single-owner "0/1 = off" behaviors): hpPlating (take min-nonzero
  divisor - smaller divisor = stronger), projSpeedCap (min nonzero),
  singleChamber (max), flyRamp (max), platingPer (min nonzero)

Then widen the entry point: `perkMods(id, id2?)` merges when a second id
is passed. Every existing single-arg call is untouched and behavior
identical - this is what keeps the diff shallow.

Careful with `platingPer`/`hpPlating`/`projSpeedCap` divisor-style fields:
they are divisors/caps where smaller is stronger, so "add" or "max" is
wrong - use min-nonzero. Zero means off and must not win the min.

`mergeChamber` still ORs weapon-intrinsic chambered behavior on top -
it composes with the merged mods unchanged.

## Step 2 - wire + protocol

- `shared/protocol.ts`: `join` gains optional `perk2?: string`;
  `perkUpdate` becomes `{ type: 'perkUpdate'; perk: string; perk2?: string }`
  (perk stays required so old clients are interpreted as "slot 1 edit,
  slot 2 unchanged" - or send both every time, client always knows both).
  Decision: client always sends BOTH slots in every perkUpdate; server
  treats missing perk2 as 'none' only for legacy joins. Simplest correct.
- `server_bun/src/wire.ts:565-575`: validate `perk2` with the same
  `isPerkId`, drop duplicate picks (perk2 === perk -> perk2 = 'none').

Backward compatible: optional fields, old clients/bots unaffected.

## Step 3 - server state

- `types.ts:127`: `perk2: string` next to `perk`, plus `pendingPerk2?: string`
  mirroring `pendingPerk` (types.ts:146-147).
- `PlayerManager.addPlayer` (line 81): accept `perk2 = 'none'`, maxHealth
  derivation reads `perkMods(perk, perk2).maxHealth`.
- `PlayerManager` respawn banking (lines 442-458): apply `pendingPerk2`
  same as `pendingPerk`; recompute maxHealth once from the merged pair.
- `PlayerManager.applyDamage` (lines 410-415): `perkMods(target.perk,
  target.perk2)` at both read sites. Mechanical.
- `Room.ts` read sites (580, 595, 754, 967, 995, 1011): pass both ids.
  `applyClaimedPerk` (588-595) gains the pair - rejoin handoff claim.
- `SessionManager.ts` `joinLoadout` (62-72) + rejoin claim (462-472):
  read `perk2` from handshake, instagib floor logic unchanged (jumpstart
  goes in slot 1, slot 2 untouched).
- Combat consumers that read mods: `combatBlast.ts`, `CombatHandler.ts`,
  `serverAttacks.ts`, `RoomProjectiles.ts`, `projContact.ts`,
  `combatAoe.ts`, `hitLedger.ts`, `serverIntel.ts`, `botRoster.ts`,
  `moveJudge.ts`, `tickRecords.ts`, `roomSwitch.ts` - grep `perkMods(`
  server-wide and pass the pair at every site. Purely mechanical, no
  logic edits. THIS IS THE BULK OF THE DIFF - estimate 25-35 one-line
  call-site changes.

## Step 4 - client state

- `entities/playerLoadout.ts` is the armory (Player.ts delegates):
  - `perk`/`appliedPerk` each gain a `perk2`/`appliedPerk2` twin
    (lines 27-30, 86, 91, 311).
  - `mods` getter: `perkMods(appliedPerk, appliedPerk2)`.
  - gear bundle: `stringifyGear`/`parseGear` (lines 237-252) extend the
    comma format `belt,sidearm,pack,perk,skill` to
    `belt,sidearm,pack,perk,perk2,skill`. THE ONE FIDDLY SPOT: parse must
    handle both arities - detect 5-field legacy bundles (field 5 is a
    skill id, not a perk id, so `isPerkId(field5)` distinguishes cleanly)
    and treat missing perk2 as 'none'. Old saved kits migrate silently.
  - instagib floor/release (lines 198-230): unchanged - it only floors
    slot 1.
  - `setPerk` becomes slot-aware: `setPerk(p, slot)` or separate
    `setPerk2`. `settings.set('fps-perk2', ...)`. SWAP SEMANTICS: if
    the picked perk already sits in the other slot, exchange the two
    values instead of assigning - mirrors the weapon-slot precedent in
    `setLoadoutSlot` so reordering perk1/perk2 is one click, not a
    two-step dance through 'none'.
- `settings.ts`: add `'fps-perk2': string` (default `'none'`), extend the
  three `fps-gear-*` defaults to the 6-field format.
- `NetworkManager.ts`: join handshake picks up `perk2` next to
  `fps-perk` joinPick (lines 690-699); `sendPerkUpdate` (1486-1488)
  sends both slots.
- `main.ts:387-403`: handshake carries live perk2 same as perk.
- Client sim consumers: `Player.ts` respawn banking (lines 127-128,
  508, 822), `movement.ts`, `fire.ts`, `impact.ts`, `blastForce.ts` -
  all read through `player.mods` already, so most need NOTHING. Grep
  `perkMods(` client-wide for any direct call passing a raw id.

## Step 5 - loadout UI (loadoutMenu.ts)

- `mkKitCells`: move the pack cell construction into kitRowA, give row A
  the `lo-grid3` class (same as row B), drop `lo-grid2` if nothing else
  uses it.
- Add the PERK 2 cell to row B: clone the existing perk dropup block
  (lines 211-227), wired to `setPerk2`/`menuGear.perk2`.
- Slot occupancy display: keep the `markUsed` faint-tint pass (lines
  260-267) so the perk sitting in the other slot reads as "already in
  the kit" - but the option stays CLICKABLE, because picking it swaps
  the slots rather than duplicating. Same UX contract the weapon slots
  already run.
- `refreshLoadout`/`syncLoadoutDrops` drive the second drop's face.
- Kit-lock: unchanged behavior, now cleaner - row A (sidearm+belt+pack)
  hides wholesale under instagib/gun-game, row B stays live.
- Width check: perk labels are the widest chips; bar is measured not
  hardcoded, but verify no overflow at narrow window widths in the
  check.sh screenshot pass.

## Step 6 - bots

`shared/botLoadouts.ts`: optional `perk2` per archetype. Ship with
`perk2: 'none'` everywhere (schema accepts it, rosters unchanged) OR give
a couple of archetypes a flavorful second pick - cheap either way, decide
at implementation time. `botRoster.ts`/`botBrain.ts` read sites pass the
pair. `botParity.test.ts` pins loadouts and will catch any drift.

## Step 7 - tests

- `server_bun/tests/perks.test.ts`: extend with merge-rule unit tests
  (multiply vs add vs min-nonzero divisor fields, duplicate collapse,
  double-perk maxHealth derivation). This is the spec for step 1.
- Scenario tests that pin perks (`regenHeal`, `lifestealHeal`,
  `fallDamage`, `chambered`, `classSwap`, `_skiheavy`) - should pass
  unchanged since single-perk behavior is preserved by construction;
  use `chambered.test.ts` shape to add one two-perk scenario (e.g.
  regenerator+overcharge both applying in one tick).
- `protocol.test.ts`, `validation.test.ts`: wire shape for perk2.
- Client: `tsc --noEmit` + vitest catch the armory signature changes.

## Step 8 - verification

`bash _tools/check.sh` (Git Bash, not WSL). It runs bun tests because
shared/ + server_bun/ change, typechecks client, and captures the
headless screenshot because... actually scene code is untouched - do a
manual `E2E_GPU=1` loadout-menu screenshot pass or soak to eyeball the
3+3 kit rows, since green tests do not see the menu.

## Risk list

- **Gear bundle arity migration** (step 4) - the only place silent data
  corruption is possible. Legacy 5-field bundles must parse exactly as
  before. Test both arities explicitly.
- **Merge-rule edge cases** on divisor fields (platingPer, hpPlating,
  projSpeedCap) - smaller-is-stronger means naive "max" inverts the
  power. Unit-test these three fields specifically.
- **chambered + slugger interaction** - both modify projectile behavior;
  mergeChamber composes on top of merged mods, verify ramp math once in
  a scenario test.
- Width overflow of the loadout bar at narrow resolutions - visual check.

## Effort estimate

~300-500 lines of diff, 15-20 files, bulk of it mechanical call-site
edits. One agent-day including tests and verification. No architectural
risk - the change rides existing seams (perkMods lookup, pendingPerk
banking, markUsed exclusion, optional wire fields) everywhere.
