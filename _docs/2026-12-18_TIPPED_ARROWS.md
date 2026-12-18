# Tipped arrows - impact grenades ride the longbow (2026-12-18)

Feature, implementation architecture, and the forensic chain that followed.
All of it uncommitted as of this writing; pin tests green.

## The feature (user spec, verbatim constraints)

- With the longbow out, pressing the belt key with the impact grenade
  equipped plays the lower-and-raise animation and sticks the nade on the
  arrow tip. A second press slides it back into the belt with the charge.
- The loose fires the longbow's OWN arrow (no projectile substitution):
  bow ballistics, charge scaling, everything untouched. Direct hit pays
  arrow damage + a FLAT 60 on top (charge-independent - the grenade does
  not care how hard the string was pulled). Full draw = 170, tap = ~85.
- On ANY death (body, terrain, expiry, ceiling) the tip detonates with
  the impact grenade's own flat blast (20 dmg / 5m / its knockback),
  attributed to the longbow in the killfeed.

## Architecture: the payload rides a variant stamp

No substitution anywhere. `PROJVAR_TIPPED` is stamped on the host shell
at spawn; every downstream system reads the stamp and substitutes the
TIP SOURCE's row at resolution time, never at spawn time:

- `shared/weapons.ts tipSourceWeapon(host)` - the single lookup both ends
  query (which belt item tips which weapon). Cannot drift by construction.
- Server spawn (CombatHandler): charge scaling lands in dmgMult first,
  then `+ TIP_FLAT_DIRECT/row` AFTER - payment multiplies row direct by
  that scale, so the flat survives charge-independent exactly.
- Server blast (RoomProjectiles.resolveBlast): tipped shells blast with
  the impact row's radius/force/damage but attribute to the host weapon.
- Plant lanes refuse: longbow arrows normally plant in terrain as decor;
  a tipped arrow detonates instead (projContact, both plant branches).
- Client replica blast (impact.ts spawnImpactEffect/spawnVisualOnly):
  same tip substitution for presentation - recipe, tint, size, boom voice.
- Wire carries the variant byte; replicas inherit everything for free.

## Visual identity: teraflint

The impact grenade mesh was redesigned first (it read as a joke in first
person): gunmetal crust plates floating on a teal-hot core, inspired by
Clonk Endeavour teraflint but orientationless (no wrong side up - it
tumbles). Construction: icosphere detail-1 faces shrunk toward their
centroids (thin crevices), each cap extruded down to 0.7R so plates are
slabs embedded in the melt, never floating paper; emissive core at 0.9R
shines through the real gaps. Baked once into the shared instanced pool -
~10k tris for a dozen live nades in ONE draw call, no LOD machinery
justified. Capture harness: `_tools/e2e/_teraflintshot.ts` (gunlab, no
bloom - in-game crevices bloom).

The SAME construction (hot core + additive corona, bloom layer) rides:
- the thrown shell (canonical config: beltConfigs IMPACT_CONFIG meshColor/
  glowColor - the one palette source of truth),
- the viewmodel prop parented into the nocked arrow (rides the draw),
- the in-flight follower on tipped shells (applyVariant, the embers
  pattern - follows rendered pos + velocity-forward offset, shrinks/dies
  on the body's own k factor).
Sizes are hand-tuned per context ON PURPOSE (0.1/0.16 vm prop, 0.14/0.24
in-flight vs the honest 0.25 world radius, which would cover half the
screen in first person); only the colors are shared, read off the config
via configLookup.ts (extracted leaf module - the registry living in
index.ts created a real import cycle with Projectile.ts).

## Blast presentation: the impact recipe + ring honesty

- New 'impact' vfx recipe (blastVariants.ts): teraflint slab shards +
  molten chips + dense speedline fan + double shockwave + cyan point
  light. The old inheritance was 'bolt', a recipe deliberately half-sized
  for a 7.7/s spam weapon - a 60-direct warhead popping like a plasma
  pellet was the original "looks like a joke".
- Terrain ring honesty model: rings terminate EXACTLY at the damage edge
  (7.5x mult = aoeRadius; the old 9x overshot every blast by 20%).
  Recipe multipliers capped at 1.0 - a wider ring is a lying ring.
  The static edge band (spawns on the edge, fades by thinning) is
  per-recipe opt-in via edgeBand; only 'impact' uses it. Everything else
  keeps the single expanding ring, edge-capped.

## Bow draw sound: stick-slip, not wind

Research verdict (garjan creak.rs creak-synthesis crate): wood creak is a
low-frequency stick-slip OSCILLATION (25-105 Hz sawtooth, pitch rising
with tension) exciting fixed resonant wood modes, noise only as light
texture. The old implementation had it inverted (noise as the body =
wind). Rebuilt: sawtooth 25->105 Hz slip oscillator + 6Hz lowpassed noise
jitter on the frequency (chaotic slip timing) + fixed modal bank
(230/540/1050 Hz) + noise demoted to 250Hz texture + motion gate + string
hum. Probe: `_tools/e2e/_bowdrawprobe.ts` (crest 3.04 = pulsed, 487 zc/s
= low-dominant; wind would be ~1.5 crest, thousands of zc/s).

## The forensic chain (each one a distinct bug, in order found)

1. **wid/weaponType namespace collision** - the chamber gate compared
   `currentWeapon` (slot wid) against `spec.into` (wire weaponType).
   BoltLauncher is wid 0 AND weaponType 0, so the javelin chamber only
   ever worked by coincidence; longbow (wid 29 vs wt 50) could never
   chamber. Fix: convert through weaponDef() before comparing.
2. **Plant lanes ate the blast** - terrain contacts plant longbow arrows
   as decor BEFORE the blast branch could run. Both plant branches now
   refuse tipped shells (server projContact + client tryEmbed).
3. **Presentation drift** - tipped blasts resolved recipe/tint off the
   HOST row: replicas got a kinetic puff (noExplosion bail), own shells
   got the right size but wrong recipe and whitish tint, and the boom
   voice was the longbow's dirt-thud BOOM_SAMPLES entry instead of an
   explosion. All three now resolve off the tip config; ExplosionArgs
   grew sfxWeaponType for the voice (weaponType stays the host's for
   attribution).
4. **The oscillation (the "sometimes plain 110" bug)** - the belt input
   is level-triggered with hold-to-repeat, correct for ordnance. But the
   chamber is a TOGGLE: hold C a beat past the 1s cadence and the repeat
   fires as an UNLOAD, oscillating load/unload once per second while
   held. A loose in the unload phase pays plain 110 with no blast and no
   glow - while the player is certain the nade is on the tip. Fix:
   beltLatch edge-triggering for loadable presses with the host weapon
   out; throws keep hold-to-repeat. Pin: client chamberLatch.test.ts.
   Residual (documented, not fixed): shotFired rides the volatile lane,
   loadItem the reliable one - a loose within ~100ms of the chamber
   landing can theoretically reorder server-side over real internet.
   The proper fix folds the tip into the shot claim with an economy
   rework; do it only if the latch doesn't convict the field reports.
5. **The paint lie** - dmgpaints always showed 110 even when 170 was
   paid (dump evidence 2026-12-18). The client never mirrored the
   server's dmgMult fold, so the predicted number was the row figure.
   Worse: the charge half of the fold never existed client-side at all,
   so EVERY partial-draw plain arrow overpainted (~25 paid, 110 shown).
   Fix: looseChargeDraw computes the same dmgScale the server measures,
   fire.ts folds cap x (charge + flat/row) into directBonus bit-for-bit.
   The first number you see is the number it pays.

## Pin tests

- `server_bun/tests/scenarios/tippedArrow.test.ts` - 11/11: chamber
  payment, unload refund, refusal gates, no-substitution spawn, exact
  dmgMult math, terrain-death blast, and the crown jewel: a frozen enemy
  bystander 3m off the flight line eats splash in the tipped room and
  NOTHING in the control room (dm free-for-all, three frozen bots - the
  staging itself caught two of its own bugs before testing the feature).
- `client/src/__tests__/chamberLatch.test.ts` - 3/3: held key produces
  exactly one chamber press across 20 gate-open frames, key-up re-arms
  the deliberate unload, plain throws keep hold-to-repeat.

## Known gaps

- Demo playback reconstruction does not carry variant bytes at all -
  pre-existing gap affecting the javelin corkscrew too; the tip ball and
  blast presentation won't replay in demos.
- Viewmodel/in-flight glow sizes are hand-placed, not eyeballed against
  the thrown nade in motion.
