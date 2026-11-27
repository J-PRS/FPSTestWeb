// ?mode=classic ruleset resolution - split from main.ts for the
// file-length cap.
import { urlParams } from './params.js';
import { setBallEnrage } from './config.js';

/** ?mode=classic - the original solo ruleset: bouncy balls only, lost
 *  balls teleport back instead of raging (enrage was layered on later). */
export function resolveClassicMode(mode: string | undefined): boolean {
  if (mode !== 'classic' || urlParams.room || urlParams.p2p) {return false;}
  setBallEnrage(false);
  return true;
}

/** Version footer - /build.txt (content hash + stamp, written by the
 *  dist-size plugin every build). version.txt is the deploy watcher's
 *  stamp; build.txt is WHICH bundle this is. */
export function paintVersionFooter(v: string, version: string): void {
  const el = document.getElementById('client-ver'); if (!el) {return;}
  const [hash, stamp] = v.trim().split(/\s+/);
  el.textContent = `v${version} · ${hash ?? 'dev'}${stamp ? ` · ${stamp}` : ''}`;
}
