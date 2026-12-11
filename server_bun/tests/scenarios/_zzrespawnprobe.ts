// Scratch probe: count playerRespawn broadcasts per bot in early sim - 
// the live dump showed 5-6 per bot within 400ms of a human joining.
import { mkRoom, step, pin, watch } from './harness.ts';

const room = mkRoom({ mode: 'headhunt', bots: 10, botSkill: 'impossible', arena: { x: 0, z: 0, radius: 250 } }, 'headhunt', 7331);
room.players.addPlayer('ref');
pin(room, 'ref', { x: 750, y: 200, z: 750 });
const w = watch(room);
// step 10 seconds, count respawns per bot per second
for (let s = 0; s < 10; s++) {
  const before = w.msgs.filter((m) => m.type === 'playerRespawn').length;
  step(room, 20);
  const after = w.msgs.filter((m) => m.type === 'playerRespawn').length;
  const batch = w.msgs.filter((m) => m.type === 'playerRespawn').slice(before === 0 ? 0 : before, after);
  const perBot = new Map<string, number>();
  for (const m of batch) { perBot.set((m as any).playerId, (perBot.get((m as any).playerId) ?? 0) + 1); }
  const hot = [...perBot.entries()].filter(([, n]) => n > 1);
  console.log(`sec ${s}: +${after - before} respawns` + (hot.length ? ` MULTI: ${JSON.stringify(hot)}` : ''));
}
