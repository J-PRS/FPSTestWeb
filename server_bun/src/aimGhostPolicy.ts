import type { AimGhostReport } from './types.ts';

// Unlabeled crosshair reports are only a momentary hint: they can describe
// whichever victim happened to be freshest, so they expire fast. A report
// carrying the trigger-pull shot id cannot be inherited by another shell;
// its evidence must outlive slow long-flight adjudication instead.
export const AIM_GHOST_UNLABELED_MS = 300;
export const AIM_GHOST_SHOT_MS = 2500;

export function aimGhostFresh(g: AimGhostReport, now: number): boolean {
  return now - g.at < (g.shot === undefined ? AIM_GHOST_UNLABELED_MS : AIM_GHOST_SHOT_MS);
}
