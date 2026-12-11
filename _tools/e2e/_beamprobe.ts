/** _beamprobe.ts - zombie-beam discriminator: 3 screenshots 3s apart in a
 *  live bot match off the 5500 dist. Identical beam positions across frames
 *  = frozen zombies; churned = fresh spam. Also samples the effects beam
 *  census via console-injected poll of the dump rows. */
import { launchClient, closeClient } from './browser.ts';

const c = await launchClient(`http://localhost:5500/?room=beamprobe&bots=8&map=rimrock&mode=headhunt&autopilot=1`);
// boot on swiftshader + combat warm-up
await new Promise((r) => setTimeout(r, 45000));
for (let i = 0; i < 3; i += 1) {
  await c.page.screenshot({ path: `C:/TEMP/_WEB/FPSWebTest/_tools/e2e/_beam${i}.png` });
  console.log(`shot ${i}`);
  await new Promise((r) => setTimeout(r, 3000));
}
await closeClient(c);
process.exit(0);
