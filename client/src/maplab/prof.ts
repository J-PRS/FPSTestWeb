// Perf ring: split out of maplab.ts for the file-length cap.

// --- perf ring: each refresh/loadMap run records per-stage ms so Alt+Q
// can dump "where the regen moment went" (last 12 runs, shareable). ---
export interface ProfRun { tag: string; total: number; stages: [string, number][] }
export const PROF: ProfRun[] = [];
/** Holder: the render loop mutates .current externally. */
export const lastRun: { current: ProfRun | null } = { current: null };
/** Returns a stage-marker: each call stamps elapsed-since-last under `name`.
 *  Call sw('END') to close the run into the ring. */
export function swStart(tag: string): (name: string) => void {
  const run: ProfRun = { tag, total: 0, stages: [] };
  let last = performance.now();
  return (name: string): void => {
    const now = performance.now();
    run.stages.push([name, now - last]);
    last = now;
    if (name === 'END') {
      run.total = run.stages.reduce((a, [, ms]): number => a + ms, 0);
      PROF.push(run); if (PROF.length > 12) { PROF.shift(); }
      lastRun.current = run;
    }
  };
}
