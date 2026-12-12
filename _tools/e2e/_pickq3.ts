import { launchClient, closeClient } from './browser.ts';
const c = await launchClient('http://localhost:5500/?room=headhunt-1&autopilot=1');
const warns: string[] = [];
c.page.on('console', (m): void => { const t = m.text(); if (t.includes('PICKUP DESYNC')) {warns.push(t);} });
await new Promise((r): void => { setTimeout(r, 100_000); });
console.log('PICKQ3 n=' + warns.length);
for (const w of warns.slice(0, 4)) {console.log('W ' + w.slice(0, 560));}
await closeClient(c);
process.exit(0);
