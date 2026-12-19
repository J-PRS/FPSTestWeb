import { describe, it, expect } from 'bun:test';
import { Room } from '../src/Room.ts';
import { resolveMapSpec } from '../../shared/mapSpec.ts';
import { simMs } from '../src/simClock.ts';
import type { ServerMessage } from '../../shared/protocol.ts';

const SPEC = resolveMapSpec(null);

function addAt(room: Room, id: string, x: number, z = 0) {
  const p = room.players.addPlayer(id, undefined);
  p.position = { x, y: 0, z };
  p.hasReceivedPosition = true; // models a live in-world client - sensor gates need the first report
  return p;
}

function spyBroadcasts(room: Room): ServerMessage[] {
  const out: ServerMessage[] = [];
  const conn = (room as unknown as { connections: { broadcast: (m: ServerMessage) => void } }).connections;
  const orig = conn.broadcast.bind(conn);
  conn.broadcast = (m: ServerMessage): void => { out.push(m); orig(m); };
  return out;
}

describe('hopper server brain', () => {
  it('lobbed bolt at an enemy in range while the owner is near', () => {
    const room = new Room('t', null, '', SPEC);
    const owner = addAt(room, 'p1', 0, 0);
    owner.team = 'alpha';
    room.messages.handleMessage('p1', { type: 'deploy', kind: 'hopper', position: { x: 3, y: 0, z: 0 } });
    const foe = addAt(room, 'p2', 40, 0); // inside 65m range, outside the owner leash question
    foe.team = 'bravo';
    foe.position.y = 2; // player pos is body-center height, not feet at terrain zero
    foe.protectedUntil = simMs(0);
    const msgs = spyBroadcasts(room);
    // arm delay 0.8s then refire cadence - 3s of ticks must produce a shot
    let maxBolts = 0; // bolts explode on impact - sample the queue depth
    // during ticking rather than after it
    for (let i = 0; i < 60; i++) {
      room.deployables.tick(0.05);
      maxBolts = Math.max(maxBolts, room.deployables.bolts.length);
    }
    const shots = msgs.filter((m) => (m as { type: string }).type === 'hopperShot');
    expect(shots.length).toBeGreaterThan(0);
    expect(maxBolts).toBeGreaterThan(0);
    // no hop - the owner stands next to it
    expect(msgs.filter((m) => (m as { type: string }).type === 'hopperHop').length).toBe(0);
  });

  it('hops after an owner who outruns the leash, then re-plants near him', () => {
    const room = new Room('t', null, '', SPEC);
    const owner = addAt(room, 'p1', 0, 0);
    owner.team = 'alpha';
    room.messages.handleMessage('p1', { type: 'deploy', kind: 'hopper', position: { x: 3, y: 0, z: 0 } });
    const msgs = spyBroadcasts(room);
    // dwell floor: let it sit past minDwell first
    for (let i = 0; i < 80; i++) {room.deployables.tick(0.05);} // 4s
    expect(msgs.filter((m) => (m as { type: string }).type === 'hopperHop').length).toBe(0);
    // owner teleports beyond the 75m leash
    owner.position = { x: 120, y: 0, z: 0 };
    let sawHop = false;
    let sawLand = false;
    for (let i = 0; i < 200; i++) {
      room.deployables.tick(0.05);
      if (!sawHop && msgs.some((m) => (m as { type: string }).type === 'hopperHop')) {sawHop = true;}
      if (!sawLand && msgs.some((m) => (m as { type: string }).type === 'hopperLand')) {sawLand = true;}
    }
    expect(sawHop).toBe(true);
    expect(sawLand).toBe(true);
    // Wire hop/land positions are body-center truth for the Turretter visual;
    // the roster row stays hull-base truth for collisions and planting.
    const hop = msgs.find((m) => (m as { type: string }).type === 'hopperHop') as { pos: { y: number } };
    expect(hop.pos.y).toBeCloseTo(0.6, 5);
    // re-planted within the leash of the owner
    const snap = room.deployables.snapshot();
    const hopper = snap.find((d) => d.kind === 'hopper');
    expect(hopper).toBeDefined();
    expect(hopper!.pos.y).toBeCloseTo(0, 5);
    const dist = Math.hypot(hopper!.pos.x - 120, hopper!.pos.z);
    expect(dist).toBeLessThan(75);
  });

  it('the airshot window: blast mid-hop pays triple, planted pays half', () => {
    const room = new Room('t', null, '', SPEC);
    const owner = addAt(room, 'p1', 0, 0);
    owner.team = 'alpha';
    room.messages.handleMessage('p1', { type: 'deploy', kind: 'hopper', position: { x: 3, y: 0, z: 0 } });
    room.deployables.tick(0.05);
    const {items} = (room.deployables as unknown as { items: Map<number, { kind: string; hp: number; pos: { x: number; y: number; z: number }; hop?: { air: boolean } }> });
    const hopper = [...items.values()].find((d) => d.kind === 'hopper')!;
    const hp0 = hopper.hp;
    // planted: blast dead center - half damage
    const foe = addAt(room, 'p2', 500, 0);
    foe.team = 'bravo';
    room.deployables.applyBlast({ x: hopper.pos.x, y: hopper.pos.y, z: hopper.pos.z }, 40, 6, 'p2');
    const plantedDmg = hp0 - hopper.hp;
    expect(plantedDmg).toBeGreaterThan(0);
    expect(plantedDmg).toBeLessThanOrEqual(40 * 0.5 + 0.01);
    // force airborne, blast again - triple damage
    hopper.hp = 100;
    if (hopper.hop) {hopper.hop.air = true;}
    room.deployables.applyBlast({ x: hopper.pos.x, y: hopper.pos.y, z: hopper.pos.z }, 40, 6, 'p2');
    const airDmg = 100 - hopper.hp;
    expect(airDmg).toBeGreaterThan(plantedDmg * 2);
  });
});
