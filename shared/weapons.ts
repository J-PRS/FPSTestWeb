/**
 * Shared weapon table - THE single source of truth for anything that
 * crosses the wire or affects gameplay outcomes on both sides.
 *
 * Client configs import rendering fields from here; server imports
 * damage/knockback/ballistics to validate claims. Never duplicate a
 * stat - that path already shipped a real bug (splash falloff desync).
 *
 * weaponType is the stable wire ID (binary frames carry it as u8).
 */

import { WeaponType, type WeaponStats } from './weaponTable.js';
import { WEAPONS } from './weaponRows.js';
import { dcos, dsin, dhypot3 } from './dmath.js';
import { inv } from './invariants.js';
export const AOE_VFX_SCALE = 0.8;

/** Melee cone half-angle (cos) - ~57°. The client swings this cone for
 *  prediction; the server re-derives the same cone on the intent, so
 *  both ends need one constant or the paid set drifts from the shown set. */
export const MELEE_ARC_DOT = 0.55;
/** Flat damage a melee swing deals to creatures - the old creatureHit
 *  claim carried this, so the server sweep pays the same number. Player
 *  melee damage is aoeDamage (100) on the weapon table. */
export const MELEE_CREATURE_DAMAGE = 60;

/** Canonical launchers (Bolt + Disc) bloom their blast on a direct hit:
 *  aoeRadius × this. Shared so client prediction and server validation
 *  compute the same reach - the client claims `directHit` on the aoeShot
 *  and the server re-derives the bonus from this table, never trusting a
 *  radius over the wire. */
export const DIRECT_HIT_AOE_BONUS = 1.5;
/** Presentation aliases - `sfxKey`/`vmKey` markers on the stat row let a
 *  weapon inherit another type's sound/viewmodel family. Every sfx/geo/
 *  visual lookup resolves through these instead of carrying a copied row. */
export function sfxTypeOf(weaponType: number): number {
  return WEAPONS[weaponType]?.sfxKey ?? weaponType;
}
/** Charge-draw fraction with the tap detent: draws under 100ms all pay
 *  EXACTLY min charge - a tap is a deterministic input, not a 30-vs-90ms
 *  timing lottery. The ramp then runs the remaining window, so full draw
 *  still lands at cd.time. Server payment and client prediction BOTH read
 *  this or they diverge. */
export function chargeFrac(cd: { time: number }, elapsedS: number): number {
  const TAP_S = 0.1;
  return Math.max(0, Math.min(1, (elapsedS - TAP_S) / (cd.time - TAP_S)));
}

export function vmTypeOf(weaponType: number): number {
  return WEAPONS[weaponType]?.vmKey ?? weaponType;
}

export function directHitAoeBonus(weaponType: number): number {
  return WEAPONS[weaponType]?.aoeBonus === true ? DIRECT_HIT_AOE_BONUS : 1;
}

/** Skillshot ramp: the flagship launchers (and their belt cousins)
 *  pay direct damage × min(CAP, 1 + 2·airtime) - +20% per 0.1s of flight,
 *  so a 0.5s lead is 2× and the 4× cap lands at 1.5s. Applies to the
 *  DIRECT line only: wakes and splash stay flat, otherwise near-misses
 *  would pay like hits. airtime is server-validated on the claim, so the
 *  same formula on both ends can't drift. */
/** Primary slots a player can shoulder - the kit wire cap and the
 *  loadout menu's row count. Server validation never accepts a 4th. */
export const KIT_SLOTS = 3;
export const AIRTIME_DMG_CAP = 4;

/** Kit wire sanitize: ints in WEAPONS, deduped, capped at KIT_SLOTS -
 *  the cap IS the constraint being enforced, so overflow drops the tail
 *  rather than failing the whole declare (a long kit is sloppy, not
 *  forged). Join, kitUpdate, and the client's own announce ride it. */
export function sanitizeKit(v: unknown): number[] | undefined {
  if (!Array.isArray(v)) {return undefined;}
  const out: number[] = [];
  for (const w of v) {
    if (!Number.isInteger(w) || !((w as number) in WEAPONS)) {continue;}
    if (!out.includes(w as number)) {out.push(w as number);}
    if (out.length >= KIT_SLOTS) {break;}
  }
  return out;
}
const AIRTIME_SCALED = new Set<number>(Object.entries(WEAPONS).filter(([, w]) => w.airtimeScale === true).map(([wt]) => Number(wt)));
export function scaledDirectDamage(weaponType: number, airtime?: number): number {
  const w = WEAPONS[weaponType];
  if (!w) {return 0;}
  if (!AIRTIME_SCALED.has(weaponType) || airtime === undefined || airtime <= 0) {
    return w.directDamage;
  }
  return w.directDamage * Math.min(AIRTIME_DMG_CAP, 1 + airtime * 2);
}

export { WeaponType, idSeed, jitteredTtl, RIDE_CATCH_R } from './weaponTable.js';
export { WEAPONS } from './weaponRows.js';
export type { WeaponStats } from './weaponTable.js';

/** Claimless-combat rollout: intents (shotFired) for these weaponTypes
 *  spawn a server-authoritative shell instead of riding the
 *  shot/aoeShot claim path. One table on both ends - the client's
 *  predictor and the server's intent gate must never disagree. */
// The server sim (RoomProjectiles/projContact) models everything here:
// every weapon whose shell has a body (speed > 0) - contact pops,
// bounce + arm time, fuses, stickies, proximity wake, cluster scatter,
// ray-burst discharge, heal/armor payloads, burst fans (pellet-index
// echoes). Excluded: the body-less kinds - Melee, Lightning, Repair,
// HealBeam, Slam. Carrier-spawned bomblets count too: the cluster
// burst births them as real sim shells (scatter, bounce, fuse pop).
export const SERVER_SIMMED_WEAPONS = new Set<number>(Object.keys(WEAPONS).map(Number));
export function serverSimmed(weaponType: number | undefined): boolean {
  return weaponType !== undefined && SERVER_SIMMED_WEAPONS.has(weaponType);
}

/** Instagib room modifier: the whole arsenal collapses to one gun and a
 *  fixed hit number. Room.instagib gates every fire path server-side;
 *  these constants are the shared truth client prediction reads too. */
export const INSTAGIB_RAILGUN_DAMAGE = 200;
const INSTAGIB_WEAPONS = new Set<number>([WeaponType.Railgun, WeaponType.Hook]);
export function isInstagibWeapon(wt: number | undefined): boolean {
  return wt !== undefined && INSTAGIB_WEAPONS.has(wt);
}

/** Room-aware direct damage: instagib pays the flat rail number on every
 *  hit path (human shells, bot attacks, creature contacts) - table stats,
 *  airtime ramp and perk multipliers all sit out. Gun-game's igun pays
 *  the same flat number for EVERY weapon - the ladder's difficulty is
 *  handling, not damage. Non-modifier rooms read the plain scaled table
 *  value. */
export function roomDirectDamage(weaponType: number, instagib: boolean, airtime?: number, igun = false): number {
  // igun: table damage ×10 on directs - heavy chassis soaks the fast
  // taps, big guns stay one-shot. Splash scales separately (×5 in the
  // blast envelope) so chip pops don't one-shot either.
  if (igun) {return scaledDirectDamage(weaponType, airtime) * IGUN_DIRECT_MULT;}
  return instagib && weaponType === WeaponType.Railgun ? INSTAGIB_RAILGUN_DAMAGE : scaledDirectDamage(weaponType, airtime);
}

export const IGUN_DIRECT_MULT = 10;
export const IGUN_AOE_MULT = 10;

export const REPAIR_RANGE = 14;        // beam reach (m)
export const REPAIR_HEAL_PER_TICK = 5; // per fire tick → ~50 hp/s at 0.1s rate
export const REPAIR_MIN_TICK_S = 0.07; // server: min seconds between claims per shooter+target
export const REPAIR_ARMOR_MULT = 2;    // armor cap = this × the deployable's base hp
// Weld latch - same contract as the heal beam's SNAP/DETACH pair: acquire
// inside the tight cone/pad, a latched item holds out to the wider one so
// edge-hovering can't flicker the weld. Both ends read these (client
// prediction + server repairTarget) or beam and payment drift apart.
export const REPAIR_PAD = 1.1;          // body pick sphere radius (m) - acquire
export const REPAIR_CONE_SIN = 0.0872;  // sin(5°) - acquire cone assist
export const REPAIR_HOLD_PAD = 1.4;     // latched body pad (m)
export const REPAIR_HOLD_CONE_SIN = 0.1392; // sin(8°) - latched cone hold

// Armor-grenade economy - the plating the blast sprays is server-derived
// (claims carry no armor amount). Creatures wear it as overcap health up
// to ARMORNADE_OVERCAP × maxHealth - same trick as deployable armor.
export const ARMORNADE_ARMOR = 50;     // flat armor each blast grants
export const ARMORNADE_OVERCAP = 2;    // creature armor cap = this × maxHealth

// Heal-kit economy - the beam's ammo is jet energy, so pocket-healing a
// push taxes the healer's own mobility. Claims carry no amounts: the
// server re-derives the tick and the energy cost.
export const HEALBEAM_RANGE = 40;         // beam reach (m)
export const HEALBEAM_PER_TICK = 4;       // hp per fire tick → ~40 hp/s at 0.1s rate
export const HEALBEAM_MIN_TICK_S = 0.07;  // min seconds between claims per shooter+target
export const HEALBEAM_ENERGY = 1;         // jet energy per heal tick - 10/s drain vs 8/s regen: a full tank is ~30s of beam
export const HEALBEAM_SNAP = 3;         // m of extra capsule radius for heal contacts - the magnet window (~4° at max range, ~30°+ point-blank). Heal intents (includeTeammates) read it on BOTH ends so a latched beam is a paid beam; damage beams keep the honest +0.2 pad.
export const HEALBEAM_DETACH = 4.5;       // hysteresis: a latched patient must miss at THIS pad to break - a patient hovering at the snap edge can't flip-flop the beam every tick. Read on BOTH ends like SNAP.
// Angular window (proper lock-on language): the flat meter pad is ~4° at
// max range but ~37°+ point-blank, which let the beam attach to patients
// it wasn't facing. The cone caps that - acquire inside 30°, a latched
// patient holds out to 45°. Both ends read the same cos² thresholds.
export const HEALBEAM_ATTACH_COS2 = 0.866 * 0.866;  // cos²30°
// deliberate gameplay threshold, not the exact constant: 0.707^2 = 0.499849 != 0.5.
// oxlint-disable-next-line oxc/approx-constant
export const HEALBEAM_HOLD_COS2 = 0.707 * 0.707;    // cos²45°
export const HEALNADE_HEAL = 60;          // flat heal on allies caught in the nade blast
/** Shell variant ids on the projectileCreated edge (WireProjSpawn
 *  variant) - a spawn-time modifier the replica must render. */
export const PROJVAR_LOADED = 1;          // chambered shell (stats.loadable) - charged trail
export const PROJVAR_TIPPED = 2;          // payload-tipped shell (loadable.tip) - host ballistics, belt blast
// Tipped-arrow flat direct (user 2026-12-17 spec: a direct hit pays as if
// arrow and impact nade hit separately). Rides into payment as a dmgMult
// addition at spawn: dmgMult x rowDirect + flat = dmgMult x (rowDirect +
// flat/dmgMult), so no payment-code surgery. Blast stays flat too - the
// impact nade's own aoe row, unattributed to charge.
export const TIP_FLAT_DIRECT = 60;
/** Which belt item tips a given host weapon (loadable.tip scan) - the
 *  variant stamp carries no payload identity, so both ends derive it
 *  from the rows. undefined = no tip combo for that host. */
export function tipSourceWeapon(hostWeaponType: number): number | undefined {
  for (const [wt, w] of Object.entries(WEAPONS)) {
    if (w.loadable?.tip === true && w.loadable.into === hostWeaponType) {return Number(wt);}
  }
  return undefined;
}
export const CONC_JET_DRAIN = 40;         // jet energy the concussion blast saps - the escape debuff, not just the fumble

// Shocklance - the honest ray's reach for the pull-out zap. Shared: the
// client draws the bolt to the same stop the server's beamSweep pays at.
export const LANCE_RANGE = 18;
// Shocklance cadence - seconds between zaps. ONE number, read by the
// client trigger (the weapon def's rate), the legal-cadence table below
// (bots, the server's spawn-claim window) and the server's own lance
// gate, so a lance can't drift into a 2s client against a 1.85s server.
export const LANCE_CADENCE_S = 2;

// Belt economy - one charge pool feeds every belt throw AND every pack
// deploy: the nuggets you pick up ARE the ordnance you carry.
export const BELT_MAX = 5;        // spawn stock AND the pickup cap
export const BELT_THROW_COST = 1; // per belt toss
export const BELT_REGEN_S = 10;   // ambient drip - one charge back per N seconds
export const SMOKE_CLOAK_S = 5;   // smoke bomb invisibility duration

/** Power-class weapons: a kill on DIRECT contact bursts the body into
 *  its chunk gibs. Splash from the same gun (and all bullet/hitscan
 *  kills) stays the Verlet ragdoll. */
export const GIB_WEAPONS = new Set<number>(Object.entries(WEAPONS).filter(([, w]) => w.gib === true).map(([wt]) => Number(wt)));
// Pack items (turret/mine/station/...) are priced per-kind in
// shared/deployItems.ts (turret 2, mortar 3, ...) - not a flat constant.
// WeaponTypes that ONLY exist as belt throws - any spawn claim carrying
// one pays BELT_THROW_COST. BeltSticky is its own type so a toss CAN be
// told from a launcher shot - the old shared type made throws unchargeable.
export const BELT_THROW_WEAPONS = new Set<number>([
  ...Object.entries(WEAPONS)
    .filter(([, w]) => w.beltThrow === true)
    .map(([wt]) => Number(wt)),
  // Fallback for weapons without beltThrow field yet (legacy)
  WeaponType.BeltSticky,
  WeaponType.Grenade, WeaponType.Implodisc, WeaponType.ClusterBomb,
  WeaponType.Javelin, WeaponType.ImpactGrenade, WeaponType.RemoteRailgun,
  WeaponType.ArmorGrenade, WeaponType.HealGrenade,
  WeaponType.ProxyGrenade, WeaponType.SatchelCharge, WeaponType.Concussion,
  WeaponType.Hook, WeaponType.EMP, WeaponType.BeltDisc,
]);

/** Nuggets charged per belt toss - heavy ordnance costs more than a
 *  nade. Server deducts this on the spawn claim; client gates on it. */
const BELT_THROW_COSTS = new Map<number, number>([
  [WeaponType.SatchelCharge, 2],
  [WeaponType.SmokeBomb, 2],
]);
export function beltThrowCost(weaponType: number): number {
  return BELT_THROW_COSTS.get(weaponType) ?? BELT_THROW_COST;
}

/** Hold-out sidearms - derived from the stats row's `sidearm` marker,
 *  same pattern as BELT_THROW_WEAPONS: one flag on the row replaces the
 *  menu list, the bot pool, and the def's sidearm opt. */
export const SIDEARM_WEAPONS = new Set<number>(
  Object.entries(WEAPONS).filter(([, w]): boolean => w.sidearm === true).map(([wt]): number => Number(wt)));
export function isSidearm(weaponType: number | undefined): boolean {
  return weaponType !== undefined && SIDEARM_WEAPONS.has(weaponType);
}

/** Ammo economy for non-belt shots (energyCost today - the pattern any
 *  future tank-paid weapon rides). ONE formula for all three gates:
 *  server intent (CombatHandler), bot fire (botArsenal), client
 *  prediction (fire.ts) - they passed different tank accessors but must
 *  never disagree on the bill or the dry check.
 *  Returns true and debits when the tank covers the cost; zero-cost
 *  weapons always pass. */
export function payShotCost(
  weaponType: number | undefined,
  id: string,
  energyOf: (playerId: string) => number | null,
  drainEnergy: (playerId: string, amount: number) => void,
): boolean {
  const cost = weaponType === undefined ? 0 : (WEAPONS[weaponType]?.energyCost ?? 0);
  if (cost <= 0) {return true;}
  if ((energyOf(id) ?? 0) < cost) {return false;}
  drainEnergy(id, cost);
  return true;
}

/** Per-weapon pool rounds (ammoCap rows - PlasmaGun pilot). Fractional
 *  lazy accrual: `t` is the last accrual stamp in the caller's own clock
 *  seconds (wall ms/1000 on the intent path, sim clock for bots, perf
 *  clock on the client). Each player only ever fires through ONE gate,
 *  so the mixed epochs never share a cell - but the accrue guard
 *  refuses a backwards stamp anyway. */
export type AmmoPool = Map<number, { ammo: number; t: number; shotAt: number; reloadEnd?: number }>;

/** Authority-side boundary slack for clock/ledger residue. Borrowing is
 *  repaid by delaying the next accrual exactly as long as the unearned
 *  fraction, so this changes jitter tolerance, never the sustained rate. */
export const AMMO_AUTHORITY_SLACK_S = 0.05;

function accrue(pool: AmmoPool, weaponType: number, nowS: number): { ammo: number; t: number; shotAt: number; reloadEnd?: number } | undefined {
  const st = WEAPONS[weaponType];
  if (!st?.ammoCap) {return undefined;}
  let c = pool.get(weaponType);
  if (!c) {
    // Absent cell = full pool - clearing the map on respawn IS the refill.
    c = { ammo: st.ammoCap, t: nowS, shotAt: -Infinity };
    pool.set(weaponType, c);
    return c;
  }
  if (nowS <= c.t) {return c;}
  // Mag weapons (reloadMult): no trickle at all - the only refill is a
  // completed reload. The completion edge lands here so every reader
  // (gates, HUD, echo) sees it without a separate tick.
  if (st.reloadMult) {
    if (c.reloadEnd !== undefined && nowS >= c.reloadEnd) {
      c.ammo = st.ammoCap;
      delete c.reloadEnd;
    }
    c.t = nowS;
    return c;
  }
  const interval = st.fireInterval ?? 0.5;
  const regenS = interval * (st.ammoRegenMult ?? 1);
  // Regen waits one fire interval past the last shot - the clip counts
  // DOWN during a burst, never jitters up. Exception: a dry pool regens
  // regardless, or an empty gun could never come back (that's the
  // half-cadence trickle).
  const start = c.ammo < 1 || st.ammoAlwaysRegen ? c.t : Math.max(c.t, c.shotAt + interval);
  if (nowS > start) {c.ammo = Math.min(st.ammoCap, c.ammo + (nowS - start) / regenS);}
  c.t = nowS;
  // Pool law: every writer funnels through accrue/spendAmmo - ammo lives
  // in [0, cap], no fractional-over-cap or underflow reads downstream.
  inv('ammo-pool-bounds', c.ammo >= 0 && c.ammo <= st.ammoCap + 0.01, { wt: weaponType, ammo: c.ammo, cap: st.ammoCap });
  return c;
}

/** Rounds currently banked - undefined when the weapon has no pool.
 *  Pure read for gates that only preview (impulse, HUD): the accrual
 *  advances `t` but never spends. */
/** Bloom weapons (chaingun): the SERVER owns the cone - it jitters the
 *  claimed dir deterministically from the shotId seed, so a forged
 *  "center" claim draws the same cone an honest pull computed. The
 *  client predicts its local shell with the same seed + radius, so the
 *  echo lands on the same arc. */
export function jitter01(seed: number): [number, number] {
  // Two decorrelated u32 -> [0,1) draws (integer mix, deterministic).
  let h = (seed >>> 0) || 1;
  h = Math.imul(h ^ (h >>> 15), h | 1);
  h ^= h + Math.imul(h ^ (h >>> 7), h | 61);
  const u1 = ((h ^ (h >>> 14)) >>> 0) / 4_294_967_296;
  h = (Math.imul(h ^ 0x9E_37_79_B9, 2_654_435_761)) >>> 0;
  return [u1, h / 4_294_967_296];
}

/** Cone-jittered copy of dir: dir + right*cos(a)*r + up*sin(a)*r over an
 *  orthonormal basis, renormalized. Same basis math the client fan uses -
 *  one implementation so server spawn and prediction can't drift. */
export function coneDir(dir: { x: number; y: number; z: number }, angle: number, radius: number): { x: number; y: number; z: number } {
  // right = dir × (0,1,0)
  let rx = -dir.z, rz = dir.x;
  const ry = 0;
  const rl = dhypot3(rx, ry, rz);
  if (rl < 1e-8) { rx = 1; } else { rx /= rl; rz /= rl; }
  // up = right × dir (unit by construction)
  const ux = ry * dir.z - rz * dir.y;
  const uy = rz * dir.x - rx * dir.z;
  const uz = rx * dir.y - ry * dir.x;
  const ca = dcos(angle) * radius, sa = dsin(angle) * radius;
  const x = dir.x + rx * ca + ux * sa;
  const y = dir.y + ry * ca + uy * sa;
  const z = dir.z + rz * ca + uz * sa;
  const l = dhypot3(x, y, z) || 1;
  return { x: x / l, y: y / l, z: z / l };
}

/** One bloom step: lazy decay (nothing for a fireInterval after the
 *  last shot - the "trigger up" window the client mirrors), then the
 *  returned radius is the decayed cone BEFORE this shot's grow. Caller
 *  applies coneDir, then calls bloomGrow + stamps bloomAt. */
const BLOOM_FRAME_SLACK_S = 0.034; // 2 frames at 60fps - see bloomRadius

export function bloomRadius(bloom: number, bloomAt: number, weaponType: number, nowS: number): { bloom: number; radius: number } {
  const st = WEAPONS[weaponType];
  if (!st?.bloomMax && !st?.spreadBase) {return { bloom, radius: 0 };}
  // The trigger-up window is the fire interval PLUS a frame-quantization
  // slack: the client fire timer resets to `rate` discarding the frame
  // overshoot, so real held-trigger cadence is interval + up to one frame
  // (~8ms mean at 60fps). Judging decay from the bare interval reads
  // honest continuous fire as micro-pauses and bleeds the cone to the
  // floor while the client (which only decays on release) keeps growing -
  // server shells fly a pinned-center stream and every echo reseat drags
  // the spread prediction onto it: the "spread coalesces to the middle"
  // report. The client cannot pull inside a frame, so a slack of two
  // frames cannot mask a real release - tap-fire gaps still decay.
  const gapS = Math.max(0, nowS - bloomAt - (st.fireInterval ?? 0.5) - BLOOM_FRAME_SLACK_S);
  const b = Math.max(0, bloom - (st.bloomDecay ?? 0) * gapS);
  return { bloom: b, radius: (st.spreadBase ?? 0) + b };
}

/** After the shot: +rate then ×exp, clamped to the row's max. */
export function bloomGrow(bloom: number, weaponType: number): number {
  const st = WEAPONS[weaponType];
  if (!st?.bloomMax) {return bloom;}
  return Math.min(st.bloomMax, (bloom + (st.bloomRate ?? 0)) * (st.bloomExp ?? 1));
}

export function ammoOf(pool: AmmoPool, weaponType: number, nowS: number): number | undefined {
  return accrue(pool, weaponType, nowS)?.ammo;
}

/** One-round debit gated on the pool - false when dry. Unlimited
 *  weapons (no ammoCap row) always pass, same rule as payShotCost's
 *  zero-cost skip: no clip on the row, no gate. */
export function spendAmmo(pool: AmmoPool, weaponType: number, nowS: number, slackS = 0): boolean {
  const c = accrue(pool, weaponType, nowS);
  if (!c) {return true;}
  // A completed reload already refilled in accrue, so a surviving
  // reloadEnd means the mag is still down on the table.
  if (c.reloadEnd !== undefined) {return false;}
  if (c.ammo < 1) {
    const st = WEAPONS[weaponType];
    if (!st || st.reloadMult) {return false;}
    const regenS = (st.fireInterval ?? 0.5) * (st.ammoRegenMult ?? 1);
    const deficitS = Math.max(0, c.t - nowS) + (1 - c.ammo) * regenS;
    if (deficitS > slackS) {return false;}
    // Borrow only the unearned boundary fraction, then repay it by moving
    // the accrual epoch forward: sustained rate stays exact while a few ms
    // of clock/echo residue cannot reject a pull the shooter honestly saw.
    c.ammo = 0;
    c.t = nowS + deficitS;
    c.shotAt = nowS;
    return true;
  }
  c.ammo -= 1;
  c.shotAt = nowS; // pauses regen for one fire interval (see accrue)
  return true;
}

/** Seconds a reload takes for this weapon - reloadMult x fireInterval.
 *  0 for non-mag weapons. */
export function magReloadS(weaponType: number): number {
  const st = WEAPONS[weaponType];
  return st?.reloadMult ? (st.fireInterval ?? 0.5) * st.reloadMult : 0;
}

/** Start a magazine reload - false when the weapon has no mag, the mag
 *  is already full, or a reload is already running. nowS may be a
 *  backdated start (the server stamps intents at arrival minus measured
 *  uplink transit so both ends finish together). No cancel path: the
 *  state is per-weapon, so swapping away just lets it finish cold. */
export function startReload(pool: AmmoPool, weaponType: number, nowS: number): boolean {
  const st = WEAPONS[weaponType];
  if (!st?.reloadMult || !st.ammoCap) {return false;}
  const c = accrue(pool, weaponType, nowS);
  if (!c || c.reloadEnd !== undefined || c.ammo >= st.ammoCap) {return false;}
  c.reloadEnd = nowS + magReloadS(weaponType);
  return true;
}

/** Active reload progress for HUD/viewmodel - undefined when no reload
 *  is running. frac runs 0 -> 1 over the reload. */
export function reloadOf(pool: AmmoPool, weaponType: number, nowS: number): { frac: number; leftS: number } | undefined {
  const c = pool.get(weaponType);
  if (!c || c.reloadEnd === undefined) {return undefined;}
  const total = magReloadS(weaponType);
  if (total <= 0) {return undefined;}
  const leftS = c.reloadEnd - nowS;
  if (leftS <= 0) {return undefined;} // completion edge lands in accrue
  return { frac: Math.min(1, Math.max(0, 1 - leftS / total)), leftS };
}

/** Biggest legal single damage claim vs a creature: table max
 *  (direct+splash) with perk headroom. creatureHit/crawlerHit claims
 *  carry no weapon ref, so this is the widest honest ceiling - anything
 *  above it is doctored. */
export const MAX_HIT_CLAIM_DMG = Math.ceil(
  Math.max(...Object.entries(WEAPONS).map(([wt, w]): number =>
    w.directDamage * (AIRTIME_SCALED.has(Number(wt)) ? AIRTIME_DMG_CAP : 1) + w.aoeDamage)) * 1.4);

export function getWeaponStats(weaponType: number | undefined): WeaponStats {
  return WEAPONS[weaponType ?? WeaponType.BoltLauncher] ?? WEAPONS[WeaponType.BoltLauncher]!;
}

/** Legal fire cadence per primary/sidearm (s between shots) - the same
 *  numbers the client trigger enforces. Server bots gate on this so a
 *  drawn weapon can't out-cadence a human with the same gun (a mortar
 *  brain at 0.45s cadence would otherwise out-shoot a player's 2.0s). */
// Belt throws: THROW_TOTAL (0.7 release + 0.3 raise) gates the human
// toss - 1.0s mirrors it so a bot that somehow draws a belt weapon in a
// combat slot obeys the same ceremony instead of defaulting to 0.1s.
// Auto-generated from WEAPONS where fireInterval is set; fallback for legacy.
const _autoFireIntervals: Record<number, number> = {};
for (const [wt, w] of Object.entries(WEAPONS)) {
  if (w.fireInterval !== undefined) { _autoFireIntervals[Number(wt)] = w.fireInterval; }
}
export const WEAPON_FIRE_INTERVAL_S: Partial<Record<WeaponType, number>> = {
  // Cadence lives on the rows: `fireInterval` per WEAPONS entry scans in
  // here (belt throws carry 1.0 - the THROW_TOTAL ceremony mirror so a
  // bot in a combat slot can't out-ceremony a human toss).
  [WeaponType.Shocklance]: LANCE_CADENCE_S, // one zap per pull-out cycle - the cycle IS the cadence
  ..._autoFireIntervals,
};

/** Belt-sticky ride: which shells may HOST a caught bomb. Only deliberate
 *  heavy shots qualify - a chaingun tick or shotgun pellet vacuuming the
 *  sticky reads as a bug, not a skill shot. Gate = slow cadence AND a
 *  real direct-hit payload; belt throws (no cadence entry) can't host. */
export const RIDE_HOST_MIN_INTERVAL_S = 0.7;
export const RIDE_HOST_MIN_DIRECT = 45;
export function canHostRide(weaponType: number, stats: { directDamage: number }): boolean {
  // MRV exemption: the carrier's small pop is delivery, not the payload - 
  // it airbursts mid-flight anyway, so a hitchhiker adds spectacle, not
  // a damage exploit the gate exists to prevent.
  if (weaponType === WeaponType.MRVLauncher) {return true;}
  // Longbow exemption (user 2026-12-17: "doesn't work with the bow, why"):
  // the row's 0.5 interval is the tap-spam recovery floor, not the honest
  // cadence - real shots are draw-bound (0.5-1.2s of pull). And unlike
  // autos there is no accidental-vacuum vector the gate exists against:
  // every loose is a deliberate release, and delivery rate is already
  // capped by belt supply. A war arrow carrying the bomb IS the
  // Painkiller stake+nade combo this mechanic imitates.
  if (weaponType === WeaponType.Longbow) {return stats.directDamage >= RIDE_HOST_MIN_DIRECT;}
  return (WEAPON_FIRE_INTERVAL_S[weaponType as WeaponType] ?? 0) >= RIDE_HOST_MIN_INTERVAL_S
    && stats.directDamage >= RIDE_HOST_MIN_DIRECT;
}
