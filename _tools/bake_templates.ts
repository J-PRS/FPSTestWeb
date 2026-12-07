// REBAKE CHECKLIST: (1) dev server on 5400, (2) bun _tools/bake_templates.ts,
// (3) bun _tools/compress_templates.ts, (4) bump TEMPLATE_VERSION in
// client/src/entities/PlayerModel.ts - the GLBs are year-immutable cached.
// bake_templates.ts - ship the processed player-body templates as GLBs.
// Loads /templatedump.html headless (the live geometry pipeline runs per
// class variant), pulls window.__glb, writes
// client/public/assets/models/templates/<variant>.glb. Runtime seeds
// processedTemplates from the file - the per-variant pipeline cost never
// runs on a client again.
//   E2E_GPU=1 bun _tools/bake_templates.ts [baseUrl]
import { createRequire } from 'node:module';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core') as typeof import('puppeteer-core');

const CHROME = process.env.CHROME_PATH
  ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const base = process.argv[2] ?? 'http://localhost:5400';
const OUT = join(import.meta.dir, '..', 'client', 'public', 'assets', 'models', 'templates');

const browser = await puppeteer.launch({
  executablePath: CHROME,
  args: ['--use-angle=default', '--enable-gpu', '--mute-audio', '--no-sandbox'],
});
const page = await browser.newPage();
page.on('pageerror', (e: Error) => console.log('PAGEERROR', e.message));
page.on('console', (m: { text(): string }) => { const t = m.text(); if (!t.includes('vite')) {console.log('page:', t);} });
await page.goto(`${base}/templatedump.html`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction('window.__ready === true', { timeout: 120_000 });
const glbs = await page.evaluate('window.__glb') as Record<string, string>;
mkdirSync(OUT, { recursive: true });
for (const [name, b64] of Object.entries(glbs)) {
  writeFileSync(join(OUT, `${name}.glb`), Buffer.from(b64, 'base64'));
  console.log(`${name}.glb written`);
}
// Asset URLs carry a content hash - refresh it so the new GLBs bust cache.
await import('./assethash.mjs');
await browser.close();
