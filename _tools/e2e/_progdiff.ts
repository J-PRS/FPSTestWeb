/**
 * _progdiff.ts - which program variants get CREATED post-veil.
 * Snapshots renderer.info.programs at veil drop, diffs 12s later,
 * prints name+first-use cost attribution for the prewarm inventory.
 *   E2E_GPU=1 bun _tools/e2e/_progdiff.ts [--secs 45]
 */
import { launchClient, closeClient } from './browser.ts';
import { upStack } from './env.ts';

const arg = (n: string, d: string): string =>
  process.argv.includes(`--${n}`) ? process.argv[process.argv.indexOf(`--${n}`) + 1]! : d;
const SECS = +arg('secs', '45');

const stack = await upStack();
const c = await launchClient(stack.clientUrl('&room=progdiff&map=lagoon&bots=4&debug'), { width: 1280, height: 800 });

// Wait for veil drop, snapshot
await c.page.waitForFunction((): boolean => performance.getEntriesByName('load:veilDropped').length > 0, { timeout: 60000 });
const snap = await c.page.evaluate((): { keys: string[]; names: string[] } => {
  const r = (window as unknown as { __renderer: { info: { programs: { cacheKey: string; name: string }[] } } }).__renderer;
  return { keys: r.info.programs.map((p) => p.cacheKey), names: r.info.programs.map((p) => p.name) };
});
console.log(`at veil drop: ${snap.keys.length} programs`);

// Frame-level attribution: diff programs every rAF; the moment a new one
// appears, walk the scene and record which objects/materials reference it.
// Transient effects (ribbons, beams) die before a late static walk could
// see them - the same-frame walk catches them mid-draw.
await c.page.evaluate((): void => {
  const w = window as unknown as {
    __renderer: { info: { programs: { cacheKey: string; name: string }[] }; properties: { get(m: unknown): { currentProgram?: { cacheKey: string } } } };
    __scene: { traverse(cb: (o: unknown) => void): void };
    __progAttr?: Record<string, string[]>;
  };
  w.__progAttr = {};
  const seen = new Set(w.__renderer.info.programs.map((p) => p.cacheKey));
  const tick = (): void => {
    const progs = w.__renderer.info.programs;
    const fresh = progs.filter((p) => !seen.has(p.cacheKey));
    if (fresh.length > 0) {
      for (const p of fresh) {seen.add(p.cacheKey);}
      const freshKeys = new Set(fresh.map((p) => p.cacheKey));
      const owners = new Set<string>();
      w.__scene.traverse((o): void => {
        const obj = o as { name?: string; type: string; material?: unknown; parent?: { name?: string; type: string } };
        const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
        for (const m of mats) {
          try {
            const props = w.__renderer.properties.get(m);
            const prog = props?.currentProgram;
            if (prog && freshKeys.has(prog.cacheKey)) {
              const mm = m as { type: string; color?: { getHexString(): string }; blending?: number; transparent?: boolean; map?: unknown };
              const geo = (obj as { geometry?: { type?: string; attributes?: { position?: { count?: number } } } }).geometry;
              const sig = `${mm.type}|c${mm.color?.getHexString?.() ?? '-'}|b${mm.blending ?? '-'}|${geo?.type ?? '-'}${geo?.attributes?.position?.count ?? 0}`;
              owners.add(`${obj.name || obj.type}<${sig}>${obj.parent?.name ? ` in ${obj.parent.name}` : ''}`);
            }
          } catch { /* unraveled material */ }
        }
      });
      for (const p of fresh) {
        const list = w.__progAttr![p.cacheKey.slice(0, 60)] ??= [];
        for (const o of owners) {if (!list.includes(o)) {list.push(o);}}
        if (list.length === 0) {list.push('(no scene owner - offscreen/transient/already-gone)');}
      }
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});

await new Promise((r): NodeJS.Timeout => setTimeout(r, 12000));
const post = await c.page.evaluate((): { keys: string[]; names: string[] } => {
  const r = (window as unknown as { __renderer: { info: { programs: { cacheKey: string; name: string }[] } } }).__renderer;
  return { keys: r.info.programs.map((p) => p.cacheKey), names: r.info.programs.map((p) => p.name) };
});
const pre = new Set(snap.keys);
const newIdx = post.keys.map((k, i): number => (pre.has(k) ? -1 : i)).filter((i): boolean => i >= 0);
console.log(`12s post-veil: ${post.keys.length} programs, ${newIdx.length} created post-veil`);
const attr = await c.page.evaluate((): Record<string, string[]> =>
  (window as unknown as { __progAttr?: Record<string, string[]> }).__progAttr ?? {});
for (const i of newIdx.slice(0, 25)) {
  const key = post.keys[i]!;
  const owners = attr[key.slice(0, 60)] ?? ['(not seen by watcher)'];
  console.log(`  + ${post.names[i]} | ${key.slice(0, 90)}`);
  console.log(`      owners: ${owners.slice(0, 4).join(' ; ')}`);
}
// Compile-and-release programs never survive to the net-new diff, so dump
// the ENTIRE attribution table: every program the watcher saw compile all
// window, with the owners caught same-frame. This is what names the batch.
const allAttr = Object.entries(attr);
console.log(`attribution table: ${allAttr.length} programs compiled in window`);
const sigCount = new Map<string, number>();
for (const [, owners] of allAttr) {
  for (const o of owners) {sigCount.set(o, (sigCount.get(o) ?? 0) + 1);}
}
for (const [sig, n] of [...sigCount.entries()].sort((a, b): number => b[1] - a[1]).slice(0, 18)) {
  console.log(`  x${n} ${sig.slice(0, 130)}`);
}
// Full-key diff for depth programs: the variant dimension separating pre-veil
// depth keys from post-veil ones names exactly what validation fails to cover.
const preDepth = snap.keys.map((k, i): string => `${snap.names[i]}:${k}`).filter((s): boolean => s.includes(':depth,'));
const postDepth = newIdx.map((i): string => `${post.names[i]}:${post.keys[i]}`).filter((s): boolean => s.includes(':depth,'));
for (const pd of postDepth.slice(0, 2)) {
  console.log(`depth-post full: ${pd.slice(0, 400)}`);
  for (const pre of preDepth.slice(0, 6)) {
    let d = 0;
    while (d < Math.min(pre.length, pd.length) && pre[d] === pd[d]) {d += 1;}
    console.log(`  vs pre-depth diverge@${d}: pre[...${pre.slice(Math.max(0, d - 30), d + 60)}]`);
  }
}
await closeClient(c);
await stack.down();
process.exit(0);
