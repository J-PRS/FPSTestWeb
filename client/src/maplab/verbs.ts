// Verb table: one-shot sims applied cumulatively to the preview heightfield.
// Entries close over the lab state for seeds and pass-through params -
// makeVerbs threads it once. Each verb's seed derives from its log
// position, so replay is exact.

import {
  erode, talusPass, streamPower, glacierPass, smoothPass, rockPass,
  playaPass, dunesPass, terracePass, cliffPass, fanPass, floodPass,
  sinkPass, sharpenPass, foldPass, platesPass, canyonPass, snowPass,
  lakePass, pitPass, sandPass, slumpPass, ruggedPass, contrastPass,
  stretchPass, breachPass, scramblePass, type GenParams,
} from './gen.js';

/** The verb table, built against the lab state (entries read state.seed
 *  and forward the sliders into the passes). */
export function makeVerbs(state: GenParams): Record<string, (h: Float32Array, N: number, i: number) => void> {
  return {
  rock:    (h, N, i) => rockPass(h, N, { rocks: 12, radius: 36, depth: 0.18, seed: state.seed * 31 + i }),
  scree:   (h, N) => talusPass(h, N, { ...state, talus: 6, talusAngle: 0.008 }),
  streams: (h, N) => streamPower(h, N, { ...state, stream: 1.8, streamIters: 5 }),
  erode:   (h, N) => erode(h, N, { ...state, droplets: Math.max(state.droplets, 200), erodeRate: Math.max(state.erodeRate, 0.5), capacity: Math.max(state.capacity, 6) }),
  smooth:  (h, N) => smoothPass(h, N, 4),
  glacier: (h, N) => glacierPass(h, N, { ...state, glacier: 0.5 }),
  playa:   (h, N) => playaPass(h, N),
  dunes:   (h, N) => dunesPass(h, N),
  terrace: (h, N) => terracePass(h, N),
  meteor:  (h, N, i) => { // big impacts first so small ones pit their floors
    rockPass(h, N, { rocks: 2, radius: 60, depth: 0.2, seed: state.seed * 31 + i });
    rockPass(h, N, { rocks: 14, radius: 16, depth: 0.1, seed: state.seed * 37 + i + 1 });
  },
  cliff:   (h, N) => cliffPass(h, N),
  fan:     (h, N) => fanPass(h, N),
  flood:   (h, N) => floodPass(h, N),
  sink:    (h, N) => sinkPass(h, N),
  sharpen: (h, N) => sharpenPass(h, N),
  fold:    (h, N) => foldPass(h, N),
  plates:  (h, N) => platesPass(h, N),
  canyon:  (h, N) => canyonPass(h, N),
  snow:    (h, N) => snowPass(h, N),
  lake:    (h, N) => lakePass(h, N),
  pitfill: (h, N) => pitPass(h, N),
  sand:    (h, N) => sandPass(h, N),
  slump:   (h, N) => slumpPass(h, N),
  rugged:  (h, N) => ruggedPass(h, N),
  uplift:  (h, N) => { for (let i = 0; i < N * N; i += 1) { h[i] = h[i]! ** 0.7; } },
  contrast:(h, N) => contrastPass(h, N),
  stretch: (h, N) => stretchPass(h, N),
  breach:  (h, N) => breachPass(h, N),
  scramble:(h, N, i) => scramblePass(h, N, 12, state.seed * 53 + i),
  };
}

export const VERB_TIPS: Record<string, string> = {
  rock: '12 seeded impact craters - oblique lobate rims, rough floors',
  scree: 'talus slide ×12 - debris creeps to repose under cliffs',
  streams: 'stream-power ×2 - carve coherent river valleys on the drainage net',
  erode: '50k droplet hydraulic erosion - gullies and sediment fans',
  smooth: 'diffusion ×4 - softens ridges, kills the noise carpet',
  glacier: 'polish U-troughs along the high-flow drainage spine',
  playa: 'fill shallow basins to spill level - flat lakebeds where water ponds',
  dunes: 'aeolian drift - sand creeps downwind, ridges pile on the lee',
  terrace: 'quantize heights into jittered steps - farmland/badlands benches',
  meteor: '16 seeded impacts, big ones first - ancient pitted surface',
  cliff: 'steepen what is already steep - carved escarpments, flats untouched',
  fan: 'alluvial fans - sediment cones at slope breaks / valley mouths',
  flood: 'clamp everything below water level - flat seabed + coastline',
  sink: 'karst dissolve - seeded rimless sinkholes',
  sharpen: 'unsharp mask on crests - restores eroded ridgelines',
  fold: 'parallel bent ridges along an axis - folded strata',
  plates: 'voronoi plates with per-plate offsets - tectonic steps',
  canyon: 'noise-steered wandering channel - meandering river canyon',
  snow: 'deposit on high + gentle - cornices on ridges, bare cliffs',
  lake: 'fill closed basins to spill - real lakes, playa complement',
  pitfill: 'fill NARROW sealed pits only - borehole cleanup, canyons kept',
  sand: 'uniform grain rain settling to repose - bowls bank up, crests stay thin',
  slump: 'collapse steep cells - hillside lobes, flats untouched',
  rugged: 'amplify mid-frequency bumps - rocky texture, same shape',
  uplift: 'gamma-raise the field - mids and highs get taller',
  contrast: 'sigmoid around the median - canyonize: lows drop, highs lift',
  stretch: 'renormalize to full 0-1 - restores export range after verbs',
  breach: 'cut one outlet channel per closed basin - flow restructure',
  scramble: 'phase-scramble the spectrum - same vitals, shuffled identity (A/B: toggle in verb log)',
  undo: 'pop the last verb off the replay log',
  clear: 'empty the verb log - back to the raw pipeline',
};
