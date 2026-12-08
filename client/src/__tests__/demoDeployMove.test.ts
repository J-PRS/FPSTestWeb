// Deploy-move demo lane: hopper hops record pos+vel keyframes in the
// deploy target lane, playback proxies integrate the same ballistic arc
// the live replica flew, land keyframes stop the drift.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { recordDeploySpawned, recordDeployMove, recordDeployShot } from '../demo/demoEvents.js';
import { TargetEventType } from '../demo/types.js';
import { PlaybackDeployable } from '../demo/playbackDeployables.js';
import { GRAVITY } from '../../../shared/movement.js';
import type { DemoRecorder } from '../demo/DemoRecorder.js';

const host = (): DemoRecorder => ({
  recording: true,
  elapsedTime: 0,
  lastEventResetTime: -10,
  eventCountThisSecond: 0,
  targetEventPool: [],
  targetEvents: [],
  deployInfoByNetId: new Map(),
  nextProjectileId: 1,
  projectileEventPool: [],
  projectileEvents: [],
  liveProjIds: new Set<number>(),
  rosterIdxById: new Map(),
  roster: [],
}) as unknown as DemoRecorder;

describe('deploy move lane', (): void => {
  it('hop keyframes record pos+vel and re-seed the info spot', (): void => {
    const b = host();
    recordDeploySpawned(b, 7, 'hopper', { x: 0, y: 0, z: 0 });
    recordDeployMove(b, 7, { x: 1, y: 2, z: 3 }, { x: 10, y: 20, z: 0 });
    const ev = b.targetEvents.at(-1)!;
    expect(ev.eventType).toBe(TargetEventType.Bounce);
    expect([ev.posX, ev.posY, ev.posZ]).toEqual([1, 2, 3]);
    expect([ev.velX, ev.velY, ev.velZ]).toEqual([10, 20, 0]);
    // info re-seeded: a later shot fires from the hop spot, not the plant
    recordDeployShot(b, 7, { x: 1, y: 2, z: 40 });
    const fired = b.targetEvents.at(-1)!;
    expect(fired.posZ).toBe(3);
  });

  it('move events for unknown ids spool nothing', (): void => {
    const b = host();
    recordDeployMove(b, 99, { x: 0, y: 0, z: 0 }, { x: 1, y: 1, z: 1 });
    expect(b.targetEvents.length).toBe(0);
  });
});

describe('playback proxy ballistic drift', (): void => {
  const scene = new THREE.Scene();

  it('a hop keyframe walks the exact gravity arc', (): void => {
    const d = new PlaybackDeployable(scene, 9, new THREE.Vector3(0, 10, 0));
    d.applyKeyframe(new THREE.Vector3(0, 10, 0), new THREE.Vector3(30, 20, 0));
    d.update(0.5);
    // x = v*t (no drag), y = y0 + vy*t + g*t²/2 - identical arc to the live replica
    expect(d.pos.x).toBeCloseTo(15, 5);
    expect(d.pos.y).toBeCloseTo(10 + (20 + GRAVITY * 0.5) * 0.5, 5);
    d.dispose(scene);
  });

  it('a zero-vel keyframe (landing) stops the drift', (): void => {
    const d = new PlaybackDeployable(scene, 9, new THREE.Vector3(0, 10, 0));
    d.applyKeyframe(new THREE.Vector3(0, 10, 0), new THREE.Vector3(30, 20, 0));
    d.applyKeyframe(new THREE.Vector3(48, 4, 0), new THREE.Vector3(0, 0, 0));
    const before = d.pos.clone();
    d.update(0.5);
    expect(d.pos.equals(before)).toBe(true);
    d.dispose(scene);
  });
});
