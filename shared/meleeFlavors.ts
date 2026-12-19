/** Melee flavors - the variety picker riding the shared swing chassis.
 *  Spec: _docs/2026-12-16_MELEE_FLAVORS_SPEC.md. Melee stays universal
 *  (every build has it); the pick flavors the swing. The server re-derives
 *  every number here at adjudication time, so client rows are prediction,
 *  never authority. */

export type MeleeFlavor = 'mace' | 'dagger' | 'sword' | 'maul';

export interface MeleeFlavorRow {
  label: string;
  /** Flat damage a connect pays (the swing has no splash falloff - the
   *  cone either connects or whiffs). */
  damage: number;
  /** Seconds between chained swings - the hold-to-whack cadence. */
  interval: number;
  /** Authoritative reach in meters (aoeRadius on the adjudicated stats). */
  reach: number;
  /** Cone half-angle cosine - tighter arcs read as higher numbers. */
  arcDot: number;
  knockback: number;
  /** Backstab multiplier on the connect's damage - 1 means the pick has
   *  no behind-the-back bonus. */
  backstabMult: number;
}

export const MELEE_FLAVORS: Record<MeleeFlavor, MeleeFlavorRow> = {
  // The baseline swing - mid rate, mid reach, big knockback shove.
  // Numbers are the live WeaponType.Melee row, unchanged.
  mace: { label: 'Mace', damage: 100, interval: 0.5, reach: 3.2, arcDot: 0.55, knockback: 40, backstabMult: 1 },
  // The opportunist: double-time chain, modest hits, short tight
  // arc, and the x3 backstab - the cloak+shank build's whole identity.
  // 50 base (melee is single-connect moments, not dps races); x3 backstab
  // because the setup is genuinely hard to reach AND capitalize.
  dagger: { label: 'Dagger', damage: 50, interval: 0.25, reach: 2.2, arcDot: 0.7, knockback: 15, backstabMult: 3 },
  // The all-rounder: quicker than the mace, harder hits than the dagger,
  // a clean slash arc, and a modest x2 backstab for the flank setup.
  sword: { label: 'Sword', damage: 75, interval: 0.4, reach: 2.8, arcDot: 0.6, knockback: 25, backstabMult: 2 },
  // The commitment piece: slowest chain, biggest hit, longest reach,
  // widest arc, hardest shove. The overhead chop commits you - whiff
  // recovery is the real cost, not the windup (that stays cosmetic
  // until a flavor gets a server-side delay).
  maul: { label: 'Maul', damage: 150, interval: 1, reach: 3.4, arcDot: 0.5, knockback: 60, backstabMult: 1 },
};

export const MELEE_FLAVOR_ORDER: readonly MeleeFlavor[] = ['mace', 'dagger', 'sword', 'maul'];

export function isMeleeFlavor(v: unknown): v is MeleeFlavor {
  return typeof v === 'string' && v in MELEE_FLAVORS;
}

/** WeaponStats-shaped overlay for one flavor - the adjudication path
 *  consumes plain weapon stats, so the flavor row patches the Melee row
 *  instead of forking the sweep. */
export function flavorStats(flavor: MeleeFlavor): { aoeDamage: number; aoeRadius: number; knockbackForce: number; fireInterval: number } {
  const f = MELEE_FLAVORS[flavor];
  return { aoeDamage: f.damage, aoeRadius: f.reach, knockbackForce: f.knockback, fireInterval: f.interval };
}
