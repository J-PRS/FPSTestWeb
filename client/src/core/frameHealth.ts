/** Long-frame tracker. A frame over the stall threshold means the main
 *  thread was blocked (shader compile, GC, tab throttle) - inbound wire
 *  messages queue unprocessed while the block runs, so every measurement
 *  that compares positions across a wire edge (victimhit scans, echo
 *  youth, splices) is poisoned by the processing delay for a few hundred
 *  ms after. The censuses read this to quarantine artifact rows instead
 *  of counting them as replication divergence. */
export let lastStallAt = -Infinity;
export let stallCount = 0;
const stallTimes: number[] = [];

export function noteFrame(frameMs: number): void {
  if (frameMs <= 120) {return;}
  lastStallAt = performance.now();
  stallCount += 1;
  stallTimes.push(lastStallAt);
  if (stallTimes.length > 64) {stallTimes.shift();}
}

/** A stall happened within the window - position-vs-wire measurements
 *  in this span carry processing-delay noise up to stall length. */
export function stalledRecently(ms = 500): boolean {
  return performance.now() - lastStallAt < ms;
}

let lastVisibleAt = -Infinity;
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', (): void => {
    if (!document.hidden) {lastVisibleAt = performance.now();}
  });
}

/** True while hidden and for a short post-resume window. A frozen tab
 *  cannot record samples during the freeze itself, so the first sample
 *  after resume must carry the attribution forward. */
export function hiddenRecently(ms = 2000): boolean {
  if (typeof document !== 'undefined' && document.hidden) {return true;}
  return performance.now() - lastVisibleAt < ms;
}

/** Stalls in the last 30s - the dump's lane-validity context line. */
export function stallsLast30s(): number {
  const cutoff = performance.now() - 30_000;
  return stallTimes.filter(t => t > cutoff).length;
}
