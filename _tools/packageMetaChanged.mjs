#!/usr/bin/env node
// Exit 0 when the staged package.json changes lockfile-relevant metadata,
// 1 when only scripts or other non-dependency fields changed.
import { spawnSync } from 'node:child_process';

const rel = process.argv[2];
if (!rel) {
  console.error('usage: node _tools/packageMetaChanged.mjs <package.json path>');
  process.exit(2);
}

const KEYS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
  'bundleDependencies',
  'overrides',
  'packageManager',
  'engines',
];

function gitShow(spec) {
  const r = spawnSync('git', ['show', spec], { encoding: 'utf8' });
  if (r.status !== 0) {return null;}
  return JSON.parse(r.stdout);
}

function pickMeta(pkg) {
  const out = {};
  for (const key of KEYS) {
    if (Object.hasOwn(pkg, key)) {out[key] = pkg[key];}
  }
  return out;
}

function stable(value) {
  if (Array.isArray(value)) {return value.map(stable);}
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])]));
  }
  return value;
}

const before = gitShow(`HEAD:${rel}`);
const staged = gitShow(`:${rel}`);
if (!before || !staged) {process.exit(0);}
process.exit(
  JSON.stringify(stable(pickMeta(before))) === JSON.stringify(stable(pickMeta(staged))) ? 1 : 0,
);
