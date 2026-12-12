import { launchClient, closeClient } from './browser.ts';
const c = await launchClient('http://localhost:5500/?room=headhunt-1&autopilot=1');
const warns: string[] = [];
c.page.on('console', (m): void => { const t = m.text(); if (t.includes('PICKUP')) {warns.push(t.slice(0, 220));} });
await new Promise((r): void => { setTimeout(r, 90_000); });
console.log('PICKQ2 n=' + warns.length);
for (const w of warns.slice(0, 8)) {console.log('W ' + w);}
await closeClient(c);
process.exit(0);
