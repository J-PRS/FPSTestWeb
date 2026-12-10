// Shell corpse ring: shells die AT the victim, so the destroy echo
// reaps the replica before the hit edge processes - scanning only live
// shells measures nothing. Extracted from parity.ts (file-size ratchet);
// parity re-exports the public surface so consumers are unchanged.

// Shell corpse ring: shells die AT the victim, so the destroy echo
// reaps the replica before the hit edge processes - scanning only live
// shells measures nothing (the all-noshell victimhit population). The
// corpse's rendered death position IS the shell's last on-screen spot,
// which is exactly what the wide-hit probe wants.
// tx/ty/tz: the server-truth death position (post-snap p.pos) recorded
// alongside the rendered one - the interp-lag experiment: rendered trails
// truth by ~100-150ms x shell speed (10-45m at typical velocities), so
// which frame convicts decides what victimhit actually measures.
interface ShellCorpse { x: number; y: number; z: number; tx?: number; ty?: number; tz?: number; shooter: string; wt?: number; at: number; shotId?: string | null; serverId?: string | null }
const shellCorpses: ShellCorpse[] = [];
export function noteShellCorpse(shooter: string | null | undefined, wt: number | undefined, pos: { x: number; y: number; z: number }, shotId?: string | null, serverId?: string | null, truthPos?: { x: number; y: number; z: number }): void {
  if (!shooter) {return;}
  shellCorpses.push({ x: pos.x, y: pos.y, z: pos.z, tx: truthPos?.x, ty: truthPos?.y, tz: truthPos?.z, shooter, wt, at: performance.now(), shotId, serverId });
  if (shellCorpses.length > 48) {shellCorpses.shift();}
}

/** Nearest fresh corpse of `shooter` to a point - undefined when none
 *  died within the window (a hit edge trailing its destroy by more
 *  than ~400ms is beyond the measurement's meaning anyway). */
export function corpseByShotId(shooter: string, shotId: string, px: number, py: number, pz: number, maxAgeMs = 400): { d: number; td?: number; wt?: number; x?: number; y?: number; z?: number } | undefined {
  const now = performance.now();
  for (const c of shellCorpses) {
    if (c.shooter !== shooter || (c.shotId !== shotId && c.serverId !== shotId) || now - c.at > maxAgeMs) {continue;}
    const td = c.tx !== undefined ? Math.hypot(c.tx - px, c.ty! - py, c.tz! - pz) : undefined;
    return { d: Math.hypot(c.x - px, c.y - py, c.z - pz), td, wt: c.wt, x: c.x, y: c.y, z: c.z };
  }
  return undefined;
}

/** Any ring entry at all for this shotId, any age: interest-culled distant
 *  shells never replicate here, so their hit edges carry ids the ring never
 *  held - distinct from eviction (which leaves stale entries). */
export function corpseRingEverHad(shotId: string): boolean {
  for (const c of shellCorpses) {
    if (c.shotId === shotId || c.serverId === shotId) {return true;}
  }
  return false;
}

/** Miss forensics: is the id absent entirely, present-but-stale, or
 *  present under a different shooter? Each cause has a different fix. */
export function corpseRingDebug(shotId: string, maxAgeMs = 400): string {
  const now = performance.now();
  let fresh = 0; let stale = 0;
  for (const c of shellCorpses) {
    if (c.shotId !== shotId && c.serverId !== shotId) {continue;}
    if (now - c.at > maxAgeMs) {stale += 1;} else {fresh += 1;}
  }
  return `ring=${shellCorpses.length} fresh=${fresh} stale=${stale}`;
}

export function nearestShellCorpse(shooter: string, px: number, py: number, pz: number, maxAgeMs = 400): { d: number; td?: number; wt?: number; x?: number; y?: number; z?: number } | undefined {
  const now = performance.now();
  let best: { d: number; td?: number; wt?: number; x?: number; y?: number; z?: number } | undefined;
  for (const c of shellCorpses) {
    if (c.shooter !== shooter || now - c.at > maxAgeMs) {continue;}
    const d = Math.hypot(c.x - px, c.y - py, c.z - pz);
    const td = c.tx !== undefined ? Math.hypot(c.tx - px, c.ty! - py, c.tz! - pz) : undefined;
    if (!best || d < best.d) {best = { d, td, wt: c.wt, x: c.x, y: c.y, z: c.z };}
  }
  return best;
}
