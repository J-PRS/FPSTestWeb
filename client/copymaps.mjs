// Copy the map library into dist for the static deploy: spec jsons,
// heightfield bins, baked terrain texture sets (t1/t2) and menu thumbs.
// Dev-only artifacts (relief pngs, notes) stay out. Content-addressed
// uploads make this a one-time cost - unchanged files never re-upload.
// INCREMENTAL: the library is 232MB and a blind recursive copy cost 5-9s
// of every rebuild (measured 2026-12-19: copymaps alone 5.1-8.7s vs vite
// itself 1.3-7s) while maps change ~never. Files copy only when missing
// or content-different (size+mtime); a same-size same-mtime file is the
// same file for a library that is edited by humans, not generated.
import { copyFileSync, linkSync, mkdirSync, readdirSync, statSync, utimesSync } from 'fs';
import { join } from 'path';
import { fileURLToPath } from 'url';

const src = fileURLToPath(new URL('../maps/', import.meta.url));
const dst = fileURLToPath(new URL('./dist/maps/', import.meta.url));
mkdirSync(dst, { recursive: true });

let copied = 0;
let entries = 0;

function sameFile(a, b) {
  try {
    const sa = statSync(a);
    const sb = statSync(b);
    return sa.size === sb.size && Math.abs(sa.mtimeMs - sb.mtimeMs) < 2000;
  } catch { return false; } // dst missing - copy
}

function syncFile(s, d) {
  entries += 1;
  if (sameFile(s, d)) {return;}
  // HARDLINK first: vite's emptyOutDir wipes dist/maps at every build, so
  // the incremental skip rarely gets to fire in the real pipeline - but a
  // link is pure metadata: no 232MB of data re-hits the disk, no Defender
  // scan per file, full-library relink measured ~1s vs 5-9s copying.
  // dist/maps is read-only output, so sharing inodes with the source is
  // safe (map edits go through write-new-rename like any editor save).
  try { linkSync(s, d); } catch {
    copyFileSync(s, d);
    // copyFileSync doesn't carry timestamps - set them explicitly or the
    // sameFile check above never hits and every build re-copies everything.
    utimesSync(d, statSync(s).atime, statSync(s).mtime);
  }
  copied += 1;
}

function syncDir(s, d) {
  mkdirSync(d, { recursive: true });
  for (const f of readdirSync(s, { withFileTypes: true })) {
    const sp = join(s, f.name);
    const dp = join(d, f.name);
    if (f.isDirectory()) {syncDir(sp, dp);} else {syncFile(sp, dp);}
  }
}

for (const f of readdirSync(src, { withFileTypes: true })) {
  if (f.isDirectory()) {
    // Every subdirectory rides along (t1/t2 texture sets, thumbs, per-map
    // asset dirs like glacier/lagoon skies) - the library is the whole tree.
    try { syncDir(join(src, f.name), join(dst, f.name)); } catch { /* unreadable dir */ }
  } else if (/\.(json|bin)$/.test(f.name)) {
    syncFile(join(src, f.name), join(dst, f.name));
  }
}
console.log(`copymaps: ${copied} copied (${entries} entries) -> dist/maps`);
