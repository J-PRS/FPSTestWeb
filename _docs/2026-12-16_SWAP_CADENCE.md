# 2026-12-16 - Per-weapon fire cadence + backpack reload investigation

Design question (JP): fire rate is currently global - a slow weapon blocks
you even after swapping. What if cadence is per-weapon, so you can fire,
swap, fire? And: holstered weapons could keep reloading in the backpack,
but slower (3x proposed). JP's own correct insight up front: you cannot
fire-mortar / swap / fire-disc / swap / fire-mortar instantly, because the
mortar's own timer is still running. Per-weapon cadence is self-limiting -
the loop is bounded by the slowest weapon in it, not by swap speed.

This doc is the investigation. No decision yet.

## 1. What actually exists today (verified in code, not memory)

### Client trigger pacing - the global part

- `Player.fireTimer` is ONE scalar (`client/src/entities/Player.ts:73`).
  `standardFireTick` (`playerImpulse.ts:82`): `wantFire && fireTimer <= 0`
  fires and sets `fireTimer = def.rate` of the weapon FIRED. The timer
  counts down regardless of what is currently shouldered. This is the
  entire global lock: mortar (2.0s) fired, swap to disc, the disc cannot
  fire until the mortar's 2s drains.
- The only exception: railgun kill-refund (`refundWeaponCooldown`) zeroes
  it deliberately - proof that the scalar is a design lever, not a law.
- Charge-draw weapons (longbow) gate the BANK on the same fireTimer.

### Swap cost - already exists, independent of cadence

- `weaponDrawT = SIDEARM_DRAW_TIME = 0.28s` (lower 0.12 + raise 0.16,
  `vmEnvelopes.ts:21-25`), re-armed on EVERY weapon switch
  (`playerLoadout.ts:610` `emitWeaponSwitch`). `wantFireWeapon` refuses
  while it runs. Taps mid-draw ride `firePending` and fire the moment the
  gun is up, so the input never eats a click.
- So even with fully per-weapon cadence, a swap always costs 0.28s of
  dead trigger time each way.

### Server side - already per-weapon everywhere that matters

- Cadence anti-cheat (`CombatHandler.ts:1139`): keyed per
  `${playerId}:${weaponType}`, sliding 1s window at 0.85x interval slack.
  Fire-swap-fire at honest per-weapon rates passes TODAY - the server is
  not the blocker.
- Flood gate: 20 shots/s global per player - irrelevant at human rates.
- Ammo pools + mag reloads (`shared/weapons.ts` AmmoPool): keyed per
  weaponType. `spendAmmo`/`reloadOf`/`startReload` are deterministic
  functions of (pool, weaponType, nowS). No equipped-state input anywhere.
- `player.weapon` server-side is stamped only when a shell SPAWNS
  (`RoomProjectiles.ts:415`) - the server does not know what you are
  HOLDING, only what you last fired. There is no weapon-switch wire edge.
  `kitUpdate` announces the 3 slots, never which one is up.

### Reload semantics today - closer to backpack reload than expected

- Trickler weapons (ammoRegenMult pools): accrual is lazy time math with
  zero equipped-state input - they ALREADY regen in the backpack at full
  rate. Plasma/charge economies are unaffected by this proposal entirely.
- Mag weapons (reloadMult carriers - GrenadeLauncher 6x0.5s cadence +
  2.0s reload, Hornet-family line-689 1.5s reload): a reload once STARTED
  has a fixed `reloadEnd` timestamp and finishes cold even if you swap
  away (comment at `startReload`: "swapping away just lets it finish
  cold"). So started reloads already complete in the backpack at FULL
  speed. What does NOT exist: reloads never START while holstered - you
  must draw the weapon and pull dry (or press R) to begin one.

## 2. The cadence question - what fire-swap-fire actually buys

Weapon intervals that matter (shared/weaponRows.ts): Mortar 2.0s,
Howitzer 3.0s, Missile 2.5s, Railgun 1.5s, Disc(spinfusor) 1.0s,
BoltLauncher 1.2s, Cannon 1.1s, Chaingun 0.09s, PlasmaGun 0.1s.

Per-weapon cadence loop math, mortar+disc, both timers honest:

```
t=0.00  mortar fires      (mortar locked til 2.0)
t=0.28  swap done         (disc drawable; disc timer idle - fire now)
t=0.28  disc fires        (disc locked til 1.28)
t=0.56  swap back done    (mortar still locked til 2.0 - dead time)
t=2.00  mortar fires again
```

vs single-weapon mortar every 2.0s. The combo inserts one disc per
mortar cycle at the cost of two swaps (0.56s of dead trigger). Effective
gain: roughly +50% throw weight for a mortar+disc kit, paid for in swap
locks and zero fire during those windows. JP's self-limiting insight is
exactly right: the slow weapon's own timer is the loop bound, and the
swap cost is the tax. This is Legions-style combo play (fast swaps were
core skill expression there), not an exploit.

The real balance questions are narrower:

1. Burst front-loading: two shells in the air inside 0.3s of first
   contact (mortar+disc alpha) is a spike-damage buff vs today, where the
   second weapon is dead for the mortar's whole 2s. Burst alpha, not
   sustained DPS, is what kills in this game.
2. Heavy kits benefit most: howitzer(3.0)+mortar(2.0) cycles three heavy
   shells per ~3s. Today that kit is throwing away most of its second
   slot. Medium/fast kits gain almost nothing - their intervals are
   shorter than swap+lockout anyway (chaingun 0.09s never cares).
3. The counter-consideration: 3-slot kits exist partly BECAUSE swap is a
   commitment. Per-weapon cadence makes the second/third slots strictly
   more valuable - a kit-composition buff, arguable either way.

## 2a. Lineage evidence - what the ancestors actually did (install-mined 2026-12-16)

The four reference games disagree with each other, which is the useful
part. Sources: T2 Classic/scripts/weapons/disc.cs + mortar.cs state
machines, Legions server/game/dataBlocks/weapons/rocketLauncher.cs, T1
scripts.vol weapon image datablocks, T:A wiki (Quick Draw perk entry).

| Game | Switch cost | Mid-cycle swap | Model |
|---|---|---|---|
| T1 (1998) | zero - no equip-time fields exist in weapon data | unrestricted | per-weapon refire (disc 1.25+0.25s, mortar 2.0+0.5s), instant swap |
| T2 (2001) | 0.5s Activate + 200ms delay per draw | HARD-BLOCKED - stateAllowImageChange=false on Fire+Reload states for every weapon checked | full commitment: swap input refused until the refire cycle finishes (disc 1.75s, mortar 2.8s lockout) |
| T:A (2012) | 0.85s base, 0.35s maxed Quick Draw perk | free, and it WAS the meta - Spinfusor+Spare Spinfusor Soldiers carried two of the same gun to bypass downtime | per-weapon independence, price the swap |
| Legions | 0.5s Activate | same T2 hard-block in its datablocks | inherited T2's commitment model |

Three conclusions:

1. NOBODY in the lineage uses a persistent global cooldown across swaps.
   Today's single fireTimer is not inheritance, it is an accident - the
   odd one out.
2. T:A proved players build metas around fire-swap-fire when it exists
   and love it - but T:A PRICED it: 0.85s base swap, and Quick Draw
   (29k XP + a perk slot) to cut it to 0.35s. Swap speed was literally
   sold as power.
3. This game's 0.28s draw is already faster than even T:A's perked
   0.35s - cheap-swap AND per-weapon independence AND no combo burst is
   pick-two. Something has to give, and the only honest lever is the
   raise time.

### The animation-cancel edge

`firePending` means a click during the draw fires same-frame the draw
ends - the 0.28s is a hard floor, no input loss. There is no way to fire
DURING the swap even with per-weapon timers unless weaponDrawT is also
weakened. Recommend: weaponDrawT untouched - it is the combo tax and the
anti-alpha-spike lever in one. If alpha proves too hot, raising
SWITCH_RAISE_TIME is a one-number tune that hits combos and nothing else.

## 3. The backpack-reload question - the actually hard half

The proposal: holstered weapons continue/start reloading at 3x duration.

### What is easy

- Trickler weapons need nothing (already full-rate always-on).
- STARTED mag reloads already finish cold in the backpack at 1x. The
  delta JP is actually proposing: (a) holstered mags AUTO-START their
  reload when empty (or always), and (b) the rate differs by hold state.

### Why rate-by-hold-state is the parity crux

The ammo pool is a deterministic lazy-accrual sim both ends run in
lockstep (`shared/weapons.ts` accrue): same events, same clock math, same
result - that is why there is no ammo wire traffic at all. Introducing a
hold-state-dependent rate makes accrual depend on WHICH weapon was in
hand over each interval - piecewise integration over swap events. Two
structural problems:

1. The server does not know what you hold (section 1). A new wire edge
   (weaponSwitch intent) becomes load-bearing sim input. It arrives a
   transit late, can be lost and replayed, and must be journaled for the
   rewind/echo paths exactly like fire intents - a real replication
   contract, not a cosmetic one.
2. The closed-form accrual breaks. BUT - reloads are already
   fixed-endpoint timestamps, not continuous integration. A
   frac-preserving rescale at each swap edge keeps it closed-form:
   on draw, remaining time scales down by 1/3; on holster, scales up
   by 3. No integration, just event-sourced endpoint adjustment. The
   events are few (swaps are 0.28s+ apart by construction).

Parity failure mode if the two ends disagree about swap timing: client
thinks reload finished (fast hand-rate), server disagrees (backpack
rate) - fire intent rejects as 'reloading'. THIS IS EXACTLY THE HORNET
SPAM WE ALREADY HAVE (the chronic 'ammo dry/reloading' rejects x17 in the
Dec-15 dumps). Lesson: whatever the rule, the client must never predict
a completion the server will deny. Design so doubt resolves to the SLOW
rate on the client (client finishes never-earlier than server) - worst
case is a HUD fib, not a reject.

### Cheaper alternative worth considering first

Skip rate-by-hold-state entirely. The simpler rule: holstered mags
auto-start their reload (at normal 1x speed) the moment they go empty -
or even: every holstered mag always trickles toward full. This needs NO
wire edge at all if 'holstered' is defined as 'not fired recently'
(which both ends already know exactly - shotAt is in the pool!). E.g.:
auto-start reload when the weapon has been unfired for N seconds. That
is a pure function of existing pool state - deterministic, zero new wire
surface, zero parity risk. The 3x-slower flavor can still be applied as
a longer reloadMult-equivalent divisor at auto-start time, no state
input needed. What this version lacks vs JP's: drawing the weapon does
not speed the reload up - the reload rate never reads hold state at
all. Honest question: does the FEEL need draw-acceleration, or is
'my other gun is always ready-ish when I swap to it' the actual want?

## 4. Abuse surface of per-weapon cadence (the adversarial read)

- Server already enforces per-weapon cadence - no new reject class.
  The flood gate (20/s/player) binds macro abuse of fast swap macros.
- Animation-cancel: none available - weaponDrawT is hard.
- Chambered perk interaction: `chamberedFizzle` fades your previous
  shells on a new pull - per-weapon cadence makes the perk's trade
  harsher or irrelevant depending on reads; check it still gates on the
  HOST weapon (fire.ts:483 comment says the authority swaps the spawn -
  the chambered claim rides the firing weapon's type, fine).
- Bow draws: bank cleared on swap both ends (CombatHandler.ts:631 draws
  only bank for the held weapon) - no charge carries across swaps, correct
  and should stay that way.
- Kill-refund (railgun) zeroing fireTimer: with per-weapon timers this
  becomes 'zero the RAILGUN's timer' - same semantic, no leak.
- One genuine exploit-shape to close: swap-scrubbing needsRelease.
  Semi-auto weapons use the release latch so a held trigger can't
  machine-gun; if swapping clears the latch, swap-macro + held trigger
  fires both guns at full auto. Verify the latch survives swaps (today
  needsRelease only clears on mouse release, input-layer owned - likely
  already correct, pin with a test).

## 5. Implementation shape (if approved)

Ordered by dependency, smallest first:

1. Per-weapon fireTimer: `Player.fireTimer` becomes a per-wid map (or
   fixed array over loadout slots + sidearm + belt). standardFireTick/
   chargeDrawTick/loose read+write the current weapon's cell only.
   refundWeaponCooldown zeroes the railgun cell. HUD reads the current
   weapon's cell. ~30 lines client + tests. Server: nothing - already
   per-weapon. This alone ships fire-swap-fire.
2. Holstered auto-reload (the cheap version): accrue() gains a rule -
   mag weapon unfired for K seconds with ammo < cap auto-starts reloadEnd
   (rate optionally 3x). Pure pool-math change in shared/weapons.ts,
   both ends inherit it by construction. Needs scenario + vitest
   coverage of the exact edge timings; the clock-epoch caveat (pool
   cells never share epochs across paths) is already invariant-guarded.
3. ONLY IF the feel demands it: weaponSwitch wire edge + frac-preserving
   rescale. This is the expensive version - new intent type, journal
   integration, client prediction keyed to pessimistic rate, soak
   verification against the hornet-reject class it can reintroduce.

## 6. Open questions for JP

1. Is alpha-spike (mortar+disc inside 0.3s) a feature or a problem?
   T:A already answered 'feature, price it through the swap' - the
   question is really what raise time this game's pace can afford.
2. Backpack reload: is 'always ready-ish when swapped to' (cheap, no
   wire) enough, or is draw-acceleration part of the fantasy (expensive,
   wire edge + parity risk)?
3. Sidearms: the hold-out secondary auto-fires at its own cadence
   already - is it exempt from all of this (current behavior) or folded
   into the same per-weapon model?
4. Belt throws: throwLockT is a global wind-up lock - untouched by this
   proposal either way. Confirm.

## 7. Recommendation (revised post-lineage)

The lineage names the spectrum - pick an ancestor, not an accident:

1. T1 model: per-weapon timers + keep the 0.28s swap. Fastest, most
   combo-expressive, highest alpha-spike risk. True to the original.
2. T:A model: per-weapon timers + raise the swap cost toward 0.4-0.8s.
   Combo play exists but is priced; raise time can become a perk/kit
   lever later exactly like Quick Draw was. The defensible middle.
3. T2/Legions model: keep commitment, but implement it HONESTLY as
   swap-locked-during-refire instead of the invisible global timer -
   strictly clearer than today, but throws away the combo expression
   this game's speed seems to want.

Given the movement is Legions-flavored but the pace is faster, and JP's
instinct was independence: step 1 implementation + T:A-model pricing.
Ship per-weapon fireTimer first with the draw time as the one-number
tune (start at 0.28s, expect it to land 0.4-0.5s if alpha reads hot in
the killfeed dumps). Then decide the backpack question on feel evidence,
leaning to the cheap no-wire version (step 2 of section 5) unless
draw-acceleration proves to be the actual want.
