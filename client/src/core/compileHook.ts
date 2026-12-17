/** Compile-at-spawn hook: content that finishes loading mid-match (remote
 *  rigs, birds, late cosmetics) compiles its programs HERE, in parallel
 *  via KHR completion polling, instead of block-compiling at its first
 *  visible frame. The compile overlaps the spawn/approach frames - by the
 *  time the player looks at the content the programs are linked, so the
 *  first draw pays only validation, never the 40-80ms compile stall.
 *  Registered once by the render loop; entities call fire-and-forget. */
import type * as THREE from 'three';

type CompileFn = (obj: THREE.Object3D, targetScene?: THREE.Object3D) => Promise<void>;

let impl: CompileFn | null = null;

/** Spawn compiles in flight. The boot veil's drain gate reads this: the
 *  initial roster's rigs spawn right around veil-drop, and dropping while
 *  their compiles are still pending hands the player's first seconds the
 *  exact hitches the veil exists to hide. Post-veil spawns churn the
 *  counter harmlessly - the gate is only read before release. */
export const pendingSpawn = { n: 0 };

export function registerCompileHook(fn: CompileFn): void {
  impl = fn;
}

export function compileAtSpawn(obj: THREE.Object3D, targetScene?: THREE.Object3D, onDone?: () => void): void {
  if (!impl) {onDone?.(); return;}
  pendingSpawn.n += 1;
  const settle = (): void => { pendingSpawn.n -= 1; onDone?.(); };
  try { void impl(obj, targetScene).catch((): void => {}).then((): void => { settle(); }); }
  catch { settle(); }
}

export function compileHookActive(): boolean {
  return impl !== null;
}

/** Ring of recent scene-graph additions (type:name + birth ms). Compile
 *  storms at 20+ min uptime can't be convicted without knowing WHAT
 *  first-rendered - the keys name the shader, this names the object.
 *  Installed once by main boot via patchObjectAdd. */
const _births: { t: number; tag: string }[] = [];
export function noteObjectBirth(o: { type: string; name?: string; material?: unknown }): void {
  const mats = Array.isArray(o.material) ? o.material : [o.material];
  const matType = (mats[0] as { type?: string } | undefined)?.type;
  // Most effect meshes are unnamed; type alone made hitch forensics a
  // useless row of bare Mesh births. Material type is the useful family.
  const label = o.name || matType || '';
  _births.push({ t: performance.now(), tag: `${o.type}:${label}` });
  if (_births.length > 400) {_births.splice(0, _births.length - 400);}
}
/** Tags of objects born within `ms` - aggregated `tag xN` census. */
export function recentBirths(ms: number): string {
  const now = performance.now();
  const counts = new Map<string, number>();
  for (const b of _births) {
    if (now - b.t > ms) {continue;}
    counts.set(b.tag, (counts.get(b.tag) ?? 0) + 1);
  }
  return [...counts.entries()].toSorted((a, b) => b[1] - a[1]).slice(0, 8)
    .map(([tag, n]) => `${tag}x${n}`).join(' ');
}
