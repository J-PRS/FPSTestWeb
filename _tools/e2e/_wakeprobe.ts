// Wake-rebase coherence probe: freeze the client tab via CDP lifecycle
// state (~60s, simulating the hidden-tab freeze), unfreeze, and capture
// the wake window - did the veil hold until the seat, did own shells
// drop, did anything fire mid-drain. Verifies the 2026-12-13 coherence
// fix end to end. Run: bun _tools/e2e/_wakeprobe.ts
import { launchClient, closeClient } from './browser.ts';

// Default to the isolated probe server, never JP's live :8000 game. Pass
// ZOMBIE_URL explicitly when a live-server measurement is intentional.
const URL = process.env.ZOMBIE_URL ?? 'http://localhost:5500/quickjoin?server=127.0.0.1:8002&bots=8&autopilot=1&debug=1';
const client = await launchClient(URL);

const lines: string[] = [];
client.page.on('console', (msg): void => {
  const t = msg.text();
  if (/veil|resync|rebase|hidden|dropVolatile|seat|REJOIN|wake/i.test(t)) {
    lines.push(`${new Date().toISOString().slice(11, 19)} ${t.slice(0, 200)}`);
  }
});

try {
  await client.page.waitForFunction('window.__perf', { timeout: 120000 });
  console.log('client up - stabilizing 30s');
  await new Promise((r) => setTimeout(r, 30000));
  const debrisBefore = await client.page.evaluate('window.__debrisN ?? -1') as number;

  // JP's exact case: tab hidden AND chrome-frozen. The hidden override
  // lands first (the visibility handler records hiddenAt), the lifecycle
  // freeze then suspends timers/rAF - on thaw the override flips back and
  // the handler measures the real frozen duration as hiddenMs.
  await client.page.evaluate(`(() => {
    try {
      Object.defineProperty(document, 'hidden', { get: () => true, configurable: true });
      Object.defineProperty(document, 'visibilityState', { get: () => 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    } catch (e) { return String(e); }
  })()`);
  const cdp = await client.page.createCDPSession();
  let froze = false;
  try {
    await cdp.send('Page.setWebLifecycleState', { state: 'frozen' } as never);
    froze = true;
  } catch (e) {
    console.log('setWebLifecycleState unavailable:', String(e).slice(0, 80));
  }
  const frozenAt = Date.now();
  const freezeMs = Number(process.env.WAKE_FREEZE_MS ?? 60000);
  console.log('hidden+frozen - holding', freezeMs / 1000, 's');
  await new Promise((r) => setTimeout(r, freezeMs));

  if (froze) {
    try { await cdp.send('Page.setWebLifecycleState', { state: 'active' } as never); } catch { /* best-effort */ }
  }
  // Restore visibility last - the wake handler reads hidden=false and
  // measures hiddenMs against the override window.
  await client.page.evaluate(`(() => {
    try {
      Object.defineProperty(document, 'hidden', { get: () => false, configurable: true });
      Object.defineProperty(document, 'visibilityState', { get: () => 'visible', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    } catch (e) { return String(e); }
  })()`);
  console.log('thawed after', (Date.now() - frozenAt) / 1000, 's - capturing wake window 25s');
  // Drain-suppression read: debris count right after the drain burst
  // (~2s) must not exceed the pre-freeze count - freeze-accumulated kills
  // are minutes-stale history and must never bake debris. Live post-seat
  // kills can add later, so the early read is the verdict window.
  const debrisNAt = async (): Promise<number> => {
    try { return await client.page.evaluate('window.__debrisN ?? -1') as number; } catch { return -1; }
  };
  const preDebris = debrisBefore;
  await new Promise((r) => setTimeout(r, 2000));
  const drainDebris = await debrisNAt();
  console.log(`debris pre-freeze=${preDebris} at-drain+2s=${drainDebris} delta=${drainDebris - preDebris} (<=0 proves suppression; small positive = live post-seat kills)`);
  // Veil-abolition verdict (4929b4d0): the reseat must not black out -
  // no #session-veil element at any point after the wake.
  const veilN = await client.page.evaluate('document.getElementById("session-veil") ? 1 : 0').catch((): number => -1);
  console.log(`veil post-wake=${veilN} (0 = no blackout - the JP-steer behavior; 1 = veil still arms)`);
  await new Promise((r) => setTimeout(r, 23000));

  // Probe-visible coherence state after the wake: veil down? seated?
  const post = await client.page.evaluate(`(() => {
    const out = {};
    try { out.bootState = window.__bootState ?? null; } catch {}
    try {
      const ri = window.__renderer?.info;
      out.gpu = ri ? { geo: ri.memory.geometries, tex: ri.memory.textures } : null;
    } catch {}
    return out;
  })()`);
  console.log('post-wake state:', JSON.stringify(post));
} finally {
  await closeClient(client);
}

console.log('--- wake-window log lines ---');
for (const l of lines) {console.log(l);}
console.log('--- end ---');
