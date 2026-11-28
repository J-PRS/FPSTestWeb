// Join-hitch confirmation: measure the PlayerModel load-stage marks
// (load:setup:*) against frame-time spikes while players join staggered.
// No new instrumentation - the pipeline already performance.marks each
// stage. Verdict evidence for the variant-cache project.
// NOTE: evaluate strings are raw browser JS - no TS annotations inside.
import { launchClient, closeClient } from './browser.ts';
import { upStack } from './env.ts';

const stack = await upStack();
const c = await launchClient(stack.clientUrl('&mode=ctf&bots=2&autopilot=1&room=e2espike'));
try {
  await c.page.waitForFunction('window.__test && window.__test.player', { timeout: 120000 });
  // frame-time sampler in-page: worst frames + when they happened
  await c.page.evaluate(`(() => {
    const w = window;
    w.__spikes = [];
    let last = performance.now();
    const tick = () => {
      const now = performance.now();
      const dt = now - last;
      last = now;
      if (dt > 40) { w.__spikes.push({ t: Math.round(now), dt: Math.round(dt * 10) / 10 }); }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  })()`);
  // staggered joins: each new seat becomes a remote in the main client,
  // triggering that remote's PlayerModel load pipeline there
  const joiners: any[] = [];
  for (let j = 0; j < 3; j += 1) {
    await new Promise(r => setTimeout(r, 12000));
    const jc = await launchClient(stack.clientUrl('&mode=ctf&bots=2&autopilot=1&room=e2espike'));
    joiners.push(jc);
  }
  await new Promise(r => setTimeout(r, 10000));
  const out = await c.page.evaluate(`(() => {
    const marks = performance.getEntriesByType('mark')
      .filter(m => m.name.startsWith('load:setup:'))
      .map(m => ({ n: m.name.replace('load:setup:', ''), t: Math.round(m.startTime) }));
    return { spikes: window.__spikes || [], marks };
  })()`);
  console.log(JSON.stringify(out, null, 1).slice(0, 4000));
  for (const jc of joiners) { await closeClient(jc).catch(() => {}); }
} finally { await closeClient(c); }
