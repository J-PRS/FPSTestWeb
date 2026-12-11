import { launchClient, closeClient } from 'C:/TEMP/_WEB/FPSWebTest/_tools/e2e/browser.ts';
const c = await launchClient('http://localhost:5400/?room=dmgd&bots=2&map=rimrock&autodump', {});
try {
  await c.waitFor('window.__test', 90000);
  await new Promise((r) => setTimeout(r, 10000));
  const dump = await c.page.evaluate(() => {
    const el = document.querySelector('pre') ?? document.body;
    return (el.textContent || '').slice(0, 6000);
  });
  const lines = dump.split('\n').filter((l) => /dmgpaints|hitvis|PAIR|indicators:|intelkeys/.test(l));
  console.log(lines.join('\n') || 'no census lines found');
} finally { await closeClient(c); }
