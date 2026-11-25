import { describe, it, expect } from 'bun:test';
import { readdirSync, statSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

/** Copy watch: user-facing strings stay ASCII. Em/en dashes, smart
 *  quotes, minus signs and ellipses mojibake through parts of the
 *  toolchain (the ÔÇö class) and read as AI-slop tells - fine in
 *  comments (dashWatch owns those), wrong in anything a player sees.
 *  Only quoted literals in .ts and tag text in .html count - comment
 *  punctuation and non-string glyphs are free. copyBaseline.txt pins
 *  today's per-file counts: a file may only shrink, a new offender or
 *  a grown count fails. Regenerate ONLY after the cleanup. */
const GLYPHS = /[–—―‘’“”‹›«»…−]/g;
const LITERAL = /'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g;
const TAGTEXT = />([^<>{}]+)</g;

const root = join(import.meta.dir, '..', '..');
const baseline = new Map<string, number>();
for (const line of readFileSync(join(import.meta.dir, 'copyBaseline.txt'), 'utf8').split('\n')) {
  const m = line.match(/^(\d+)\t(.+)$/);
  if (m) {baseline.set(m[2]!.replaceAll('\\', '/'), Number(m[1]));}
}

function* walk(dir: string): Generator<string> {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) {yield* walk(p);}
    else {yield p;}
  }
}

function glyphsIn(src: string, isHtml: boolean): number {
  let n = 0;
  const re = isHtml ? TAGTEXT : LITERAL;
  for (const m of src.matchAll(re)) {
    n += (m[0].match(GLYPHS) ?? []).length;
  }
  return n;
}

const offenders: string[] = [];
const grown: string[] = [];
for (const dir of ['shared', 'client/src']) {
  for (const p of walk(join(root, dir))) {
    if (!p.endsWith('.ts')) {continue;}
    const rel = relative(root, p).replaceAll('\\', '/');
    const n = glyphsIn(readFileSync(p, 'utf8'), false);
    if (n === 0) {continue;}
    const pinned = baseline.get(rel);
    if (pinned === undefined) {offenders.push(`${rel} ${n} glyphs`);}
    else if (n > pinned) {grown.push(`${rel} ${n} > pinned ${pinned}`);}
  }
}
for (const p of walk(join(root, 'client'))) {
  if (p.includes('dist')) {continue;} // build output - regenerated, not source
  if (!p.endsWith('.html')) {continue;}
  const rel = relative(root, p).replaceAll('\\', '/');
  const n = glyphsIn(readFileSync(p, 'utf8'), true);
  if (n === 0) {continue;}
  const pinned = baseline.get(rel);
  if (pinned === undefined) {offenders.push(`${rel} ${n} glyphs`);}
  else if (n > pinned) {grown.push(`${rel} ${n} > pinned ${pinned}`);}
}

describe('copy watch (no mojibake glyphs in player-facing strings)', () => {
  it('no new file puts glyphs in copy', () => {
    expect(offenders).toEqual([]);
  });
  it('pinned files only shrink', () => {
    expect(grown).toEqual([]);
  });
});
