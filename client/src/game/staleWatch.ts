// Stale-FX census: the self-expiring visual lists (scorch 5s, splat 45s,
// explosions/implosions seconds) are reaped by updateDeadList each frame,
// so any entry that survives multiple 15s sweeps is a frozen leak by
// construction - its update or dispose path stopped running. The warn
// ships to POST /client-log automatically (WARN+), so a local play
// session convicts the leaking system in server_bun/logs/client_warning.log
// with zero user steps. Identity-tracked, not age-tracked, so the decal
// classes don't need new fields.
import { ChildLogger } from '../core/Logger.js';
import { fxLaneProbe } from './gameLoop.js';
import type { WorldState } from './worldState.js';

const log = new ChildLogger('StaleWatch');

const SWEEP_MS = 15_000;

interface Tracked {
  name: string;
  list: (w: WorldState) => object[];
  // consecutive sweeps an entry may survive before conviction:
  // scorch/explosion design lives are seconds, so 2 sweeps (>=15s alive)
  // is already impossible for a healthy entry; splats live 45s by design.
  sweepsToConvict: number;
}

const TRACKED: Tracked[] = [
  { name: 'scorches', list: (w) => w.scorches, sweepsToConvict: 2 },
  { name: 'explosions', list: (w) => w.explosions, sweepsToConvict: 2 },
  { name: 'implosions', list: (w) => w.implosions, sweepsToConvict: 2 },
  { name: 'splats', list: (w) => w.splats, sweepsToConvict: 4 },
];

let started = false;
let ringSurplusSweeps = 0;
const probeSnap: { fxTicks: number; beats: Map<string, number> } = { fxTicks: 0, beats: new Map() };

/** Terrain/deploy census: field rings (deployable range decals) have no
 *  lifetime - the owning deployable's dispose is the only release - so
 *  rings must never outnumber live deploys (each deploy owns at most
 *  one). A surplus is a leaked-ring conviction: deployGone lost or a
 *  dispose path skipped. The tint tally names the kind (loiter is the
 *  red one: 1,0.5,0.2). */
export interface StaleProbes {
  fieldRings: () => { count: number; tints: Record<string, number> } | null;
  deployCount: () => number;
}

function sweepFieldRings(probes: StaleProbes): void {
  const rings = probes.fieldRings();
  if (!rings) { return; }
  const deploys = probes.deployCount();
  // Two consecutive surplus sweeps convict: a death-anim dispose lag
  // can transiently skew one sweep, but 15s apart only a real leak
  // persists. Surplus = rings - deploys since each deploy owns at most
  // one ring.
  const surplus = rings.count - deploys;
  ringSurplusSweeps = surplus > 0 ? ringSurplusSweeps + 1 : 0;
  if (ringSurplusSweeps >= 2) {
    log.warn(`stale fieldRings: ${rings.count} ring decals vs ${deploys} live deploys - surplus ${surplus} across ${ringSurplusSweeps} sweeps (tints: ${JSON.stringify(rings.tints)})`, {
      system: 'fieldRings', rings: rings.count, deploys, surplus, tints: rings.tints,
    });
  }
}

function sweepSystem(t: Tracked, mem: Map<object, number>, world: WorldState): void {
  const list = t.list(world);
  const present = new Set<object>(list);
  // Drop entries that rotated out - healthy churn.
  for (const key of mem.keys()) { if (!present.has(key)) { mem.delete(key); } }
  for (const entry of list) { mem.set(entry, (mem.get(entry) ?? 0) + 1); }
  const stale = list.filter((e) => (mem.get(e) ?? 0) >= t.sweepsToConvict);
  if (stale.length === 0) { return; }
  reportStale(t, list.length, stale, mem);
}

function laneProbeDelta(laneName: string): { beats: number; dt: number | undefined; dFx: number; dBeats: number } {
  const beats = fxLaneProbe.beats.get(laneName) ?? 0;
  return {
    beats,
    dt: fxLaneProbe.lastDt.get(laneName),
    dFx: fxLaneProbe.ticks - probeSnap.fxTicks,
    dBeats: beats - (probeSnap.beats.get(laneName) ?? 0),
  };
}

function reportStale(t: Tracked, live: number, stale: object[], mem: Map<object, number>): void {
  let oldestSweeps = 0;
  for (const e of stale) { oldestSweeps = Math.max(oldestSweeps, mem.get(e) ?? 0); }
  // Autopsy the sample: age/dead are compile-time-private but the census
  // needs them - a NaN age convicts dt poisoning, a small age on an old
  // object convicts the lane (update not running), a large age past
  // LIFETIME convicts the death edge itself.
  const inner = stale[0] as { age?: number; dead?: boolean; entry?: unknown } | undefined;
  // Lane-heartbeat delta since the last conviction anywhere: fxTicks=0
  // convicts the fx stage wholesale (demoPaused wedge / loop pathology);
  // fxTicks advancing but this lane's beats flat convicts the rotation;
  // both advancing convicts the objects themselves (dt poison/replaced
  // entries). Static analysis cleared all three once - measure, don't argue.
  const laneName = t.name === 'scorches' || t.name === 'splats' ? 'scorch' : t.name;
  const { dt, dFx, dBeats } = laneProbeDelta(laneName);
  log.warn(`stale ${t.name}: ${stale.length}/${live} entries alive ${oldestSweeps * (SWEEP_MS / 1000)}s+ (design life exceeded) sample=${stale[0]?.constructor?.name ?? '?'} age=${inner?.age} dead=${inner?.dead} hasEntry=${Boolean(inner?.entry)} fxTicks+${dFx} laneBeats+${dBeats} laneDt=${dt}`, {
    system: t.name, convicted: stale.length, live, oldestSweeps, age: inner?.age, dead: inner?.dead, hasEntry: Boolean(inner?.entry), dFxTicks: dFx, dLaneBeats: dBeats, laneDt: dt,
  });
}

export function startStaleWatch(world: WorldState, probes?: StaleProbes): void {
  if (started) { return; }
  started = true;
  // Per-system survivor memory: object -> consecutive sweeps seen.
  const memory = new Map<Tracked, Map<object, number>>();
  for (const t of TRACKED) { memory.set(t, new Map()); }

  setInterval((): void => {
    for (const t of TRACKED) { sweepSystem(t, memory.get(t)!, world); }
    if (probes) { sweepFieldRings(probes); }
    probeSnap.fxTicks = fxLaneProbe.ticks;
    probeSnap.beats = new Map(fxLaneProbe.beats);
  }, SWEEP_MS);
}
