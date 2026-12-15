// throwaway visual probe: screenshot the hornet vm mesh vs the sticky at 3 angles
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core');

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  args: ['--mute-audio', '--no-sandbox', '--ignore-gpu-blocklist', '--window-size=1100,500'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1100, height: 500 });
page.on('console', (m) => console.log('[pg]', m.text().slice(0, 200)));
page.on('pageerror', (e) => console.log('[err]', String(e).slice(0, 300)));
await page.goto('http://localhost:5400/_vmhornet.html', { waitUntil: 'networkidle0', timeout: 30000 });
await page.waitForFunction('window.__ready === true', { timeout: 15000 });
await new Promise((r) => setTimeout(r, 500));
for (let i = 0; i < 3; i += 1) {
  await page.evaluate(`window.setView(${i})`);
  await new Promise((r) => setTimeout(r, 200));
  await page.screenshot({ path: `_scratch/vmhornet_${i}.png` });
}
console.log('shots: _scratch/vmhornet_0..2.png');
await browser.close();
