import { mkRoom, freeze, step, twoPlayers } from './harness.ts';

const room = mkRoom({ bots: 2 }, 'tdm');
const [a, b] = twoPlayers(room);
a.team = 'alpha'; b.team = 'bravo';
freeze(room, a.id, { x: 0, y: 30, z: 0 });
freeze(room, b.id, { x: 6, y: 30, z: 0 });
const v = room.deployables.handleDeploy(a.id, 'medkit', { x: 2, y: 30, z: 0 });
console.log('plant verdict:', v);
const items = [...(room.deployables as any).items.values()];
console.log('item pos:', JSON.stringify(items[0]?.pos), 'fireCd:', items[0]?.fireCd, 'kind:', items[0]?.kind);
a.health = 45;
step(room, 50);
console.log('after 50 ticks: fireCd:', items[0]?.fireCd, 'a.health:', a.health, 'charges:', items[0]?.medkitCharges);
console.log('player pos:', JSON.stringify(a.position));
