# Water Dome Combat Rules (2026-12-19)

The watersphere deployable is a combat-volume modifier, grounded in real
UNDEX / bullet-in-water physics but simplified to flat membership rules -
no submersion gradient, you are either wet or dry. Physics research dump:
`_docs/2026-12-19_20261219115905_WATER_SPHERE.md`.

## The rules

1. **Flat-shock blasts.** A blast detonating inside a dome pays the FULL
   envelope damage to every submerged victim - no band falloff. Water is
   nearly incompressible so real underwater shock decays far slower with
   radius than in air; flat-full is the honest simplification. Victims
   outside the dome keep the normal banded falloff even when the pop is
   wet, and dry victims inside the blast are never taxed - the rule is
   victim-membership, never blast-membership alone.
2. **Kinetic tax.** Direct/bullet damage on a submerged victim x
   `WATER_KINETIC_TAKEN` (0.5). Real supersonic rounds disintegrate within
   a meter of water, so 0.5 is generous to the shooter. Melee exempt
   (you are in the water with them), splash never rides this funnel.
3. **The discharge.** Lightning beams TERMINATE at the dome surface -
   hemisphere-aware ray intersection, the base plane is dirt - and the
   whole volume electrifies: every submerged enemy (and a submerged
   shooter) takes the ramped LG tick x `WATER_SHOCK_TAKEN` (3) per beam
   tick while the trigger holds. Classic water-conducts-electricity trope,
   and it is what gives the dome its trap identity.

## Damage budget (why x3)

20 ticks/s, ramped tick 4/3/2 -> shock pays 12/9/6 per tick.
Medium (~125hp) dies in ~1s of sustained shock, heavy (~200) in under 2s,
the opening half-second costs ~100hp. x2 played too weak because real
submersion windows run under a second - victims walked out with 40-80
damage taken, survivable, not a trap. "Sizeable, not quite instakill" is
the target; the knob is `WATER_SHOCK_TAKEN` in `shared/deployItems.ts`.

## Seams

- Server: `beamSweep.ts` `waterStop` clamps the beam at dome entry ->
  `CombatHandler.electrifyWater` pays all submerged enemies per tick.
  `serverHit`'s `waterTax()` applies the kinetic/shock multiplier on
  direct damage. `combatBlast.ts` `blastWater`/`shockAdjust` carry the
  flat-shock rule.
- Client mirror: `lightningTrace.ts` `waterTrace` (same intersection),
  `lightning.ts` `zapWater` pays bots offline; offline self-shock rides
  the bots `hurtLocal` funnel via the `localHit` dep (weapon-aware, so
  the shock multiplier applies instead of the kinetic tax). Online the
  server owns every payment.
- VFX: `zapBuzz` in lightning.ts scatters jagged arc chains across the
  dome skin + interior every beam tick. Each segment is two layered
  pooled `spawnBeam` flashes mirroring the LG beam recipe - wide dim
  blue glow (0x2266FF, w0.3, op0.4) + narrow near-white core
  (0xEA_F6FF, w0.09, op0.95); the core is what bloom picks up. Remote
  cosmetic beams terminate at domes too and crackle for observers.
  Tuning knobs: arc counts + jitter (0.16x chord) in `zapBuzz`/`zapArc`,
  segment lifetime 0.1s.

## Design consequences (deliberate)

- The dome is a TRAP, not a shield: splash weapons delete everyone in it,
  kinetic users can't touch them. Hard counter each way.
- Counterplay readability: you see the dome, you do not enter.
- Watch item: dome-at-your-own-feet vs chaingun users is on-demand bullet
  halving. The flat-shock vulnerability is the intended price.
- Self-shock is the balance lever on beaming your own dome from inside.

## Verification

`server_bun/tests/scenarios/waterCombat.test.ts` 6/6: flat shock, no
leak on dry victims, kinetic tax, electrify payout, self-shock, no
proximity damage. Playtested 2026-12-19: buzz reads correctly in game.

## Deferred

- Submersion-scaled blast (surface-cutoff physics: shallow victims partly
  shielded) - real but the flat membership rule is the design choice.
- Dome material flash/pulse while electrified - arcs only for now.
