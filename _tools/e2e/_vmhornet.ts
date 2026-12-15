// hornet final-pass shots: fps pose + inspect, both angles of truth
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core');

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  args: ['--mute-audio', '--no-sandbox', '--ignore-gpu-blocklist'],
});
for (const inspect of [false, true]) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1000, height: 600 });
  await page.evaluateOnNewDocument((ins) => {
    localStorage.setItem('gunlab', JSON.stringify({ wt: 49, inspect: ins, yaw: 0.75, pitch: 0 }));
  }, inspect);
  await page.goto('http://localhost:5400/gunlab.html', { waitUntil: 'networkidle0', timeout: 30000 });
  await page.waitForFunction('window.__gunlab && document.querySelector("canvas")', { timeout: 15000 });
  await new Promise((r) => setTimeout(r, 3000));
  const name = inspect ? 'inspect' : 'fps';
  await page.screenshot({ path: `_scratch/vmfin_${name}.png` });
  await page.close();
  console.log(`shot: _scratch/vmfin_${name}.png`);
}
await browser.close();
