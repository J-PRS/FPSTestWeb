import { launchClient, closeClient } from './browser.ts';

// Real fill-rate cost question: atmo vs vol sky at 1600x900 on GPU.
// rAF-count over 3s windows, same boot, same scene - only the sky differs.
const measure = async (page: { evaluate: (fn: () => Promise<number>) => Promise<number> }, tag: string): Promise<number> => {
  const fps = await page.evaluate((): Promise<number> => new Promise((res): void => {
    let frames = 0;
    const t0 = performance.now();
    const tick = (): void => {
      frames++;
      if (performance.now() - t0 < 3000) {requestAnimationFrame(tick);} else {res(frames / 3);}
    };
    requestAnimationFrame(tick);
  }));
  console.log(tag, fps.toFixed(1), 'fps');
  return fps;
};

const c = await launchClient('http://localhost:5400/');
await new Promise((r): void => { setTimeout(r, 20000); });
await measure(c.page, 'atmo 1600x900');
await c.page.evaluate((): void => {
  (document.getElementById('debug-toggle') as HTMLButtonElement | null)?.click();
  (document.getElementById('sky-vol') as HTMLButtonElement | null)?.click();
  // wireframe debug costs fps itself - flip it back off, we only wanted the picker
  (document.getElementById('debug-toggle') as HTMLButtonElement | null)?.click();
});
await new Promise((r): void => { setTimeout(r, 1500); });
await measure(c.page, 'vol16 1600x900');
// and the naive-quality preset for scale: 32 steps
await c.page.evaluate((): void => {
  const s = document.getElementById('sky-steps') as HTMLInputElement | null;
  if (s) {s.value = '32'; s.dispatchEvent(new Event('input'));}
});
await new Promise((r): void => { setTimeout(r, 800); });
await measure(c.page, 'vol32 1600x900');
await closeClient(c);
process.exit(0);
