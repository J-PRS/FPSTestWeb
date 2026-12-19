/**
 * _daggershot.ts - visual check: swing with dagger flavor vs mace,
 * capture the viewmodel mid-swing for both.
 *
 *   E2E_GPU=1 bun _tools/e2e/_daggershot.ts
 */
import { launchClient, closeClient } from './browser.ts';
import { upStack } from './env.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const stack = await upStack();
const client = await launchClient(stack.clientUrl('&room=daggershot&map=lagoon&bots=0&net=ws'));

try {
  await client.waitFor(`t.player && t.player.model && t.player.model.object3D`, 60000);
  await sleep(4000); // vm + prop loads settle

  for (const flavor of ['mace', 'dagger']) {
    await client.page.evaluate(`(() => {
      const p = window.__test.player;
      p.meleeFlavor = '${flavor}';
      p.appliedMeleeFlavor = '${flavor}';
      // camera level, frozen
      p.pitch = 0;
      p.vel.set(0, 0, 0);
    })()`);
    await sleep(300);
    await client.page.evaluate(`(() => { window.__test.player.tryMelee(); })()`);
    await sleep(140); // mid-strike: past SWING_LOAD, into the sweep
    await client.page.screenshot({ path: `_scratch/melee-${flavor}.png` });
    console.log(`shot: melee-${flavor}.png`);
    await sleep(1200); // chain window + cooldown close before the next flavor
  }

  // inventory: which props sit in the swing group
  const props = await client.test<unknown>(`(() => {
    const vm = window.__test.viewModel ?? window.__test.vm;
    const hg = vm && vm.hammerGroup;
    if (!hg) {return 'no hammerGroup';}
    return hg.children.map((c) => ({ name: c.name, vis: c.visible, meshes: (() => { let n = 0; c.traverse((o) => { if (o.isMesh) {n += 1;} }); return n; })() }));
  })()`).catch((e) => `err ${e}`);
  console.log('props:', JSON.stringify(props));
} finally {
  await closeClient(client);
  await stack.down();
}
