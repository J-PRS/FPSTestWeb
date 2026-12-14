// Arena wedge-simulation probe - proves the wiring the unit tests can't,
// now with playback-gate semantics (2026-12-14 late addition): while
// playback is genuinely the scene (playing/paused), frozen fx are the
// CONTENT of a paused frame and the wall-clock reaper stands down; the
// moment playback exits, collection of the overdue resumes. In live play
// (mode idle) a wedged fx stage still self-cleans - that contract is the
// unit-tested wedge-zero shape; this probe verifies the E2E gate wiring:
//
// Chain: boot -> push instrumented fakes into world.scorches/explosions
// (REAL registered arrays) -> verify healthy ticking -> force mode='paused'
// -> frozen entries must SURVIVE past ttl (frame preservation) -> restore
// mode='idle' -> overdue entries must be collected promptly.
//
// Run:  bun _tools/e2e/arenawedge.ts   (vite dev on :5400, E2E_GPU=1)
import { launchClient, closeClient } from './browser.ts';

const URL = process.env.WEDGE_URL ?? 'http://localhost:5400/?debug=1&autopilot=1';
const client = await launchClient(URL);
let failures = 0;
const verdict = (ok: boolean, label: string, detail: unknown): void => {
  if (!ok) { failures += 1; }
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label} ${JSON.stringify(detail)}`);
};

interface ProbeFx {
  dead: boolean; updates: number; disposes: number;
  update(): void; dispose(): void;
}
interface ProbeWorld {
  scorches: ProbeFx[]; explosions: ProbeFx[];
}

try {
  await client.waitFor('t.demoManager', 60000);
  // Let the fx stage run warm - arena registration happens on frame 1.
  await new Promise((r) => setTimeout(r, 4000));

  // Push instrumented fakes into the REAL registered arrays. Fake shape
  // is the TransientFx contract - the same one real scorches satisfy.
  const pushed = await client.page.evaluate((): unknown => {
    const w = (window as unknown as { __test: { world: ProbeWorld } }).__test.world;
    const mk = (): ProbeFx => ({
      dead: false, updates: 0, disposes: 0,
      update(): void { this.updates += 1; },
      dispose(): void { this.disposes += 1; },
    });
    w.scorches.push(mk(), mk());
    // Explosions ride a custom tick with the 260m distance rule - the fake
    // needs pos.distanceToSquared or containment (correctly) kills it as
    // malformed, which is what ate the first probe run. Near-origin = near.
    const ex = mk() as ProbeFx & { pos: { distanceToSquared(): number } };
    ex.pos = { distanceToSquared: (): number => 0 };
    w.explosions.push(ex);
    return { scorches: w.scorches.length, explosions: w.explosions.length };
  }) as { scorches: number; explosions: number };
  console.log('pushed:', JSON.stringify(pushed));

  // Healthy phase: fakes must be adopted and ticked within a second.
  await new Promise((r) => setTimeout(r, 1200));
  const healthy = await client.page.evaluate((): unknown => {
    const w = (window as unknown as { __test: { world: ProbeWorld } }).__test.world;
    return {
      scorchUpdates: w.scorches.filter((s): boolean => s.disposes === 0).map((s): number => s.updates),
      exUpdates: w.explosions.filter((e): boolean => e.disposes === 0).map((e): number => e.updates),
    };
  }) as { scorchUpdates: number[]; exUpdates: number[] };
  verdict(healthy.scorchUpdates.length === 2 && healthy.scorchUpdates.every((u): boolean => u > 0), 'healthy: real-array pushes adopt+tick', healthy);
  verdict(healthy.exUpdates.length === 1 && healthy.exUpdates[0]! > 0, 'healthy: explosions tick', healthy);

  // THE WEDGE: force the exact gate state the spacebar bug produced.
  await client.page.evaluate((): void => {
    (window as unknown as { __test: { demoManager: { mode: string } } }).__test.demoManager.mode = 'paused';
  });
  await new Promise((r) => setTimeout(r, 1500));
  const wedged = await client.page.evaluate((): unknown => {
    const w = (window as unknown as { __test: { world: ProbeWorld } }).__test.world;
    return {
      scorchUpdates: w.scorches.filter((s): boolean => s.disposes === 0).map((s): number => s.updates),
      mode: (window as unknown as { __test: { demoManager: { mode: string } } }).__test.demoManager.mode,
    };
  }) as { scorchUpdates: number[]; mode: string };
  const preWedgeMax = Math.max(...healthy.scorchUpdates, 0);
  const wedgeFrozen = wedged.scorchUpdates.length === 0 || wedged.scorchUpdates.every((u): boolean => u <= preWedgeMax + 2);
  verdict(wedgeFrozen, 'wedge: fx stage genuinely frozen (zero new ticks)', { wedged, preWedgeMax });

  // FRAME PRESERVATION: with the gate reading 'paused', the reaper stands
  // down - the frozen entries must SURVIVE past their 8s scorch ttl.
  // Worst case ~14s would have reaped them pre-gate; poll the full window.
  const preserveDeadline = Date.now() + 14_000;
  await new Promise((r) => setTimeout(r, 14_000));
  void preserveDeadline;
  const preserved = await client.page.evaluate((): unknown => {
    const w = (window as unknown as { __test: { world: ProbeWorld } }).__test.world;
    const fakish = (a: ProbeFx[]): ProbeFx[] => a.filter((o): boolean => typeof o.updates === 'number');
    return { scorchesLeft: fakish(w.scorches).length, explosionsLeft: fakish(w.explosions).length };
  }) as { scorchesLeft: number; explosionsLeft: number };
  verdict(preserved.scorchesLeft === 2 && preserved.explosionsLeft === 1, 'gate: paused frame content SURVIVES past ttl', preserved);

  // RELEASE: back to live play - the overdue must now collect promptly
  // (they were adopted pre-pause, so deadlines are long past).
  await client.page.evaluate((): void => {
    (window as unknown as { __test: { demoManager: { mode: string } } }).__test.demoManager.mode = 'idle';
  });
  const deadline = Date.now() + 12_000;
  let final = { scorchesLeft: -1, explosionsLeft: -1, disposes: 0, maxUpdates: 0 };
  while (Date.now() < deadline) {
    final = await client.page.evaluate((): unknown => {
      const w = (window as unknown as { __test: { world: ProbeWorld } }).__test.world;
      // Fakes are spliced out on reap - count survivors by identity shape
      // (real gameplay scorches don't carry an `updates` field).
      const fakish = (a: ProbeFx[]): ProbeFx[] => a.filter((o): boolean => typeof o.updates === 'number');
      const fs = fakish(w.scorches); const fe = fakish(w.explosions);
      return {
        scorchesLeft: fs.length,
        explosionsLeft: fe.length,
        disposes: fs.reduce((n, o): number => n + o.disposes, 0) + fe.reduce((n, o): number => n + o.disposes, 0),
        maxUpdates: Math.max(0, ...fs.map((o): number => o.updates)),
      };
    }) as typeof final;
    if (final.scorchesLeft === 0 && final.explosionsLeft === 0) { break; }
    await new Promise((r) => setTimeout(r, 1000));
  }
  verdict(final.scorchesLeft === 0 && final.explosionsLeft === 0, 'release: overdue collected once the gate reopens', final);

  console.log(failures === 0 ? 'ARENA-WEDGE PASS' : `ARENA-WEDGE FAIL (${failures} verdicts)`);
  if (failures > 0) { process.exitCode = 1; }
} finally {
  await closeClient(client);
}
