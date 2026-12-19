// Alt+Q diagnostics dump - the clipboard-ready "what's on screen / what
// does the server think" report. Lives apart from stateDebug.ts: that
// file owns snapshot desync diffing; this one owns dump formatting plus
// the rolling battle log sections read from.
import { stallsLast30s } from './frameHealth.js';
import type * as THREE from 'three';

import { aimProbe } from './aimProbe.js';
import { terrainDivLine } from '../world/terrain.js';
import { staleLine } from './staleFiles.js';
import { deployStamp } from './deployWatch.js';
import { serverStamp } from '../networking/wireIn.js';
import { diagLines as netProbeLines } from '../debug/netProbe.js';
import { parityLines,hitvisRing } from '../game/parity.js';
import { intelDiag } from '../game/intel.js';
import { indicatorsDiag } from '../ui/hud/indicators.js';
import { healthBarDiag } from '../ui/HealthBarSystem.js';
import { dmgPaintLog } from '../effects/damageNumbers.js';

import { deployLive, deployLog } from './deployLog.js';
import { longestGaps } from '../effects/RibbonTrail.js';
import { topChains, topSpans } from '../effects/trailBatch.js';
import { depGaps } from '../effects/vfxRuntime.js';
import { renderSpikes, vfxShellSpikes, fxJobResetMax } from '../game/loopPerf.js';
import { WeaponType } from '../../../shared/weapons.js';
import type { RemotePlayerState } from '../networking/NetworkManager.js';
import type { StateDebugContext } from './stateDebug.js';

// Rolling battle log - every kill the wire reported, newest last.
// Capped so a long session doesn't grow it unboundedly.
const battleLog: string[] = [];
const BATTLE_LOG_MAX = 40;
const killName = (id: string): string => id.replace(/^bot:/, '');

/** Called by the kill handlers - "shooter killed target with weapon"
 *  lines for the dump's battle-log section. */
export function noteKill(shooterId: string, targetId: string, weapon?: number): void {
  const w = weapon !== undefined && WeaponType[weapon] ? ` with ${WeaponType[weapon]}` : '';
  battleLog.push(`${killName(shooterId)} killed ${killName(targetId)}${w}`);
  if (battleLog.length > BATTLE_LOG_MAX) {battleLog.splice(0, battleLog.length - BATTLE_LOG_MAX);}
}

export const fmt = (v: { x: number; y: number; z: number }): string =>
  `(${v.x.toFixed(1)},${v.y.toFixed(1)},${v.z.toFixed(1)})`;

/** Player/object hash-validation census. The counters live here because
 *  the dump is the bug-report surface; stateDebug owns the transitions. */
export const stateHashDiag = {
  checks: 0,
  mismatches: 0,
  transient: 0,
  requests: 0,
  reqPlayer: 0,
  reqObject: 0,
  cooldown: 0,
  stale: 0,
  causal: 0,
  warmup: 0,
  desync: 0,
  combatLag: 0,
  noDiff: 0,
  lastMismatch: '',
};

/** Chrome-only JS heap gauge - absent in Firefox/Safari, so the line
 *  degrades to nothing instead of lying. */
function heapLine(): string {
  const m = (performance as { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }).memory;
  return m ? ` heap ${(m.usedJSHeapSize / 1_048_576).toFixed(0)}/${(m.jsHeapSizeLimit / 1_048_576).toFixed(0)}MB` : '';
}

function pushBots(lines: string[], ctx: StateDebugContext): void {
  const tb = ctx.teamBots?.();
  if (!tb) {return;}
  const alive = tb.bots.filter((b): boolean => !b.isDead).length;
  lines.push(`teamBots: ${alive}/${tb.bots.length} alive over=${tb.over ?? '-'} score=${tb.scores.alpha}:${tb.scores.bravo} localTeam=${tb.teamOf.get('local') ?? '-'}`);
  for (const b of tb.bots) {
    lines.push(`  bot ${b.playerId.replace('bot:', '')} team=${b.team} dead=${b.isDead} hp=${b.botHp ?? '?'} sheep=${(b as { sheep?: number }).sheep ?? 0} pos=${fmt(b.position)}`);
  }
}



function pushWorld(lines: string[], w: StateDebugContext['world']): void {
  if (!w) {return;}
  const clock = w.matchEndsAt ? ` endsIn=${Math.max(0, Math.ceil((w.matchEndsAt - Date.now()) / 1000))}s` : '';
  lines.push(`mode: ${w.mode ?? '(none)'} localTeam: ${w.localTeam ?? '-'}${w.playbackMode ? ' PLAYBACK' : ''}${clock}`);
  if (w.teamScores) {lines.push(`teamScores: alpha=${w.teamScores.alpha} bravo=${w.teamScores.bravo}`);}
  if (w.ffaScores?.size) {lines.push(`ffaScores: ${[...w.ffaScores.entries()].map(([id, s]): string => `${id.replace('bot:', '')}=${s}`).join(' ')}`);}
}



function pushTopRows<T>(lines: string[], label: string, rows: T[], rowFmt: (r: T) => string): void {
  if (rows.length > 0) {lines.push(`  ${label}: ${rows.map(rowFmt).join(' ')}`);}
}

// Trail census - dead-trail bugs need attached/particles/slot per live
// trail, not just the projectile count.
function pushTrailCensus(lines: string[], ctx: StateDebugContext): void {
  const td = window.__trailDump?.() as TrailDump | undefined;
  if (!td) {return;}
  if (td.stats) {lines.push(`trailStats: ${Object.entries(td.stats).map(([k, v]): string => `${k}=${v}`).join(' ')}`);}
  if (td.pools) {lines.push(`pools: ${JSON.stringify(td.pools)}`);}
  pushCapped(lines, 'trail', td.trails, 24, TRAIL_ROW_DEF);
  lines.push(`ribbons: ${td.ribbons?.length ?? 0} live reapedStale=${(td as { reapedStale?: number }).reapedStale ?? 0} reapedBy:${(td as { reapedByTag?: string }).reapedByTag ?? '-'} ${JSON.stringify(td.ribbonBatch ?? null)}`);
  pushTopRows(lines, 'topGaps(b/s/c)', longestGaps(), (g): string => `${g.gapM.toFixed(1)}m${g.kind[0]}@${g.tag}#${g.slot}`);
  pushTopRows(lines, 'topSpans', topSpans(), (g): string => `${g.gapM.toFixed(1)}m@${g.tag}#${g.slot}`);
  pushTopRows(lines, 'topDep', depGaps(), (g): string => `${g.gapM.toFixed(1)}m@${g.name}`);
  // Total lit chain per slot - the "line of legal segments" a per-segment
  // scan can't see. A stale tail reads as a world-long chain.
  pushTopRows(lines, 'topChain', topChains(5), (c): string => `${c.lenM.toFixed(0)}m@${c.tag}#${c.slot}`);
  // Position-tagged rows - a frozen streak on screen maps to a slot by its
  // head/mid coords; sorted by fullness so the longest streaks lead.
  const rs = (td.ribbons ?? []).toSorted((a, b): number => ((b.count as number) ?? 0) - ((a.count as number) ?? 0)).slice(0, 16);
  for (const r of rs) {lines.push(`  rib ${JSON.stringify(slim(r, RIB_ROW_DEF))}`);}
  const orphans = td.ribbonOrphans;
  if (orphans && orphans.count > 0) {
    lines.push(`ribbonOrphans: ${orphans.count} overdue slots (sweep reaped ${(td.reapedStale as number) ?? 0} this session)`);
    pushCapped(lines, 'orphan', orphans.rows);
  } else {
    lines.push('ribbonOrphans: 0');
  }
  pushTrailExtras(lines, td, ctx);
}



// Crosshair probe near the top - the point of the dump is usually "what
// is THAT thing", so the answer shouldn't sit under the censuses.
function pushAimProbe(lines: string[], ctx: StateDebugContext): void {
  const aimScene = ctx.getScene?.(), aimCam = ctx.getCamera?.();
  if (!aimScene || !aimCam) {return;}
  try {
    const hits = aimProbe(aimScene, aimCam);
    lines.push(`aim: ${hits.length > 0 ? '' : '(no tagged object under crosshair)'}`);
    for (const h of hits) {lines.push(`  ${h}`);}
  } catch (error) {
    lines.push(`aim: probe failed ${(error as Error).message}`);
  }
}



// Frame-cost section - window.__perf carries the per-phase EMA table
// (gameLoop marks sim/balls/species/proj/fx/hud/render) plus draw calls
// and the GPU timer. The watchdog log ships the same snapshot on
// sustained <40fps; Alt+Q is the on-demand version. Unknown phases are
// printed as-is so new marks never need wiring here.
function renderStallsLine(spikes: Record<string, unknown>[]): string {
  const part = (s: Record<string, unknown>): string => `${s['ms']}ms@+${s['dProg']}prog/${s['dGeo']}geo/${s['dTex']}tex@${s['at']}s${s['shad'] ? 'SHAD' : ''}${s['calls'] === undefined ? '' : ` c${s['calls']}/t${s['tris']}k`}${s['progs'] ? `<${s['progs']}>` : ''}${s['born'] ? ` born{${s['born']}}` : ''}`;
  return `  renderStalls: ${spikes.map(part).join(' ')}`;
}

function pushPerfSpikeRows(lines: string[], rest: Record<string, number>): void {
  const maxPairs = Object.entries(rest).filter(([k]): boolean => k.startsWith('max:'));
  if (maxPairs.length > 0) {
    lines.push(`  spikes: ${maxPairs.map(([k, v]): string => `${k.slice(4)}=${v}`).join(' ')}`);
  }
  // Worst frame in the last ~5s with its own phase split - catches the
  // transient dips the EMA row smooths away.
  const wPairs = Object.entries(rest).filter(([k]): boolean => k.startsWith('w:'));
  if (wPairs.length > 0) {
    lines.push(`  worst: ${wPairs.map(([k, v]): string => `${k.slice(2)}=${v}`).join(' ')}`);
  }
  // Render-stall ring: >25ms single-frame stalls with program/geometry/
  // texture deltas - dProg>0 fingers shader compiles, flat counts mean
  // driver/GC. The windowed 'worst' row resets; hitches can't hide here.
  if (renderSpikes.length > 0) {
    lines.push(renderStallsLine(renderSpikes));
  }
  if (vfxShellSpikes.length > 0) {
    lines.push(`  vfxShellStalls: ${vfxShellSpikes.map((s): string => `${s['span']}ms(inner${s['inner']})@${s['at']}s`).join(' ')}`);
  }
}

function pushPerf(lines: string[]): void {
  const pd = window.__perf?.();
  if (!pd) {return;}
  const {gpu, draws, trisK} = pd as Record<string, number>;
  const rest = ((((Object.assign({}, pd))))) as Record<string, number>;
  delete rest.gpu; delete rest.draws; delete rest.trisK;
  const phasePairs = Object.entries(rest)
    .filter(([k, v]): boolean => !k.startsWith('max:') && !k.startsWith('w:') && k !== 'frame' && typeof v === 'number')
    .map(([k, v]): string => `${k}=${v}`);
  // budget stats arrive as {perFrame,worstItemMs,backlog} objects -
  // flatten to k:field so they survive the number-only filter above.
  for (const [k, v] of Object.entries(pd)) {
    if (typeof v === 'object' && v) {
      phasePairs.push(...Object.entries(v as Record<string, number>).map(([f, n]): string => `${k}.${f}=${n}`));
    }
  }
  // geo/tex are the renderer's live GPU-object counts - a line that
  // climbs linearly across a session is a leak fingerprint (the 2026-11-27
  // gib bake leak ran +4.5/sec unnoticed for weeks until a long soak).
  const info = (window as unknown as { __renderer?: { info?: { memory?: { geometries?: number; textures?: number } } } }).__renderer?.info?.memory;
  const memBit = info ? ` geo=${info.geometries ?? '?'} tex=${info.textures ?? '?'}` : '';
  lines.push(`perf: frame=${rest['frame']}ms gpu=${gpu?.toFixed(1) ?? '?'}ms draws=${draws} tris=${trisK}k${memBit}`);
  lines.push(`  ${phasePairs.join(' ')}`);
  pushPerfSpikeRows(lines, rest);
  // The max: accumulators were never reset - without this every spike row
  // fossilized the since-boot peak and one boot-time event masqueraded as
  // a recurring cost. Windowed per read like the worst: row.
  fxJobResetMax();
}



// Render pipeline census - pixel modes/AA live in settings + closure
// state, so the renderer self-registers __renderDump rather than the
// dump reaching in. buffer vs canvas size exposes the low-res demote
// case (mid-chain pass output landing below display res).
function pushRender(lines: string[]): void {
  const rd = window.__renderDump?.();
  if (!rd) {return;}
  const pm = ['RAW', 'SMOOTH', 'BAYER', 'ATKINSON'];
  lines.push(`render: pmode=${pm[rd['pmodeEff'] as number] ?? rd['pmodeEff']} (pick ${pm[rd['pmode'] as number]}) pscale=${rd['pscale']} res=${(rd['resScale'] as number).toFixed(2)}`);
  lines.push(`  aa=${rd['aaEff']} (pick ${rd['aa']}) msaa=${rd['msaa']} bloom=${rd['bloom']} postpro=${rd['postpro']} composer=${rd['composerOn']}`);
  lines.push(`  buffer=${rd['buffer']} canvas=${rd['canvas']} tone=${rd['toneMapping']} exp=${rd['exposure']}`);
  lines.push(`  passes: ${(rd['passes'] as string[]).join(' ')}`);
}



// Per-projectile row - pairs a dead trail with the shell that owns it.
// Ribbon health flags per lane: '!' stopped, 'L' lit on screen,
// '~N' pushes starved by the near-zero-velocity gate - a shell pushing
// every frame that still has count<2 is the silent no-trail case.
function pushProjectiles(lines: string[], ctx: StateDebugContext): void {
  let ribbonWarns = 0;
  for (const pr of ctx.projectiles) {
    const d = pr.dbg();
    const rib = d.ribbons.map((r): string => `${r.slot}:${r.count}${r.stopped ? '!' : ''}${r.lit ? 'L' : ''}${r.starved ? `~${r.starved}` : ''}`).join(',');
    if (d.ribbons.some((r): boolean => r.count < 2 && r.starved > 10)) {ribbonWarns += 1;}
    lines.push(`  proj ${pr.config.name} age=${pr.age.toFixed(2)}${pr.exploded ? ' EX' : ''} q=${JSON.stringify(d.trail)} rib=[${rib}]`);
  }
  if (ribbonWarns) {lines.push(`ribbonWarns: ${ribbonWarns} projectiles emit pushes but have NO ribbon samples`);}
}



/** Roster rows: every wire-known id (with render/terrain divergence)
 *  then rendered-but-not-wired locals (bots, dummies, stale ghosts).
 *  terrD = wire feet vs the drawn surface - negative past ~-0.5m means
 *  the wire holds the body under the visible ground (the render lift
 *  in remoteAnim covers the rest). */
type RosterRp = NonNullable<ReturnType<StateDebugContext['remotePlayers']['get']>>;

// Mesh-visibility chain for the invisible-enemy hunt: g = group.visible,
// in = reaches the Scene, det = frustum-detached, ch = hidden parents in
// the chain, mh = mesh-level visible=false count, sc = group scale (0 =
// corpse-shrink stuck). A live enemy reading g0/in0/ch>0/mh=all/sc~0 is
// the stuck state - the flags beside it name the owning gate.
function visDigest(rp: RosterRp): string {
  const pm = (rp as unknown as { model?: { model?: THREE.Object3D | null; _detached?: boolean } }).model;
  const grp = pm?.model;
  if (!grp) {return ' vis=no-model';}
  let inScene = false, chainHidden = 0, meshHidden = 0, meshTotal = 0;
  for (let p: THREE.Object3D | null = grp; p; p = p.parent) {
    if ((p as THREE.Scene).isScene) {inScene = true;}
    if (p.visible === false) {chainHidden += 1;}
  }
  grp.traverse((o): void => {
    const m = o as THREE.Mesh;
    if (m.isMesh || (m as unknown as THREE.SkinnedMesh).isSkinnedMesh) {
      meshTotal += 1;
      if (o.visible === false) {meshHidden += 1;}
    }
  });
  return ` vis=g${grp.visible ? 1 : 0}/in${inScene ? 1 : 0}/det${pm?._detached ? 1 : 0}/ch${chainHidden}/mh${meshHidden}of${meshTotal}/sc${grp.scale.x.toFixed(2)}`;
}

function wireRowTail(rp: RosterRp | undefined, renderD: number, terrD: number): string {
  if (!rp) {return ' NOT-RENDERED';}
  const terr = Number.isFinite(terrD) ? `${terrD.toFixed(1)}m` : '?';
  const dead = rp.isDead ? ` scale=${rp.scale.toFixed(2)}${rp.staleHidden ? ' STALE' : ''}${rp.frustumHidden ? ' FRUSTUM' : ''}` : '';
  return ` renderΔ=${renderD.toFixed(1)}m at=${fmt(rp.position)} terrΔ=${terr} sim=${rp.isSimulating}${dead}${visDigest(rp)}`;
}

function localRowTail(rp: RosterRp): string {
  return rp.isDead ? ` scale=${rp.scale.toFixed(2)}${rp.staleHidden ? ' STALE' : ''}` : '';
}

function pushRosterRows(lines: string[], ctx: StateDebugContext, wire: Map<string, RemotePlayerState>): void {
  for (const [id, ps] of wire) {
    const rp = ctx.remotePlayers.get(id);
    const renderD = rp ? Math.hypot(rp.position.x - ps.position.x, rp.position.y - ps.position.y, rp.position.z - ps.position.z) : -1;
    const terrD = rp?.terrain ? (ps.position.y - rp.eyeOff) - rp.terrain.getRenderedHeight(ps.position.x, ps.position.z) : Number.NaN;
    lines.push(`  wire ${id.slice(0, 20)} team=${ps.team ?? '-'} dead=${ps.isDead} hp=${ps.health} ping=${ps.ping ?? '?'} pos=${fmt(ps.position)}${wireRowTail(rp, renderD, terrD)}`);
  }
  for (const [id, rp] of ctx.remotePlayers) {
    if (wire.has(id)) {continue;}
    const {team} = (rp as { team?: string });
    lines.push(`  local ${id.slice(0, 20)} team=${team ?? '-'} dead=${rp.isDead} pos=${fmt(rp.position)}${localRowTail(rp)}`);
  }
}

type DiagNm = StateDebugContext['networkManager'];

function connLine(nm: DiagNm): string {
  const srvPing = nm.serverPingMs == null ? '?' : `${Math.round(nm.serverPingMs)}ms`;
  const asym = nm.srvAsymN > 0 ? ` asym: ${Math.round(nm.srvAsymMs)}ms(n=${nm.srvAsymN})` : '';
  const np = nm.netProbe;
  const drain = np?.drainMsMax ? ` drainMax: ${Math.round(np.drainMsMax)}ms drain1s: ${Math.round(np.drainMs1s ?? 0)}/${Math.round(np.drainMs1sMax ?? 0)}ms drainEv: ${np.drainTypes || 'none'}` : '';
  const probe = np ? ` lag: ${Math.round(np.lagMs)}ms coal: ${np.coalesced}${drain}` : '';
  const stalls = stallsLast30s();
  const cl = nm.clockLane;
  const clk = ` clk=${nm.clockIsSynced ? `1@${Math.round(nm.clockOffsetMs)}` : '0'} clkdg=${cl.pingDg}/${cl.pingDg + cl.pingStream},${cl.srvDg}/${cl.srvDg + cl.srvStream}${nm.clockStaleDrops > 0 ? ` stale=${nm.clockStaleDrops}` : ''}`;
  const snk = nm.starvationNackCount() > 0 ? ` snk=${nm.starvationNackCount()}` : '';
  const host = serverStamp.url.replace(/^[a-z]+:\/\//, '').replace(/\/.*$/, '');
  return `connected: ${nm.isConnected()} tier: ${nm.getTransportTier() ?? '-'} v${serverStamp.version}@${host} ping: ${nm.getPing()}ms srvPing: ${srvPing}${asym}${clk} loss: ${nm.getPacketLoss()}% jitter: ${nm.getJitter()}ms${probe}${snk}${stalls > 0 ? ` stallFrames30s=${stalls}` : ''}`;
}

function pushClientStats(lines: string[], ctx: StateDebugContext): void {
  // Bloom sync counters - only when they moved: resyncs firing per-shot
  // on a healthy client means the echo-heal loop itself is suspect.
  const bs = (window as unknown as { __bloomSync?: { probes: number; resyncs: number; misses: number } }).__bloomSync;
  if (bs && (bs.probes > 0 || bs.resyncs > 0 || bs.misses > 0)) {
    lines.push(`bloomSync: probes=${bs.probes} resyncs=${bs.resyncs} misses=${bs.misses}`);
  }
  // Ghost-delta distribution (server stamps every blast+beam hit since
  // 2026-11-27) - the victim-rewind squeeze decision needs this
  // distribution, not vibes.
  const gd = (window as unknown as { __gdStats?: { n: number; sum: number; max: number; over2: number; over4: number } }).__gdStats;
  if (gd && gd.n > 0) {
    lines.push(`ghostGd: n=${gd.n} mean=${(gd.sum / gd.n).toFixed(1)}m max=${gd.max}m >2m=${gd.over2} >4m=${gd.over4}`);
  }
  // Viewmodel row - "where's my gun": group hidden = the gameLoop gate
  // (dead/3p/spectate/orbit), mesh hidden = the switch envelope never
  // armed a weapon (the igun rung-0 same-slot case).
  const vm = ctx.viewModel;
  if (vm) {
    const shown = [...vm.weapons.entries()].filter(([, g]): boolean => g.visible).map(([i]): string => WeaponType[i] ?? String(i));
    lines.push(`vm: group=${vm.group.visible ? 'vis' : 'HIDDEN'} active=${WeaponType[vm.activeWeapon] ?? vm.activeWeapon} shown=[${shown.join(',') || 'none'}]`);
  }
  // Collider-vs-drawn-surface divergence around the player - the F1
  // overlay's numbers. Chord undercut reads as a positive mean bias.
  const td = terrainDivLine();
  if (td) {lines.push(td);}
}

function pushBattleLog(lines: string[]): void {
  if (battleLog.length === 0) {return;}
  lines.push('battleLog:');
  for (const k of battleLog.slice(-15)) {lines.push(`  ${k}`);}
}

function pushDeployDiagnostics(lines: string[]): void {
  if (deployLog.length === 0 && deployLive.length === 0) {return;}
  lines.push('', '--- deploy attempts (X presses) ---');
  for (const line of deployLog) {lines.push(`  ${  line}`);}
  for (const line of deployLive) {lines.push(`  live ${  line}`);}
}

function pushGateCensus(lines: string[]): void {
  // Always rendered: row-absent here means the loop module itself never
  // evaluated a frame, which is its own answer.
  const sg = (globalThis as { __simGates?: Record<string, number> }).__simGates;
  if (!sg) {
    lines.push('gates: NO-SIMGATES-OBJECT (loop never ran)');
    return;
  }
  lines.push(`gates: loop=${sg.loop ?? 0} sim=${sg.sim ?? 0} tickEnt=${sg.tickEnt ?? 0} lcFacade=${sg.lcFacade ?? 0} xDemo=${sg.xDemo ?? 0} xBoot=${sg.xBoot ?? 0} xHidOff=${sg.xHidOff ?? 0} classic=${sg.classicMode ?? 0} dtZero=${sg.dtZero ?? 0} hidFrame=${sg.hidFrame ?? 0} hidden=${document.hidden ? 1 : 0}`);
}

function pushLabDiagnostics(lines: string[]): void {
  // The scenario's own rows (hp/fires/lanes) - registered by labView only
  // while the lab is actually open.
  const ld = (window as { __labDump?: () => [string, [string, string][]] | undefined }).__labDump?.();
  if (!ld) {return;}
  lines.push(`lab: ${ld[0]}`);
  for (const [k, v] of ld[1]) {lines.push(`  ${k}: ${v}`);}
}

function pushAswDiagnostics(lines: string[]): void {
  // Locomotion split per remote (HA/A/S/W/ST/I) - registered by
  // game/remotes.ts; absent until the first remote accrues a bucket.
  const ad = (window as { __aswDump?: () => string[] }).__aswDump?.();
  if (ad?.length) {lines.push('asw (HA/A/S/W/ST/I % of life):', ...ad);}
}

function pushVerboseTail(lines: string[], ctx: StateDebugContext, verbose: boolean): void {
  // Verbose census - trail/ball/proj/shell row dumps, pool inventories,
  // GPU-slot audits. Actionable when hunting a specific render bug, pure
  // noise for a netcode paste - Ctrl+Alt+Q brings them back.
  if (verbose) {
    pushTrailCensus(lines, ctx);
    pushProjectiles(lines, ctx);
  } else {
    lines.push('verbose: Ctrl+Alt+Q for the full census (trails/pools/projectiles/bots)');
  }
  pushBattleLog(lines);
  pushDeployDiagnostics(lines);
  pushGateCensus(lines);
  pushLabDiagnostics(lines);
  pushAswDiagnostics(lines);
}

/** Near-me scene scan - "what am I standing on". Walks the scene for
 *  every mesh within a few meters of the player, so a paste made while
 *  standing on a stuck object names exactly what it is - regardless of
 *  which object family spawned it. Skips the camera-attached viewmodel
 *  (ancestor-is-camera test) and high-vertex terrain chunks; anything
 *  left is small close geometry. Wire pickups get enriched with their
 *  wire id/kind by proximity match so zombies are identifiable in one
 *  line: a coin mesh with no wire-id tag within 1.5m is not wire-backed. */
function nearMeLines(ctx: StateDebugContext): string[] {
  const scene = ctx.getScene?.();
  if (!scene) {return [];}
  const cam = ctx.getCamera?.();
  const me = ctx.getPlayer().pos;
  const RADIUS = 4;
  const pm = ctx.world?.netPickups as NearPickupMap;
  const hits: { d: number; label: string }[] = [];
  const wp = { x: 0, y: 0, z: 0 };
  scene.traverse((o): void => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !o.visible) {return;}
    if (hasCameraAncestor(o, cam)) {return;}
    const geo = mesh.geometry as THREE.BufferGeometry | undefined;
    const verts = geo?.attributes?.position?.count ?? 0;
    if (verts > 2000) {return;} // terrain chunks / big static geo
    o.updateWorldMatrix(true, false);
    const e = o.matrixWorld.elements;
    wp.x = e[12]!; wp.y = e[13]!; wp.z = e[14]!;
    const d = Math.hypot(wp.x - me.x, wp.y - me.y, wp.z - me.z);
    if (d > RADIUS) {return;}
    hits.push({ d, label: nearMeshLabel(o, mesh, verts, wp, d, wireTagAt(pm, wp)) });
  });
  hits.sort((a, b): number => a.d - b.d);
  const rows = hits.slice(0, 12);
  const out = [`nearme: ${hits.length} meshes within ${RADIUS}m${hits.length > rows.length ? ` (+${hits.length - rows.length} more)` : ''}`,
    ...rows.map((h): string => `  ${h.label}`)];
  if (ctx.getNuggets) {
    out.push(...nearNuggetLines(ctx.getNuggets, me, RADIUS, pm));
  }
  return out;
}

type NearPickupEnt = { kind?: string; nugget?: { pos: { x: number; y: number; z: number } } };
type NearPickupMap = Map<number, NearPickupEnt> | undefined;
type NearPos = { x: number; y: number; z: number };
type NearNugget = {
  pos: NearPos;
  kind?: string;
  val?: number;
  serverOwned: boolean;
  collected: boolean;
  dead: boolean;
  atRest: boolean;
};

function hasCameraAncestor(o: THREE.Object3D, cam: THREE.Camera | null | undefined): boolean {
  // Viewmodel skip: any ancestor chain that reaches the camera is a gun.
  for (let a: THREE.Object3D | null = o.parent; a; a = a.parent) {
    if (cam && a === cam) {return true;}
  }
  return false;
}

function wireTagAt(pm: NearPickupMap, wp: NearPos): string {
  if (!pm) {return '';}
  // Wire-pickup enrichment: nearest wire pickup within 1.5m of the mesh.
  for (const [id, ent] of pm) {
    const pp = ent.nugget?.pos;
    if (!pp) {continue;}
    if (Math.hypot(pp.x - wp.x, pp.y - wp.y, pp.z - wp.z) < 1.5) {
      return ` WIRE#${id}:${ent.kind ?? '?'}`;
    }
  }
  return '';
}

function nearMeshLabel(o: THREE.Object3D, mesh: THREE.Mesh, verts: number,
    wp: NearPos, d: number, wireTag: string): string {
  // Label: own type + first non-empty name up the chain.
  let nm2 = o.name;
  for (let a: THREE.Object3D | null = o.parent; !nm2 && a; a = a.parent) {nm2 = a.name;}
  const inst = (mesh as unknown as THREE.InstancedMesh).isInstancedMesh ? `x${(mesh as unknown as THREE.InstancedMesh).count}` : '';
  // Identity hints for unnamed meshes: the markProbe dbg tag (fxMesh
  // labels), geometry class, and material color - a zombie lump with no
  // name still narrows to a system by shape+tint in one line.
  const {dbg} = (o.userData as { dbg?: { kind?: string; label?: string } });
  const dbgTag = dbg ? ` dbg=${dbg.label ?? dbg.kind ?? '?'}` : '';
  const geo = mesh.geometry as THREE.BufferGeometry | undefined;
  const geoT = geo?.constructor?.name?.replace(/Geometry$/, '') ?? '?';
  const mat = mesh.material as THREE.MeshStandardMaterial | undefined;
  const col = mat?.color ? `#${mat.color.getHexString()}` : '';
  return `${mesh.type}${inst}${nm2 ? ` "${nm2}"` : ''} v${verts}:${geoT}${col}@(${wp.x.toFixed(1)},${wp.y.toFixed(1)},${wp.z.toFixed(1)}) d=${d.toFixed(2)}m${wireTag}${dbgTag}`;
}

function nuggetWire(wid: number | undefined, serverOwned: boolean): string {
  if (wid !== undefined) {return `WIRE#${wid}`;}
  return serverOwned ? 'NOWIRE-zombie' : 'local';
}

function nuggetState(n: NearNugget): string {
  if (n.dead) {return 'dead';}
  if (n.collected) {return 'fading';}
  if (n.atRest) {return 'rest';}
  return 'live';
}

/** Nugget-level scan: pickups render instanced (pool mesh at origin), so
 *  the mesh-walk can never see them - the zombie-coin question is only
 *  answerable here. WIRE#id = netPickups entry owns this nugget; NOWIRE =
 *  nothing on the wire backs it (zombie visual or local loot). */
function nearNuggetLines(getNuggets: NonNullable<StateDebugContext['getNuggets']>,
    me: NearPos, radius: number, pm: NearPickupMap): string[] {
  const wireOf = new Map<object, number>();
  for (const [id, ent] of pm ?? []) {
    const n = (ent as { nugget?: object }).nugget;
    if (n) {wireOf.set(n, id);}
  }
  const near: string[] = [];
  for (const n of getNuggets()) {
    const d = Math.hypot(n.pos.x - me.x, n.pos.y - me.y, n.pos.z - me.z);
    if (d > radius) {continue;}
    const wire = nuggetWire(wireOf.get(n as object), n.serverOwned);
    const st = nuggetState(n);
    near.push(`  nugget ${n.kind ?? '?'}${n.val && n.val > 1 ? ` v${n.val}` : ''} ${wire} ${st}${n.serverOwned ? ' srv' : ''}@(${n.pos.x.toFixed(1)},${n.pos.y.toFixed(1)},${n.pos.z.toFixed(1)}) d=${d.toFixed(2)}m`);
  }
  return [`nearnugs: ${near.length} within ${radius}m`, ...near];
}

/** Rendered pickup census - the "coins on the floor" cross-check. Lists
 *  each wire pickup the client renders (id/kind/pos/fading) nearest-first
 *  against the player, so a paste can be diffed against /admin/pickups
 *  server truth: a rendered id the server lacks is a zombie, a matching
 *  id at a divergent pos is a displacement, and a coin overlapping the
 *  player that never banks is a scan failure. */
function pickupCensusLines(ctx: StateDebugContext): string[] {
  type Ent = { kind?: string; nugget?: { pos: { x: number; y: number; z: number }; collected?: boolean; settled?: boolean } };
  const pm = ctx.world?.netPickups as Map<number, Ent> | undefined;
  if (!pm) {return [];}
  const parked = (ctx.world as { netPickupsParked?: Map<number, Ent> }).netPickupsParked;
  const me = ctx.getPlayer().pos;
  const rows = [...pm.entries()].map(([id, e]): { id: number; e: Ent; d: number } => {
    const pos = e.nugget?.pos;
    return { id, e, d: pos ? Math.hypot(pos.x - me.x, pos.y - me.y, pos.z - me.z) : 9999 };
  }).toSorted((a, b): number => a.d - b.d);
  // Settle-state census: the hash lane reads pos null for any nugget
  // whose settled flag never flipped - a zero-vel spawn (roster rows
  // carry vel 0,0,0 for server-rested pickups) can never settle in
  // tumbleRun, which no-ops on zero velocity. unsettled>0 with constant
  // positions is that unhealable-desync signature.
  let unsettled = 0;
  let unsettledIds = '';
  for (const { id, e } of rows) {
    if (e.nugget && e.nugget.settled === false && !e.nugget.collected) {
      unsettled += 1;
      if (unsettledIds.length < 60) {unsettledIds += `${unsettledIds ? ',' : ''}#${id}`;}
    }
  }
  const head = `pickups: ${pm.size} rendered${parked?.size ? ` +${parked.size} parked` : ''}${unsettled ? ` unsettled=${unsettled}[${unsettledIds}]` : ''}`;
  if (rows.length === 0) {return [head];}
  const near = rows.slice(0, 8).map(({ id, e, d }): string => {
    const pos = e.nugget?.pos;
    const pstr = pos ? `${pos.x.toFixed(1)},${pos.y.toFixed(1)},${pos.z.toFixed(1)}` : '?';
    return `#${id}:${e.kind ?? '?'}@(${pstr}) d=${d.toFixed(1)}m${e.nugget?.collected ? ' FADING' : ''}${e.nugget?.settled === false ? ' UNSETTLED' : ''}`;
  });
  return [`${head} nearest=[${near.join(' ')}]${rows.length > 8 ? ` +${rows.length - 8} more` : ''}`];
}

export function diagLines(ctx: StateDebugContext, verbose = false): string[] {
  const nm = ctx.networkManager;
  const p = ctx.getPlayer();
  const wire = nm.getPlayers();
  const lines: string[] = [
    `localId: ${nm.getLocalPlayerId()}`,
    connLine(nm),
    (nm as unknown as { telemetry?: { qualityDump?: (now: number) => string } }).telemetry?.qualityDump?.(Date.now()) ?? 'nethist90s: unavailable',
    `net: up ${(nm.bandwidth().up / 1024).toFixed(1)}KB/s down ${(nm.bandwidth().down / 1024).toFixed(1)}KB/s${nm.handlerThrows ? ` throws:${nm.handlerThrows}` : ''}${heapLine()}`,
    `local: dead=${p.isDead} hp=${p.health} pos=${fmt(p.pos)} vel=${fmt(p.vel)} yaw=${p.yaw.toFixed(2)} pitch=${p.pitch.toFixed(2)} onGround=${p.onGround}`,
    `lastSentPos: ${fmt(ctx.getLastSentPos())}`,
  ];
  pushClientStats(lines, ctx);
  pushWorld(lines, ctx.world);
  if (verbose) {pushRender(lines);}
  pushPerf(lines);
  pushAimProbe(lines, ctx);
  // Netcode census - corrections/claim verdicts answer "why did it
  // rubberband / why didn't that hit land" before the row dumps.
  lines.push(...netProbeLines());
  lines.push(`statehash: chk=${stateHashDiag.checks} mm=${stateHashDiag.mismatches} transient=${stateHashDiag.transient} req=${stateHashDiag.requests} playerReq=${stateHashDiag.reqPlayer} objReq=${stateHashDiag.reqObject} cool=${stateHashDiag.cooldown} stale=${stateHashDiag.stale} causal=${stateHashDiag.causal} warm=${stateHashDiag.warmup} desync=${stateHashDiag.desync} combatLag=${stateHashDiag.combatLag} noDiff=${stateHashDiag.noDiff} last=${stateHashDiag.lastMismatch || '-'}`);
  // Prediction-parity ledger - misses where wire truth disagreed with a
  // local prediction (blast echoes, pickup rests, unprompted shoves).
  lines.push(...parityLines());
  // Intel feed liveness - markers/healthbars die when contacts expire;
  // age>2.5s starves them, age<1s with contacts=0 means the server
  // stamped nothing (LOS/sweep side, not the wire).
  const idiag = intelDiag();
  lines.push(`intel: age=${idiag.ageMs < 0 ? 'never' : `${(idiag.ageMs / 1000).toFixed(1)}s`} contacts=${idiag.contacts}`);
  // Contact keys (~ = mem ghost) - the deploy/creature IFF namespaces
  // ride this feed, so a missing marker asks "is the key even here?".
  if (idiag.keys.length > 0) {lines.push(`intelkeys: ${idiag.keys.join(' ')}`);}
  // Overlay census - leaked halos/healthbars read as rows whose writer
  // stopped ticking them (ageMs in the seconds, id in no roster).
  lines.push(...overlayCensusLines());
  lines.push(...dmgPaintLines());
  lines.push(`remotes: ${ctx.remotePlayers.size} rendered / ${wire.size} known`);
  pushRosterRows(lines, ctx, wire);
  if (verbose) {pushBots(lines, ctx);}
  lines.push(
    `projectiles: ${ctx.projectiles.length} live`,
    ...pickupCensusLines(ctx),
    ...nearMeLines(ctx),
    `uptime: ${(performance.now() / 1000).toFixed(0)}s`,
    `deploy: ${deployStamp()} · server v${serverStamp.version}${serverStamp.build === '?' ? '' : ` (${serverStamp.build})`} · ${serverStamp.url}`,
    staleLine(),
  );
  pushVerboseTail(lines, ctx, verbose);
  return dedupe(lines);
}

/** Damage-number paint census: every spawn in the last ~15s with its color
 *  (weapon color = predicted, #ffe08a = server echo repaint), plus the
 *  hitvis stamp/confirm stream. A double-paint convicts itself here:
 *  same spot, sub-second apart - the colors name the lane. */
function dmgPaintLines(): string[] {
  const now = performance.now();
  const recent = dmgPaintLog.filter((e): boolean => now - e.t < 15_000);
  if (recent.length === 0 && hitvisRing.length === 0) {return [];}
  const out = [`dmgpaints: ${recent.length} in 15s`];
  for (const e of recent.slice(-12)) {
    out.push(`  ${Math.round(e.dmg)} ${e.color} age=${((now - e.t) / 1000).toFixed(1)}s @${e.x.toFixed(0)},${e.z.toFixed(0)}`);
  }
  // same-neighborhood pairs within a second - the double-paint signature
  for (let i = 0; i < recent.length; i += 1) {
    for (let j = i + 1; j < recent.length; j += 1) {
      const a = recent[i]!; const b = recent[j]!;
      if (b.t - a.t > 1200) {break;}
      const d = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
      if (d < 3.5) {out.push(`  PAIR ${Math.round(a.dmg)}${a.color} + ${Math.round(b.dmg)}${b.color} gap=${Math.round(b.t - a.t)}ms d=${d.toFixed(1)}m`);}
    }
  }
  const hv = hitvisRing.slice(-10);
  if (hv.length > 0) {
    out.push('hitvis:');
    for (const e of hv) {
      out.push(`  ${e.kind} ${e.victim}${e.lane ? ` lane=${e.lane}` : ''}${e.pending === undefined ? '' : ` pend=${e.pending}`} age=${((now - e.t) / 1000).toFixed(1)}s`);
    }
  }
  return out;
}

/** Overlay census rows for the dump - player indicators sorted by
 *  writer-tick age desc (a leaked halo is a multi-second age on an id no
 *  roster carries), capped so a healthy dump stays short. Health bars
 *  self-expire, so their census is just keys + counts. */
function overlayCensusLines(): string[] {
  const ind = indicatorsDiag();
  const out = [`indicators: ${ind.total} live`];
  const rows = ind.rows.slice(0, 14);
  for (const r of rows) {
    out.push(`  ${r.id}${r.hidden ? ' (hidden)' : ''} age=${r.ageMs}ms ${r.cls}`);
  }
  if (ind.rows.length > rows.length) {out.push(`  +${ind.rows.length - rows.length} more`);}
  const hb = healthBarDiag();
  out.push(`hpbars: ${hb.players.length} player${hb.players.length === 0 ? '' : ` [${hb.players.join(' ')}]`} +${hb.repairs} repair +${hb.balls} ball`);
  return out;
}

// Identical lines bunch to `line ×N` at their first occurrence - the
// aim probe prints one row per hit so a 5-dot trail pastes five copies;
// parity/battle rows repeat the same way. Non-consecutive dupes bunch
// too (ABABAB → A ×3, B ×3): interleaving is lost but ordering of
// distinct lines and every distinct line's content survive.
function dedupe(lines: string[]): string[] {
  const out: string[] = [];
  const seen = new Map<string, { idx: number; n: number }>();
  for (const l of lines) {
    const s = seen.get(l);
    if (s) {
      s.n += 1;
      out[s.idx] = `${l} ×${s.n}`;
    } else {
      seen.set(l, { idx: out.length, n: 1 });
      out.push(l);
    }
  }
  return out;
}

// Sections self-register via registerDiag() in the owning modules -
// every field optional so a module that never loaded degrades to a
// missing line, not a thrown dump.
interface TrailDump {
  stats?: Record<string, number>;
  pools?: Record<string, unknown>;
  trails?: Record<string, unknown>[];
  ribbons?: Record<string, unknown>[];
  ribbonBatch?: unknown;
  ribbonOrphans?: { count: number; slots: number[]; rows: Record<string, unknown>[] };
  litAudit?: { lit: number; unowned: number[] };
  reapedLit?: number;
  reapedStale?: number;
  inst?: unknown;
  swarm?: unknown;
  fx?: unknown;
  geoNaN?: Record<string, unknown>[];
  ballDots?: Record<string, unknown>[];
  balls?: { viewPos?: string; rows?: Record<string, unknown>[] };
}

// Default-value suppression - rows repeat ~10 fields that are always the
// same (attached:true, stopped:false, starved:0 ...), so a paste is 90%
// boilerplate and the anomaly hides in it. Fields drop ONLY when they
// equal the default; anything odd survives verbatim.
function slim(r: Record<string, unknown>, def?: Record<string, unknown>): Record<string, unknown> {
  if (!def) {return r;}
  const o: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(r)) {
    if (k in def && v === def[k]) {continue;}
    o[k] = v;
  }
  return o;
}



// Row dumps are per-live-entity - bound them or a busy fight turns the
// paste into a novel. Totals stay exact; rows beyond the cap get an
// omitted count.
function pushCapped(lines: string[], label: string, arr: Record<string, unknown>[] | undefined, cap = 24, def?: Record<string, unknown>): void {
  const rows = arr ?? [];
  for (const r of rows.slice(0, cap)) {lines.push(`  ${label} ${JSON.stringify(slim(r, def))}`);}
  if (rows.length > cap) {lines.push(`  ... ${rows.length - cap} more ${label}s`);}
}

// Per-section defaults - chosen so the *interesting* state always prints.
const TRAIL_ROW_DEF = { attached: true, paused: false, waiting: 0, ended: false, loop: true, emVis: true, emRoot: 'Scene', emScale: 1, inPool: false, hasPs: true };
const RIB_ROW_DEF = { pushed: 0, stopped: false, bb: true, lit: false, starved: 0 };
const BALL_ROW_DEF = { net: true };
const BALL_RIB_DEF = { stopped: false, lit: false, starved: 0 };
const BALL_DOTS_DEF = { timer: 0, lastLive: 0 };

// The extras half of the trail census: GPU-buffer audits (lit-but-unowned
// slots - frozen streaks no RibbonTrail object owns, reapedLit counts the
// ones the sweeper already blacked out), instancing/species pool inventory,
// and the oldest-shell line that surfaces the next immortal early.
function pushTrailExtras(lines: string[], td: TrailDump, ctx: StateDebugContext): void {
  if (td.litAudit) {
    const {unowned} = td.litAudit;
    lines.push(`litAudit: lit=${td.litAudit.lit} unowned=${unowned.length}${unowned.length > 0 ? ` slots=[${  unowned.slice(0, 12).join(',')  }${unowned.length > 12 ? ',...' : ''  }]` : ''} reaped=${td.reapedLit ?? 0}`);
  }
  if (td.inst) {lines.push(`instPools: ${JSON.stringify(td.inst)}`);}
  if (td.swarm) {lines.push(`swarm: ${JSON.stringify(td.swarm)}`);}
  if (td.fx) {lines.push(`fx: ${JSON.stringify(td.fx)}`);}
  // NaN-geometry sniffer rows - owner path + attr signature, so the next
  // "radius is NaN" console burst already names its source.
  if (td.geoNaN?.length) {lines.push(`geoNaN: ${td.geoNaN.map((h): string => `${h.uuid}@${h.at}s ${h.owner}${h.tag ? `<${h.tag}>` : ''}`).join(' | ')}`);}
  pushBallCensus(lines, td);
  pushShellAudit(lines, ctx);
  pushUnclaimed(lines, td);
}



// Ball trail census - emit gates (speed >0.7, cam <200m) vs outputs
// (live dots, ribbon samples). "spd=0 dots=0" everywhere = the shared
// starvation case; "dots>0 but no sparkle" = a render/batch break.
function pushBallCensus(lines: string[], td: TrailDump): void {
  if (td.ballDots) {lines.push(`ballDots: ${JSON.stringify(td.ballDots)}`);}
  if (td.balls) {
    lines.push(`balls: ${td.balls.rows?.length ?? 0} live viewPos=${td.balls.viewPos ?? '?'}`);
    for (const r of td.balls.rows ?? []) {
      const s = slim(r, BALL_ROW_DEF);
      // Nested rib/dots records get their own defaults - same idea as
      // the flat slim, one level down.
      if (Array.isArray(s.rib)) {s.rib = (s.rib as Record<string, unknown>[]).map((x): { [x: string]: unknown; } => slim(x, BALL_RIB_DEF));}
      if (s.dots && typeof s.dots === 'object') {s.dots = slim(s.dots as Record<string, unknown>, BALL_DOTS_DEF);}
      lines.push(`  ball ${JSON.stringify(s)}`);
    }
  }
}



// Projectile audit - the oldest-shell line surfaces the next immortal
// early; the offWorld count catches shells that escaped the sane-bounds
// box (a garbage trail census usually traces back to one of these).
function pushShellAudit(lines: string[], ctx: StateDebugContext): void {
  const aged = ctx.projectiles.toSorted((a, b): number => b.age - a.age).slice(0, 5);
  if (aged.length > 0) {
    lines.push(`oldest: ${aged.map((pr): string => `${pr.config.name}@${pr.age.toFixed(1)}s(${pr.pos.x.toFixed(0)},${pr.pos.y.toFixed(0)},${pr.pos.z.toFixed(0)})`).join(' ')}`);
  }
  let offWorld = 0;
  let gt4 = 0; let gt8 = 0; let sky = 0; let overTtl = 0; let overExploded = 0;
  for (const pr of ctx.projectiles) {
    if (pr.pos.y < -500 || Math.abs(pr.pos.x) > 4000 || Math.abs(pr.pos.z) > 4000) {offWorld += 1;}
    if (pr.age > 4) {gt4 += 1;}
    if (pr.age > 8) {gt8 += 1;}
    if (pr.pos.y > 120) {sky += 1;}
    const ttl = pr.fuseTtl();
    if (!pr.exploded && ttl !== undefined && pr.fuseAge() > ttl + 0.5) {overTtl += 1;}
    if (pr.explodedAgeS > 10.5) {overExploded += 1;}
  }
  if (offWorld) {lines.push(`offWorld: ${offWorld} projectiles outside sane bounds`);}
  // Age/sky census. gt4/gt8 are informational only: several shells have
  // legitimate 12-20s fuses, so the old hard-8s zombie verdict was a false
  // positive. The real zombie tripwires are a live shell past its own fuse
  // (the client fuse should already have popped it) or an exploded corpse
  // past the 10s watchdog grace. sky120 remains the escape-class tell.
  lines.push(`shells: live=${ctx.projectiles.length} gt4s=${gt4} gt8s=${gt8} sky120=${sky} overTtl=${overTtl} overExploded=${overExploded}`);
}


function pushUnclaimed(lines: string[], td: TrailDump): void {
  for (const [k, v] of Object.entries(td)) {
    if (TRAIL_CLAIMED.has(k) || v == null) {continue;}
    const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    if (!s || s === '{}' || s === '[]') {continue;}
    lines.push(`${k}: ${s.length > 600 ? `${s.slice(0, 600)  }...` : s}`);
  }
}



// Generic pass-through - collectDiag merges EVERY registerDiag section,
// so keys this census has no bespoke format for must still reach the
// paste; before this sweep, glitches/visAudit/the net reject censuses
// and vfx.drivers were collected and silently dropped.
const TRAIL_CLAIMED = new Set([
  'stats', 'pools', 'trails', 'ribbons', 'ribbonBatch', 'ribbonOrphans',
  'litAudit', 'reapedLit', 'inst', 'swarm', 'fx', 'geoNaN', 'ballDots', 'balls',
]);
