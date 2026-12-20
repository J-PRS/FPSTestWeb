import type { AimGhostReport, Vec3, PlayerState } from './types.ts';
import { getWeaponStats , PROJVAR_TIPPED } from '../../shared/weapons.ts';
import { perkMods } from '../../shared/perks.ts';
import { shellDamage } from './serverAttacks.ts';
import { classCapsule } from '../../shared/botClasses.ts';
import { hitRadiusAt, wakeScaleAt } from '../../shared/combat.ts';
import { segFieldHit, segPointT, segCapsuleDist, bounceOffField } from '../../shared/projSim.ts';
import { hmHeight, type Heightfield } from '../../shared/heightfield.ts';
import { segSolidHit } from '../../shared/solidWorld.ts';
import type { RoomProjectiles, LiveProj } from './RoomProjectiles.ts';
import { rewindPos, shooterTransitMs } from './claimLedger.ts';
import { wallNow } from './wallClock.ts';
import { aimGhostFresh } from './aimGhostPolicy.ts';
import { dhypot3 } from '../../shared/dmath.ts';
import { renderLagOf, renderLagOfTarget, renderLagBoundOf, paintVictimBackMs, REWIND_MS } from './rewind.ts';
import { GRAVITY } from '../../shared/movement.ts';
import { logger } from './logger.ts';
import { CONFIG } from './config.ts';

export interface ContactEpoch {
  /** Victim-rewind depth during spawn fast-forward. */
  ffExtraBackMs?: number;
  /** Logical time from the fast-forward endpoint to the terminal record. */
  terminalBaseBackMs?: number;
}

type ContactEpochNormalized = { ffExtraBackMs: number; terminalBaseBackMs: number };

type ContactHost = RoomProjectiles;

/** Shell owner as the sweeps need it: ping for transit, isBot for
 *  rewind-free reads, clientStats/aimGhosts for the drawn-ghost lane. */
type OwnerInfo = { ping: number; isBot?: boolean; clientStats?: { renderLagMs?: number; renderLag?: Record<string, number>; at?: number }; aimGhosts?: Map<string, AimGhostReport>; aimGhostShots?: Map<string, AimGhostReport> } | null | undefined;

function ghostReportFor(owner: OwnerInfo, victimId: string, shot?: string): AimGhostReport | undefined {
  const exact = shot === undefined ? undefined : owner?.aimGhostShots?.get(`${victimId}|${shot}`);
  const latest = owner?.aimGhosts?.get(victimId);
  return exact ?? (latest !== undefined && (latest.shot === undefined || latest.shot === shot) ? latest : undefined);
}

/** One body-sweep invocation - the per-candidate test rides the bag so
 *  neither the sweep nor the candidate bodyTest pays a param pile. */
interface Sweep {
  r: ContactHost;
  proj: LiveProj;
  stats: ReturnType<typeof getWeaponStats>;
  from: Vec3;
  reach: number;
  dt: number;
  owner: OwnerInfo;
  /** Extra victim-rewind depth during spawn fast-forward: the shell at a
   *  substep sits that many ms in the past, so victim positions must be
   *  rewound deeper by the same amount or point-blank victims are tested
   *  at the wrong epoch (the FF'd-past-the-victim refusal class). */
  ffExtraBackMs?: number;
  /** Logical time from the fast-forward endpoint to the terminal record:
   *  birth-FF ends at tick start, so exact hit epochs are one measured
   *  tick further back than the FF remainder alone. Normal in-tick steps
   *  leave this zero because their endpoint is already the record epoch. */
  epochBaseBackMs?: number;
  /** Terminal world contact inside this swept step; body contacts later
   *  than this fraction are unreachable because the shell already died. */
  tMax?: number;
}

type WorldScan = {
  terrainHit: Vec3 | null;
  terrainT?: number;
  terrainScanned: boolean;
  hardHit: { x: number; y: number; z: number; t: number } | null;
  shieldT: number | null;
  worldT?: number;
};

type WorldContactCtx = {
  r: ContactHost;
  proj: LiveProj;
  stats: ReturnType<typeof getWeaponStats>;
  from: Vec3;
  dt: number;
  epoch: ContactEpochNormalized;
  scan: WorldScan;
};

type SolidHit = NonNullable<ReturnType<typeof segSolidHit>>;

function terrainScan(r: ContactHost, proj: LiveProj, from: Vec3): { hit: Vec3 | null; t?: number; scanned: boolean } {
  if (!r.field || proj.p.age < proj.terrainAt) {return { hit: null, scanned: false };}
  const hit = segFieldHit(from, proj.p.pos, r.field);
  return { hit, scanned: true, ...(hit ? { t: segPointT(from, proj.p.pos, hit) } : {}) };
}

function hardScan(r: ContactHost, proj: LiveProj, from: Vec3): SolidHit | null {
  const to = proj.p.pos;
  // Gate on the index, not the box count: interior boxes retire when
  //  the triangle bake exists, and an empty box array must not skip the
  //  triangle sweep with them.
  const sh = r.solidIndex ? segSolidHit(from, to, r.solids, r.solidIndex, proj.ownerTeam) : null;
  const dyn = r.room.deployables?.hullCols;
  const dh = dyn?.length ? segSolidHit(from, to, dyn, undefined, proj.ownerTeam) : null;
  return dh && (!sh || dh.t < sh.t) ? dh : sh;
}

function earliestT(ts: (number | undefined)[]): number | undefined {
  let best: number | undefined;
  for (const t of ts) {
    if (t !== undefined && (best === undefined || t < best)) {best = t;}
  }
  return best;
}

function scanWorld(r: ContactHost, proj: LiveProj, from: Vec3): WorldScan {
  const terrain = terrainScan(r, proj, from);
  const hardHit = hardScan(r, proj, from);
  const shieldT = r.room.deployables?.shieldBlock(from, proj.p.pos, proj.ownerId) ?? null;
  const worldT = earliestT([terrain.t, hardHit?.t, shieldT ?? undefined]);
  return { terrainHit: terrain.hit, terrainT: terrain.t, terrainScanned: terrain.scanned, hardHit, shieldT, worldT };
}

/** Rewind a body to where it sat on the shell-owner's screen: ghost =
 *  sim(t - shooterTransit - renderDelay + vel·lead), and rewind history
 *  rides the target's uplink - so back = shooterTransit + renderDelay
 *  - targetTransit (one-way hops; a full-RTT term lands ~RTT/2 behind
 *  the ghost). Creature sims keep no history - their sweeps take the
 *  shooter-side window as a backMs velocity extrapolation. */
function ghostBack(r: ContactHost, owner: { ping: number; isBot?: boolean; clientStats?: { renderLagMs?: number; renderLag?: Record<string, number>; at?: number } } | null | undefined, ownerId: string, targetId: string, birthLagMs?: number): number {
  // Bots read live positions - no render pipeline, no ghost to chase.
  if (owner?.isBot) {return 0;}
  const targetTransit = r.room.moveSim?.transitOf?.(targetId) ?? 0;
  // Full rewind to the shooter's reported view epoch - the client now
  // reports its ACTUAL sample staleness (viewLag, extrapolation-aware),
  // so this is the literal rendered ghost: hit what you see, hit. The
  // claim is bounded by the path the server actually measures.
  const bound = renderLagBoundOf(r.room.moveSim?.transitOf?.bind(r.room.moveSim), r.room.moveSim?.transitVarOf?.bind(r.room.moveSim), ownerId);
  // The shell's own birth window when it exists: per-claim uplink beats
  // the smoothed EMA - jitter otherwise lands the ghost off-epoch by the
  // same variance the shell birth already absorbed exactly.
  const shooterUp = birthLagMs ?? shooterTransitMs(r.room.moveSim?.transitOf?.bind(r.room.moveSim), ownerId, owner?.ping ?? 0);
  return Math.max(0, shooterUp + renderLagOfTarget(owner, targetId, bound) - targetTransit);
}

/** Clock-independent paint age: paintAt and fireAt share the shooter's
 *  server-clock estimate, so their difference cancels clock offset error.
 *  Absolute wallNow comparisons cannot do that and future-wrap the u32 tail
 *  whenever the residual error exceeds the paint's age. */
function exactPaintAgeS(proj: LiveProj, paintAt: number | undefined): number | undefined {
  if (paintAt === undefined || proj.fireAtMs === undefined) {return undefined;}
  const age = (paintAt - proj.fireAtMs) / 1000;
  // The claim's physical shell age is bounded by the shell's fuse, not by
  // the server reconstruction age. Under an uplink blackhole the server
  // admits the shell late and caps fast-forward independently, so p.age
  // can be much younger than the client-painted shell that produced the
  // evidence. Victim anchoring still needs the physical age.
  if (!Number.isFinite(age) || age < -0.05 || age > proj.ttl + 0.05) {return undefined;}
  return Math.max(0, age);
}

/** Victim rewind depth for exact paint evidence. The physical victim epoch
 *  is reconstructed-fire-wall-time + clock-independent paint age - the
 *  victim's own render staleness. This avoids using the client stamp as an
 *  absolute server time while still naming the exact epoch pair. */
function exactVictimBackMs(proj: LiveProj, paintAt: number | undefined, viewLagMs: number | undefined): number | undefined {
  const ageS = exactPaintAgeS(proj, paintAt);
  if (ageS === undefined || proj.fireWallAtMs === undefined) {return undefined;}
  const lag = viewLagMs === undefined || !Number.isFinite(viewLagMs) ? 0 : Math.max(0, Math.min(1200, viewLagMs));
  const back = wallNow() - (proj.fireWallAtMs + ageS * 1000 - lag);
  if (back < -100 || back > REWIND_MS + 250) {return undefined;}
  return Math.max(0, back);
}

/** The body sweep tests distance to the capsule's axis MIDPOINT, so the
 *  reach must cover the cylinder half-height or a heavy's helmet/knees
 *  slip past a legal body shot. */
function capsuleCenter(t: { position: Vec3; armorClass: string }): Vec3 {
  const cap = classCapsule(t.armorClass);
  return { x: t.position.x, y: t.position.y + cap.centerOff, z: t.position.z };
}
function capsuleReach(t: { armorClass: string }, reach: number): number {
  const cap = classCapsule(t.armorClass);
  return reach + cap.half + cap.radius;
}

type BodyCapsule = ReturnType<typeof classCapsule>;
function pointCapsuleAxisDist(p: Vec3, c: Vec3, cap: BodyCapsule): number {
  const dxz = Math.hypot(p.x - c.x, p.z - c.z);
  const dy = Math.max(0, Math.abs(p.y - c.y) - cap.half);
  return Math.hypot(dxz, dy);
}

/** First shell/capsule contact fraction along one integration segment.
 *  The hit verdict is a swept min-distance test; without recovering `t`
 *  the gone edge and blast center are stamped at end-of-step, meters past
 *  the body on fast shells. Victim center interpolates across the same
 *  fraction so a moving target is tested at the same instant as the shell. */
function lerp3(a: Vec3, b: Vec3, t: number): Vec3 {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t };
}

function sweptDistAt(from: Vec3, to: Vec3, c0: Vec3, c1: Vec3, cap: BodyCapsule, t: number): number {
  return pointCapsuleAxisDist(lerp3(from, to, t), lerp3(c0, c1, t), cap);
}

/** Continuous minimum distance between a swept shell point and a victim
 *  capsule whose center also moves linearly across the same step. Testing
 *  only the victim's endpoint capsules both misses mid-step crossings and
 *  pays positions the victim had not reached yet. */
export function sweptCapsuleMinDist(from: Vec3, to: Vec3, c0: Vec3, c1: Vec3, cap: BodyCapsule, radiusAt: (t: number) => number = () => 0): { d: number; t: number; gap: number } {
  const score = (t: number): number => sweptDistAt(from, to, c0, c1, cap, t) - radiusAt(t);
  const N = 16;
  let bestT = 0;
  let bestScore = score(0);
  for (let i = 1; i <= N; i += 1) {
    const t = i / N;
    const s = score(t);
    if (s < bestScore) {bestScore = s; bestT = t;}
  }
  let lo = Math.max(0, bestT - 1 / N);
  let hi = Math.min(1, bestT + 1 / N);
  for (let i = 0; i < 24; i += 1) {
    const m1 = lo + (hi - lo) / 3;
    const m2 = hi - (hi - lo) / 3;
    if (score(m1) < score(m2)) {hi = m2;}
    else {lo = m1;}
  }
  const t = (lo + hi) / 2;
  const d = sweptDistAt(from, to, c0, c1, cap, t);
  return { d, t, gap: d - radiusAt(t) };
}

export function sweptBodyContactT(from: Vec3, to: Vec3, c0: Vec3, c1: Vec3, cap: BodyCapsule, radius: number | ((t: number) => number)): number | undefined {
  const radiusAt = typeof radius === 'number' ? (): number => radius : radius;
  const inside = (t: number): boolean => sweptDistAt(from, to, c0, c1, cap, t) <= radiusAt(t);
  if (inside(0)) {return 0;}
  const min = sweptCapsuleMinDist(from, to, c0, c1, cap, radiusAt);
  if (!Number.isFinite(min.gap) || min.gap > 0) {return undefined;}
  // The closest approach is inside the capsule, so the first entry lies
  // on [0, min.t]. Bisect there rather than trusting a fixed substep grid:
  // fast shells can cross a player capsule in under 3ms.
  let lo = 0;
  let hi = min.t;
  for (let n = 0; n < 24; n += 1) {
    const mid = (lo + hi) / 2;
    if (inside(mid)) {hi = mid;} else {lo = mid;}
  }
  return hi;
}

function noteSweptContact(proj: LiveProj, fraction: number, dt: number, ffExtraBackMs = 0, epochBaseBackMs = 0): void {
  proj.contactAge = proj.p.age - dt * (1 - fraction);
  proj.contactT = fraction;
  // Fraction alone cannot name the hit epoch: tick dt is measured rather
  //  than nominal 50ms, and birth fast-forward substeps sit further behind
  //  the tick end by their remaining lag window.
  proj.contactBackMs = epochBaseBackMs + ffExtraBackMs + dt * 1000 * (1 - fraction);
}

/** Creature sweep - server shells connect with the swarm the same way a
 *  client's creatureHit claim does: earliest ball contact along the leg. */
/** Creature sims run server-side - no uplink in their history and no
 *  broadcast lead, so their ghost sits exactly shooterTransit +
 *  renderDelay back. Bots shoot server-side: no rewind at all. */
function creatureBackMs(r: ContactHost, proj: LiveProj, owner: { ping: number; isBot?: boolean; clientStats?: { renderLagMs?: number; renderLag?: Record<string, number>; at?: number } } | null | undefined): number {
  if (owner?.isBot) {return 0;}
  const ms = r.room.moveSim;
  return shooterTransitMs(ms?.transitOf?.bind(ms), proj.ownerId, owner?.ping ?? 0)
    + renderLagOf(owner, renderLagBoundOf(ms?.transitOf?.bind(ms), ms?.transitVarOf?.bind(ms), proj.ownerId));
}

/** Pierce payment: first pass through a creature body pays it and the
 *  shell keeps flying - a paid body can't be re-paid next tick while
 *  the shell still sits inside its reach. */
function piercePayCreature(r: ContactHost, proj: LiveProj, best: { id: number }, bc: { id: number } | null | undefined, cc: { id: number } | null | undefined): void {
  if (proj.pierced?.has(best.id)) {return;}
  (proj.pierced ??= new Set()).add(best.id);
  r.piercePay(proj, undefined, best === bc ? best.id : undefined, best === cc ? best.id : undefined);
}

/** Contact hit test at the sweep point: balls compare against their
 *  live radius, crawlers the flat body+1 envelope. */
function creatureBodyDirect(r: ContactHost, best: { id: number; d: number }, bc: { id: number; d: number } | null | undefined, stats: ReturnType<typeof getWeaponStats>): boolean {
  if (best !== bc) {return best.d <= stats.bodyRadius + 1;}
  const ball = r.room.ballSim?.ballAt(bc!.id);
  return ball !== undefined && ball !== null && bc!.d <= ball.radius + stats.bodyRadius;
}

function creatureSweep(r: ContactHost, proj: LiveProj, stats: ReturnType<typeof getWeaponStats>, from: Vec3, reach: number, owner: { ping: number; isBot?: boolean; clientStats?: { renderLagMs?: number; renderLag?: Record<string, number>; at?: number } } | null | undefined): boolean {
    const {p} = proj;
    // Creature sims run server-side - no uplink in their history and
    // no broadcast lead, so their ghost sits exactly shooterTransit +
    // renderDelay back.
    const backMs = creatureBackMs(r, proj, owner);
    const bc = r.room.ballSim?.sweepHit(from, p.pos, reach, backMs);
    // Species pops contest the same lane - earliest of ball/crawler
    // contact eats the shell, so a crawler body-blocks a shot meant
    // for a ball behind it (and vice versa).
    const cc = r.room.creatureSim?.sweepHit(from, p.pos, reach, backMs);
    const best = bc && (!cc || bc.t <= cc.t) ? bc : cc;
    if (!best) {return false;}
    // Pierce: pay the creature and keep flying - a paid body can't be
    // re-paid next tick while the shell still sits inside its reach.
    if (stats.pierce) {piercePayCreature(r, proj, best, bc, cc); return false;}
    const at: Vec3 = {
      x: from.x + (p.pos.x - from.x) * best.t,
      y: from.y + (p.pos.y - from.y) * best.t,
      z: from.z + (p.pos.z - from.z) * best.t,
    };
    const bodyDirect = creatureBodyDirect(r, best, bc, stats);
    if (stats.stick) { r.attach(proj, at); return true; }
    r.detonate(proj, at, { ballId: best === bc ? best.id : undefined, bodyDirect, crawlerId: best === cc ? best.id : undefined });
    return true;
  }



/** Player sweep - a cheap midpoint-sphere reject (server |vel|·dt bound
 *  plus teleport slack) skips anyone who cannot displace into reach this
 *  tick before the per-candidate segment solve runs. */
function bodySweep(cx: Sweep): boolean {
    const {r, proj, from, reach, dt} = cx;
    const {p} = proj;
    const midX = (from.x + p.pos.x) / 2, midY = (from.y + p.pos.y) / 2, midZ = (from.z + p.pos.z) / 2;
    const halfLen = dhypot3(p.pos.x - from.x, p.pos.y - from.y, p.pos.z - from.z) / 2;
    for (const [pid, target] of r.room.players.getAllPlayers()) {
      if (pid === proj.ownerId || target.isDead) {continue;}
      // Teammates aren't cover: friendly damage is refused anyway, so a
      // body-block just eats the shell for nothing. friendlyFire rooms
      // keep the block (everyone is hittable there).
      if (!CONFIG.friendlyFire && proj.ownerTeam !== undefined && target.team === proj.ownerTeam) {continue;}
      const speed = dhypot3(target.velocity.x, target.velocity.y, target.velocity.z);
      // The reject only needs a bound on backMs - the rewind ceiling - 
      // so ghostBack's transit/renderLag lookups wait for survivors.
      const margin = capsuleReach(target, reach) + halfLen + (speed + 25) * dt + speed * REWIND_MS / 1000;
      const center = capsuleCenter(target);
      const dx = center.x - midX, dy = center.y - midY, dz = center.z - midZ;
      if (dx * dx + dy * dy + dz * dz > margin * margin) {continue;}
      if (bodyTry(cx, pid, target, speed)) {return true;}
    }
    return false;
  }

  /** Drawn-ghost override, shared by every sweep: a fresh aim report
   *  naming this target puts the capsule where the shooter's screen
   *  drew it - lateral DR drift lives at no rewind epoch. Reachability
   *  gate: the drawn spot must sit within drift slack of the rewind
   *  window (or live pos), so a forged claim can't score bodies the
   *  wire never visited. */
  function ghostSpot(r: ContactHost, owner: OwnerInfo, victim: { ownerId: string; pid: string; target: PlayerState; speed: number; birthLagMs?: number; ffExtraBackMs?: number; shot?: string; proj: LiveProj }): { x: number; y: number; z: number; drawn: boolean; direct: boolean; back: number; shot?: string; rep?: { dR: number; dL: number; slack: number } } {
    const { ownerId, pid, target, speed, birthLagMs } = victim;
    const back = ghostBack(r, owner, ownerId, pid, birthLagMs) + (victim.ffExtraBackMs ?? 0);
    const tp = rewindPos(target, back, r.field);
    // Cross-shot inheritance manufactures both phantoms and false paint
    // refuses: shell B must not validate against shell A's painted victim.
    // Exact shot reports win; unlabeled ray picks remain the fallback.
    const g = ghostReportFor(owner, pid, victim.shot);
    if (g !== undefined && aimGhostFresh(g, wallNow())) {
      // Paint-exact validation: a report carrying its paint moment is
      // gated against where the victim was AT THAT INSTANT, not the
      // composite-estimate rewind - the estimate mis-epochs fast movers
      // by its error times their speed and the report dies in the gate,
      // leaving the sweep to test a wrong-epoch capsule (the live-swept
      // half of the fast-target refuse class).
      const exactVtBack = exactVictimBackMs(victim.proj, g.pt, g.viewLagMs);
      const vtBack = exactVtBack ?? paintVictimBackMs(g.pt, g.viewLagMs, back);
      const vt = rewindPos(target, vtBack, r.field);
      const slack = 6 + speed * (back + 250) / 1000;
      const dR = dhypot3(g.x - vt.x, g.y - vt.y, g.z - vt.z);
      const dL = dhypot3(g.x - target.position.x, g.y - target.position.y, g.z - target.position.z);
      if (dR <= slack || dL <= slack) {
        // Epoch-correct the painted anchor: the report froze the victim
        // at paint-time, but the victim kept moving - at ski speed the
        // paint's age alone parks the capsule meters behind truth. The
        // rewind delta from paint-epoch to test-epoch is honest even
        // where absolute rewind positions drift, so the capsule rides
        // what the shooter saw PLUS real victim motion since.
        const mx = tp.x - vt.x, my = tp.y - vt.y, mz = tp.z - vt.z;
        return { x: g.x + mx, y: g.y + my, z: g.z + mz, drawn: true, direct: g.direct === true, back, ...(g.shot === undefined ? {} : { shot: g.shot }), rep: { dR, dL, slack } };
      }
      return { x: tp.x, y: tp.y, z: tp.z, drawn: false, direct: false, back, rep: { dR, dL, slack } };
    }
    return { x: tp.x, y: tp.y, z: tp.z, drawn: false, direct: false, back };
  }

  /** Painted-a-hit forensics: the shooter's aim report was fresh, but
   *  the sweep still refused - rep.dR/dL vs slack says the drawn spot
   *  lost its reachability gate (stale report, drifted ghost) while
   *  pd vs reach says the ARC itself never came near (spawn/epoch
   *  divergence). Throttled per shooter+victim - a bolt hose would
   *  otherwise log every pellet. */
  const refuseAt = new Map<string, number>();
  function bodyRefuse(r: ContactHost, proj: LiveProj, pid: string, pd: number, reach: number, gs: { drawn: boolean; rep?: { dR: number; dL: number; slack: number } }): void {
    if (!gs.rep) {return;}
    const key = `${proj.ownerId}:${pid}`;
    const now = wallNow();
    if ((refuseAt.get(key) ?? 0) > now - 5000) {return;}
    refuseAt.set(key, now);
    r.room.health?.set('shot.bodyRefuse', (r.room.health?.get('shot.bodyRefuse') ?? 0) + 1);
    const b = proj.birth;
    const r1 = (n: number): number => Number(n.toFixed(1));
    logger.warn('body refuse: painted contact rejected', { shooter: proj.ownerId, victim: pid,
      drawn: gs.drawn ? 1 : 0, dR: Number(gs.rep.dR.toFixed(1)), dL: Number(gs.rep.dL.toFixed(1)),
      slack: Number(gs.rep.slack.toFixed(1)), pd: Number(pd.toFixed(1)), reach: Number(reach.toFixed(2)), wt: proj.weaponType,
      shot: proj.pull, age: Number(proj.p.age.toFixed(2)),
      ...(b ? { bo: b.o.map(r1), bv: b.v.map(r1), owv: b.owv.map(r1), lag: Number(b.lag.toFixed(3)) } : {}) });
  }

  /** Severe birth-reconstruction debt: strict contact on the server's
   *  time-shifted shell is not evidence the shooter saw that hit. Exact
   *  painted evidence still pays; strict-only contact passes through and
   *  is counted once per victim instead of becoming phantom damage. */
  function paintedOnlyWithhold(r: ContactHost, proj: LiveProj, pid: string, gs: { drawn: boolean; shot?: string }, wouldPay: boolean): boolean {
    if (!proj.paintedOnly) {return false;}
    if (gs.drawn && gs.shot !== undefined && gs.shot === proj.pull) {return false;}
    if (wouldPay && !(proj.paintWithheld ??= new Set()).has(pid)) {
      proj.paintWithheld.add(pid);
      r.room.health?.set('shot.strictWithheld', (r.room.health?.get('shot.strictWithheld') ?? 0) + 1);
    }
    return true;
  }

  /** One candidate body: rewind/ghost the capsule, test the segment,
   *  pay pierce or detonate. true = shell consumed. */
  function bodyTry(cx: Sweep, pid: string, target: PlayerState, speed: number): boolean {
    const {r, proj, stats, from, reach, owner} = cx;
    const {p} = proj;
    const gs = ghostSpot(r, owner, { ownerId: proj.ownerId, pid, target, speed, birthLagMs: proj.birthLagMs, ffExtraBackMs: cx.ffExtraBackMs ?? 0, shot: proj.pull, proj });
    const {back, drawn: ghostDrawn} = gs;
    const gx = gs.x, gy = gs.y, gz = gs.z;
    const cap = classCapsule(target.armorClass);
    const tp = rewindPos(target, back, r.field);
    const pc = { x: gx, y: gy + cap.centerOff, z: gz };
    let pc0 = pc;
    let pd = segCapsuleDist(from, p.pos, pc.x, pc.y - cap.half, pc.y + cap.half, pc.z);
    if (speed > 1) {
      // Victim-in-motion: a frozen capsule quantizes a skier crossing the
      // arc mid-tick into a multi-meter miss on a genuine connect. Retest
      // at the segment-start epoch, keep the closer distance. The drawn
      // ghost anchors while the rewind supplies the motion delta - drift
      // error is epoch-independent, so the delta stays honest even when
      // the absolute rewind position is not.
      const tp0 = rewindPos(target, back + cx.dt * 1000, r.field);
      const mx = tp0.x - tp.x, my = tp0.y - tp.y, mz = tp0.z - tp.z;
      if (mx * mx + my * my + mz * mz > 0.0001) {
        pc0 = { x: pc.x + mx, y: pc.y + my, z: pc.z + mz };
        // Payment must use the moving capsule at the same instant as the
        // moving shell. Endpoint-only capsules both miss mid-step crossings
        // and manufacture hits against positions the victim reaches later.
        pd = sweptCapsuleMinDist(from, p.pos, pc0, pc, cap).d;
      }
    }
    // Wake is a target-side promise: grounded players only take true
    // body contact - the graze envelope (reach above bodyRadius)
    // scales with the target's feet-above-terrain, full at
    // WAKE_ALT_FULL; a field-less room can't measure alt so it pays
    // the legacy full wake.
    const scale = r.field ? wakeScaleAt(pc.y - cap.half - cap.radius - hmHeight(r.field, tp.x, tp.z)) : 1;
    const treach = stats.bodyRadius + Math.max(0, reach - stats.bodyRadius) * scale;
    // The wake envelope grows with shell age, so a tick-end constant radius
    // pays contacts before that radius existed. Evaluate the same growing
    // envelope at the swept fraction used for victim and shell positions.
    const radiusAt = (t: number): number => {
      const age = p.age - cx.dt * (1 - t);
      const raw = Math.max(stats.bodyRadius, hitRadiusAt(proj.weaponType, age));
      return stats.bodyRadius + Math.max(0, raw - stats.bodyRadius) * scale + cap.radius;
    };
    // Tick-end radius is the upper bound: a pair outside even that
    // envelope cannot contact at any earlier smaller radius, so the
    // first-contact solve only runs for near misses.
    let strictHitT = pd <= treach + cap.radius
      ? sweptBodyContactT(from, p.pos, pc0, pc, cap, radiusAt)
      : undefined;
    if (strictHitT !== undefined && cx.tMax !== undefined && strictHitT > cx.tMax) {strictHitT = undefined;}
    // wt49 live-play census: the hornet victim-stick drought. bodyTry
    // is the only door to attach() - count how close hornet shells ever
    // GET, so a zero attachV reads as 'shells never near victims' (birth
    // divergence) vs 'near but rejected' (envelope/epoch geometry).
    if (proj.weaponType === 49) {
      const h = r.room.health;
      const bump = (k: string): void => { h?.set(k, (h?.get(k) ?? 0) + 1); };
      bump('wt49.try');
      const over = pd - stats.bodyRadius - cap.radius;
      if (over < 1) {bump('wt49.w1');}
      else if (over < 3) {bump('wt49.w3');}
      else if (over < 10) {bump('wt49.w10');}
    }
    // `<=` not `>`: a NaN distance must MISS like the old positive test.
    let lanePay: string | null = null;
    if (strictHitT === undefined) {
      // STRICT-ONLY validation (JP 2026-12-09): strict geometry is the
      // default - but the slack lanes are DISABLED, never deleted (JP:
      // "always turn stuff off, don't delete"). FPS_LANE_PAINTED_CORRIDOR
      // re-enables the +2m report-evidence corridor (pre-strict default;
      // its phantom cost measured 16-22 credits/round), FPS_LANE_ARC_TUBE
      // the whole-flight closure. Legit painted hits survive strict via
      // the paint-timestamped ghostLateTry retro test - epoch honesty
      // instead of radius slack. paintRefuse counts painted reports the
      // strict sweep rejected: the legit-rejection metric.
      if (gs.rep && CONFIG.lanePaintedCorridor && pd <= treach + cap.radius + 2) {
        lanePay = 'shot.payCorridor';
      } else if (gs.rep && CONFIG.laneArcTube) {
        const st = spacetimeMin(proj, target, r.field, 0);
        if (st >= 0 && st <= treach + cap.radius) {lanePay = 'shot.payArcTube';}
      }
      // Absolute-WYSIWYG rescue (JP 2026-12-17: full shooter advantage,
      // victim cover constraint dropped): a shot-EXACT paint report that
      // passed the victim-wire reachability gate is proof the shooter's
      // screen showed this shell connecting - the strict arc test is the
      // worse witness whenever client/server birth reconstruction
      // diverges, and unlike the report-first retro lane this sweep is
      // the shell's last chance (nothing retests a live refusal). The
      // 6m cap the retro lane carries exists only to filter stale-report
      // cross-shell noise - shot-exact binding kills that class by
      // construction, so the rescue here is unconditional. Victim-side
      // containment is unchanged: ghostSpot's drawn gate already proved
      // the painted spot inside wire-supported positions. Shell-distance
      // stays measured (paintRescueLiveOver census + warn) so the cost
      // of the doctrine is visible instead of argued.
      if (!lanePay && gs.drawn && gs.shot !== undefined && gs.shot === proj.pull) {
        lanePay = 'shot.paintRescueLive';
        const over = pd - treach - cap.radius;
        r.room.health?.set('shot.paintRescueLiveOverSum', (r.room.health?.get('shot.paintRescueLiveOverSum') ?? 0) + over);
        r.room.health?.set('shot.paintRescueLiveOverN', (r.room.health?.get('shot.paintRescueLiveOverN') ?? 0) + 1);
        if (over > 3) {
          logger.warn('paint rescue wide', { shooter: proj.ownerId, victim: pid,
            over: Number(over.toFixed(2)), wt: proj.weaponType, age: Number(p.age.toFixed(2)),
            backMs: Number(back.toFixed(1)), vSpd: Number(speed.toFixed(1)) });
        }
      }
    }
    if (paintedOnlyWithhold(r, proj, pid, gs, strictHitT !== undefined || lanePay !== null)) {return false;}
    if (strictHitT === undefined && !lanePay) {
      if (gs.rep) {
        // Legit-rejection census: only near-envelope refusals count. A
        // stale report re-tested by unrelated shells 5-30m wide is report
        // persistence noise, not a rejected hit - the genuine rejection
        // class (painted, shell passed close, still refused) lives within
        // ~2m of the envelope edge: victim render/rewind divergence scale.
        const over = pd - treach - cap.radius;
        if (over < 2) {
          r.room.health?.set('shot.paintRefuse', (r.room.health?.get('shot.paintRefuse') ?? 0) + 1);
          // The honest split: own = the painted shell itself refused
          // (genuine injustice); the un-suffixed counter mixes in report
          // persistence noise from unrelated shells retesting the report.
          if (gs.shot !== undefined && gs.shot === proj.pull) {
            r.room.health?.set('shot.paintRefuseOwn', (r.room.health?.get('shot.paintRefuseOwn') ?? 0) + 1);
          } else if (gs.shot === undefined) {
            r.room.health?.set('shot.paintRefuseUnlabeled', (r.room.health?.get('shot.paintRefuseUnlabeled') ?? 0) + 1);
          } else {
            r.room.health?.set('shot.paintRefuseOtherShot', (r.room.health?.get('shot.paintRefuseOtherShot') ?? 0) + 1);
          }
        }
        if (over < 5) {
          logger.warn('painted hit strict-refused', { shooter: proj.ownerId, victim: pid,
            pd: Number(pd.toFixed(2)), treach: Number(treach.toFixed(2)), capR: Number(cap.radius.toFixed(2)),
            overEnvelope: Number(over.toFixed(2)), wt: proj.weaponType, age: Number(p.age.toFixed(2)),
            // Rewind decomposition: back = the depth the victim ghost was
            // rewound to (ms), vSpd the victim wire speed, drawn whether
            // the ghost is the shooter's painted report - splits epoch
            // error (deep back, fast victim) from ghost-anchor error.
            backMs: Number(back.toFixed(1)), vSpd: Number(speed.toFixed(1)), drawn: ghostDrawn ? 1 : 0,
            // own=1: the refused shell IS the report's painted shell -
            // the genuine rejection. own=0: a later unrelated shell
            // re-tested against a persisting report - noise by design.
            own: gs.shot !== undefined && gs.shot === proj.pull ? 1 : 0 });
        }
      }
      // In-flight noise filter: a victim still ahead of the shell head
      // (closest-approach t at/ beyond the segment end) hasn't been
      // passed yet - the hit verdict belongs to a later tick, so the
      // refuse log would cry wolf on every approach. Only shells that
      // actually swept past the body unpaid are real rejections.
      if (segPointT(from, p.pos, pc) < 1) {
        bodyRefuse(r, proj, pid, pd, treach + cap.radius, gs);
      }
      return false;
    }
    // Pierce: pay the body and keep flying - the skewer only stops
    // for terrain, walls, and domes. The pierced set keeps the same
    // body from re-paying every tick it sits inside the capsule.
    if (stats.pierce) {
      if (proj.pierced?.has(pid)) {return false;}
      (proj.pierced ??= new Set()).add(pid);
      // Lane census rides only non-strict payments here - strict pierce
      // connects were never counted historically and starting now would
      // poison the baseline comparisons, but a rescue must not vanish.
      if (lanePay) {r.room.health?.set(lanePay, (r.room.health?.get(lanePay) ?? 0) + 1);}
      r.piercePay(proj, pid);
      return false;
    }
    // Ghost-forensics: how far behind live truth the credited ghost
    // sat - a large delta is the "hit landed where nobody stood" feel.
    const gd = dhypot3(gx - target.position.x, gy - target.position.y, gz - target.position.z);
    if (gd > 1.5) {logger.info('ghost hit', { shooter: proj.ownerId, victim: pid, deltaM: Number(gd.toFixed(1)), backMs: back, drawn: ghostDrawn ? 1 : 0, wt: proj.weaponType });}
    if (ghostDrawn) {r.room.health?.set('ghostDrawn', (r.room.health?.get('ghostDrawn') ?? 0) + 1);}
    // Wake contact counts as a hit but earns no airtime ramp - the
    // skillshot bonus is body-contact only, like the claim path.
    const hitT = strictHitT ?? sweptBodyContactT(from, p.pos, pc0, pc, cap, treach + cap.radius) ?? 1;
    const at = {
      x: from.x + (p.pos.x - from.x) * hitT,
      y: from.y + (p.pos.y - from.y) * hitT,
      z: from.z + (p.pos.z - from.z) * hitT,
    };
    noteSweptContact(proj, hitT, cx.dt, cx.ffExtraBackMs ?? 0, cx.epochBaseBackMs ?? 0);
    if (stats.stick) { r.attach(proj, at, pid, { x: gx, y: gy, z: gz }); return true; }
    const cap2 = classCapsule(target.armorClass);
    r.room.health?.set(lanePay ?? 'shot.payStrict', (r.room.health?.get(lanePay ?? 'shot.payStrict') ?? 0) + 1);
    r.detonate(proj, at, { directHitId: pid, bodyDirect: directVerdict(r, gs.drawn && gs.direct, pd, cap2.radius + stats.bodyRadius), gd });
    return true;
  }



/** WYSIWYG hit tier: the shooter painted a DIRECT when their own sweep
 *  threaded the capsule on screen (the direct bit rides the ghost
 *  report). The server-flown arc diverges from the rendered one by
 *  birth/jitter reconstruction, so its geometry is the worse witness of
 *  what the shooter saw - a painted direct inside the reachability gate
 *  pays the direct line even when the server's arc threads outside the
 *  inner capsule. Forge cost is unchanged: the shell still had to
 *  genuinely connect with a plausible ghost. */
function directVerdict(r: ContactHost, paintedDirect: boolean, pd: number, inner: number): boolean {
  if (paintedDirect && pd > inner) {
    r.room.health?.set('ghostDirectUpgraded', (r.room.health?.get('ghostDirectUpgraded') ?? 0) + 1);
    return true;
  }
  return pd <= inner;
}

/** The fresh painted-direct flag for one victim - the entry noteGhost
 *  stamped when the swept-hit report landed. */
function paintedDirectAt(r: ContactHost, ownerId: string, victimId: string, shot?: string): boolean {
  const owner = r.room.players.getPlayer(ownerId);
  const g = ghostReportFor(owner, victimId, shot);
  return g?.direct === true && aimGhostFresh(g, wallNow());
}

/** The rewind/live slack gate every drawn-ghost path shares: the painted
 *  spot must sit within drift slack of where the victim actually was
 *  (rewound) or is (live) - a forged spot can only roam inside the same
 *  uncertainty the rewind already tolerates. */
function drawnSpotGate(r: ContactHost, owner: { ping: number; isBot?: boolean; clientStats?: { renderLagMs?: number; renderLag?: Record<string, number>; at?: number } } | null | undefined, ownerId: string, victimId: string, victim: PlayerState, pt: Vec3): boolean {
  const speed = dhypot3(victim.velocity.x, victim.velocity.y, victim.velocity.z);
  const compositeBack = ghostBack(r, owner, ownerId, victimId);
  const meta = pt as { pt?: number; viewLagMs?: number };
  const back = paintVictimBackMs(meta.pt, meta.viewLagMs, compositeBack);
  const tp = rewindPos(victim, back, r.field);
  const slack = 6 + speed * (back + 250) / 1000;
  const dR = dhypot3(pt.x - tp.x, pt.y - tp.y, pt.z - tp.z);
  const dL = dhypot3(pt.x - victim.position.x, pt.y - victim.position.y, pt.z - victim.position.z);
  return dR <= slack || dL <= slack;
}

/** Retroactive tier top-up - the dominant real-ping case the live-shell
 *  retro test can't reach: the shell ALREADY popped as splash before the
 *  painted-direct report landed (report rides a 20Hz frame plus uplink
 *  transit, close/mid shells detonate in less). The blast sweep ledgered
 *  the payment; when a fresh direct-bit report arrives naming the victim,
 *  the entry proves itself once: blast point inside the weapon's direct
 *  envelope of the drawn capsule, victim position inside the same slack
 *  gate as the live path. Pays only the ramp difference over the splash
 *  partial. Forge cost: the blast genuinely happened where the victim
 *  genuinely was splashed - the bit can only upgrade a hit that already
 *  connected as splash, never invent contact. */
type LedgerEntry = { shooterId: string; victimId: string; dmg: number; pos: Vec3; wt?: number; air?: number; at: number; upgraded: boolean; vel?: Vec3; shot?: string };

/** The freshest un-upgraded splash payment this shooter owes this victim,
 *  inside the 400ms report-transit window. Older entries belong to a
 *  blast the report can no longer be describing. */
function latestSplashEntry(ledger: LedgerEntry[], shooterId: string, victimId: string, shot?: string): LedgerEntry | undefined {
  const now = wallNow();
  let best: LedgerEntry | undefined;
  for (const e of ledger) {
    if (e.shooterId !== shooterId || e.victimId !== victimId || e.upgraded || e.wt === undefined) {continue;}
    if (shot !== undefined && e.shot !== shot) {continue;}
    if (now - e.at > 400) {continue;}
    if (best === undefined || e.at > best.at) {best = e;}
  }
  return best;
}

/** Did the shell's terminal flight thread the drawn capsule? The blast
 *  point alone can't say - a shell that threaded and popped 3m beyond
 *  reads the same as one that never came near. Chord the last ~250ms of
 *  flight back along the terminal velocity (same approximation as the
 *  live-shell retro test) and measure the segment against the capsule;
 *  point-test fallback when the blast carries no shell velocity. */
function terminalChordThreads(best: LedgerEntry, pt: Vec3, victim: PlayerState, stats: NonNullable<ReturnType<typeof getWeaponStats>>): boolean {
  const cap = classCapsule(victim.armorClass);
  const cx = pt.x, cy = pt.y + cap.centerOff, cz = pt.z;
  const inner = cap.radius + stats.bodyRadius;
  if (best.vel !== undefined && (best.vel.x !== 0 || best.vel.y !== 0 || best.vel.z !== 0)) {
    const L = Math.min(best.air ?? 0.25, 0.25);
    const g = stats.gravity ? GRAVITY : 0;
    const backPos = { x: best.pos.x - best.vel.x * L, y: best.pos.y - best.vel.y * L + 0.5 * g * L * L, z: best.pos.z - best.vel.z * L };
    return segCapsuleDist(backPos, best.pos, cx, cy - cap.half, cy + cap.half, cz) <= inner;
  }
  const dy = Math.max(0, Math.abs(best.pos.y - cy) - cap.half);
  const dxz = Math.hypot(best.pos.x - cx, best.pos.z - cz);
  return Math.hypot(dxz, dy) - cap.radius <= stats.bodyRadius + 0.75;
}

/** Spacetime probe: min over the shell's flown arc of (arc position vs
 *  victim position AT THE SAME EPOCH), minus the capsule. Positive =
 *  shell and victim never co-located in time even though the timeless
 *  tube connected - the wide-payment loophole measured, not guessed.
 *  age-t is the rewind depth of the arc epoch t (arc time 0 = birth =
 *  age seconds before now). Victim positions past age+0.15s are
 *  unknowable - scan only the flown arc. */
export function spacetimeMin(proj: LiveProj, target: PlayerState, field: Heightfield | null, renderBackMs = 0, warpOut?: { warp: number }): number {
  const b = proj.birth;
  if (!b) {return -1;}
  const stats = getWeaponStats(proj.weaponType);
  const g = stats?.gravity ? 20 : 0;
  const vx = b.v[0] ?? 0, vy = b.v[1] ?? 0, vz = b.v[2] ?? 0;
  const {age} = proj.p;
  let best = Infinity;
  let prevVp: { x: number; y: number; z: number } | null = null;
  for (let t = 0; t <= age; t += 0.01) {
    const x = (b.o[0] ?? 0) + vx * t;
    const y = (b.o[1] ?? 0) + vy * t - 0.5 * g * t * t;
    const z = (b.o[2] ?? 0) + vz * t;
    // The shooter fired at the RENDERED victim, which trails server
    // truth by renderBackMs (uplink + render delay - target uplink, the
    // ghostBack epoch). Honest hits co-locate the shell with the victim
    // at that stale epoch, not the live one - without the correction the
    // probe measures victim speed x render lag (3-15m) on perfect hits.
    const backMs = Math.max(0, (age - t) * 1000 + renderBackMs);
    const vp = rewindPos(target, backMs, field);
    if (warpOut && prevVp) {
      // Warp covariate: a victim teleport inside the scan window smears
      // the rewind across positions the victim never swept through - big
      // st/pd on warp victims is the visual-contact artifact of the snap,
      // not evidence of a false payment.
      const wj = Math.sqrt((vp.x - prevVp.x) ** 2 + (vp.y - prevVp.y) ** 2 + (vp.z - prevVp.z) ** 2);
      // 10ms scan step: continuous motion at 40m/s moves 0.4m - anything
      // past 3m in one step is a discontinuity, not movement.
      if (wj > 3 && wj > warpOut.warp) {warpOut.warp = wj;}
    }
    prevVp = vp;
    const dx = x - vp.x, dy = y - vp.y, dz = z - vp.z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d < best) {best = d;}
  }
  return best;
}

/** Last drawnSpotGate numbers per shot - written on every exact-evidence
 *  attempt, read by the terminal forensic so a conviction carries the
 *  gate arithmetic instead of a bare boolean. Bounded: entries die with
 *  their outcome rows, worst case a few per active paint. */
export const topupGateDetail = new Map<string, { dR: number; dL: number; slack: number; back: number; speed: number; floor?: boolean }>();

export function ghostTopUpTry(r: ContactHost, shooterId: string, victimId: string, victim: PlayerState, pt: Vec3, shot?: string): boolean {
  // Per-gate funnel counters, exact evidence only: a terminal conviction
  // becomes a counter diff instead of a mystery. Unlabeled crosshair
  // frames would multiply the counters into noise at chaingun rates.
  const gate = (name: string): boolean => {
    if (shot !== undefined) {r.room.health?.set(`shot.topupGate.${name}`, (r.room.health?.get(`shot.topupGate.${name}`) ?? 0) + 1);}
    return false;
  };
  if (!paintedDirectAt(r, shooterId, victimId, shot)) {return gate('notDirect');}
  const ledger = r.room.messages?.combat?.payLedger as LedgerEntry[] | undefined;
  if (ledger === undefined) {return gate('noLedger');}
  const owner = r.room.players.getPlayer(shooterId);
  if (shot !== undefined) {
    const meta = pt as { pt?: number; viewLagMs?: number };
    const back = paintVictimBackMs(meta.pt, meta.viewLagMs, ghostBack(r, owner, shooterId, victimId));
    const tp = rewindPos(victim, back, r.field);
    const spd = dhypot3(victim.velocity.x, victim.velocity.y, victim.velocity.z);
    topupGateDetail.set(shot, {
      dR: Math.round(dhypot3(pt.x - tp.x, pt.y - tp.y, pt.z - tp.z) * 10) / 10,
      dL: Math.round(dhypot3(pt.x - victim.position.x, pt.y - victim.position.y, pt.z - victim.position.z) * 10) / 10,
      slack: Math.round((6 + spd * (back + 250) / 1000) * 10) / 10,
      back: Math.round(back), speed: Math.round(spd * 10) / 10,
      ...(tp.floored === true ? { floor: true } : {}),
    });
    if (topupGateDetail.size > 64) {topupGateDetail.delete(topupGateDetail.keys().next().value!);}
  }
  if (!drawnSpotGate(r, owner, shooterId, victimId, victim, pt)) {return gate('drawnSpot');}
  const best = latestSplashEntry(ledger, shooterId, victimId, shot);
  if (best === undefined) {return gate('noSplashEntry');}
  const stats = getWeaponStats(best.wt!);
  if (stats === undefined || stats.speed <= 0 || stats.directDamage <= 0) {return gate('stats');}
  if (!terminalChordThreads(best, pt, victim, stats)) {return gate('chord');}
  if (!payTopUp(r, shooterId, victimId, best, stats, owner)) {return gate('diffZero');}
  return true;
}

/** The upgrade payment itself: ramped direct line minus the splash
 *  already paid, through the normal funnel. Entries upgrade once -
 *  a second report over the same blast is a no-op either way. */
function payTopUp(r: ContactHost, shooterId: string, victimId: string, best: LedgerEntry, stats: NonNullable<ReturnType<typeof getWeaponStats>>, owner: PlayerState | undefined): boolean {
  const sm = perkMods(owner?.perk, owner?.perk2);
  const full = shellDamage(best.wt!, best.air, stats, sm, {});
  const diff = full - best.dmg;
  best.upgraded = true;
  if (diff <= 0.5) {return false;}
  r.room.messages?.combat?.ghostTopUp(shooterId, victimId, diff, best.wt!, best.air, best.shot);
  r.room.health?.set('ghostTopUp', (r.room.health?.get('ghostTopUp') ?? 0) + 1);
  logger.info('ghost top-up', { shooter: shooterId, victim: victimId, diff: Number(diff.toFixed(1)), splash: Number(best.dmg.toFixed(1)), wt: best.wt });
  return true;
}

/** Late drawn-ghost adjudication: a swept-hit report can land AFTER the
 *  shell it describes already swept past (close-range pops beat a ~20Hz
 *  position frame plus uplink transit). When a fresh report arrives, the
 *  reporter's live shells get one retroactive test: did the shell's last
 *  ~250ms of real flight pass within kill reach of the drawn spot? Same
 *  trust model as ghostSpot - the spot must sit within drift slack of
 *  the rewound or live position, and the segment tested is the shell's
 *  own flown path, so a forged spot can only claim hits along a
 *  trajectory the server actually flew. */
export function ghostLateTry(r: ContactHost, proj: LiveProj, victimId: string, victim: PlayerState, pt: Vec3): boolean {
    const {p, stats} = proj;
    // Pierce shells DO get the retro-test: the dart doesn't die at the
    // body, but the victim payment is the same verification problem -
    // excluding them stranded every painted javelin hit on the legacy
    // estimate-based swept test (the wt20 voided class).
    // fuseOnly stays excluded (contact means nothing - the bomb cooks
    // wherever it landed), but stick shells MUST retro-test: contact is
    // their entire damage delivery, and the strict sweep diverges from
    // the painted arc by birth reconstruction, so live victim-sticks
    // almost only ever arrive through this lane. latePay attaches them.
    if (stats.fuseOnly) {return false;}
    // Evidence-only shells mean exactly that: an unlabeled crosshair/ray
    // report is victim presence evidence, not proof THIS shell connected.
    // Letting it pay here would recreate the phantom lane one tick later.
    if (proj.paintedOnly && (pt as { shot?: string }).shot !== proj.pull) {return false;}
    const bodyArm = stats.bodyArmTime ?? stats.armTime;
    if (bodyArm !== undefined && p.age < bodyArm) {return false;}
    const owner = r.room.players.getPlayer(proj.ownerId);
    const speed = dhypot3(victim.velocity.x, victim.velocity.y, victim.velocity.z);
    // Timestamped paint fixes the victim epoch exactly: the victim test
    // position is where the victim was AT THE RENDERED EPOCH THE PAINT
    // SHOWED, not merely when the paint happened. pt supplies the paint
    // instant; viewLagMs supplies how stale the drawn victim was inside
    // that instant. The ghostBack composite is only the fallback.
    const paintAt = (pt as { pt?: number }).pt;
    const exactBack = exactVictimBackMs(proj, paintAt, (pt as { viewLagMs?: number }).viewLagMs);
    if (exactBack !== undefined) {r.room.health?.set('shot.victimEpochExact', (r.room.health?.get('shot.victimEpochExact') ?? 0) + 1);}
    const legacyBack = paintAt === undefined ? -1 : wallNow() - paintAt;
    const paintValid = exactBack !== undefined || (legacyBack >= 0 && legacyBack <= 3500 && legacyBack / 1000 <= p.age + 0.001);
    const back = exactBack ?? paintVictimBackMs(paintValid ? paintAt : undefined, (pt as { viewLagMs?: number }).viewLagMs,
      ghostBack(r, owner, proj.ownerId, victimId, proj.birthLagMs));
    const tp = rewindPos(victim, back, r.field);
    const slack = 6 + speed * (back + 250) / 1000;
    const dR = dhypot3(pt.x - tp.x, pt.y - tp.y, pt.z - tp.z);
    const dL = dhypot3(pt.x - victim.position.x, pt.y - victim.position.y, pt.z - victim.position.z);
    if (dR > slack && dL > slack) {
      r.room.health?.set('shot.lateGateDrop', (r.room.health?.get('shot.lateGateDrop') ?? 0) + 1);
      if ((pt as { shot?: string }).shot !== undefined && (pt as { shot?: string }).shot === proj.pull) {
        // Exact painted evidence is the population that must convert; sums
        // make pasted /metrics rows actionable without one log per stale pellet.
        r.room.health?.set('shot.lateGateExactN', (r.room.health?.get('shot.lateGateExactN') ?? 0) + 1);
        r.room.health?.set('shot.lateGateDrSum', (r.room.health?.get('shot.lateGateDrSum') ?? 0) + dR);
        r.room.health?.set('shot.lateGateDlSum', (r.room.health?.get('shot.lateGateDlSum') ?? 0) + dL);
        r.room.health?.set('shot.lateGateBackSumMs', (r.room.health?.get('shot.lateGateBackSumMs') ?? 0) + back);
        if (exactBack !== undefined) {r.room.health?.set('shot.lateGateExactEpochN', (r.room.health?.get('shot.lateGateExactEpochN') ?? 0) + 1);}
      }
      return false;
    }
    return latePay(r, proj, victimId, victim, { pt, tp, back });
  }

  /** The shell's real flight vs the drawn capsule: chord the last ~250ms
   *  of arc back from the live shell (straight-segment chord error
   *  ~0.9m at 250ms, inside the capsule+reach envelope), detonate at
   *  the closest approach when it threads the body. */
  function latePay(r: ContactHost, proj: LiveProj, victimId: string, victim: PlayerState, spot: { pt: Vec3; tp: Vec3; back: number }): boolean {
    const { pt, tp, back } = spot;
    const {p, stats} = proj;
    const g = stats.gravity ? GRAVITY : 0;
    // Timestamped paint: when the report carries the paint moment in
    // server clock, chord the arc AT THAT AGE - the test becomes
    // time-aligned geometry independent of birth-lag accuracy, resend
    // queueing and clock-bias convergence (the srvAge-collapse family
    // dies here). Fallback: the legacy 250ms back-chord from live pos.
    const paintAt = (pt as { pt?: number }).pt;
    let anchorPos = p.pos, anchorVel = p.vel, L = Math.min(p.age, 0.25);
    if (paintAt !== undefined) {
      // Death-aware epoch: a graveyard corpse froze at its death moment,
      // so the rewind measures from then, not wall-now - otherwise the
      // chord starts mid-air beyond the corpse and the posthumous test
      // the graveyard exists for can never pass.
      const asOf = proj.diedAt ?? wallNow();
      const paintAgeS = exactPaintAgeS(proj, paintAt);
      const sincePaint = paintAgeS === undefined ? (asOf - paintAt) / 1000 : p.age - paintAgeS;
      if (sincePaint >= 0 && sincePaint <= 3.5 && sincePaint <= p.age + 0.001) {
        // Fleet audit: paint-stamped verification actually exercised -
        // the counter that distinguishes pt-driven payments from legacy
        // chord luck in /metrics.
        r.room.health?.set('ghostPaintEpoch', (r.room.health?.get('ghostPaintEpoch') ?? 0) + 1);
        if (paintAgeS !== undefined) {r.room.health?.set('ghostPaintEpochExact', (r.room.health?.get('ghostPaintEpochExact') ?? 0) + 1);}
        // Ballistic rewind the live shell to the paint epoch - gravity
        // is deterministic, so this is exact for unbounced flight and
        // bounded by bounce noise otherwise.
        anchorPos = {
          x: p.pos.x - p.vel.x * sincePaint,
          y: p.pos.y - p.vel.y * sincePaint + 0.5 * g * sincePaint * sincePaint,
          z: p.pos.z - p.vel.z * sincePaint,
        };
        anchorVel = { x: p.vel.x, y: p.vel.y - g * sincePaint, z: p.vel.z };
        // The victim epoch stays paint-exact, but the shell arc is tested
        // over a span covering the birth-aging uncertainty: birthLagMs of
        // fast-forward applied at spawn displaces the whole arc along-track
        // when the transit estimate misses, and a 50ms chord can't see a
        // 70ms-shifted arc even though the hit was legitimate (the fast-shell
        // voided class - javelin/disc at 4-9m along-track). Victim rewind
        // is unaffected - only the shell's own flown path widens.
        L = Math.min(0.25, sincePaint + (proj.birthLagMs ?? 0) / 1000 + 0.05);
      }
    }
    if (L <= 0) {return false;}
    const backPos = { x: anchorPos.x - anchorVel.x * L, y: anchorPos.y - anchorVel.y * L + 0.5 * g * L * L, z: anchorPos.z - anchorVel.z * L };
    // Forward margin: the paint stamp rides the client's serverNow
    // estimate, whose sign of error is unknown - when it lags truth the
    // anchor lands BEFORE the true paint instant and a backward-only
    // chord can never cover the contact (the strict-retro voided class).
    // 60ms forward projection is the same exact ballistic math, no meter
    // slack added - just symmetric coverage of the clock uncertainty.
    const F = 0.06;
    const fwdPos = { x: anchorPos.x + anchorVel.x * F, y: anchorPos.y + anchorVel.y * F - 0.5 * g * F * F, z: anchorPos.z + anchorVel.z * F };
    const cap = classCapsule(victim.armorClass);
    const reach = Math.max(stats.bodyRadius, hitRadiusAt(proj.weaponType, p.age));
    const pc = { x: pt.x, y: pt.y + cap.centerOff, z: pt.z };
    const pd = segCapsuleDist(backPos, fwdPos, pc.x, pc.y - cap.half, pc.y + cap.half, pc.z);
    const scale = r.field ? wakeScaleAt(pc.y - cap.half - cap.radius - hmHeight(r.field, tp.x, tp.z)) : 1;
    const treach = stats.bodyRadius + Math.max(0, reach - stats.bodyRadius) * scale;
    // Paint-evidence tolerance (JP 2026-12-09: "strict but legit hits
    // cant ever be rejected"): genuine paint stamps (pt present) carry
    // independent evidence the contact happened - the measured frame
    // divergence of edge rejections is 0.08-0.55m, so 0.5 covers the
    // class exactly. Zero phantom cost by construction: unpainted
    // validation (the live sweep) stays pure strict - the tolerance
    // only rescues hits the shooter's screen already proved.
    const paintSlack = paintAt === undefined ? 0 : 0.5;
    const over0 = pd - treach - cap.radius - paintSlack;
    if (!(pd <= treach + cap.radius + paintSlack)) {
      // 100% painted conversion (JP 2026-12-09, non-negotiable): a
      // genuine paint stamp is proof the shooter's screen showed the
      // contact - with client/server arcs converging exactly (latAvg
      // 0.0m measured), a real painted hit NEVER leaves the server
      // shell more than ~1m out; the multi-meter population is stale
      // reports re-tested against unrelated shells (artifact, not a
      // hit anyone saw). So: rescue unconditionally inside a generous
      // 6m sanity bound that no genuine paint can exceed; beyond it the
      // test never represented a painted hit and stays unpaid.
      // Absolute-WYSIWYG upgrade (JP 2026-12-17): a shot-EXACT report
      // provably belongs to the shell under test - the stale-report
      // noise the 6m bound filtered is impossible by construction, so
      // the rescue is unconditional and shell arc divergence can no
      // longer refuse a hit the screen painted. Unlabeled legacy
      // reports keep the 6m bound.
      const shotExactRescue = (pt as { shot?: string }).shot !== undefined && (pt as { shot?: string }).shot === proj.pull;
      if (paintAt !== undefined && (shotExactRescue || over0 < 6 - paintSlack)) {
        r.room.health?.set('shot.paintRescue', (r.room.health?.get('shot.paintRescue') ?? 0) + 1);
      } else {
      // Strict retro refusal census: pd-over-envelope distribution tells
      // whether unpainted conversions die by centimeters (epoch jitter)
      // or meters (arc divergence) - the sizing fact for any repair.
      r.room.health?.set('shot.lateGeomDrop', (r.room.health?.get('shot.lateGeomDrop') ?? 0) + 1);
      r.room.health?.set('shot.lateGeomOverSum', (r.room.health?.get('shot.lateGeomOverSum') ?? 0) + (pd - treach - cap.radius));
      // Near-miss retro drops carry the full geometry once - the only
      // window into why a painted hit the client swears happened fails a
      // strict chord at the paint epoch. Named-shell tests only: unnamed
      // cross-shell noise (the 10-40m artifact rows) stays unlogged.
      const over = pd - treach - cap.radius;
      if (over < 3 && (pt as { shot?: string }).shot !== undefined) {
        logger.warn('retro drop near-envelope', { shooter: proj.ownerId, victim: victimId,
          over: Number(over.toFixed(2)), age: Number(p.age.toFixed(2)), L: Number(L.toFixed(2)),
          anchor: { x: Number(anchorPos.x.toFixed(1)), y: Number(anchorPos.y.toFixed(1)), z: Number(anchorPos.z.toFixed(1)) },
          ptPos: { x: Number(pt.x.toFixed(1)), y: Number(pt.y.toFixed(1)), z: Number(pt.z.toFixed(1)) },
          vicLive: { x: Number(victim.position.x.toFixed(1)), y: Number(victim.position.y.toFixed(1)), z: Number(victim.position.z.toFixed(1)) },
          sincePaintMs: paintAt === undefined ? -1 : Math.round((proj.diedAt ?? wallNow()) - paintAt) });
      }
      return false;
      }
    }
    const t = segPointT(backPos, fwdPos, pc);
    const at = { x: backPos.x + (fwdPos.x - backPos.x) * t, y: backPos.y + (fwdPos.y - backPos.y) * t, z: backPos.z + (fwdPos.z - backPos.z) * t };
    const gd = dhypot3(pt.x - victim.position.x, pt.y - victim.position.y, pt.z - victim.position.z);
    if (gd > 1.5) {logger.info('ghost hit', { shooter: proj.ownerId, victim: victimId, deltaM: Number(gd.toFixed(1)), backMs: back, drawn: 1, late: 1, wt: proj.weaponType });}
    r.room.health?.set('ghostDrawn', (r.room.health?.get('ghostDrawn') ?? 0) + 1);
    // Same WYSIWYG tier contract as bodyTry: the report this shell is
    // being retro-tested against carries the shooter's own direct/wake
    // verdict (the aimGhosts entry noteGhost just stamped) - it beats
    // the server chord's diverged geometry inside the slack gate.
    if (stats.pierce) {
      // Pierce verdict: the shell keeps flying - credit through the
      // skewer pipeline with the same de-dup the swept path uses.
      if (proj.pierced?.has(victimId)) {return false;}
      (proj.pierced ??= new Set()).add(victimId);
      r.piercePay(proj, victimId);
      return true;
    }
    // srvlanes never counted this lane (it lives outside bodyTry).
    r.room.health?.set('shot.latePay', (r.room.health?.get('shot.latePay') ?? 0) + 1);
    if (proj.paintWithheld?.has(victimId)) {r.room.health?.set('shot.strictWithheldRescued', (r.room.health?.get('shot.strictWithheldRescued') ?? 0) + 1);}
    // Graveyard corpses already detonated once at their real terminal
    // point. Late proof pays the victim's direct line only; replaying
    // detonate() would apply the corpse's splash to bystanders twice.
    if (proj.diedAt !== undefined) {
      r.corpseDirectPay(proj, victimId, directVerdict(r, paintedDirectAt(r, proj.ownerId, victimId, proj.pull), pd, cap.radius + stats.bodyRadius), gd);
      return true;
    }
    // Stick weapons attach here too - the retro credit is how most live
    // victim contacts arrive (the strict sweep diverges from the painted
    // arc by birth reconstruction), and detonating instead consumed the
    // shell at contact: victim got a stray ~24 blast, nothing ever stuck,
    // and the hornet merge starved for lack of victim-stuck shells.
    if (stats.stick) { r.attach(proj, at, victimId, tp); return true; }
    r.detonate(proj, at, { directHitId: victimId, bodyDirect: directVerdict(r, paintedDirectAt(r, proj.ownerId, victimId, proj.pull), pd, cap.radius + stats.bodyRadius), gd });
    return true;
  }


function bodySweepLive(stats: ReturnType<typeof getWeaponStats>, age: number): boolean {
  const bodyArm = stats?.bodyArmTime ?? stats?.armTime;
  return stats?.fuseOnly !== true && (bodyArm === undefined || age >= bodyArm);
}

/** Give victims the terminal contact they earned before the world lane
 *  consumes the shell. Painted/evidence lanes remain inside bodyTry's
 *  usual validation; this only arbitrates strict-contact ordering. */
function bodyBeforeWorld(cx: WorldContactCtx): boolean {
  const { r, proj, stats, from, dt, epoch, scan } = cx;
  if (scan.worldT === undefined || !bodySweepLive(stats, proj.p.age)) {return false;}
  const reach = Math.max(stats.bodyRadius, hitRadiusAt(proj.weaponType, proj.p.age));
  const owner = r.room.players.getPlayer(proj.ownerId);
  return bodySweep({r, proj, stats, from, reach, dt, owner, ffExtraBackMs: epoch.ffExtraBackMs, epochBaseBackMs: epoch.terminalBaseBackMs, tMax: scan.worldT});
}

function scannedTerrainContact(cx: WorldContactCtx): boolean {
  return cx.scan.terrainScanned && terrainContact(cx, cx.scan.terrainHit);
}

function worldContact(cx: WorldContactCtx): boolean {
  const {scan} = cx;
  const terrainFirst = scan.terrainT !== undefined
    && scan.terrainT <= (scan.hardHit?.t ?? Infinity)
    && scan.terrainT <= (scan.shieldT ?? Infinity);
  if (terrainFirst && scannedTerrainContact(cx)) {return true;}
  // Deployable hulls contest the wall lane: earliest contact wins, so
  // a generator body-blocks a shot meant for the vault wall behind it.
  if (hardContact(cx)) {return true;}
  return !terrainFirst && scannedTerrainContact(cx);
}

export function stepContact(r: ContactHost, proj: LiveProj, stats: ReturnType<typeof getWeaponStats>, from: Vec3, dt: number, epoch: ContactEpoch = {}): boolean {
    const epochN = { ffExtraBackMs: epoch.ffExtraBackMs ?? 0, terminalBaseBackMs: epoch.terminalBaseBackMs ?? 0 };
    const {p} = proj;
    const scan = scanWorld(r, proj, from);
    const worldCx: WorldContactCtx = { r, proj, stats, from, dt, epoch: epochN, scan };
    // First contact wins across lanes; the old terrain-first sequence
    // deleted victims standing in front of dirt behind them.
    if (bodyBeforeWorld(worldCx) || worldContact(worldCx)) {return true;}
    // Fuse-only carriers (MRV, ClusterBomb) BOUNCE off bodies instead of
    // phasing: a thunk keeps cooking and pops wherever it lands. Contact
    // pops would make the timed airburst a strictly-better mortar - so
    // the body reflects the shell, once per body.
    if (stats.fuseOnly) {fuseBounce(r, proj, stats, from); return false;}
    // Arming fuse (T2 mortar): bodies phase through until the shell is
    // armed - terrain, walls, and domes above already stopped it. GL
    // overrides with bodyArmTime=0: its shells bounce off dirt yet pop
    // on a body at any age. Client gates the same sweeps on bodiesLive.
    if (!bodySweepLive(stats, p.age)) {return false;}
    // Player sweep - same legal radius the hit-claim validator allows:
    // the target's class radius (in capsuleReach) + the larger of
    // body/wake radius at this airtime.
    const reach = Math.max(stats.bodyRadius, hitRadiusAt(proj.weaponType, p.age));
    const owner = r.room.players.getPlayer(proj.ownerId);
    return bodySweep({r, proj, stats, from, reach, dt, owner, ffExtraBackMs: epochN.ffExtraBackMs, epochBaseBackMs: epochN.terminalBaseBackMs}) || creatureSweep(r, proj, stats, from, reach, owner);
  }

  function bounceCountExhausted(stats: ReturnType<typeof getWeaponStats>, bounces: number): boolean {
    return stats.maxBounces !== undefined && bounces > stats.maxBounces;
  }

  /** Dirt contact: fuse bombs skip off the surface (bounce/lodge/cook-off
   *  bookkeeping lives here); everything else sticks, plants, or pops. */
  function terrainContact(cx: WorldContactCtx, hit: Vec3 | null): boolean {
    const { r, proj, stats, from, dt, epoch } = cx;
    const {p} = proj;
    if (!hit) {
      // Still flying below the ceiling - sweep every tick from here on.
      proj.terrainAt = 0;
      return false;
    }
    // Fuse bombs (grenade) bounce off dirt - the fuse is the only
    // trigger, so contact reflects the shell and stays live.
    if (stats.terrainBounce && (stats.armTime === undefined || p.age < stats.armTime)) {
      // Same contract the client's canBounce reads: an armed shell
      // pops on dirt - only the pre-arm arc skips off the surface.
      proj.bounces = (proj.bounces ?? 0) + 1;
      if (bounceCountExhausted(stats, proj.bounces)) {
        r.detonate(proj, hit); return true;
      }
      // Lodge: first dirt contact plants the shell via the glue-bomb
      // stuck path - only the clamped fuse ends it now.
      if (stats.lodgeBounce !== undefined && proj.bounces === 1) {
        r.attach(proj, hit);
        proj.ttl = Math.min(proj.ttl, p.age + stats.lodgeBounce);
        return true;
      }
      bounceOffField(p, r.field!, stats.bodyRadius, stats.bounceRestitution, stats.bounceFriction);
      if (stats.firstBounceVelScale !== undefined && proj.bounces === 1) {
        p.vel.x *= stats.firstBounceVelScale;
        p.vel.y *= stats.firstBounceVelScale;
        p.vel.z *= stats.firstBounceVelScale;
      }
      // Dirt contact starts a short cook-off when the weapon says so - 
      // min-clamp keeps the first bounce's deadline on later skips.
      if (stats.fuseAfterBounce !== undefined) {proj.ttl = Math.min(proj.ttl, p.age + stats.fuseAfterBounce);}
      // Keyframe the post-bounce state: replicas reseat here instead of
      // amplifying spawn noise across the rest of the ricochet chain.
      // Age must match the pos/vel instant: the server never rewinds the
      // shell to the contact point (integration continues from post-step
      // p.pos), so post-step p.age is the only consistent stamp. Stamping
      // contactAge here was a mixed-epoch snapshot - contact-time age
      // with end-of-step position - seating every replica up to half a
      // tick (mean ~25ms = 3m at 120m/s, the measured early-along-track
      // first-keyframe deviation) further along the arc than truth.
      // contactAge is correct for GONE edges (the shell dies AT the
      // contact; the death pos IS the contact) but wrong for a shell
      // whose truth continues flying.
      r.bounceKeyframe(proj, p.age);
      proj.terrainAt = 0; // still hugging the ground - keep sweeping
      return false;
    }
    // contactAge: the wire age is post-step p.age; the swept contact
    // is dt*(1-t) older in flight - stamp it or replicas read the
    // contact ~speed*dt further along the arc than it is.
    const terrainT = segPointT(from, p.pos, hit);
    noteSweptContact(proj, terrainT, dt, epoch.ffExtraBackMs, epoch.terminalBaseBackMs);
    if (stats.stick) { r.attach(proj, hit); return true; }
    // Tipped shells never plant: the impact nade on the bodkin is
    // contact-fused - ANY touch is the pop, a whiffed arrow burying
    // itself would smuggle the payload out of the world.
    if (stats.plants && proj.variant !== PROJVAR_TIPPED) { r.plant(proj, hit); return true; }
    r.detonate(proj, hit); return true;
  }

  /** Static solids + deployable hulls + enemy domes: the hard-geometry
   *  lane, earliest contact wins. */
  function hardContact(cx: WorldContactCtx): boolean {
    const { r, proj, stats, epoch, scan } = cx;
    const hit = scan.hardHit;
    if (hit && (scan.shieldT === null || hit.t <= scan.shieldT)) { noteSweptContact(proj, hit.t, cx.dt, epoch.ffExtraBackMs, epoch.terminalBaseBackMs); if (stats.stick) { r.attach(proj, hit); return true; } if (stats.plants && proj.variant !== PROJVAR_TIPPED) { r.plant(proj, hit); return true; } r.detonate(proj, hit); return true; }
    return shieldContact(cx, scan.shieldT);
  }

  /** Shield sweep - an enemy dome eats the shell at the field's edge,
   *  before any body inside can be reached. Walls already won only when
   *  their swept fraction is earlier. */
  function shieldContact(cx: WorldContactCtx, st: number | null): boolean {
    const { r, proj, stats, from, dt, epoch } = cx;
    const {p} = proj;
    if (st === null) {return false;}
    const at = {
      x: from.x + (p.pos.x - from.x) * st,
      y: from.y + (p.pos.y - from.y) * st,
      z: from.z + (p.pos.z - from.z) * st,
    };
    noteSweptContact(proj, st, dt, epoch.ffExtraBackMs, epoch.terminalBaseBackMs);
    if (stats.stick) { r.attach(proj, at); return true; }
    r.detonate(proj, at);
    return true;
  }

  /** Fuse-only carriers (MRV, ClusterBomb) reflect off bodies, once per
   *  body - a thunk keeps cooking and pops wherever it lands. */
  function fuseBounce(r: ContactHost, proj: LiveProj, stats: ReturnType<typeof getWeaponStats>, from: Vec3): void {
    const {p} = proj;
    const e = stats.bounceRestitution ?? 0.5;
    for (const [pid, target] of r.room.players.getAllPlayers()) {
      if (pid === proj.ownerId || target.isDead || proj.bodyBounced?.has(pid)) {continue;}
      const cap = classCapsule(target.armorClass);
      const center = capsuleCenter(target);
      const pc = { x: center.x, y: center.y, z: center.z };
      const pd = segCapsuleDist(from, p.pos, pc.x, pc.y - cap.half, pc.y + cap.half, pc.z);
      if (pd <= cap.radius + stats.bodyRadius + 0.3) {
        const nx = p.pos.x - pc.x, ny = p.pos.y - pc.y, nz = p.pos.z - pc.z;
        const nl = dhypot3(nx, ny, nz) || 1;
        const d = (p.vel.x * nx + p.vel.y * ny + p.vel.z * nz) / nl;
        if (d < 0) {
          p.vel.x -= (1 + e) * d * nx / nl;
          p.vel.y -= (1 + e) * d * ny / nl;
          p.vel.z -= (1 + e) * d * nz / nl;
          // Body reflects amplify exactly like dirt reflects - keyframe
          // the thunk's new heading or replicas keep the pre-bounce arc.
          r.bounceKeyframe(proj, p.age);
        }
        (proj.bodyBounced ??= new Set()).add(pid);
      }
    }
  }

  /** Fire the shell's hitscan beam along its velocity line. Order of
   *  contacts decides the blast point: nearest wins between terrain and
   *  players, so a beam that clips a ridge never splashes past it. */
export function dischargeRay(r: ContactHost, proj: LiveProj, range: number): void {
    const {p} = proj;
    const speed = dhypot3(p.vel.x, p.vel.y, p.vel.z) || 1;
    const end: Vec3 = {
      x: p.pos.x + (p.vel.x / speed) * range,
      y: p.pos.y + (p.vel.y / speed) * range,
      z: p.pos.z + (p.vel.z / speed) * range,
    };
    const reach = proj.stats.bodyRadius;
    // Track the earliest contact as a segment parameter [0..1].
    let bestT = rayStopT(r, proj, end), hitId: string | null = null;
    const owner = r.room.players.getPlayer(proj.ownerId);
    const beam = {
      end,
      reach,
      midX: (p.pos.x + end.x) / 2, midY: (p.pos.y + end.y) / 2, midZ: (p.pos.z + end.z) / 2,
      // +0.6: the reject is off the capsule MIDPOINT - a heavy's cylinder
      // half-height (0.55) would let head/foot hits fall outside the bound.
      margin: reach + range / 2 + 0.6,
    };
    for (const [pid, target] of r.room.players.getAllPlayers()) {
      if (pid === proj.ownerId || target.isDead) {continue;}
      const t = rayBodyT(r, proj, beam, owner, pid, target);
      if (t !== null && t <= bestT) { bestT = t; hitId = pid; }
    }
    const at: Vec3 = {
      x: p.pos.x + (end.x - p.pos.x) * bestT,
      y: p.pos.y + (end.y - p.pos.y) * bestT,
      z: p.pos.z + (end.z - p.pos.z) * bestT,
    };
    // Ray reach is bodyRadius-only - any hitId here is a true body hit.
    r.detonate(proj, at, { directHitId: hitId, bodyDirect: true });
  }

  /** Static-lane contacts on the beam: terrain, walls, deployable
   *  hulls, and a dome face - earliest segment parameter wins. */
  function rayStopT(r: ContactHost, proj: LiveProj, end: Vec3): number {
    const {p} = proj;
    let bestT = 1;
    if (r.field) {
      const th = segFieldHit(p.pos, end, r.field);
      if (th) {bestT = segPointT(p.pos, end, th);}
    }
    if (r.solidIndex) {
      const sh = segSolidHit(p.pos, end, r.solids, r.solidIndex, proj.ownerTeam);
      if (sh) {bestT = Math.min(bestT, segPointT(p.pos, end, sh));}
    }
    const dcols = r.room.deployables?.hullCols;
    if (dcols?.length) {
      const dh = segSolidHit(p.pos, end, dcols, undefined, proj.ownerTeam);
      if (dh) {bestT = Math.min(bestT, segPointT(p.pos, end, dh));}
    }
    // A dome eats the discharged beam too - same rule as flight contact.
    const sht = r.room.deployables?.shieldBlock(p.pos, end, proj.ownerId) ?? null;
    if (sht !== null) {bestT = Math.min(bestT, sht);}
    return bestT;
  }

  /** One candidate body on the beam: midpoint reject, then the rewind/
   *  ghost capsule test. Returns the segment parameter on contact,
   *  null on a clean miss. */
  function rayBodyT(r: ContactHost, proj: LiveProj,
      beam: { end: Vec3; reach: number; midX: number; midY: number; midZ: number; margin: number },
      owner: OwnerInfo, pid: string, target: PlayerState): number | null {
    const {p} = proj;
    const gs = ghostSpot(r, owner, { ownerId: proj.ownerId, pid, target, speed: dhypot3(target.velocity.x, target.velocity.y, target.velocity.z), birthLagMs: proj.birthLagMs, shot: proj.pull, proj });
    const center = { x: gs.x, y: gs.y + classCapsule(target.armorClass).centerOff, z: gs.z };
    const dx = center.x - beam.midX, dy = center.y - beam.midY, dz = center.z - beam.midZ;
    if (dx * dx + dy * dy + dz * dz > beam.margin * beam.margin) {return null;}
    const cap2 = classCapsule(target.armorClass);
    if (!(segCapsuleDist(p.pos, beam.end, center.x, center.y - cap2.half, center.y + cap2.half, center.z) <= beam.reach + cap2.radius)) {return null;}
    return segPointT(p.pos, beam.end, center);
  }

