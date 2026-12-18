/** Vitals echo lane - the server's continuous 2Hz health/liveness state
 *  for the local seat. Split from players.ts for the file ceiling.
 *
 *  Two truths converge here:
 *  - hp/armor: server-owned heal channels mutate them silently; adopt
 *    wholesale, with the drop-canary parking that convicts damage that
 *    no hit edge ever claimed.
 *  - liveness: kill/respawn EDGES are flavor, the echo is replicated
 *    STATE (Halo:Reach law). A lost edge across a reconnect flap used to
 *    diverge the seat until the 5s hash probe - the 2026-12-14 30s
 *    no-respawn deadlock. Freshness gates still protect reordering edges,
 *    but a continuous stream makes suppression self-limiting: every
 *    suppressed echo is followed by a fresher one half a second later,
 *    so escalation counts fast and convergence lands in ~1s worst case. */

import type { NetCtx } from './ctx.js';
import { inv } from '../../../../shared/invariants.js';

let vitalsKillSuppressed = 0;
let vitalsReviveSuppressed = 0;
let lastRespawnEchoAt = -Infinity;
let vitalsAdmitted = false;
let vitalsLivenessMs: number | undefined;

/** The owner vitals echo only exists after the server releases the spawn
 *  hold, so it is the client's exact admission edge for player-hash scope. */
export function resetVitalsAdmission(): void {
  vitalsAdmitted = false;
  vitalsLivenessMs = undefined;
  // New session = new serverMs epoch - pinning the old high-water mark
  // would reject the whole fresh echo stream as stale.
  lastHealthServerMs = -Infinity;
}
export function vitalsAdmission(): boolean { return vitalsAdmitted; }
/** Server tick-ms of the newest vitals liveness claim that disagreed with
 *  the local body. Hash validation uses it as causal evidence even when
 *  edge-loss suppression deliberately delays application. */
export function vitalsLivenessServerMs(): number | undefined { return vitalsLivenessMs; }

/** The respawn edge handler shares the suppression window via this stamp -
 *  an echo generated before a real respawn must not re-kill the seat. */
export function noteRespawnEdge(): void {
  lastRespawnEchoAt = performance.now();
}

function convergeVitalsLiveness(
  dead: boolean | undefined,
  pos: { x: number; y: number; z: number } | undefined,
  ctx: NetCtx,
): void {
  const { deps, networkManager } = ctx;
  const { logger } = deps;
  const player = deps.lazyPlayer();
  if (dead === undefined || dead === player.isDead) {
    vitalsKillSuppressed = 0;
    vitalsReviveSuppressed = 0;
    return;
  }
  if (dead) {
    // A respawn edge inside the window may still be the fresher truth in
    // flight - echoes generated before it are in the pipe too. The stream
    // self-corrects: post-respawn echoes carry dead=false, so suppression
    // cannot starve; the streak cap is belt-and-braces convergence law.
    if (performance.now() - lastRespawnEchoAt <= 1500) {
      vitalsKillSuppressed += 1;
      if (vitalsKillSuppressed < 4) {return;}
    }
    player.isDead = true;
    player.deadConfirmedByWire = true; // server echo IS wire truth - hits on this corpse must not un-die it
    player.health = 0;
    deps.lazyHud().hide();
    deps.lazyHud().setDeathOverlay(true);
    vitalsKillSuppressed = 0;
    logger.warn('[Vitals] local liveness converged: dead (server echo, kill edge lost)');
    return;
  }
  if (Date.now() - networkManager.lastHealthEventAt <= 1500) {
    vitalsReviveSuppressed += 1;
    if (vitalsReviveSuppressed < 3) {return;}
  }
  player.resetLifeState();
  vitalsReviveSuppressed = 0;
  if (pos && Number.isFinite(pos.x + pos.y + pos.z) && player.pos) {
    player.pos.set(pos.x, pos.y, pos.z);
    player.syncMovement();
    player.markTeleport();
  }
  deps.lazyHud().show();
  deps.lazyHud().setDeathOverlay(false);
  logger.warn('[Vitals] local liveness converged: revived (server echo, respawn edge lost)');
}

let lastSelfHitAt = 0;
const pendingHealthDrops: { health: number; at: number; pre: number }[] = [];
/** Reorder window scales with the measured round-trip: hit edges and
 *  vitals echoes race on different lanes, and at degraded tiers the
 *  reliable edge legitimately lands several hundred ms after the echo
 *  that overtook it - a fixed 300ms calibrated for clean links false-fired
 *  on every harsh-tier census row (10+/census, all reorder artifact).
 *  Floor stays 300 so clean-link sensitivity is unchanged. */
let hitExplainWindowMs = 300;
/** Fired canaries kept for 4s: if a hit edge eventually claims the same
 *  health value, the fire was extreme reorder (counted, not a defect);
 *  a fire nothing ever claims is the true damage-from-nowhere class.
 *  The census reads lateExplained vs fired to split artifact from signal. */
const firedDrops: { health: number; at: number }[] = [];
export const vitalsDropStats = { fired: 0, lateExplained: 0, maxLateMs: 0, staleRejected: 0 };
/** Newest applied serverMs for the hp channel - the echo is replicated
 *  STATE (same Halo:Reach law the liveness half already obeys), so a
 *  reordered stale copy must never write health backwards. Without the
 *  gate, jitter/blackout reordering reads as damage-from-nowhere drops
 *  AND rubber-bands the HUD hp at degraded tiers - the canary was
 *  measuring echo disorder, not damage. */
let lastHealthServerMs = -Infinity;

/** A hit edge explains any parked drop whose health matches (or
 *  undershoots) - the echo that raced it already applied the same value. */
function explainHealthDrops(health: number): void {
  const now = Date.now();
  for (let i = pendingHealthDrops.length - 1; i >= 0; i -= 1) {
    if (now - pendingHealthDrops[i].at < hitExplainWindowMs) {pendingHealthDrops.splice(i, 1);}
  }
  for (let i = firedDrops.length - 1; i >= 0; i -= 1) {
    if (now - firedDrops[i].at > 4000) {firedDrops.splice(i, 1); continue;}
    // The echo values quantize at the whole point - a late edge within
    // 1hp of the fired drop is the same damage instance landing late.
    if (Math.abs(firedDrops[i].health - health) <= 1) {
      vitalsDropStats.lateExplained += 1;
      vitalsDropStats.maxLateMs = Math.max(vitalsDropStats.maxLateMs, now - firedDrops[i].at);
      firedDrops.splice(i, 1);
    }
  }
}

/** Timeout sweep called from the echo path: any parked drop older than
 *  300ms was never explained by a hit edge - damage from nowhere. */
function sweepHealthDrops(logger: NetCtx['deps']['logger']): void {
  const now = Date.now();
  while (pendingHealthDrops.length > 0 && now - pendingHealthDrops[0].at > hitExplainWindowMs) {
    const d = pendingHealthDrops.shift()!;
    vitalsDropStats.fired += 1;
    firedDrops.push({ health: d.health, at: d.at });
    logger.warn(`yourHealth dropped hp ${d.pre} -> ${d.health} (no hit edge within ${Math.round(hitExplainWindowMs)}ms)`);
  }
}

/** The hit path stamps here - the echo reorder carve-outs read it. */
export function noteSelfHit(): void {
  lastSelfHitAt = Date.now();
  explainHealthDrops(0);
}

/** The hit path passes the post-hit health so late explanations can match
 *  the exact damage instance - 0 when the caller has no value (legacy). */
export function noteSelfHitHealth(health: number): void {
  lastSelfHitAt = Date.now();
  explainHealthDrops(health);
}

function noteVitalsAdmission(pos: { x: number; y: number; z: number } | undefined, meta: { inWorld?: boolean } | undefined): void {
  // New servers say exactly when the first position report admitted this
  // seat to the hash/world roster. Pre-inWorld servers cannot, so a
  // pos-bearing echo keeps the legacy approximation during rolling deploys.
  if (meta?.inWorld === true || (pos && meta?.inWorld === undefined)) {vitalsAdmitted = true;}
}

function noteVitalsLivenessClaim(player: { isDead: boolean }, dead: boolean | undefined, serverMs: number | undefined): void {
  if (dead !== undefined && dead !== player.isDead && serverMs !== undefined) {vitalsLivenessMs = serverMs;}
}

function admitHealthEcho(serverMs: number | undefined): boolean {
  if (serverMs === undefined) {return true;}
  // 30s+ regression = the server restarted under us (new epoch) - accept
  // as a fresh baseline rather than pinning rejection forever.
  if (serverMs < lastHealthServerMs && lastHealthServerMs - serverMs < 30_000) {
    vitalsDropStats.staleRejected += 1;
    return false;
  }
  lastHealthServerMs = serverMs;
  return true;
}

/** Wire the vitals echo handler: hp adoption + liveness convergence. */
export function wireVitals(ctx: NetCtx): void {
  const { deps, networkManager } = ctx;
  const { logger } = deps;
  // Server-healed hp (regen perk, mend channel, regen powerup) - arrives
  // at ~2Hz while a channel is live; adopt it wholesale, the server owns
  // these sources so its value can only ever be right.
  networkManager.onYourHealth = (health, armor, dead, pos, meta): void => {
    if (deps.world.playbackMode) {return;}
    // Only the continuous post-release echo carries pos; direct pickup/heal
    // echoes do not, so they cannot impersonate spawn admission.
    noteVitalsAdmission(pos, meta);
    const player = deps.lazyPlayer();
    noteVitalsLivenessClaim(player, dead, meta?.serverMs);
    convergeVitalsLiveness(dead, pos, ctx);
    // A NaN echo would silently poison HUD + regen math - the
    // 'hp=NaN' bug class lands here. Named, dropped.
    inv('wire-health-finite', Number.isFinite(health), { health });
    if (!Number.isFinite(health)) {return;}
    // The heal/regen channel should only ever raise hp - a drop means
    // some server-side resync is quietly writing health through the
    // wrong door, which is exactly the 'damage came from nowhere' tell.
    // Reorder carve-out: a self-hit within the last half second already
    // explains any drop - hits and echoes ride different lanes, so a
    // post-damage echo routinely overtakes the hit that caused it. Both
    // set health absolutely, so the reorder self-corrects; warning on it
    // is pure noise. Only an UNEXPLAINED drop is the real canary.
    hitExplainWindowMs = 300 + Math.min(900, networkManager.serverPingMs ?? networkManager.getPing() ?? 0);
    if (!admitHealthEcho(meta?.serverMs)) {return;}
    if (!player.isDead && health < player.health - 0.5 && Date.now() - lastSelfHitAt > hitExplainWindowMs + 200) {
      // Forward-reorder carve-out: echoes ride the fast lane, hit edges
      // the ordered one - when the echo wins the race the explaining hit
      // lands a few ms LATER, which the backward-looking window can't
      // see. Park the drop: a hit inside 300ms explains it silently;
      // only a drop no hit ever claims is the real canary.
      pendingHealthDrops.push({ health, at: Date.now(), pre: player.health });
    }
    sweepHealthDrops(logger);
    if (!player.isDead) {player.health = health;}
    if (armor !== undefined && Number.isFinite(armor)) {player.armor = armor;}
  };
}
