/** beamSweep - the honest ray Lightning/Repair intents resolve through.
 *  Free-function so BOTH authority shapes run the identical cast: Room's
 *  method delegates with its live sims;
 *  whatever it has (players + field, no creature rosters).
 *  Contact grammar: first occluder wins - terrain, structure, creature,
 *  then the player capsule; a creature hit chains to the nearest OTHER
 *  live creature forward of the beam. */

import { segFieldHit, segPointT, segCapsuleDist } from '../../shared/projSim.ts';
import { segSolidHit } from '../../shared/solidWorld.ts';
import type { StructureCollider } from '../../shared/ballSim.ts';
import { LG_CHAIN_RANGE, LG_BOUNCE_RANGE, lgBounceDmgScale } from '../../shared/combat.ts';
import { classCapsule } from '../../shared/botClasses.ts';
import type { Heightfield } from '../../shared/heightfield.ts';
import { dhypot3 } from '../../shared/dmath.ts';
import { HEALBEAM_SNAP, HEALBEAM_ATTACH_COS2 } from '../../shared/weapons.ts';
import type { Vec3, PlayerState } from './types.ts';
import type { BeamContact } from './CombatHandler.ts';
import type { WaterDome } from '../../shared/deployItems.ts';
import type { PlayerManager } from './PlayerManager.ts';
import { rewindPos, shooterTransitMs } from './claimLedger.ts';
import { renderLagOf, renderLagOfTarget, renderLagBoundOf, paintVictimBackMs } from './rewind.ts';
import { AIM_GHOST_UNLABELED_MS } from './aimGhostPolicy.ts';
import { wallNow } from './wallClock.ts';
import { CONFIG } from './config.ts';

/** The sweep only reads positions/ids off the sims - structural slices
 *  keep Room's concrete sims and a P2P host's lighter set compatible. */
export interface BeamSweepWorld {
  players: PlayerManager;
  field: Heightfield | null;
  solids: readonly StructureCollider[];
  /** Deployable hulls - same dynCols the projectile contact sweep uses;
   *  a turret body-blocks the beam like a wall. */
  dynSolids?: readonly StructureCollider[];
  /** Water domes the beam terminates against - lightning dies at the
   *  surface and electrifies the volume instead. Lazy getter: domes
   *  expire mid-round, the sweep reads them live. */
  waterDomes?: () => readonly WaterDome[];
  ballSim?: { balls: Map<number, { id: number; x: number; y: number; z: number; dead: boolean }>; sweepHit(a: Vec3, b: Vec3, pad: number, backMs?: number): { id: number; t: number; d: number } | null };
  creatureSim?: { crawlers: Map<number, { id: number; x: number; y: number; z: number; dead: boolean }>; sweepHit(a: Vec3, b: Vec3, pad: number, backMs?: number): { id: number; t: number; d: number } | null };
  /** Target uplink-transit estimate (ms) - the same lead the tick
   *  broadcast applies. Absent = no lead knowledge. */
  transitOf?: (playerId: string) => number;
  /** Link jitter EMA - bounds the shooter's claimed render lag. */
  transitVarOf?: (playerId: string) => number;
  /** Health-counter bump - beam.ghostAnchor census rides it when the
   *  host exposes one. */
  hb?: (key: string) => void;
}

/** Chain-fork pick - the nearest OTHER live creature within range of
 *  the primary contact, forward-ish of the beam so the arc can't
 *  reach backward through the shooter. */
type ChainCand = { id: number; kind: 'ball' | 'crawl'; x: number; y: number; z: number; d2: number };

/** Forward-ish live creatures within chain range of the contact -
 *  balls and crawlers share one candidate pool, nearest wins. */
function chainCandidates(world: BeamSweepWorld, contact: Vec3, dir: Vec3, excludeBall: number | undefined, excludeCrawler: number | undefined): ChainCand[] {
  const cands: ChainCand[] = [];
  const consider = (kind: 'ball' | 'crawl', id: number, x: number, y: number, z: number): void => {
    const dx = x - contact.x, dy = y - contact.y, dz = z - contact.z;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 >= LG_CHAIN_RANGE * LG_CHAIN_RANGE) {return;}
    const d = Math.sqrt(d2) || 1;
    if ((dx * dir.x + dy * dir.y + dz * dir.z) < d * 0.35) {return;}
    cands.push({ id, kind, x, y, z, d2 });
  };
  for (const b of world.ballSim?.balls.values() ?? []) {
    if (b.dead || b.id === excludeBall) {continue;}
    consider('ball', b.id, b.x, b.y, b.z);
  }
  for (const c of world.creatureSim?.crawlers.values() ?? []) {
    if (c.dead || c.id === excludeCrawler) {continue;}
    consider('crawl', c.id, c.x, c.y, c.z);
  }
  return cands;
}

function beamChain(world: BeamSweepWorld, contact: Vec3, dir: Vec3, excludeBall: number | undefined, excludeCrawler: number | undefined):
    { chainBallId?: number; chainCrawlerId?: number; chainContact?: Vec3 } {
  const cands = chainCandidates(world, contact, dir, excludeBall, excludeCrawler);
  let best: ChainCand | null = null;
  for (const c of cands) { if (!best || c.d2 < best.d2) {best = c;} }
  if (!best) {return {};}
  return best.kind === 'ball'
    ? { chainBallId: best.id, chainContact: { x: best.x, y: best.y, z: best.z } }
    : { chainCrawlerId: best.id, chainContact: { x: best.x, y: best.y, z: best.z } };
}



/** The shooter-side lag bundle for one cast - built once, shared by
 *  the straight leg and the bounce leg. Bots see server truth (zeroes
 *  upstream of this). */
interface LagCtx {
  shooterId: string;
  shooter: ReturnType<PlayerManager['getPlayer']>;
  shooterTransit: number;
  shooterBound: number;
  creatureBack: number;
}

/** Teammates aren't cover - friendly damage is refused anyway, so a
 *  body-block just eats the ray (and its chain) for nothing. Heal
 *  intents pass includeTeammates because the teammate IS the target. */
function teammateCover(shooter: ReturnType<PlayerManager['getPlayer']>, t: { team?: string; armorClass?: string }, includeTeammates: boolean): boolean {
  return !includeTeammates && !CONFIG.friendlyFire && shooter?.team !== undefined && t.team === shooter.team;
}

/** Lock-on angular gate: the flat pad is ~4 deg at range but ~37 deg+
 *  point-blank, so without a cone the beam attaches to patients the
 *  shooter isn't even facing (closest approach = the segment start).
 *  Acquire inside ~30 deg, a latched patient holds out to ~45. */
function outsideCone(c: Vec3, a: Vec3, beamDir: Vec3, coneCos2: number): boolean {
  const fx = c.x - a.x, fy = c.y - a.y, fz = c.z - a.z;
  const fwd = fx * beamDir.x + fy * beamDir.y + fz * beamDir.z;
  return fwd <= 0 || fwd * fwd < coneCos2 * (fx * fx + fy * fy + fz * fz);
}

/** Absolute-WYSIWYG anchor (JP 2026-12-17): a fresh crosshair report
 *  naming this victim is the RENDERED spot the shooter actually aims
 *  the beam at - the rewind reconstruction mis-epochs fast movers by
 *  its composite estimation error times their speed, which for a
 *  continuous beam reads as flickering connect/disconnect exactly on
 *  tracking shots. The report is weapon-independent render-truth
 *  (a projectile paint's spot is equally where the victim drew), but
 *  beam anchoring caps freshness at the unlabeled window: 2.5s-old
 *  shot evidence is no longer what the screen shows. Reachability
 *  gate is the same wire slack the projectile lane uses - a forged
 *  spot can't score bodies the wire never visited. Null = no fresh
 *  report or gate refused; caller keeps the rewind capsule. */
function beamAnchorSpot(world: BeamSweepWorld, lag: LagCtx, pid: string, t: PlayerState, tp: Vec3, back: number): Vec3 | null {
  const g = lag.shooter?.aimGhosts?.get(pid);
  if (g === undefined || wallNow() - g.at >= AIM_GHOST_UNLABELED_MS) {return null;}
  const speed = dhypot3(t.velocity.x, t.velocity.y, t.velocity.z);
  const vt = rewindPos(t, paintVictimBackMs(g.pt, g.viewLagMs, back), world.field);
  const slack = 6 + speed * (back + 250) / 1000;
  const dR = dhypot3(g.x - vt.x, g.y - vt.y, g.z - vt.z);
  const dL = dhypot3(g.x - t.position.x, g.y - t.position.y, g.z - t.position.z);
  if (dR > slack && dL > slack) {return null;}
  // Same epoch correction as the projectile ghostSpot: the victim
  // kept moving since the paint/render instant - the rewind delta
  // is honest even where absolute rewind positions drift.
  world.hb?.('beam.ghostAnchor');
  return { x: g.x + tp.x - vt.x, y: g.y + tp.y - vt.y, z: g.z + tp.z - vt.z };
}

/** Nearest player capsule along the leg, ghost-rewound to the shooter's
 *  rendered epoch. Teammates aren't cover - friendly damage is refused
 *  anyway, so a body-block just eats the ray (and its chain) for
 *  nothing; heal intents pass includeTeammates because the teammate IS
 *  the target there. Capsule test, not midpoint sphere: a beam over the
 *  helmet or under the feet is a visual miss and must not register. */
function sweepPlayers(world: BeamSweepWorld, lag: LagCtx, shape: { includeTeammates: boolean; snapPad: number; coneCos2: number }, leg: { a: Vec3; b: Vec3; limitT: number; beamDir: Vec3 }): { playerId?: string; tMin: number; gd?: number } {
  const { a, b, beamDir } = leg;
  let tMin = leg.limitT;
  let winGd: number | undefined;
  let playerId: string | undefined;
  for (const [pid, t] of world.players.getAllPlayers()) {
    if (pid === lag.shooterId || t.isDead) {continue;}
    if (teammateCover(lag.shooter, t, shape.includeTeammates)) {continue;}
    const cap = classCapsule(t.armorClass);
    const targetTransit = world.transitOf?.(pid) ?? 0;
    // Full rewind to the shooter's reported view epoch (viewLag is
    // extrapolation-aware client-side) - the literal rendered ghost.
    const back = Math.max(0, lag.shooterTransit + renderLagOfTarget(lag.shooter, pid, lag.shooterBound) - targetTransit);
    const tp = rewindPos(t, back, world.field);
    const anchor = beamAnchorSpot(world, lag, pid, t, tp, back);
    const base = anchor ?? tp;
    const c = { x: base.x, y: base.y + cap.centerOff, z: base.z };
    // Heal intents magnetize: the snap pad widens the capsule so a
    // near-miss on a patient still connects (client pads identically;
    // a latched beam sweeps with the wider detach pad).
    const capPad = cap.radius + (shape.includeTeammates ? shape.snapPad : 0.2);
    if (segCapsuleDist(a, b, c.x, c.y - cap.half, c.y + cap.half, c.z) > capPad) {continue;}
    // Angular gate: the flat pad is ~4 deg at range but ~37 deg+ point-
    // blank, so without a cone it attaches to patients the shooter isn't
    // even facing. Lock-on language: acquire inside ~30 deg, a latched
    // patient holds out to ~45.
    if (shape.includeTeammates && outsideCone(c, a, beamDir, shape.coneCos2)) {continue;}
    const tt = segPointT(a, b, c);
    if (tt <= tMin) { tMin = tt; playerId = pid; winGd = Math.hypot(tp.x - t.position.x, tp.y - t.position.y, tp.z - t.position.z); }
  }
  return { playerId, tMin, gd: winGd };
}

/** Static stopper sweep: terrain first - a FIELD stop can bounce the
 *  bolt once; a wall or hull never can. bestT is the nearest stopper
 *  of any kind, fieldT the terrain's own t (1 when no field hit). */
function worldStops(world: BeamSweepWorld, muzzle: Vec3, end: Vec3, shooterId: string): { bestT: number; fieldT: number } {
  let bestT = 1;
  let fieldT = 1;
  if (world.field) {
    const th = segFieldHit(muzzle, end, world.field);
    if (th) {fieldT = segPointT(muzzle, end, th); bestT = fieldT;}
  }
  if (world.solids.length > 0) {
    const sh = segSolidHit(muzzle, end, world.solids, undefined, world.players.getPlayer(shooterId)?.team);
    if (sh) {bestT = Math.min(bestT, segPointT(muzzle, end, sh));}
  }
  if (world.dynSolids?.length) {
    const dh = segSolidHit(muzzle, end, world.dynSolids, undefined, world.players.getPlayer(shooterId)?.team);
    if (dh) {bestT = Math.min(bestT, segPointT(muzzle, end, dh));}
  }
  return { bestT, fieldT };
}

/** Ghost-truth lag-comp bundle: the shooter's beam was aimed at the
 *  rendered ghost - sim(t - shooterTransit - renderDelay + vel lead) -
 *  and the rewind history itself rides the target's uplink, so the
 *  honest back is shooterTransit + renderDelay - targetTransit.
 *  One-way hops only: a full-RTT term rewinds ~RTT/2 behind the ghost
 *  and registers hits on a model the shooter already watched leave the
 *  spot. Bots see server truth - no render pipeline, no ghost. The
 *  server-observed bound caps the claimed staleness: the claim can
 *  hint high on a clean link, it can't earn the rewind. */
function shooterLagCtx(world: BeamSweepWorld, shooterId: string): LagCtx {
  const shooter = world.players.getPlayer(shooterId);
  const shooterPing = shooter?.isBot ? 0 : (shooter?.ping ?? 0);
  const shooterBound = renderLagBoundOf(world.transitOf, world.transitVarOf, shooterId);
  const shooterLag = shooter?.isBot ? 0 : renderLagOf(shooter, shooterBound);
  const shooterTransit = shooter?.isBot ? 0 : shooterTransitMs(world.transitOf, shooterId, shooterPing);
  return { shooterId, shooter, shooterTransit, shooterBound, creatureBack: shooterTransit + shooterLag };
}

/** Player scan for the bounce pick: capsule-AXIS distance, so a
 *  standing enemy counts even when the contact is at their feet.
 *  Ghost-rewound like the straight leg. */
function bouncePlayers(world: BeamSweepWorld, lag: LagCtx, bp: Vec3): { pick: BeamContact | null; bestD2: number } {
  let bestD2 = LG_BOUNCE_RANGE * LG_BOUNCE_RANGE;
  let pick: BeamContact | null = null;
  for (const [pid, t] of world.players.getAllPlayers()) {
    if (pid === lag.shooterId || t.isDead) {continue;}
    if (teammateCover(lag.shooter, t, false)) {continue;}
    const cap = classCapsule(t.armorClass);
    const targetTransit = world.transitOf?.(pid) ?? 0;
    const back = Math.max(0, lag.shooterTransit + renderLagOfTarget(lag.shooter, pid, lag.shooterBound) - targetTransit);
    const tp = rewindPos(t, back, world.field);
    const c = { x: tp.x, y: tp.y + cap.centerOff, z: tp.z };
    const dy = Math.max(-cap.half, Math.min(cap.half, bp.y - c.y));
    const ay = c.y + dy;
    const dx = bp.x - c.x, dz = bp.z - c.z, dyy = bp.y - ay;
    const d2 = dx * dx + dyy * dyy + dz * dz - cap.radius * cap.radius;
    if (d2 <= bestD2) { bestD2 = d2; pick = { playerId: pid, contact: c }; }
  }
  return { pick, bestD2 };
}

/** Terrain bounce: the bolt grounds, then arcs to the nearest enemy
 *  within LG_BOUNCE_RANGE of the contact - any angle, half damage.
 *  Player scan reads capsule-AXIS distance (a standing enemy counts
 *  even when the contact is at their feet); creatures share the pool,
 *  nearest wins. */
function bounceLeg(world: BeamSweepWorld, lag: LagCtx, bp: Vec3): BeamContact {
  let { bestD2, pick } = bouncePlayers(world, lag, bp);
  const consider = (kind: 'ball' | 'crawl', id: number, x: number, y: number, z: number): void => {
    const dx = bp.x - x, dy2 = bp.y - y, dz = bp.z - z;
    const d2 = dx * dx + dy2 * dy2 + dz * dz;
    if (d2 <= bestD2) {
      bestD2 = d2;
      pick = kind === 'ball' ? { ballId: id, contact: { x, y, z } } : { crawlerId: id, contact: { x, y, z } };
    }
  };
  for (const b of world.ballSim?.balls.values() ?? []) {if (!b.dead) {consider('ball', b.id, b.x, b.y, b.z);}}
  for (const c of world.creatureSim?.crawlers.values() ?? []) {if (!c.dead) {consider('crawl', c.id, c.x, c.y, c.z);}}
  if (!pick) {return { contact: bp };}
  pick.dmgScale = lgBounceDmgScale(Math.sqrt(Math.max(0, bestD2)));
  const cd = { x: pick.contact.x - bp.x, y: pick.contact.y - bp.y, z: pick.contact.z - bp.z };
  const cl = dhypot3(cd.x, cd.y, cd.z) || 1;
  const cdN = { x: cd.x / cl, y: cd.y / cl, z: cd.z / cl };
  return Object.assign(pick, beamChain(world, pick.contact, cdN, pick.ballId, pick.crawlerId));
}

/** First dome surface crossing along the ray, as a segment t. The dome
 *  is a hemisphere on its base plane: full-sphere intersection, but a
 *  crossing below the base plane is not water. shortcut: a ray that
 *  clips only the missing lower half reads dry, which is honest because
 *  terrain underneath blocks those rays first. A muzzle already inside
 *  discharges instantly - firing lightning underwater IS the classic
 *  discharge. */
function waterStop(muzzle: Vec3, end: Vec3, domes: readonly WaterDome[]): { t: number; dome: WaterDome } | null {
  let best: { t: number; dome: WaterDome } | null = null;
  for (const dome of domes) {
    const dx = muzzle.x - dome.x, dy = muzzle.y - dome.y, dz = muzzle.z - dome.z;
    const c = dx * dx + dy * dy + dz * dz - dome.r * dome.r;
    if (c < 0) {return { t: 0, dome };}
    const ex = end.x - muzzle.x, ey = end.y - muzzle.y, ez = end.z - muzzle.z;
    const b = 2 * (dx * ex + dy * ey + dz * ez);
    const a2 = ex * ex + ey * ey + ez * ez;
    if (a2 === 0) {continue;}
    const disc = b * b - 4 * a2 * c;
    if (disc < 0) {continue;}
    const t = (-b - Math.sqrt(disc)) / (2 * a2);
    if (t < 0 || t > 1) {continue;}
    if (muzzle.y + ey * t < dome.y) {continue;}
    if (!best || t < best.t) {best = { t, dome };}
  }
  return best;
}

export function beamSweepRay(world: BeamSweepWorld, shooterId: string, muzzle: Vec3, dir: Vec3, range: number, beam: { includeTeammates?: boolean; snapPad?: number; coneCos2?: number } = {}): BeamContact | null {
  const includeTeammates = beam.includeTeammates ?? false;
  const snapPad = beam.snapPad ?? HEALBEAM_SNAP;
  const coneCos2 = beam.coneCos2 ?? HEALBEAM_ATTACH_COS2;
  const end = { x: muzzle.x + dir.x * range, y: muzzle.y + dir.y * range, z: muzzle.z + dir.z * range };
  const at = (t: number): Vec3 => ({ x: muzzle.x + (end.x - muzzle.x) * t, y: muzzle.y + (end.y - muzzle.y) * t, z: muzzle.z + (end.z - muzzle.z) * t });
  const { bestT, fieldT } = worldStops(world, muzzle, end, shooterId);
  const water = waterStop(muzzle, end, world.waterDomes?.() ?? []);
  // Ghost-truth lag-comp: the shooter's beam was aimed at the rendered
  // ghost - sim(t - shooterTransit - renderDelay + vel·lead) - and the
  // rewind history itself rides the target's uplink, so the honest back
  // is shooterTransit + renderDelay - targetTransit. One-way hops only:
  // a full-RTT term rewinds ~RTT/2 behind the ghost and registers hits
  // on a model the shooter already watched leave the spot.
  const lag = shooterLagCtx(world, shooterId);

  const shape = { includeTeammates, snapPad, coneCos2 };
  // First entity along segment a→b, capped at limitT - shared by the
  // straight leg and the terrain-bounce leg.
  const sweepEnts = (a: Vec3, b: Vec3, limitT: number, beamDir: Vec3): BeamContact | null => {
    const { tMin, gd: winGd, playerId } = sweepPlayers(world, lag, shape, { a, b, limitT, beamDir });
    // Creature sims run server-side - no uplink staleness in their
    // history and no broadcast lead, so the ghost sits exactly
    // shooterTransit + renderDelay back.
    const bc = world.ballSim?.sweepHit(a, b, 0.2, lag.creatureBack);
    if (bc && bc.t <= tMin) {
      const p = { x: a.x + (b.x - a.x) * bc.t, y: a.y + (b.y - a.y) * bc.t, z: a.z + (b.z - a.z) * bc.t };
      return Object.assign({}, {ballId: bc.id, contact: p}, beamChain(world, p, beamDir, bc.id, undefined));
    }
    const cc = world.creatureSim?.sweepHit(a, b, 0.2, lag.creatureBack);
    if (cc && cc.t <= tMin) {
      const p = { x: a.x + (b.x - a.x) * cc.t, y: a.y + (b.y - a.y) * cc.t, z: a.z + (b.z - a.z) * cc.t };
      return Object.assign({}, {crawlerId: cc.id, contact: p}, beamChain(world, p, beamDir, undefined, cc.id));
    }
    if (playerId !== undefined) {
      return { playerId, contact: { x: a.x + (b.x - a.x) * tMin, y: a.y + (b.y - a.y) * tMin, z: a.z + (b.z - a.z) * tMin }, gd: winGd === undefined ? undefined : Number(winGd.toFixed(1)) };
    }
    return null;
  };

  const stopT = water && water.t < bestT ? water.t : bestT;
  const first = sweepEnts(muzzle, end, stopT, dir);
  if (first) {return first;}

  // The beam dies at the water surface ahead of any wall behind it -
  // and a discharge never bounces.
  if (water && water.t <= bestT) {return { contact: at(water.t), water: water.dome };}
  // Terrain bounce: the bolt grounds, then arcs to the nearest enemy
  // within LG_BOUNCE_RANGE of the contact - any angle, half damage.
  // Only when the heightfield is the first stopper - walls and hulls
  // eat it as before.
  if (fieldT < 1 && bestT === fieldT) {return bounceLeg(world, lag, at(fieldT));}
  return bestT < 1 ? { contact: at(bestT) } : null;
}
