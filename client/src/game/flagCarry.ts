// Local flag-carriage truth for systems that must react to it (cloak is
// force-disabled while carrying - the flag isn't the player, objective
// items don't stealth). Writers are the flag sims (offline ctf/flagrun
// per-frame, online wire edges); readers are the skill channels. A flat
// module boolean because the three flag systems never run at once, and
// per-frame rewrites make it self-healing - no edge can strand it.
let carrying = false;

export function setLocalCarry(v: boolean): void { carrying = v; }
export function localCarry(): boolean { return carrying; }

/** Wire-path rewrite: derive carriage from the live marker map plus the
 *  just-applied update (whose marker lands in the map after this runs).
 *  Extracted so net/flags stays under the function-size ceiling. */
export function syncCarryFromWire(
  markers: Iterable<{ carrier: string | null }>,
  me: string | null,
  current: { state: string; carrier: string | null },
): void {
  let carry = current.state === 'carried' && current.carrier === me;
  for (const mk of markers) {
    if (mk.carrier === me) {carry = true;}
  }
  setLocalCarry(carry);
}
