# Melee flavors spec - the melee variety picker

2026-12-16. Status: PROPOSAL, decision pending. Spawned from a design
conversation about whether multiple melee choices are worth it.

## Verdict

Worth doing, as a **flavor picker riding the shared swing chassis**,
explicitly NOT as equipment competition. Melee stays something every
build has; the pick flavors it. Marginal cost per weapon is a model, a
stat row, and a feel pass, because the expensive part (the swing system)
is already built and correct. First proof variant: the knife.

## The demand argument (why this is not feature creep)

The case for melee variety is wish fulfillment, not combat utility, and
the evidence says the wish is guaranteed:

- **Borderlands is the proof of demand shape.** There, melee is not
  even equipment: one default weapon, one swing animation, a panic
  button with zero build depth. And players STILL wished for more:
  first directional swings, then weapon variety. If even the cheapest
  possible melee implementation generates the variety wish, the demand
  does not scale with how much melee matters mechanically. It is pure
  fantasy demand.
- **Anabatic melee is already past the Borderlands floor.** We have
  hold-to-whack, input buffering, and the left/right pendulum chain
  (the first wish, already granted). The next wish in the sequence is
  weapon variety. It will be asked for whether we plan it or not.
- **The wish is about feel, not power.** The kid does not need the
  knife to be competitively distinct; he needs it to swing different.
  That is the cheapest kind of variety to produce: poses, timing,
  model, sound are 90% of the payoff, and balance pressure is low
  because nobody picks melee for the math.
- **Consistent with the roster identity.** This game ships javelins,
  grapples, a basilisk, a longbow in progress. Exotic variety is the
  product. Melee variety is the same promise kept in the melee slot.

The counter-argument considered and rejected: "melee is a narrow usage
surface (momentum-dead scrums, base interiors, post-splat recovery), so
variety cannot pay." True for power variety, false for feel variety,
because feel variety is not priced by usage share. The Borderlands
evidence is exactly this: near-zero mechanical importance, undimmed
demand.

## What exists today (the chassis we already paid for)

Inventory of the swing system, all of it weapon-agnostic or nearly so:

- **Server adjudication**: one swept cone per swing intent. Constants
  in `shared/weapons.ts`: `MELEE_ARC_DOT` 0.55 (~57 deg half-angle,
  client prediction and server re-derivation share the constant),
  `MELEE_CREATURE_DAMAGE` 60. Weapon row `shared/weaponRows.ts`
  `[WeaponType.Melee]`: fireInterval 0.5, aoeDamage 100, aoeRadius 3.2
  (the authoritative reach), knockbackForce 40 push. Ballistic fields
  inert by design.
- **Client swing machinery** (`client/src/entities/viewmodel/vmEnvelopes.ts`,
  `ViewModel.ts`): input buffering, chain window, alternating pendulum
  swings, the mirrored backswing (camera-space mirror fixed
  2026-12-16, commit 4144670fd: mirror plane must account for the
  vm.group parent offset 0.25/scale 0.8, or the backswing compresses
  onto the right half of the screen), swing dip envelopes, ribbon
  smear, bow-drag correction.
- **Tests**: `client/src/__tests__/vmEnvelopes.test.ts` (11 pins incl.
  camera-space mirror symmetry with a realistically parented harness),
  server `meleeIntent` scenario coverage incl. the cone-edge whiff pin.

The lesson of the mace: the cost of melee is the SYSTEM, not the
weapon. Input buffering, chain timing, mirror math, envelope tuning
each took real debugging. All of it generalizes. A second melee weapon
pays none of it.

## The design

### Flavor picker, not equipment competition

The one real design fork: does a melee variant cost you something in
the loadout? Verdict: no.

- The moment melee competes with guns or belt items, opportunity cost
  kills the toy. Nobody trades a spinfusor for a cooler knife, so the
  variety would go unused regardless of quality.
- Borderlands shape: melee is universal, everyone always has it. Keep
  that. The picker flavors a thing you already own.
- Consequence: flavors should differ in feel terrain (speed, reach,
  cleave, knockback character) more than in power tiers. Imbalanced
  feel is fine when nobody pays power for the pick; still keep damage
  roughly honest because melee kills do happen in scrums.

Placement: a melee picker row in the loadout menu, same visual tier as
the perk drops. One pick per class tier, remembered per tier like the
rest of the gear.

### Wire and lifecycle: ride the gear banking that just landed

The skill/perk gear wire merged 2026-12-16 (commit b1a091ffb) is the
exact pattern to copy:

- Melee flavor joins the gear bundle announced on effective pick change
  (perkUpdate or its successor gear message).
- Banks server-side as pendingGear, applies at respawn or inventory
  station refit. Mid-life swap is a free-feel exploit otherwise (and
  inconsistent with everything else in the loadout).
- Bots pick flavors in their loadout generation, weighted, so scrums
  show variety without any new bot logic (melee use itself is already
  bot-operated).

### Server: one cone, per-flavor rows

Server adjudication stays a single swept cone. What varies per flavor
is the row: damage, interval, reach (aoeRadius), knockback force/mode,
arc width, cleave count. The row must live in `shared/weaponRows.ts`
shape or a sibling melee-flavor table keyed by flavor id, because both
client prediction and server validation read it (same contract as
MELEE_ARC_DOT today: one shared source or the paid set drifts from the
shown set).

WeaponType options, in ascending order of wire cost:

1. Melee flavors as rows under one WeaponType.Melee plus a flavor byte
   on the swing intent/claim. Cheapest: no new weapon registration
   blast radius (the 14-file problem documented in
   `_docs/2026-10-30_WEAPON_REGISTRATION_PLAN.md`).
2. Each flavor a full WeaponType. Only if flavors should show up in
   killfeed/weaponStats as distinct weapons, which honestly they
   should (a maul kill should not read as a knife kill). Hybrid:
   flavor byte with killfeed/stat attribution resolving flavor names.
   Decide at implementation time; do not pay full registration per
   flavor either way.

## Launch flavors (the kid-wish list, which is predictable)

Numbers are starting points for the feel pass, not balanced. Reference:
melee today is 100 dmg / 3.2m reach / 0.5s interval / kb 40.

1. **Mace (default, exists)** - the baseline. Mid rate, mid reach,
   big knockback shove. The vanilla swing. (Authored prop is mace.glb;
   'hammer' survives only as stale internal variable names like
   hammerGroup in weaponsGeo.ts.)
2. **Knife** - the spam wish. Fast (interval ~0.25s), weak (~35),
   short reach (~2.2m), small knockback, tight arc. Chain feel:
   rapid alternating slashes, the pendulum at double time. Scrum tool
   and finisher. Lowest art cost, most distinct feel from hammer:
   the proof variant.
3. **Sword** - the crowd wish. Mid rate (~0.45s), mid damage (~70),
   wide arc, cleave: one swing can pay multiple victims in the cone.
   Requires cleave support in the server sweep (today the cone pays
   one victim? verify at implementation - if single-target, cleave is
   the sword's one real server feature).
4. **Maul/axe** - the big-number wish. Slow (~0.9s), huge (~150+,
   one-shot territory vs light), long wind-up feel, big knockback.
   The committed whiff-punishable swing.
5. **The exotic: momentum blade** - the melee only this game can
   offer. Damage scales with attacker speed at contact (server knows
   both velocities at rewind time; the swing intent already carries
   or can derive attacker velocity). Harmless in a stand-still scrum,
   devastating on a ski-by clip at 40+ m/s. Self-selects exactly the
   right players: the ones who ski fast. Route-kill potential via
   knockback on top. This is the roster's exotic slot, same role as
   the javelin/basilisk in the gun lineup.

Non-goals for launch: elemental/damage-type variants, combo-string
differences beyond timing, throwables, melee-as-projectile. All are
feel-cost with no chassis reuse.

## Cost model

Per-weapon marginal cost, honestly estimated:

- Model + viewmodel poses: the dominant cost. Reuse the hammer rig/
  envelope structure; poses are keyframe variations, not new machinery.
  The longbow spec (`_docs/2026-12-15_LONGBOW_SPEC.md`) shows the pose
  authoring cost class.
- Numbers row + shared table entry: trivial.
- Server: near-zero for knife/maul (row deltas), small for sword
  (cleave), small for momentum blade (speed scaling at adjudication,
  velocities already in the rewind frame).
- Client feel pass per weapon: real but bounded. Every flavor needs a
  human F5 pass because numbers lie about melee (the off-center
  backswing survived green tests until someone looked at it).
- Wire: one flavor byte, once, not per weapon.

The trap to refuse: bespoke choreography per weapon. The moment a
flavor wants custom chain logic or custom envelope machinery instead
of parameter variation, cost goes linear per weapon and the project
dies. If a flavor cannot be expressed as row + poses + timing, it is
not a launch flavor.

## Open questions

1. Cleave: does the current cone sweep pay one victim or all in-cone?
   (implementation-time fact check; the sword depends on it)
2. Killfeed/stats attribution per flavor - flavor byte resolution vs
   full WeaponType per flavor (see above).
3. Damage spread across flavors: how honest does power need to be
   when the pick is free? Proposal: damage per second roughly flat,
   feel terrain wide. Maul slow-big vs knife fast-small both land
   ~200 dps class if landed perfectly, differing in whiff cost and
   terrain.
4. Unlock/progression hooks: is any flavor earnable, or all open?
   Proposal: all open, this is a toy not a progression.
5. Audio per flavor: swing/impact sfx are big feel surface, cheap
   to vary.
6. Momentum blade numbers: speed-to-damage curve, floor, cap, and
   whether knockback also scales.
7. Do flavors interact with class tiers at all (heavy maul fantasy?)
   or fully free across tiers? Proposal: free, the toy logic again.

## Implementation map (pilot order)

1. Shared: melee flavor table (row per flavor), flavor byte on swing
   intent/claim, MELEE constants become per-flavor lookups.
2. Server: adjudication reads the flavor row; banking in pendingGear;
   respawn/station application (copy the skill pattern from commit
   b1a091ffb).
3. Client: picker row in loadout menu riding the gear announce; swing
   machinery reads flavor timing/reach for prediction; per-flavor
   pose sets.
4. Proof variant: knife end to end. If the chassis generalizes
   cleanly, the rest are content work. If it does not, stop and fix
   the chassis before writing flavor three.
5. Bots: weighted flavor picks in loadout generation.
6. Then sword (cleave), then maul, then momentum blade as the exotic
   finale, each its own feel pass.
