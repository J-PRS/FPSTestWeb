/** Leaf module for the movement sim's shared constants and types -
 *  movement.ts (the sim) and movementForces.ts (the force helpers) both
 *  import from here, keeping the dependency graph acyclic. */

// World gravity - THE experiment knob. Everything below it in this file
// derives from it so flipping this one number rescales the feel; the
// reference tuning was done at G_REF and the derivations preserve the
// reference feel's invariants (jump apex height, held-jet max climb).
export const GRAVITY = -20;

// Reference tuning point. Jump/jet constants are NOT hand-set: they are
// height-preserving rescalings of the reference values, so a gravity
// experiment can't silently buff/nerf mobility. Reverting the experiment
// is setting GRAVITY back to -28 - the derivatives return exactly the
// reference constants (verified in tests/movementGravity.test.ts).
const G_REF = 28;
const JUMP_REF = 9.8;
const JET_REF = 35;
// Medium class mass anchors the jet solve - light/heavy land within a
// percent or two of height-parity either side of it.
const JET_MASS_REF = 1.15;

const gMag = Math.abs(GRAVITY);
// Jump: apex H = v^2/2g, so height parity wants v scaled by sqrt(g/g0).
const jumpDerived = JUMP_REF * Math.sqrt(gMag / G_REF);
// Held jet: max height per tank H = u(u-g)t^2/2g (u = thrust accel,
// t = tank burn time). Height parity solves u'(u'-g)/g = u0(u0-g0)/g0
// for the quadratic root u'. Naive ratio scaling would preserve the
// thrust/weight ratio but shrink the height by exactly the gravity
// ratio - the coast phase after flameout is gravity-priced too.
const u0 = JET_REF / JET_MASS_REF;
const hParity = (u0 * (u0 - G_REF)) / G_REF;
const jetDerived = ((gMag + Math.sqrt(gMag * gMag + 4 * gMag * hParity)) / 2) * JET_MASS_REF;

// Blast/knockback impulses: loft height H = vy^2/2g prices the VERTICAL
// component against gravity, so the impulse funnel scales dv.y by the
// same sqrt(g/g0) factor as jumpSpeed - an unscaled discjump pops 40%
// higher at g20, exactly the silent mobility buff the derivations exist
// to prevent. Horizontal components stay raw: sideways speed has no
// gravity price. Identity at the reference point (scale 1 at g28).
export const IMPULSE_VY_SCALE = Math.sqrt(gMag / G_REF);

export const MOVEMENT_CONFIG = {
  // Walk cap at speedScale 1 - T2's medium (12 m/s). Class scales hit
  // T2's spread: light ≈15, medium 12, heavy ≈7.
  maxVelocityGround: 12,
  groundAccelerate: 800,
  // T1 traction: GROUNDFORCE/MASS × GROUNDTRACTION = (9·40/9) × 3 = 120 -
  // the bounded accel that converges grounded velocity toward the walk
  // wish. It's the force skiing exists to dodge.
  groundTractionAccel: 120,
  maxPassiveAirvel: 10,
  airControl: 0.2,
  terminalVelocity: 100,
  jumpSpeed: jumpDerived,
  autoHop: true,
  // Generous grounding - Tribes walkers stay glued: any terrain is
  // walkable at any angle, and a lip/crest under this height never
  // reads airborne (the air-control steal + walk→jump anim flicker a
  // strict gate produced). A real launch - explosion loft, jet burn,
  // jump takeoff - clears the snap via the vel gate.
  groundSnapDistance: 0.6,
  // Walkers glue downhill harder than movers: a descent can drop past
  // the 0.6m band in one step, and without a deeper reach the body
  // goes ballistic over terrain a Tribes walker just walks down
  // (Torque findContact probes BELOW the feet - this is that probe).
  // Only reachable below stickSpeed, so movers can't vacuum to dirt.
  walkGlueDistance: 1.4,
  groundLaunchVel: 3,
  // T1 parity: contact lingers 256ms (MAXJUMPTICKS=8 @ 32ms) after the
  // surface is lost - gentle crest hops stay grounded, real launches don't.
  groundGraceT: 0.256,
  // Skiing: friction toggle only - no artificial accel/boost/lift, but a
  // skier counts as grounded a little higher off the surface.
  skiTargetDistance: 0.5,
  playerHeight: 1.8,
  // Structure ledges within this of the feet claim as floors (stairs);
  // anything taller is a wall. The body's floor query caps at
  // feet + stepUp so an overhead deck can't teleport it up.
  stepUp: 0.55,
  // Jetpack thrust. The kinematics live in the sim; the energy economy
  // is modelled by the server shadow (RoomMoveSim) so a client can't
  // claim more jet than the tank allows - numbers mirror the client's
  // skills.ts economy.
  jetForceUp: jetDerived,
  jetForceDir: 10,
  // Horizontal-speed ceiling for jet thrust's velocity-aligned share:
  // past it only the perpendicular (steering) share applies - jets
  // steer and lift but can't pump forward speed forever. Ports the
  // maxForwardAccelSpeed rule from the Unity RB_Controller jetpack.
  jetMaxFwdAccel: 50,
  // Sprint (juggernaut channel): while the input flag is up and the body
  // is in ground contact, horizontal velocity ROTATES toward the wish
  // direction at a capped rate instead of traction's instant converge,
  // and powered accel builds speed along the current heading with no
  // walk cap - terrain interruption is the only limiter. Releasing the
  // wish keys coasts (no accel, no traction stop) - the way out is
  // releasing sprint or a jump. Turning commitment scales with speed
  // naturally: the same rad/s is a tight arc slow, a wide arc fast.
  sprintAccel: 18,       // m/s^2 along current heading while grounded
  sprintTurnRate: 2.5,   // rad/s the horizontal velocity may rotate toward wish
  // T1 collision damage (floodyberry part 3): every contact kill with
  // -v·n past minSpeed pays (impact - minSpeed) * scale of the health
  // bar. Damage is a FRACTION - callers multiply by maxHealth. The
  // normal-component read is what makes downslope landings free at any
  // speed (skiing exists because v·n ≈ 0, not because of a speed cap).
  fallDamageMinSpeed: 25,
  fallDamageScale: 0.005,
  // Below this share of max hp the landing is absorbed entirely - a
  // grazed knee shouldn't chip the bar (dust + shake still fire).
  fallDamageAbsorbFrac: 0.1,
  // Player-vs-player contact: capsule half-width and the elastic share
  // of the bump - a juggernaut eating a capper keeps most of its line,
  // the light one takes the shove (Tribes bodyblock, not a brick wall).
  playerRadius: 0.6,
  bodyRestitution: 0.55,
  // Gameplay water (a map `water` block - see MoveSim.waterLevel). A body
  // whose feet are below the surface is a buoyant volume: linear drag
  // bleeds every axis (deterministic - no exp), buoyancy cancels gravity
  // at a partial submergence so a swimmer floats with the eye at the
  // surface, a sink clamp keeps a diver off the floor, and a water landing
  // waives fall damage. All scaled by submersion; a map with no water
  // level runs none of it, so every dry map is bit-identical.
  waterDrag: 3.2,        // per-second linear damping at full submergence
  waterBuoy: 46,         // upward accel at full submergence (> |GRAVITY|)
  waterSinkSpeed: 5,     // terminal sink (m/s) - no free dive to the bed
  waterSwimAccel: 260,   // horizontal wish push while submerged (m/s²)
  waterSwimSpeed: 6,     // horizontal speed cap in water (m/s)
  // Water dome (the watersphere pack): a POCKET of sea dropped on the
  // ground. Same drag law as the sea, but no buoyancy (it is a puddle,
  // not a sea - nothing floats up out of it) and no fall-damage waiver.
  // The cap is the slow: a body wading through tops out at the cap
  // instead of its class speed, so a skier blasting past loses the run.
  waterDomeDrag: 6.5,    // per-second linear damping at full submersion (all axes)
  waterDomeSpeed: 5,     // horizontal speed cap inside the dome (m/s)
  // Tether snare (the tether pack): outward speed bled per second by how
  // fast you're going - a full stop under tetherStopSpeed, 20% at
  // tetherMidSpeed, nothing at tetherFreeSpeed. Fast skiers blow through.
  // It is a ground trap, not an invisible vertical column: only bodies
  // within tetherHeight of the knot can be held.
  tetherHeight: 3,
  tetherStopSpeed: 20,
  tetherMidSpeed: 60,
  tetherMidSlow: 0.2,
  tetherFreeSpeed: 80,
  // Swinging chain (belt Chain, ropePull): spring accel per metre of
  // over-length (m/s^2 per m), the over-stretch past which outward
  // velocity is deleted outright (m), and the hard attach lifetime (s).
  chainSpring: 30,
  chainKillStretch: 1.5,
  chainMaxTime: 20,
  // Walk-pay bungee: grounded + no ski/jet + moving away past natural
  // length pays the chain out up to chainMaxPay metres; any other gait
  // bleeds it at chainContractRate m/s so ropePull (len + pay) hauls
  // the body back to natural length.
  chainMaxPay: 25,
  chainContractRate: 25,
  // Jump-while-airborne release kick (m/s) - the QuakeC hook's hop-off.
  chainJumpOff: 5 } as const;

/** Fraction of horizontal speed a tether bleeds per second at speed v
 *  (1 = full stop). Piecewise linear through the three MOVEMENT_CONFIG
 *  anchors; zero at and above tetherFreeSpeed. */
export function tetherSlow(v: number): number {
  const c = MOVEMENT_CONFIG;
  if (v <= c.tetherStopSpeed) {return 1;}
  if (v <= c.tetherMidSpeed) {return 1 - (1 - c.tetherMidSlow) * (v - c.tetherStopSpeed) / (c.tetherMidSpeed - c.tetherStopSpeed);}
  if (v >= c.tetherFreeSpeed) {return 0;}
  return c.tetherMidSlow * (c.tetherFreeSpeed - v) / (c.tetherFreeSpeed - c.tetherMidSpeed);
}


export interface Vec3Like { x: number; y: number; z: number }

export interface MoveState {
  pos: Vec3Like;
  vel: Vec3Like;
  yaw: number;
  pitch: number;
  onGround: boolean;
  /** Team id when the host knows it - lets team-gated colliders (gate
   *  shields) pass allies while blocking enemies. Absent = unaffiliated,
   *  shields treat the body as hostile. */
  team?: string;
  /** Bow draw banked (Longbow): ground speed caps at 70% while the
   *  string is back - the Hanzo commitment tax. Airborne skiing is
   *  untouched: the draw costs footing, not the ski line. Both ends
   *  stamp it off the same bank/loose timeline the charge itself rides. */
  bowDrawing?: boolean;
}
