/** _zombieprobe.ts - fresh-enter zombie census: join the default live room
 *  like JP does, screenshot the world, and dump the trail/ribbon censuses
 *  so frozen streaks and off-map shells convict themselves. */
import { launchClient, closeClient } from './browser.ts';

const c = await launchClient(`http://localhost:5500/?room=headhunt-1&autopilot=1`);
await new Promise((r) => setTimeout(r, 25000));
// look around: a few yaws to capture the sky in different directions
for (let i = 0; i < 4; i += 1) {
  await c.page.evaluate((yaw): void => {
    const t = (window as unknown as { __test?: { setYawPitch?: (y: number, p: number) => void } }).__test;
    t?.setYawPitch?.(yaw, 0.35);
  }, i * Math.PI / 2).catch((): void => {});
  await new Promise((r) => setTimeout(r, 400));
  await c.page.screenshot({ path: `C:/TEMP/_WEB/FPSWebTest/_tools/e2e/_zh${i}.png` });
}
const dump = await c.page.evaluate((): unknown => {
  const w = window as unknown as { __trailDump?: () => unknown; __renderDump?: () => unknown };
  return { trails: w.__trailDump?.(), render: w.__renderDump?.() };
}).catch((e): unknown => ({ err: String(e) }));
console.log(JSON.stringify(dump, null, 1)?.slice(0, 6000));
await closeClient(c);
process.exit(0);
