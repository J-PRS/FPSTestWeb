// Slider table for the rail: pure data, split out of maplab.ts for the
// file-length cap.

import type { GenParams } from './gen.js';

export type SliderDef = [key: keyof GenParams | 'heightScale', label: string, min: number, max: number, step: number, group?: string];
export const SLIDERS: SliderDef[] = [
  ['size', 'grid size', 65, 513, 64],
  ['seed', 'seed', 0, 9999, 1],
  ['freq', 'base freq', 0.4, 3, 0.05],
  ['detail', 'detail', 0, 2, 0.05],
  ['warp', 'warp', 0, 2, 0.05],
  ['curl', 'curl warp', 0, 1, 0.05],
  ['ridge', 'ridged', 0, 1, 0.05],
  ['elong', 'elongate', 1, 8, 0.25],
  ['smoothIters', 'creep', 0, 40, 2],
  ['fault', 'fault', -0.4, 0.4, 0.02, 'shape'],
  ['faultAngle', 'fault angle', 0, 180, 5],
  ['tilt', 'tilt', -1, 1, 0.05],
  ['bowlR', 'bowl r', 0, 600, 10],
  ['bowlDepth', 'bowl depth', 0, 1, 0.05],
  ['plateauR', 'mesa r', 0, 600, 10],
  ['plateauLift', 'mesa lift', 0, 1, 0.05],
  ['seaR', 'sea r', 0, 750, 10],
  ['seaDepth', 'sea depth', 0, 1, 0.05],
  ['flats', 'base pads', 0, 6, 1],
  ['padR', 'pad radius', 10, 80, 5],
  ['stream', 'stream power', 0, 2, 0.05, 'erosion'],
  ['streamIters', 'stream iters', 0, 10, 1],
  ['droplets', 'droplets k', 0, 400, 5],
  ['inertia', 'inertia', 0, 1, 0.05],
  ['erodeRate', 'erode rate', 0, 1, 0.05],
  ['depositRate', 'deposit', 0, 1, 0.05],
  ['capacity', 'capacity', 0, 10, 0.25],
  ['evap', 'evaporation', 0, 0.1, 0.005],
  ['glacier', 'glacier', 0, 1, 0.05],
  ['talus', 'talus iters', 0, 60, 2],
  ['talusAngle', 'talus angle', 0.005, 0.1, 0.005],
  ['vscale', 'u8 gain', 0.2, 1, 0.05, 'output'],
  ['heightScale', 'heightScale', 0.5, 12, 0.1],
];
