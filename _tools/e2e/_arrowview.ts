import { launchClient, closeClient } from './browser.ts';
const client = await launchClient('http://127.0.0.1:5400/arrowview.html');
try {
  await client.page.waitForFunction('window.__ready', { timeout: 20000 });
  await new Promise((r) => setTimeout(r, 800));
  await client.page.screenshot({ path: '_scratch/bodkin_close.png' });
  console.log('view written');
} finally {
  await closeClient(client);
}
