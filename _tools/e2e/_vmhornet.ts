// vm comparison shots: railgun / autocannon / hornet in the SAME fps pose
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core');

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  args: ['--mute-audio', '--no-sandbox', '--ignore-gpu-blocklist'],
});
for (const [wt, name] of [[49, 'hornet']]) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1000, height: 600 });
  await page.evaluateOnNewDocument((w) => {
    localStorage.setItem('gunlab', JSON.stringify({ wt: w, inspect: true, yaw: 0.75, pitch: 0 }));
  }, wt);
  await page.goto('http://localhost:5400/gunlab.html', { waitUntil: 'networkidle0', timeout: 30000 });
  await page.waitForFunction('window.__gunlab && document.querySelector("canvas")', { timeout: 15000 });
  await new Promise((r) => setTimeout(r, 3000));
  await page.screenshot({ path: `_scratch/vmcmp_${name}.png` });
  await page.close();
  console.log(`shot: _scratch/vmcmp_${name}.png`);
}
await browser.close();
