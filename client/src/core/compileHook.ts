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
  const done = (): void => { pendingSpawn.n -= 1; onDone?.(); };
  try { void impl(obj, targetScene).then(done, done); }
  catch { done(); }
}

export function compileHookActive(): boolean {
  return impl !== null;
}
