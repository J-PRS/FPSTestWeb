// Prebaked weapon AO, loaded on demand.
//
// The live bake is ~100ms of main-thread raycasts per weapon and keeps boot
// frames unstable for seconds. A prebake is the exact same bake output
// (attributes + wear-atlas inputs, gzipped JSON produced by
// _tools/bake_weapon_ao.ts); applying it replays the bake deterministically.
// A missing or broken file falls back to the live bake, so rollback is
// deleting the file.
import type * as THREE from 'three';
import { gunzipSync, strFromU8 } from 'fflate';
import { applyBakedAO, type BakedAOData } from '../effects/vertexAO.js';

// Bins ride the vite asset graph, not public/: the build fingerprints
// them (assets/w<id>_ao-<contenthash>.bin), so an unchanged bin keeps its
// URL across deploys (players never re-download it) and a regenerated bin
// is a new URL - no cache invalidation logic, correctness by construction.
// eager inlines only the URL strings; the bin bytes still fetch lazily
// per weapon. public/-served files get no cache headers at all (vite
// preview's sirv dev-mode never emits Cache-Control), which is how the
// flat-floored 12-17 bins would have lingered in player browsers for days.
const binUrls = import.meta.glob('../assets/weapons/w*_ao.bin',
  { query: '?url', import: 'default', eager: true }) as Record<string, string>;
const urlOf = (wt: number): string | undefined =>
  binUrls[`../assets/weapons/w${wt}_ao.bin`];

const cache = new Map<number, BakedAOData | null>();

/** Apply a prebaked AO set for this weapon. False = no usable prebake. */
export async function applyCachedAO(wt: number, group: THREE.Group): Promise<boolean> {
  let d = cache.get(wt);
  if (d === undefined) {
    d = null;
    try {
      const url = urlOf(wt);
      if (!url) { cache.set(wt, null); return false; }
      const r = await fetch(url);
      // Vite's SPA fallback 200s missing files with HTML - only a real body.
      if (r.ok && !(r.headers.get('content-type') ?? '').includes('html')) {
        d = JSON.parse(strFromU8(gunzipSync(new Uint8Array(await r.arrayBuffer())))) as BakedAOData;
      }
    } catch { d = null; }
    cache.set(wt, d);
  }
  if (!d) { return false; }
  await applyBakedAO(group, d);
  return true;
}
