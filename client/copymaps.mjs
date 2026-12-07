// Copy the map library into dist for the static deploy: spec jsons,
// heightfield bins, baked terrain texture sets (t1/t2) and menu thumbs.
// Dev-only artifacts (relief pngs, notes) stay out. Content-addressed
// uploads make this a one-time cost - unchanged files never re-upload.
import { cpSync, copyFileSync, mkdirSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import { fileURLToPath } from 'url';

const src = fileURLToPath(new URL('../maps/', import.meta.url));
const dst = fileURLToPath(new URL('./dist/maps/', import.meta.url));
mkdirSync(dst, { recursive: true });
let n = 0;
for (const f of readdirSync(src)) {
  if (/\.(json|bin)$/.test(f)) {
    copyFileSync(join(src, f), join(dst, f));
    n += 1;
  }
}
// Every subdirectory rides along (t1/t2 texture sets, thumbs, per-map
// asset dirs like glacier/lagoon skies) - the library is the whole tree.
for (const dir of readdirSync(src)) {
  try {
    if (!statSync(join(src, dir)).isDirectory()) {continue;}
    cpSync(join(src, dir), join(dst, dir), { recursive: true });
    n += 1;
  } catch { /* unreadable dir */ }
}
console.log(`copymaps: ${n} entries -> dist/maps`);
