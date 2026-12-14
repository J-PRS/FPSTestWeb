// Stale-FX census: the self-expiring visual lists (scorch 5s, splat 45s,
// explosions/implosions seconds) are reaped by updateDeadList each frame,
// so any entry that survives multiple 15s sweeps is a frozen leak by
// construction - its update or dispose path stopped running. The warn
// ships to POST /client-log automatically (WARN+), so a local play
// session convicts the leaking system in server_bun/logs/client_warning.log
// with zero user steps. Identity-tracked, not age-tracked, so the decal
// classes don't need new fields.
import { ChildLogger } from '../core/Logger.js';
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

export function startStaleWatch(world: WorldState, probes?: StaleProbes): void {
  if (started) { return; }
  started = true;
  // Per-system survivor memory: object -> consecutive sweeps seen.
  const memory = new Map<Tracked, Map<object, number>>();
  for (const t of TRACKED) { memory.set(t, new Map()); }

  setInterval((): void => {
    for (const t of TRACKED) {
      const mem = memory.get(t)!;
      const list = t.list(world);
      const present = new Set<object>(list);
      // Drop entries that rotated out - healthy churn.
      for (const key of mem.keys()) { if (!present.has(key)) { mem.delete(key); } }
      let convicted = 0;
      let oldestSweeps = 0;
      for (const entry of list) {
        const n = (mem.get(entry) ?? 0) + 1;
        mem.set(entry, n);
        if (n >= t.sweepsToConvict) { convicted += 1; }
        if (n > oldestSweeps) { oldestSweeps = n; }
      }
      if (convicted > 0) {
        const sample = list.find((e) => (mem.get(e) ?? 0) >= t.sweepsToConvict);
        log.warn(`stale ${t.name}: ${convicted}/${list.length} entries alive ${oldestSweeps * (SWEEP_MS / 1000)}s+ (design life exceeded) sample=${sample?.constructor?.name ?? '?'}`, {
          system: t.name, convicted, live: list.length, oldestSweeps,
        });
      }
    }
    if (probes) { sweepFieldRings(probes); }
  }, SWEEP_MS);
}
