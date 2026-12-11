// Victim-side WYSIWYG probe: nearest shell of a shooter vs the victim's
// body at the instant damage landed - the victimhit scan, exact-match
// corpse machinery, and the big-reading warn. Extracted from players.ts
// when the measurement layer pushed it past the file-size ceiling.

import * as THREE from 'three';
import { urlParams } from '../../core/params.js';
import { getWeaponStats } from '../../../../shared/weapons.js';
import { noteVictimHitProx, nearestShellCorpse, corpseByShotId, corpseRingDebug, corpseRingEverHad, nearestBlastEvent, remoteDiedWithin } from '../parity.js';
import { spawnHitPair } from '../../effects/hitViz.js';
import { debugOverlaysOn } from '../../ui/hud/indicators.js';
import type { NetCtx } from './ctx.js';

/** Victim-side WYSIWYG probe: nearest shell of this shooter vs my body
 *  at the instant the damage landed. world.projectiles holds the REMOTE
 *  replicas (registry.byId is own shells only - scanning it measured
 *  nothing, the all-noshell victimhit population). Corpses cover the
 *  death-ordering gap: shells die AT the victim, so the destroy edge
 *  usually reaps the replica before the hit edge runs. */
let lastKbAt = -Infinity;
let lastRespawnAt = -Infinity;
/** Local-seat knockback/respawn clocks - players.ts wires the events. */
export function noteVictimhitKb(): void { lastKbAt = performance.now(); }
export function noteVictimhitRespawn(): void { lastRespawnAt = performance.now(); }
let lastWarnKey = '';
let lastWarnAt = 0;
let exactHits = 0;
let exactMisses = 0;

let victimScanCount = 0;
export function victimProxScan(deps: NetCtx['deps'], shooterId: string, pos: THREE.Vector3, localId?: string, hitShotId?: string, victimId?: string, hitLane?: string): void {
  // A pre-death hit edge trailing in AFTER the victim died and respawned
  // reads the full spawn teleport as a phantom 30-200m shell gap. Edges for
  // the killing hit itself arrive before the death edge, so the clock only
  // ever suppresses the trailing-artifact class.
  if (victimId && remoteDiedWithin(victimId, 1500)) {return;}
  // Hidden tabs never spawn the replicas this scan looks for (the
  // pileup fix) - scanning there convicts the gate itself as noshell.
  if (document.hidden) {return;}
  // The server emits hit BEFORE gone (HitLedger applies damage inline
  // during contact resolution; edgeGone follows), so at hit-edge time
  // the killing shell's corpse does not exist yet - exact-match missed
  // systematically and the scan fell back to nearest-live-shell garbage.
  // The measurement is scan-only, so defer it past the gone edge's
  // arrival; the victim anchor is captured NOW (hit time) since blast
  // shove displaces them within a frame or two.
  if (hitShotId) {
    const anchor = pos.clone();
    setTimeout((): void => {
      if (document.hidden) {return;}
      victimProxScanDeferred(deps, shooterId, anchor, localId, hitShotId, hitLane);
    }, 120);
    return;
  }
  victimProxScanDeferred(deps, shooterId, pos, localId, hitShotId, hitLane);
}

function victimProxScanDeferred(deps: NetCtx['deps'], shooterId: string, pos: THREE.Vector3, localId?: string, hitShotId?: string, hitLane?: string): void {
  victimScanCount += 1;
  if (victimScanCount <= 3 || victimScanCount % 25 === 0) {deps.logger.warn(`victimhit scan #${victimScanCount} shotId=${hitShotId ?? 'NONE'} shooter=${shooterId}`);}
  const scan = scanNearestShell(deps, shooterId, pos, hitShotId);
  // Blast-attributed noshell (mine trips) is correct-by-design - tag it
  // -2 so the census drops it instead of counting a replication gap.
  // -3 when the hit edge carries no shotId: melee/hitscan damage has no
  // shell by design, so a noshell scan there is measurement noise, not a
  // replication gap - only shotId-carrying hits can convict.
  // -4 when the shell never replicated here (interest-culled): neither a
  // replication gap nor a measurable quantity - excluded like -2/-3.
  // -5 for the fallback paths: only EXACT matches (the killing shell's own
  // corpse by shotId) can convict - nearest-corpse/live-shell fallbacks
  // measure random other shells of a spamming shooter (decomposition
  // probe: exact@6.4m healthy vs live@92.7m pure artifact).
  const noshellD = scan.neverReplicated === true ? -4 : scan.best === Infinity
    ? (!hitShotId ? -3 : nearestBlastEvent(pos.x, pos.y, pos.z) < 10 ? -2 : -1)
    : scan.src !== 'exact' ? -5
    : scan.best;
  noteVictimHitProx(noshellD, shooterId, scan.bestWt, scan.best === Infinity ? undefined : scan.src, hitLane);
  maybeWarnVictimHit(deps, shooterId, pos, scan, localId, hitLane);
  // Backquote debug viz: victim + hitting-shell centers joined by a line.
  // Exact corpse when the id matches, nearest otherwise - same chain the
  // scan uses, so the picture IS the measurement.
  if ((debugOverlaysOn() || urlParams.debug) && !deps.world.playbackMode) {
    const exactC = hitShotId ? corpseByShotId(shooterId, hitShotId, pos.x, pos.y, pos.z) : undefined;
    const c = exactC ?? nearestShellCorpse(shooterId, pos.x, pos.y, pos.z);
    const shellPos = c && c.x !== undefined ? new THREE.Vector3(c.x, c.y ?? 0, c.z ?? 0) : null;
    spawnHitPair(deps.lazyScene(), pos.clone(), shellPos);
  }
}

interface ShellScan { best: number; bestWt: number | undefined; src: string; shellCount: number; neverReplicated?: boolean }

function scanNearestShell(deps: NetCtx['deps'], shooterId: string, pos: THREE.Vector3, hitShotId?: string): ShellScan {
  let best = Infinity;
  let bestWt: number | undefined;
  let shellCount = 0;
  for (const p of deps.world.projectiles) {
    if (p.shooterId !== shooterId || p.dead) {continue;}
    shellCount += 1;
    // p.pos not rendered: truth stays in pos (Projectile.ts) while
    // rendered trails it by the interp delay - the 30-70m measurement
    // floor the truth-frame experiment convicted (rendered 21.6m vs
    // truth 3.7m on the same shell).
    const d = p.pos.distanceTo(pos);
    if (d < best) {best = d; bestWt = p.config.weaponType;}
  }
  // The corpse competes with live shells, not just backstops them: a
  // spamming shooter always has a fresh shell near their own muzzle, and
  // preferring it over the killing shell's corpse measured the WRONG
  // shell - the 54m victim-hit readings were exactly that artifact.
  let corpse = nearestShellCorpse(shooterId, pos.x, pos.y, pos.z);
  let src = 'live';
  // Exact-match first: the hit edge carries the killing shot's id, and
  // its corpse IS that shell - nearest-guessing on a spamming shooter
  // measures some random other bolt (the 70m wt3 artifact class).
  const exact = hitShotId ? corpseByShotId(shooterId, hitShotId, pos.x, pos.y, pos.z) : undefined;
  if (exact) {corpse = exact; src = 'exact'; exactHits += 1; if (exactHits <= 5 || exactHits % 50 === 0) {deps.logger.warn(`victimhit exact-match #${exactHits} rendered=${exact.d.toFixed(1)}m truth=${exact.td !== undefined ? exact.td.toFixed(1) + 'm' : 'n/a'}`);}}
  else if (hitShotId) {exactMisses += 1; if (exactMisses === 1 || exactMisses % 50 === 0) {deps.logger.warn(`victimhit exact-miss #${exactMisses}/${victimScanCount} shot=${hitShotId} ${corpseRingDebug(hitShotId)} hits=${exactHits}`);}}
  // Interest-tier asymmetry on the SHELL side: distant shells never
  // replicate here at all, yet their hit edges broadcast regardless -
  // the ring never held the id (distinct from eviction, which leaves
  // stale entries). Scanning for them can only measure garbage.
  const neverReplicated = !exact && hitShotId !== undefined && !corpseRingEverHad(hitShotId);
  const corpseD = corpse ? (corpse.td ?? corpse.d) : Infinity;
  if (corpse && corpseD < best) {best = corpseD; bestWt = corpse.wt; if (src !== 'exact') {src = 'corpse';}}
  return { best, bestWt, src, shellCount, neverReplicated };
}

function attributeShellSrc(shooterId: string, localId: string | undefined, pos?: THREE.Vector3): string {
  // Attribution before alarm: environment damage (falls, hazards) never
  // has a shell; self-splash lives in the own-registry this scan can't
  // see. Both are correct-by-design, not replication gaps.
  if (shooterId === 'environment') {return 'env';}
  if (localId !== undefined && shooterId === localId) {return 'self';}
  // Deployable blasts (mine trips) pay damage with no shell in flight -
  // correct-by-design, not a replication gap. The mine radius (~6m) plus
  // victim motion inside the edge transit bounds the honest distance.
  if (pos && nearestBlastEvent(pos.x, pos.y, pos.z) < 10) {return 'blast';}
  return 'none';
}

function maybeWarnVictimHit(deps: NetCtx['deps'], shooterId: string, pos: THREE.Vector3, scan: ShellScan, localId?: string, hitLane?: string): void {
  let { best, bestWt, src } = scan;
  if (best === Infinity) {src = attributeShellSrc(shooterId, localId, pos);}
  // Decompose big readings: corpse-sourced = shell genuinely died far
  // from me (WYSIWYG break); live-sourced = no corpse in window, we
  // measured a random in-flight shell (instrument artifact, not feel).
  // Melee classifier: a hit from a shooter inside arm's reach with no
  // shell anywhere is melee, not a replication gap - melee never spawns
  // a projectile, so src=none is correct-by-design there.
  const rp = deps.world.remotePlayers.get(shooterId);
  const shooterD = rp ? rp.pos.distanceTo(pos) : -1;
  const me = deps.lazyPlayer();
  const spd = me.vel ? Math.hypot(me.vel.x, me.vel.z) : 0;
  // A splash hit at the blast envelope edge reads d = aoeRadius by design -
  // the shell died at blast center, the victim stands at the rim. Only a
  // corpse reading beyond radius + rewind budget + margin is a true break.
  const aoe = bestWt !== undefined ? (getWeaponStats(bestWt)?.aoeRadius ?? 0) : 0;
  // Multi-stage carriers (MRV airburst bomblets, RemoteRailgun mid-flight
  // rail discharge) detonate their damage stage AWAY from the carrier
  // corpse - corpse distance is meaningless for them, correct-by-design.
  // wt29 MRVBomblet too: sub-munition fans share the parent's shotId, so
  // exact-match can attribute the carrier's airburst corpse (meters away)
  // instead of the bomblet's own contact-pop - unreliable by design.
  if (bestWt === 24 || bestWt === 28 || bestWt === 29) {return;}
  const thresh = Math.max(2, aoe + spd * 0.35 + 2);
  if (!(best > thresh && (src === 'corpse' || src === 'exact')) && !(best === Infinity && shooterD >= 0 && shooterD > 5)) {return;}
  // A knockback edge in the last 400ms flung the body before the scan -
  // blast shoves move corpses 10-30m, so those readings are artifact.
  // Same for a recent respawn: pos is the new spawn, not the hit site
  // (a late edge of a pre-death hit scanning post-respawn reads as the
  // full spawn teleport - the 30-200m exact/corpse tail). Suppress both.
  const kbMs = Math.round(performance.now() - lastKbAt);
  const rsMs = Math.round(performance.now() - lastRespawnAt);
  if (kbMs < 400 || rsMs < 600) {return;}
  // Cluster bursts (MRV rain) land several near-identical edges in the same
  // ms - one warn per distinct reading, not six copies of it.
  const key = `${src}${bestWt}${Math.round(best)}`;
  if (key === lastWarnKey && performance.now() - lastWarnAt < 1500) {return;}
  lastWarnKey = key;
  lastWarnAt = performance.now();
  // kb/rs clocks are the LOCAL player's - meaningless for passive scans of
  // remote victims (prints Infinity). Shown as '-' there; they only inform
  // the own-victim scan path.
  const kbBit = Number.isFinite(kbMs) ? `${kbMs}ms` : '-';
  const rsBit = Number.isFinite(rsMs) ? `${rsMs}ms` : '-';
  deps.logger.warn(`victimhit-big d=${best.toFixed(1)}m src=${src} lane=${hitLane ?? '-'} wt=${bestWt} myspd=${spd.toFixed(1)} shooter=${shooterId} shells=${scan.shellCount} shooterD=${shooterD.toFixed(1)} kb=${kbBit} rs=${rsBit}`);
}
