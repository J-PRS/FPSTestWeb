# Tipped-arrow missing blast - the chamber/loose lane race

2026-12-19. Player report: Longbow + ImpactGrenade combo (PROJVAR_TIPPED)
sometimes pays the hit but produces no explosion on direct hits.

## Symptom

Arrow connects, damage numbers / kill feed land, world stays silent - no
grenade dome, no boom. Intermittent ("sometimes"), direct hits only in
the reports.

## Root cause chain

1. The tipped variant is decided entirely server-side at shotFired
   processing time: `loadedSpawn` reads `player.loadedShell`, which is
   only set when the `loadItem` (chamber) message arrives
   (`server_bun/src/CombatHandler.ts:1346-1360`, handler at :1090).
2. `loadItem` rides the reliable lane; `shotFired` rides volatile. A
   loose within ~100ms of the chamber send can reach the server first
   -> `loadedShell` still undefined -> plain Longbow shell spawns. This
   is the documented residual in `_docs/2026-12-18_TIPPED_ARROWS.md:115`.
3. `loadItem` also drops SILENTLY (`hb('drop.loadItem')`, no reject to
   the client) when `player.weapon !== spec.into` server-side at arrival
   (weapon-switch reorder) or on `drop.loadItemFull` (belt desync). The
   client latch still believes the chamber holds.
4. A plain Longbow is `noExplosion: true`, `aoeRadius: 0` - "kinetic
   kill only: no blast, ever" (`shared/weaponRows.ts:717-727`,
   `client/src/projectiles/longbowConfig.ts:19-20`).
5. The client's predicted shell suppresses its own blast on body
   contact (`ghostBodyPop`, `client/src/game/combat/impact.ts:1074-1087`)
   and waits for the wire's real detonation. Server goes plain ->
   `payDirectHit` pays arrow damage, `serverBlast` emits with the
   Longbow row -> `ghostBodyBlast` paints only the small kinetic tell
   (`client/src/game/net/wirePaint.ts:141-155`).

Net: damage paid, no explosion. Every link verified in code; the race
window is the documented ~100ms chamber->loose skew.

## Secondary divergence path (same symptom, different mechanism)

If the server shell's swept contact lands on terrain/wall a hair before
the painted victim contact, the grenade blast goes off THERE (possibly
occluded) and the victim's direct line is paid posthumously by
`corpseDirectPay` (`server_bun/src/RoomProjectiles.ts:1329-1344`) - an
explosion exists but not on the enemy. `ghostLateTry`/`latePay`
(`server_bun/src/projContact.ts:809-1010`) does detonate at the chorded
point, so live-shell retro hits still blast near the victim.

## Mitigation shipped (client-only, uncommitted)

`client/src/game/combat/fire.ts`:

- `lastLoadItem = { wt, at }` stamps every `sendLoadItem` (load AND
  unload toggles) at send time.
- `chamberSettleDelay()` returns remaining settle window only when the
  pending toggle's `loadable.into` matches the fired weapon - all other
  triggers pass untouched.
- `fireWeapon` defers the whole pull (spend gates, recoil kick, claim)
  up to `CHAMBER_SETTLE_MS = 150`, then re-enters. Re-entry re-checks
  the window (a second toggle re-arms it) and drops the shot if the
  player swapped weapons or died during the wait.

Why this shape: `fireTimer` is consumed by the trigger tick before
`onWeaponFire` (`client/src/entities/playerImpulse.ts:123-127,167`), so
the deferral cannot stack into a burst; gating inside `fireWeapon`
covers the Longbow charge-release AND any future non-charge loadable
host (javelin -> BoltLauncher). Verified: `tsc --noEmit` clean, vitest
23/23 on chamberLatch/loadoutBank/hudStats/beltThrow, oxlint back to
pre-existing warnings only.

## What the mitigation does NOT fix

Silent `loadItem` drops: `player.weapon !== into` at arrival (switch
reorder) and `drop.loadItemFull` (belt desync) leave the client latch
believing a chamber the server never made. No client-side signal
distinguishes these today - they need either a server echo or the
proper fix below.

## Proper fix appraisal (not done)

Fold the chambered item into the shot claim and move consumption to
shot time - kills `loadedShell` entirely:

1. **Wire**: `shotFired`/`ShotMsg` gains a `loaded` field (belt item
   wt). Precedent: `drawMs` already rides the claim for exactly this
   reason ("cross-lane arrival order is not causal truth",
   `Player.ts:40-45`). Touches `shared/protocol.ts`/`wire.ts`.
2. **Server**: `loadedSpawn` reads the claim; validates
   `loadable.into === msg.weaponType` and `beltCharges >= cost`,
   deducts at shot time, substitutes spawn wt/dmgMult/variant. Delete
   `loadItem` handler, `PlayerState.loadedShell` (`types.ts:234`,
   `PlayerManager.ts:533`, `stationRefit.ts:88`).
3. **Economy**: nade charged at SHOT time, not chamber time. Net cost
   per tipped arrow identical (1 nade); unload-refund semantics die -
   chamber becomes a free client-side arm. `beltCharges` HUD stays
   honest (nothing spent until the loose).
4. **Forge analysis**: a cheater could claim `loaded` on every shot -
   each claim pays a nade, self-limiting, not an exploit. The
   chamber-first constraint becomes client UX only. THE design decision
   to sign off.
5. **Tests**: `server_bun/tests/scenarios/tippedArrow.test.ts` (11) and
   `client/src/__tests__/chamberLatch.test.ts` mostly encode the
   consume-at-loadItem contract - real rewrite, plus new reorder cases.

Same race exists for BOTH loadable kinds (tip AND substitute javelin),
so the claim-carried fix should cover `loaded` generically, not just
`tip`.

Remaining races after the proper fix: essentially none for this class -
the claim is self-contained, lane ordering cannot lose the chamber.
Claim-vs-death is already handled by the dead-shooter reject.

Estimate: a focused day including test rewrites; risk is economy
semantics (when the belt count visibly drops, viewmodel mid-draw), not
the code. Not urgent while the settle gate holds - best done when the
shot-claim schema is being touched for another reason anyway.
