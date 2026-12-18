import { describe, it, expect } from 'bun:test';
import { mkRoom, pin, firstPlayer } from './harness.ts';
import { ENERGY, cloakDrainPerSec } from '../../../shared/movement.ts';

describe('scenario: skill energy on the shadow sim', () => {
  it('claiming cloak pays the activation ante, then drains while held', () => {
    const room = mkRoom({ bots: 1 });
    const p = firstPlayer(room);
    pin(room, p.id, { x: 0, y: 31, z: 0 });
    room.moveSim.track(p.id, p.position, 0, { perk: p.perk });
    expect(room.moveSim.energyOf(p.id)).toBe(ENERGY.max);

    room.messages.handleMessage(p.id, {
      type: 'inputMove', seq: 1,
      input: { forward: 0, right: 0, jump: 0, ski: 0, jet: 0, status: 4 /* CLOAK */ }, rotation: { yaw: 0, pitch: 0 },
    });
    // Commands drain at phase 0 of the next tick - one small step applies it.
    room.moveSim.tick(0);
    // Rising edge pays the ante immediately - a fresh claim can't be free.
    expect(room.moveSim.energyOf(p.id)!).toBe(ENERGY.max - ENERGY.cloakCost);
    const afterAnte = room.moveSim.energyOf(p.id)!;

    // Held cloak burns the speed-priced drain - a pinned player sits at
    // the floor; regen is suppressed while any skill drain is active. The
    // shadow defaults to medium, so the class-cost doctrine scales it.
    room.moveSim.tick(1);
    expect(room.moveSim.energyOf(p.id)!).toBeCloseTo(afterAnte - cloakDrainPerSec(0, 'medium'), 5);

    // Drop the bit: drain stops and the tank refills.
    room.messages.handleMessage(p.id, {
      type: 'inputMove', seq: 2,
      input: { forward: 0, right: 0, jump: 0, ski: 0, jet: 0, status: 0 }, rotation: { yaw: 0, pitch: 0 },
    });
    room.moveSim.tick(0); // drain the queued cloak-off before measuring regen
    const before = room.moveSim.energyOf(p.id)!;
    room.moveSim.tick(1);
    expect(room.moveSim.energyOf(p.id)!).toBeGreaterThan(before);
  });

  it('re-claiming at empty still pays ante - energy can go to the floor but the bit is client-owned', () => {
    const room = mkRoom({ bots: 1 });
    const p = firstPlayer(room);
    pin(room, p.id, { x: 0, y: 31, z: 0 });
    room.moveSim.track(p.id, p.position, 0, { perk: p.perk });
    room.moveSim.drainEnergy(p.id, ENERGY.max - 5); // near-empty tank
    room.messages.handleMessage(p.id, {
      type: 'inputMove', seq: 1,
      input: { forward: 0, right: 0, jump: 0, ski: 0, jet: 0, status: 4 }, rotation: { yaw: 0, pitch: 0 },
    });
    room.moveSim.tick(0); // drain → ante
    expect(room.moveSim.energyOf(p.id)).toBe(0); // ante floored at zero, never negative
  });

  it('cloak upkeep scales by armor class - the heavy pays double the light', () => {
    // Universal access, cost-scaled (doctrine 2026-12-17): cloak is never
    // class-locked, but the heavier chassis pays more per second for it.
    expect(cloakDrainPerSec(0, 'light')).toBeCloseTo(cloakDrainPerSec(0), 5);
    expect(cloakDrainPerSec(0, 'heavy')).toBeCloseTo(cloakDrainPerSec(0, 'light') * 2, 5);
    expect(cloakDrainPerSec(0, 'medium')).toBeGreaterThan(cloakDrainPerSec(0, 'light'));
    expect(cloakDrainPerSec(0, 'medium')).toBeLessThan(cloakDrainPerSec(0, 'heavy'));
    // Motion pricing still stacks on top: a sprinting heavy pays the most.
    expect(cloakDrainPerSec(100, 'heavy')).toBeCloseTo(cloakDrainPerSec(100, 'light') * 2, 5);
  });
});
