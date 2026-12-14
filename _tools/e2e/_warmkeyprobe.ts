import { launchClient, closeClient } from './browser.ts';

type Row = { t?: number; at?: number; key: string; type?: string; name?: string };

const url = process.argv[2] ?? 'http://localhost:5500/quickjoin?server=127.0.0.1:8002&bots=8&autopilot=1&debug=1';
const client = await launchClient(url);
try {
  if (url.includes('debug=1')) {await client.waitFor('t.diag', 60000);}
  else {await client.page.waitForFunction('window.__botpilot', { timeout: 60000 });}
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 5000));
    const snap = await client.page.evaluate((): Record<string, unknown> => {
      const w = window as unknown as {
        __compileKeys?: Row[]; __postVeilProgs?: Row[]; __renderCompileKeys?: Row[];
      };
      return {
        now: performance.now() / 1000,
        compile: w.__compileKeys?.length ?? 0,
        postVeil: w.__postVeilProgs?.length ?? 0,
        render: w.__renderCompileKeys?.length ?? 0,
      };
    });
    console.log('sample', JSON.stringify(snap));
  }
  const out = await client.page.evaluate((): Record<string, unknown> => {
    const w = window as unknown as {
      __compileKeys?: Row[]; __postVeilProgs?: Row[]; __renderCompileKeys?: Row[];
    };
    const compiled = new Set((w.__compileKeys ?? []).map((r) => r.key));
    const classify = (rows: Row[] | undefined): unknown[] => (rows ?? []).map((r) => ({
      at: r.t ?? r.at,
      covered: compiled.has(r.key),
      key: r.key,
      type: r.type,
      name: r.name,
    }));
    return {
      compileRows: (w.__compileKeys ?? []).map((r) => ({ at: r.t ?? r.at, key: r.key })),
      postVeilRows: classify(w.__postVeilProgs),
      renderRows: classify(w.__renderCompileKeys),
    };
  });
  console.log('KEYREPORT ' + JSON.stringify(out, null, 2));
} finally {
  await closeClient(client);
}
