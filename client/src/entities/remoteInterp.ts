import * as THREE from 'three';
import { leadCandidacy, leadSlewStep } from './leadMath.js';
import { staleGhostStep } from './staleGhost.js';
import { GRAVITY } from '../core/config.js';
import { ENERGY, MOVEMENT_CONFIG } from '../../../shared/movement.js';
import { classCapsule, classMass, CLASS_STATS } from '../../../shared/botClasses.js';
import { hmChord } from '../../../shared/heightfield.js';
import { getHeightfield } from '../world/heightmap.js';
import type { Terrain } from '../world/terrain.js';
import { ChildLogger } from '../core/Logger.js';
import { SnapshotBuffer } from './remoteSnapshots.js';
import { monitorOn, violation } from '../core/liveMonitor.js';

const logger = new ChildLogger('RemotePlayer');
const predictionAgeMs = (lastPredictAt: number): number | undefined => lastPredictAt === -Infinity ? undefined : Math.round(Date.now() - lastPredictAt);

/**
 * RemoteInterp - the netcode half of RemotePlayer: snapshot ingestion,
 * adaptive-delay interpolation, dead-reckoning simulation, and the
 * predicted-knockback window. Owns the buffer + every timing field those
 * paths need so the host class stays about the rendered body.
 */

/** Flat host surface - the body the sim writes into. */
export interface InterpHost {
  position: THREE.Vector3;
  previousPosition: THREE.Vector3;
  rotation: { yaw: number; pitch: number; roll: number };
  velocity: THREE.Vector3;
  serverVelocity: THREE.Vector3;
  terrain: Terrain | null;
  playerId: string;
  /** Armor tier - dead reckoning grounds the eye at the class's height. */
  armorClass?: string;
  /** Wire ski flag - a DR'd remote holding ski stays frictionless above
   *  walk speed, same rule the shared sim applies. */
  wireSki?: boolean;
  /** Wire jet flag - a DR'd remote holding jet climbs instead of
   *  falling at raw gravity (the "why did he drop mid-air" tell). */
  wireJet?: boolean;
  /** Replicated held directional keys (sign-quantized -1/0/1). Ground
   *  traction converges toward the wish velocity they name instead of
   *  the old friction-only bleed, which parked every running remote a
   *  few hundred ms into a loss burst. */
  wireMoveF?: number;
  wireMoveR?: number;
  wireMoveSprint?: boolean;
  wireMoveJump?: boolean;
  /** Server-declared stale feed (playerStale) - the victim's client
   *  stopped reporting, so wire truth is frozen and every further meter
   *  of dead reckoning is fiction the hit server will NOT validate:
   *  the rewind tests frozen truth, so a render flown meters off it is
   *  a clean-shot reject - the WYSIWYG hole. */
  staleHidden?: boolean;
}

// Scratch - shared across instances, never retained past the call
const _extrapolated = new THREE.Vector3();
const _sampledRot = { yaw: 0, pitch: 0 };
// Snapshot pool copies field-by-field, so a shared zero is a safe arg.
const _ZERO_VEL = { x: 0, y: 0, z: 0 };
// Continuous-burn ceiling of the jet tank (60 at 15/s = 4s) - past this
// much wire silence a still-climbing ghost is always fiction.
const JET_BURN_MS = ENERGY.max / ENERGY.jetDrain * 1000;

export class RemoteInterp {
  // Snapshot buffer + adaptive interp delay - the pure netcode half lives
  // in remoteSnapshots.ts (unit-testable, no scene deps)
  private net = new SnapshotBuffer();
  private targetPosition = new THREE.Vector3();
  private targetRotation = { yaw: 0, pitch: 0 };
  private ping = 0; // connection ping in ms - the knockback window sizes off it
  private lastPredictAt = -Infinity; // last predict() wall time - leadCap exemption window
  private leadGravity = false; // ballistic leads arc, grounded leads run flat
  private lastUpdateTime = 0;   // CLIENT wall ms of the last update - liveness/DR only
  private silencePeakMs = 0;    // duration of the gap that just ended - keeps the leash DR earned
  private silencePeakAt = 0;
  private lastServerUpdateMs = 0; // SERVER ms of the last update (tickSeq×50, or wall when no server clock)
  private _simulating = false;  // dead reckoning is running
  private simulatedVelocity = new THREE.Vector3();
  /** Cumulative converge seconds - the re-arm keeps a gap chase smooth,
   *  but without a total ceiling a diverging target treadmills forever.
   *  Past CONVERGE_MAX we snap to truth instead. */
  private convergeTotal = 0;
  private static readonly CONVERGE_MAX = 0.8;
  /** Physics-constrained rejoin window - instead of lerping the remote
   *  back onto the buffered path (a visible slide), a steering controller
   *  applies the acceleration a real player could produce to converge
   *  onto it (the "simulate the fake input" approach: the correction is
   *  an in-world maneuver, never a warp). Seconds remaining; 0 = off. */
  private convergeTimer = 0;
  /** Ballistic lead in ms - how far the render is currently advanced
   *  along the victim's deterministic arc past the buffered sample.
   *  Slewd both ways: instant engagement/disengagement pops the body
   *  along its path by v·lead even when the prediction is exact. */
  private ballisticLead = 0;
  /** Last converge's sampled target - consecutive samples give the path's
   *  true speed even when the wire strips VEL from sparse records. */
  private prevSample = new THREE.Vector3();
  private prevSampleAt = 0;
  /** Last raw server position - velocity estimation must not read the
   *  extrapolated path or it feeds its own error forward. */
  private lastServerPosition = new THREE.Vector3();
  /** Latest velocity derived only from consecutive wire positions. Sparse
   *  records may omit VEL; this is still wire truth, unlike h.velocity
   *  which includes correction motion. */
  private wirePathVelocity = new THREE.Vector3();
  /** Throttle for the render-drift monitor - a steering episode would
   *  otherwise log every frame. */
  private driftLogAt = 0;
  /** Reachable-envelope monitor: last drawn position + arming flag. A
   *  legit re-seat clears the flag instead of reporting its own jump. */
  private prevDraw = new THREE.Vector3();
  private prevDrawValid = false;
  private reachLogAt = 0;
  private wireGapLogAt = 0;
  /** Past this, no input combination explains one frame's displacement -
   *  terminalVelocity is 100 and impulses don't stack that high. */
  private static readonly REACH_CAP = 150;

  constructor(private h: InterpHost) {}

  get simulating(): boolean { return this._simulating; }
  /** The sim's own velocity - identical to h.velocity during sim, but
   *  readable even if another system overwrites the host field. */
  get simVelocity(): THREE.Vector3 { return this.simulatedVelocity; }
  /** Converge window active - distinguishes steering episodes from raw
   *  dead reckoning in diagnostics. */
  get converging(): boolean { return this.convergeTimer > 0; }
  get lastUpdate(): number { return this.lastUpdateTime; }
  /** Last raw server position - wire truth, untouched by blend/DR.
   *  Diagnostics that mean "the server sank this body" must read this,
   *  not the blended host position. */
  get wirePosition(): THREE.Vector3 { return this.lastServerPosition; }
  /** Server-timeline stamp of that raw wire position (tickSeq×50 when
   *  the frame carried it; arrival wall time only for legacy callers). */
  get wireServerMs(): number { return this.lastServerUpdateMs; }
  /** The render delay this remote's buffer settled on - reported via
   *  clientStats so lag-comp validates at the ghost the shooter saw,
   *  not a fixed 200ms constant that understates jittered links. */
  get interpDelay(): number { return this.net.interpDelay; }
  get arrivalInterval(): number { return this.net.arrivalInterval; }
  /** Actual staleness of the last drawn sample (delay minus extrapolation
   *  overshoot) - the shooter's literal view epoch for lag-comp reports.
   *  While simulating, the buffer's sample clock is frozen and its
   *  viewLagMs degrades to 0 - but converge drags the drawn body METERS
   *  behind the wire head, so a 0-rewind validates a spot nobody saw.
   *  There is no epoch to rewind to (the sim path never existed server-
   *  side), so report the rewindable quantity: the behind-drift
   *  converted to time. A leading free-run has no past truth → 0. */
  get viewLagMs(): number {
    // Ballistic lead reduces true staleness below the buffer's intent:
    // the render sits v·lead ahead of the delayed sample, so the server
    // must rewind correspondingly less or it validates a spot behind
    // what the shooter actually sees.
    if (!this._simulating) {return Math.max(0, this.net.viewLagMs - this.ballisticLead);}
    const w = this.lastServerPosition;
    if (w.lengthSq() === 0) {return 0;}
    const dx = w.x - this.h.position.x, dy = w.y - this.h.position.y, dz = w.z - this.h.position.z;
    const drift = Math.hypot(dx, dy, dz);
    if (drift < 0.5) {return 0;}
    const v = this.h.serverVelocity.lengthSq() > 1 ? this.h.serverVelocity : this.simulatedVelocity;
    const spd = v.length();
    if (spd < 1) {return 0;}
    // Only a clearly-AHEAD drift has no rewindable epoch (the wire never
    // reached it). Behind OR off-path drift → report drift/speed: the
    // rewind lands nearer the drawn body than the wire head did.
    const ahead = ((this.h.position.x - w.x) * v.x + (this.h.position.y - w.y) * v.y + (this.h.position.z - w.z) * v.z) / spd > 0.6 * drift;
    return ahead ? 0 : Math.min(1500, (drift / spd) * 1000);
  }
  /** Server-time epoch of the last drawn frame - the shooter's literal
   *  view instant the lag-comp ghost samples at. */
  get viewEpochT(): number { return this.net.viewEpochT; }
  /** The remote's own wire ping - the server rewinds victims
   *  targetTransit-shallower than the shooter's view epoch, so sweep
   *  ghosts need this to land on the adjudicated body. */
  get wirePingMs(): number { return this.ping; }
  /** Buffered truth at a server-time epoch - history, not projection. */
  sampleGhostAt(t: number, out: THREE.Vector3): boolean { return this.net.sampleAt(t, out); }
  /** Snapshot-bracket width at that epoch; undefined outside covered truth. */
  ghostSpanAt(t: number): number | undefined { return this.net.spanAt(t); }
  /** Buffer starved → extrapolation cap hit: each underrun is a visible
   *  freeze/dead-reckon episode. extCapMs is total severity. */
  get underruns(): number { return this.net.underruns; }
  get extCapMs(): number { return this.net.extCapMsTotal; }
  get atCap(): boolean { return this.net.atExtCap; }
  /** Raw render-clock overrun past the newest usable snapshot - unlike
   *  atCap this also distinguishes a one-interval coast from a multi-
   *  second post-gap fiction tail. */
  get renderOvershootMs(): number { return this.net.renderOvershootMs; }
  /** Age of the newest usable buffered snapshot; stale unordered rows
   *  can refresh entity liveness without making this young. */
  get newestSnapshotAgeMs(): number { return this.net.newestArrivalAgeMs; }

  /** One server position update arrived - push the snapshot, refresh
   *  velocity estimates, and (when the DR window allows) blend back.
   *  `serverMs` is the snapshot's server-timeline stamp (tickSeq×50);
   *  callers without a server clock omit it and arrival time is used. */
  onUpdate(targetPosition: { x: number; y: number; z: number }, targetRotation: { yaw: number; pitch: number }, ping: number, serverVelocity?: { x: number; y: number; z: number }, serverMs?: number): void {
    const prevUpdateMs = this.lastServerUpdateMs;
    const nowMs = Date.now();
    if (this.lastUpdateTime > 0) {
      this.silencePeakMs = nowMs - this.lastUpdateTime;
      this.silencePeakAt = nowMs;
    }
    this.lastUpdateTime = nowMs;
    const stamp = serverMs ?? this.lastUpdateTime;
    // Out-of-order record - unordered datagram lanes (WT) deliver stale
    // frames, and applying an older stamp reseats the rendered body
    // backward: the subtle back-and-forth jitter on remotes. The newest
    // stamp already won; a stale record only counts as liveness above.
    // Equal stamps are the same tick's state - idempotent, let through.
    if (stamp < prevUpdateMs) {return;}
    this.lastServerUpdateMs = stamp;

    // Simulating and an update arrived → arm the converge phase inside
    // the same sim (steer back onto the path, physically). The sim and
    // the steer share simulatedVelocity, so staying in one mode removes
    // the DR→converge→interp hand-off seam. Inside the prediction window
    // the server hasn't reflected the knockback yet - free-run continues.
    const wasConverging = this.convergeTimer > 0;
    if (this._simulating && this.convergeTimer <= 0) {
      const drift = Math.hypot(
        targetPosition.x - this.h.position.x,
        targetPosition.y - this.h.position.y,
        targetPosition.z - this.h.position.z);
      this.convergeTimer = this.convergeBudget(drift);
      logger.debug(`RESUMED updates, converging to server position`, { playerId: this.h.playerId });
    }

    this.ping = ping;

    // Undeclared teleport: no physically-plausible path reaches this
    // snapshot from the last one - a respawn, a stale post-reconnect
    // frame, a lead step. Interpolating across it smears a speed-ghost
    // across the gap (a 30m slide reads far worse than a clean snap),
    // and feeding the jump into the DR velocity estimate launches the
    // next dead-reckon at an impossible speed. Declared teleports reseat
    // through the wire handler before they ever reach here - this net
    // catches everything else: wipe the buffer and DR state so the new
    // truth stands alone, and skip the velocity delta this frame.
    const jumpSpanSec = (stamp - prevUpdateMs) / 1000;
    const jumpDist = this.lastServerPosition.lengthSq() > 0 && jumpSpanSec > 0
      ? Math.hypot(
          targetPosition.x - this.lastServerPosition.x,
          targetPosition.y - this.lastServerPosition.y,
          targetPosition.z - this.lastServerPosition.z)
      : 0;
    // Blast-consistent motion is not a teleport: knockback impulses
    // (cap 30m/s, and they stack) ride on top of skiing speed, so a
    // victim legitimately covers well past the flat 90m/s assumption in
    // one tick - the 2026-11-27 soak population (8-30m jumps at spanMs
    // 50) was blast victims reading as false positives. The plausible
    // envelope is velocity-explained travel plus one fresh impulse plus
    // slack; only jumps beyond it are undeclared reseats. spd rides the
    // payload so the census can audit the discriminator itself.
    const spd = serverVelocity ? Math.hypot(serverVelocity.x, serverVelocity.y, serverVelocity.z) : 0;
    const teleported = jumpDist > Math.max(8, spd * jumpSpanSec + 30 * jumpSpanSec + 4);
    if (teleported) {
      // The wipe+snap below is correct for any implausible jump, but the
      // GLITCH census should only count motion even a blast STACK can't
      // explain: two simultaneous impulses (common in a brawl) double the
      // single-impulse budget the teleport gate uses. One-impulse jumps
      // are blast victims; two-plus is a genuine undeclared reseat.
      if (jumpDist > spd * jumpSpanSec + 60 * jumpSpanSec + 6) {
        const dy = targetPosition.y - this.lastServerPosition.y;
        const xz = Math.hypot(targetPosition.x - this.lastServerPosition.x, targetPosition.z - this.lastServerPosition.z);
        // oxlint-disable-next-line no-console -- GLITCH probe feed
        console.error(`[GLITCH:dbgwire-jump] ${JSON.stringify({
          id: this.h.playerId,
          dM: Number(jumpDist.toFixed(1)),
          spanMs: Math.round(jumpSpanSec * 1000),
          spd: Number(spd.toFixed(1)),
          prevSpd: Number(this.h.serverVelocity.length().toFixed(1)),
          xz: Number(xz.toFixed(1)),
          dy: Number(dy.toFixed(1)),
          predMs: predictionAgeMs(this.lastPredictAt),
          wireAge: Math.round(this.net.newestArrivalAgeMs),
          delay: Math.round(this.net.interpDelay),
          sim: this._simulating,
        })}`);
      }
      this.net.clear();
      this._simulating = false;
      this.convergeTimer = 0;
      this.lastServerPosition.set(targetPosition.x, targetPosition.y, targetPosition.z);
      if (serverVelocity) {
        this.simulatedVelocity.set(serverVelocity.x, serverVelocity.y, serverVelocity.z);
        this.wirePathVelocity.copy(this.simulatedVelocity);
      } else {
        this.wirePathVelocity.set(0, 0, 0);
      }
    }

    this.targetPosition.set(targetPosition.x, targetPosition.y, targetPosition.z);
    this.targetRotation.yaw = targetRotation.yaw;
    this.targetRotation.pitch = targetRotation.pitch;

    // Push onto the snapshot buffer - it also tracks arrival jitter and
    // adapts the render delay (see remoteSnapshots.ts)
    this.net.push(
      stamp,
      targetPosition,
      targetRotation,
      serverVelocity ?? _ZERO_VEL,
      this.lastUpdateTime,
    );

    if (serverVelocity) {
      this.h.serverVelocity.set(serverVelocity.x, serverVelocity.y, serverVelocity.z);
    }

    // Estimate velocity from consecutive server positions (not the
    // extrapolated position). serverMs deltas are jitter-free server
    // ticks - dividing by arrival gaps was feeding transport noise
    // into the DR launch vector. Skipped during the prediction window,
    // and while converge owns the body - clumped WAN arrivals produce
    // near-zero pos deltas that would stomp the steered velocity to
    // ~1.4m/s, leaving ghosts trailing the path for seconds.
    if (!teleported) {
      this.reseedSimVelocity(stamp - prevUpdateMs, targetPosition, wasConverging);
      this.lastServerPosition.set(targetPosition.x, targetPosition.y, targetPosition.z);
    }
  }

  /** Per-frame netcode step - picks sim vs interp and runs it. The host
   *  calls this after its own liveness/owner checks; model/gizmo upkeep
   *  stays on the host. */
  step(dt: number, localDriven: boolean): void {
    // Dead reckoning trigger scaled to the measured update cadence: ~2
    // missed packets at that player's actual send rate. Fixed 300/450ms
    // thresholds flapped DR on/off when heartbeats arrived slower than
    // their nominal 250ms interval.
    const drThreshold = Math.min(1500, Math.max(350, this.net.arrivalInterval * 2.5));
    const timeSinceUpdate = Date.now() - this.lastUpdateTime;
    // The sampler clamps past the extrapolation cap - the remote would
    // freeze-frame on stale truth for the rest of the silence window, so
    // DR takes over at the cap rather than waiting out the threshold.
    // But on a suppressed stream (250ms+ arrivals) the cap + a fixed
    // silence flap DR on/off every packet - DR free-runs, converge
    // steers back, repeat. Only a stream starving well past its own
    // cadence earns the takeover.
    if ((timeSinceUpdate > drThreshold || (this.net.atExtCap && timeSinceUpdate > this.net.starveMs)) && !this._simulating && !localDriven) {
      // Seed preference: the pos-delta estimate already lives in
      // simulatedVelocity (recomputed per update, jitter-free server-t
      // deltas) - realized motion, including collision reality. Wire vel
      // goes STALE on far seats (sparse records strip VEL/ROT entirely -
      // a 60m/s remote dead-reckons on minutes-old heading - the ghost
      // treadmill the dual-diff exposed). Wire vel only wins inside a
      // predicted-knockback window (its pos-delta is deliberately skipped)
      // or when no delta estimate exists at all.
      if (this.h.serverVelocity.lengthSq() > 0 &&
          this.lastServerPosition.lengthSq() === 0) {
        this.simulatedVelocity.copy(this.h.serverVelocity);
      }
      this._simulating = true;
      // underruns/atCap ride along so a soak can tell real starvation
      // (buffer dry → sim earned) from a wall-clock-only entry.
      logger.debug(`STARTING dead reckoning`, { playerId: this.h.playerId, silentMs: timeSinceUpdate, underruns: this.net.underruns, atCap: this.net.atExtCap });
    }

    if (this._simulating) {
      if (this.convergeTimer > 0) {
        this.convergeStep(dt);
      } else {
        this.simStep(dt);
      }
      // The sim's velocity IS the remote's velocity while it owns the
      // body - interp() maintains h.velocity itself, so without this the
      // field reads ~0/stale through every DR episode and consumers
      // (anim speed, probes, jerk metrics) judge a moving body frozen.
      this.h.velocity.copy(this.simulatedVelocity);
      this.watchReach(dt);
      this.watchWireGap();
      // Converge is already the physically capped correction - adding the
      // leash pull on top double-counts the rejoin and can move the body
      // farther in one frame than any legal velocity explains.
      if (!this.converging) {this.clampWireGap(dt);}
    } else if (!localDriven) {
      this.interp(dt);
      this.watchReach(dt);
      this.watchWireGap();
      if (!this.converging) {this.clampWireGap(dt);}
    }
    // localDriven: position/rotation were already written by the owner -
    // interpolating would stomp them with a delayed snapshot sample.
  }

  /** Hard re-seat (teleport/dummy hook): the buffer and every timing
   *  field go back to zero-truth at `pos`. lastServerPosition moves too -
   *  leaving it stale made the FIRST post-reseat snapshot flag an
   *  undeclared-teleport GLITCH (the purgeStaleRemotes reconnect path),
   *  and a room hop rewinds serverMs, so the stamp gate resets like
   *  reset() or the new room's pushes drop as out-of-order. */
  reseat(pos: THREE.Vector3): void {
    this.targetPosition.copy(pos);
    this.lastServerPosition.copy(pos);
    this.lastServerUpdateMs = 0;
    this.net.clear();
    this.lastUpdateTime = Date.now();
    this._simulating = false;
    this.convergeTimer = 0;
    this.wirePathVelocity.set(0, 0, 0);
    this.prevDrawValid = false; // legit re-seat - not impossible motion
  }

  /** Respawn reset - the sim can't carry a corpse's state forward. The
   *  empty-buffer fallback samples targetPosition, so it must move to the
   *  spawn seat too or the next frame drags the render back to the corpse. */
  reset(pos: THREE.Vector3): void {
    this._simulating = false;
    this.net.clear();
    this.convergeTimer = 0;
    this.wirePathVelocity.set(0, 0, 0);
    this.targetPosition.copy(pos);
    this.lastServerPosition.copy(pos);
    // Wall clock here poisons the stamp gate: serverMs arrives as
    // tickSeq×50 (~1e8), always "older" than Date.now() (~1e12), so every
    // update drops as out-of-order and the remote freezes at this seat.
    this.lastServerUpdateMs = 0;
    this.lastUpdateTime = Date.now();
    this.prevDrawValid = false; // legit re-seat - not impossible motion
  }

  /** Predicted knockback: run the victim through dead reckoning for ~1
   *  RTT while the real impulse (server → victim client → position
   *  updates) travels the network. Seeds with the victim's last server
   *  velocity + the exact server impulse math (dir*mag XZ, 0.5*mag up /
   *  0.3 pull). Snapshots are cleared so interpolation can't resample
   *  the pre-hit path after the window - that stale-buffer resample was
   *  the old snap-back bug. */
  predict(fromPos: THREE.Vector3, impulseMag: number, pull = false, dirFrom?: THREE.Vector3): void {
    // NaN seed → NaN simulatedVelocity + a cleared interp buffer: the
    // remote ghosts into nowhere until the next wire row re-roots it.
    if (!Number.isFinite(fromPos.x + fromPos.y + fromPos.z + impulseMag)) {return;}
    // Direction off the same position the envelope was evaluated at -
    // callers pass the ghost epoch pos; the rendered body can sit meters
    // away on a fast mover, skewing the launch angle.
    const p = dirFrom ?? this.h.position;
    const dx = p.x - fromPos.x;
    const dy = p.y - fromPos.y;
    const dz = p.z - fromPos.z;
    const dist = Math.hypot(dx, dy, dz) || 0.001;
    this.simulatedVelocity.copy(this.h.serverVelocity);
    const s = pull ? -1 : 1;
    this.simulatedVelocity.x += (dx / dist) * impulseMag * s;
    this.simulatedVelocity.y += (pull ? 0.3 : 0.5) * impulseMag;
    this.simulatedVelocity.z += (dz / dist) * impulseMag * s;
    // The lead cap must not eat this launch - a predicted knockback is
    // client-trusted physics (the blast happened here), not wire-fiction.
    // Exempt ~1 RTT, the same window the real record lands inside.
    this.lastPredictAt = Date.now();
    // No buffer clear, no fabricated flight: a predicted arc is client-
    // side fiction about ANOTHER player - the overshoot resample is the
    // 40-70m model pop seen on mortar-heavy maps, and the cleared
    // buffer poisons the rewind anchor the shooter's hit claims ride
    // on. The wire record carrying the real knockback lands within one
    // record interval; the seeded simulatedVelocity makes any DR that
    // engages meanwhile coast on the post-hit velocity instead of the
    // stale pre-hit one. The impulse reads through the blast FX, not
    // through invented remote motion.
  }

  // Sample the snapshot buffer at renderTime = now - adaptive interp delay
  // (the math lives in remoteSnapshots.ts - Hermite tangents from the
  // server-reported velocities, linear fallback on wild overshoot)
  private sample(outPos: THREE.Vector3, outYawPitch: { yaw: number; pitch: number }, dt = 0.016): void {
    this.net.sample(outPos, outYawPitch,
      this.targetPosition, this.targetRotation.yaw, this.targetRotation.pitch);
    // Ballistic lead - layer 1 of the WYSIWYG architecture: an airborne,
    // fast, non-jetting victim flies a deterministic arc (gravity +
    // bounded weak air control). Rather than rendering the full
    // interpolation delay stale (~100-200ms = 4-15m behind at blast
    // speeds), the render TARGET advances along the arc toward
    // real-time - the victim model sits where the server validates it,
    // not where it was a fifth of a second ago, and the rewind window
    // plus every error term inside it shrinks proportionally. The lead
    // rides the sample itself (not the body) so seam absorption and
    // converge steering compare against the led truth - no phantom
    // gaps. Candidacy is wire-derived: feet clear of ground, fast, no
    // jet input - vertical thrust barely bends the along-track arc
    // (jets push up, hits care about horizontal), and the starvation
    // sim already treats held jets as a known bounded input. Wrong-
    // prediction cost is bounded by airControl x lead^2 - sub-meter at
    // these windows - and each 20Hz snapshot corrects what little
    // drift appears. A starved buffer (atExtCap) is extrapolated
    // fiction already - leading it further invents motion, so the lead
    // disengages there.
    const w = this.lastServerPosition;
    let targetLead = 0;
    if (this.h.terrain && w.lengthSq() > 0 && !this.net.atExtCap) {
      const { eye } = classCapsule(this.h.armorClass);
      const feetAbove = (w.y - eye) - this.h.terrain.getHeight(w.x, w.z);
      const { serverVelocity: sv } = this.h;
      // Prediction input must be wire truth. h.velocity is render truth
      // and legitimately spikes during corrections; using it here feeds
      // that spike forward as metres of invented lead, then the copy back
      // out creates the ping-pong snap pairs seen in victimcensus. Sparse
      // records may omit VEL, but consecutive wire positions still carry
      // the victim's real path rate without that feedback loop.
      const pv = sv.lengthSq() > 1 ? sv : this.wirePathVelocity;
      const spd = pv.length();
      // STRICT candidacy - the loose gate rubberbanded: skiers cresting
      // terrain flickered across feetAbove=1 at 20Hz, and terrain-following
      // motion is not ballistic at all, so every snapshot corrected the
      // lead backward visibly. The lead is only worth its cost in true
      // knockback-class flight: well clear of the ground, real vertical
      // motion, no ski contact, fast. Hysteresis: once ballistic, the
      // victim stays a candidate until clearly landed/slowed - the
      // threshold never flickers mid-flight.
      const airborne = this.ballisticLead > 1 ? feetAbove > 0.8 : feetAbove > 2.5;
      const vertish = Math.abs(pv.y) > 6 || feetAbove > 5;
      const cand = leadCandidacy({ airborne, vertish, spd, viewLagMs: this.net.viewLagMs });
      targetLead = cand.ms;
      if (cand.ms > 0) {this.leadGravity = cand.gravity;}
    }
    // Slew at ~5x/sec: a blast victim picks up the full lead within a
    // fifth of a second of going airborne; a landing victim glides back
    // onto interpolation instead of warping backward along the path.
    // Asymmetric slew - the rubberband math. Target = sample + v*lead,
    // so dTarget/dt includes v * dLead/dt. Decaying the lead at r ms/sec
    // drags the target BACKWARD at v*(r/1000) m/s. With r = 5000 (the old
    // symmetric rate) a landing victim at 45 m/s watched its render target
    // retreat at 180 m/s - the rubberband JP reported. Capping the
    // down-rate below 1000 ms/sec means the backward drag can never exceed
    // the victim's own forward speed: the target may slow or stall while
    // the wire catches up, but it physically cannot reverse. Up-slew is
    // fast - forward correction is invisible.
    this.ballisticLead = leadSlewStep(this.ballisticLead, targetLead, dt);
    const leadVel = this.h.serverVelocity.lengthSq() > 1 ? this.h.serverVelocity : this.wirePathVelocity;
    if (this.ballisticLead > 1 && leadVel.lengthSq() > 1) {
      const leadSec = this.ballisticLead / 1000;
      const v = leadVel;
      outPos.x += v.x * leadSec;
      outPos.z += v.z * leadSec;
      outPos.y += v.y * leadSec + (this.leadGravity ? 0.5 * GRAVITY * leadSec * leadSec : 0);
    }
  }

  /** Read-only monitor: drawn pose vs the buffer's own sample - the drift
   *  the eye reads. Throttled, and kept out of interp() so its complexity stays put. */
  private watchGap(gap: number, perp: number, svLen: number, freshSeed: boolean): void {
    if (!monitorOn() || this.lastUpdateTime <= 0 || freshSeed || gap <= 1.5) {return;}
    const now = performance.now();
    if (now - this.driftLogAt <= 500) {return;}
    this.driftLogAt = now;
    violation('render-drift', { id: this.h.playerId, gap: Number(gap.toFixed(2)), perp: Number(perp.toFixed(2)), serverSpeed: Number(svLen.toFixed(1)), delayMs: Math.round(this.net.interpDelay), arrIv: Math.round(this.net.arrivalInterval), underruns: this.net.underruns });
  }

  private watchSnap(gap: number, pos?: THREE.Vector3, sample?: THREE.Vector3): void {
    if (!monitorOn()) {return;}
    const xyz = (v: THREE.Vector3 | undefined): number[] | undefined => v?.toArray().map((n): number => Number(n.toFixed(1)));
    const sep = (a: THREE.Vector3 | undefined, b: THREE.Vector3 | undefined): { dy: number; xz: number } | undefined => a === undefined || b === undefined ? undefined : {
      dy: Number((a.y - b.y).toFixed(1)),
      xz: Number(Math.hypot(a.x - b.x, a.z - b.z).toFixed(1)),
    };
    violation('snap', {
      id: this.h.playerId, gap: Number(gap.toFixed(2)), speed: Number(this.h.velocity.length().toFixed(1)),
      wireSpeed: Number(this.h.serverVelocity.length().toFixed(1)), pos: xyz(pos), sample: xyz(sample), wire: xyz(this.lastServerPosition),
      posSample: sep(pos, sample), sampleWire: sep(sample, this.lastServerPosition),
      overshootMs: Math.round(this.net.renderOvershootMs), atCap: this.net.atExtCap, leadMs: Math.round(this.ballisticLead),
      delayMs: Math.round(this.net.interpDelay), arrIv: Math.round(this.net.arrivalInterval), underruns: this.net.underruns,
    });
  }

  /** Reachable-envelope check - monitor-only. The drawn body's per-frame
   *  displacement must be something legal inputs could produce in dt:
   *  a sling through a Hermite overshoot or a warp-back reads as
   *  hundreds of m/s for one frame (terminal fall is 100, stacked
   *  impulses don't reach 150). Reports the mode that drew it so a
   *  converge-churn vs interp-overshoot vs DR-runaway split is visible. */
  private watchReach(dt: number): void {
    const p = this.h.position;
    if (!monitorOn() || dt <= 0) {return;}
    if (!this.prevDrawValid) {
      this.prevDraw.copy(p);
      this.prevDrawValid = true;
      return;
    }
    const dist = Math.hypot(p.x - this.prevDraw.x, p.y - this.prevDraw.y, p.z - this.prevDraw.z);
    this.prevDraw.copy(p);
    const speed = dist / dt;
    if (speed <= RemoteInterp.REACH_CAP) {return;}
    const now = performance.now();
    if (now - this.reachLogAt <= 500) {return;}
    this.reachLogAt = now;
    let mode = 'interp';
    if (this._simulating) {mode = this.convergeTimer > 0 ? 'converge' : 'sim';}
    violation('impossible-motion', {
      id: this.h.playerId,
      speed: Number(speed.toFixed(0)),
      dist: Number(dist.toFixed(2)),
      mode,
      wireSpeed: Number(this.h.serverVelocity.length().toFixed(1)),
      overshootMs: Math.round(this.net.renderOvershootMs),
      atCap: this.net.atExtCap,
      leadMs: Math.round(this.ballisticLead),
      delayMs: Math.round(this.net.interpDelay),
      arrIv: Math.round(this.net.arrivalInterval),
      underruns: this.net.underruns,
    });
  }

  /** Render-vs-wire leash - the gap between the drawn body and the last
   *  raw server position (the cyan debug ghost). The leash is deliberate:
   *  render delay honestly puts the body ~speed·delay behind the wire, so
   *  the cap is speed·delay + slack, not a fixed distance. Past it the
   *  render is drawing somewhere the wire never was - the "slung, then
   *  warped back" signature, and a WYSIWYG hole: shots verified against
   *  the wire can't hit what the client drew out there. */
  private watchWireGap(): void {
    if (!monitorOn() || this.lastServerPosition.lengthSq() === 0) {return;}
    const p = this.h.position;
    const w = this.lastServerPosition;
    const gap = Math.hypot(p.x - w.x, p.y - w.y, p.z - w.z);
    const cap = this.wireGapCap();
    if (gap <= cap) {return;}
    const now = performance.now();
    if (now - this.wireGapLogAt <= 500) {return;}
    this.wireGapLogAt = now;
    let mode = 'interp';
    if (this._simulating) {mode = this.convergeTimer > 0 ? 'converge' : 'sim';}
    violation('wire-gap', {
      id: this.h.playerId,
      gap: Number(gap.toFixed(2)),
      cap: Number(cap.toFixed(1)),
      mode,
      wireSpeed: Number(this.h.serverVelocity.length().toFixed(1)),
      overshootMs: Math.round(this.net.renderOvershootMs),
      atCap: this.net.atExtCap,
      leadMs: Math.round(this.ballisticLead),
      pos: p.toArray().map((n): number => Number(n.toFixed(1))),
      wire: w.toArray().map((n): number => Number(n.toFixed(1))),
      dy: Number((p.y - w.y).toFixed(1)),
      xz: Number(Math.hypot(p.x - w.x, p.z - w.z).toFixed(1)),
      delayMs: Math.round(this.net.interpDelay),
      arrIv: Math.round(this.net.arrivalInterval),
      underruns: this.net.underruns,
    });
  }

  /** Honest leash radius around the last wire position: how far real
   *  motion could be from the newest record - speed over (render delay
   *  + silence since that record) with slack. Silence is in the budget
   *  because DR legitimately keeps moving while the wire freezes; the
   *  sim's own 40m XZ drift cap stops a silent wire's runaway instead. */
  private wireGapCap(): number {
    const speed = Math.max(this.h.serverVelocity.length(), this.h.velocity.length());
    const now = Date.now();
    // Silence resets the instant a post-gap packet lands, but the DR
    // drift it earned doesn't - clamping against the shrunken cap on the
    // first frame after silence teleports the body. The peak decays
    // linearly, so the leash shrinks over the same window converge
    // steers back in.
    const silence = Math.max(
      now - this.lastUpdateTime,
      Math.max(0, this.silencePeakMs - (now - this.silencePeakAt)));
    const horizonSec = (this.net.interpDelay + silence) / 1000;
    return Math.max(8, speed * horizonSec * 1.5 + 3);
  }

  /** Hard enforcement of the leash - rendering farther than wireGapCap
   *  is drawing somewhere the server never put the body, which is
   *  fiction AND a WYSIWYG hole (shots verify against the wire). Pull
   *  the body back onto the boundary sphere - rate-limited to reachable
   *  speed: an instant pull on a frame where the wire jumped IS the
   *  sling-then-warp this clamp exists to prevent. */
  private clampWireGap(dt: number): void {
    const w = this.lastServerPosition;
    if (w.lengthSq() === 0) {return;}
    const p = this.h.position;
    const dx = p.x - w.x, dy = p.y - w.y, dz = p.z - w.z;
    const gap = Math.hypot(dx, dy, dz);
    const cap = this.wireGapCap();
    if (gap <= cap) {return;}
    // Cap the pull speed at REACH_CAP: a teleport/respawn writes ~600m/s
    // into h.velocity for a frame, and letting the pull inherit it turns
    // the leash into the teleport it's meant to prevent.
    const speed = Math.min(RemoteInterp.REACH_CAP,
      Math.max(this.h.serverVelocity.length(), this.h.velocity.length()));
    const pull = Math.min(gap - cap, speed * dt) / gap;
    p.x -= dx * pull; p.y -= dy * pull; p.z -= dz * pull;
  }

  // Interpolate between buffered server snapshots (skipped during
  // dead-reckoning simulation)
  private interp(dt: number): void {
    const sampledPos = _extrapolated;
    const sampledRot = _sampledRot;
    // A post-clear buffer holds only fresh truth - its first sample is a
    // re-seat, not a drifted path, so it snaps directly and skips the
    // steering gate entirely. Read the flag before sample() consumes it.
    const { freshSeed } = this.net;
    this.sample(sampledPos, sampledRot, dt);
    const p = this.h.position;

    // Extrapolation resample seam: when renderTime outruns the newest
    // snapshot the sampler coasts on velocity; the late packet then
    // lands BEHIND the coasted point and a raw copy snaps the render
    // backward by ~v·ext. Route that discontinuity through the steering
    // converge instead - same physically-capped rejoin DR exits use -
    // so a jittered link steers the ghost rather than warping it.
    const gx = sampledPos.x - p.x, gy = sampledPos.y - p.y, gz = sampledPos.z - p.z;
    const gap = Math.hypot(gx, gy, gz);
    // Seams split by direction: an offset ALONG the remote's velocity is
    // invisible - it only advances/lags the ghost on its own line.
    // Perpendicular offset is the pop (sideways warp). At 40m/s every
    // pushed snapshot re-bends the path by ~1-2m longitudinally; gating
    // converge on the perpendicular component is what lets straight-line
    // skiers ride pure interpolation instead of steering every packet.
    const sv = this.h.serverVelocity;
    const svLen = Math.hypot(sv.x, sv.y, sv.z);
    let perp = gap;
    if (svLen > 1 && gap > 0.01) {
      const along = (gx * sv.x + gy * sv.y + gz * sv.z) / svLen;
      perp = Math.sqrt(Math.max(0, gap * gap - along * along));
    }
    this.watchGap(gap, perp, svLen, freshSeed);
    // Cap at ~1m: scaling the copy-threshold with full speed lets a
    // 44m/s remote snap 2.4m in one frame - a budget that big isn't a
    // seam anymore, it's a pop. Larger gaps steer through converge.
    const stepBudget = Math.min(1, Math.max(0.5, this.h.velocity.length() * dt * 3 + 0.25));
    // Seam budget caps the steer: small gaps are jitter seams - converge
    // steers them. A gap past ~40m is NOT a seam: it means the ghost
    // state is garbage (starved DR + stale vel launch), and a
    // physically-capped chase can NEVER close it against a 60m/s remote -
    // the converge timer expires mid-run, interp re-arms it, and the
    // replica treadmills hundreds of meters behind truth for seconds.
    // Snap to the sampled path instead: a sudden jump is exactly what a
    // lost replica is, and it's one frame of honesty vs seconds of ghost.
    // The >40m snap only applies when the sample is interpolated truth -
    // a coasted sample (atExtCap) is extrapolated fiction, and snapping
    // TO it teleports the body onto a path the server never sent. In the
    // starved case fall through to the converge seam instead, which now
    // chases latestPos() (the newest received record) regardless of size.
    if (this.lastUpdateTime > 0 && !freshSeed && gap > 40 && !this.net.atExtCap) {
      this.watchSnap(gap, p, sampledPos);
      p.copy(sampledPos);
      this.h.velocity.copy(this.h.serverVelocity);
      this.floorToGround(p);
      this.h.rotation.yaw = sampledRot.yaw;
      this.h.rotation.pitch = sampledRot.pitch;
      this.h.rotation.roll = 0;
      this.h.previousPosition.copy(p);
      return;
    }
    // Seam rejoin. Perpendicular drift (sideways warp) is the visible
    // pop - it goes through the accel-capped steering sim with a window
    // sized to the physics (convergeBudget; a flat 0.35s expired
    // mid-chase and re-armed every frame - permanent churn). Purely
    // longitudinal gaps - the common jitter-coast seam - absorb a slice
    // per frame instead: the ghost eases back onto its own timeline, no
    // mode switch, nothing to see.
    if (this.lastUpdateTime > 0 && !freshSeed && gap > stepBudget) {
      // Longitudinal absorption is only for jitter-sized seams. A large
      // along-track offset is still a correction: exponential absorption
      // moves a fraction of the whole gap every frame, so a 30m seam
      // becomes a multi-metre teleport even when its perpendicular part
      // is zero. Large offsets take the same physically capped steering
      // path as lateral seams; small ones absorb below.
      const largeSeam = Math.max(4, svLen * 0.2);
      if (perp > stepBudget || gap > largeSeam) {
        this._simulating = true;
        this.convergeTimer = Math.max(this.convergeTimer, this.convergeBudget(gap));
        this.convergeTotal = 0; // fresh seam - new cumulative budget
        this.convergeStep(dt);
        return;
      }
      const k = Math.min(1, 12 * dt);
      p.x += gx * k; p.y += gy * k; p.z += gz * k;
    } else {
      // Directly place on the interpolated path - smooth by construction
      p.copy(sampledPos);
    }
    // Rendered-terrain floor: the wire eye clamps to the SMOOTH field
    // server-side, but the rendered level-0 chord sits above it in
    // gullies - a grounded remote placed raw sinks under the visible
    // ground (invisible bots). Same floor simStep applies.
    this.floorToGround(p);

    // Rotation comes straight from the sampled interpolation (already smoothed)
    this.h.rotation.yaw = sampledRot.yaw;
    this.h.rotation.pitch = sampledRot.pitch;
    this.h.rotation.roll = 0; // Roll is not networked, only used for death physics

    // Update velocity for extrapolation (estimate from recent movement)
    if (dt > 0) {
      this.h.velocity.x = (p.x - this.h.previousPosition.x) / dt;
      this.h.velocity.y = (p.y - this.h.previousPosition.y) / dt;
      this.h.velocity.z = (p.z - this.h.previousPosition.z) / dt;
    }
  }

  /** How long a converge needs to actually close `gap`: ACCEL_CAP-bound
   *  ramp to the chase velocity plus the steering horizon. A flat 0.35s
   *  expires mid-chase on a fast remote - interp re-arms converge on the
   *  next frame and the body lives in perpetual micro-steer churn
   *  (visible wobble, never settled). ~1.4s ceiling keeps a lost replica
   *  honest - bigger failures take the >40m snap path. */
  /** Ground height the AUTHORITY agrees on: max of the smooth field and
   *  the L0 clipmap chord - the same surface the server's hmChord sim and
   *  rewindPos mirror use. NOT getRenderedHeight: that follows the drawn
   *  clipmap level, which coarsens with viewer distance (up to 40m cells)
   *  - a floor the server can never reconstruct, so a remote lifted to it
   *  drew ~5m above the validated capsule (the pure-Y rg tail). A remote
   *  under a distant coarse triangle stays put: invisible but consistent -
   *  you can't aim at it and the server can't pay the hit either way. */
  private groundY(x: number, z: number): number {
    const t = this.h.terrain!;
    const hf = getHeightfield();
    return hf ? Math.max(t.getHeight(x, z), hmChord(hf, x, z)) : t.getHeight(x, z);
  }

  /** Clamp the rendered position's eye above the drawn surface - a body
   *  under it reads as buried even when the wire sits legitimately below
   *  the smooth field. Ground-contacted wire only: feet at/below the sim
   *  field = standing, skiing or buried - the chord bridge must raise
   *  the render. An AIRBORNE wire below the chord (diving under a gully
   *  the coarse clipmap bridges) is honestly placed: lifting it pinned
   *  the body ~5m above the capsule the server validates - every rg
   *  outlier in the ghost soak was pure Y from this. */
  private floorToGround(p: THREE.Vector3): void {
    if (!this.h.terrain) {return;}
    const w = this.lastServerPosition;
    // Stryker disable next-line ConditionalExpression,EqualityOperator: no-wire fallback - discriminating it needs a chord-above-field harness; both lanes end at no-lift where they can differ.
    const feet = (w.lengthSq() > 0 ? w.y : p.y) - classCapsule(this.h.armorClass).eye;
    if (feet > this.h.terrain.getHeight(p.x, p.z) + 0.5) {
      // Airborne wire: the chord between snapshots can still shortcut
      // THROUGH a rise the real path went over - the blanket skip left
      // that render unchecked. Lift it to the DRAWN surface, but only
      // when the wire feet clear that same surface at this column: then
      // the lift strictly reduces render-vs-truth error and can never
      // hover the body above its validated capsule (feet > drawn ⇒ the
      // lifted eye stays below the wire eye).
      const drawn = this.h.terrain.getRenderedHeight(p.x, p.z);
      const {eye} = classCapsule(this.h.armorClass);
      // Stryker disable next-line EqualityOperator: <= is an equivalent mutant - assigning drawn+eye when p.y==drawn+eye is a no-op.
      if (feet > drawn && p.y < drawn + eye) {p.y = drawn + eye;}
      return;
    }
    const floor = this.groundY(p.x, p.z) + classCapsule(this.h.armorClass).eye;
    // Stryker disable next-line EqualityOperator: <= is an equivalent mutant - assigning floor when p.y==floor is a no-op.
    if (p.y < floor) {p.y = floor;}
  }

  private convergeBudget(gap: number): number {
    const horizon = Math.min(0.6, Math.max(0.18, gap * 0.04));
    const chaseVel = gap / horizon + this.h.serverVelocity.length();
    return Math.min(1.4, chaseVel / 80 + horizon);
  }

  /** Velocity estimate from consecutive wire positions - while converge
   *  owns the body its steering keeps the velocity: clumped WAN arrivals
   *  produce near-zero pos deltas that would stomp it to ~1.4m/s and
   *  leave ghosts trailing the path for seconds. */
  private reseedSimVelocity(spanMs: number, targetPosition: { x: number; y: number; z: number }, wasConverging: boolean): void {
    if (spanMs <= 0 || this.lastServerPosition.lengthSq() === 0) {return;}
    const inv = 1 / (spanMs / 1000);
    this.wirePathVelocity.set(
      (targetPosition.x - this.lastServerPosition.x) * inv,
      (targetPosition.y - this.lastServerPosition.y) * inv,
      (targetPosition.z - this.lastServerPosition.z) * inv
    );
    if (wasConverging) {return;}
    this.simulatedVelocity.copy(this.wirePathVelocity);
  }

  /** Steering convergence - the fake-input answer to a drifted remote:
   *  instead of blending positions, a critically-damped controller picks
   *  the acceleration that closes the gap to the buffered path within a
   *  physical accel cap, so the rejoin reads as the remote steering, not
   *  sliding. Ends early once close; a real teleport never comes through
   *  here (onUpdate's plausibility gate wipes instead). */
  // Path-speed baseline: delta between this converge's sample and the
  // last gives the buffered path's true speed (sparse far-seat records
  // strip VEL, so serverVelocity can read ~0). Advances the prev-sample
  // anchor - call exactly once per convergeStep.
  private samplePathVel(target: THREE.Vector3): { x: number; y: number; z: number } {
    const pvDt = Date.now() - this.prevSampleAt;
    const v = {
      x: pvDt > 0 ? (target.x - this.prevSample.x) / (pvDt / 1000) : 0,
      y: pvDt > 0 ? (target.y - this.prevSample.y) / (pvDt / 1000) : 0,
      z: pvDt > 0 ? (target.z - this.prevSample.z) / (pvDt / 1000) : 0,
    };
    this.prevSample.copy(target);
    this.prevSampleAt = Date.now();
    return v;
  }

  private convergeStep(dt: number): void {
    const p = this.h.position;
    const target = _extrapolated;
    const rot = _sampledRot;
    this.sample(target, rot, dt);
    // Starved past the buffer, sample() returns extrapolated coast -
    // velocity frozen at the newest record, projected seconds ahead.
    // Chasing that endpoint steers the body AWAY from truth (the
    // "visual runs 20-70m ahead of the teal wireframe" symptom: renderΔ
    // grew with every starved frame). Clamp the chase to the newest
    // known position instead - the model blends back to wire truth and
    // waits, which is all a remote can honestly do in a gap.
    if (this.net.atExtCap) {this.net.latestPos(target);}

    // Horizon scales with the gap: a 12m rejoin gets ~0.5s of steering
    // (reads as the remote recovering its path), a 1m seam stays snappy.
    const dist = Math.hypot(target.x - p.x, target.y - p.y, target.z - p.z);
    const horizon = Math.min(0.6, Math.max(0.18, dist * 0.04));
    // desired velocity = target's own velocity + closing term - chasing
    // only the static gap gives dv = dist/horizon, which stalls at
    // ~27m on a 44m/s remote (the steer literally cannot catch it).
    // Sparse far-seat records strip VEL, so serverVelocity can read ~0 -
    // the chase baseline then collapses to dist/horizon ≈ walking speed
    // and the ghost trails the path forever. The delta between this
    // converge's sample and the last gives the path's true speed.
    const pathVel = this.samplePathVel(target);
    const wireVel = this.h.serverVelocity.lengthSq() > 1;
    const baseX = wireVel ? this.h.serverVelocity.x : pathVel.x;
    const baseY = wireVel ? this.h.serverVelocity.y : pathVel.y;
    const baseZ = wireVel ? this.h.serverVelocity.z : pathVel.z;
    const dvx = (target.x - p.x) / horizon + baseX;
    const dvy = (target.y - p.y) / horizon + baseY;
    const dvz = (target.z - p.z) / horizon + baseZ;
    // accel = (desiredVel - vel)/dt, critically damped, capped to what a
    // jet-burning player could produce (~jetForceDir + gravity-class).
    // Scales with the gap: a knocked victim at 30-48m/s outruns the 80
    // cap for a second or more, and the trailing body is a lag-comp lie -
    // the shooter aims at a render meters behind truth and the rewind
    // faithfully pays the hit back there (the wide-hit class). Large
    // drifts close harder; small seams keep the human-looking cap.
    const ACCEL_CAP = Math.max(80, dist * 30);
    let ax = (dvx - this.simulatedVelocity.x) / Math.max(dt, 0.001);
    let ay = (dvy - this.simulatedVelocity.y) / Math.max(dt, 0.001);
    let az = (dvz - this.simulatedVelocity.z) / Math.max(dt, 0.001);
    const aMag = Math.hypot(ax, ay, az);
    if (aMag > ACCEL_CAP) {
      const s = ACCEL_CAP / aMag; ax *= s; ay *= s; az *= s;
    }
    this.simulatedVelocity.x += ax * dt;
    this.simulatedVelocity.y += ay * dt;
    this.simulatedVelocity.z += az * dt;
    p.x += this.simulatedVelocity.x * dt;
    p.y += this.simulatedVelocity.y * dt;
    p.z += this.simulatedVelocity.z * dt;

    // Conditional terrain floor: when the wire feet ride at/above the
    // drawn surface, a ghost under it is a chord-shortcut artifact - the
    // sampled path bends through a ridge the wire went over, and chasing
    // it drags the body visibly under terrain (the "pulled under" soak
    // reports - burial measured ~97% chord-shortcut vs ~3% wire dips).
    // A genuinely under-field wire (the case this path was left
    // unfloored for - unbury rescues it server-side) keeps the ghost
    // unfloored: surfacing it there hovers it 5-12m off truth.
    const w = this.lastServerPosition;
    if (this.h.terrain && w.lengthSq() > 0) {
      const wireBuried = this.h.terrain.getRenderedHeight(w.x, w.z) - (w.y - classCapsule(this.h.armorClass).eye) > 0.5;
      if (!wireBuried) {this.floorToGround(p);}
    }
    this.h.rotation.yaw = rot.yaw;
    this.h.rotation.pitch = rot.pitch;
    this.convergeTimer = Math.max(0, this.convergeTimer - dt);
    // Release at 0.75m, not 0.2m: a fast target's sample re-jitters on
    // every push, so the chase settles into a small sustained oscillation
    // around the target rather than crossing a tight threshold - converge
    // then never ends (the perpetual-sim churn: remotes at 25m/s+ lived
    // their whole life in steering mode, and sim-mode viewLag reporting
    // misled the rewind - a hit-correctness cost, not just semantics).
    // 0.75m is invisible at range and, crucially, longitudinal: interp's
    // absorb path eats sub-1m along-track seams smoothly without ever
    // re-arming the steer, which is exactly where this residual lives.
    const close = p.distanceToSquared(target) < 0.56; // 0.75m
    if (close) {
      this.convergeTimer = 0;
      this._simulating = false;
      this.h.velocity.copy(this.simulatedVelocity);
    } else if (this.convergeTimer <= 0) {
      // Budget spent but the gap is still open - releasing to interp()
      // writes the buffer sample instantly, which is the 40-70m
      // model-snap seen when a fast remote outran the steer. Re-arm
      // from the CURRENT gap and keep blending: a continued chase is
      // smooth motion, the release was a teleport.
      // Cumulative ceiling: without it a diverging/chasing target
      // treadmills forever (rg 60-70m tail in soaks). Past CONVERGE_MAX
      // the honest move is one snap to the newest record - the chase
      // was never going to land.
      this.convergeTotal += dt;
      if (this.convergeTotal > RemoteInterp.CONVERGE_MAX) {
        // Snap to the BUFFERED sample, not the newest wire record: the
        // interp path renders at now-delay, so a snap to the wire head
        // reopens a speed x delay gap on the very next frame and the
        // converge re-arms forever - the perpetual-sim churn the
        // ceiling was meant to kill. The sample is what the chase was
        // pursuing; landing on it lets interp resume with gap ~0. A
        // starved buffer's sample is extrapolated fiction though -
        // there the newest record is the only truth worth snapping to.
        const truth = _extrapolated;
        if (this.net.atExtCap) {this.net.latestPos(truth);} else {this.sample(truth, _sampledRot, dt);}
        if (truth.lengthSq() > 0) {
          p.copy(truth);
          this.h.velocity.copy(this.h.serverVelocity);
          this.floorToGround(p);
        }
        this.convergeTotal = 0;
        this.convergeTimer = 0;
        this._simulating = false;
        return;
      }
      this.convergeTimer = this.convergeBudget(dist);
    }
  }

  // Dead-reckoning physics - gravity + terrain ground clamp, no air
  // friction (matches game physics: the local player has no air drag).
  private simStep(dt: number): void {
    const p = this.h.position;
    this.simulatedVelocity.y += GRAVITY * dt;
    // Stale feed: wire truth is frozen and the server validates hits
    // against it, so the render must stay there - free-running the last
    // input (worst: held jet, the 78m stratosphere divergence) manufactures
    // a body the hit server cannot pay.
    if (this.h.staleHidden === true) {
      staleGhostStep(this.simulatedVelocity, p, dt, (out) => this.net.latestPos(out));
    }

    // Held jet on the wire burns thrust - the shared sim's
    // jetForceUp/mass plus the directional share along travel (remotes
    // carry no WASD bits, so velocity is the honest input proxy; the
    // forward-cap dropout keeps it under jetMaxFwdAccel like the real
    // sim). Without it a jetting remote visibly falls during a gap.
    // Fuel binds the guess: the tank is 60 at 15/s drain, so a held jet
    // burns dry in 4s no matter what - past that much wire silence a
    // still-climbing render is always fiction, and falling is honest.
    if (this.h.wireJet === true && this.h.staleHidden !== true && Date.now() - this.lastUpdateTime < JET_BURN_MS) {
      const im = dt / classMass(this.h.armorClass);
      this.simulatedVelocity.y += MOVEMENT_CONFIG.jetForceUp * im;
      const hv = Math.hypot(this.simulatedVelocity.x, this.simulatedVelocity.z);
      if (hv > 0 && hv < MOVEMENT_CONFIG.jetMaxFwdAccel) {
        const ux = this.simulatedVelocity.x / hv, uz = this.simulatedVelocity.z / hv;
        this.simulatedVelocity.x += ux * MOVEMENT_CONFIG.jetForceDir * im;
        this.simulatedVelocity.z += uz * MOVEMENT_CONFIG.jetForceDir * im;
      }
    }

    this.airControlXZ(p, dt);

    // Uncertainty brake: past ~0.6s of wire silence a cruising ghost is
    // fiction, not a guess - the victim likely turned or stopped and the
    // sim has no way to know (ghost ledgers showed ~19m runouts at ~1s,
    // the "aim where the ghost led" dmg-echo miss class). Bleed cruise
    // speed toward standstill (~0.45s tau) so the body visibly hesitates
    // instead of sailing the whole gap; vertical gravity/jet still run so
    // ballistic arcs stay readable. The next wire push reseats it.
    if (Date.now() - this.lastUpdateTime > 600) {
      const bleed = Math.exp(-dt / 0.45);
      this.simulatedVelocity.x *= bleed;
      this.simulatedVelocity.z *= bleed;
    }

    p.x += this.simulatedVelocity.x * dt;
    p.y += this.simulatedVelocity.y * dt;
    p.z += this.simulatedVelocity.z * dt;

    // Drift cap: past ~40m of horizontal extrapolation the sim is a ghost,
    // not a guess - but freezing XZ pins the body mid-air and every push
    // then snaps it a screen-width. Instead project out only the velocity
    // component pushing FURTHER from wire - the drift stays on the cap
    // ring, gravity/turning still run, and the next push's converge does
    // the recovery (its accel cap already covers closing speed).
    const driftX = p.x - this.lastServerPosition.x;
    const driftZ = p.z - this.lastServerPosition.z;
    if (this.lastServerPosition.lengthSq() > 0) {
      const drift = Math.hypot(driftX, driftZ);
      if (drift > 40) {
        const ux = -driftX / drift, uz = -driftZ / drift; // toward wire
        const outVel = this.simulatedVelocity.x * ux + this.simulatedVelocity.z * uz;
        if (outVel < 0) {
          this.simulatedVelocity.x -= outVel * ux;
          this.simulatedVelocity.z -= outVel * uz;
        }
      }
    }

    this.leadCap();
    if (this.h.terrain) {
      // Feet clamp to the VISIBLE surface - the smooth heightfield can
      // dip below the rendered level-0 chord in gullies, sinking bodies
      // meters under what the player sees as ground.
      const groundY = this.groundY(p.x, p.z);
      const {eye} = classCapsule(this.h.armorClass);
      if (p.y < groundY + eye) { // keep EYE at eye height above feet
        if (this.h.wireMoveJump === true && this.h.staleHidden !== true) {
          // Auto-hop mirror: the sim's jump key is hold-to-jump, so a held
          //  key launches off every contact - a wired jump hold mid-gap
          //  must hop the ghost too, or ski-hoppers visibly glue to the
          //  dirt through every loss burst. Vertical scales by the slope
          //  normal's up-component and input-aligned motion gets the
          //  orientation kick, both mirrors of the sim's jump().
          this.slopeJump(p.x, p.z);
        } else {
          p.y = groundY + eye;
          this.slopeRedirect(p.x, p.z);
          // Ski is frictionless past walk speed - a remote holding ski
          // keeps the slide. Walkers get the shared sim's traction converge
          // on the flat-plane assumption (no surface normal here): velocity
          // seeks the replicated wish velocity at the same bounded accel, so
          // a held key POWERS the body through the gap and a released key
          // stops it - the flat 0.9 bleed this replaces was also framerate-
          // dependent and parked every runner within a few hundred ms of
          // wire silence.
          this.groundTractionXZ(dt);
        }
      }
    }
  }

  /** Air control mirror: airborne, the replicated keys redirect horizontal
   *  velocity at the shared sim's per-step rate (0.2 at 60Hz) without
   *  pumping magnitude past the passive cap - steering, not thrust. A
   *  jetting body mid-gap visibly curves toward where the pilot is
   *  actually steering instead of ballisticating straight. */
  private airControlXZ(p: THREE.Vector3, dt: number): void {
    if (!this.h.terrain) {return;}
    const { eye } = classCapsule(this.h.armorClass);
    if (p.y <= this.groundY(p.x, p.z) + eye + 0.05) {return;}
    const wish = this.wishDirXZ();
    if (wish.len <= 0) {return;}
    const shift = MOVEMENT_CONFIG.airControl * dt * 60 / wish.len;
    const startY = this.simulatedVelocity.y;
    this.simulatedVelocity.y = 0;
    const startMag = Math.max(Math.hypot(this.simulatedVelocity.x, this.simulatedVelocity.z), MOVEMENT_CONFIG.maxPassiveAirvel);
    this.simulatedVelocity.x += wish.x * shift;
    this.simulatedVelocity.z += wish.z * shift;
    const mag = Math.hypot(this.simulatedVelocity.x, this.simulatedVelocity.z);
    if (mag > startMag && mag > 0) {
      this.simulatedVelocity.x *= startMag / mag;
      this.simulatedVelocity.z *= startMag / mag;
    }
    this.simulatedVelocity.y = startY;
  }

  /** Jump impulse on the slope normal the contact clamp already knows how
   *  to find: vel.y scales by the normal's up-component (a steep face
   *  steals verticality) and input-aligned motion gains the orientation
   *  kick - both exact mirrors of the shared sim's jump(). Flat ground
   *  degenerates to the plain vertical impulse. */
  private slopeJump(x: number, z: number): void {
    const e = 0.5;
    const hx = (this.groundY(x + e, z) - this.groundY(x - e, z)) / (2 * e);
    const hz = (this.groundY(x, z + e) - this.groundY(x, z - e)) / (2 * e);
    const inv = 1 / Math.hypot(hx, 1, hz);
    const nx = -hx * inv, ny = inv, nz = -hz * inv;
    const impulse = MOVEMENT_CONFIG.jumpSpeed;
    const v = this.simulatedVelocity;
    v.y += impulse * ny;
    const wish = this.wishDirXZ();
    if (wish.len <= 0) {
      v.x += nx * impulse;
      v.z += nz * impulse;
      return;
    }
    const wx = wish.x / wish.len, wz = wish.z / wish.len;
    const orientation = nx * wx + nz * wz;
    if (orientation > 0) {
      v.x += wx * impulse * orientation;
      v.z += wz * impulse * orientation;
    }
  }

  /** Slope contact mirror: the shared sim never zeroes vertical velocity
   *  on ground contact - it kills the INTO-NORMAL component, which is
   *  where ski acceleration comes from (gravity feeds the slope, contact
   *  bends it along the face). Zeroing vel.y instead - what this clamp
   *  used to do - bled every downhill skier's gravity into nothing
   *  mid-gap: the ghost slid at constant speed where the real body
   *  accelerated. Normal by central differences of the same height
   *  source the clamp uses; on flat ground it degenerates to vel.y=0
   *  exactly, so walkers are unchanged. */
  private slopeRedirect(x: number, z: number): void {
    const e = 0.5;
    const hx = (this.groundY(x + e, z) - this.groundY(x - e, z)) / (2 * e);
    const hz = (this.groundY(x, z + e) - this.groundY(x, z - e)) / (2 * e);
    const inv = 1 / Math.hypot(hx, 1, hz);
    const nx = -hx * inv, ny = inv, nz = -hz * inv;
    const v = this.simulatedVelocity;
    const dot = v.x * nx + v.y * ny + v.z * nz;
    if (dot >= 0) {return;}
    v.x -= nx * dot;
    v.y -= ny * dot;
    v.z -= nz * dot;
  }

  /** The replicated keys rotated into world space by the wire yaw -
   *  same fwd/right decomposition the shared sim's inputDirection uses. */
  private wishDirXZ(): { x: number; z: number; len: number } {
    const { yaw } = this.h.rotation;
    const fwdX = Math.sin(yaw), fwdZ = Math.cos(yaw);
    const x = fwdX * (this.h.wireMoveF ?? 0) - fwdZ * (this.h.wireMoveR ?? 0);
    const z = fwdZ * (this.h.wireMoveF ?? 0) + fwdX * (this.h.wireMoveR ?? 0);
    return { x, z, len: Math.hypot(x, z) };
  }

  /** Sprint motor mirror of the shared sim's applySprintMotor: traction
   *  is suspended wholesale - the heading rotates toward the wish at the
   *  capped rate and accel builds along it UNCAPPED. Traction-converging
   *  a sprinter instead would bleed them to walk speed mid-gap, the exact
   *  artifact the movekeys lane exists to kill. */
  private sprintMotorXZ(wx2: number, wz2: number, scale: number, dt: number): void {
    const v = this.simulatedVelocity;
    const hs = Math.hypot(v.x, v.z);
    if (hs > 0.5) {
      const hx = v.x / hs, hz = v.z / hs;
      const dot = Math.max(-1, Math.min(1, hx * wx2 + hz * wz2));
      const cross = hx * wz2 - hz * wx2;
      const ang = Math.atan2(cross, dot);
      const maxTurn = MOVEMENT_CONFIG.sprintTurnRate * dt;
      const turn = Math.max(-maxTurn, Math.min(maxTurn, ang));
      if (turn !== 0) {
        const cosT = Math.cos(turn), sinT = Math.sin(turn);
        const rx = v.x * cosT - v.z * sinT;
        const rz = v.x * sinT + v.z * cosT;
        v.x = rx; v.z = rz;
      }
    }
    const acc = MOVEMENT_CONFIG.sprintAccel * scale * dt;
    const hs2 = Math.hypot(v.x, v.z);
    if (hs2 > 0.5) {
      v.x += (v.x / hs2) * acc;
      v.z += (v.z / hs2) * acc;
    } else {
      v.x += wx2 * acc;
      v.z += wz2 * acc;
    }
  }

  /** Ground traction on the flat-plane assumption (no surface normal in
   *  the DR): horizontal velocity converges toward the replicated wish
   *  velocity at the shared sim's bounded accel. A held key POWERS the
   *  body through the gap, a released key stops it - the flat 0.9 bleed
   *  this replaces was framerate-dependent and parked every runner
   *  within a few hundred ms of wire silence. Ski past walk speed stays
   *  frictionless. Jump keys ride the wire byte but stay unconsumed: a
   *  mid-gap launch needs the edge, not the hold. */
  private groundTractionXZ(dt: number): void {
    const hSpeed = Math.hypot(this.simulatedVelocity.x, this.simulatedVelocity.z);
    const cls = this.h.armorClass;
    const scale = cls === 'light' || cls === 'medium' || cls === 'heavy' ? CLASS_STATS[cls].speedScale : 1;
    const maxGround = MOVEMENT_CONFIG.maxVelocityGround * scale;
    if (this.h.wireSki === true && hSpeed > maxGround) {return;}
    const { x: inX, z: inZ, len: inLen } = this.wishDirXZ();
    if (this.h.wireMoveSprint === true && inLen > 0) {
      this.sprintMotorXZ(inX / inLen, inZ / inLen, scale, dt);
      return;
    }
    const wx = inLen > 0 ? (inX / inLen) * maxGround : 0;
    const wz = inLen > 0 ? (inZ / inLen) * maxGround : 0;
    const dx = wx - this.simulatedVelocity.x, dz = wz - this.simulatedVelocity.z;
    const dLen = Math.hypot(dx, dz);
    const force = MOVEMENT_CONFIG.groundTractionAccel * scale * dt;
    const k = dLen > force && dLen > 0 ? force / dLen : 1;
    this.simulatedVelocity.x += dx * k;
    this.simulatedVelocity.z += dz * k;
  }

  // Lead cap: a ghost AHEAD of the wire head lives in fiction no epoch
  // can rewind to (viewLagMs reports 0 for it - lag-comp then validates
  // a spot nobody saw, the "painted hit, unpaid" class). Strip only the
  // velocity carrying it further ahead, same radial trick as the 40m
  // ring: the body stalls at the lead radius, lateral slide turns the
  // drift off-path, and off-path/behind drift IS rewindable via the
  // drift/speed epoch report. Renders as a remote hesitating in a gap -
  // honest, and every drawn position stays inside the rewindable set.
  private leadCap(): void {
    if (this.lastServerPosition.lengthSq() === 0) {return;}
    // Predicted-knockback window: the seeded launch velocity is client-
    // trusted (the blast happened); capping it mid-flight re-breaks the
    // mortar-spam arc this channel exists for.
    if (Date.now() - this.lastPredictAt < Math.max(250, this.ping * 2)) {return;}
    const p = this.h.position;
    const ax = p.x - this.lastServerPosition.x;
    const ay = p.y - this.lastServerPosition.y;
    const az = p.z - this.lastServerPosition.z;
    const d = Math.hypot(ax, ay, az);
    const vlen = this.simulatedVelocity.length();
    if (d <= 0.5 || vlen <= 0.001) {return;}
    const along = (ax * this.simulatedVelocity.x + ay * this.simulatedVelocity.y + az * this.simulatedVelocity.z) / vlen;
    if (along <= 0.6 * d) {return;}
    const ux = ax / d, uy = ay / d, uz = az / d;
    const outVel = this.simulatedVelocity.x * ux + this.simulatedVelocity.y * uy + this.simulatedVelocity.z * uz;
    if (outVel > 0) {
      this.simulatedVelocity.x -= outVel * ux;
      this.simulatedVelocity.y -= outVel * uy;
      this.simulatedVelocity.z -= outVel * uz;
    }
  }
}
