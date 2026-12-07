import { urlParams } from '../core/params.js';
/** Lead candidacy, pure for the invariant tests. Ballistic flight (the
 *  original layer): under-predict deliberately at 80%/250 cap - the
 *  render must always trail truth slightly, so every correction is a
 *  forward catch-up, invisible as natural motion. Fast grounded movers
 *  (skiers/runners): no ballistic arc, but velocity continuation at
 *  these horizons is the same bet the asymmetry budget already pays for
 *  - a victim at 25m/s virtually never reverses within 200ms, and the
 *  down-slew cap means even a wrong lead can only stall the render,
 *  never reverse it. Without it grounded combat victims render the full
 *  interp lag stale (measured: dL 4-6m at prod) and hits land visibly
 *  behind the model. Shallower than ballistic (60%/200): strafe-dodge
 *  reversals live at low speed and the spd gate keeps them out.
 *  gravity=false for grounded leads - terrain contact cancels it. */
// ?lead= scales the under-prediction fractions - the feel-test dial.
// 1.0 is the shipped design (trail-by-design); ~1.5-1.7 pushes grounded
// leads to ~100% of view lag (render sits AT the wire head) and airborne
// past it. The asymmetry budget intentionally has room there; the dial
// exists so the tradeoff is a thing you feel, not a thing you argue.
const LEAD_SCALE = Number(urlParams.get('lead') ?? 1);

export function leadCandidacy(c: { airborne: boolean; vertish: boolean; spd: number; viewLagMs: number }): { ms: number; gravity: boolean } {
  if (c.airborne && c.vertish && c.spd > 15) {return { ms: Math.min(250, c.viewLagMs * 0.8 * LEAD_SCALE), gravity: true };}
  if (c.spd > 15) {return { ms: Math.min(200, c.viewLagMs * 0.6 * LEAD_SCALE), gravity: false };}
  return { ms: 0, gravity: false };
}

/** Lead slew step. Rates in ms of lead per second of wall time: up fast
 *  (forward correction is invisible), down capped at 800 - the rubberband
 *  math. Target = sample + v*lead, so decaying the lead at r ms/sec drags
 *  the render target backward at v*(r/1000) m/s; capping r below 1000
 *  means the drag can never exceed the victim's own forward speed, so the
 *  target may stall but physically cannot reverse. THE invariant the
 *  trailing-only design stands on. */
export function leadSlewStep(current: number, target: number, dt: number): number {
  const upRate = 3 * dt * 1000;
  const downRate = 0.8 * dt * 1000;
  const delta = target - current;
  return current + (delta > 0 ? Math.min(upRate, delta) : Math.max(-downRate, delta));
}
