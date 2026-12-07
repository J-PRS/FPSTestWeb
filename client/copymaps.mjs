// Copy the map library into dist for the static deploy: spec jsons,
// heightfield bins, baked terrain texture sets (t1/t2) and menu thumbs.
// Dev-only artifacts (relief pngs, notes) stay out. Content-addressed
// uploads make this a one-time cost - unchanged files never re-upload.
import { cpSync, copyFileSync, mkdirSync, readdirSync } from 'fs';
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
for (const dir of ['t1', 't2', 'thumbs']) {
  try {
    cpSync(join(src, dir), join(dst, dir), { recursive: true });
    n += 1;
  } catch { /* dir absent */ }
}
console.log(`copymaps: ${n} entries -> dist/maps`);
