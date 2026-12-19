/** Melee flavors - the variety picker riding the shared swing chassis.
 *  Spec: _docs/2026-12-16_MELEE_FLAVORS_SPEC.md. Melee stays universal
 *  (every build has it); the pick flavors the swing. The server re-derives
 *  every number here at adjudication time, so client rows are prediction,
 *  never authority. */

export type MeleeFlavor = 'mace' | 'dagger';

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
}

export const MELEE_FLAVORS: Record<MeleeFlavor, MeleeFlavorRow> = {
  // The baseline swing - mid rate, mid reach, big knockback shove.
  // Numbers are the live WeaponType.Melee row, unchanged.
  mace: { label: 'Mace', damage: 100, interval: 0.5, reach: 3.2, arcDot: 0.55, knockback: 40 },
  // The spam wish: double-time chain, weak hits, short tight arc.
  // Proof variant for the flavor system (spec launch flavor 2).
  dagger: { label: 'Dagger', damage: 35, interval: 0.25, reach: 2.2, arcDot: 0.7, knockback: 15 },
};

export const MELEE_FLAVOR_ORDER: readonly MeleeFlavor[] = ['mace', 'dagger'];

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
