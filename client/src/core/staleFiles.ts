// Stale-code registry (noreload dev mode): the vite stale-notify plugin
// swallows reloads and pushes 'stale:changed' events - main.ts feeds them
// here so the corner badge AND the Alt+Q dump can both report how much
// new code is waiting behind Ctrl+R.
const files = new Set<string>();
let count = 0;
// Action-split tallies: client/src needs Ctrl+R (rebuild+reload),
// server_bun/src needs a server restart, shared/ needs BOTH. Tracked
// separately because the auto-restart watcher is off - stale server code
// is invisible unless the badge says so.
let clientCount = 0;
let serverCount = 0;

export function noteStale(paths: string[] | undefined, n: number): void {
  count += n;
  for (const f of paths ?? []) {
    // Keep just the repo-relative tail - full absolute paths bury the signal.
    const m = f.replace(/\\/g, '/').match(/(?:client|shared|server_bun|maps)\/.+$/);
    const rel = m ? m[0] : f.split('/').pop() ?? f;
    if (files.has(rel)) {continue;}
    files.add(rel);
    // shared/ rebuilds into BOTH bundles - count it on each side.
    if (rel.startsWith('client/') || rel.startsWith('shared/')) {clientCount += 1;}
    if (rel.startsWith('server_bun/') || rel.startsWith('shared/')) {serverCount += 1;}
  }
}

export function staleSplit(): { client: number; server: number } {
  return { client: clientCount, server: serverCount };
}

export function staleCount(): number {
  return count;
}

/** Alt+Q row: total plus up to 8 names so a paste answers "reload for
 *  WHAT" without guessing. */
export function staleLine(): string {
  if (!count) {return 'staleCode: 0 files changed';}
  const names = [...files].slice(0, 8);
  return `staleCode: ${count} file${count === 1 ? '' : 's'} changed${names.length > 0 ? ` - ${names.join(', ')}${files.size > 8 ? `, +${files.size - 8} more` : ''}` : ''} (Ctrl+R)`;
}
