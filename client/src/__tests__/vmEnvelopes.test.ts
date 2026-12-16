import { describe, it, expect, vi, afterEach } from 'vitest';
import * as THREE from 'three';

import { VmEnvelopes, type EnvHost } from '../entities/vmEnvelopes';

// Spawn arms the default slot with switchWeapon(wt) - but when wt IS the
// class's default activeWeapon (0 = BoltLauncher), the same-weapon guard
// skipped the dip AND the visibility swap, leaving the gun built-hidden
// until the first real switch.

const mkHost = (built: number[]): EnvHost => {
  const weapons = new Map<number, THREE.Group>();
  for (const wt of built) {
    const g = new THREE.Group();
    g.visible = false; // every viewmodel ships hidden - the envelope shows one
    weapons.set(wt, g);
  }
  // The harness must mirror production parenting: hammerGroup rides
  // vm.group, which sits right of the crosshair at 0.8 scale - the
  // camera-space mirror math reads that offset, and a bare detached
  // group here hid the off-center backswing bug from the pin below.
  const vmGroup = new THREE.Group();
  vmGroup.scale.setScalar(0.8);
  vmGroup.position.set(0.25, -0.28, -0.45);
  const hammerGroup = new THREE.Group();
  vmGroup.add(hammerGroup);
  return {
    weapons,
    activeWeapon: 0,
    flashMesh: new THREE.Group(),
    flashMesh2: new THREE.Group(),
    fistGroup: new THREE.Group(),
    hammerGroup,
    shieldShells: [],
    shellColor: 0,
    setShield: (): void => { return; },
    muzzleZ: (): number => -0.35,
    muzzleGroupPos: (): false => false,
  };
};

describe('VmEnvelopes.switchWeapon', (): void => {
  it('arming the already-active weapon still unhides it (spawn with BoltLauncher)', (): void => {
    const h = mkHost([0, 1, 2]);
    const env = new VmEnvelopes(h);
    env.switchWeapon(0); // wt 0 === default activeWeapon - the old early-return left it hidden
    expect(h.weapons.get(0)!.visible).toBe(true);
  });

  it('a same-weapon re-switch does not re-dip or hide anything', (): void => {
    const h = mkHost([0]);
    h.weapons.get(0)!.visible = true;
    const env = new VmEnvelopes(h);
    env.switchWeapon(0);
    expect(h.weapons.get(0)!.visible).toBe(true);
    expect(env.tick(0.1).switchDip).toBe(0);
  });

  it('a mid-dip retarget to the active weapon still shows it (respawn race)', (): void => {
    const h = mkHost([0, 1]);
    const env = new VmEnvelopes(h);
    env.switchWeapon(1);   // dip lowers toward 1 - active is still 0
    env.tick(0.05);        // mid-lower, before the swap point (LOWER_TIME=0.12)
    env.switchWeapon(0);   // igun rung re-arms the already-active weapon
    env.tick(0.15);        // past the bottom - the old !== guard skipped the show
    expect(h.activeWeapon).toBe(0);
    expect(h.weapons.get(0)!.visible).toBe(true);
    expect(h.weapons.get(1)!.visible).toBe(false);
  });

  it('a real switch still hides the old gun and shows the new one', (): void => {
    const h = mkHost([0, 1]);
    h.weapons.get(0)!.visible = true;
    const env = new VmEnvelopes(h);
    env.switchWeapon(1);
    env.tick(0.2); // past SWITCH_LOWER_TIME - the swap lands at the dip bottom
    expect(h.weapons.get(0)!.visible).toBe(false);
    expect(h.weapons.get(1)!.visible).toBe(true);
    expect(h.activeWeapon).toBe(1);
  });
});

describe('VmEnvelopes playback throw control', (): void => {
  it('enters a throw at the seek elapsed time instead of restarting it', (): void => {
    const env = new VmEnvelopes(mkHost([0]));
    env.startThrowAt(0.3);
    expect(env.tick(0).dip).toBe(1);
  });

  it('cancels a planted throw cleanly', (): void => {
    const env = new VmEnvelopes(mkHost([0]));
    env.startThrowAt(0.3);
    env.cancelThrow();
    expect(env.tick(0).dip).toBe(0);
  });
});

describe('VmEnvelopes.draw', (): void => {
  it('starts lowered and raises without replaying a belt windup', (): void => {
    const env = new VmEnvelopes(mkHost([0]));
    env.draw();
    expect(env.tick(0).dip).toBe(1);
    const raising = env.tick(0.15).dip;
    expect(raising).toBeGreaterThan(0);
    expect(raising).toBeLessThan(1);
    expect(env.tick(0.3).dip).toBe(0);
  });

  it('does not inherit the previous belt throw time scale', (): void => {
    const env = new VmEnvelopes(mkHost([0]));
    env.startThrow(3);
    env.draw();
    expect(env.tick(0).dip).toBe(1);
    expect(env.tick(0.4).dip).toBe(0);
  });
});

describe('VmEnvelopes.swing chaining', (): void => {
  afterEach((): void => { vi.useRealTimers(); });

  it('opener is unmirrored, a fast follow-up mirrors, the next unmirror - the pendulum', (): void => {
    vi.useFakeTimers({ toFake: ['performance'] });
    const h = mkHost([0]);
    const env = new VmEnvelopes(h);
    env.swing(false);
    expect(env.swingMirrored).toBe(false);
    env.tick(0.4); // swing visual (~0.3s) fully done
    vi.advanceTimersByTime(900); // perfect spam: one swing per MELEE_COOLDOWN
    env.swing(false);
    expect(env.swingMirrored).toBe(true);
    env.tick(0.4);
    vi.advanceTimersByTime(900);
    env.swing(false);
    expect(env.swingMirrored).toBe(false); // alternating, not stuck
  });

  it('a slow re-poke outside the window resets to the right-side opener', (): void => {
    vi.useFakeTimers({ toFake: ['performance'] });
    const h = mkHost([0]);
    const env = new VmEnvelopes(h);
    env.swing(false);
    env.swing(false); // immediate re-press chains -> mirrored
    expect(env.swingMirrored).toBe(true);
    vi.advanceTimersByTime(1300); // past MELEE_COOLDOWN * 1.3 - the chain dies
    env.swing(false);
    expect(env.swingMirrored).toBe(false);
  });

  it('the mirror flips hammer x and yaw/roll but not pitch', (): void => {
    vi.useFakeTimers({ toFake: ['performance'] });
    const hostA = mkHost([0]);
    const plain = new VmEnvelopes(hostA);
    plain.swing(false);
    plain.tick(0.03); // mid-load
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['performance'] });
    const hostB = mkHost([0]);
    const mir = new VmEnvelopes(hostB);
    mir.swing(false);
    mir.swing(false); // immediate re-press chains -> mirrored
    mir.tick(0.03); // same elapsed - the poses must be exact mirrors
    const pa = hostA.hammerGroup.position, pb = hostB.hammerGroup.position;
    // Camera-space mirror: local x' = -x - 2*px/ps with the harness
    // parent's 0.25/0.8 - NOT a bare negation (that pins the off-center
    // bug: mirrored around the group's right-offset origin, the whole
    // backswing compresses onto the right half of the screen).
    expect(pb.x).toBeCloseTo(-pa.x - 2 * 0.25 / 0.8, 5);
    expect(pb.y).toBeCloseTo(pa.y, 5);
    const qa = hostA.hammerGroup.quaternion, qb = hostB.hammerGroup.quaternion;
    expect(qb.x).toBeCloseTo(qa.x, 5);
    expect(qb.y).toBeCloseTo(-qa.y, 5);
    expect(qb.z).toBeCloseTo(-qa.z, 5);
    expect(qb.w).toBeCloseTo(qa.w, 5);
  });
});
