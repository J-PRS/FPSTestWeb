/** _pmprobe.ts - shader-compile smoke probe for one pixel mode.
 *   bun _tools/e2e/_pmprobe.ts <mode>  - exits 1 if console carries a
 *   THREE.WebGLProgram / shader error; prints all console errors either way.
 */
import { launchClient, closeClient } from './browser.ts';
import { upStack } from './env.ts';

const mode = process.argv[2] ?? '4';
const stack = await upStack();
const url = stack.clientUrl(`&room=dunes&bots=0&net=ws&pscale=4&pmode=${mode}&nocreatures`);
const client = await launchClient(url);
const errors: string[] = [];
client.page.on('console', (m) => { if (m.type() === 'error') {errors.push(m.text());} });
client.page.on('pageerror', (e) => errors.push(String(e)));
let bad = false;
try {
  await client.waitFor(`t.player && t.player.pos`, 30000);
  await new Promise(r => setTimeout(r, 4000));
  const shaderErr = errors.filter(e => /shader|GLSL|WebGLProgram|compile/i.test(e));
  bad = shaderErr.length > 0;
  console.log(JSON.stringify({ mode, shaderErr, errors: errors.slice(0, 8) }, null, 1));
} finally {
  await closeClient(client);
  stack.down();
}
process.exit(bad ? 1 : 0);
