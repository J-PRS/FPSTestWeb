// Clock-divergence tracer: WT through the lossy proxies, poll the client
// ServerClock state every 2s and print the series - distinguishes wrong
// convergence vs oscillation vs late snap, and pairs with ping samples.
import { launchClient, closeClient } from './browser.ts';

const c = await launchClient('http://localhost:5500/?room=headhunt-1&autopilot=1&debug=1&server=127.0.0.1:8100', {});
await c.waitFor('t.diag', 60000);
const probe = async (): Promise<string> => c.page.evaluate((): string => {
  const nm = (window as unknown as { __test: { networkManager: unknown } }).__test.networkManager as {
    isConnected(): boolean;
    ws?: { tier?: string };
    serverPingMs: number | null;
    // private fields are runtime-readable
    serverClock?: { offsetMs: number; sampleMs?: number; biasMs?: number; isSynced: boolean };
    telemetry?: { ping: number };
  };
  const sc = (nm as { serverClock?: { offsetMs: number; sampleMs?: number; biasMs?: number; isSynced: boolean } }).serverClock;
  return `${nm.isConnected() ? 'up' : 'DOWN'} tier=${nm.ws?.tier ?? '?'} clk=${sc?.isSynced ? 1 : 0}@${Math.round(sc?.offsetMs ?? 0)} smp=${Math.round(sc?.sampleMs ?? 0)} bias=${Math.round(sc?.biasMs ?? 0)} ping=${nm.telemetry?.ping ?? -1} srv=${nm.serverPingMs ?? -1}`;
});
for (let i = 0; i < 40; i += 1) {
  console.log(`t${i * 3}s`, await probe());
  await new Promise((r) => setTimeout(r, 3000));
}
await closeClient(c);
process.exit(0);
