/**
 * Perk table - passive loadout modifiers. Up to two perks per player
 * (slots perk/perk2), chosen in the loadout UI and announced at join
 * (`join.perk`/`join.perk2`) so the SERVER can
 * enforce the mechanics it owns: damage resist applies in applyDamage,
 * max health sets the heal/spawn cap, passive regen ticks in GameServer.
 *
 * All numbers are modifiers on the base values in client/core/config.ts -
 * multipliers default to 1, additive fields to 0. A new perk is one row
 * here + its modifiers being read where they apply (they're looked up by
 * name, never scattered).
 */

export type PerkId = 'none' | 'featherjets' | 'plated' | 'armored' | 'lifesteal' | 'regenerator' | 'overcharge' | 'sharpshooter' | 'bombardier' | 'juggernaut' | 'scavenger' | 'lightfoot' | 'airtank' | 'reach' | 'featherfall' | 'jumpstart' | 'slugger' | 'recon' | 'chambered' | 'inverter' | 'discJockey' | 'precog';

export interface PerkMods {
  /** Jet fuel burn multiplier (1 = normal, 0.7 = 30% thriftier). */
  jetDrain: number;
  /** Jet fuel recharge multiplier while off the jet. */
  jetRegen: number;
  /** Fraction of incoming damage ignored (0.25 = quarter resist). */
  damageResist: number;
  /** Flat bonus to max health. */
  maxHealth: number;
  /** Fraction of max health restored on a MELEE kill (1 = heal to full).
   *  Event-shaped survivability: hits-to-kill math never changes - the
   *  payoff only lands on a kill edge, not inside every hit. */
  meleeHeal: number;
  /** Passive health regen, hp per second. */
  regen: number;
  /** Extra regen accrued per unhurt second (ramps up the longer you go untouched). */
  regenRamp: number;
  /** Energy pool recharge multiplier (cloak/shield/mend all share it). */
  energyRegen: number;
  /** Direct-hit damage multiplier (1.2 = +20% on hits that land dead-on). */
  directDamage: number;
  /** Blast radius multiplier - NOT damage (0.6 = tighter boom). */
  aoeRadius: number;
  /** Knockback impulse taken multiplier (0.6 = hard to push around). */
  knockbackTaken: number;
  /** Self-heal pickup effectiveness (1.5 = nuggets patch 50% more). */
  healBoost: number;
  /** Damage taken from your own blasts (0.5 = disc-jumps half price). */
  selfDamage: number;
  /** Energy pool multiplier (1.5 = cloak/shield/mend last half again as long). */
  energyMax: number;
  /** Pickup + flag touch radius multiplier (1.25 = grab a quarter farther out). */
  pickupRadius: number;
  /** Fall-damage hp soaked per 1 energy burned (20 = a full tank eats
   *  1200hp of landings - double the shield skill's 10:1 rate).
   *  Soak happens before the damage funnel: a covered landing never
   *  fires a hit at all. */
  fallSoak: number;
  /** m/s launch granted on the ski-press edge, only while below the
   *  class walk cap (0 = no Jumpstart). A get-moving burst - at pace
   *  it does nothing, so it can't be milked for speed. */
  jumpstart: number;
  /** Held-tokens-per-plating-point divisor (10 = base hoard plating).
   *  Flat -1 per damage instance per point. */
  platingPer: number;
  /** Plated: +1 plating per N current hp, floored - heavies on a hoard
   *  become walking fortresses (150hp = +3 plating before tokens). 0=off. */
  hpPlating: number;
  /** Momentum: projectile launch speed cap (m/s) - excess converts to
   *  direct-hit damage at min(1.5, origSpeed/cap). 0 = off. */
  projSpeedCap: number;
  /** Recon: multiplier on how long a contact YOU personally spotted
   *  stays on your IFF after it breaks sight (1 = base linger). Server-
   *  stamped per viewer - teammates never inherit your memory. */
  intelLinger: number;
  /** Chambered: at most one live projectile per owner - spawning a new
   *  shell silently fades the previous one (no blast). 0 = off. */
  singleChamber: number;
  /** Chambered: direct-hit bonus fraction the flying shell earns,
   *  ramping 0 → this across the weapon's full fire interval in 0.1s
   *  bands (1 = +100% by refire time). */
  flyRamp: number;
  /** Inverter: energy granted per damage instance dealt to another
   *  player (1 = one point per hit event, any size). Server-side grant
   *  only - the shadow tank is authority, clients reconcile. */
  energyPerHit: number;
  /** Disc Jockey: use full shooter velocity for projectile launches. */
  fullInheritance: number;
  /** Precog: paint the ballistic landing point of a no-input fall.
   *  Purely informational and self-only - nothing for the server to
   *  enforce, the client just reads the flag. */
  precog: number;
}

export function projectileInherit(inherit: number | undefined, mods: Readonly<PerkMods>, fallback = 0.5): number {
  if (inherit === 0) {return 0;}
  return mods.fullInheritance > 0 ? 1 : (inherit ?? fallback);
}

const ZERO: PerkMods = { jetDrain: 1, jetRegen: 1, damageResist: 0, maxHealth: 0, meleeHeal: 0, regen: 0, regenRamp: 0, energyRegen: 1, directDamage: 1, aoeRadius: 1, knockbackTaken: 1, healBoost: 1, selfDamage: 1, energyMax: 1, pickupRadius: 1, fallSoak: 0, jumpstart: 0, platingPer: 10, hpPlating: 0, projSpeedCap: 0, intelLinger: 1, singleChamber: 0, flyRamp: 0, energyPerHit: 0, fullInheritance: 0, precog: 0 };

/** Regenerator wind-up: the ramp only accrues after this many unhurt
 *  seconds - sustained combat denies the perk entirely instead of
 *  trickling between hits. Shared: server tick + client mirror. */
export const REGEN_DELAY_S = 5;

export const PERKS: Record<PerkId, { name: string; blurb: string; mods: Partial<PerkMods> }> = {
  none:        { name: 'No Perk',     blurb: '', mods: {} },
  featherjets: { name: 'Featherjets', blurb: 'Jets burn 20% less', mods: { jetDrain: 0.8 } },
  plated:      { name: 'Plated',      blurb: '+1 plating per 50 current health; fat carriers shrug chip hits', mods: { hpPlating: 50 } },
  armored:     { name: 'Armored',     blurb: 'Take 40% less damage below 20% health', mods: { damageResist: 0.4 } },
  lifesteal:   { name: 'Lifesteal',   blurb: 'Melee kills heal to full, lance kills half', mods: { meleeHeal: 1 } },
  regenerator: { name: 'Regenerator', blurb: 'Regenerate up to 4 hp/s after 5s unhurt; ramps in from there', mods: { regenRamp: 0.4 } },
  overcharge:  { name: 'Overcharge',  blurb: 'Energy recharges 50% faster', mods: { energyRegen: 1.5 } },
  sharpshooter:{ name: 'Sharpshooter',blurb: '+20% direct hits, -40% blast radius', mods: { directDamage: 1.2, aoeRadius: 0.6 } },
  bombardier:  { name: 'Bombardier',  blurb: '+40% blast radius, -25% direct hits', mods: { directDamage: 0.75, aoeRadius: 1.4 } },
  juggernaut:  { name: 'Juggernaut',  blurb: 'Take 80% less knockback', mods: { knockbackTaken: 0.2 } },
  scavenger:   { name: 'Scavenger',   blurb: 'Pickups heal 50% more', mods: { healBoost: 1.5 } },
  lightfoot:   { name: 'Lightfoot',   blurb: 'Own blasts deal 50% less self-damage', mods: { selfDamage: 0.5 } },
  airtank:     { name: 'Airtank',     blurb: '+50% energy pool', mods: { energyMax: 1.5 } },
  reach:       { name: 'Reach',       blurb: 'Grab pickups and flags from 25% farther', mods: { pickupRadius: 1.25 } },
  featherfall: { name: 'Featherfall', blurb: 'Fall damage energy shield, 20 hp per energy point', mods: { fallSoak: 20 } },
  jumpstart:   { name: 'Jumpstart',   blurb: 'Ski launch: pressing ski boosts +8 m/s, up to run speed +8', mods: { jumpstart: 8 } },
  slugger:      { name: 'Slugger',     blurb: 'Shells capped at 120 m/s - capped speed pays back up to 1.5x direct damage', mods: { projSpeedCap: 120 } },
  recon:       { name: 'Recon',       blurb: 'Contacts you spot yourself linger 3x longer on your IFF', mods: { intelLinger: 3 } },
  chambered:   { name: 'Chambered',   blurb: 'One projectile in the air, up to x2 damage over time on direct hits.', mods: { singleChamber: 1, flyRamp: 1 } },
  inverter:   { name: 'Inverter',   blurb: '+1 energy every time your damage lands on an enemy', mods: { energyPerHit: 1 } },
  discJockey: { name: 'Disc Jockey', blurb: 'Your projectiles have 100% inheritance.', mods: { fullInheritance: 1 } },
  precog:     { name: 'Precog',      blurb: 'Shows where you will fall if you let go of all inputs', mods: { precog: 1 } },
};

export const PERK_ORDER: PerkId[] = ['none', 'featherjets', 'plated', 'armored', 'lifesteal', 'regenerator', 'overcharge', 'sharpshooter', 'bombardier', 'juggernaut', 'scavenger', 'lightfoot', 'airtank', 'reach', 'featherfall', 'jumpstart', 'slugger', 'recon', 'chambered', 'inverter', 'discJockey', 'precog'];

/** Chambered applies only to deliberate guns - below this interval a
 *  pull neither fades the in-flight shell nor earns the ramp. */
export const CHAMBERED_MIN_INTERVAL = 0.45; // 0.4s guns (autocannon) evicted 2026-12-14: its cadence is hose-adjacent, not deliberate - the ramp read as random bonus damage on a rotary

/** Is this pull inside the perk's rules? Missing stats count as eligible
 *  (unknown weapons keep the old always-on behavior). Burst fans are not:
 *  a volley is already nine shells - fading eight siblings at the muzzle
 *  was the 2026-11 flak-in-the-face bug. */
/** Sharpshooter/bombardier are a blast tradeoff: the direct-damage mod
 *  exists because the blast radius moves the other way. On a zero-radius
 *  weapon (chaingun, autocannon, shotgun, pistols) there is no blast to
 *  trade - applying the mod there reads as a free +20% hose buff with
 *  the cost line zeroed out (2026-12-14 field report). Same story below
 *  a meaningful blast: a 40% cut of the plasma gun's 2.5m or the beam's
 *  1.6m nominal radius costs nothing, so the mod only lives on shells
 *  with a real splash to lose. */
export const BLAST_TRADEOFF_MIN_RADIUS = 4;
export function blastPairedDirect(directMod: number, aoeRadius: number | undefined): number {
  return (aoeRadius ?? 0) >= BLAST_TRADEOFF_MIN_RADIUS ? directMod : 1;
}

export function chamberedEligible(fireIntervalS: number | undefined, burst = 1): boolean {
  return burst <= 1 && (fireIntervalS ?? CHAMBERED_MIN_INTERVAL) >= CHAMBERED_MIN_INTERVAL;
}

/** Chambered fly-time ramp: 1 + flyRamp * (bandedAirtime / interval),
 *  airtime quantized down to 0.1s bands so the dealt number reads the
 *  flight time back (a 1.7x hit on a 1s gun WAS a 0.7s shot). Both ends
 *  compute it off the shell's airtime - no wire field needed. */
export function flyRampMult(mods: Readonly<PerkMods>, airtimeS: number | undefined, fireIntervalS: number, burst = 1): number {
  if (mods.singleChamber <= 0 || airtimeS === undefined || !chamberedEligible(fireIntervalS, burst)) {return 1;}
  const banded = Math.floor(airtimeS / 0.1 + 1e-6) * 0.1; // 0.6/0.1 lands 5.9999 in fp - nudge keeps exact bands
  return 1 + Math.min(1, banded / fireIntervalS) * mods.flyRamp;
}

function singleMods(id: string | undefined | null): PerkMods {
  const p = PERKS[(id ?? 'none') as PerkId];
  return p ? Object.assign({}, ZERO, p.mods) : Object.assign({}, ZERO);
}

/** Min-nonzero merge for divisor/cap fields where SMALLER is stronger
 *  (platingPer/hpPlating divisors, projSpeedCap). Zero means off - it must
 *  never win the min, or the absent perk would erase the present one. */
function minNonzero(a: number, b: number): number {
  if (a <= 0) {return b;}
  if (b <= 0) {return a;}
  return Math.min(a, b);
}

/** Two-perk merge. Multipliers multiply, additive fields add, "off=0"
 *  on/off behaviors take the max, divisor/cap fields take min-nonzero.
 *  Rare real conflicts (most fields are single-perk-owned) - the rule
 *  only arbitrates those. */
export function mergeMods(a: PerkMods, b: PerkMods): PerkMods {
  return {
    jetDrain: a.jetDrain * b.jetDrain,
    jetRegen: a.jetRegen * b.jetRegen,
    damageResist: a.damageResist + b.damageResist,
    maxHealth: a.maxHealth + b.maxHealth,
    meleeHeal: a.meleeHeal + b.meleeHeal,
    regen: a.regen + b.regen,
    regenRamp: a.regenRamp + b.regenRamp,
    energyRegen: a.energyRegen * b.energyRegen,
    directDamage: a.directDamage * b.directDamage,
    aoeRadius: a.aoeRadius * b.aoeRadius,
    knockbackTaken: a.knockbackTaken * b.knockbackTaken,
    healBoost: a.healBoost * b.healBoost,
    selfDamage: a.selfDamage * b.selfDamage,
    energyMax: a.energyMax * b.energyMax,
    pickupRadius: a.pickupRadius * b.pickupRadius,
    fallSoak: a.fallSoak + b.fallSoak,
    jumpstart: a.jumpstart + b.jumpstart,
    platingPer: minNonzero(a.platingPer === 10 ? 0 : a.platingPer, b.platingPer === 10 ? 0 : b.platingPer) || 10,
    hpPlating: minNonzero(a.hpPlating, b.hpPlating),
    projSpeedCap: minNonzero(a.projSpeedCap, b.projSpeedCap),
    intelLinger: a.intelLinger * b.intelLinger,
    singleChamber: Math.max(a.singleChamber, b.singleChamber),
    flyRamp: Math.max(a.flyRamp, b.flyRamp),
    energyPerHit: Math.max(a.energyPerHit, b.energyPerHit),
    fullInheritance: Math.max(a.fullInheritance, b.fullInheritance),
    precog: Math.max(a.precog, b.precog),
  };
}

// platingPer is the one field whose "off" value is nonzero (10 = base
// hoard divisor, not a perk effect). No perk row currently sets it, but
// treat exactly-10 as absent so it neither dilutes nor doubles a merge.

// Canonical rows are immutable and shared. perkMods keeps its historical
// fresh-copy contract for callers that treat the result as scratch; hot
// read-only paths use perkModsReadonly instead of allocating the same
// loadout row every tick/projectile.
const canonicalMods = new Map<string | null, Map<string | null, PerkMods>>();

// Unknown ids all resolve through the zero row in singleMods; folding
// them to one key keeps malformed input from growing the canonical map.
function knownPerkKey(v: string | undefined | null): string | null {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(PERKS, v) ? v : null;
}

function canonicalPerkMods(id: string | undefined | null, id2?: string | null): PerkMods {
  const k1 = knownPerkKey(id), k2 = knownPerkKey(id2);
  let inner = canonicalMods.get(k1);
  const hit = inner?.get(k2);
  if (hit) {return hit;}
  let mods: PerkMods;
  if (!id2 || id2 === 'none' || id2 === id) {mods = singleMods(id);}
  else if (!id || id === 'none') {mods = singleMods(id2);}
  else {mods = mergeMods(singleMods(id), singleMods(id2));}
  Object.freeze(mods);
  if (!inner) {inner = new Map(); canonicalMods.set(k1, inner);}
  inner.set(k2, mods);
  return mods;
}

/** Shared immutable mods for read-only consumers. Mutating this object is
 *  a runtime error by design; use perkMods when a scratch copy is needed. */
export function perkModsReadonly(id: string | undefined | null, id2?: string | null): Readonly<PerkMods> {
  return canonicalPerkMods(id, id2);
}

/** Mods for a one-or-two-perk loadout. Single-arg calls are byte-for-byte
 *  the pre-two-perk behavior; pass the second slot's id to merge. Returns
 *  a fresh mutable copy so caller-side edits cannot corrupt shared rows. */
export function perkMods(id: string | undefined | null, id2?: string | null): PerkMods {
  return Object.assign({}, canonicalPerkMods(id, id2));
}

/** Armored is an underdog plate - resist only counts below 20% max HP,
 *  so it saves a nearly-dead carrier instead of soaking every mid-fight hit. */
export function effectiveResist(mods: Readonly<PerkMods>, health: number, maxHealth: number): number {
  return health < maxHealth * 0.2 ? mods.damageResist : 0;
}

/** Survivability/economy mods - the reason perk swaps bank to respawn
 *  ("HP pool, regen, jet economy re-derive at the new life, never
 *  mid-life": gaining any of these mid-fight is a free heal/sustain
 *  flip). A perk touching none of them is pure weapon/behavior and can
 *  apply the moment the pick arrives. */
const BANKED_MODS: (keyof PerkMods)[] = [
  'maxHealth', 'regen', 'regenRamp', 'jetDrain', 'jetRegen',
  'energyRegen', 'energyMax', 'damageResist', 'hpPlating',
  'meleeHeal', 'healBoost', 'knockbackTaken', 'selfDamage',
];
export function perkBanksAtRespawn(id: string | undefined | null): boolean {
  const mods = PERKS[(id ?? 'none') as PerkId]?.mods ?? {};
  return BANKED_MODS.some((k): boolean => (mods as Partial<PerkMods>)[k] !== undefined);
}

export function isPerkId(s: unknown): s is PerkId {
  return typeof s === 'string' && s in PERKS;
}

/** Effective chambered mods: the perk OR-ed with a weapon row that
 *  declares the behavior intrinsically (Bombard). Every fizzle/ramp
 *  consumer reads through this so the two never disagree. */
export function mergeChamber(mods: Readonly<PerkMods>, stats: { singleChamber?: number; flyRamp?: number } | undefined): Readonly<PerkMods> {
  const sc = stats?.singleChamber ?? 0;
  const fr = stats?.flyRamp ?? 0;
  if (sc <= mods.singleChamber && fr <= mods.flyRamp) {return mods;}
  return { ...mods, singleChamber: Math.max(mods.singleChamber, sc), flyRamp: Math.max(mods.flyRamp, fr) };
}
