// End-to-end movement-enforcement probe: inject memory-write teleports
// (exactly what a cheat client's position hack looks like server-side -
// the report stream steps with no physical explanation) and verify the
// whole way-1 enforcement chain fires live: step refusal, dispute arm,
// correction snap-back, strike banking, and the cheat hook at 3/minute.
// usage: E2E_GPU=1 ISO_SRV_PORT=8200 bun _tools/e2e/cheatprobe.ts
import { launchClient, closeClient } from './browser.ts';

const c = await launchClient(`http://localhost:5500/?room=headhunt-1&autopilot=1&debug=1&noreload=1&server=127.0.0.1:${process.env.ISO_TARGET ?? '8100'}&net=${process.env.ISO_NET ?? 'wt'}`, {
});
await c.waitFor('t.diag', 60000);
console.log('cheatprobe: client live - 15s honest baseline, then 3 memory-write teleports 15s apart');

const teleport = async (label: string): Promise<void> => {
  const r = await c.page.evaluate((): string => {
    const t = (window as unknown as { __test: { player: { pos: { x: number; y: number; z: number } } } }).__test;
    t.player.pos.x += 150; // memory-write teleport - no input can explain it
    return `${t.player.pos.x.toFixed(1)},${t.player.pos.y.toFixed(1)},${t.player.pos.z.toFixed(1)}`;
  });
  console.log(`[${label}] teleported to x+150 -> ${r}`);
};

const posNow = async (): Promise<string> =>
  c.page.evaluate((): string => {
    const t = (window as unknown as { __test: { player: { pos: { x: number; y: number; z: number } } } }).__test;
    return `${t.player.pos.x.toFixed(1)},${t.player.pos.y.toFixed(1)},${t.player.pos.z.toFixed(1)}`;
  });

await new Promise((r) => setTimeout(r, 15000));
console.log(`baseline pos: ${await posNow()}`);
for (let i = 1; i <= 3; i++) {
  await teleport(`tp${i}`);
  await new Promise((r) => setTimeout(r, 3000));
  console.log(`[tp${i}+3s] pos after enforcement window: ${await posNow()}`);
  await new Promise((r) => setTimeout(r, 12000));
}
// Let the third strike settle, then the client census.
await new Promise((r) => setTimeout(r, 8000));
try {
  const d = await c.page.evaluate(async (): Promise<string> => {
    const t = (window as unknown as { __test: { diag: () => Promise<string> | string } }).__test;
    const x = await t.diag();
    return typeof x === 'string' ? x : String(x);
  });
  console.log('=== DIAG ===');
  console.log(d.split('\n').filter((l) => /corr|netprobe|serverWarn|hitvis/.test(l)).join('\n'));
} catch (e) { console.log(`diag failed: ${String(e).slice(0, 120)}`); }
await closeClient(c);
console.log('cheatprobe done - server log evidence: grep "reseat refused|Movement cheat" _scratch/isoserver.log');
process.exit(0);
