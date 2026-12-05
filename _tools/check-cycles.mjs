#!/usr/bin/env node
// _tools/check-cycles.mjs - ratchet guard for circular dependencies.
//
// Runs madge on client + server, counts cycles, fails if either exceeds
// the baseline in _tools/cycle-baseline.json. Prevents NEW cycles from
// landing; lowering the baseline requires a deliberate edit (with the
// cycle broken, update the number in the same commit).
//
// Type-only edges are excluded: .madgerc in each target sets
// detectiveOptions.ts.skipTypeImports=true, so `import type` back-edges
// (which have no runtime edge) no longer count. Baseline reflects runtime
// cycles only (client 7, server 2 as of 2026-11-02).
//
// Usage: node _tools/check-cycles.mjs
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const baseline = JSON.parse(readFileSync(join(ROOT, '_tools', 'cycle-baseline.json'), 'utf8'));

const targets = [
  { name: 'client', cwd: join(ROOT, 'client'), args: ['--extensions', 'ts,tsx', '--ts-config', 'tsconfig.json', '--circular', 'src'] },
  { name: 'server', cwd: join(ROOT, 'server_bun'), args: ['--extensions', 'ts', '--circular', 'src'] },
];

let failed = false;
for (const t of targets) {
  // Local install, run via node directly - npx depends on a user PATH the
  // Scheduled Task sweep doesn't have, which read as 'could not parse'.
  const r = spawnSync(process.execPath, [join(ROOT, 'node_modules', 'madge', 'bin', 'cli.js'), ...t.args], { cwd: t.cwd, encoding: 'utf8', timeout: 300000 });
  const out = (r.stdout || '') + (r.stderr || '');
  // Zero cycles prints "No circular dependency found!" - no digits, so
  // the Found-N regex alone parses the CLEAN state as a failure and the
  // ratchet goes permanently red exactly when the graph is healthiest.
  const m = out.match(/Found\s+(\d+)\s+circular/i);
  const count = m ? Number(m[1]) : (/No circular dependency found/i.test(out) ? 0 : null);
  const base = baseline[t.name];
  console.log(`[cycles] ${t.name}: ${count ?? '?'} (baseline ${base})`);
  if (count === null) { console.error(`[cycles] ${t.name}: could not parse madge output`); failed = true; continue; }
  if (count > base) {
    console.error(`[cycles] ${t.name}: NEW circular dependencies (${count} > ${base}). Break the cycle, or update _tools/cycle-baseline.json deliberately.`);
    failed = true;
  }
}
process.exit(failed ? 1 : 0);