import { describe, it, expect } from 'bun:test';
import { mkRoom, pin, watch, firstPlayer, step } from './harness.ts';
import { classCapsule } from '../../../shared/botClasses.ts';
import { DEPLOY_ITEMS } from '../../../shared/deployItems.ts';

// THROWAWAY probe: same setup as invstation.test.ts but WITHOUT freeze() -
// the player rides the real move sim like a live human standing on the deck.
describe('probe: invstation live-like trigger', () => {
  it('unfrozen standing player opens the channel', () => {
    const room = mkRoom({ mode: 'dm', bots: 1 });
    const w = watch(room);
    const bot = firstPlayer(room);
    bot.armorClass = 'medium';
    bot.beltCharges = 99;
    const eyeY = 31 + DEPLOY_ITEMS.invstation.bodyH + classCapsule(bot.armorClass).eye;
    pin(room, bot.id, { x: 0, y: eyeY, z: 0 });
    bot.velocity = { x: 0, y: 0, z: 0 };
    expect(room.deployables.handleDeploy(bot.id, 'invstation', { x: 0, y: 31, z: 2 })).toBeTypeOf('number');
    for (let s = 0; s < 45; s += 1) {
      step(room, 1, 0.1);
      if (s % 10 === 0) {
        console.log(`t=${(s * 0.1).toFixed(1)} pos=${bot.position.x.toFixed(2)},${bot.position.y.toFixed(2)},${bot.position.z.toFixed(2)} vel=${bot.velocity.x.toFixed(1)},${bot.velocity.y.toFixed(1)},${bot.velocity.z.toFixed(1)} invUse=${w.count('invUse')} break=${w.count('invBreak')}`);
      }
    }
    console.log('final invUse count:', w.count('invUse'), 'done:', w.count('invDone'), 'break:', w.count('invBreak'));
    expect(true).toBe(true);
  });
});
