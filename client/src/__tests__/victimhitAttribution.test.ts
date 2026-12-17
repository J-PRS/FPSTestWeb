import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { scanNearestShell } from '../game/net/players.js';
import { noteShellCorpse } from '../game/parity.js';

type Deps = Parameters<typeof scanNearestShell>[0];

function shell(shooterId: string, shotId: string, x: number, wt = 1): unknown {
  const pos = new THREE.Vector3(x, 0, 0);
  return { shooterId, shotId, dead: false, pos, rendered: pos, config: { weaponType: wt }, age: 0.4, renderOffset: new THREE.Vector3(1, 0, 0), popClass: 'wire' };
}

function depsFor(projectiles: unknown[]): Deps {
  return {
    world: { projectiles },
    logger: { info: (): void => undefined },
  } as unknown as Deps;
}

describe('victimhit exact attribution', (): void => {
  it('a non-pierce exact live shell is ordering-pending, not hit geometry', (): void => {
    const shooter = `vh-live-${Date.now()}`;
    const scan = scanNearestShell(
      depsFor([shell(shooter, 'wrong', 1), shell(shooter, 'exact', 5)]),
      shooter,
      new THREE.Vector3(0, 0, 0),
      'exact',
    );
    expect(scan.src).toBe('exact-live');
    expect(scan.best).toBe(Infinity);
    expect(scan.shell).toContain('live sa0.40 ro1.0 popwire');
  });

  it('a piercing exact live shell is correct behavior, not hit geometry', (): void => {
    const shooter = `vh-pierce-${Date.now()}`;
    const scan = scanNearestShell(
      depsFor([shell(shooter, 'exact', 5, 20)]),
      shooter,
      new THREE.Vector3(0, 0, 0),
      'exact',
    );
    expect(scan.src).toBe('exact-pierce');
    expect(scan.best).toBe(Infinity);
  });

  it('an exact corpse wins, but an exact miss is unknown rather than nearest-guess noise', (): void => {
    const shooter = `vh-corpse-${Date.now()}`;
    noteShellCorpse(shooter, 1, { x: 1, y: 0, z: 0 }, 'wrong');
    noteShellCorpse(shooter, 1, { x: 5, y: 0, z: 0 }, 'exact', null, { shellAge: 0.7, renderOff: 2.5, pop: 'wire', truth: { x: 0.5, y: 0, z: 0 } });
    const exact = scanNearestShell(depsFor([shell(shooter, 'exact', 1)]), shooter, new THREE.Vector3(0, 0, 0), 'exact');
    expect(exact.src).toBe('exact');
    expect(exact.best).toBeCloseTo(5);
    expect(exact.shell).toContain('sa0.70 ro2.5 popwire td0.5');
    const missing = scanNearestShell(depsFor([]), shooter, new THREE.Vector3(0, 0, 0), 'missing');
    expect(missing.src).toBe('exact-miss');
    expect(missing.best).toBe(Infinity);
  });
});
