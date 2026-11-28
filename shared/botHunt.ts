/**
 * BotHunt - the combat half of BotBrain, pulled out so the brain file
 * stays readable: line-of-sight (terrain march + structure solids with a
 * cell-keyed memo), target acquisition (scanVisible/pickHunt), the
 * killzone position pick (pickFightPos/scorePos), volley cadence + the
 * ballistic-lead aim (pickFire), and the retreat destination.
 *
 * All of it runs on a HuntState bag the brain owns - free functions
 * rather than a second class because there's exactly one state per bot.
 */

import { botRand } from './botRand.ts';
import { sharedEnv } from './env.ts';
import { GRAVITY } from './movement.ts';
import { rollSkill, type BotSkill, type BotSkillSpec } from './botSkill.ts';
import { losClear, BOT_EYE } from './botLos.ts';
import { dist3, distSqXZ, dirXZ } from './botVec.ts';
import { segSolidHit } from './solidWorld.ts';
import type { BotVec, BotEnemy, BrainCtx, BrainOut } from './botBrain.ts';

// LOS lives in botLos.ts - re-export so botBrain's public surface stays put.
export { losClear, losMemoReset, BOT_EYE } from './botLos.ts';
export const BOT_FIRE_RANGE = 45;
// Default aim offset from the eye position to a medium's capsule center -
// hosts that don't report per-target aimY still land center-mass.
const CENTER_AIM_Y = -0.9;
// Creatures are big, slow, and fly - a human plinks them past the normal
// duel range, so the farming reach runs longer (3D distance still applies:
// a beast parked 80m overhead is out of reach until it swoops).
const CREATURE_FIRE_RANGE = 65;
// Non-economy rooms don't farm, but a swarm gnawing the bot's legs is a
// threat in every mode - creatures inside this radius are always huntable.
const CREATURE_DEFENSE_M = 30;
const THREAT_M = 55; // a player inside this radius always outranks farming
// A creature literally on top of the bot beats even a close player -
// answer what's biting before what's shooting.
const CREATURE_URGENT_M = 14;
const ORBIT_FAR = 22;    // orbit the target inside this ring distance
const ORBIT_TOO_CLOSE = 12;
export const STALE_MS = 1200;   // last-seen older than this = stop firing blind
// Pursuit: breaking LOS shouldn't instantly reset to the goal ladder -
// a human chases a leaker's last heading for a few seconds. Capped by
// both window and reach so a stale ghost never forms a cross-map hunt.
const PURSUE_MS = 3500;
/** How far the eye line honestly reaches on open terrain - the
 *  acquisition bound, not a firing range. Tribes sightlines are long
 *  (a skier two hills out is a visible contact); 160m left the fleet
 *  blind at the ~260m median foe spacing big maps actually produce. */
const SIGHT_M = 300;
const PURSUE_M = 200;

// Orbit/goal reach is horizontal - shared distSqXZ keeps that distinct
// from the 3D distSq, which would read a ledge gap as distance left.

// ---- Hunt state: everything the fire/position decisions mutate ----

export interface HuntState {
  /** Current target - the one last-seen the senses keep fresh. */
  hunt: BotEnemy | null;
  /** Every enemy the last scanVisible actually verified - the squad
   *  spot board's report. Reusing the scan's own LOS work keeps the
   *  board from paying a second march per enemy per think. */
  seenEnemies: BotEnemy[];
  lastSeen: BotVec;
  lastSeenVel: BotVec;
  /** The opponent model: a low-pass of the target's observed velocity.
   *  Instantaneous vel would track a jink perfectly - a human predictor
   *  lags it, so leads miss where the strafe turns. Blended on each
   *  sighting; the ghost and the lead point both fly this. */
  leadVel: BotVec;
  /** Which enemy the model is tracking - a new face snaps the estimate
   *  (first read is the model), an old one only drifts it. */
  leadId: string;
  lastSeenAt: number;
  /** Aim offset of the target at last sighting - class geometry moves
   *  the capsule center, so the lead point remembers where it was. */
  lastAimY: number;
  /** Volley pacing: fireT is the cooldown, burstLeft counts the burst. */
  fireT: number;
  burstLeft: number;
  /** Combat spot from the last replan - null means "hold and shoot". */
  fightPos: BotVec | null;
  /** Thinks left on the fightPos commitment - a held spot wins outright
   *  until the window lapses; score margins alone can't stop near-tied
   *  LOS flips from churning the dest every think. */
  fightHold: number;
  /** Aim humanization state - reaction delay stamps per target id in
   *  think-ticks (the brain's own cadence, so sim-time harnesses see
   *  the same delay as wall-clock play - 1-2 pickHunt cycles ≈ human
   *  reaction time; flickered re-acquires keep their original stamp).
   *  lastHitAt feeds the flinch error spike. */
  acquiredAt: Map<string, number>;
  /** Per-target blacklist: prey the escape kit can't reach (a roof
   *  camper the bot grinds a wall under) is ignored for a window -
   *  otherwise the next think's LOS scan re-acquires the same target
   *  and the pin is permanent. Cleared entries are a filter, not a
   *  wallhack change: the enemy is still shootable, just not chased. */
  unreachUntil: Map<string, number>;
  /** Per-foe scorecard - who keeps landing hits on / killing this bot.
   *  takeHit tallies hits by attacker id; markDeath attributes the death
   *  to whoever hit it last inside the window. Feeds the dread filter:
   *  a nemesis stops being someone this bot volunteers to duel. */
  foeScore: Map<string, { hits: number; deaths: number }>;
  /** Who landed the most recent hit + when - the death-attribution
   *  channel (markDeath runs at corpse sighting, after the last hit). */
  lastHitBy: { id: string; at: number } | null;
  huntTick: number;
  lastHitAt: number;
  readonly reactTicks: number; // acquisition → first shot, per-bot nerves
  readonly leadSkew: number; // under/over-leads the intercept, per-bot
  readonly jitter: number;   // steady-hand scale on aim error, per-bot
  readonly temper: number;   // per-bot fire-cadence scale
  readonly orbitFar: number;
  readonly orbitClose: number;
  /** The skill matrix - rolled once, drifts via form. Weapon pick and
   *  aim error both read it, so a chaingun phenom draws the chaingun
   *  and lands it. */
  readonly skill: BotSkill;
}

export function newHuntState(spawn: BotVec, spec: BotSkillSpec = 'medium'): HuntState {
  const skill = rollSkill(spawn, spec);
  const m = skill.mods;
  return {
    hunt: null,
    seenEnemies: [],
    lastSeen: Object.assign({}, spawn),
    lastSeenVel: { x: 0, y: 0, z: 0 },
    leadVel: { x: 0, y: 0, z: 0 },
    leadId: '',
    lastSeenAt: 0,
    lastAimY: CENTER_AIM_Y,
    skill,
    fireT: 0,
    burstLeft: 0,
    fightPos: null,
    fightHold: 0,
    acquiredAt: new Map(),
    unreachUntil: new Map(),
    foeScore: new Map(),
    lastHitBy: null,
    huntTick: 0,
    lastHitAt: -1e9,
    // Personality rolls ride the skill's spawn-seeded private stream, not
    // botRand - construction-time botRand draws run before a harness can
    // install a seeded stream, which made same-seed rooms diverge.
    reactTicks: Math.max(1, Math.round((1 + Math.round(skill.rng())) * m.react)),
    leadSkew: 0.9 + skill.rng() * 0.2,
    jitter: (0.7 + skill.rng() * 0.6) * m.jitter,
    temper: (0.7 + skill.rng() * 0.6) * m.temper,
    orbitFar: ORBIT_FAR * (0.85 + skill.rng() * 0.3),
    orbitClose: ORBIT_TOO_CLOSE * (0.85 + skill.rng() * 0.3),
  };
}

/** Nearest visible enemy of each class - no wallhack: only acquire
 *  what the eye line can actually see; an occluded enemy clears the
 *  hunt entirely so breaking LOS shakes pursuit like a human's. */
/** Attention-cone membership: a body inside 25m is a reflex, not a
 *  read; past that the eye line tunnels ~60 deg half-angle on the
 *  hunt's bearing. */
function coneVisible(fx: number, fz: number, pos: BotVec, e: BotEnemy, d: number): boolean {
  if (d <= 25) {return true;}
  const ex = (e.pos.x - pos.x) / (d || 1), ez = (e.pos.z - pos.z) / (d || 1);
  return ex * fx + ez * fz >= 0.5;
}

/** Hoard beacon as a chance, not a gate: richer carriers are likelier
 *  to get noticed through walls (the crown/HUD-marker fiction), ~5%
 *  per token per think - a 20-gizmo vault can't hide, a 5-token pocket
 *  slips behind a ridge most of the time. */
function noticed(ctx: BrainCtx, pos: BotVec, e: BotEnemy): boolean {
  return losClear(ctx, pos, e.pos) || botRand() < (e.held ?? 0) * 0.05;
}

/** Bounty pricing of a contact's effective distance: each held token
 *  shrinks it 3% (floored at 10%) - a 15-gizmo carrier at 50m contests
 *  a weakling at 28m, so the leader pulls hunts instead of being a
 *  second-class contact. No-figit (both flags home) makes enemy offense
 *  ignorable, but route roles still pressing the stand price a
 *  mid-field passerby 3x farther - exemptions: the man at brawl range
 *  is a reflex, and hostiles shadowing the objective ARE the
 *  stand-clearing work. */
function priceTarget(ctx: BrainCtx, e: BotEnemy, d: number): number {
  let effD = d * Math.max(0.1, 1 - (e.held ?? 0) * 0.03);
  if (ctx.flagsHome && ctx.objective && (!ctx.posted || (ctx.sweat ?? 0) > 0) && d > 25) {
    const dx = e.pos.x - ctx.objective.x, dz = e.pos.z - ctx.objective.z;
    if (dx * dx + dz * dz > 90 * 90) {effD *= 3;}
  }
  return effD;
}

export function scanVisible(ctx: BrainCtx, pos: BotVec, range: number, beastRange: number, seenAll?: BotEnemy[], focus?: BotVec): { player: BotEnemy | null; beast: BotEnemy | null; playerD: number; beastD: number } {
  // Attention cone: while committed to a live hunt the eye line is
  // tunnel vision - ~60° half-angle on the target's bearing. A flanker
  // beyond the brawl radius goes unnoticed; a body in the face is a
  // reflex, not a read. The 360° sweep was the un-human cheat.
  let fx = 0, fz = 0;
  if (focus) {
    const fdx = focus.x - pos.x, fdz = focus.z - pos.z;
    const fl = Math.hypot(fdx, fdz) || 1;
    fx = fdx / fl; fz = fdz / fl;
  }
  let player: BotEnemy | null = null, beast: BotEnemy | null = null;
  let playerD = range, beastD = beastRange;
  for (const e of ctx.enemies) {
    if (!e.alive) {continue;}
    const d = dist3(pos, e.pos);
    if (focus && !coneVisible(fx, fz, pos, e, d)) {continue;} // outside the cone
    // Cheapest gate first: an out-of-range enemy never earns the LOS
    // march - it was paying a ~dist/6-probe walk for a guaranteed discard.
    if (d >= (e.id.startsWith('b:') ? beastRange : range)) {continue;}
    // Hoard beacon as a chance, not a gate: richer carriers are likelier
    // to get noticed through walls (the crown/HUD-marker fiction), ~5%
    // per token per think - a 20-gizmo vault can't hide, a 5-token
    // pocket slips behind a ridge most of the time.
    if (!noticed(ctx, pos, e)) {continue;}
    seenAll?.push(e);
    if (e.id.startsWith('b:')) {
      if (d < beastD) { beastD = d; beast = e; }
    } else {
      const effD = priceTarget(ctx, e, d);
      if (effD < playerD) { playerD = effD; player = e; }
    }
  }
  return { player, beast, playerD, beastD };
}

/** Target acquisition + fight-position replan, on the slow think
 *  cadence - the ring eval is the expensive part (LOS per candidate
 *  per enemy) and 3Hz is plenty for position keeping. */
/** Dread: how much this foe owns the bot - deaths dominate, repeated
 *  hits count before a death lands. The score is a filter threshold,
 *  not a continuum: past ~2 the bot stops volunteering for the duel. */
export function dreadOf(st: HuntState, id: string): number {
  const f = st.foeScore.get(id);
  return f ? f.deaths * 1.5 + f.hits * 0.25 : 0;
}

/** A hit or a death attribution - foes get remembered, not forgotten.
 *  Cap at 8 entries: the lobby's repeat offenders, not a census. */
export function noteFoeHit(st: HuntState, id: string, now: number): void {
  const f = st.foeScore.get(id) ?? { hits: 0, deaths: 0 };
f.hits += 1;
  st.foeScore.set(id, f);
  st.lastHitBy = { id, at: now };
  if (st.foeScore.size > 8) {st.foeScore.delete(st.foeScore.keys().next().value!);}
}

/** markDeath side: who gets the kill on this bot's scorecard. */
export function noteFoeDeath(st: HuntState, now: number): void {
  if (!st.lastHitBy || now - st.lastHitBy.at > 4000) {return;}
  const f = st.foeScore.get(st.lastHitBy.id);
  if (f) {f.deaths += 1;}
}

/** Lost-LOS extrapolation: momentum lead plus one anticipation step -
 * a runner heading at a pack is going to the pack, so when the lead
 * point lands near the sensed pickup the ghost snaps onto it. */
function ghostPos(st: HuntState, ctx: BrainCtx, now: number): BotVec {
  const leadS = Math.min(1.2, (now - st.lastSeenAt) / 1000);
  const g = {
    x: st.lastSeen.x + st.leadVel.x * leadS,
    y: st.lastSeen.y,
    z: st.lastSeen.z + st.leadVel.z * leadS,
  };
  if (ctx.pickup && distSqXZ(g, ctx.pickup) < 30 * 30) {return Object.assign({}, ctx.pickup);}
  return g;
}

/** Nearest squad-spotted enemy inside committing reach - callouts
 *  don't summon cross-map hunts, just the leaker two hills over. */
function nearestSpot(ctx: BrainCtx, pos: BotVec): BotEnemy | null {
  let best: BotEnemy | null = null, bd = PURSUE_M;
  for (const e of ctx.spots ?? []) {
    if (!e.alive || e.id === ctx.id) {continue;}
    const d = dist3(pos, e.pos);
    if (d < bd) { bd = d; best = e; }
  }
  return best;
}



/** The beacon-marked flag carrier, when it's in committing range -
 *  beacon range (80m) or any clear eye line. */
function thiefBeacon(ctx: BrainCtx, pos: BotVec): BotEnemy | null {
  const t = ctx.thief;
  if (!t || !t.alive || t.id === ctx.id) {return null;}
  if (dist3(pos, t.pos) >= 80 && !losClear(ctx, pos, t.pos)) {return null;}
  return t;
}

/** Headhunt carrier beacon: the richest live hoard in the senses packet
 *  becomes the feet's objective - the hunt lane already keeps the gun on
 *  nearby threats, so the bot chases value while answering whatever's in
 *  front of it. Same legality as the thief beacon: the held count is the
 *  last read, so a carrier dead since the packet drops out next think. */
function carrierObjective(st: HuntState, ctx: BrainCtx, now: number): BotVec | null {
  // No absolute gate - the richest live holder IS the objective, however
  // poor. Whether the chase outbids pickups and fights is the goal
  // scorer's weight problem, not a legality cutoff here.
  let best: BotEnemy | null = null;
  for (const e of ctx.enemies) {
    if (!e.alive || e.id === ctx.id || !(e.held ?? 0)) {continue;}
    // A carrier that defeated the escape kit stays blacklisted - chasing
    // it again is the wall-grind loop unreachUntil exists to break.
    if ((st.unreachUntil.get(e.id) ?? 0) > now) {continue;}
    if (!best || (e.held ?? 0) > (best.held ?? 0)) {best = e;}
  }
  return best?.pos ?? null;
}



/** Fight-position replan or goal fallback. A fearing bot skips
 *  position-keeping: the dest pick breaks contact instead of
 *  holding an orbit. */
/** The engage ring: fuse carriers fight at carry range, not the duel
 *  ring - MRV's ~120m airburst is unreachable inside orbitFar, so the
 *  ring inherits the weapon's preferred distance. Runners and wave
 *  members cap it at 45m: a capper that orbits every midfield contact
 *  dies at ~130m out without ever arriving; suppression travels WITH
 *  the flood, not instead of it. */
function orbitRange(st: HuntState, ctx: BrainCtx, pos: BotVec, best: BotEnemy | null): number {
  const prefer = ctx.preferredRange?.(dist3(pos, best?.pos ?? pos), best?.hpFrac);
  if (ctx.runner || ctx.wave) {return Math.min(Math.max(st.orbitFar, prefer ?? 0), 45);}
  return Math.max(st.orbitFar, prefer ?? 0);
}

function planFight(st: HuntState, ctx: BrainCtx, pos: BotVec, best: BotEnemy | null, fearing: boolean, pickGoal: (ctx: BrainCtx, pos: BotVec) => void): void {
  const prevFight = st.fightPos;
  st.fightPos = null;
  // A runner's route owns his feet: a capper that orbits every midfield
  // contact dies at ~130m out without ever arriving (soak: hunt pulls
  // ate every approach leg). He still FIRES off st.hunt - only the
  // position commitment shrinks to point-blank threats he can't
  // out-ski, and the objective goal keeps refreshing so the run
  // resumes the tick the fight ends.
  // Wave members get the same committed feet - a tasked push/escort
  // dueling every midfield contact is the soak's "wave never arrives"
  // defect (d530m, near0%): suppression travels WITH the flood, not
  // instead of it.
  // Fuse carriers fight at carry range, not the duel ring - MRV's
  // ~120m airburst is unreachable inside orbitFar, so the engage ring
  // inherits the weapon's preferred distance (falls back to orbitFar
  // for every gun whose preferred band is close).
  const orbit = orbitRange(st, ctx, pos, best);
  if (best && !fearing && dist3(pos, best.pos) <= orbit) {
    if (prevFight && st.fightHold > 0 &&
        ctx.groundY(prevFight.x, prevFight.z) - ctx.groundY(pos.x, pos.z) <= 4) {
      st.fightPos = prevFight;
    } else {
      st.fightPos = pickFightPos(st, ctx, pos, best, prevFight);
      if (st.fightPos) {st.fightHold = 6;}
    }
  }
  st.fightHold = Math.max(0, st.fightHold - 1);
  if (!best || ctx.runner || ctx.wave) {pickGoal(ctx, pos);}
}



/** Armament reach widens acquisition for siege weapons - a mortar heavy
 *  engages at ~95m where a chaingun medium still holds the duel band.
 *  A Tribes eye line reaches across a midfield: bots acquire contacts
 *  far past their duel band and close to it. Commitment stays in
 *  pickDest - seeing isn't chasing. */
function acquisitionRange(ctx: BrainCtx, hero: boolean): { range: number; beastRange: number } {
  const base = Math.max(BOT_FIRE_RANGE, ctx.engageRange ?? 0);
  return {
    range: Math.max(hero ? base * 1.4 : base, SIGHT_M),
    beastRange: ctx.huntCreatures ? CREATURE_FIRE_RANGE : CREATURE_DEFENSE_M,
  };
}

/** Committed hunts collapse the awareness cone onto the quarry's
 *  bearing - engaged bots get flanked like humans do. */
function huntFocus(st: HuntState, pos: BotVec): BotVec | undefined {
  return st.hunt?.alive && dist3(pos, st.hunt.pos) < 60 ? st.hunt.pos : undefined;
}

/** Squad spot-report: a teammate's callout - commit to the nearest
 *  fresh spot in reach, the same "beacon without LOS" the thief already
 *  gets. Eye-line contacts and the thief beacon outrank it either way. */
function spotFallback(ctx: BrainCtx, pos: BotVec, best: BotEnemy | null, thief: BotEnemy | null): BotEnemy | null {
  if (best || thief) {return null;}
  return nearestSpot(ctx, pos);
}

/** Nothing in the eye line but the last contact still fresh: chase its
 *  last-seen spot for a few seconds - the ghost carries lastSeen, not
 *  the live pos, so it stays as legal as a human's memory. Dead targets
 *  never ghost (their corpse stops moving but the chase shouldn't
 *  follow it to the respawn). Blacklisted prey never ghost either -
 *  the escape kit beat the pursuit fair. */
function ghostTarget(st: HuntState, ctx: BrainCtx, pos: BotVec, now: number, next: BotEnemy | null): BotEnemy | null {
  if (next || !st.hunt?.alive) {return null;}
  if ((st.unreachUntil.get(st.hunt.id) ?? 0) > now) {return null;}
  if (now - st.lastSeenAt >= PURSUE_MS || dist3(pos, st.lastSeen) >= PURSUE_M) {return null;}
  return Object.assign({}, st.hunt, {pos: ghostPos(st, ctx, now),vel: Object.assign({}, st.leadVel)});
}

/** Feet-vs-eyes split: when there's no authored objective (flag mode's
 *  own lane), the headhunt hoard becomes the feet's objective so the
 *  gun can track a nearby threat while the walk stays on the carrier. */
function feetCtx(st: HuntState, ctx: BrainCtx, ectx: BrainCtx, now: number): BrainCtx {
  const objPos = ctx.objective ? null : carrierObjective(st, ectx, now);
  return objPos ? Object.assign({}, ctx, {objective: objPos}) : ctx;
}

/** Blacklist filter: prey that defeated the escape kit is invisible to
 *  acquisition for its window - chasing it again is the wall-grind loop
 *  the map exists to break. Dread sits next to it: a nemesis is equally
 *  invisible to *acquisition* - not to defense. Two exemptions keep it
 *  honest: brawl range (nobody ignores the man in their face) and hero
 *  (the desperate last stand doesn't pick its opponent). */
function filterPrey(st: HuntState, ctx: BrainCtx, pos: BotVec, now: number, hero: boolean): BrainCtx {
  const BRAWL_M = 25;
  if (st.unreachUntil.size === 0 && st.foeScore.size === 0) {return ctx;}
  const enemies = ctx.enemies.filter((e): boolean => (st.unreachUntil.get(e.id) ?? 0) <= now
    && (hero || dreadOf(st, e.id) < 2 || dist3(pos, e.pos) < BRAWL_M));
  if (st.unreachUntil.size > 6) {
    for (const [id, until] of st.unreachUntil) {if (until <= now) {st.unreachUntil.delete(id);}}
  }
  return Object.assign({}, ctx, {enemies});
}

/** Most-wounded scan: only contacts under 60% hp count, each must be
 *  meaningfully worse than the running pick (10% gap) - the hysteresis
 *  keeps the scan stable tick to tick. */
function mostWounded(seenAll: BotEnemy[], player: BotEnemy | null): BotEnemy | null {
  let bestHurt = player;
  for (const e of seenAll) {
    if (!e.alive) {continue;}
    const hp = e.hpFrac ?? 1;
    const bHp = bestHurt?.hpFrac ?? 1;
    if (hp < 0.6 && hp < bHp - 0.1) {bestHurt = e;}
  }
  return bestHurt;
}

/** FINISHER bias - humans finish the wounded: a bleeding contact
 *  outranks a healthy one a step closer. Stickiness keeps the pick:
 *  the current hunt only yields to a target meaningfully MORE wounded
 *  (25% hp gap), so the bot doesn't flicker mid-duel. */
function pickFinisher(st: HuntState, seenAll: BotEnemy[], player: BotEnemy | null): BotEnemy | null {
  if (seenAll.length <= 1) {return player;}
  const cur = st.hunt?.alive ? seenAll.find((e): boolean => e.id === st.hunt!.id) : undefined;
  const curHp = cur?.hpFrac ?? 1;
  const bestHurt = mostWounded(seenAll, player);
  if (bestHurt && (!cur || (bestHurt.hpFrac ?? 1) < curHp - 0.25)) {return bestHurt;}
  return player;
}

/** Eye-line contact memory refresh + opponent-model update - the
 *  tracker's running estimate drifts toward the newest read, never
 *  snaps to it. */
function noteSeen(st: HuntState, seen: BotEnemy, now: number): void {
  st.lastSeen = Object.assign({}, seen.pos);
  st.lastSeenVel = Object.assign({}, seen.vel);
  st.lastSeenAt = now;
  st.lastAimY = seen.aimY ?? CENTER_AIM_Y;
  const blend = st.leadId === seen.id ? 0.2 : 0.55;
  st.leadId = seen.id;
  st.leadVel.x += (seen.vel.x - st.leadVel.x) * blend;
  st.leadVel.y += (seen.vel.y - st.leadVel.y) * blend;
  st.leadVel.z += (seen.vel.z - st.leadVel.z) * blend;
}

export function pickHunt(st: HuntState, ctx: BrainCtx, pos: BotVec, now: number, mood: { hero: boolean; fearing: boolean }, pickGoal: (ctx: BrainCtx, pos: BotVec) => void): void {
  const { hero, fearing } = mood;
  // Armament reach widens acquisition for siege weapons - a mortar heavy
  // engages at ~95m where a chaingun medium still holds the duel band.
  // A Tribes eye line reaches across a midfield: bots acquire contacts
  // far past their duel band and close to it, like a human spotting a
  // skier two hills out. Commitment stays in pickDest - seeing isn't
  // chasing.
  const { range, beastRange } = acquisitionRange(ctx, hero);
  // Blacklist filter: prey that defeated the escape kit is invisible to
  // acquisition for its window - chasing it again is the wall-grind
  // loop this map exists to break. Dread sits next to it: a nemesis is
  // equally invisible to *acquisition* - not to defense. Two exemptions
  // keep it honest: brawl range (nobody ignores the man in their face)
  // and hero (the desperate last stand doesn't pick its opponent).
  const ectx = filterPrey(st, ctx, pos, now, hero);
  const seenAll: BotEnemy[] = [];
  // Committed hunts collapse the awareness cone onto the quarry's
  // bearing - engaged bots get flanked like humans do.
  const focus = huntFocus(st, pos);
  const { player, beast: bestBeast, playerD: bestD, beastD: bestBeastD } = scanVisible(ectx, pos, range, beastRange, seenAll, focus);
  st.seenEnemies = seenAll;
  // FINISHER bias - humans finish the wounded: a bleeding contact
  // outranks a healthy one a step closer. Stickiness keeps the pick:
  // the current hunt only yields to a target meaningfully MORE wounded
  // (25% hp gap), so the bot doesn't flicker mid-duel.
  const finisher = pickFinisher(st, seenAll, player);
  // In economy rooms, only an actual nearby player threat outranks
  // the harvest - otherwise the bot keeps farming past a firefight
  // across the map like a human focused on the score. In any mode a
  // creature on top of the bot is urgent: deal with what's biting.
  const best = bestBeast && (!finisher || bestD > THREAT_M || bestBeastD < CREATURE_URGENT_M) ? bestBeast : finisher;
  // The flag thief is the fallback hunt: a beacon-marked carrier is
  // legally trackable without LOS, but a bot only commits when it's
  // close enough to matter - farther out the objective goal still
  // walks it toward the carrier without it firing blind.
  // The flag thief is the fallback hunt: a beacon-marked carrier is
  // legally trackable without LOS, but a bot only commits when it's
  // close enough to matter - farther out the objective goal still
  // walks it toward the carrier without it firing blind.
  const thief = best ? null : thiefBeacon(ctx, pos);
  const next = best ?? thief ?? spotFallback(ctx, pos, best, thief);
  // Nothing in the eye line but the last contact is still fresh: chase
  // its last-seen spot for a few seconds - the ghost carries lastSeen,
  // not the live pos, so it stays as legal as a human's memory. Dead
  // targets never ghost (their corpse stops moving but the chase
  // shouldn't follow it to the respawn).
  const ghost = ghostTarget(st, ctx, pos, now, next);
  st.hunt = next ?? ghost;

st.huntTick += 1;
  // New contact starts the reaction clock - a human doesn't shoot the
  // instant a target enters the eye line. Stamped per id so losing the
  // eye line for a tick doesn't reset the nerves.
  if (next && !st.acquiredAt.has(next.id)) {
    st.acquiredAt.set(next.id, st.huntTick);
    if (st.acquiredAt.size > 6) {st.acquiredAt.delete(st.acquiredAt.keys().next().value!);}
  }
  // Eye-line + the flag beacon refresh the fire memory; a squad callout
  // only commits the hunt - otherwise a lingering spot refreshes
  // lastSeenAt forever and the bot hoses a frozen point through cover
  // (soak: posted defenders firing one hillside spot "for no reason").
  const seen = best ?? thief;
  if (seen) {noteSeen(st, seen, now);}
  // Feet-vs-eyes split: when there's no authored objective (flag mode's
  // own lane), the headhunt hoard becomes the feet's objective so the
  // gun can track a nearby threat while the walk stays on the carrier.
  const gctx = feetCtx(st, ctx, ectx, now);
  planFight(st, gctx, pos, best, fearing, pickGoal);
}

/** Killzone-style position pick: score a ring of candidate spots by
 *  LOS to the target, preferred range band, exposure to the rest of
 *  the enemy roster, and climbable ground. Standing still is candidate
 *  0 with an inertia bonus, so a good spot is kept instead of orbiting
 *  for orbit's sake. Returns null to hold position. */
export function pickFightPos(st: HuntState, ctx: BrainCtx, pos: BotVec, t: BotEnemy, prev?: BotVec | null): BotVec | null {
  // Fight where the drawn gun is lethal - a Flak brawler's ring closes
  // to ~10m, a rail holds its orbit. Weapon-blind hosts keep the
  // generic midpoint (Flak's ~60% FFA acc was an orbit at 17m where
  // the cone barely covers a capsule).
  const mid = ctx.preferredRange?.(dist3(pos, t.pos), t.hpFrac) ?? (st.orbitFar + st.orbitClose) * 0.5;
  const g0 = ctx.groundY(pos.x, pos.z);
  let bx = pos.x, bz = pos.z;
  let bs = scorePos(ctx, pos, pos, t, mid, g0) + 0.4;
  // The spot already committed gets a real margin: replanning every
  // think makes near-tied ring candidates flip-flop, and a dest that
  // zigzags ±10m reads to the watchdog as a pin the bot never escapes
  // (soak: defender churning fight spots around a stand, walking off
  // and back without ever settling). Beat the incumbent or keep it.
  if (prev) {
    const py = ctx.groundY(prev.x, prev.z);
    if (py - g0 <= 4) {
      // Commitment rule: the held spot must be clearly beaten to be
      // abandoned - a marginal challenger isn't worth a move (feet
      // churn, treadmill pins, shots interrupted). The margin is sized
      // to real score swings: LOS flips score ±3.5, range-band drift
      // ~0.8 over 10m - under 1.5 nothing meaningful changed.
      const s = scorePos(ctx, pos, { x: prev.x, y: py + BOT_EYE, z: prev.z }, t, mid, py) + 1.5;
      if (s > bs) { bs = s; bx = prev.x; bz = prev.z; }
    }
  }
  for (let i = 0; i < 12; i += 1) {
    const a = (i / 12) * Math.PI * 2;
    const cx = pos.x + Math.cos(a) * 10, cz = pos.z + Math.sin(a) * 10;
    const cy = ctx.groundY(cx, cz);
    if (cy - g0 > 4) {continue;} // can't stand there
    const s = scorePos(ctx, pos, { x: cx, y: cy + BOT_EYE, z: cz }, t, mid, cy);
    if (s > bs) { bs = s; bx = cx; bz = cz; }
  }
  if (Math.hypot(bx - pos.x, bz - pos.z) < 3) {return null;}
  return { x: bx, y: pos.y, z: bz };
}



/** Is this prey geometrically un-chaseable right now? Two shapes:
 *  - a perch above the jet-climb envelope (roof campers on bastion's
 *    towers - 20+m of sheer face the escape-jet can't scale);
 *  - a solid between us and the prey (wall, or a shield gate the
 *    OTHER team holds - passTeam honors who the pane lets through).
 *  Called only after the escape streaks prove the pin, so the cheap
 *  answer just has to be right in the already-stuck case. */
export function preyUnreachable(ctx: BrainCtx, pos: BotVec, prey: BotVec): boolean {
  if (prey.y - pos.y > 8) {return true;}
  if (!ctx.solids?.length) {return false;}
  return Boolean(segSolidHit(
    { x: pos.x, y: pos.y + 1, z: pos.z },
    { x: prey.x, y: prey.y + 1, z: prey.z },
    ctx.solids, ctx.solidIndex ?? undefined, ctx.team));
}

/** Volley pick: burst cadence + sloppy ballistic lead at lastSeen. */
/** Aim-error pipeline: suppression noise scaled by lead distance,
 *  beam-vs-snap tracking, the skill matrix, track convergence, the
 *  shooter's own motion across the line, and the flinch spike. Pure
 *  scalar refinement - every multiplier is commutative, so the stage
 *  order reads but does not bind. Returns the error budget plus the
 *  flight model the intercept solve downstream reuses. */
function computeAimErr(st: HuntState, ctx: BrainCtx, pos: BotVec, env: { d: number; memS: number; acq: number | undefined; now: number; hero: boolean; fearing: boolean }): { err: number; flight: number; fuse: number | undefined; ws: number | undefined } {
  const { d, memS, acq, now, hero, fearing } = env;
  void memS;
    // Suppressive fire is deliberately sloppy - noise, not hits. Hero
    // aim just stops being sloppy.
    const ws = ctx.weaponSpeed?.(d);
    // Hitscan (speed 0 - the lightning beam) has zero flight: no lead,
    // no flight-time error. Leading a beam is pure miss - soak showed
    // 2.5% FFA accuracy where Quake pros hold ~35% and Tribes-speed
    // tracking should run higher. The 60m/s fallback only exists for
    // hosts that can't report which gun is drawn.
    // Fuse-carriers (MRV) detonate at their clock, not on the body - the
    // waypoint IS the fuse pop, so lead and loft solve for where both the
    // shell and the target are at fuse time, not the crossing. A plain
    // intercept aim sends the carrier 40m past a close target and the
    // rain lands on empty ground.
    const fuse = ctx.weaponFuse?.(d);
    const flight = ws === 0 ? 0 : (fuse ?? d / (ws && ws > 0 ? ws : 60));
    // Scatter grows with how far ahead the bot must predict - the lead
    // distance itself (target speed × shell flight), not speed alone:
    // a 30m/s skier crosses 54m during a disc's 1.8s flight, and human
    // lead error scales as a fraction of that (soak: disc splash grazes
    // counted 48% "accurate" at 120-200m - every transit lane was a
    // kill envelope because AoE covered the whole miss budget).
    const leadDist = Math.hypot(st.lastSeenVel.x, st.lastSeenVel.y, st.lastSeenVel.z) * flight;
    let err = 0.5 + leadDist * 0.28 + d * 0.015 + flight * 0.4;
    // A held beam is a tracking task, not a snap: the error is a slow
    // drift off the target, not a fresh scatter per pull - half the
    // snap-aim budget (19% FFA acc at full scatter vs ~35% pro norms).
    if (ws === 0) {err *= 0.5;}
    let errScale = 1;
    if (hero) {errScale = 0.3;}
    else if (fearing) {errScale = 1.8;}
    err *= errScale;
    err *= st.jitter / (1 + st.skill.resolve * 1.2); // resolve = steady hand
    // The skill matrix: hosts that know which weapon will actually fire
    // report it via aimSkill - a snap phenom threads rails, a mortar
    // artist plants the stand, a potato sprays and prays.
    const vSpd = Math.hypot(st.lastSeenVel.x, st.lastSeenVel.y, st.lastSeenVel.z);
    const aimK = ctx.aimSkill?.(d, vSpd) ?? 1;
    err /= aimK;
    // TRACK CONVERGENCE - the lever that was missing. A human's error on a
    // target isn't per-shot scatter: it collapses the longer they stay
    // on him, because tracking is a solved problem, not a fresh guess.
    // Better trackers (higher axis) converge faster AND further - caps
    // at 3x off the per-shot budget so sustained aim never goes noiseless.
    const onTarget = st.huntTick - (acq ?? st.huntTick);
    err /= Math.min(3, 1 + onTarget * 0.04 * aimK);
    // The shooter's own motion: projectile velocity inheritance makes
    // shots ACROSS your line of travel the hardest (the impact point
    // drags sideways with you), while firing along your velocity is
    // actually easier - the shell inherits the speed and the lead
    // shrinks. Movement-phenom bots handle their own speed better.
    if (ctx.vel) {
      const ax = st.lastSeen.x - pos.x, az = st.lastSeen.z - pos.z;
      const ad = dirXZ(ax, az);
      const perp = Math.abs(ctx.vel.x * ad.z - ctx.vel.z * ad.x);
      const along = ctx.vel.x * ad.x + ctx.vel.z * ad.z;
      err *= 1 + (perp * 0.05) / Math.max(0.6, st.skill.movement) - Math.max(0, along) * 0.01;
    }
    // Getting shot throws the aim off - decaying spike, not a toggle.
    const hitAgo = now - st.lastHitAt;
    if (hitAgo < 800) {err *= 1 + (1 - hitAgo / 800) * 0.9;}
  return { err, flight, fuse, ws };
}

/** Trigger cadence: the finger follows the gun - chaingun streams,
 *  mortar picks moments. Hero resolve steadies the temper, fear
 *  tightens it. */
function resetCadence(st: HuntState, interval: number, hero: boolean, fearing: boolean): void {
  let temperScale = 1;
  if (hero) {temperScale = 0.65;}
  else if (fearing) {temperScale = 0.9;}
  st.fireT = (st.burstLeft > 0
    ? Math.max(interval, 0.25) + botRand() * 0.15
    : 0.8 + botRand() * 0.5) / (st.temper * (1 + st.skill.resolve * 0.9))
    * temperScale;
}

/** Fire gates: LOS-memory window, reaction clock, reach, cadence
 *  timer. Returns the sighting context when a shot is legal, null
 *  when any gate holds the trigger. */
function fireGates(st: HuntState, ctx: BrainCtx, pos: BotVec, now: number, dt: number): { memS: number; acq: number | undefined; d: number; hunt: NonNullable<HuntState['hunt']> } | null {
  const staleMs = now - st.lastSeenAt;
  const memS = Math.max(0, (staleMs - STALE_MS) / 1000);
  if (!st.hunt || staleMs > PURSUE_MS) {return null;}
  const acq = st.acquiredAt.get(st.hunt.id);
  // Hero resolve cuts the reaction clock: at full resolve the acquired
  // target is live in half the ticks - escalation at the READ site, not
  // the baked field (the hunt-state rolls are construction-time).
  if (acq !== undefined && st.huntTick - acq < st.reactTicks / (1 + st.skill.resolve * 1.5)) {return null;}
  const d = dist3(pos, memS > 0 ? st.hunt.pos : st.lastSeen);
  // Reach gate: a beam at 100m is a guaranteed whiff the ledger counts
  // - humans close instead of hosing air (FFA: LG acc 6.6% was mostly
  // shots past its 60m ray). Suppression-at-memory still fires.
  const reach = ctx.weaponRange?.(d);
  if (memS <= 0 && reach !== undefined && d > reach) { st.fireT = 0.5; return null; }
  st.fireT -= dt;
  if (st.fireT > 0) {return null;}
  return { memS, acq, d, hunt: st.hunt };
}

/** Self-splash read: a blast landing nearer me than him costs more
 *  than it earns - humans hold that disc, courage draws the exception.
 *  The lethal version: dying to take him down is a play, dying while
 *  he grazes is a waste. true = hold fire. */
function selfSplashHold(st: HuntState, ctx: BrainCtx, pos: BotVec, lead: { x: number; z: number }, aimPos: BotVec, d: number): boolean {
  const aoe = ctx.weaponAoe?.(d);
  if (!aoe || aoe.r <= 0) {return false;}
  const px = lead.x, pz = lead.z;
  const selfD = Math.hypot(px - pos.x, pz - pos.z);
  const foeD = Math.hypot(px - aimPos.x, pz - aimPos.z);
  if (selfD < aoe.r * 0.9 && selfD < foeD * 0.9 && botRand() > st.skill.courage) {
    st.fireT = 0.3;
    return true;
  }
  // Self-damage follows the same falloff the server applies (full in
  // the core, fading to the rim).
  const selfDmg = selfD < 3 ? aoe.dmg : aoe.dmg * Math.max(0, 1 - (selfD - 3) / Math.max(1, aoe.r - 3));
  const lethal = selfDmg >= (ctx.healthFrac ?? 1) * 120 * 0.8;
  if (lethal && selfD < aoe.r && foeD > selfD * 0.8 && botRand() > st.skill.courage) {
    st.fireT = 0.3;
    return true;
  }
  return false;
}

/** Muzzle-clearance probe: LOS proves the EYE line, but the shell
 *  leaves from +1.4m and launches lower - a lip right in front eats
 *  it ~3-5m out (the soak ledger's foe@120m impact@4m). Probe the
 *  unlifted segment at ~1m steps, solids included. */
function muzzleProbe(ctx: BrainCtx, pos: BotVec, aim: BotVec, d: number): boolean {
  const muzzle = { x: pos.x, y: pos.y + 1.4, z: pos.z };
  // Reach = splash radius + a stride's margin, not a constant: a lip
  // that pops the shell outside its own blast can't self-frag, and a
  // mortar-class splash reaches ~18m back (surviving pops read @17m).
  const aoeR = ctx.weaponAoe?.(d)?.r ?? 10;
  const splashReach = Math.min(d, aoeR + 6);
  const nearAim = {
    x: pos.x + ((aim.x - pos.x) / d) * splashReach,
    y: pos.y + ((aim.y - pos.y) / d) * splashReach,
    z: pos.z + ((aim.z - pos.z) / d) * splashReach,
  };
  // Raw march of the shell's own segment - the shared LOS sense lifts
  // its endpoints to eye height and declines to look inside 4m, which
  // is exactly the band the lip pops live in (impact@6m, foe@98m: a
  // sub-eye-height lip the lifted ray sailed over and the shell ate).
  // The shell flies the unlifted segment, so probe the unlifted
  // segment at ~1m steps, solids included - a wall eats it too.
  let blocked = false;
  const steps = Math.max(2, Math.ceil(splashReach));
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    // A lip is terrain ABOVE the ray: descending toward a foe's feet
    // skims the deck near the aim point and that is the shell doing
    // its job, not a block (flat-ground feet shots read "blocked" at
    // any graze tolerance and refused every volley).
    if (ctx.groundY(muzzle.x + (nearAim.x - muzzle.x) * t,
                    muzzle.z + (nearAim.z - muzzle.z) * t)
        >= muzzle.y + (nearAim.y - muzzle.y) * t + 0.3) { blocked = true; break; }
  }
  if (!blocked && ctx.solids?.length &&
      segSolidHit(muzzle, nearAim, ctx.solids, ctx.solidIndex ?? undefined, ctx.team)) {blocked = true;}
  return blocked;
}

/** Aim height solve: center-mass off the eye point, terrain-clamped
 *  so a grounded runner isn't predicted under the map; gravity-bent
 *  shells aim the drop back, fuse-carriers loft a fixed-time arc so
 *  the carrier's xz at the pop is over the led target. */
function solveAimY(st: HuntState, ctx: BrainCtx, pos: BotVec, aimPos: BotVec, env: { px: number; pz: number; d: number; leadFlight: number; flight: number; fuse: number | undefined; ws: number | undefined }): number {
  const { px, pz, d, leadFlight, flight, fuse, ws } = env;
  // `pos` is the eye point - the capsule's axis midpoint sits `aimY`
  // below it, so center-mass aim means the bolt crosses the fattest
  // legal radius even before its wake proxy grows.
  const py = Math.max(
    ctx.groundY(px, pz),
    // Zone-aim at the lead point's ground measured worse on the only
    // bench that shows it (FFA K/D 0.33 -> 0.20): a 3s fuse pops long
    // after the runner leaves, so mines only pay vs spot-holders.
    // Center-mass keeps the body-glue kill path live.
    aimPos.y + st.lastAimY + st.leadVel.y * leadFlight + 0.5 * GRAVITY * leadFlight * leadFlight,
  );
  // Gravity-bent shells drop by the same amount - aim the arc's
  // drop back so mortars don't land short.
  const drop = ctx.weaponGravity?.(d) && fuse === undefined ? -0.5 * GRAVITY * flight * flight : 0;
  // Fuse-carriers solve a fixed-time arc instead: muzzle speed is
  // constant, so only the carrier's HORIZONTAL waypoint at fuse is
  // placeable - loft vy so its xz at the pop is over the led target
  // (the rain then lands at ground under the burst).
  let ay = py + drop;
  if (fuse !== undefined) {
    const dxz = Math.hypot(px - pos.x, pz - pos.z);
    const w = ws && ws > 0 ? ws : 60;
    const vh = dxz / fuse;
    const vy = vh < w ? Math.sqrt(w * w - vh * vh) : 0;
    ay = pos.y + vy * fuse;
  }
  return ay;
}

export function pickFire(st: HuntState, dt: number, ctx: BrainCtx, pos: BotVec, now: number, mood: { hero: boolean; fearing: boolean }): BrainOut['fire'] {
  const { hero, fearing } = mood;
  // LOS memory: past STALE_MS the shot isn't blind amnesia - a human
  // keeps suppressing where the runner was heading. Fire stays legal on
  // the extrapolated ghost until the pursuit window itself expires,
  // with aim decaying by how long the eye line has been broken.
  const gate = fireGates(st, ctx, pos, now, dt);
  if (!gate) {return undefined;}
  const { memS, acq, d, hunt } = gate;
  // The trigger finger follows the gun: a chaingun streams long bursts,
  // a mortar picks its moments - same cadence rules the client enforces.
  const interval = ctx.fireInterval?.(d) ?? 0.45;
  if (st.burstLeft <= 0) {st.burstLeft = Math.max(2, Math.min(12, Math.round(3 / interval)));}
st.burstLeft -= 1;
  resetCadence(st, interval, hero, fearing);
  const ae = computeAimErr(st, ctx, pos, { d, memS, acq, now, hero, fearing });
  const { err: errRaw, flight, fuse, ws } = ae;
  let err = errRaw;
  // Humans under- and over-lead differently - per-bot skew on the
  // intercept so tracers don't all converge on the same math.
  const leadFlight = flight * st.leadSkew;
  // Memory shots aim at the drifting ghost (pickHunt keeps it walking
  // the lead model), not the frozen sighting point - and the error
  // budget grows with every second the target stays unseen.
  const aimPos = memS > 0 ? hunt.pos : st.lastSeen;
  err *= 1 + memS;
  // Ballistic intercept: the target keeps falling while the shell
  // travels - a skier mid-air arcs down, and a flat lead overshoots
  // high. Clamp at terrain so a grounded runner isn't predicted
  // under the map.
  // Lead off the opponent model, not the live velocity - a jinking
  // target's instant vel is already gone by the time the shell flies;
  // the lagged estimate is what a human's prediction actually tracks.
  const px = aimPos.x + st.leadVel.x * leadFlight;
  const pz = aimPos.z + st.leadVel.z * leadFlight;
  // Self-splash read: when the predicted blast lands closer to the
  // shooter than the target, the shot costs more than it earns - a
  // human holds that disc. Courage draws the exception: heroic bots
  // sometimes take the mutual-splash shot anyway.
  if (selfSplashHold(st, ctx, pos, { x: px, z: pz }, aimPos, d)) {return undefined;}
  const ay = solveAimY(st, ctx, pos, aimPos, { px, pz, d, leadFlight, flight, fuse, ws });
  const aim = {
    x: px + (botRand() - 0.5) * err,
    y: ay + (botRand() - 0.5) * err * 0.5,
    z: pz + (botRand() - 0.5) * err,
  };
  // Muzzle clearance: LOS proves the EYE line is open, but the shell
  // leaves from +1.4m and launches lower than the sightline - a lip
  // right in front eats it ~3-5m out, which is exactly the self-splash
  // the soak ledger showed (foe@120m, impact@4m). Only the first
  // meters decide that: a bump farther downrange just costs a miss -
  // and ballistic arcs clear lips a straight full-length ray would
  // flag, so probing the whole ray strangled fire volume for nothing.
  if (ctx.weaponSpeed?.(d) && !sharedEnv.noMuzzle) {
    if (muzzleProbe(ctx, pos, aim, d)) {
      st.fireT = 0.3;
      return undefined;
    }
  }
  return { targetId: hunt.id, aim };
}

/** Score one candidate position for the combat picker: LOS to the hunt
 *  target (a spot that can't see it is cover - mildly bad on offense),
 *  closeness to the preferred range band, exposure to every OTHER enemy
 *  that could see the spot, and how much vertical scrambling it needs. */
function scorePos(ctx: BrainCtx, self: BotVec, cand: BotVec, t: BotEnemy, mid: number, candGround: number): number {
  const dt = dist3(cand, t.pos);
  let s = losClear(ctx, cand, t.pos) ? 2 : -1.5;
  s -= Math.abs(dt - mid) * 0.08;
  for (const e of ctx.enemies) {
    if (!e.alive || e === t) {continue;}
    // A shooter past engagement range can't hold this spot down - skip
    // the march; the whole roster times a ring of candidates made this
    // the hunt stage's hot loop.
    if (dist3(cand, e.pos) >= BOT_FIRE_RANGE) {continue;}
    if (losClear(ctx, cand, e.pos)) {s -= 0.6;} // a second gun covers this spot
  }
  const selfG = ctx.groundY(self.x, self.z);
  s -= Math.abs(candGround - selfG) * 0.05;
  // A spot that only a hop+jet mount can reach costs the climb - pay it
  // when the target is up there (fighting for the deck you need anyway),
  // avoid it when the duel could happen on the flat (soak: duel picks
  // parked bots at the base of a dais lip they could never walk up).
  const tG = ctx.groundY(t.pos.x, t.pos.z);
  if (candGround - selfG > 2 && Math.abs(candGround - tG) > 1.5) {s -= 1.2;}
  return s;
}



/** Retreat: straight away from the shooter, folding toward the nearest
 *  body when one is near - suppression keeps them honest. */
export function retreatDest(ctx: BrainCtx, pos: BotVec, t: BotEnemy): BotVec {
  const ax = pos.x - t.pos.x, az = pos.z - t.pos.z;
  const al = dirXZ(ax, az);
  let rx = pos.x + al.x * 24, rz = pos.z + al.z * 24;
  let ally: BotVec | null = null;
  let ad = Infinity;
  for (const o of ctx.others ?? []) {
    const od = distSqXZ(pos, o);
    if (od < ad && od > 4) { ad = od; ally = o; }
  }
  if (ally && ad < 2500) { rx = (rx + ally.x) * 0.5; rz = (rz + ally.z) * 0.5; }
  // Spatial memory votes too: fold the escape toward the direction the
  // map says is quiet - running away blind lands in yesterday's graveyard.
  const q = ctx.imapQuietDir?.(pos);
  if (q) { rx += q.x * 12; rz += q.z * 12; }
  return { x: rx, y: pos.y, z: rz };
}
