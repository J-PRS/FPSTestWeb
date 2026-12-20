# Skill-slot gap analysis - is there a 10th skill worth adding?

2026-12-19. Triggered by "what other skills would fit our game" after the
blink/sprint/warp juice pass. This is a roster audit, not a spec: it maps
what the nine skill slots already cover, what the belt economy already
sells, and which candidate skills would add a NEW verb rather than
re-skin an existing one.

## Current roster

`SkillId` in `client/src/entities/Player.ts:48`, dispatch in
`client/src/entities/player/skills.ts:136`:

- Mobility: bounce, blink, dash, slam, warp
- Channels (energy-held/toggled): sprint, cloak, shield, medkit
- Offense: slam only - the weakest-covered role

Plus the always-on verbs: jetpack, skiing, melee flavors, and the
loadout slots (belt item, pack deployable, 2 perks, sidearm).

## Belt overlap kills most candidates

First audit pass proposed grapple, seeker, and EMP pulse as skill-slot
additions. All three already exist as BELT throws
(`shared/weapons.ts:221-233` BELT_THROW_WEAPONS): Hook (the grapple),
Javelin (seeker-class), EMP, plus Grenade, Implodisc, ClusterBomb,
ImpactGrenade, RemoteRailgun, Armor/Heal/ProxyGrenade, SatchelCharge,
Concussion, BeltDisc, SmokeBomb, BeltSticky.

Consequence: ordnance is priced in BELT economy (one slot, nugget cost
per toss), not skill economy. Adding any of those as a skill would
create two pricing systems for the same verb - worse, it would let a
player carry BOTH (belt nade + skill nade), doubling the ordnance
budget. The skill slot must stay non-ordnance.

Grapple specifically: it exists and works (`shared/botBrain.ts:854`
hook logic, grapple-transit intent), but as a belt pick it competes
with grenades/javelin/EMP for the one belt slot. That is a real cost,
not a bug - but it means "grapple as skill" is not a gap, it is a
re-pricing decision. Moving Hook from belt to skill would free the
belt slot at the price of making grapple energy-gated instead of
nugget-gated. Worth considering ONLY if grapple-usage data shows
players want it badly enough to give up belt ordnance routinely; no
data collected yet.

## What is genuinely uncovered

Filtering candidates to skills that add a verb nothing else provides:

1. **Team aura (haste/rally)** - temporary move-speed or repair radius
   for allies. The only skill that affects OTHER players. Status
   replication exists (cloak/shield ride `status.bits()`), so a timed
   buff is plumbing-cheap. But it is dead weight in FFA/solo and only
   earns its slot in team modes.

2. **Scan pulse** - instant IFF ping revealing enemies in a radius.
   Active intel vs Recon perk's passive linger and motion-sensor
   deployables' persistent coverage. Server already knows positions;
   cost is an intel edge + marker paint. Cheap-ish, solo-viable.

3. **Cheat-death / second wind** - once-per-life survive at 1hp.
   New verb but NOT a skill mechanically: HP is server-owned, death
   flow is a health-system change. Belongs in perks or a loadout flag,
   not the skill slot.

Everything else evaluated and rejected:

- Recall beacon (inverted warp): cheap to build on skillBeacon.ts, but
  user verdict "eh i dont love it" - second mobility answer is
  redundant with warp+blink+dash already covering escape.
- Overdrive: overlaps sprint (same juggernaut fantasy, same energy
  pool). Two speed channels split the pick for no new verb.
- Decoy hologram: needs fake-player wire entity - blocked behind the
  remote-tells work (`2026-12-19_SKILL_FX_REMOTE_TELLS.md`), not
  buildable standalone.
- Time-slow / bullet-time: needs authority over remote sims, heaviest
  possible lift.
- Wall-run/glide/mantle: movement tech, not skills; ski/jet already
  own the traversal fantasy.

## Verdict

The roster is not missing a skill so much as it is missing a REASON to
pick a 10th. Nine skills is already a wide loadout space; each addition
splits picks further and every new skill pays the full cost stack
(wire claim, server validation, client FX, remote tell gap, bot brain
support in `botBrain.ts`/`botSkill.ts`).

If one is ever added, **scan pulse** is the only candidate that clears
the bar: new verb (on-demand intel), solo-viable, cheap plumbing
(existing intel/marker pipeline), and it gives recon a skill identity
instead of only a perk identity. Team aura is second, gated on team
modes mattering. Cheat-death is a perk, not a skill.

Recommended default: roster stays at nine. Revisit if play data shows
recon players starved for active intel tools, or if team modes become
a first-class mode.

## Non-goals

- No spec written - this is the audit that would precede one.
- Remote-tell work for existing skills is a separate task
  (`2026-12-19_SKILL_FX_REMOTE_TELLS.md`); any new skill inherits that
  gap regardless.
- Belt-vs-skill repricing (Hook migration) is a balance decision for
  the owner, not an engineering task.
