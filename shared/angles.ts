/**
 * angles - shortest-arc yaw interpolation shared by the live remote
 * interp and demo playback so both pick the same wrap convention.
 * A naive a+(b-a)*t swings the wrong way across ±π (a 10°→350° turn
 * reads as a full spin backwards).
 */

/** Shortest signed distance a→b in radians, in (-π, π]. */
export function wrapAngleDelta(delta: number): number {
  // Constant-time wrap - the while-loop form degenerated linearly once
  // integrated yaws grew unbounded over a session: face() re-integrates
  // yaw without wrapping, so delta magnitude grows ~2pi per full turn and
  // the loop spun once per turn PER CALL (measured 17.5% of a throttled
  // client profile after minutes of play). % + one branch is exact for
  // the same (-pi, pi] contract and immune to input magnitude.
  const TAU = 2 * Math.PI;
  let d = delta % TAU;
  if (d > Math.PI) {d -= TAU;}
  else if (d < -Math.PI) {d += TAU;}
  return d;
}

export function lerpAngle(a: number, b: number, t: number): number {
  return a + wrapAngleDelta(b - a) * t;
}
