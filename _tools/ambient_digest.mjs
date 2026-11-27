// _tools/ambient_digest.mjs <soaklog> - one-line digest of a botpilot
// soak for the ambient watch log. Counts glitch lines by class, pulls
// the leakcheck slope and bloomSync counters, flags REGRESSION when any
// class exceeds its noise floor so the log line itself screams.
import { readFileSync } from 'node:fs';

const log = readFileSync(process.argv[2], 'utf8');
// Dedupe: each glitch prints as console.error AND in the census listing -
// key on the payload so one event counts once.
const glitches = {};
const seen = new Set();
// All glitch classes, not just parity-* - dbgwire-jump was invisible
// here until 2026-11-27, which is exactly the class that must scream.
for (const m of log.matchAll(/GLITCH:([a-z0-9-]+)\] (\{[^\n]*)/g)) {
  const key = m[1] + m[2].slice(0, 120);
  if (seen.has(key)) {continue;}
  seen.add(key);
  glitches[m[1]] = (glitches[m[1]] ?? 0) + 1;
}
const total = Object.values(glitches).reduce((a, b) => a + b, 0);
const voided = /leakcheck: void/.test(log);
const slope = voided ? 'void' : /leakcheck: geo plateaus \(([-+]?[\d.]+)\/sec/.exec(log)?.[1]
  ?? /leakcheck: LEAK.*?([-+]?[\d.]+)\/sec/.exec(log)?.[1]
  ?? /leakcheck: bounded warmup: ([-+]?[\d.]+)\/sec/.exec(log)?.[1]
  ?? /tail slope ([-+]?[\d.]+)\/sec/.exec(log)?.[1] ?? '?';
const leak = /leakcheck: LEAK/.test(log);
const bloom = /bloomSync: (\{[^}]*\})/.exec(log)?.[1] ?? '{}';
const adopts = /"adopts":(\d+)/.exec(bloom)?.[1] ?? '0';
const netSkew = Math.abs(Number(/"netSkew":(-?\d+)/.exec(bloom)?.[1] ?? 0));
const misses = /parity: misses=(\d+)/.exec(log)?.[1] ?? '?';
// Rewind-gap evidence: the Alt+Q dump carries ghostGd once hits flow -
// mean/max tell the victim-rewind squeeze story over weeks of ambient runs.
const gd = /ghostGd: n=(\d+) mean=([\d.]+)m max=([\d.]+)m/.exec(log);
const gdStr = gd ? ` gdN=${gd[1]} mean=${gd[2]} max=${gd[3]}` : '';
// dbgwire-jump is gated velocity-aware since 2026-11-27 - any firing is
// a true undeclared reseat, so a single one flags.
// Noise floor: traj-epoch is a documented structural class (cooked
// shells) - not a regression by itself. dmg-echo or kb-echo recurring
// IS. Skew above ~5 means adoption stopped correcting.
const cls = Object.entries(glitches).map(([k, v]) => `${k.replace('parity-', '')}:${v}`).join(' ') || 'clean';
const mapTag = process.argv[3] ? ` map=${process.argv[3]}` : '';
const tier = /=== tier: (\w+)/.exec(log)?.[1] ?? '?';
// Median sample loss - the wt path's real health. Baseline 2026-11-27:
// ~1% median on GPU-backed soaks (boot samples read 0 since the warmup
// suppression); the median is robust to combat spikes, so >5% is a
// genuine degradation of the network path - regression-flagged.
const losses = [...log.matchAll(/"loss":([\d.]+)/g)].map((m) => Number(m[1])).filter((n) => n >= 0).sort((a, b) => a - b);
const lossMed = losses.length > 0 ? losses[Math.floor(losses.length / 2)] : '?';
const bad = leak || (glitches['parity-dmg-echo'] ?? 0) > 2 || (glitches['parity-kb-echo'] ?? 0) > 1 || netSkew > 5
  || (typeof lossMed === 'number' && lossMed > 5)
  || (glitches['dbgwire-jump'] ?? 0) > 0
  || (gd && parseFloat(gd[2]) > 1.5);
console.log(`${new Date().toISOString()}${mapTag} ${bad ? 'REGRESSION' : 'ok'} glitches=${total} [${cls}] slope=${slope}/sec adopts=${adopts} netSkew=${netSkew} misses=${misses} tier=${tier} loss=${lossMed}%${gdStr}`);
