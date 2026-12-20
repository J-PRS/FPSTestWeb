import { describe, it, expect } from 'bun:test';
import { mkRoom, pin, watch, firstPlayer, freeze, step } from './harness.ts';
import { BELT_MAX } from '../../../shared/weapons.ts';
import { classCapsule } from '../../../shared/botClasses.ts';
import { DEPLOY_ITEMS } from '../../../shared/deployItems.ts';

// Scenario: the inventory station - a slow friendly body stepping on the
// deck is rooted for the channel, then the banked next-life picks apply
// mid-life in place (no death, no spawn teleport) and ammo/belt refill.

function plantAndStand(mode = 'dm'): { room: ReturnType<typeof mkRoom>; w: ReturnType<typeof watch>; bot: ReturnType<typeof firstPlayer> } {
  const room = mkRoom({ mode, bots: 1 });
  const w = watch(room);
  const bot = firstPlayer(room);
  bot.armorClass = 'medium';
  bot.beltCharges = 99;
  // Stand in eye-height wire coordinates on the deck top - the live
  // regression this scenario must pin. A 3D sphere around the station
  // origin misses this even at horizontal center because the eye sits
  // higher than triggerDist above the base.
  const eyeY = 31 + DEPLOY_ITEMS.invstation.bodyH + classCapsule(bot.armorClass).eye;
  pin(room, bot.id, { x: 0, y: eyeY, z: 0 });
  bot.velocity = { x: 0, y: 0, z: 0 };
  freeze(room, bot.id, { x: 0, y: eyeY, z: 0 });
  bot.velocity = { x: 0, y: 0, z: 0 };
  expect(room.deployables.handleDeploy(bot.id, 'invstation', { x: 0, y: 31, z: 2 })).toBeTypeOf('number');
  return { room, w, bot };
}

describe('scenario: inventory station', () => {
  it('a slow step-on opens the channel and the refit lands in place', () => {
    const { room, w, bot } = plantAndStand();
    bot.pendingClass = 'heavy' as never;
    bot.beltCharges = 1;
    // Arm delay is 1s; the first scan after it should open the channel.
    step(room, 45, 0.1); // 4.5s - arm 1s + channel 2.5s + margin
    expect(w.count('invUse')).toBe(1);
    expect(w.count('invDone')).toBe(1);
    expect(w.count('invBreak')).toBe(0);
    // The refit: banked class applied mid-life, belt refilled, and the
    // body never moved to a spawn - the whole point of the platform.
    expect(bot.armorClass).toBe('heavy');
    expect(bot.pendingClass).toBeUndefined();
    expect(bot.beltCharges).toBe(BELT_MAX);
    // The kiosk grab: the body ends AT the deck center (the station
    // planted at z:2), never at a spawn - the pin is the deck, not the
    // shadow report, so a body inside the ring is pulled onto the plate.
    expect(Math.abs(bot.position.x)).toBeLessThan(0.5);
    expect(Math.abs(bot.position.z - 2)).toBeLessThan(0.5);
    expect(bot.isDead).toBe(false);
  });

  it('a WALKING step-on opens the channel - walking speed must qualify', () => {
    // The 2026-12-16 live failure: the speed gate sat at 6 m/s, below
    // every class's walking cap (heavy 8, medium 11, light 14), so no
    // organic walk-in could ever trigger. Pinned at medium walk speed.
    const { room, w, bot } = plantAndStand();
    bot.velocity = { x: 11, y: 0, z: 0 }; // medium-class walk, not a ski
    step(room, 20, 0.1);
    expect(w.count('invUse')).toBe(1);
  });

  it('a fly-through at speed STILL opens the channel - no speed gate', () => {
    // Tribes kiosk rule (user 2026-12-16): there is no speed gate -
    // the station locks you in place however you arrive, the root is
    // the feedback. A ski-through at 30 m/s must root like a walk-in.
    const { room, w, bot } = plantAndStand();
    bot.velocity = { x: 30, y: 0, z: 0 };
    step(room, 20, 0.1);
    expect(w.count('invUse')).toBe(1);
    // And the root holds the speedster to the full channel, not just the grab.
    step(room, 25, 0.1);
    expect(w.count('invDone')).toBe(1);
  });

  it('leaving the pin mid-channel breaks the refit - blast counterplay', () => {
    const { room, w, bot } = plantAndStand();
    step(room, 14, 0.1); // arm + channel open
    expect(w.count('invUse')).toBe(1);
    // Blast shove: the victim leaves the deck before the deadline.
    pin(room, bot.id, { x: 20, y: 31, z: 0 });
    step(room, 20, 0.1);
    expect(w.count('invBreak')).toBe(1);
    expect(w.count('invDone')).toBe(0);
    expect(bot.beltCharges).toBe(95); // untouched - no refit happened (99 - 4 plant cost)
  });

  it('the reuse cooldown keeps a parked body from re-topping every channel', () => {
    const { room, w } = plantAndStand();
    step(room, 45, 0.1); // arm + full channel
    expect(w.count('invDone')).toBe(1);
    // Still standing on the deck: the cooldown must hold the trigger
    // off well past the next arm-length window.
    step(room, 20, 0.1); // +2s - inside the 8s reuse cooldown
    expect(w.count('invUse')).toBe(1);
  });

  it('nothing banked still resupplies ammo and belt', () => {
    const { room, w, bot } = plantAndStand();
    bot.beltCharges = 0;
    const clsBefore = bot.armorClass;
    step(room, 45, 0.1); // arm 1s + channel 2.5s + margin
    expect(w.count('invDone')).toBe(1);
    expect(bot.armorClass).toBe(clsBefore); // no pick, no swap
    expect(bot.beltCharges).toBe(BELT_MAX);
  });
});
