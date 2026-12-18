// Scene census probe - joins the brawl, walks the scene, buckets meshes
// by geometry/material/parent-chain species. Answers "what ARE the 800".
import { launchClient, closeClient } from './browser.ts';
import { mkdirSync, writeFileSync } from 'node:fs';

const URL = process.env.ZOMBIE_URL ?? 'http://localhost:5500/quickjoin?server=127.0.0.1:8000&bots=8&autopilot=1';
const client = await launchClient(URL, { preload: "localStorage.setItem('fps-autoq','false')" });
await new Promise((r) => setTimeout(r, 20000)); // combat underway

const census = await client.page.evaluate((): unknown => {
  const scene = (window as unknown as { __scene?: unknown }).__scene
    ?? (window as unknown as { world?: { scene?: unknown } }).world?.scene;
  // fallback: hunt any THREE scene exposed on window diag hooks
  const root = scene as { traverse?: (cb: (o: never) => void) => void } | undefined;
  if (!root?.traverse) {
    // try the trail dump hooks for a scene reference
    return { error: 'no scene handle', keys: Object.keys(window).filter((k) => k.startsWith('__')) };
  }
  const buckets = new Map<string, number>();
  let total = 0;
  (root as { traverse: (cb: (o: { isMesh?: boolean; isSkinnedMesh?: boolean; isSprite?: boolean; isPoints?: boolean; type: string; name: string; geometry?: { type: string }; material?: { type: string } | { type: string }[]; parent?: { name?: string; type?: string }; userData?: Record<string, unknown> }) => void) => void }).traverse((o): void => {
    if (!o.isMesh && !o.isSprite && !o.isPoints) {return;}
    total += 1;
    const geo = o.geometry?.type ?? '?';
    const m = Array.isArray(o.material) ? o.material[0] : o.material;
    const mat = m?.type ?? '?';
    const owner = (o.userData?.ownerTag ?? o.userData?.tag ?? o.name ?? '') as string;
    const chain = `${o.parent?.name || o.parent?.type || '?'}`;
    const key = `${o.isSkinnedMesh ? 'SKIN' : o.isSprite ? 'SPRITE' : o.isPoints ? 'POINTS' : 'MESH'}|${geo}|${mat}|${owner.slice(0, 30)}|${chain.slice(0, 30)}`;
    buckets.set(key, (buckets.get(key) ?? 0) + 1);
  });
  const sorted = [...buckets.entries()].toSorted((a, b) => b[1] - a[1]);
  // Attribution pass on the shader-mesh mass: name/userData keys/material
  // tracer of every ShaderMaterial mesh in the scene root.
  const shaderMeshes: object[] = [];
  (root as { traverse: (cb: (o: { isMesh?: boolean; parent?: { type?: string }; material?: { type?: string }; name?: string; userData?: Record<string, unknown>; visible?: boolean }) => void) => void }).traverse((o): void => {
    const m = o.material as { type?: string } | undefined;
    if (o.isMesh && m?.type === 'ShaderMaterial' && o.parent?.type === 'Scene') {
      const mat = o.material as unknown as { fragmentShader?: string; vertexShader?: string };
      const geo = (o as { geometry?: { type?: string; attributes?: { position?: { count?: number } } } }).geometry;
      shaderMeshes.push({ name: o.name, visible: o.visible, geo: `${geo?.type}:${geo?.attributes?.position?.count ?? '?'}`, frag: (mat.fragmentShader ?? '').replace(/\s+/g, ' ').slice(0, 120) });
    }
  });
  // Root-ancestor buckets: which SUBSYSTEM owns each mesh - walk up to
  // the scene child at the top of the chain and bucket by its identity.
  const byRoot = new Map<string, number>();
  let drawn = 0;
  (root as { traverse: (cb: (o: never) => void) => void; children?: { name: string; type: string }[] }).traverse((raw): void => {
    const o = raw as { isMesh?: boolean; isSprite?: boolean; isPoints?: boolean; visible?: boolean; parent?: { name?: string; type?: string; parent?: unknown }; geometry?: { type?: string } };
    if (!o.isMesh && !o.isSprite && !o.isPoints) {return;}
    let top = o as { parent?: unknown; name?: string; type?: string };
    while (top.parent && (top.parent as { type?: string }).type !== 'Scene') {top = top.parent as typeof top;}
    const key = `${(top as { name?: string }).name || (top as { type?: string }).type || '?'}|${o.visible ? 'vis' : 'hid'}`;
    byRoot.set(key, (byRoot.get(key) ?? 0) + 1);
    if (o.visible) {drawn += 1;}
  });
  const roots = [...byRoot.entries()].toSorted((a, b) => b[1] - a[1]);
  // Visible-mesh species: geometry+material+name of everything visible.
  const visSpec = new Map<string, number>();
  (root as { traverse: (cb: (o: never) => void) => void }).traverse((raw): void => {
    const o = raw as { isMesh?: boolean; visible?: boolean; name?: string; geometry?: { type?: string }; material?: { type?: string } | { type?: string }[]; userData?: Record<string, unknown> };
    if (!o.isMesh || !o.visible) {return;}
    const m = Array.isArray(o.material) ? o.material[0] : o.material;
    const key = `${o.geometry?.type}|${m?.type}|${o.name || (o.userData?.tag as string) || ''}`;
    visSpec.set(key, (visSpec.get(key) ?? 0) + 1);
  });
  const vis = [...visSpec.entries()].toSorted((a, b) => b[1] - a[1]);
  return { total, drawn, vis: vis.slice(0, 20), roots: roots.slice(0, 25), top: sorted.slice(0, 30), shaderMeshes: shaderMeshes.slice(0, 40), shaderN: shaderMeshes.length };
});
import { writeFileSync } from 'fs';
mkdirSync('_tools/e2e/out', { recursive: true });
writeFileSync('_tools/e2e/out/census-out.json', JSON.stringify(census, null, 1));
console.log('written, total:', (census as { total?: number }).total);
await closeClient(client);
