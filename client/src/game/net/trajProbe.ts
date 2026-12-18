/** Owned-shell death measurement: contact snap + replica-vs-fate
 *  divergence probe. Extracted from projectiles.ts (size ceiling). */
import type * as THREE from 'three';
import type { Projectile } from '../../projectiles/Projectile.js';
import { GRAVITY } from '../../../../shared/movement.js';
import { noteTrajDiv, parityMiss, parityProbes } from '../parity.js';
import type { NetCtx } from './ctx.js';
import { birthLeadBias, earlyAlongDt, earlyAlongSigned, earlyAlongWt, echoTransit, kfDevStats, kfEvents, kfLag, kfWorst } from './trajObs.js';
import { noteRenderOffset } from '../../projectiles/shellObs.js';

export { birthLeadBias, earlyAlongDt, earlyAlongSigned, earlyAlongWt, echoTransit, kfDevStats, kfEvents, kfLag };

type Pos3 = { x: number; y: number; z: number };

export const snapToContact = (p: Projectile, at?: { x: number; y: number; z: number }, truthFirst = false): number => {
  if (!at || !Number.isFinite(at.x + at.y + at.z)) {return -1;}
  const preSnap = Math.hypot(p.pos.x - at.x, p.pos.y - at.y, p.pos.z - at.z);
  // Death-snap continuity: zeroing the offset here teleported the mesh
  // up to several meters in one frame (smoothness probe class-1 jerk) -
  // masked by the blast flash when the shell vaporizes, but plainly
  // visible on sticks. Re-seed the offset so rendered is CONTINUOUS at
  // the snap instant; the death-fade update decays it into the blast
  // point as the shell shrinks out. Player-hit deaths are the exception:
  // damage feedback lands in the same instant, so preserving several
  // meters of visible separation is worse than one authoritative snap.
  const rx = p.rendered.x, ry = p.rendered.y, rz = p.rendered.z;
  p.pos.set(at.x, at.y, at.z);
  p.prevPos.copy(p.pos);
  p.hitPoint.copy(p.pos);
  p.hitPointValid = true; // the blast renders HERE, not a stale sweep point
  const visualGap = Math.hypot(rx - at.x, ry - at.y, rz - at.z);
  if (truthFirst) {p.renderOffset.set(0, 0, 0);}
  else {p.renderOffset.set(rx - at.x, ry - at.y, rz - at.z);}
  noteRenderOffset(truthFirst ? 'deathHit' : 'death', visualGap);
  p.rendered.copy(p.pos).add(p.renderOffset);
  // No noteTeleport here: snapToContact is always a death snap (every
  // caller explodes the shell next), and a stopped host never emits - so
  // the clear would only wipe the visible ribbon the instant it should
  // start fading. The head-follow pin pulls the tip into the blast point,
  // which is the correct read; the dead-host jump guard stays silent
  // because nothing pushes after death.
  return preSnap;
};

/** Same-epoch replica-vs-fate divergence for an owned shell, or -1 when
 *  there's nothing honest to measure (no blast point / epoch mismatch
 *  already counted as its own class). */
export function localTrajProbe(nm: NetCtx['nm'], lp: Projectile, position: Pos3 | undefined, srvAge: number | undefined): { d: number; al: number; lat: number } | -1 {
  if (!position || !Number.isFinite(position.x + position.y + position.z)) {
    const d = snapToContact(lp, position);
    return d >= 0 ? { d, al: -1, lat: -1 } : -1;
  }
  if (lp.exploded) {
    // Age froze at the local death, so epoch math is structurally
    // meaningless here (long-lived shells misclassified as traj-epoch).
    // The honest measurement: how far apart the two death points are -
    // small when the sims agreed, large when the client painted a blast
    // the server never simmed.
    return { d: Math.hypot(lp.pos.x - position.x, lp.pos.y - position.y, lp.pos.z - position.z), al: -1, lat: -1 };
  }
  const epoch = srvAge === undefined ? -(nm().serverPingMs ?? nm().getPing()) / 2000
    : srvAge - lp.age;
  // Epochs too far apart are an epoch-mismatch class (bounces/fuse-jitter
  // make projection meaningless), counted separately so it can't
  // masquerade as arc divergence.
  if (Math.abs(epoch) > 0.75) {
    parityMiss('traj-epoch', { wt: lp.config.weaponType, self: lp.exploded ? 1 : 0,
      age: Number(lp.age.toFixed(2)), sa: srvAge === undefined ? '?' : Number(srvAge.toFixed(2)),
      bind: Number(lp.boundAtAge.toFixed(2)), mir: lp.mirrored ? 1 : 0 });
    return -1;
  }
  const { vel } = lp;
  const dx = lp.pos.x + vel.x * epoch - position.x;
  const dy = lp.pos.y + vel.y * epoch + (lp.config.gravity ? 0.5 * GRAVITY * epoch * epoch : 0) - position.y;
  const dz = lp.pos.z + vel.z * epoch - position.z;
  // Split the residual: along-arc component says the contact's clock is
  // still off; lateral says the replica's arc itself bent differently
  // (cone draw, gravity, drag). vl=0 guard keeps the split from NaNing.
  const vl = Math.hypot(vel.x, vel.y, vel.z) || 1;
  const al = Math.abs((dx * vel.x + dy * vel.y + dz * vel.z) / vl);
  const d = Math.hypot(dx, dy, dz);
  return { d, al, lat: Math.sqrt(Math.max(0, d * d - al * al)) };
}

/** Census routing for a measured trajectory divergence: bounced replicas
 *  and self-popped shells are noise populations with their own counters;
 *  clean measurements feed the divergence stat with the birth-velocity
 *  decomposition attached. */
export function noteTrajOutcome(lp: Projectile, preSnap: { d: number; al: number; lat: number }, position: Pos3 | undefined, srvAge: number | undefined, hit: boolean | undefined): void {
  if (lp.bouncesTaken > 0) {parityProbes.trajBounced = (parityProbes.trajBounced ?? 0) + 1; return;}
  if (lp.exploded) {parityProbes.trajSelf = (parityProbes.trajSelf ?? 0) + 1; return;}
  const dv = birthVelError(lp, position, srvAge);
  noteTrajDiv({ d: preSnap.d, al: preSnap.al, lat: preSnap.lat, wt: lp.config.weaponType, selfPopped: lp.exploded, age: lp.age, boundAt: lp.boundAtAge, srvAge, mirrored: lp.mirrored, hit, dva: dv?.dva, dvl: dv?.dvl });
}


/** Birth-velocity decomposition: recover the server arc's implied
 *  launch velocity from deathPos/srvAge assuming the birth origins
 *  agree (rewind vs paint are the same click instant), then split
 *  the error along-track vs lateral. dv large with residual small
 *  names the inherit composition; residual large with dv ~0 names
 *  in-flight integration. Short flights division-amplify origin
 *  noise, so they skip the field entirely. */
export function birthVelError(lp: Projectile, position: Pos3 | undefined, srvAge: number | undefined): { dva: number; dvl: number } | undefined {
  if (srvAge === undefined || srvAge <= 0.3 || !position) {return undefined;}
  const grav = lp.config.gravity ? GRAVITY : 0;
  const org = lp.shotOrigin;
  const ivx = (position.x - org.x) / srvAge;
  const ivy = (position.y - org.y - 0.5 * grav * srvAge * srvAge) / srvAge;
  const ivz = (position.z - org.z) / srvAge;
  const lv = lp.launchVel;
  const dvx = ivx - lv.x; const dvy = ivy - lv.y; const dvz = ivz - lv.z;
  const ll = Math.hypot(lv.x, lv.y, lv.z) || 1;
  const dva = Math.abs((dvx * lv.x + dvy * lv.y + dvz * lv.z) / ll);
  const dvm = Math.hypot(dvx, dvy, dvz);
  return { dva, dvl: Math.sqrt(Math.max(0, dvm * dvm - dva * dva)) };
}

/** Bounce-keyframe reseat, pure: snap pos/vel to the authority's
 *  post-reflection state and replay forward from the KEYFRAME epoch
 *  (never the drifted replica clock, never backwards). Exported for
 *  tests - the wire handler is the thin shell around it. */
/** Smoothed one-way echo transit: per-message (serverNow - srvT) carries
 *  one-way jitter (+-10-30ms at prod). Adopted raw into a shell's birth
 *  age, the jitter becomes along-track position noise (speed x jitter -
 *  meters on fast shells) that the reseat then corrects and the
 *  renderOffset absorption hides visual != sim for most of the flight -
 *  the paint-hole machine behind fast weapons feeling unreliable: the
 *  sweep runs in sim space, the eye aims in render space. The jitter is
 *  zero-mean around a stable systematic component, so EMA the samples
 *  (spike-clamped) and adopt the smoothed transit: shell paths become
 *  deterministic-stable; the systematic residual is what birthLeadBias
 *  already corrects. Deterministic core, occasional small syncs. */
/** Own-shell birth lead: echoes systematically correct predicted shells
 *  FORWARD along the arc (alS-negative reseats in every dump - the
 *  authority's rewound/aged birth runs ahead of the click-time
 *  prediction), and the renderOffset absorption of those corrections
 *  hides visual != sim for hundreds of ms on fast shells - the
 *  paint-hole window. The forward reseat magnitude in seconds IS the
 *  uncompensated birth lead, measured per shell at echo bind - integrate
 *  it here and pre-age future shells by it at spawn. Self-centering:
 *  correct lead yields zero-mean reseats; jitter cancels. */
export const ownBirthLead = { seconds: 0, n: 0 };
export function noteOwnBirthReseat(alongTrackSec: number): void {
  // Leaky integrator, NOT an EMA toward the sample: the measured reseat
  // is the RESIDUAL after the current lead, so the lead must integrate it
  // (lead += residual x gain). An EMA toward the residual converges to
  // zero-lead - correct lead reads as zero reseat and decays away.
  const clamped = Math.max(-0.1, Math.min(0.1, alongTrackSec));
  ownBirthLead.seconds += clamped * 0.15;
  ownBirthLead.seconds = Math.max(0, Math.min(0.08, ownBirthLead.seconds));
  ownBirthLead.n += 1;
}

export function exactEchoTransit(rawSec: number): number {
  // The stamps describe THIS message's elapsed lifetime. Queue delay is
  // real shell age, so there is nothing legitimate to smooth away; a
  // cross-shell EMA only lets one stale echo poison later clean shells.
  echoTransit.seconds = Math.max(0, rawSec);
  echoTransit.n += 1;
  return echoTransit.seconds;
}

type ReseatProjectile = {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  advanceBy: (s: number) => void;
  reanchorTo?: (pos: Pos3, vel: Pos3, stateAge: number, targetAge: number) => void;
};

export interface KeyframeReseatArgs {
  rp: ReseatProjectile;
  position: Pos3;
  velocity: Pos3;
  age: number;
  elapsed: number;
  wt?: number;
  id?: string;
  clk?: number;
  gravity?: boolean;
  bouncy?: boolean;
  /** Estimated one-way wire transit in seconds, used only as the initial
   *  low-water keyframe freshness baseline. */
  transit?: number;
}

function noteKfEvent(a: KeyframeReseatArgs, rawDt: number, dev: number, delta: Pos3, stale = false): void {
  const lagMs = Math.round((a.elapsed - a.age) * 1000);
  // Aggregates already carry the healthy majority. Keep early baseline
  // rows, then favor anomalies so a few thousand clean keyframes can't
  // evict the one 100m correction the dump exists to explain.
  if (kfEvents.length >= 20 && dev < 0.5 && Math.abs(rawDt) < 0.15 && lagMs < 150) {return;}
  const row = {
    id: a.id ?? '', wt: a.wt ?? -1,
    age: Math.round(a.age * 1000) / 1000,
    elapsed: Math.round(a.elapsed * 1000) / 1000,
    lagMs,
    dtMs: Math.round(rawDt * 1000),
    dev: Math.round(dev * 100) / 100,
    dx: Math.round(delta.x * 100) / 100,
    dy: Math.round(delta.y * 100) / 100,
    dz: Math.round(delta.z * 100) / 100,
    clk: a.clk,
    stale: stale || undefined,
  };
  kfEvents.push(row);
  if (kfEvents.length > 80) {kfEvents.shift();}
  if (!stale && dev > 1) {
    kfWorst.push(row);
    kfWorst.sort((x, y): number => y.dev - x.dev);
    if (kfWorst.length > 8) {kfWorst.length = 8;}
  }
}

function measureKfDeviation(a: KeyframeReseatArgs, rawDt: number, px: number, py: number, pz: number): void {
  const { rp, velocity, age, wt = -1 } = a;
  const dx = rp.pos.x - px, dy = rp.pos.y - py, dz = rp.pos.z - pz;
  const dev = Math.hypot(dx, dy, dz);
  noteKfEvent(a, rawDt, dev, { x: dx, y: dy, z: dz });
  kfDevStats.n += 1; kfDevStats.sum += dev;
  if (age < 0.2) {
    kfDevStats.earlyN += 1; kfDevStats.earlySum += dev;
    // Signed along-track error / speed = the birth-TIME error. Only the
    // first keyframe qualifies: before any bounce can lateralize it.
    const spd = Math.hypot(velocity.x, velocity.y, velocity.z);
    if (spd > 5) {
      const along = (dx * velocity.x + dy * velocity.y + dz * velocity.z) / (spd * spd);
      birthLeadBias.n += 1;
      // Per-sample clamp: a shell that bounced inside its first 120ms
      // projects garbage along-track - robust statistics, not noise in.
      const clamped = Math.max(-0.12, Math.min(0.12, along));
      birthLeadBias.seconds += (clamped - birthLeadBias.seconds) * 0.15;
      // Birth-error SHAPE: along-track magnitude vs lateral magnitude.
      // Along dominant = the shell was born at the wrong TIME (echo-lead/
      // transit epoch). Lateral dominant = born at the wrong POSITION/
      // direction (velocity echo or muzzle truth diverging) - the split
      // picks which birth mechanism the deviation convicts.
      const alM = Math.abs(along) * spd;
      const latM = Math.sqrt(Math.max(0, dev * dev - alM * alM));
      kfDevStats.earlyAlongSum += alM; kfDevStats.earlyLatSum += latM;
      const dtMs = Math.round(Math.max(0, rawDt) * 1000);
      if (earlyAlongSigned.length < 200) {earlyAlongSigned.push(Math.round(along * spd * 100) / 100); earlyAlongWt.push(wt); earlyAlongDt.push(dtMs);}
    }
  }
  else if (age < 1) {kfDevStats.midN += 1; kfDevStats.midSum += dev;}
  else {kfDevStats.lateN += 1; kfDevStats.lateSum += dev;}
  if (dev > kfDevStats.max) {kfDevStats.max = Math.round(dev * 100) / 100;}
  if (dev > 1) {kfDevStats.over1 += 1;}
  if (dev > 3) {kfDevStats.over3 += 1;}
}

function staleKeyframe(a: KeyframeReseatArgs, lag: number): boolean {
  // Low-water transit only: startup pings are routinely inflated by the
  // join/veil backlog, and adapting upward from a burst lets that same
  // burst license its own stale frames. Cap the seed and never rise on
  // outliers; genuinely worse paths fail closed toward freshness.
  if (kfLag.baseSec < 0) {kfLag.baseSec = Math.min(0.05, Math.max(0, a.transit ?? 0));}
  else if (lag < kfLag.baseSec) {kfLag.baseSec += (lag - kfLag.baseSec) * 0.3;}
  kfLag.n += 1;
  // Bounce keyframes repeat every 150ms, flat shells every 400ms. A frame
  // one full cadence past this connection's low-water transit is backlog,
  // not freshness: the ordered lane already carries a newer state, and
  // the destroy edge may also have made that state irrelevant.
  const cadence = a.bouncy === true ? 0.15 : 0.4;
  return lag > kfLag.baseSec + cadence;
}

export function keyframeReseat(a: KeyframeReseatArgs): void {
  const { rp, position, velocity, age, elapsed } = a;
  const lag = Math.max(0, elapsed - age);
  if (staleKeyframe(a, lag)) {
    kfLag.staleDrops += 1;
    noteKfEvent(a, rp.age - age, 0, { x: 0, y: 0, z: 0 }, true);
    return;
  }
  // Mirror-fidelity metric: how far the replica's self-simulated state
  // sits from the authority's correction BEFORE it lands. Small = the
  // mirror is faithful and corrections invisible; large = divergence
  // the renderOffset has to hide. Project the keyframe to the replica's
  // age so both states describe the same epoch.
  // Backward-epoch rows are unmeasurable: when the replica's logical
  // age trails the keyframe's (wireDriven shells freeze age between
  // keyframes by design - they render wire history, never extrapolate),
  // the dt clamp zeroes the projection and the comparison measures
  // inter-keyframe TRAVEL (up to speed x 150ms, tens of meters), not
  // divergence. Probe decomposition 2026-12-12: every large negative
  // early-along entry rode dt=0; valid rows measured +-0.1m.
  const rawDt = rp.age - age;
  if (rawDt >= -0.005) {
    const dt = Math.max(0, rawDt);
    // Ballistic projection (gravity-aware): a linear project inflates the
    // reading by 0.5*g*dt^2 (~0.4m at 200ms) and would convict the mirror
    // of the metric's own error.
    const G = a.gravity === false ? 0 : -20;
    measureKfDeviation(a, rawDt,
      position.x + velocity.x * dt,
      position.y + velocity.y * dt + 0.5 * G * dt * dt,
      position.z + velocity.z * dt);
  }
  // Smooth path: Projectile.reanchorTo folds the positional splice into
  // the decaying renderOffset - the logical state corrects instantly but
  // the mesh converges over ~150ms instead of teleporting. A hard reseat
  // here was the visible mid-flight jerk on every keyframe (JP: shells
  // must NEVER jerk). The math is identical - same projection delta.
  if (typeof rp.reanchorTo === 'function') {rp.reanchorTo(position, velocity, age, elapsed); return;}
  rp.pos.set(position.x, position.y, position.z);
  rp.vel.set(velocity.x, velocity.y, velocity.z);
  rp.age = age;
  const delta = elapsed - age;
  if (delta > 0) {rp.advanceBy(delta);}
}
