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

export function registerCompileHook(fn: CompileFn): void {
  impl = fn;
}

export function compileAtSpawn(obj: THREE.Object3D, targetScene?: THREE.Object3D, onDone?: () => void): void {
  if (!impl) {onDone?.(); return;}
  try { void impl(obj, targetScene).then((): void => onDone?.(), (): void => onDone?.()); }
  catch { onDone?.(); }
}

export function compileHookActive(): boolean {
  return impl !== null;
}
