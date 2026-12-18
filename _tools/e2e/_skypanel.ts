import { launchClient, closeClient } from './browser.ts';

// Sky picker v2 proof: no F2, panel lives at the top of the ESC menu,
// visible only while fps-debug is on. Verifies the debug gate, the live
// swap, and eyeballs the menu layout.
const c = await launchClient('http://localhost:5400/');
await new Promise((r): void => { setTimeout(r, 20000); });

const before = await c.page.evaluate((): unknown => {
  const el = document.getElementById('sky-pick');
  return { exists: Boolean(el), hidden: el?.hidden };
});
console.log('DEBUG_OFF', JSON.stringify(before));

// Flip debug mode on via the menu's own DEBUG toggle (the real user path)
await c.page.evaluate((): void => {
  (document.getElementById('debug-toggle') as HTMLButtonElement | null)?.click();
});
await new Promise((r): void => { setTimeout(r, 400); });
const after = await c.page.evaluate((): unknown => {
  const el = document.getElementById('sky-pick');
  return {
    hidden: el?.hidden,
    atmoOn: document.getElementById('sky-atmo')?.classList.contains('on'),
    volOn: document.getElementById('sky-vol')?.classList.contains('on'),
  };
});
console.log('DEBUG_ON', JSON.stringify(after));

// Click VOLUMETRIC, confirm the sky swaps live
await c.page.evaluate((): void => {
  (document.getElementById('sky-vol') as HTMLButtonElement | null)?.click();
});
await new Promise((r): void => { setTimeout(r, 2500); });
const swapped = await c.page.evaluate((): unknown => {
  return {
    volOn: document.getElementById('sky-vol')?.classList.contains('on'),
    persisted: localStorage.getItem('fps-sky') ?? '(check settings key)',
  };
});
console.log('AFTER_VOL', JSON.stringify(swapped));

// Force the overlay visible purely for the layout eyeball shot
await c.page.evaluate((): void => {
  const ov = document.getElementById('overlay') as HTMLElement | null;
  if (ov) {
    ov.style.display = 'flex';
    ov.style.opacity = '1';
    ov.style.visibility = 'visible';
    ov.style.pointerEvents = 'auto';
    ov.classList.add('on', 'open', 'visible');
  }
});
await new Promise((r): void => { setTimeout(r, 500); });
await c.page.screenshot({ path: 'C:/TEMP/_WEB/FPSWebTest/_tools/e2e/shots/sky_menu_debug.png' });
console.log('SHOT menu');

await closeClient(c);
process.exit(0);
