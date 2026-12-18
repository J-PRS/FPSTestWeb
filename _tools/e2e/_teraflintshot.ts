// teraflintshot.ts - headless shot of the impact nade's teraflint mesh in gunlab.
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { spawn } from 'bun';

const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core') as typeof import('puppeteer-core');
const CHROME = process.env.CHROME_PATH
  ?? ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome'].find((p) => existsSync(p));
const PORT = 5457;
const GPU = process.env.E2E_GPU === '1';

const vite = spawn([process.platform === 'win32' ? 'npx.cmd' : 'npx', 'vite', '--port', String(PORT), '--strictPort'],
  { cwd: 'client', stdout: 'ignore', stderr: 'ignore' });
try {
  for (let i = 0; i < 100; i += 1) {
    try { if ((await fetch(`http://localhost:${PORT}/`)).ok) {break;} } catch { /* not up */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true,
    args: GPU
      ? ['--use-gl=angle', '--mute-audio', '--no-sandbox']
      : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--mute-audio', '--no-sandbox'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 900, height: 900 });
  await page.evaluateOnNewDocument(() => {
    localStorage.setItem('gunlab', JSON.stringify({ cat: 'projectiles', pick: 'Impact Grenade' }));
  });
  await page.goto(`http://localhost:${PORT}/gunlab.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await new Promise((r) => setTimeout(r, GPU ? 5000 : 12000));
  const pos = await page.evaluate(() => {
    const gl = (window as any).__gl;
    if (!gl) {return null;}
    let target: any = null;
    (window.__gunlab.scene).traverse((o: any) => {
      if (!target && o.isMesh && o.geometry?.getAttribute('color') && o.geometry.getAttribute('position')?.count > 500) {target = o;}
    });
    if (!target) {return null;}
    const e = target.matrixWorld.elements;
    return { x: e[12], y: e[13], z: e[14] };
  });
  console.log('mesh at', JSON.stringify(pos));
  await page.evaluate((p: any) => {
    const gl = (window as any).__gl;
    if (!gl || !p) {return;}
    gl.orbit.target.set(p.x, p.y, p.z);
    gl.camera.position.set(p.x + 0.7, p.y + 0.35, p.z + 0.7);
    gl.orbit.update();
  }, pos);
  await new Promise((r) => setTimeout(r, 1200));
  await page.screenshot({ path: '_scratch/teraflint.png' });
  console.log('shot saved');
  await browser.close();
} finally {
  vite.kill();
}
