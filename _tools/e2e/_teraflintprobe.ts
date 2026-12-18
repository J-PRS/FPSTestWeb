import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { spawn } from 'bun';

const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core') as typeof import('puppeteer-core');
const CHROME = process.env.CHROME_PATH
  ?? ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome'].find((p) => existsSync(p));
const PORT = 5457;

const vite = spawn([process.platform === 'win32' ? 'npx.cmd' : 'npx', 'vite', '--port', String(PORT), '--strictPort'],
  { cwd: 'client', stdout: 'ignore', stderr: 'ignore' });
try {
  for (let i = 0; i < 100; i += 1) {
    try { if ((await fetch(`http://localhost:${PORT}/`)).ok) {break;} } catch { /* not up */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true,
    args: ['--use-gl=angle', '--mute-audio', '--no-sandbox'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 900, height: 900 });
  page.on('pageerror', (e) => console.error('[pageerror]', e instanceof Error ? e.message : e));
  page.on('console', (m) => console.error('[console]', m.text().slice(0, 200)));
  await page.evaluateOnNewDocument(() => {
    localStorage.setItem('gunlab', JSON.stringify({ cat: 'projectiles', pick: 'Impact Grenade' }));
  });
  await page.goto(`http://localhost:${PORT}/gunlab.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await new Promise((r) => setTimeout(r, 5000));
  const probe = await page.evaluate(() => {
    const st = (window as any).__gunlab;
    const gl = (window as any).__gl;
    const out: Record<string, unknown> = { pick: st?.pick, cat: st?.cat, hasGl: !!gl };
    if (gl?.scene) {
      const rows: string[] = [];
      gl.scene.traverse((o: any) => { if (o.isMesh && rows.length < 12) {rows.push(`${o.type}|${o.geometry?.type}|pos${o.position.x.toFixed(1)},${o.position.y.toFixed(1)},${o.position.z.toFixed(1)}`);} });
      out.meshes = rows;
    }
    return out;
  });
  console.log(JSON.stringify(probe, null, 1));
  await browser.close();
} finally {
  vite.kill();
}
