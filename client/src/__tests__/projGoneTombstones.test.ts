import { describe, it, expect, beforeEach } from 'vitest';
import * as THREE from 'three';
import { noteWireGone, resetWireGoneTombstones, wireGone } from '../game/net/projGoneTombstones.js';
import { applyGoneTombstone } from '../game/net/projectiles.js';
import type { NetDeps } from '../game/netHandlers.js';

function fakeDeps(): { deps: NetDeps } {
  const registry = { byId: new Map(), byShotId: new Map(), byFanSlot: new Map() };
  return {
    deps: {
      world: {
        playbackMode: false,
        selfBlastStamps: [],
        projectileRegistry: registry,
      },
    } as unknown as NetDeps,
  };
}

beforeEach((): void => { resetWireGoneTombstones(); });

describe('projectile gone tombstones', (): void => {
  it('applies an early gone edge to a later replica instead of leaving a zombie', (): void => {
    const { deps } = fakeDeps();
    noteWireGone('sp-7', { position: { x: 3, y: 4, z: 5 }, srvAge: 0.2 });
    let exploded = 0;
    const shell: {
      pos: THREE.Vector3; prevPos: THREE.Vector3; rendered: THREE.Vector3;
      hitPoint: THREE.Vector3; hitPointValid: boolean; renderOffset: THREE.Vector3;
      exploded: boolean; popClass: string; ghostBodyPop: boolean; onExploded?: () => void; explode(): void;
    } = {
      pos: new THREE.Vector3(0, 4, 0), prevPos: new THREE.Vector3(), rendered: new THREE.Vector3(0, 4, 0),
      hitPoint: new THREE.Vector3(), hitPointValid: false, renderOffset: new THREE.Vector3(),
      exploded: false, popClass: '', ghostBodyPop: false,
      explode(): void { exploded += 1; this.exploded = true; this.onExploded?.(); },
    };
    const remotes = new Map([['sp-7', shell]]);
    shell.onExploded = (): void => { remotes.delete('sp-7'); };
    const nm = ((): unknown => ({ noteShotEcho(): void { return; } })) as never;
    applyGoneTombstone(deps, nm, remotes as never, 'sp-7');
    expect(exploded).toBe(1);
    expect(shell.pos.x).toBe(3);
    expect(remotes.has('sp-7')).toBe(false);
    applyGoneTombstone(deps, nm, remotes as never, 'sp-7');
    expect(exploded).toBe(1); // duplicate reliable/volatile copies are idempotent
  });

  it('stays bounded and resets at a room epoch boundary', (): void => {
    for (let i = 0; i < 1100; i += 1) {noteWireGone(`sp-${i}`, {});}
    expect(wireGone('sp-0')).toBeUndefined();
    expect(wireGone('sp-1099')).toBeDefined();
    resetWireGoneTombstones();
    expect(wireGone('sp-1099')).toBeUndefined();
  });
});
