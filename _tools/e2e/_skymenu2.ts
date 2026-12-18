import { launchClient, closeClient } from './browser.ts';

const c = await launchClient('http://localhost:5400/');
await new Promise((r): void => { setTimeout(r, 20000); });
await c.page.evaluate((): void => {
  (document.getElementById('debug-toggle') as HTMLButtonElement | null)?.click();
  // brute-force the menu layer visible for the eyeball shot only
  const show = (el: HTMLElement | null): void => {
    if (!el) {return;}
    el.style.display = 'flex';
    el.style.opacity = '1';
    el.style.visibility = 'visible';
    el.style.pointerEvents = 'auto';
    el.classList.add('on', 'open', 'visible');
    el.removeAttribute('hidden');
  };
  show(document.getElementById('overlay') as HTMLElement | null);
  show(document.getElementById('menu-side') as HTMLElement | null);
  const lb = document.getElementById('loadout-bar') as HTMLElement | null;
  if (lb) {lb.style.display = 'none';}
  const resume = document.getElementById('start-btn') as HTMLElement | null;
  if (resume) {resume.style.display = 'none';}
});
await new Promise((r): void => { setTimeout(r, 600); });
await c.page.screenshot({ path: 'C:/TEMP/_WEB/FPSWebTest/_tools/e2e/shots/sky_menu_debug2.png' });
console.log('SHOT menu2');
await closeClient(c);
process.exit(0);
