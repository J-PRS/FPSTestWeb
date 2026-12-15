// does the vertex-AO color attribute actually land on hornet meshes vs sticky?
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core');

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  args: ['--mute-audio', '--no-sandbox', '--ignore-gpu-blocklist'],
});
for (const wt of [49, 18]) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1000, height: 600 });
  await page.evaluateOnNewDocument((w) => {
    localStorage.setItem('gunlab', JSON.stringify({ wt: w, inspect: false, yaw: 0.75, pitch: 0 }));
  }, wt);
  await page.goto('http://localhost:5400/gunlab.html', { waitUntil: 'networkidle0', timeout: 30000 });
  await page.waitForFunction('window.__gunlab && document.querySelector("canvas")', { timeout: 15000 });
  await new Promise((r) => setTimeout(r, 4000));
  const out = await page.evaluate(() => {
    const vm = window.__gunlab;
    const scene = vm.scene ?? null;
    // find the active weapon group: walk scene for groups with mesh children
    const rows = [];
    const root = scene ?? { children: [] };
    const walk = (o, depth) => {
      if (o.isMesh) {
        const g = o.geometry;
        const col = g.attributes.color;
        let mn = 1, mx = 0;
        if (col) { for (let i = 0; i < Math.min(col.count, 500); i += 1) { const v = col.getX(i); mn = Math.min(mn, v); mx = Math.max(mx, v); } }
        rows.push({ type: o.geometry.type, col: !!col, aoRange: col ? +(mx - mn).toFixed(2) : null, verts: g.attributes.position.count, mat: o.material.type });
      }
      if (depth < 8) { for (const c of o.children ?? []) { walk(c, depth + 1); } }
    };
    walk(root, 0);
    return rows.slice(0, 30);
  });
  console.log(`wt${wt}:`, JSON.stringify(out));
  await page.close();
}
await browser.close();
