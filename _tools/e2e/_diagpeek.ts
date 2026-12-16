import { launchClient, closeClient } from './browser.ts';
const client = await launchClient('http://localhost:5400/quickjoin?offline=1&bots=8&autopilot=1&debug=1');
try {
  await client.waitFor('t.diag', 60000);
  await new Promise((r) => setTimeout(r, 8000));
  for (let i = 0; i < 5; i++) {
    try {
      const d = await client.page.evaluate((): Promise<string> =>
        (window as unknown as { __test: { diag: () => Promise<string> } }).__test.diag());
      console.log(`call ${i}: len=${String(d).length}`);
    } catch (e) {
      console.log(`call ${i} THREW: ${String(e).slice(0, 120)}`);
      break;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
} finally { await closeClient(client); }
