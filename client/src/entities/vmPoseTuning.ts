// View-model pose tuning constants. The animation envelopes decide when
// poses apply; these values are the authored where/how-far targets.

export const THROW_DIP_Y = -0.22;
export const THROW_DIP_Z = 0.06;
export const THROW_DIP_ROT = -0.12; // slight muzzle-down tilt, gun stays level-ish
export const THROW_DIP_ROLL = 0.18; // rolls outward, weapon tips to the right

export const SWITCH_DIP_Y = -0.34;
export const SWITCH_DIP_ROT = -0.35; // muzzle tips down as it holsters

// Manual-det inactive pose: shallow on purpose - the gun drops just
// enough to read INACTIVE while staying inside the viewport, muzzle
// tipping down. The full holster dip would sink it past the frustum
// floor (rest y already sits near the bottom edge at this depth).
export const EMPTY_DIP_Y = -0.03;
export const EMPTY_DIP_Z = 0.05; // pulls toward the camera - bigger in frame, not sunk
export const EMPTY_DIP_ROT = -0.3;
export const LB_CANT_Y = -0.1; // undrawn bow rides low, out of the ski sightline
export const LB_DRAW_Y = 0.12;  // drawn bow rises so the nock/arrow line sits in frame - watching the arrow come back IS the draw feedback
export const LB_DRAW_X = -0.09; // and slides toward center, same reason
export const LB_CANT_ROLL = -0.27; // outward cant - the bow leans AWAY from the screen center, keeping the ski sightline clean. ~15.5deg idle, ~29deg at full draw (the 1+raise*0.9 commitment deepening)
export const LB_SNAP_ROCK = 0.52; // rad of bow-body roll per unit sway - 30deg peak forward pitch at full draw (user 2026-12-17: pushing it theatrical to find the ceiling - 15 read too small)

export const PUNCH_X = 0.18;    // gun swings right
export const PUNCH_Y = -0.3;    // and deep - nearly holstered, not a recoil
export const PUNCH_Z = 0.06;
export const PUNCH_ROLL = 0.5;
export const PUNCH_ROT = -0.35; // muzzle tips DOWN (negative like switch) - butt-up sweep, never recoil-up
export const THRUST_Z = -0.21;  // the lance jabs ~21cm - nearly half the gun length
export const THRUST_Y = -0.015;
export const THRUST_ROT = -0.05; // slight nose-down drive - tip stays on the aim line
// The melee swing HOLSTERS the gun (the envelope hides it) instead of
// dipping it - a group dip would drag the hammer with it, and the
// hammer's poses are authored in group-rest space.
export const SWING_DIP_Y = -0.34;  // sidearm-style holster dip while the hammer swings
export const SWING_DIP_ROT = -0.35; // muzzle tips down - same lower→raise read as a swap
