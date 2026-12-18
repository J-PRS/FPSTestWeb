# Universal access, cost-scaled - the edification directive

2026-12-17. Status: PILOT LIVE, in playtesting. Spawned from a design
conversation about whether hard class-gates or cost-gates should shape
interactive systems, using 1 Corinthians 10:23 as the frame.

## The directive

"All things are lawful, but not all things are profitable. All things
are lawful, but not all things edify." (1 Cor 10:23) - and verse 24
completes it: "Let no one seek his own good, but the good of others."

As a balance architecture this is a two-part test for every interactive
system:

1. **Profitability** - never "can this exist" (it always can) but "does
   this build the game up". Explains why our best decisions were gates
   and subtractions rather than nerfs: the howitzer recoil exploit died
   by rule not tuning; ski+W bleeding momentum was lawful but wrong.
2. **Edification (the victim test)** - judge a mechanic by what it does
   to the person eating it, not just the one using it. Oneshot-but-honest
   mechanics pass: the victim can read and answer them (longbow's
   visible arc, the inflating proxy bubble, blast rings that never paint
   past the true damage edge). Mechanics invisible or hopeless for the
   victim fail no matter how good they feel.

What the verse does not do: measure the answer. "Does it edify" is a
judgment that still needs evidence - playtests, probes, duel soaks. It
is the question, not the instrument.

## The application: cost-gates instead of class-gates

Tribes Ascend hard-gates cloaking to the light class: the feature is
unlawful for two-thirds of the roster. Our model instead: **everything
is available to everyone; the cost curve is the gate.**

- **Identity comes from efficiency, not permission.** Lights stay the
  natural infiltrators because they are the only frame that can afford
  SUSTAINED cloak. Their identity is economic, not legal - strictly more
  design space, and off-meta builds exist as priced surprises instead of
  not existing.
- **Composes with the universal currency.** Jet energy is already life:
  jets, blaster, mobility all draw the same meter. Cloak competing with
  mobility for the meter is the real cost, and it is a DOUBLE cost on
  heavy frames because their escapes are more jet-dependent.

## Pilot: universal cloaking

Cloak for every frame, energy drain per second scaled by frame:

- light x1 (baseline - sustained infiltration is their class fantasy)
- medium x2, heavy x4 (the strict reading)
- medium x1.5, heavy x2 (the lenient reading)

**The multiplier debate is a disguised question.** x2/x4 says heavy
cloak is a five-second ambush tool, never a playstyle. x1.5/x2 says
heavies can genuinely run infiltration builds, just burst-cloak instead
of sustaining. Pick the philosophy first, the numbers follow. And the
philosophy IS the edification test: is a cloaked heavy mortar ambush
edifying for the victim? If yes, price it viable. If the table hates
it, price it impractical - but then be honest that the cost curve is a
soft version of the hard gate we were avoiding, which is legitimate as
long as it is a chosen answer and not an accident.

### Series lineage (researched 2026-12-17, installs on disk)

The franchise already ran this experiment three ways:

- **T1 (1998): nothing.** No cloak in the base game at all; mods added
  it later. The genre-defining game had zero stealth - jets and speed
  were the entire positional game.
- **T2 (2001): the Cloaking Pack - universal access, opportunity cost.**
  Any armor class could wear it. The price was the pack SLOT, not a
  number: cloak competed with shield pack, energy pack, ammo pack,
  sensor jammer. A cloaked heavy paid by giving up the shield that made
  heavy heavy. Continuous drain while active, fire/jets broke cloak,
  no speed scaling, no class scaling. Critically, visual stealth and
  radar stealth were split across two different packs - you could hide
  from eyes OR sensors, never both. Nobody remembers T2 cloak-heavy as
  a degenerate meta: universal access was PROVEN two decades ago,
  priced entirely by opportunity cost.
- **T:A (2012): the class-locked regression.** Infiltrator-only, the
  hard gate this doctrine rejects. Not a balance improvement - a
  loadout simplification for rigid class identity in the F2P unlock
  economy. Permission-gating is cheaper to design than cost-gating.

Our model is the third pricing architecture in the lineage: marginal
cost, universal. And T2's opportunity cost already runs in parallel
here for free: the Q-slot is one slot, so cloaking means no
blink/dash/slam - the heavy pays double before the multiplier applies.

### Pilot status (implemented 2026-12-17, commit 608508405)

Lenient reading live: light x1, medium x1.5, heavy x2 on the
motion-priced drain, ante flat 10. Endurance against the 60 tank:
light ~50s stationary, medium ~33s, heavy ~25s; at speed the motion
price dominates for every frame. Applied identically on server shadow,
local prediction, and offline bots; class swaps reprice correctly.
skillEnergy scenario pins the ordering.

Strict x2/x4 measured for comparison: heavy drops to ~12.5s stationary
- cloak stops being a build and becomes a button, infiltration ends
but so does the corner-camping sniper use case, which is arguably the
edifying one. The swap is one row in ENERGY.cloakClassMult if the
playtest convicts.

Middle path noted if strict tempts: keep lenient drain, scale the
ANTE by class instead. Every surfacing then costs real money to redo,
which punishes the pop-in-pop-out ambush loop specifically without
touching the patient sniper. Not implemented; on the table.

Playtest verdict pending - user is evaluating the lenient reading in
live matches, "i feel it might be good."

### Open questions (deliberately unresolved)

- **Weapon-weight surcharge.** Frame-scaled drain cannot see the
  difference between a cloaked heavy longbow (sneaky sniper -
  interesting) and a cloaked heavy mortar (teleporting artillery - the
  actual nightmare). A small surcharge scaling with carried siege weight
  could. Probably over-engineering for the pilot; revisit if mortar-cloak
  becomes the horror it promises to be.
- **Victim-side honesty requirements.** Under the edification test cloak
  almost certainly owes the victim a read: energy shimmer at close
  range, a decloak sound with positional authority, fire/impact forced
  decloak. Pricing alone does not make invisible damage edifying.
  T2's answer is the most victim-honest shipped in the series: cloak
  defeated eyes only, sensors still saw you unless you ALSO sacrificed
  the slot for jamming - whether our sensors/motion trackers see through
  cloak is a per-victim edification question worth answering the T2 way.
  STATUS 2026-12-18: mostly answered the T2 way - the full implementation
  truth and grading now lives in 2026-12-18_CLOAK_SYSTEM.md (fire-reveal
  everywhere incl. turrets, motion sensors see-through, mines stay dumb,
  positional decloak audio still owed).
- **Jet interaction.** Does cloak drain pause jet thrust, stack with it,
  or does thrusting while cloaked flash the outline? Each answer is a
  different infiltrator skill ceiling.

## Adoption rule for future systems

When a new interactive system is proposed, the design doc answers both
halves in writing before implementation: what makes it profitable for
the game (not merely implementable), and what makes it edifying for the
other player (not merely fun). Systems that cannot answer the second
half do not ship gated behind cost - they ship not at all, because cost
cannot fix a victim-experience failure, only hide it behind rarity.
