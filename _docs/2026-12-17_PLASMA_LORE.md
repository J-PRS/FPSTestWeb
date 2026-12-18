# Plasma Weapon Lore Reference

Canon reference for what the plasma gun IS in-universe: the physics model we
committed to, what each part of the mesh means, what the bolt is made of, and
the failure/maintenance stories that fall out of it. Purpose: one hard-sci-fi
answer to every future design question - weapon flavor text, damage behavior,
VFX decisions, mesh detail passes - so every contributor tells the same story.

The core commitment: **the bolt is not a bullet, it is a munition. The gun is
not a firearm, it is a bolt-factory.** One genre miracle (energy density) is
budgeted; everything else follows real plasma-physics logic.

## The bolt: a two-phase object

A plasma bolt is a manufactured, layered object - assembled inside the gun in
the microseconds before release, not merely launched:

1. **The core** - hot dense plasma. The payload. Where the joules live.
2. **The shell ("the bubble")** - the bolt's own outer layer: cooler, denser
   plasma pinned against a closed magnetic surface (the separatrix - the
   field lines close on themselves inside the bolt, so the membrane is a
   magnetic skin with plasma frost frozen onto it). Cool means it radiates
   little in flight; dense means it resists stripping.

Real physics this borrows from (anchors, not claims):

- **Compact toroids** (spheromaks, field-reversed configurations): real
  self-confining plasmoids with closed magnetic surfaces, generated in labs
  since the 1960s. The separatrix IS a bubble.
- **Atmospheric plasma bullets**: cold plasma jet research produces discrete
  coherent ionization packets traveling through open air. Nature already
  parcels plasma.
- **Ball lightning cavity theories** (Kapitza, 1955): a plasma shell acting
  as a resonant cavity trapping energy until the shell fails - energy in,
  nothing out, everything at once on collapse.
- **ICF ablators**: inertial-confinement fusion pellets use a cold sacrificial
  outer shell to deliver a hot core intact - the exact same delivery logic.

## Flight: ablation is the story

The bolt's enemy is the atmosphere. The shell is SACRIFICIAL: air friction
strips it molecule by molecule, and what is stripped is payload. Consequences
that are now physics rather than game-balance fibs:

- **Damage falloff is ablation.** The further the bolt flies, the less shell
  arrives. Falloff curves on plasma weapons are justified in-world.
- **The visible glow trail IS the falloff.** The tracer shimmer behind a
  bolt is ablating shell material. The brighter/longer the trail, the more
  the bolt is bleeding. Players watching a long shot are watching it weaken.
- **Muzzle velocity is shell conservation.** Faster bolt = less flight time
  = less eaten. Charge time feeding velocity (when a mechanic wants it) has
  a physical meaning.
- **The magnetic skin is never perfectly closed** - field lines leak at the
  cusps. Even in thin air a bolt bleeds slowly. Plasma is never a sniper's
  weapon; finite coherence caps the role without arbitrary rules.

## Impact: why lump damage is honest

A naked plasmoid hitting armor smears - energy spread over milliseconds
conducts and splatters away. A bubble bolt hits like a water balloon:

- The shell is containment. On impact the magnetic skin collapses in
  microseconds and the ENTIRE core dumps into one spot in one instant.
- Pulsed delivery is mechanically far more destructive than the same joules
  spread over time (the same reason pulsed lasers drill where continuous
  lasers merely warm). Lump damage is the honest outcome; burn-over-time
  would be the fib.
- **Splash damage is membrane failure asymmetry.** The collapse is never
  perfectly directional - some core escapes sideways. Splash radius and
  center-hit bonus both have a physical read.

## The gun: a bolt-factory

The mesh (`mkPlasmaGun` in `client/src/entities/viewmodel/weaponsGeoEnergy.ts`)
already reads correctly under this lens - most of it by design, some by
fortunate accident. Part-by-part canon:

- **The open emitter cage** - plasma never touches the bore; contact means
  heat dump, erosion, arc-back. Real pulsed-plasma hardware (VASIMR, MPD
  thrusters) converges on open lattice for exactly this reason. Anything
  touching the forming bubble would also puncture it. The cage shapes
  fields, never matter.
- **The six prongs** - guide electrodes / field rails. They center the
  forming bolt and shape the magnetic surface before release. The clamp
  rings are insulator breaks / module fasteners.
- **The hexagonal collar** - the precision heart of the weapon: not a muzzle
  but the field-closing stage. The bolt's skin quality is manufactured in
  the last centimeters of the gun. Hex rather than round because it is six
  flat-wound coil cassettes bolted into a polygon - cheap to manufacture
  and, critically, FIELD-SERVICEABLE: one damaged cassette swaps out, the
  gun lives.
- **The recessed core glow** - the pre-ionization seed reservoir. Bolt
  formation needs a seed puff of ionized gas to compress around. (Honest
  caveat: steady glow means steady energy leak - in truth it would pulse
  with the charge cycle. The glow is art direction; treat it as a
  charge-state indicator if a reason is ever needed.)
- **The underslung capacitor cell** - the pulsed-power bank. Plasma ammo is
  BOTH energy and feedstock: power to ionize, plus gas/vapor to be ionized.
  One swappable cell supplies both - the logistics story writes itself
  (a "mag" is really a fuel-and-charge cartridge).
- **The machined receiver channels** - coolant galleries / heat-sinking
  mass. Rifle-scale pulsed power dumps brutal waste heat; the receiver's
  mass is the thermal battery.

### Missing detail for a future mesh pass

The power path is not yet visible. Megamp pulses need fat conductors -
braided straps or rigid bus bars from the capacitor cell forward into two
of the prongs. A few triangles, and a viewer can trace the circuit from
tank to emitter: the difference between a mesh that looks plausible and one
that survives a nerd walking around it.

## Failure and maintenance stories (free flavor)

- **Dented collar cassette** - leaky bubbles. Bolts pop early mid-flight,
  or arrive weak with long ablation trails. Visible symptom, diagnosable
  cause, field-swappable part. (Flavor text gold: "check your cassettes".)
- **Undercharged cell** - slow bolts that shed half their shell before
  crossing the valley. The bolt that dies in midair, guttering out.
- **Overheated receiver** - warped field geometry, erratic bolt shapes,
  poor skin closure: splashy, incoherent hits.
- **Popped bolt** - a bolt that hits nothing but loses coherence still
  ends somewhere: a hot flash, a rain of condensing vapor. Bolt death is
  a visual event, not a disappearance.

## Gameplay hooks this unlocks (optional, no commitments)

- Bolt rendering as a membrane object: rim-bright shell, dimmer core,
  ablation wisps trailing. Reads better AND is the honest model.
- Damage falloff tuning maps 1:1 to shell thickness at manufacture - a
  weapon-variant axis (fat-shell long-range bolts vs thin-shell hot brawlers).
- Heat shimmer off the cage after sustained fire as the truthful heat read.
- A jam/misfire fiction that isn't fantasy: cassette misalignment ejects a
  half-formed bolt that pops in the cage.

## The one miracle (admitted, budgeted)

Energy density. Packing lump-damage joules into a fist-sized bolt implies
power densities beyond anything near-term. That is the single genre license
everything else stands on. The rule for future lore: no second miracles -
every new plasma detail must follow from the bolt-factory model, not add
new magic.

## Quick-reference canon answers

- "Why don't plasma bolts fly straight forever?" - shell ablation + cusp leak.
- "Why do they glow in flight?" - you're watching the shell being eaten.
- "Why lump damage on hit?" - microsecond magnetic collapse = pulsed delivery.
- "Why splash?" - asymmetric membrane failure.
- "Why no barrel?" - plasma never touches the bore; the cage shapes fields.
- "Why is the collar hexagonal?" - six bolt-on field-coil cassettes.
- "What is the ammo?" - energy AND ionization feedstock in one cell.
- "Why is plasma mid-range by role?" - confinement topology decays; it is
  physics, not balance.
