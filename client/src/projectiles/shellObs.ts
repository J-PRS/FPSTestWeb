/** Shell observability census - always-on, near-zero cost. Every shell
 *  measures its own visual stability per frame so jerk/freeze/zombie
 *  classes surface in the Alt+Q dump from ANY game (harness or human),
 *  instead of needing dedicated probe runs to detect them. */

import { kfDevStats, birthLeadBias, echoTransit, earlyAlongSigned, earlyAlongWt, earlyAlongDt, kfEvents, kfLag, kfWorst } from '../game/net/trajObs.js';
import { registerDiag } from '../core/fxDiag.js';

/** Render-offset provenance. The peak alone cannot distinguish a death
 *  contact snap, an authority reseat, and a deliberate muzzle splice. */
export const renderOffsetObs = {
  counts: { birth: 0, echo: 0, keyframe: 0, death: 0, deathHit: 0 },
  peaks: { birth: 0, echo: 0, keyframe: 0, death: 0, deathHit: 0 },
};

export type RenderOffsetCause = keyof typeof renderOffsetObs.counts;

export function noteRenderOffset(cause: RenderOffsetCause, len: number): void {
  renderOffsetObs.counts[cause] += 1;
  if (len > renderOffsetObs.peaks[cause]) {renderOffsetObs.peaks[cause] = Math.round(len * 100) / 100;}
}

export const shellObs = {
  bounces: 0,
  bouncesByWt: new Map<number, number>(),
  /** Live-flight frames where the rendered displacement direction changed
   *  more than JERK_DEG in one frame - the visible-jerk counter. */
  jerks: 0,
  jerksOwn: 0,
  jerksWire: 0,
  /** Sim-space direction flips - the REAL teleport count. The rendered
   *  measure above counts deliberate muzzle-splice blend decay as jerks;
   *  the sim path has no splice, so a direction change there is a true
   *  reseat/keyframe teleport. jerks - jerksSim ~= splice-blend noise. */
  jerksSim: 0,
  jerksSimAir: 0,
  jerksFlat: 0,
  jerksFlatOwn: 0,
  jerksAir: 0,
  jerksAirWire: 0,
  interpShells: 0,
  interpStepPeak: 0,
  interpRatioPeak: 0,
  interpSteps: [] as string[],
  dtBig: 0,
  dtMid: 0,
  dtSmall: 0,
  jerksDtBig: 0,
  worstJerkDeg: 0,
  worstJerkWt: -1,
  /** Shells retired by the zombie watchdog rather than settling cleanly -
   *  nonzero means trail/rope/mesh stranding is actively happening. */
  watchdogKills: 0,
  /** Render-offset census at echo/reanchor scale - big sustained offsets
   *  are corrections the player can potentially see absorbing. */
  offPeak: 0,
  offPeakOwn: 0,
  /** Live-flight frames sampled - jerk rate denominator. */
  frames: 0,
  /** Shells whose offset exceeded the correction threshold in flight. */
  bigOffShells: 0,
  bigOffOwn: 0,
  framesOwn: 0,
};

export interface JerkEvent { deg: number; age: number; wt: number; own: boolean; spd: number; air?: number }
/** Mid-air jerk tally per weapon type - the C6 verdict histogram: any
 *  count on a bouncing (wireDriven) weapon is interpolation failing;
 *  counts on non-bouncing weapons are the old self-integration path. */
export const airJerksByWt = new Map<number, number>();
export const simJerksByWt = new Map<number, number>();
export const jerkEvents: JerkEvent[] = [];
function noteJerk(e: JerkEvent): void {
  jerkEvents.push(e);
  if (jerkEvents.length > 120) {jerkEvents.shift();}
}

export const JERK_DEG = 15;
const JERK_MIN_SPD = 5; // m/s - below this direction noise is meaningless
// Above the deliberate 10m muzzle-splice cap, so the census names real
// corrections instead of counting every intended birth blend as a defect.
const BIG_OFF_M = 15;


/** Pure direction-flip measure shared by the render and sim lanes:
 *  consecutive velocity estimates, degrees of bend, jerk verdict. The
 *  lanes differ only in what they count - the geometry is one function. */
function flipDeg(px1: number, py1: number, pz1: number, x2: number, y2: number, z2: number): { deg: number; spd: number } {
  const n1 = Math.hypot(px1, py1, pz1);
  const n2 = Math.hypot(x2, y2, z2);
  if (n1 <= JERK_MIN_SPD || n2 <= JERK_MIN_SPD) {return { deg: 0, spd: n2 };}
  const cos = (px1 * x2 + py1 * y2 + pz1 * z2) / (n1 * n2);
  return { deg: Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI, spd: n2 };
}

/** Per-shell jerk sampler state - one instance per Projectile. */
export class ShellJerkProbe {
  private px = 0; private py = 0; private pz = 0;
  private vx = 0; private vy = 0; private vz = 0;
  private posPrimed = false;
  private primed = false;
  private rdx = 0; private rdy = 0; private rdz = 0;
  private bigOffSeen = false;
  private reseatAge = -99;

  /** Authority corrections jump the logical shell by design - kfDev
   *  already measures their magnitude, so the direction-flip census
   *  skips only the immediate post-reseat velocity pair. */
  noteAuthorityReseat(age: number): void { this.reseatAge = age; }

  /** Frame sample - call only while the shell is live (not exploded):
   *  death transitions are legitimate discontinuities, not jerks. */
  private lastBounceAge = -99;
  private postBounceState(age: number, bouncesTaken: number): boolean {
    if (bouncesTaken !== (this as {lb?: number}).lb) {(this as {lb?: number}).lb = bouncesTaken; if (bouncesTaken > 0) {this.lastBounceAge = age;}}
    return age - this.lastBounceAge < 0.25;
  }

  private noteFrame(dt: number, own: boolean): void {
    if (dt > 0.1) {shellObs.dtBig += 1;} else if (dt > 0.03) {shellObs.dtMid += 1;} else {shellObs.dtSmall += 1;}
    shellObs.frames += 1;
    if (own) {shellObs.framesOwn += 1;}
  }

  private sampleRenderVelocity(rx: number, ry: number, rz: number, dt: number): boolean {
    const hadPos = this.posPrimed;
    const dx = hadPos ? (rx - this.px) / dt : 0, dy = hadPos ? (ry - this.py) / dt : 0, dz = hadPos ? (rz - this.pz) / dt : 0;
    this.px = rx; this.py = ry; this.pz = rz;
    if (!hadPos) {this.posPrimed = true; return false;}
    if (!this.primed) {this.primed = true; this.vx = dx; this.vy = dy; this.vz = dz; return false;}
    this.rdx = dx; this.rdy = dy; this.rdz = dz;
    return true;
  }

  sample(f: { rx: number; ry: number; rz: number; dt: number; wt: number; offLen: number; own: boolean; bouncy: boolean; age: number; clearance?: number; bouncesTaken?: number; sx?: number; sy?: number; sz?: number }): void {
    const { rx, ry, rz, dt, wt, offLen, own, bouncy, age } = f;
    const clearance = f.clearance ?? 99;
    const postBounce = this.postBounceState(age, f.bouncesTaken ?? 0);
    const postReseat = age - this.reseatAge < 0.08;
    if (f.sx !== undefined && dt > 0.001) {this.sampleSim(f, clearance, postBounce || postReseat);}
    this.countOffsets(offLen, own);
    if (dt <= 0.001) {return;}
    this.noteFrame(dt, own);
    if (!this.sampleRenderVelocity(rx, ry, rz, dt)) {return;}
    const flip = flipDeg(this.vx, this.vy, this.vz, this.rdx, this.rdy, this.rdz);
    if (flip.deg > JERK_DEG && dt <= 0.1 && !postBounce && !postReseat) {this.countJerk({ deg: flip.deg, age, wt, own, spd: flip.spd, clearance, bouncy, dt });}
    this.vx = this.rdx; this.vy = this.rdy; this.vz = this.rdz;
  }

  /** Sim-space parallel sampler - same direction-flip measure on the
   *  logical shell position, which never carries splice/render offsets. */
  private spx = 0; private spy = 0; private spz = 0;
  private svx = 0; private svy = 0; private svz = 0;
  private simPosPrimed = false;
  private simPrimed = false;
  private sampleSim(f: { sx?: number; sy?: number; sz?: number; dt: number; wt: number }, clearance: number, postBounce: boolean): void {
    const sx = f.sx ?? 0, sy = f.sy ?? 0, sz = f.sz ?? 0;
    const hadPos = this.simPosPrimed;
    const dx = hadPos ? (sx - this.spx) / f.dt : 0, dy = hadPos ? (sy - this.spy) / f.dt : 0, dz = hadPos ? (sz - this.spz) / f.dt : 0;
    this.spx = sx; this.spy = sy; this.spz = sz;
    if (!hadPos) {this.simPosPrimed = true; return;}
    if (!this.simPrimed) {this.simPrimed = true; this.svx = dx; this.svy = dy; this.svz = dz; return;}
    const flip = flipDeg(this.svx, this.svy, this.svz, dx, dy, dz);
    if (flip.deg > JERK_DEG && f.dt <= 0.1 && !postBounce) {
      shellObs.jerksSim += 1;
      simJerksByWt.set(f.wt, (simJerksByWt.get(f.wt) ?? 0) + 1);
      if (clearance > 2) {shellObs.jerksSimAir += 1;}
    }
    this.svx = dx; this.svy = dy; this.svz = dz;
  }

  private countOffsets(offLen: number, own: boolean): void {
    if (offLen > shellObs.offPeak) {shellObs.offPeak = Math.round(offLen * 100) / 100;}
    if (own && offLen > shellObs.offPeakOwn) {shellObs.offPeakOwn = Math.round(offLen * 100) / 100;}
    if (offLen > BIG_OFF_M && !this.bigOffSeen) {this.bigOffSeen = true; shellObs.bigOffShells += 1; if (own) {shellObs.bigOffOwn += 1;}}
  }

  private countJerk(j: { deg: number; age: number; wt: number; own: boolean; spd: number; clearance: number; bouncy: boolean; dt: number }): void {
    const { deg, age, wt, own, spd, clearance, bouncy, dt } = j;
    const air = clearance > 2 ? 1 : 0;
    noteJerk({ deg: Math.round(deg), age: Math.round(age * 100) / 100, wt, own, spd: Math.round(spd), air });
    if (air && !own) {airJerksByWt.set(wt, (airJerksByWt.get(wt) ?? 0) + 1);}
    shellObs.jerks += 1;
    if (dt > 0.1) {shellObs.jerksDtBig += 1;}
    if (own) {shellObs.jerksOwn += 1;} else {shellObs.jerksWire += 1;}
    // Mid-air split: a direction flip within 2m of terrain is a
    // legitimate bounce (physics, correct, expected by the eye);
    // mid-air flips are the true jerk measure - nothing physical
    // reverses a shell in free flight.
    if (clearance > 2) {shellObs.jerksAir = (shellObs.jerksAir ?? 0) + 1; if (!own) {shellObs.jerksAirWire = (shellObs.jerksAirWire ?? 0) + 1;}}
    if (!bouncy) {shellObs.jerksFlat += 1; if (own) {shellObs.jerksFlatOwn += 1;}}
    if (deg > shellObs.worstJerkDeg) {shellObs.worstJerkDeg = Math.round(deg); shellObs.worstJerkWt = wt;}
  }
}

function kfDevLine(): string {
  if (kfDevStats.n === 0) {return '';}
  const avg = (n: number, sum: number): string => (n > 0 ? (sum / n).toFixed(2) : '-');
  return ` kfDev avg${(kfDevStats.sum / kfDevStats.n).toFixed(2)}m max${kfDevStats.max} >1m=${kfDevStats.over1} >3m=${kfDevStats.over3}/n${kfDevStats.n} bias${(birthLeadBias.seconds * 1000).toFixed(0)}ms e${avg(kfDevStats.earlyN, kfDevStats.earlySum)}/m${avg(kfDevStats.midN, kfDevStats.midSum)}/l${avg(kfDevStats.lateN, kfDevStats.lateSum)}`;
}

export function shellObsLines(): string[] {
  const kfLine = kfDevLine();
  // Age decomposition of recent jerks: bind frames cluster at echo age
  // (~0.3s at real RTT); free-flight jerks scatter across the arc.
  const ages = jerkEvents.filter((e) => e.own).map((e) => e.age).toSorted((a, b) => a - b);
  const ageLine = ages.length > 0 ? ` ownAges=${ages.slice(0, 12).join(',')}` : '';
  const wireByWt = new Map<number, number[]>();
  for (const e of jerkEvents) {
    if (e.own || !e.air) {continue;}
    const arr = wireByWt.get(e.wt) ?? [];
    if (arr.length < 10) {arr.push(e.age); wireByWt.set(e.wt, arr);}
  }
  const wtAgeLine = [...wireByWt.entries()].slice(0, 3).map(([w, arr]) => `w${w}@${arr.toSorted((a, b) => a - b).slice(0, 6).join('/')}`).join(' ');
  const rate = shellObs.frames > 0 ? (shellObs.jerks / shellObs.frames * 1000).toFixed(2) : '-';
  const airWt = [...airJerksByWt.entries()].toSorted((a, b) => b[1] - a[1]).slice(0, 6).map(([w, c]) => `w${w}:${c}`).join(' ');
  // Two lines: the observer capture truncates long warn lines and the interp
  // census (the wall-riding measure) was silently dying past the cut.
  return [
    `  shellobs: jerks=${shellObs.jerks}(own${shellObs.jerksOwn}/wire${shellObs.jerksWire}) sim=${shellObs.jerksSim}(air${shellObs.jerksSimAir}) air=${shellObs.jerksAir ?? 0}(wire${shellObs.jerksAirWire ?? 0}) flat=${shellObs.jerksFlat}(own${shellObs.jerksFlatOwn}) worst=${shellObs.worstJerkDeg}deg(wt${shellObs.worstJerkWt}) rate=${rate}/kf watchdogKills=${shellObs.watchdogKills} offPeak=${shellObs.offPeak}m(own${shellObs.offPeakOwn}) bigOffShells=${shellObs.bigOffShells}(own${shellObs.bigOffOwn}) airWt=${airWt} bnc=${[...((shellObs.bouncesByWt ?? new Map()) as Map<number, number>).entries()].toSorted((a, b) => b[1] - a[1]).slice(0, 4).map(([w, c]) => `w${w}:${c}`).join(' ')}/${shellObs.bounces ?? 0} dtB/M/S=${shellObs.dtBig}/${shellObs.dtMid}/${shellObs.dtSmall} jerksDtBig=${shellObs.jerksDtBig}${kfLine}${ageLine} ${wtAgeLine}`,
    `  shellobs2: interp=${shellObs.interpShells}step${shellObs.interpStepPeak}ratio${shellObs.interpRatioPeak} offs=b${renderOffsetObs.counts.birth}/${renderOffsetObs.peaks.birth}m e${renderOffsetObs.counts.echo}/${renderOffsetObs.peaks.echo}m k${renderOffsetObs.counts.keyframe}/${renderOffsetObs.peaks.keyframe}m d${renderOffsetObs.counts.death}/${renderOffsetObs.peaks.death}m dh${renderOffsetObs.counts.deathHit}/${renderOffsetObs.peaks.deathHit}m steps=${shellObs.interpSteps.slice(-6).join(' | ')}`,
  ];
}

/** Probe-readable jerk census - same registerDiag lane as the ribbon
 *  section, so __trailDump carries shell visual-stability metrics for
 *  headless measurement instead of depending on human Ctrl+Q pastes. */
registerDiag('shells', () => ({
  jerks: shellObs.jerks, jerksOwn: shellObs.jerksOwn, jerksWire: shellObs.jerksWire,
  jerksAir: shellObs.jerksAir, jerksAirWire: shellObs.jerksAirWire,
  jerksSim: shellObs.jerksSim, jerksSimAir: shellObs.jerksSimAir,
  simByWt: [...simJerksByWt.entries()].toSorted((a, b) => b[1] - a[1]).slice(0, 8).map(([w, n]) => `w${w}:${n}`).join(' '),
  frames: shellObs.frames, worstJerkDeg: shellObs.worstJerkDeg, worstJerkWt: shellObs.worstJerkWt,
  offPeak: shellObs.offPeak, bigOffShells: shellObs.bigOffShells,
  offPeaks: renderOffsetObs.peaks, offCounts: renderOffsetObs.counts,
  watchdogKills: shellObs.watchdogKills,
  kf: { n: kfDevStats.n, avg: kfDevStats.n > 0 ? Math.round(kfDevStats.sum / kfDevStats.n * 100) / 100 : 0, over1: kfDevStats.over1, over3: kfDevStats.over3, max: kfDevStats.max,
    early: kfDevStats.earlyN > 0 ? Math.round(kfDevStats.earlySum / kfDevStats.earlyN * 100) / 100 : 0,
    mid: kfDevStats.midN > 0 ? Math.round(kfDevStats.midSum / kfDevStats.midN * 100) / 100 : 0,
    late: kfDevStats.lateN > 0 ? Math.round(kfDevStats.lateSum / kfDevStats.lateN * 100) / 100 : 0,
    earlyN: kfDevStats.earlyN, midN: kfDevStats.midN, lateN: kfDevStats.lateN,
    earlyAlong: kfDevStats.earlyN > 0 ? Math.round(kfDevStats.earlyAlongSum / kfDevStats.earlyN * 100) / 100 : 0,
    alongDist: earlyAlongSigned.slice(-80).join(','),
    alongDistWt: earlyAlongWt.slice(-80).join(','),
    alongDistDt: earlyAlongDt.slice(-80).join(','),
    earlyLat: kfDevStats.earlyN > 0 ? Math.round(kfDevStats.earlyLatSum / kfDevStats.earlyN * 100) / 100 : 0 },
  birthLeadMs: Math.round(birthLeadBias.seconds * 1000),
  echoTransitMs: Math.round(echoTransit.seconds * 1000), echoN: echoTransit.n,
  kfLagMs: Math.round(kfLag.baseSec * 1000), kfStaleDrops: kfLag.staleDrops,
  kfEvents: kfEvents.slice(-20), kfWorst: kfWorst.slice(0, 5),
  airByWt: [...airJerksByWt.entries()].toSorted((a, b) => b[1] - a[1]).slice(0, 8).map(([w, n]) => `w${w}:${n}`).join(' '),
  jerkAges: jerkEvents.filter((e) => !e.own).slice(-60).map((e) => Math.round(e.age * 10) / 10),
}));
