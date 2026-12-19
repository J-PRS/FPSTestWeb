// Prediction-parity ledger - the complaint box for "client predicted X,
// server did Y". Settle points call noteMiss(kind, detail) when a wire
// truth disagrees with a local prediction; the alt+Q dump prints a
// census line plus the recent miss rows, so "my shot flew but the gem
// snapped back" is a named counter, not a vibe.
// Claims already have their own ledger (claimLedger.ts); this covers the
// predictions that have no claim behind them (blast knocks, pickup
// rests, self-shove echoes).

import { glitch, registerDiag } from '../core/fxDiag.js';
import { shellObsLines } from '../projectiles/shellObs.js';
import { consumeGhostClaim, paintCensus } from './ghostClaim.js';
import { vitalsDropStats } from './net/vitals.js';
import { ChildLogger } from '../core/Logger.js';
import { WEAPONS, WeaponType, serverSimmed } from '../../../shared/weapons.js';
import { hitRadiusAt } from '../../../shared/combat.js';

const logger = new ChildLogger('Parity');

const MAX_ROWS = 24;
const rows: { kind: string; detail: string; ageMs: number }[] = [];
const counts = new Map<string, number>();
const stamps = new Map<string, number>();
let total = 0;

/** The denominator half of the ledger: stamp once per prediction a kind
 *  can miss on, and the dump prints misses/stamps - a mispredict RATE,
 *  not a raw count. A climbing rate is the regression signal. */
export function parityStamp(kind: string): void {
  stamps.set(kind, (stamps.get(kind) ?? 0) + 1);
}

/** Shared kb-echo settle horizon: a remote-blast echo rides
 *  shooter-transit + our-transit, so the consume/expiry window must
 *  cover ~2·RTT + adjudication, not a flat 700 - at ~350ms RTT the echo
 *  lands ~900ms out and a 700ms expiry reports a false kb-echo.
 *  msSinceLiveRx stretches the window through wire silence so a stall
 *  delays (not refuses) the echo. */
export { noteBlastEvent, nearestBlastEvent } from './blastEvents.js';

export function kbEchoHorizon(rttMs: number, msSinceLiveRx: number): number {
  // Floor 1600 not 1000: the knockback echo rides the volatile journal lane,
  // whose batch flush adds ~1s AFTER the shell's destroy - prod WS at ~40ms
  // RTT still landed echoes at 1008-1450ms (5/5 past the old floor). The
  // stretch term only covers wire silence, not a busy lane.
  return Math.max(1600, rttMs * 2 + 300) + Math.min(Math.max(0, msSinceLiveRx - 100), 2000);
}

export function parityMiss(kind: string, detail: Record<string, unknown>): void {
total += 1;
  counts.set(kind, (counts.get(kind) ?? 0) + 1);
  rows.push({ kind, detail: JSON.stringify(detail), ageMs: Math.round(performance.now()) });
  if (rows.length > MAX_ROWS) {rows.splice(0, rows.length - MAX_ROWS);}
  // High-frequency kinds that spam the console with expected misses
  // (nugrest = pickup resting-place settles - every gem landing in a
  // headhunt room is one). Still counted in the glitch census + dump
  // rows; just not worth a console line per occurrence. A divergence
  // past the designed-correction band (~7m, see Nugget.serverRest) is
  // NOT the quiet class - it keeps the loud path so mirror-math bugs
  // still surface.
  if (kind === 'nugrest' && (detail.dM as number) <= 7) {glitch(`parity-${kind}`, detail, true); return;}
  // glitch() rate-limits the console line (3/kind then 1-in-100) - a parity
  // miss is rare and exactly what the complaint feed exists for, so emit a
  // WARN of our own whenever the limiter swallowed the GLITCH line. When
  // the line DID emit it already carries the full payload - echoing it
  // here double-printed every census entry.
  const payload = JSON.stringify(detail);
  if (!glitch(`parity-${kind}`, detail)) {
    logger.warn(`[GLITCH:parity-${kind}] ${payload}`);
  }
}

// Damage-echo expectations - in authority-sim rooms a predicted hit is
// feedback-only (numbers, hitmarker, predicted bars) with NO claim behind
// it: the claim ledger can't see it, so a server-side whiff reads as
// "my hit landed but did no damage". Stamp each predicted remote hit;
// a playerHit/kill naming the same victim confirms it, ~RTT of silence
// counts it as a ghost hit.
type DmgEcho = { victim: string; dmg: number; wt?: number; shotId?: string | null; at?: { x: number; y: number; z: number }; vWire?: { x: number; y: number; z: number }; vSpd?: number; vWireAgeMs?: number; vSim?: boolean; vCap?: boolean; t: number };
const dmgEchoes: DmgEcho[] = [];

/** Compact ring of stamp/confirm verdict events (cap 30) - the Alt+Q
 *  dump pairs these with dmgPaintLog to name the double-paint lane. */
export const hitvisRing: { kind: string; victim: string; shotId?: string | null; lane?: string; pending?: number; cap?: number; lag?: number; rg?: number; t: number }[] = [];
function ringHitvis(e: { kind: string; victim: string; shotId?: string | null; lane?: string; pending?: number; cap?: number; lag?: number; rg?: number }): void {
  hitvisRing.push({ ...e, t: performance.now() });
  if (hitvisRing.length > 30) {hitvisRing.shift();}
}
// Wire hit/kill that landed BEFORE its prediction stamp - the server
// shell outran the local replica, so handlePlayerHit found no pending
// echo and the contact the replica paints a beat later would stamp an
// entry that can never confirm. A short satisfy-ahead window keeps the
// ordering inversion from counting as a ghost miss. Keyed victim|shotId
// plus a victim-only slot mirroring confirmDamageEcho's fallback.
const preConfirmed = new Map<string, number>();
// Replication context captured when the unpainted confirm arrived. The
// noPaint expiry happens seconds later; without this snapshot a victim-
// starvation artifact and a true unpainted hit are indistinguishable.
type PreConfirmProbe = VictimProbe & { lane?: string };
const preConfirmProbe = new Map<string, PreConfirmProbe>();
const preConfirmWt = new Map<string, number>();
const PRECONFIRM_MS = 3000;

function dropPreconfirm(key: string): void {
  preConfirmed.delete(key);
  preConfirmProbe.delete(key);
  preConfirmWt.delete(key);
}

function preconfirmWindowMs(key: string): number {
  const wt = preConfirmWt.get(key);
  const ttlMs = wt === undefined ? 0 : (WEAPONS[wt]?.maxLifetime ?? 0) * 1000;
  // The grace is causal shell lifetime, not a flat clock: a Longbow arrow
  // can legally be in flight for 8s, so a 3s ordering grace manufactured
  // noPaint phantoms before the painted contact could exist.
  return Math.max(PRECONFIRM_MS, Math.min(ttlMs + 1000, 10_000));
}

function preconfirmFresh(key: string, now: number): boolean {
  const t = preConfirmed.get(key);
  return t !== undefined && now - t <= preconfirmWindowMs(key);
}

function noPaintClass(shotId: string | undefined): string {
  if (!shotId) {return 'noshell';}
  const tomb = shellTombstones.get(shotId);
  if (tomb) {return `corpse:${tomb.pop ?? 'exp'}${tomb.shellAge === undefined ? '' : `:${tomb.shellAge.toFixed(1)}s`}`;}
  return shellBirths.has(shotId) ? 'inflight' : 'noshell';
}

function noPaintProbeFields(probe: PreConfirmProbe | undefined): { lane?: string; cap?: number; lag?: number; rg?: number } {
  if (!probe) {return {};}
  return {
    lane: probe.lane,
    cap: probe.atCap ? 1 : undefined,
    lag: probe.viewLagMs,
    rg: Number(probe.rgGap.toFixed(1)),
  };
}

function countNoPaintReplication(probe: PreConfirmProbe | undefined): void {
  if (!probe) {return;}
  if (probe.atCap) {parityProbes.hitvisNoPaintCap = (parityProbes.hitvisNoPaintCap ?? 0) + 1;}
  if (probe.rgGap >= 5) {parityProbes.hitvisNoPaintWide = (parityProbes.hitvisNoPaintWide ?? 0) + 1;}
}

function countNoPaintClass(cls: string): void {
  if (cls.startsWith('corpse')) {parityProbes.hitvisNoPaintCorpse = (parityProbes.hitvisNoPaintCorpse ?? 0) + 1;}
  else if (cls === 'inflight') {parityProbes.hitvisNoPaintInflight = (parityProbes.hitvisNoPaintInflight ?? 0) + 1;}
  else {parityProbes.hitvisNoPaintNoshell = (parityProbes.hitvisNoPaintNoshell ?? 0) + 1;}
}

function expirePreconfirm(key: string): void {
  const probe = preConfirmProbe.get(key);
  dropPreconfirm(key);
  parityProbes.hitvisPhantom = (parityProbes.hitvisPhantom ?? 0) + 1;
  parityProbes.hitvisNoPaint = (parityProbes.hitvisNoPaint ?? 0) + 1;
  const split = key.lastIndexOf('|');
  const victim = key.slice(0, split);
  const shotId = key.slice(split + 1) || undefined;
  // Phantom forensics: corpse = a replica flew and died without ever
  // painting this victim (flight-divergence class); noshell = no
  // replica ever existed (spawn-edge lifecycle/loss class). The two
  // classes have completely different fixes, and the aggregate count
  // was hiding which one the degraded-net cases actually are.
  const cls = noPaintClass(shotId);
  ringHitvis({ kind: `noPaint-${cls}`, victim, shotId, ...noPaintProbeFields(probe) });
  countNoPaintReplication(probe);
  countNoPaintClass(cls);
  noteNoPaintWt(shotId);
}

function expirePreconfirms(now = performance.now()): void {
  for (const [k, t] of preConfirmed) {
    if (now - t <= preconfirmWindowMs(k)) {continue;}
    expirePreconfirm(k);
  }
}

// Victim-state probe at hit-confirm time: is the victim's interp starved
// (atCap - extrapolating beyond feed), how stale is their render, and how
// far the rendered body sits from the validation ghost AT THE MOMENT the
// server credits the hit. This is the WYSIWYG-foundation audit: the whole
// rewind doctrine assumes render ≈ delayed truth; capped interp breaks it.
type VictimProbe = { atCap: boolean; viewLagMs: number; rgGap: number };
let victimProbeFn: ((victim: string) => VictimProbe | null) | null = null;
export function bindVictimProbe(fn: (victim: string) => VictimProbe | null): void { victimProbeFn = fn; }
let probeN = 0, probeCap = 0, probeRgSum = 0, probeRgMax = 0, probeLagSum = 0;
export function victimProbeStats(): { n: number; cap: number; rgAvg: number; rgMax: number; lagAvg: number } {
  return { n: probeN, cap: probeCap, rgAvg: probeN ? probeRgSum / probeN : 0, rgMax: probeRgMax, lagAvg: probeN ? probeLagSum / probeN : 0 };
}
// Server payment-lane counters (localhost dev only): /admin/diag carries
// the room health map - which LANE each hit paid through (strict geometry
// vs painted-slack vs arc-tube). The dump line is the lane attribution the
// client can never see on its own. Polled in the background, cached here.
let laneCache: Record<string, number> | null = null;
let lanePollAt = 0;
export function bindServerLanePoller(serverHttpBase: () => string | null): void {
  const tick = (): void => {
    if (Date.now() - lanePollAt < 5000) {return;}
    lanePollAt = Date.now();
    const base = serverHttpBase();
    if (!base || !base.includes('localhost')) {return;}
    fetch(`${base}/admin/diag?key=devdemo`, { signal: AbortSignal.timeout(2000) })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        const rooms = (j as { health?: Record<string, Record<string, number>> } | null)?.health;
        if (!rooms) {return;}
        const merged: Record<string, number> = {};
        for (const counters of Object.values(rooms)) {
          for (const [k, v] of Object.entries(counters)) {
            if (k.startsWith('shot.') || k.startsWith('ghost')) {merged[k] = (merged[k] ?? 0) + v;}
          }
        }
        laneCache = merged;
      })
      .catch(() => undefined);
  };
  setInterval(tick, 5000);
}
export function serverLaneStats(): Record<string, number> | null { return laneCache; }

// Replica youth at echo adoption: how much older the server believes
// the shell is vs the local prediction when the first echo lands.
// Positive mean = the phantom engine's last unknown measured in the
// shooter's own client, not the harness.
let echoYouthSum = 0, echoYouthN = 0, echoYouthMax = 0;
export function noteEchoYouth(youthMs: number): void {
  echoYouthSum += youthMs; echoYouthN += 1;
  if (youthMs > echoYouthMax) {echoYouthMax = youthMs;}
}
export function echoYouthStats(): { avg: number; n: number; max: number } {
  return { avg: echoYouthN ? echoYouthSum / echoYouthN : 0, n: echoYouthN, max: echoYouthMax };
}

function sampleVictimProbe(victim: string): void {
  const s = victimProbeFn?.(victim);
  if (!s) {return;}
  probeN += 1;
  if (s.atCap) {probeCap += 1;}
  probeRgSum += s.rgGap; probeRgMax = Math.max(probeRgMax, s.rgGap);
  probeLagSum += s.viewLagMs;
}
// Where each of MY shells actually detonated server-side (projectileDestroyed
// wire point), keyed by shotId - the fate half of the ghost-hit question.
// An unconfirmed echo + a fate far from the painted contact = trajectory
// divergence (server spawned/flight differed); an echo with NO fate = the
// server shell never even ran - intent lost, spawn refused, or its destroy
// never arrived.
// Fan pulls register N server shells under ONE shotId (the pull nonce) -
// keep every fate so the verdict picks the pellet nearest the predicted
// contact; last-write-wins read a sibling pellet ~70m away as divergence.
const shellFates = new Map<string, { ats: { x: number; y: number; z: number; hit?: boolean }[]; t: number }>();

// WYSIWYG measure: at the moment the client registers a hit on a victim,
// how far apart were shell center and victim center ON SCREEN - and how
// far apart their collider edges (negative = overlap). This is the
// perception-truth number: a hit paying at edge distance +3m is the
// "clearly missing yet hitting" class, no server log needed.
export const wysiwygHits: { center: number; edge: number; wt?: number; victim: string }[] = [];
export function noteWysiwygHit(center: number, edge: number, victim: string, wt?: number): void {
  wysiwygHits.push({ center: Number(center.toFixed(2)), edge: Number(edge.toFixed(2)), victim, wt });
  if (wysiwygHits.length > 40) {wysiwygHits.shift();}
}

// What JP actually sees, measured at the moment each server-confirmed hit
// lands: how far the victim's RENDERED model trails its wire truth. This
// is the visual-discrepancy channel - a hit that pays while the victim
// model sits meters from where the server tested it reads as "clearly
// missing yet hitting" no matter how correct the rewind math is.
export const wireHitGaps: { gap: number; spd: number; victim: string; predicted: boolean; along: number; air: boolean }[] = [];
export function noteWireHitGap(gap: number, spd: number, victim: string, predicted: boolean, along = 0, air = false): void {
  wireHitGaps.push({ gap: Number(gap.toFixed(2)), spd: Number(spd.toFixed(1)), victim, predicted, along: Number(along.toFixed(2)), air });
  if (wireHitGaps.length > 40) {wireHitGaps.shift();}
}

// Victim-side WYSIWYG: when a hit lands on ME, how far was the nearest
// live shell replica of that shooter from my body ON MY SCREEN. Big
// values are the victim-side wide-hit feel - damage arriving from a
// shell visibly elsewhere. -1 rows mean no live shell of the shooter
// was in the registry at all (destroy-edge race or replication cull) -
// itself diagnostic: the hitting shell already snapped+deleted before
// the hit edge landed.
export const victimHitProx: { d: number; shooter: string; wt?: number; iwt?: number; sa?: number; sm?: boolean; ep?: boolean; eh?: boolean; es?: number; ct?: number; cb?: number; td?: number; ro?: number; hl?: string; br?: number; bd?: number; gd?: number; src?: string; q?: boolean; lane?: 'self' | 'remote'; vc?: string; vr?: number; sc?: string }[] = [];
export function noteVictimHitProx(row: { d: number; shooter: string; wt?: number; iwt?: number; sa?: number; sm?: boolean; ep?: boolean; eh?: boolean; es?: number; ct?: number; cb?: number; td?: number; ro?: number; hl?: string; br?: number; bd?: number; gd?: number; src?: string; q?: boolean; lane?: 'self' | 'remote'; vc?: string; vr?: number; sc?: string }): void {
  const { d, shooter, wt, iwt, sa, sm, ep, eh, es, ct, cb, td, ro, hl, br, bd, gd, src, q, lane, vc, vr, sc } = row;
  victimHitProx.push({ d: Number(d.toFixed(2)), shooter, wt, iwt, sa, sm, ep, eh, es, ct, cb, td, ro, hl, br, bd: bd !== undefined && Number.isFinite(bd) ? Number(bd.toFixed(2)) : undefined, gd, src, q, lane, vc, vr, sc });
  // Bot-heavy rooms generate several hits/sec; 40 rows covered only the
  // last few seconds and evicted the sparse exact measurements a census
  // exists to capture. Rows are small - keep a minute-scale window.
  if (victimHitProx.length > 256) {victimHitProx.shift();}
}

function victimEpochJudgeable(v: VictimHitRow): boolean {
  // Splash damage is evaluated against the victim's tick-end state even
  // though the shell's terrain contact has an intra-tick fraction; only
  // direct-contact payment lanes may demand exact-epoch reconstruction.
  if (v.ct !== undefined && v.hl === undefined) {return false;} // terminal kind ambiguous without the payment lane
  const directLane = v.hl === 'body' || v.hl === 'wake' || v.hl === 'topup';
  return v.ct === undefined || !directLane ? v.ep === true : v.eh === true;
}

function victimhitRemoteJudgeable(v: VictimHitRow): boolean {
  if (v.sm !== true) {return false;}
  // A massive render/wire split marks a teleport/correction discontinuity;
  // interpolating across it is not victim truth even inside a 50ms bracket.
  if ((v.vr ?? 0) > 25) {return false;}
  return victimEpochJudgeable(v);
}

type VictimHitRow = typeof victimHitProx[number];
/** Rows that measure victim-side hit geometry rather than a lifecycle,
 *  attribution, or frame-stall artifact. Probes must use this same gate:
 *  counting q rows convicts render stalls the hit edge did not cause. */
export function victimhitJudgeable(v: VictimHitRow): boolean {
  if (v.d === -2 || v.d === -3 || v.d === -4 || v.d === -5 || v.d === -6 || v.q === true) {return false;}
  // Remote-victim conviction requires covered server-time truth. sampleAt
  // extrapolation can manufacture meters of victim error under a wire gap;
  // swept-contact rows additionally require the exact intra-tick epoch,
  // not merely the tick endpoint.
  return v.lane === 'remote' ? victimhitRemoteJudgeable(v) : true;
}
/** Legitimate victim-vs-blast/shell separation the raw census must not
 *  count as divergence: splash-radius geometry plus the server's rewind
 *  gap. This uses the base weapon radius because the hit edge does not
 *  carry the shooter's perk-scaled radius on older edges; `br` is the
 *  authoritative final radius when the server stamped it. Treat missing
 *  `br` as a classified approximation, not a server adjudication replay. */
function victimhitLegitGap(v: Pick<VictimHitRow, 'wt' | 'sa' | 'gd' | 'hl' | 'br'>): number {
  const row = v.wt === undefined ? undefined : WEAPONS[v.wt];
  const aoe = v.br ?? row?.aoeRadius ?? 0;
  // d is shell-center-to-capsule-surface distance, so the direct-contact
  // budget is the wake/body envelope rather than raw eye meters. Missing
  // shell age uses the fully-grown hitMax rather than convicting unknowns.
  const contact = row === undefined ? 0 : Math.max(row.bodyRadius ?? 0, hitRadiusAt(v.wt, v.sa ?? Number.POSITIVE_INFINITY));
  // body/wake/topup payments claim direct shell contact: splash radius
  // cannot excuse their terminal truth. Splash/legacy rows keep the aoe
  // budget because a shell correctly detonating nearby is still WYSIWYG.
  const direct = v.hl === 'body' || v.hl === 'wake' || v.hl === 'topup';
  return (direct ? contact : Math.max(aoe, contact)) + Math.max(0, v.gd ?? 0);
}
export function victimhitShellExcess(v: VictimHitRow): number {
  return Math.max(0, v.d - victimhitLegitGap(v));
}
export function victimhitBlastExcess(v: VictimHitRow): number | undefined {
  return v.bd === undefined ? undefined : Math.max(0, v.bd - victimhitLegitGap(v));
}

// Shell corpse ring: shells die AT the victim, so the destroy echo
// reaps the replica before the hit edge processes - scanning only live
// shells measures nothing (the all-noshell victimhit population). The
// corpse's rendered death position IS the shell's last on-screen spot,
// which is exactly what the wide-hit probe wants.
interface ShellCorpse { x: number; y: number; z: number; shooter: string; wt?: number; at: number; shotId?: string | null; serverId?: string | null; shellAge?: number; renderOff?: number; pop?: string; tx?: number; ty?: number; tz?: number; contactT?: number; contactBackMs?: number }
const shellCorpses: ShellCorpse[] = [];
/** Long-retention death tombstones keyed by shotId (10s) - the phantom
 *  classifier asks 'did a replica of this shot EVER exist' at preconfirm
 *  expiry 3s after the hit edge, far past the 128-ring's eviction horizon
 *  under cluster spam. The corpse ring answers WHERE it died; this
 *  answers WHETHER it died. */
const shellTombstones = new Map<string, { pop?: string; shellAge?: number; at: number }>();
/** Shell BIRTHS keyed by shotId - with tombstones this splits the phantom
 *  taxonomy three ways at preconfirm expiry: no birth = the shot's replica
 *  never even spawned (id mismatch or spawn-path hole), birth-but-no-tomb
 *  = still in flight or died unrecorded (timing/fuse class), tomb = the
 *  replica lived and died without painting (true divergence class). */
const shellBirths = new Map<string, number>();
export function noteShellBirth(shotId: string | null | undefined, serverId?: string | null): void {
  if (!shotId) {return;}
  const now = performance.now();
  shellBirths.set(shotId, now);
  if (serverId && serverId !== shotId) {shellBirths.set(serverId, now);}
  if (shellBirths.size > 512) {
    const cutoff = now - 10_000;
    for (const [k, t] of shellBirths) {if (t < cutoff) {shellBirths.delete(k);}}
  }
}
type ShellCorpseMatch = { d: number; wt?: number; x?: number; y?: number; z?: number; corpseAgeMs?: number; shellAge?: number; renderOff?: number; pop?: string; tx?: number; ty?: number; tz?: number; contactT?: number; contactBackMs?: number };
type ShellCorpseMeta = { shellAge?: number; renderOff?: number; pop?: string; truth?: { x: number; y: number; z: number }; contactT?: number; contactBackMs?: number };
function noteShellTombstone(shotId: string | null | undefined, serverId: string | null | undefined, meta: ShellCorpseMeta | undefined): void {
  if (!shotId) {return;}
  shellTombstones.set(shotId, { pop: meta?.pop, shellAge: meta?.shellAge, at: performance.now() });
  if (serverId && serverId !== shotId) {shellTombstones.set(serverId, { pop: meta?.pop, shellAge: meta?.shellAge, at: performance.now() });}
  if (shellTombstones.size <= 512) {return;}
  const cutoff = performance.now() - 10_000;
  for (const [k, t] of shellTombstones) {if (t.at < cutoff) {shellTombstones.delete(k);}}
}

export function noteShellCorpse(shooter: string | null | undefined, wt: number | undefined, pos: { x: number; y: number; z: number }, shotId?: string | null, serverId?: string | null, meta?: ShellCorpseMeta): void {
  if (!shooter) {return;}
  shellCorpses.push({ x: pos.x, y: pos.y, z: pos.z, shooter, wt, at: performance.now(), shotId, serverId, shellAge: meta?.shellAge, renderOff: meta?.renderOff, pop: meta?.pop, tx: meta?.truth?.x, ty: meta?.truth?.y, tz: meta?.truth?.z, contactT: meta?.contactT, contactBackMs: meta?.contactBackMs });
  // 128, not 48: the ring is global across ALL shooters while the exact-
  // match window is 400ms - under cluster spam (flak 9-pellet bursts,
  // chaingun streams, several bots) 48 slots cycle inside the window and
  // evict the killing shell's corpse before its hit edge arrives. The
  // exact-miss forensic (fresh=0 stale=0) cannot distinguish evicted
  // from never-recorded; this kills the eviction half of the hypothesis.
  if (shellCorpses.length > 128) {shellCorpses.shift();}
  noteShellTombstone(shotId, serverId, meta);
}

/** Nearest fresh corpse of `shooter` to a point - undefined when none
 *  died within the window (a hit edge trailing its destroy by more
 *  than ~400ms is beyond the measurement's meaning anyway). */
export function corpseByShotId(shooter: string, shotId: string, px: number, py: number, pz: number, maxAgeMs = 400): ShellCorpseMatch | undefined {
  const now = performance.now();
  // Nearest match, not first: fan pulls share ONE shotId across every
  // pellet, so first-in-ring reads a sibling that died anywhere on the
  // map as the exact match (the 362m 'exact' victimhit artifact). The
  // shellFates map learned this first; same fix shape.
  let best: ShellCorpseMatch | undefined;
  for (const c of shellCorpses) {
    if (c.shooter !== shooter || (c.shotId !== shotId && c.serverId !== shotId) || now - c.at > maxAgeMs) {continue;}
    const d = Math.hypot(c.x - px, c.y - py, c.z - pz);
    if (!best || d < best.d) {best = { d, wt: c.wt, x: c.x, y: c.y, z: c.z, corpseAgeMs: now - c.at, shellAge: c.shellAge, renderOff: c.renderOff, pop: c.pop, tx: c.tx, ty: c.ty, tz: c.tz, contactT: c.contactT, contactBackMs: c.contactBackMs };}
  }
  return best;
}

/** Miss forensics: is the id absent entirely, present-but-stale, or
 *  present under a different shooter? Each cause has a different fix. */
export function corpseRingDebug(shotId: string, maxAgeMs = 400): string {
  const now = performance.now();
  let fresh = 0; let stale = 0;
  for (const c of shellCorpses) {
    if (c.shotId !== shotId && c.serverId !== shotId) {continue;}
    if (now - c.at > maxAgeMs) {stale += 1;} else {fresh += 1;}
  }
  return `ring=${shellCorpses.length} fresh=${fresh} stale=${stale}`;
}

export function nearestShellCorpse(shooter: string, px: number, py: number, pz: number, maxAgeMs = 400): ShellCorpseMatch | undefined {
  const now = performance.now();
  let best: ShellCorpseMatch | undefined;
  for (const c of shellCorpses) {
    if (c.shooter !== shooter || now - c.at > maxAgeMs) {continue;}
    const d = Math.hypot(c.x - px, c.y - py, c.z - pz);
    if (!best || d < best.d) {best = { d, wt: c.wt, x: c.x, y: c.y, z: c.z, corpseAgeMs: now - c.at, shellAge: c.shellAge, renderOff: c.renderOff, pop: c.pop, tx: c.tx, ty: c.ty, tz: c.tz, contactT: c.contactT, contactBackMs: c.contactBackMs };}
  }
  return best;
}

export function expectDamageEcho(victim: string, dmg: number, o: { wt?: number; shotId?: string | null;
  at?: { x: number; y: number; z: number }; vWire?: { x: number; y: number; z: number }; vSpd?: number; vWireAgeMs?: number; vSim?: boolean; vCap?: boolean } = {}): void {
  const { wt, shotId, at, vWire, vSpd, vWireAgeMs, vSim, vCap } = o;
  (window as unknown as { __hitvisEvent?: (e: Record<string, unknown>) => void }).__hitvisEvent?.({ kind: 'stamp', victim, dmg, wt, shotId, at, vWire, vSpd, t: performance.now() });
  ringHitvis({ kind: 'stamp', victim, shotId });
  parityProbes.echoesStamped += 1;
  // Its wire confirm already landed (ordering inversion) - satisfied
  // before the stamp exists.
  const now0 = performance.now();
  const pk = `${victim}|${shotId ?? ''}`;
  if (preconfirmFresh(pk, now0) || preconfirmFresh(`${victim}|`, now0)) {
    // One confirm satisfies one stamp - drop both keys either way.
    dropPreconfirm(pk);
    dropPreconfirm(`${victim}|`);
    parityProbes.echoesConfirmed += 1;
    parityProbes.hitvisPainted = (parityProbes.hitvisPainted ?? 0) + 1;
    return;
  }
  // A multi-part blast stamps once per sub-shell on the same victim - a
  // ClusterBomb fans into ~5 bomblets (wt:22, no shotId) that each splash
  // the same player. That's ONE predicted outcome: if the queue held five
  // entries, one wire hit confirmed a single splice and the other four
  // expired as false ghost-misses. Merge same victim+wt+shotId stamps.
  const shotKey = shotId ?? null;
  const prev = dmgEchoes.find((e): boolean => e.victim === victim && e.wt === wt && (e.shotId ?? null) === shotKey);
  if (prev) {
    prev.dmg += dmg;
    prev.t = performance.now(); // verdict window rides the last stamp
  } else {
    parityStamp('dmg-echo');
    stampCensus.stamps += 1;
    dmgEchoes.push({ victim, dmg, wt, shotId, at, vWire, vSpd, vWireAgeMs, vSim, vCap, t: performance.now() });
    if (dmgEchoes.length > 32) {dmgEchoes.shift();}
  }
}

export const stampCensus = { stamps: 0 };

// Victim+instant of the last stamp-consuming confirm: lethal hits arrive
// as TWO wire edges (playerHit + playerKill) for one logical hit - the
// second edge finding no stamp isn't evidence of unpainted credit, it's
// the duplicate. Short window: the edges travel in the same flush.
const recentConfirmed = new Map<string, number>();

type RemoteProbeEntity = { position?: { x: number; y: number; z: number }; pos?: { x: number; y: number; z: number }; wirePosition?: { x: number; y: number; z: number }; vel?: { x: number; y: number; z: number; length(): number }; velocity?: { x: number; y: number; z: number; length(): number }; viewLagMs?: number; renderDelayMs?: number; wirePingMs?: number; armorClass?: string; isDead?: boolean; feetY?: number };

function probeVec(v: { x: number; y: number; z: number } | undefined): { x: number; y: number; z: number } | undefined {
  return v === undefined ? undefined : { x: v.x, y: v.y, z: v.z };
}

function probeVictim(victim: string): RemoteProbeEntity | undefined {
  return (window as unknown as { __test?: { world?: { remotePlayers?: Map<string, RemoteProbeEntity> } } }).__test?.world?.remotePlayers?.get(victim);
}

function pendingEchoProbe(victim: string): Record<string, unknown>[] {
  return dmgEchoes.filter((e): boolean => e.victim === victim).map((e): Record<string, unknown> => ({ shotId: e.shotId, wt: e.wt, dmg: e.dmg, at: e.at, vWire: e.vWire, age: performance.now() - e.t }));
}

function emitConfirmProbe(victim: string, shotId: string | null | undefined, lane: string | undefined): void {
  const rpVic = probeVictim(victim);
  const vv = rpVic?.vel ?? rpVic?.velocity;
  const event: Record<string, unknown> = { kind: 'confirm', victim, shotId, lane, t: performance.now() };
  event.vicPos = probeVec(rpVic?.pos ?? rpVic?.position);
  event.vicWire = probeVec(rpVic?.wirePosition);
  event.vicVel = probeVec(vv);
  event.vicSpd = vv?.length();
  event.vicViewLagMs = rpVic?.viewLagMs;
  event.vicRenderDelayMs = rpVic?.renderDelayMs;
  event.vicWirePingMs = rpVic?.wirePingMs;
  event.vicCls = rpVic?.armorClass;
  event.vicDead = rpVic?.isDead;
  event.pending = pendingEchoProbe(victim);
  (window as unknown as { __hitvisEvent?: (e: Record<string, unknown>) => void }).__hitvisEvent?.(event);
}

function consumeExpiredEcho(victim: string, shotId?: string | null): boolean {
  const now = performance.now();
  for (let i = expiredEchoes.length - 1; i >= 0; i -= 1) {
    if (now - expiredEchoes[i]!.at > EXPIRED_ECHO_MEMORY_MS) {expiredEchoes.splice(i, 1);}
  }
  let i = shotId ? expiredEchoes.findIndex((e): boolean => e.victim === victim && (e.shotId ?? null) === shotId) : -1;
  if (i === -1) {i = expiredEchoes.findIndex((e): boolean => e.victim === victim && (shotId == null || e.shotId == null));}
  if (i === -1) {return false;}
  expiredEchoes.splice(i, 1);
  counts.set('dmg-echo', Math.max(0, (counts.get('dmg-echo') ?? 0) - 1));
  total = Math.max(0, total - 1);
  parityProbes.hitvisLateConfirm = (parityProbes.hitvisLateConfirm ?? 0) + 1;
  ringHitvis({ kind: 'late-confirm', victim, shotId, lane: 'late' });
  return true;
}

function consumePendingEcho(victim: string, shotId?: string | null): boolean {
  let i = shotId ? dmgEchoes.findIndex((e): boolean => e.victim === victim && (e.shotId ?? null) === shotId) : -1;
  if (i === -1) {i = dmgEchoes.findIndex((e): boolean => e.victim === victim && (shotId == null || e.shotId == null));}
  if (i === -1) {return false;}
  parityProbes.echoesConfirmed += 1;
  parityProbes.hitvisPainted = (parityProbes.hitvisPainted ?? 0) + 1;
  recentConfirmed.set(victim, performance.now());
  if (recentConfirmed.size > 64) {
    const cutoff = performance.now() - 5000;
    for (const [k, t] of recentConfirmed) {if (t < cutoff) {recentConfirmed.delete(k);}}
  }
  dmgEchoes.splice(i, 1);
  return true;
}

export function voidDamageEchoShot(shotId: string, verdict: string): number {
  let n = 0;
  for (let i = dmgEchoes.length - 1; i >= 0; i -= 1) {
    if ((dmgEchoes[i]!.shotId ?? null) !== shotId) {continue;}
    ringHitvis({ kind: `void-${verdict}`, victim: dmgEchoes[i]!.victim, shotId });
    dmgEchoes.splice(i, 1);
    n += 1;
  }
  for (const k of preConfirmed.keys()) {
    if (k.endsWith(`|${shotId}`)) {dropPreconfirm(k);}
  }
  if (n > 0) {
    parityProbes.echoesVoided = (parityProbes.echoesVoided ?? 0) + n;
    parityProbes.hitvisVerdictVoid = (parityProbes.hitvisVerdictVoid ?? 0) + n;
  }
  return n;
}

function rememberPreconfirm(victim: string, shotId: string | null | undefined, lane: string | undefined, now: number, wt?: number): void {
  const key = `${victim}|${shotId ?? ''}`;
  preConfirmed.set(key, now);
  if (wt === undefined) {preConfirmWt.delete(key);} else {preConfirmWt.set(key, wt);}
  const probe = victimProbeFn?.(victim);
  if (probe) {preConfirmProbe.set(key, { ...probe, lane });}
  // The victim-only key must not let shot B's confirm pre-satisfy shot
  // A's later stamp - only an unlabeled confirm is shot-agnostic.
  if (shotId == null) {
    preConfirmed.set(`${victim}|`, now);
    if (wt === undefined) {preConfirmWt.delete(`${victim}|`);} else {preConfirmWt.set(`${victim}|`, wt);}
    if (probe) {preConfirmProbe.set(`${victim}|`, { ...probe, lane });}
  }
  expirePreconfirms(now);
}

export function confirmDamageEcho(victim: string, shotId?: string | null, lane?: string, wt?: number): void {
  if (shotId != null) {consumeGhostClaim(victim, shotId);}
  emitConfirmProbe(victim, shotId, lane);
  ringHitvis({ kind: 'confirm', victim, shotId, lane, pending: dmgEchoes.filter((e): boolean => e.victim === victim).length });
  sampleVictimProbe(victim);
  // hitvis verdict: this confirm either retires a prediction stamp
  // (painted - the screen showed the hit first, splash included) or
  // lands with none pending. Stampless confirms go to preConfirmed for
  // the ordering-inversion grace; ones that expire still unmatched are
  // phantoms - damage the screen never predicted. phantom 0 = GOOD.
  // Shot-aware consume: multiple pending echoes on one victim (fan
  // bursts, fast re-shots) must not let a stray confirm eat the wrong
  // stamp - prefer the shotId match. A confirm tagged to a different
  // shot may only settle an UNLABELED stamp: a labeled echo belongs to
  // its own shell, and letting shot B's wire hit retire shot A's
  // pending verdict is how whiffed direct hits went silent in dumps.
  if (consumePendingEcho(victim, shotId)) {return;}
  if (consumeExpiredEcho(victim, shotId)) {
    parityProbes.echoesConfirmed += 1;
    parityProbes.hitvisPainted = (parityProbes.hitvisPainted ?? 0) + 1;
    recentConfirmed.set(victim, performance.now());
    return;
  }
  if (lane === 'topup') {
    // A top-up is the second payment edge of one logical direct hit:
    // the splash partial already proved contact server-side. When the
    // splash edge won the race it may have consumed the stamp hundreds
    // of milliseconds earlier, so absence here is partition/ordering,
    // never unpainted damage. If the stamp is still present the exact
    // consume above still retires it, covering a lost splash edge.
    parityProbes.hitvisTopup = (parityProbes.hitvisTopup ?? 0) + 1;
    ringHitvis({ kind: 'topup-part', victim, shotId, lane });
    return;
  }
  const now = performance.now();
  // Phantom birth classification: a stamp for this victim exists but the
  // shotId disagrees = bind artifact (same paint, wrong key) - the screen
  // DID show it, the metric would lie. No stamp for the victim at all =
  // true overshoot, server credited what the screen never painted.
  if ((recentConfirmed.get(victim) ?? -Infinity) > performance.now() - 400) {
    // Duplicate edge of an already-painted logical hit - not evidence.
    parityProbes.hitvisDupeEdge = (parityProbes.hitvisDupeEdge ?? 0) + 1;
    return;
  }
  // Unpainted or not, the first edge of this victim's hit is now counted -
  // the kill-edge twin of the same logical hit reads as the dupe below.
  recentConfirmed.set(victim, performance.now());
  if (dmgEchoes.some((e): boolean => e.victim === victim)) {
    parityProbes.hitvisBindMiss = (parityProbes.hitvisBindMiss ?? 0) + 1;
  } else {
    // Ordering inversion is not yet an unpainted hit: the server edge
    // can outrun the local replica contact by a frame or two. Count the
    // inversion separately; only grace expiry convicts it as noPaint.
    parityProbes.hitvisOrd = (parityProbes.hitvisOrd ?? 0) + 1;
  }
  rememberPreconfirm(victim, shotId, lane, now, wt);
}

/** Telemetry audit: did a prediction stamp precede this wire hit? */
export function hasPendingEcho(victim: string): boolean {
  return dmgEchoes.some((e): boolean => e.victim === victim);
}

// ShotIds whose echo expired before a fate landed - a fate arriving into
// this set means 'none' was a timing false-positive (fuse still burning),
// not a truly dead intent.
const expiredShots = new Map<string, number>();

// Echoes whose verdict horizon expired during congestion still deserve a
// late confirmation: the server can retro-pay a painted hit seconds after
// the client gave up waiting, and counting that confirm as unpainted
// damage turns correct networking into a false ghost-hit verdict.
const expiredEchoes: { victim: string; shotId?: string | null; at: number }[] = [];
const EXPIRED_ECHO_MEMORY_MS = 15_000;

// Wire death times per victim - the server skips dead targets in the
// AOE sweep entirely (no refuse, no hit): a painted contact on a corpse
// can never confirm, so dying-around-the-stamp voids the verdict rather
// than proving a miss.
const victimDiedAt = new Map<string, number>();
export function noteVictimDeath(victim: string): void {
  victimDiedAt.set(victim, performance.now());
  if (victimDiedAt.size > 64) {const now = performance.now(); for (const [k, t] of victimDiedAt) {if (now - t > 60_000) {victimDiedAt.delete(k);}}}
}
export function noteVictimRespawn(victim: string): void { victimDiedAt.delete(victim); }

// Deployable blast events (mine trips, server-owned booms) - they pay
// damage with NO shell in flight, so the victimhit scan reads them as
// phantom replication gaps without this attribution ring.


// Cone-divergence voids: bloomBindResync proves at echo bind when the
// server's drawn dir disagrees with the predicted cone - every paint
// stamped under the predicted cone was geometrically false (the victim
// was never under the server cone), so the echo can never prove a
// registration miss. Void, don't count: unpaid must mean the server
// refused a TRUE paint.
const coneDivergedShots = new Map<string, number>();
// Own-shot weapon memory: the wire confirm carries no weaponType, so
// the noPaint/phantom decomposition reads the wt off the shotId fired
// here. Fan pulls share one nonce - fine, the wt is shared too.
const shotWtMap = new Map<string, number>();
export function noteShotWt(shotId: string | undefined, wt: number | undefined): void {
  if (shotId === undefined || wt === undefined) {return;}
  shotWtMap.set(shotId, wt);
  if (shotWtMap.size > 256) {
    // FIFO-ish hygiene: drop the oldest quarter in one pass.
    const drop = [...shotWtMap.keys()].slice(0, 64);
    for (const k of drop) {shotWtMap.delete(k);}
  }
}
/** Weapon memory for a shot nonce, own or wire-echoed. Victimhit uses
 *  this only as attribution context; hit edges themselves carry no wt. */
export function wtForShot(shotId: string | undefined): number | undefined {
  return shotId === undefined ? undefined : shotWtMap.get(shotId);
}
/** Weapon-type decomposition for the unpainted-but-credited class:
 *  blast weapons at the envelope rim are benign taxonomy; DIRECT weapons
 *  unpainted are the true anti-WYSIWYG violation. */
export const noPaintByWt = new Map<string, number>();
function noteNoPaintWt(shotId: string | null | undefined): void {
  const wt = shotId ? shotWtMap.get(shotId) : undefined;
  const key = wt === undefined ? '?' : wtTag(wt);
  noPaintByWt.set(key, (noPaintByWt.get(key) ?? 0) + 1);
}

export function noteConeDivergence(shotId: string): void {
  coneDivergedShots.set(shotId, performance.now());
  if (coneDivergedShots.size > 64) {
    const now = performance.now();
    for (const [k, t] of coneDivergedShots) {if (now - t > 15_000) {coneDivergedShots.delete(k);}}
  }
}

// Soak-visible counters - the pilot harness reads these to tell
// "intent never ran" from "destroy never arrived" without a packet dump.
export const parityProbes: {
  fatesSeen: number; echoesStamped: number; echoesConfirmed: number;
  hitvisPainted?: number; hitvisPhantom?: number;
  hitvisBindMiss?: number; hitvisNoPaint?: number; hitvisNoPaintCorpse?: number; hitvisNoPaintNoshell?: number; hitvisNoPaintInflight?: number; hitvisNoPaintCap?: number; hitvisNoPaintWide?: number; hitvisDupeEdge?: number; hitvisOrd?: number; hitvisLateConfirm?: number; hitvisTopup?: number; hitvisVerdictVoid?: number;
  destroysSeen: number; deadOnArrival: number; trajUnbound?: number; trajBounced?: number; trajSelf?: number; trajHit?: number; echoesVoided?: number; keyframesSeen?: number; keyframeUnbound?: number; keyframeDeadLate?: number; msgSeen: Record<string, number>;
  victimScanTotal?: number; victimScanLaneYes?: number; victimScanLaneNo?: number;
  /** Bind-time birth divergence: how far the authority's echo re-seated
   *  the predicted shell (spliceM) and the velocity mismatch it adopted
   *  (dvM). THE decomposition probe for birth-vs-drift divergence. */
  bindSplices?: number; bindSpliceSum?: number; bindSpliceMax?: number;
  bindAlongSum?: number; bindLatSum?: number;
} = { fatesSeen: 0, echoesStamped: 0, echoesConfirmed: 0, destroysSeen: 0, deadOnArrival: 0, msgSeen: {} };

const recentBinds: { splice: number; dv: number; wt?: number; shot?: string; sa?: number; ce?: number; la?: number; bw?: number; alS?: number; et?: number; co?: number }[] = [];
/** reanchorToEcho reports each owned-shell bind: how far the server's
 *  birth record moved the prediction. splice ~0 + dv ~0 = births agree
 *  (divergence is post-bind physics/measurement); big splice/dv = the
 *  birth inputs themselves differ (origin/aim/inherit). */
export function noteBindSplice(splice: number, dv: number, wt?: number, shot?: string, along?: number, probe?: { sa?: number; ce?: number; la?: number; bw?: number; alS?: number; et?: number; co?: number }): void {
  parityProbes.bindSplices = (parityProbes.bindSplices ?? 0) + 1;
  parityProbes.bindSpliceSum = (parityProbes.bindSpliceSum ?? 0) + splice;
  parityProbes.bindSpliceMax = Math.max(parityProbes.bindSpliceMax ?? 0, splice);
  // Directional decomposition: along-track splice = birth-TIME error
  // (shell ahead/behind on its own arc); lateral = origin/velocity error.
  // The two failure classes need different fixes, so count them apart.
  if (along !== undefined) {
    parityProbes.bindAlongSum = (parityProbes.bindAlongSum ?? 0) + along;
    parityProbes.bindLatSum = (parityProbes.bindLatSum ?? 0) + Math.sqrt(Math.max(0, splice * splice - along * along));
  }
  recentBinds.push({ splice: Number(splice.toFixed(1)), dv: Number(dv.toFixed(1)), wt, shot, sa: probe?.sa, ce: probe?.ce, la: probe?.la, bw: probe?.bw, alS: probe?.alS, et: probe?.et, co: probe?.co });
  if (recentBinds.length > 5) {recentBinds.shift();}
}

// My shells' replica-vs-fate distances - offM as a population, not just
// the misses' detail. A replica standing N meters from the server's
// detonation point when the gone edge lands is the trajectory-divergence
// census: the tail (p95) is the honest number a ghost-hit rate lives on.
const trajDivs: number[] = [];
// Wire-hit-flagged samples: body contacts live in server-truth space
// ~a render-epoch ahead of the replica's stale capsules, so their gap
// measures target lag - kept measurable but out of the world-contact
// p50 that names real arc error.
const trajHitDivs: number[] = [];
// Per-weapon split of the same samples - an aggregate p50 can't tell a
// healthy bolt (0.5m) from a drifting disc (8m); the dump names the
// offenders instead of averaging them away.
const trajByWt = new Map<number, number[]>();
const trajRing: { d: number; wt?: number; age: number; sa: number; bind: number; self: number; mir: number; al?: number; lat?: number; dva?: number; dvl?: number }[] = [];
export function trajRecent(): readonly { d: number; wt?: number; age: number; sa: number; bind: number; self: number; mir: number; al?: number; lat?: number; dva?: number; dvl?: number }[] { return trajRing; }
// Outlier context - a 100m+ replica-vs-fate gap classifies differently
// if the replica already self-detonated (its own contact vs the wire's)
// than one still mid-flight at fate arrival (early server kill).
interface TrajDiv { d: number; al?: number; lat?: number; wt?: number; selfPopped?: boolean; age?: number; boundAt?: number; srvAge?: number; mirrored?: boolean; hit?: boolean; dva?: number; dvl?: number }

function trajRow(t: TrajDiv): { d: number; wt?: number; age: number; sa: number; bind: number; self: number; mir: number; al?: number; lat?: number; dva?: number; dvl?: number } {
  const { age, srvAge, boundAt } = t;
  return { d: Number(t.d.toFixed(1)), wt: t.wt, age: age === undefined ? -1 : Number(age.toFixed(2)), sa: srvAge === undefined ? -1 : Number(srvAge.toFixed(2)), bind: Number(boundAt!.toFixed(2)), self: t.selfPopped ? 1 : 0, mir: t.mirrored ? 1 : 0,
    al: t.al === undefined || t.al < 0 ? undefined : Number(t.al.toFixed(1)), lat: t.lat === undefined || t.lat < 0 ? undefined : Number(t.lat.toFixed(1)),
    dva: t.dva === undefined ? undefined : Number(t.dva.toFixed(1)), dvl: t.dvl === undefined ? undefined : Number(t.dvl.toFixed(1)) };
}

/** A hit-confirmed shell's divergence is its own population - measured
 *  off the contact point the wire actually scored, not a painted miss. */
function noteTrajHit(d: number): void {
  trajHitDivs.push(d);
  if (trajHitDivs.length > 64) {trajHitDivs.shift();}
  parityProbes.trajHit = (parityProbes.trajHit ?? 0) + 1;
}

function noteTrajWt(wt: number, d: number): void {
  const a = trajByWt.get(wt) ?? [];
  a.push(d);
  if (a.length > 32) {a.shift();}
  trajByWt.set(wt, a);
}

export function noteTrajDiv(t: TrajDiv): void {
  const { d, wt, boundAt } = t;
  // Two populations, different meanings: an UNBOUND replica (the create
  // echo never re-anchored it) flies its live-muzzle arc - offset from
  // the server shell by shooter-speed × spawn-lag (~10-20m is normal,
  // that's the divergence the re-anchor exists to erase). Mixing it into
  // trajDivs makes the p50 read echo loss as arc divergence, so unbound
  // samples get their own counter and only bound replicas feed the stat.
  if (boundAt === undefined || boundAt < 0) {parityProbes.trajUnbound = (parityProbes.trajUnbound ?? 0) + 1; return;}
  if (t.hit) {noteTrajHit(d); return;}
  trajDivs.push(d);
  if (trajDivs.length > 64) {trajDivs.shift();}
  // Recent samples with full epoch context - the p50 alone can't tell
  // tick-quantized death ages from a real spawn-epoch gap; the ring shows
  // whether ~speed·tickMs clusters sit at srvAge≈age or skewed epochs.
  trajRing.push(trajRow(t));
  if (trajRing.length > 12) {trajRing.shift();}
  if (wt !== undefined) {noteTrajWt(wt, d);}
  if (d > 60) {parityMiss('traj-outlier', { m: Math.round(d), wt, self: t.selfPopped ? 1 : 0, age: t.age === undefined ? '?' : Number(t.age.toFixed(2)), bind: Number(boundAt.toFixed(2)), sa: t.srvAge === undefined ? '?' : Number(t.srvAge.toFixed(2)), mir: t.mirrored ? 1 : 0 });}
}
export function trajDivStats(): { n: number; p50: number; p95: number; max: number; over8: number } {
  const s = trajDivs.toSorted((a, b) => a - b);
  const q = (f: number): number => s.length > 0 ? Number(s[Math.min(s.length - 1, Math.floor(s.length * f))]!.toFixed(1)) : 0;
  return { n: s.length, p50: q(0.5), p95: q(0.95), max: Number((s[s.length - 1] ?? 0).toFixed(1)), over8: s.filter((d) => d > 8).length };
}

export function noteShellFate(shotId: string, at: { x: number; y: number; z: number }, hit?: boolean): void {
  // Wire blast point - NaN turns every divergence diff against it into
  // NaN meters, which renders as a bogus "far" ghost in the dump.
  if (!Number.isFinite(at.x + at.y + at.z)) {return;}
  const late = expiredShots.get(shotId);
  if (late !== undefined) {parityMiss('fate-late', { shot: shotId, ageMs: Math.round(performance.now() - late) });}
  parityProbes.fatesSeen += 1;
  const slot = shellFates.get(shotId) ?? { ats: [], t: 0 };
  if (slot.ats.length < 16) {slot.ats.push({ x: at.x, y: at.y, z: at.z, hit });}
  slot.t = performance.now();
  shellFates.set(shotId, slot);
  if (shellFates.size > 64) {
    // Sweep stale entries lazily - fates older than the confirm window
    // can't be needed by any live echo.
    const now = performance.now();
    for (const [k, f] of shellFates) {if (now - f.t > 15_000) {shellFates.delete(k);}}
  }
}

/** pid → the wire's detonation point - set on every projectileDestroyed
 *  carrying a position; read by remote-blast shove prediction so a
 *  self-popped replica (destroy already landed) evaluates the envelope
 *  at the server's true center, not its painted contact. */
export const projWireAt = new Map<string, { at: { x: number; y: number; z: number }; t: number }>();

/** Detail row for an expired knockback stamp. `x/y/z` is the mutable
 *  echo-match center (wireBlastPoint re-centres it onto the authority
 *  blast); `px` preserves the point the client actually painted, so a
 *  refusal row can separate envelope refusal from replica detonation
 *  divergence instead of printing the wire-recentered zero. */
export function kbMissFields(s: {
  x: number; y: number; z: number; t: number; by?: string; f?: number; m?: number;
  pid?: string; wt?: number; pop?: string; wireAt?: { x: number; y: number; z: number }; wireT?: number;
  ox?: number; oy?: number; oz?: number;
}, now: number): Record<string, unknown> {
  const ox = s.ox ?? s.x, oy = s.oy ?? s.y, oz = s.oz ?? s.z;
  const out: Record<string, unknown> = {
    x: Math.round(s.x), y: Math.round(s.y), z: Math.round(s.z), by: s.by, f: s.f, ageMs: Math.round(now - s.t),
    px: `${ox.toFixed(0)},${oy.toFixed(0)},${oz.toFixed(0)}`,
  };
  if (s.pop) {out.pop = s.pop;}
  if (s.m !== undefined) {out.m = s.m;}
  if (s.wt !== undefined) {out.wt = s.wt;}
  if (s.pid) {out.pid = s.pid;}
  const wa = s.wireAt;
  if (wa) {
    out.wa = `${wa.x.toFixed(0)},${wa.y.toFixed(0)},${wa.z.toFixed(0)}`;
    out.offM = Number(Math.hypot(s.x - wa.x, s.y - wa.y, s.z - wa.z).toFixed(1));
    out.pd = Number(Math.hypot(ox - wa.x, oy - wa.y, oz - wa.z).toFixed(1));
    if (s.wireT) {out.wAgeMs = Math.round(now - s.wireT);}
  } else if (s.pid) {
    const wf = projWireAt.get(s.pid);
    out.wf = wf ? 1 : 0;
    if (wf) {out.wfAgeMs = Math.round(now - wf.t);}
  }
  return out;
}

/** Deadline for a kb-echo stamp. A pid-bound stamp's verdict can't
 *  exist before the server shell's fate lands - a replica that popped
 *  early on its painted contact otherwise expires before the wire
 *  destroy (and the knockback echo riding behind it) ever arrives,
 *  which turns a late-but-legit echo into a raw double-shove + a false
 *  kb-echo miss. No pid = no fate contract - the plain horizon. */

export function kbStampDeadline(s: { t: number; pid?: string; wt?: number; wireT?: number }, horizon: number): number {
  if (s.wireT) {return s.wireT + horizon;} // echo rides ~one transit behind the destroy
  // Server shell may outlive the replica's early self-pop by its whole
  // life - a fly-until-contact disc's fate only lands at ABSOLUTE_TTL,
  // so cap at maxLifetime+transit rather than a fixed window.
  if (s.pid) {return s.t + horizon + Math.min((s.wt === undefined ? 2000 : (WEAPONS[s.wt]?.maxLifetime ?? 2) * 1000), 9000) + 1500;}
  return s.t + horizon;
}

/** New authority session (gameState: join, reclaim, room hop) - every
 *  pending verdict's confirming wire died with the old socket, so the
 *  stamps are unjudgeable, not misses. Same void class as victim-death. */
export function voidPendingEchoes(): void {
  const n = dmgEchoes.length;
  if (n > 0) {parityProbes.echoesVoided = (parityProbes.echoesVoided ?? 0) + n;}
  dmgEchoes.length = 0;
  expiredShots.clear();
  expiredEchoes.length = 0;
  coneDivergedShots.clear();
  shotWtMap.clear();
  noPaintByWt.clear();
  shellFates.clear();
  preConfirmed.clear();
  preConfirmProbe.clear();
  preConfirmWt.clear();
}

export function sweepDamageEchoes(now: number, stallMs = 0): void {
  for (let i = dmgEchoes.length - 1; i >= 0; i -= 1) {
    const e = dmgEchoes[i]!;
    // The verdict can't land before the server shell had time to run:
    // a predicted contact stamps NOW, but the server copy flies the same
    // fuse - a mortar's fate lands seconds after the predicted blast.
    // Budget = confirm window + weapon TTL (capped so complaints still
    // arrive promptly); weapons without a table row keep 900ms.
    // stallMs = inbound silence - a starved wire delays every verdict;
    // expiring mid-stall counts a delayed hit as a ghost.
    const ttlMs = e.wt === undefined ? 0 : (WEAPONS[e.wt]?.maxLifetime ?? 0) * 1000;
    // A shotId-bound verdict can't predate its shell's fate - a planted
    // shell's destroy lands at TTL, not at the painted blast (the
    // srvAt:none + fate-late pairing class). Same horizon the kb stamps
    // use: full shell life, 9s cap.
    const deadline = e.t + 900 + Math.min(ttlMs, 9000) + stallMs;
    if (now > deadline && expireEcho(e, now)) {dmgEchoes.splice(i, 1);}
  }
}

/** Nearest fate to the predicted contact is the trajectory verdict -
 *  single-shell pulls have exactly one, fan pulls pick their pellet. */
function nearestFate(e: DmgEcho): { fate?: { x: number; y: number; z: number; hit?: boolean }; count: number } {
  const fateList = e.shotId ? shellFates.get(e.shotId)?.ats : undefined;
  if (!fateList || fateList.length === 0) {return { count: 0 };}
  if (!e.at) {return { fate: fateList[0], count: fateList.length };}
  const { at } = e;
  return {
    fate: fateList.reduce((best, p): typeof p => Math.hypot(p.x - at.x, p.y - at.y, p.z - at.z) < Math.hypot(best.x - at.x, best.y - at.y, best.z - at.z) ? p : best),
    count: fateList.length,
  };
}

type EchoFate = { x: number; y: number; z: number; hit?: boolean };

function writeFateMissDetail(detail: Record<string, unknown>, e: DmgEcho, fate: EchoFate | undefined, fates: number): void {
  if (fate) {
    detail.srvAt = `${fate.x.toFixed(0)},${fate.y.toFixed(0)},${fate.z.toFixed(0)}`;
    // Whether the server shell died on the body or flew on (terrain/ttl).
    // A fly-on fate's position is far past the paint by construction, so
    // offM only measures trajectory divergence on a body detonation.
    if (fate.hit === undefined) {detail.srvHit = '?';}
    else {detail.srvHit = fate.hit ? 1 : 0;}
  } else {
    detail.srvAt = 'none'; // server shell never detonated - intent died before it ran
  }
  if (fate && e.at) {detail.offM = Number(Math.hypot(fate.x - e.at.x, fate.y - e.at.y, fate.z - e.at.z).toFixed(1));}
  if (fates > 1) {detail.fates = fates;}
}

/** Detail row for a dmg-echo ghost verdict: painted contact, aim
 *  staleness (wire pos vs painted point), trajectory divergence
 *  (server detonate point vs painted contact). */
function echoMissDetail(e: DmgEcho, fate: EchoFate | undefined, fates: number): Record<string, unknown> {
  const detail: Record<string, unknown> = Object.assign({}, {victim: e.victim,dmg: e.dmg}, (e.wt === undefined ? {} : { wt: e.wt }), { shot: e.shotId ?? '?' });
  if (e.at) {detail.at = `${e.at.x.toFixed(0)},${e.at.y.toFixed(0)},${e.at.z.toFixed(0)}`;}
  // Aim staleness: the wire pos of the victim at stamp time vs the
  // point the hit painted - if the victim wasn't actually there, the
  // server legitimately missed no matter where the shell went.
  if (e.vWire && e.at) {
    detail.vWire = `${e.vWire.x.toFixed(0)},${e.vWire.y.toFixed(0)},${e.vWire.z.toFixed(0)}`;
    detail.aimOff = Number(Math.hypot(e.at.x - e.vWire.x, e.at.y - e.vWire.y, e.at.z - e.vWire.z).toFixed(1));
    // Victim speed at stamp time decides whether aimOff is interp-lag
    // noise or genuine - without it in the payload every entry needs
    // a guessing round-trip. band = vSpd*0.35+2 mirrors expireEcho.
    detail.vSpd = Number((e.vSpd ?? -1).toFixed(1));
    if (e.vWireAgeMs !== undefined) {detail.vWireAgeMs = Math.round(e.vWireAgeMs);}
    // Render state at paint epoch: sim/cap marks a victim whose drawn
    // body was extrapolated fiction - paints against it can never
    // validate, splitting starved-buffer ghosts from rewind-epoch ones.
    if (e.vSim) {detail.vSim = 1;}
    if (e.vCap) {detail.vCap = 1;}
  }
  // Trajectory divergence: the server's detonate point vs the
  // predicted contact - if the shell itself flew differently, the
  // spawn claim/coalescing changed its arc.
  writeFateMissDetail(detail, e, fate, fates);
  return detail;
}

function noteExpiredShot(shotId: string, now: number): void {
  expiredShots.set(shotId, now);
  if (expiredShots.size <= 64) {return;}
  for (const [k, t0] of expiredShots) {if (now - t0 > 15_000) {expiredShots.delete(k);}}
}

/** Expired echo verdict. false = drop with no complaint (unjudgeable
 *  classes); true = splice after the miss was counted. */
/** Unjudgeable echo classes - verdicts that can't distinguish a lost
 *  intent from "no fate contract exists" or interp noise. true = drop
 *  with no complaint; these were drowning real verdicts in noise. */
/** Victim-displacement void: the paint requires capsule contact at
 *  paint time, so a victim whose wire pos sits meters off the painted
 *  point was somewhere else server-side - the server miss is interp
 *  lag, not registration failure. vWire leads the render position by
 *  the interp buffer; at ski speed (~40-50m/s) that gap runs 4-10m
 *  (soak-measured aimOff 5.4-9.7 on confirmed-legit misses). Past
 *  capsule reach the verdict can't prove anything: void, don't count -
 *  these were tripping the registration-degraded banner on pure noise. */
function displacementVoid(e: DmgEcho): boolean {
  // Victim-displacement void: the paint requires capsule contact at
  // paint time, so a victim whose wire pos sits meters off the painted
  // point was somewhere else server-side - the server miss is interp
  // lag, not registration failure. vWire leads the render position by
  // the interp buffer; at ski speed (~40-50m/s) that gap runs 4-10m
  // (soak-measured aimOff 5.4-9.7 on confirmed-legit misses). Past
  // capsule reach the verdict can't prove anything: void, don't count -
  // these were tripping the registration-degraded banner on pure noise.
  if (e.at && e.vWire) {
    const aimOff = Math.hypot(e.at.x - e.vWire.x, e.at.y - e.vWire.y, e.at.z - e.vWire.z);
    // Speed-aware, not a fixed gate: lag displacement scales with victim
    // velocity (~vSpd * 150-250ms interp+uplink), so a 4m cap both
    // over-voids standing victims and under-voids skiers (the 3.5m disc
    // entry was a 20m/s victim - inside its noise band, outside the cap).
    // Below capsule reach (1.5m) the victim was truly there: judge it.
    // Above the speed-explainable band is suspicious in its own right
    // (stale roster, wrong victim) - count it, don't void.
    // Splash weapons widen the band by their blast radius: a bolt landing
    // inside its own aoeRadius of the victim is a legit splash hit, not a
    // registration question (the wt23 plasma entries: aimOff 2.7 at 2.5m
    // splash on a stationary victim false-counted).
    const splash = e.wt === undefined ? 0 : (WEAPONS[e.wt]?.aoeRadius ?? 0);
    const band = (e.vSpd ?? 0) * 0.35 + 2 + splash;
    if (aimOff > 1.5 && aimOff < band) {
      parityProbes.echoesVoided = (parityProbes.echoesVoided ?? 0) + 1;
      return true;
    }
    // Beyond-band displacement with a STALE wire: the victim's last
    // position update froze long before paint time (wire starvation in
    // crowded rooms), so vWire under-represents where the victim truly
    // was - the gap is starvation noise, not verdict evidence. Fresh
    // wire keeps the count: a victim verifiably nowhere near the paint
    // is real information.
    if (aimOff >= band && (e.vWireAgeMs ?? 0) > 600) {
      parityProbes.echoesVoided = (parityProbes.echoesVoided ?? 0) + 1;
      return true;
    }
  }
  return false;
}

function unjudgeableEcho(e: DmgEcho): boolean {
  // Bodyless + carrier-spawned weapons (MRVBomblet, melee, beams)
  // have no shotId-bound shell fate - the client intent is never
  // reborn server-side, so a 'none' verdict can't distinguish a lost
  // intent from "no fate contract exists". Skip those: noise was
  // drowning the real verdicts (wt:29 srvAt:none in every soak).
  if (e.wt !== undefined && !serverSimmed(e.wt)) {return true;}
  // Spawned munitions (MRV bomblets, cluster children) carry no shotId -
  // no shell fate exists to bind, so srvAt:none is structural, not a
  // verdict. Unjudgeable, same class as the serverSimmed void. Scoped to
  // the bomblet types: melee/beams also lack shotIds but their victim+wt
  // echo is a real contract - a genuine refusal must still count there.
  if (!e.shotId && (e.wt === 22 || e.wt === 29)) {
    parityProbes.echoesVoided = (parityProbes.echoesVoided ?? 0) + 1;
    return true;
  }
  // Victim died inside the stamp→verdict window - the server skips
  // dead targets before any refuse/confirm path can run, so this
  // echo can never prove a miss: unjudgeable, not a complaint.
  const died = victimDiedAt.get(e.victim);
  if (died !== undefined && died >= e.t - 500) {
    parityProbes.echoesVoided = (parityProbes.echoesVoided ?? 0) + 1;
    return true;
  }
  // Echo-proven cone divergence: the paint was made under a cone the
  // server's echo contradicts - false geometry, not a refused truth.
  if (e.shotId && coneDivergedShots.has(e.shotId)) {
    parityProbes.echoesVoided = (parityProbes.echoesVoided ?? 0) + 1;
    return true;
  }
  if (displacementVoid(e)) {return true;}
  return false;
}

function expireEcho(e: DmgEcho, now: number): boolean {
  if (unjudgeableEcho(e)) {return true;}
  expiredEchoes.push({ victim: e.victim, shotId: e.shotId, at: now });
  if (expiredEchoes.length > 64) {expiredEchoes.shift();}
  const { fate, count } = nearestFate(e);
  parityMiss('dmg-echo', echoMissDetail(e, fate, count));
  noteDmgEchoMiss();
  if (e.shotId) {noteExpiredShot(e.shotId, now);}
  return true;
}

// Registration-rot banner: a few dmg-echo misses inside a short window
// means the server is refusing damage the screen painted - silent until
// now unless the player knew to paste Alt+Q. Self-contained DOM corner
// flag (no HUD plumbing): fires once per window, auto-clears when the
// misses stop. 3+ misses in 30s trips it; 60s clean resets it.
const dmgMissTimes: number[] = [];
let dmgBanner: HTMLDivElement | null = null;
let dmgBannerAt = 0;
function noteDmgEchoMiss(): void {
  if (typeof document === 'undefined') {return;}
  const now = performance.now();
  dmgMissTimes.push(now);
  while (dmgMissTimes.length > 0 && now - dmgMissTimes[0]! > 30_000) {dmgMissTimes.shift();}
  if (dmgMissTimes.length < 3 || now - dmgBannerAt < 60_000) {return;}
  dmgBannerAt = now;
  if (!dmgBanner) {
    dmgBanner = document.createElement('div');
    dmgBanner.style.cssText = 'position:fixed;bottom:12px;right:12px;z-index:9999;padding:6px 10px;background:rgba(120,20,20,.85);color:#fff;font:12px monospace;border-radius:4px;pointer-events:none';
    dmgBanner.textContent = 'hit registration degraded - Alt+Q paste reports it';
    document.body.append(dmgBanner);
  }
  dmgBanner.style.display = '';
  setTimeout(() => { if (dmgBanner) {dmgBanner.style.display = 'none';} }, 20_000);
}

/** Shell-trajectory dump lines - divergence census, per-weapon medians,
 *  and the last samples verbatim (epoch columns split "server shell died
 *  a tick early" (sa ~ age - transit) from a spawn-epoch gap). */
function trajLines(): string[] {
  const out: string[] = [];
  const td = trajDivStats();
  if (td.n > 0 || parityProbes.trajUnbound) {
    out.push(`  shell-traj: n=${td.n} p50=${td.p50}m p95=${td.p95}m max=${td.max}m >8m=${td.over8} unbound=${parityProbes.trajUnbound ?? 0} kf=${parityProbes.keyframesSeen ?? 0}/${parityProbes.keyframeUnbound ?? 0}ub/${parityProbes.keyframeDeadLate ?? 0}dl bounced=${parityProbes.trajBounced ?? 0} self=${parityProbes.trajSelf ?? 0} hit=${trajHitDivs.length > 0 ? `${(trajHitDivs.toSorted((a, b) => a - b)[Math.floor(trajHitDivs.length * 0.5)] ?? 0).toFixed(1)}m(n${trajHitDivs.length})` : '0'}`);
    const perWt = [...trajByWt.entries()]
      .map(([wt, a]): string => {
        const s = a.toSorted((x, y): number => x - y);
        return `wt${wt}:${(s[Math.floor(s.length * 0.5)] ?? 0).toFixed(1)}m(n${a.length})`;
      }).join(' ');
    if (perWt) {out.push(`  shell-traj-bywt: ${perWt}`);}
    // Last samples verbatim - epoch columns split "server shell died a
    // tick early" (sa ~ age - transit) from a spawn-epoch gap.
    const rec = trajRecent().slice(-6)
      .map((r): string => `${r.d}m w${r.wt} a${r.age}/sa${r.sa} b${r.bind}${r.al === undefined ? '' : ` al${r.al}/lt${r.lat}`}${r.dva === undefined ? '' : ` dv${r.dva}/${r.dvl}`}${r.self ? ' SELF' : ''}${r.mir ? ' MIR' : ''}`)
      .join(' | ');
    if (rec) {out.push(`  shell-traj-recent: ${rec}`);}
  }
  return out;
}

function echoLedgerLines(): string[] {
  // Confirm-triggered expiry alone hides phantoms in low-hit sessions:
  // a stampless hit can stay inside the ordering grace forever when no
  // later confirm arrives. The dump itself is the final evidence deadline.
  expirePreconfirms();
  const out: string[] = [];
  if (parityProbes.echoesStamped > 0) {
    out.push(`  echoes: stamped=${parityProbes.echoesStamped} confirmed=${parityProbes.echoesConfirmed} voided=${parityProbes.echoesVoided ?? 0} pending=${dmgEchoes.length}`);
  }
  // The one-line verdict. The true unpaid-painted measure is the
  // dmg-echo MISS count: echoes that expired judgeable-yet-unconfirmed
  // become parityMiss rows - echoesVoided is hygiene-only (session
  // change, victim death, contract-less weapons, displacement noise),
  // never an unpaid hit, so reading it here cried wolf. splice avg is
  // shell reconstruction error (tight under ~2m).
  const unpaid = counts.get('dmg-echo') ?? 0;
  const spN = parityProbes.bindSplices ?? 0;
  const spAvg = spN > 0 ? (parityProbes.bindSpliceSum ?? 0) / spN : 0;
  // n<3 skips the splice verdict: epoch skew is along-arc meters at
  // muzzle speed by construction, so one fast shell's bind flips the
  // average past 2m without any visual defect - CHECK cried wolf on
  // every early-session read.
  const good = unpaid === 0 && (spN < 3 || spAvg < 2);
  const vp = victimProbeStats();
  const ey = echoYouthStats();
  const lanes = serverLaneStats();
  if (lanes) {
    const keys = ['shot.payStrict', 'shot.paintRescueLive', 'shot.paintRefuse', 'shot.paintRefuseOwn', 'shot.paintRefuseOtherShot', 'shot.paintRefuseUnlabeled', 'shot.latePay', 'shot.bodyRefuse', 'ghostDrawn', 'ghostDirectUpgraded', 'beam.ghostAnchor'];
    const parts = keys.filter((k) => (lanes[k] ?? 0) > 0).map((k) => `${k.replace('shot.', '').replace('ghost', 'gh')}=${lanes[k]}`);
    const lagN = lanes['shot.lagN'] ?? 0;
    if (lagN > 0) {
      const mean = (k: string): string => ((lanes[k] ?? 0) / lagN).toFixed(1);
      parts.push(`birthAge: final=${mean('shot.lagSumMs')} corr=${mean('shot.corrSumMs')} up=${mean('shot.upSumMs')} queue=${mean('shot.qSumMs')} n=${lagN}`);
      const backN = lanes['shot.backN'] ?? 0;
      if (backN > 0) {parts.push(`rewind: backAvg=${((lanes['shot.backSumMs'] ?? 0) / backN).toFixed(0)}ms travel=${((lanes['shot.backXspdSum'] ?? 0) / backN).toFixed(1)}m n=${backN}`);}
      const bbN = lanes['shot.blastBackN'] ?? 0;
      if (bbN > 0) {parts.push(`blastRewind: backAvg=${((lanes['shot.blastBackSumMs'] ?? 0) / bbN).toFixed(0)}ms lagAvg=${((lanes['shot.blastLagSumMs'] ?? 0) / bbN).toFixed(0)}ms noRep=${lanes['shot.blastNoRep'] ?? 0}/${bbN}`);}
    }
    const vlN = lanes['shot.viewLagN'] ?? 0;
    if (vlN > 0 || (lanes['shot.viewLagMissing'] ?? 0) > 0) {
      parts.push(`viewLag: avg=${vlN > 0 ? ((lanes['shot.viewLagSumMs'] ?? 0) / vlN).toFixed(0) : '?'}ms n=${vlN} missing=${lanes['shot.viewLagMissing'] ?? 0}`);
    }
    if (parts.length > 0) {out.push(`  srvlanes: ${parts.join(' ')} (strict-only since 2026-12-09: paintRefuseOwn is the genuine rejected painted shell; OtherShot/Unlabeled are report-persistence noise, paintRescueLive is the absolute-WYSIWYG conversion lane; birthAge decomposes shell aging)`);}
  }
  out.push(`  hitvis: ${good ? 'GOOD' : 'CHECK'} unpaid=${unpaid} voidedHygiene=${parityProbes.echoesVoided ?? 0} phantom=${parityProbes.hitvisPhantom ?? 0} painted=${parityProbes.hitvisPainted ?? 0} bindMiss=${parityProbes.hitvisBindMiss ?? 0} ord=${parityProbes.hitvisOrd ?? 0} noPaint=${noPaintSegment()} dupe=${parityProbes.hitvisDupeEdge ?? 0} paints=${paintCensus.paints} tagged=${paintCensus.ownShellPaints} evTx=${paintCensus.evidenceTx} evUnsent=${paintCensus.evidenceUnsent} evWidMiss=${paintCensus.evidenceWidMiss} stamps=${stampCensus.stamps} spliceAvg=${spAvg.toFixed(1)}m/n=${spN} vicCap=${vp.cap}/${vp.n} youthAvg=${ey.avg.toFixed(0)}ms/n${ey.n} youthMax=${ey.max.toFixed(0)} rgAvg=${vp.rgAvg.toFixed(1)}m rgMax=${vp.rgMax.toFixed(1)}m lagAvg=${vp.lagAvg.toFixed(0)}ms dropFired=${vitalsDropStats.fired} dropLate=${vitalsDropStats.lateExplained} dropLateMax=${vitalsDropStats.maxLateMs}ms (GOOD = no painted hit unpaid + reconstruction tight; phantom = damage the screen NEVER painted - the anti-WYSIWYG count)`);
  return out;
}

function wysiwygLines(): string[] {
  if (wysiwygHits.length === 0) {return [];}
  const edges = wysiwygHits.map(h => h.edge);
  const over1 = edges.filter(e => e > 1).length;
  const over2 = edges.filter(e => e > 2).length;
  const worst = wysiwygHits.toSorted((a, b) => b.edge - a.edge).slice(0, 5);
  return [`  wysiwyg: n=${wysiwygHits.length} edgeAvg=${(edges.reduce((a, b) => a + b, 0) / edges.length).toFixed(2)}m >1m=${over1} >2m=${over2} worst=${worst.map(w => `${w.edge}m ${w.wt === undefined ? 'w?' : wtTag(w.wt)}`).join(' ')} (edge>0 = visual gap at payment)`];
}

function wiregapLines(): string[] {
  if (wireHitGaps.length === 0) {return [];}
  const gs = wireHitGaps.map(g => g.gap);
  const gAvg = gs.reduce((a, b) => a + b, 0) / gs.length;
  const gOver2 = gs.filter(g => g > 2).length;
  const gWorst = wireHitGaps.toSorted((a, b) => b.gap - a.gap).slice(0, 5);
  // Noise floor: extrapolation inherently overshoots a decelerating
  // victim by up to one wire window of travel, so sub-perceptual leads
  // (~60ms of victim speed, min 0.5m) are physics, not rubberbanding.
  // LEADING counts only overshoot beyond what a sudden stop explains.
  const leadFloor = (g: { spd: number }): number => Math.max(0.5, g.spd * 0.06);
  const leading = wireHitGaps.filter(g => g.along > leadFloor(g)).length;
  return [`  wiregap: n=${wireHitGaps.length} avg=${gAvg.toFixed(2)}m max=${Math.max(...gs).toFixed(2)}m >2m=${gOver2} LEADING=${leading} worst=${gWorst.map(w => `${w.gap}m@${w.spd}m/s${w.air ? 'AIR' : 'gnd'}${w.along > leadFloor(w) ? '+LEAD' : ''}${w.predicted ? '' : ' UNPRED'}`).join(' ')} (model-vs-truth at hit; LEADING must be 0)`];
}

function noPaintSegment(): string {
  const np = parityProbes.hitvisNoPaint ?? 0;
  const c = parityProbes.hitvisNoPaintCorpse ?? 0;
  const i = parityProbes.hitvisNoPaintInflight ?? 0;
  const n = parityProbes.hitvisNoPaintNoshell ?? 0;
  const cap = parityProbes.hitvisNoPaintCap ?? 0;
  const wide = parityProbes.hitvisNoPaintWide ?? 0;
  const rep = cap + wide > 0 ? ` rep=cap${cap}/wide${wide}` : '';
  const wt = noPaintByWt.size > 0 ? `[${[...noPaintByWt.entries()].map(([k, v]) => `${k}:${v}`).join(' ')}]` : '';
  return `${np}(${c}c/${i}i/${n}n)${rep}${wt}`;
}

function wtTag(wt: number, inferred = false): string {
  return `w${wt}:${WeaponType[wt] ?? 'unknown'}${inferred ? '?' : ''}`;
}

function victimhitWtKey(v: VictimHitRow): string {
  if (v.wt !== undefined) {return wtTag(v.wt);}
  if (v.iwt !== undefined) {return wtTag(v.iwt, true);}
  return 'w?';
}

function victimhitWtSummary(hitRows: readonly VictimHitRow[]): string {
  const wtCounts = new Map<string, number>();
  for (const v of hitRows) {
    const key = victimhitWtKey(v);
    wtCounts.set(key, (wtCounts.get(key) ?? 0) + 1);
  }
  return [...wtCounts.entries()].toSorted((a, b) => b[1] - a[1]).slice(0, 6).map(([k, n]) => `${k}:${n}`).join(' ');
}

function victimhitSplitSummary(exactRows: VictimHitRow[], fbRows: VictimHitRow[]): string {
  const exactDs = exactRows.map(v => v.d);
  const fbDs = fbRows.map(v => v.d);
  const exactXs = exactRows.map(v => victimhitShellExcess(v));
  const xAvg = exactDs.length > 0 ? exactDs.reduce((a, b) => a + b, 0) / exactDs.length : 0;
  const sxAvg = exactXs.length > 0 ? exactXs.reduce((a, b) => a + b, 0) / exactXs.length : 0;
  const fAvg = fbDs.length > 0 ? fbDs.reduce((a, b) => a + b, 0) / fbDs.length : 0;
  if (exactDs.length + fbDs.length === 0) {return '';}
  return ` | exact: n=${exactDs.length} avg=${xAvg.toFixed(2)}m max=${exactDs.length > 0 ? Math.max(...exactDs).toFixed(1) : '-'} >2m=${exactDs.filter(d => d > 2).length} sxAvg=${sxAvg.toFixed(2)}m sxMax=${exactXs.length > 0 ? Math.max(...exactXs).toFixed(1) : '-'} sx>2m=${exactXs.filter(d => d > 2).length} fb: n=${fbDs.length} avg=${fAvg.toFixed(2)}m`;
}

function victimhitWorstLine(exactRows: VictimHitRow[]): string | undefined {
  let worst: VictimHitRow | undefined;
  let worstX = -1;
  for (const row of exactRows) {
    const x = victimhitShellExcess(row);
    if (x > worstX) {worst = row; worstX = x;}
  }
  if (!worst || worstX <= 5) {return undefined;}
  let wt = '-';
  if (worst.wt !== undefined) {wt = wtTag(worst.wt);}
  else if (worst.iwt !== undefined) {wt = wtTag(worst.iwt, true);}
  return `  victimhit-worst: d=${worst.d}m sx=${worstX.toFixed(1)}m wt=${wt} shooter=${worst.shooter.slice(-4)} bd=${worst.bd ?? '-'} gd=${worst.gd ?? '-'} ${worst.sc ?? 'sctx=?'} ${worst.vc ?? 'vctx=?'} (shell ctx: corpseAge/shellAge/renderOffset/pop/truthDistance; victim ctx: dead/speed/wireAge/renderGap/viewLag/renderDelay/deathAge/respawnAge)`;
}

function victimhitLines(): string[] {
  if (victimHitProx.length === 0) {return [];}
  // d=-2 rows are blast-attributed (mine damage has no shell by design),
  // d=-3 rows carry no shotId (melee/hitscan - no shell exists by design),
  // d=-4 rows are unattributable weapons (multi-stage carriers, burst
  // fans whose pellets share one shotId), d=-5 rows are hit-before-
  // terminal-gone ordering artifacts, and d=-6 rows are late-gone visual
  // extrapolation artifacts whose server truth died at the victim - none
  // are hitreg measurements.
  const judgeableAll = victimHitProx.filter(v => v.d !== -2 && v.d !== -3 && v.d !== -4 && v.d !== -5 && v.d !== -6);
  const quarantined = judgeableAll.filter(v => v.q === true).length;
  const orderingArtifacts = victimHitProx.filter(v => v.d === -5).length;
  const lateGoneArtifacts = victimHitProx.filter(v => v.d === -6).length;
  // q rows rode a frame stall: the scan-time victim position sat the
  // stall length past the hit epoch - artifact by construction. They
  // count visibly (q=N) but never poison the divergence numbers.
  const judgeable = victimHitProx.filter(victimhitJudgeable);
  const found = judgeable.filter(v => v.d >= 0).map(v => v.d);
  const missing = judgeable.length - found.length;
  const vAvg = found.length > 0 ? found.reduce((a, b) => a + b, 0) / found.length : 0;
  const vOver2 = found.filter(d => d > 2).length;
  // Victim-to-blast: the blast paints at server truth, so this measures
  // what the hit LOOKED like - small means the explosion visibly happened
  // at my body even when the shell corpse lagged behind (wireDriven
  // render lag is cosmetic, not injustice). bdAbsent = hits with no
  // blast recorded at all (melee/hitscan correct, or blast edge lost).
  const withBd = judgeable.filter(v => v.bd !== undefined);
  const bds = withBd.map(v => v.bd!);
  const bAvg = bds.length > 0 ? bds.reduce((a, b) => a + b, 0) / bds.length : 0;
  const bOver2 = bds.filter(d => d > 2).length;
  const bxs = withBd.map(v => victimhitBlastExcess(v)!);
  const bxAvg = bxs.length > 0 ? bxs.reduce((a, b) => a + b, 0) / bxs.length : 0;
  const bxOver2 = bxs.filter(d => d > 2).length;
  // Exact-match rows are the honest measurement - the hit edge's shotId
  // found its own corpse. Fallback rows nearest-guess any corpse of the
  // shooter, which is garbage noise when the killer's corpse evicted or
  // never recorded (the 70-380m giant-row class): splitting them keeps
  // the census readable instead of dropping data. Raw distances include
  // legitimate splash radius; sx/bx are the conviction numbers after
  // subtracting radius + server rewind gap.
  const exactRows = judgeable.filter(v => v.src === 'exact' && v.d >= 0);
  const fbRows = judgeable.filter(v => v.src !== 'exact' && v.d >= 0);
  const split = victimhitSplitSummary(exactRows, fbRows);
  const wts = victimhitWtSummary(judgeable);
  const lines = [`  victimhit: n=${judgeable.length}${quarantined > 0 ? ` q=${quarantined}` : ''}${orderingArtifacts > 0 ? ` ord=${orderingArtifacts}` : ''}${lateGoneArtifacts > 0 ? ` late=${lateGoneArtifacts}` : ''} noshell=${missing} avg=${vAvg.toFixed(2)}m max=${found.length > 0 ? Math.max(...found).toFixed(2) : '-'}m >2m=${vOver2} wts=${wts || '-'}${split} | blast: n=${withBd.length} avg=${bAvg.toFixed(2)}m >2m=${bOver2} bxAvg=${bxAvg.toFixed(2)}m bxMax=${bxs.length > 0 ? Math.max(...bxs).toFixed(1) : '-'} bx>2m=${bxOver2} (raw includes splash radius; sx/bx are excess over authoritative/base-radius+rewind - the conviction numbers; ord/late = lifecycle/network artifacts, not measurements; ?wt = inferred from shot memory/last fire, not carried by hit edge)`];
  const worstLine = victimhitWorstLine(exactRows);
  if (worstLine) {lines.push(worstLine);}
  return lines;
}

/** Dump section - the census line leads, recent misses follow
 *  newest-first so a paste shows WHICH predictions died. */
export function parityLines(): string[] {
  const lines: string[] = [];
  const byKind = [...counts.entries()].map(([k, n]): string => {
    const s = stamps.get(k);
    return s ? `${k}=${n}/${s}(${(n / s * 100).toFixed(1)}%)` : `${k}=${n}`;
  }).join(' ');
  lines.push(`parity: misses=${total}${byKind ? ` ${byKind}` : ''}`);
  // The echo ledger's whole story - a whiff that never complains reads
  // as clean here only if pending/voided are visible too (a painted
  // number swallowed by a victim-death void or still inside its verdict
  // window is silent until this line exists).
  lines.push(...echoLedgerLines());
  if ((parityProbes.hitvisLateConfirm ?? 0) > 0) {lines.push(`  hitvis-late: late=${parityProbes.hitvisLateConfirm} (expired during congestion, later confirmed)`);}
  lines.push(...wysiwygLines());
  lines.push(...wiregapLines());
  lines.push(...victimhitLines());
  if ((parityProbes.bindSplices ?? 0) > 0) {
    const avg = ((parityProbes.bindSpliceSum ?? 0) / (parityProbes.bindSplices ?? 1)).toFixed(1);
    const nB = parityProbes.bindSplices ?? 1;
    const alongAvg = ((parityProbes.bindAlongSum ?? 0) / nB).toFixed(1);
    const latAvg = ((parityProbes.bindLatSum ?? 0) / nB).toFixed(1);
    lines.push(`  bind-splice: n=${parityProbes.bindSplices} avg=${avg}m max=${(parityProbes.bindSpliceMax ?? 0).toFixed(1)}m alongAvg=${alongAvg}m latAvg=${latAvg}m recent=${recentBinds.map(b => `${b.splice}/${b.dv}m${b.wt === undefined ? '' : ` w${b.wt}`}${b.sa === undefined ? '' : ` sa${b.sa}ce${b.ce}la${b.la}bw${b.bw}alS${b.alS}et${b.et ?? '-'}co${b.co ?? '-'}`}`).join(' ')} (along = birth-TIME error, lat = origin/velocity error; et = exact echo elapsed ms actually adopted, co = client clock offset ms)`);
  }
  lines.push(...shellObsLines());
  lines.push(...trajLines());
  for (const r of rows.slice(-8).toReversed()) {
    lines.push(`  parity-${r.kind}: ${r.detail}`);
  }
  return lines;
}

// Headless/soak path - __trailDump() merges every registerDiag section,
// so the parity census + trajectory audit land in collectDiag output too.
registerDiag('parity', () => ({
  misses: total,
  parity: parityProbes,
  // Victimhit census flattened for probes: judgeable hits only (blast/-
  // shotId-less rows excluded, same rule as victimhitLines) - noshell is
  // the replication-gap count, >2m the WYSIWYG-break count.
  vh: (() => {
    const judgeable = victimHitProx.filter(victimhitJudgeable);
    const shellRows = judgeable.filter(v => v.d >= 0);
    const found = shellRows.map(v => v.d);
    const shellXs = shellRows.map(v => victimhitShellExcess(v));
    const blastRows = judgeable.filter(v => v.bd !== undefined);
    const blastXs = blastRows.map(v => victimhitBlastExcess(v)!);
    const exactRows = shellRows.filter(v => v.src === 'exact');
    const exactXs = exactRows.map(v => victimhitShellExcess(v));
    const avg = (xs: number[]): number => xs.length > 0 ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length * 100) / 100 : 0;
    const max = (xs: number[]): number => xs.length > 0 ? Math.round(Math.max(...xs) * 100) / 100 : 0;
    return {
      n: judgeable.length,
      noshell: judgeable.length - found.length,
      avg: avg(found),
      max: max(found),
      over2: found.filter(d => d > 2).length,
      blastN: blastRows.length,
      blastAvg: avg(blastRows.map(v => v.bd!)),
      blastOver2: blastRows.filter(v => v.bd! > 2).length,
      blastExcessAvg: avg(blastXs),
      blastExcessMax: max(blastXs),
      blastExcessOver2: blastXs.filter(d => d > 2).length,
      // Excess over base splash radius + rewind gap: raw shell/victim
      // distance counts legitimate rim hits as divergence. These are the
      // conviction numbers, with the radius caveat named on the helper.
      excessN: shellRows.length,
      excessAvg: avg(shellXs),
      excessMax: max(shellXs),
      excessOver2: shellXs.filter(d => d > 2).length,
      exactN: exactRows.length,
      exactAvg: avg(exactRows.map(v => v.d)),
      exactOver2: exactRows.filter(v => v.d > 2).length,
      exactExcessAvg: avg(exactXs),
      exactExcessMax: max(exactXs),
      exactExcessOver2: exactXs.filter(d => d > 2).length,
    };
  })(),
  byKind: Object.fromEntries([...counts.entries()].map(([k, n]) => [k, `${n}/${stamps.get(k) ?? 0}`])),
  // Detail rows - the census hides WHICH prediction died; the ring keeps
  // the last 24 so a headless pull names the outliers (traj/dmg/kb).
  rows: rows.slice(-12).map((r) => `${r.kind} ${r.detail}`),
  binds: recentBinds.slice(),
  trajRing: trajRecent().slice(-12),
  trajDiv: trajDivStats(),
}));
