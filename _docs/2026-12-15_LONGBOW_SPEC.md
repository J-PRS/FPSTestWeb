# Longbow - weapon spec

2026-12-15 - design spec, pre-implementation. Status: AGREED DIRECTION,
no code yet. Numbers marked (tune) are first-pass guesses to be corrected
by playtest, not scripture.

## Fantasy

A precision hold-to-draw projectile weapon: the patient skier's rifle.
You draw on the approach, crest the hill at full draw, and the shot is
already paid for when the target shows. High skill floor (arcing
projectile, travel time, pre-commitment), high payoff (the heaviest
single direct hit in the precision tier). The name is "longbow" because
the fantasy is a SOLID hitter - not a plinking sidearm bow, a war bow
that puts a heavy arrow through a heavy chassis.

Reference feel: Hanzo's Storm Bow (Overwatch) - widely cited as the
snappiest archery in mainstream FPS (provenance: overwatch.fandom.com
Storm Bow stats, JP's direction). Numbers below transplant the SHAPE,
not the values.

## Core mechanic: the draw

The only genuinely new machinery in the weapon. Every other weapon in
the arsenal is tap-to-fire; the longbow is hold-to-draw, release-to-loose.

- Hold fire: bow raises, string draws, charge builds over DRAW_TIME.
- Release fire: arrow looses. Speed and damage scale with charge.
- Charge is linear in time (simple, readable - tune).
- No ammo magazine in v1: the draw IS the fire-rate limiter.
  Revisit if spam-at-min-draw degenerates (Hanzo: 2 shots/s min, see
  open questions).
- Cancel: alt-fire or weapon-switch abandons the draw silently, no
  arrow spent. Same out Hanzo has; matters for stealth and for
  committing mistakes.

### Numbers (tune)

| | min (tap) | max (full draw) |
|---|---|---|
| draw time | 0 | 0.7s (Hanzo 0.72s) |
| arrow speed | 60 m/s | 160 m/s |
| direct damage | 25 | 110 |
| gravity | constant across charges - the arc differential comes from SPEED alone |

Speed rationale: Bolt Launcher flies 120 m/s (weaponRows.ts). 160 max
sits in a hole in the arsenal ladder - bolt 120 < longbow 160 < auto/chain
slugs 250 < railgun 400 - so the full-draw arrow is distinctively flat
and fast without touching hitscan-tier. 60 min makes tap-shots lob like
a grenade: useless past close range, which is correct - panic-tapping
should feel weak.

Damage rationale vs the class table (light 75 / medium 125 / heavy 200
- botClasses.ts is relative to base 100): full draw one-shots LIGHT at
~35 margin, and light dies already at 0.41s of draw (75 dmg) - barely
past half commitment. Medium never dies to one arrow (125 vs 110: left
at 15), heavy eats two minimum. Niche: the light-hunter, counter to the
fastest most fragile targets, honestly unable to delete mediums. No
headshot multiplier in v1 - the arc IS the skill multiplier, and
crit-on-a-projectile-arc double-counts the same skill. 25 min is a
finishing tickle. Open tuning tension: 110 means a 0.41s snap-draw
already kills light (duel weapon) vs dropping max dmg to ~85-90 so
light dies only near FULL draw (ambush weapon) - first playtest decides.
(tune hard after first playtests.)

### Movement cost: deliberately none

Hanzo pays -30% move speed while drawing. That lever does not transplant:
in Tribes walk speed is irrelevant most of the time - movement cost lives
in jet energy, air control, and time-commitment to a line. Options
considered:

1. NOTHING (chosen): the draw time itself is the cost. Committing 0.7s
   to a full-power shot means committing your line; you cannot juke and
   charge simultaneously because aiming a moving arc from a moving
   platform takes all your bandwidth. The Tribes-native use pattern is
   the inversion of Overwatch's: you draw WHILE skiing a long approach -
   pre-commitment synergy with momentum, a use pattern no hitscan or
   bolt has.
2. Energy trickle while holding: rejected - incentivizes never holding,
   which kills the hold-and-wait-for-the-peek gameplay that is the
   weapon's identity.
3. Air control reduction: rejected - subtle, hard to feel, easy to resent.

The cost that DOES exist is visual (below): a drawn bow occupies your
sightline, and at ski speed vision is real currency.

## The arrow in the world

- Gravity-arc projectile, family sibling of the Hornet shell. Same sim,
  same wire, same rewind lanes.
- Sticks in terrain AND players. The stick machinery was just built and
  battle-proven for the Hornet (victim-relative ride, bone-true visual
  glue, staticBlast live-victim measurement). An arrow in a heavy's
  chestplate riding him downhill is the best free visual in the game.
- NO explosive payload. This is the differentiation from everything else
  that sticks: the longbow's arrow is a kinetic kill, damage on contact,
  no blast, no splash, no merge. The stick is the corpse/cosmetic state,
  not a charge waiting to detonate. Embed corpse visual already exists
  (javelin-style `embeds` corpse path in projStuck) - the arrow is the
  purest embed weapon in the game.
- Arrows persist stuck in terrain for a while (tune: 20-30s?) - the
  battlefield accumulates arrow-corpse evidence of a lane being watched.
  Area denial by information, not by blast.

## Viewmodel: a bow with no arms

The arsenal's language is floating self-operating weapons - spinning
chaingun, self-feeding Hornet drum. The longbow is a POWERED compound
bow: pulleys, cables, machined limbs in the kit's steel-and-brake-ring
language. The string draws itself. No hands needed, no hands exist,
consistency holds.

### Pose is state (the new viewmodel requirement)

First weapon where pose is a state machine, not one pose plus recoil:

- IDLE: low-right, canted ~15.5 deg (LB_CANT_ROLL -0.27), mostly out
  of the sightline. At 40 m/s ski speed, screen real estate is sacred;
  a vertical bow center-frame is unacceptable.
- RAISING (first ~150ms of draw input): bow swings up into frame as
  the string starts back. Not charge yet - commitment theater.
- DRAWING/HELD: centered, string back, limbs flexed, arrow nocked.
  Occupies sightline = the real movement-adjacent cost.
- RELEASE: string snap forward, bow drops back toward idle cant,
  recovery masked by the settle.

AS-BUILT cant note (2026-12-16, supersedes the original 30-45deg
idle/verticalizing-draw sketch): the implemented philosophy is
traditional instinctive-archery form - the cant is a HOLD style kept
consistent through the draw, deepening slightly at full commitment
(1 + raise*0.9 multiplier): ~15.5deg idle, ~29deg at full draw. A web
research sweep of real-world cant angles backs the number: traditional
shooters cluster at 10-25deg (typical ~20), aggressive hunting cants
run 30-45deg situationally, and the cant's whole purpose matches this
weapon's design cost - it clears the upper limb from the sight picture
and aligns the arrow under the shooting eye (World Archery coach
manual: ancient longbow designs needed up to 20deg just for
consistency). 29deg full-draw is the upper normal band: limb fully
clear of the sightline without reading as a trick shot. The accuracy
cost of extreme cant is a physical-archery effect (archer's paradox
alignment) and does not exist in-game.

Feedback is diegetic throughout: string travel, limb flex, arrow glow.
No arms required because no part of the draw is hand-mediated. Audio:
cable-twang plus a railgun-adjacent crack at full draw - speed of sound
sells 160 m/s. Prototype the raise-draw-release cycle in gunlab FIRST:
if it is not snappy there, no stat row saves the weapon.

Note: `bowBolt`/`bowDrum` meshes already exist in the asset census
(deadAudit rows) - investigate before modeling anything; the cheapest
first vm may be assembly, not sculpture.

## Server authority: the draw claim

New trust surface, needs an explicit decision:

- Client sends draw-start intent (timestamped) and loose intent. Server
  computes charge = clamped elapsed time between them, tolerance for
  jitter (~50ms slack). Arrow speed/damage derive server-side from the
  clamped charge - client prediction mirrors the same math for feel.
- Wire: the projectile spawn needs a speed/damage the spawn edge already
  carries (per-shot velocity is inherent), so no new wire shape - the
  power lives in the launch vector. Damage scaling needs verification:
  if directDamage is table-only, a per-shell damage multiplier rides
  the existing dmgScale/power plumbing in serverBlast.
- Bots: draw behavior is a hold-duration decision per shot - long draws
  for far targets, tap-draws in panic range. Same dial escalation as
  every other weapon skill.

## Class placement (open)

Candidates:

- LIGHT: precision caliber ladder says light=precision (2026-10-24
  doc). A skirmisher archer fits, but light already owns the Hornet's
  new territory.
- MEDIUM (lean): the solid-hitter fantasy, mid ordnance tier, pairs
  with the capper/skirmish ecosystem without crowding light.
Decide before implementation - it sets hp-relative damage expectations
more than any number above.

## Implementation map (Hornet template)

The hornet pipeline is the checklist (see 2026-10-29 weapon architecture
+ registration plan for the full blast radius):

1. shared/weaponRows.ts stat row + WeaponType enum; marker fields for
   derived sets (stick, gravity arc, no-blast).
2. NEW: draw-state input plumbing - fire-held/fire-released through
   input journal, prediction, and server intent. THE novel work item.
3. Server: charge clamp at loose, speed/damage scaling, embed-on-contact
   for both terrain and players.
4. Client: bowConfig + weapon configs + slot defs, vmKey family,
   draw-state machine viewmodel, charge feedback (glow + audio ramp).
5. Bots: draw-duration decision in the brain's fire cycle.
6. Scenario tests: min/max charge numbers, cancel-no-spend, stick-in-
   player ride, draw-while-moving (no artificial slowdown!), server
   clamp rejecting over-claimed charge.
7. Changelog, then the vm iteration loop against real FOV-55 frames.

## Open questions

- Min-draw spam: 2 shots/s at 25dmg/60mps - harmless or degenerate?
  Watch first. If degenerate: brief refire delay after release, or
  minimum draw floor.
- Arrow hitbox: Hanzo arrows are generous (0.125m radius, "tree trunks"
  meme). Start honest (projectile standard), tune up if the arc+travel
  composite makes hits feel impossible.
- Does a stuck arrow in a living player do anything besides ride?
  v1: no. The horror-but-maybe-awesome alternative (bleed, or the
  victim pulling it out as an interaction) is a separate design.
- Full-draw hold duration: infinite (Hanzo) or decay/overdraw? v1:
  infinite - simpler, and the vision cost already taxes holding.

## Status

2026-12-15 - v1 IMPLEMENTED on the agent/longbow worktree branch: server charge measurement, client prediction scaling, viewmodel pose machine, bot draw operation, loadout enrollment. Open playtest questions unchanged: min-draw spam cadence, 110-vs-85 max damage, class placement. Gunlab visual iteration pending - the v1 geometry is kit-bash proportions.
