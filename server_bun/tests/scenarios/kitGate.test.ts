import { describe, it, expect } from 'bun:test';
import { mkRoom, freeze, watch, twoPlayers } from './harness.ts';
import { WeaponType } from '../../../shared/weapons.ts';
import { validateMessage } from '../../src/wire.ts';
import type { ServerMessage } from '../../../shared/protocol.ts';

// The 3-slot carry constraint, server side: the join handshake and
// kitUpdate declare the primary kit, and the fire gate refuses any
// primary outside it. Belt throws, sidearms, and melee are gear, not
// slots - they bypass the gate. A seat that never declared (probes,
// netbots, legacy clients) stays ungated: enforcement starts with the
// first announce.
describe('scenario: kit gate', () => {
  const fire = (room: ReturnType<typeof mkRoom>, id: string, weaponType: number): void => {
    room.messages.handleMessage(id, {
      type: 'shotFired', dir: { x: 1, y: 0, z: 0 }, pos: { x: 0, y: 62, z: 0 },
      weaponType,
    } as never);
  };
  const tapSend = (room: ReturnType<typeof mkRoom>, id: string): ServerMessage[] => {
    const out: ServerMessage[] = [];
    const origSend = room.connections.sendToPlayer.bind(room.connections);
    room.connections.sendToPlayer = (pid, m) => { if (pid === id) {out.push(m);} else {origSend(pid, m);} };
    return out;
  };
  const rejects = (msgs: ServerMessage[]): number => msgs.filter((m) => m.type === 'shotRejected').length;

  it('a declared kit admits listed primaries and refuses unlisted ones', () => {
    const room = mkRoom({ bots: 2 }, 'dm');
    const w = watch(room);
    const [a] = twoPlayers(room);
    freeze(room, a.id, { x: 0, y: 62, z: 0 });
    const toA = tapSend(room, a.id);
    const p = room.players.getPlayer(a.id)!;
    p.armorClass = 'medium';
    p.kit = [WeaponType.BoltLauncher, WeaponType.Disc, WeaponType.Chaingun];

    fire(room, a.id, WeaponType.BoltLauncher);
    expect(w.count('projectileCreated')).toBe(1);
    expect(rejects(toA)).toBe(0);

    // GrenadeLauncher is class-legal for a medium but NOT in the kit - the gate
    // is the only thing that can refuse it here.
    fire(room, a.id, WeaponType.GrenadeLauncher);
    expect(w.count('projectileCreated')).toBe(1);
    expect(rejects(toA)).toBe(1);
    expect(toA.filter((m) => m.type === 'shotRejected').at(-1)?.reason).toBe('Shot: weapon outside kit');
  });

  it('a seat that never declared stays ungated', () => {
    const room = mkRoom({ bots: 2 }, 'dm');
    const w = watch(room);
    const [a] = twoPlayers(room);
    freeze(room, a.id, { x: 0, y: 62, z: 0 });
    const p = room.players.getPlayer(a.id)!;
    p.armorClass = 'medium';
    expect(p.kit).toBeUndefined();
    fire(room, a.id, WeaponType.GrenadeLauncher);
    expect(w.count('projectileCreated')).toBe(1);
  });

  it('belt throws and melee bypass the gate', () => {
    const room = mkRoom({ bots: 2 }, 'dm');
    const [a] = twoPlayers(room);
    freeze(room, a.id, { x: 0, y: 62, z: 0 });
    const toA = tapSend(room, a.id);
    const p = room.players.getPlayer(a.id)!;
    p.armorClass = 'medium';
    p.kit = [WeaponType.BoltLauncher];
    // Neither is in the kit; neither may be refused - gear economies
    // (charges, the swing itself) gate these, not slots.
    fire(room, a.id, WeaponType.Grenade);
    fire(room, a.id, WeaponType.Melee);
    expect(rejects(toA)).toBe(0);
  });

  it('kitUpdate re-keys the gate mid-match', () => {
    const room = mkRoom({ bots: 2 }, 'dm');
    const w = watch(room);
    const [a] = twoPlayers(room);
    freeze(room, a.id, { x: 0, y: 62, z: 0 });
    const toA = tapSend(room, a.id);
    const p = room.players.getPlayer(a.id)!;
    p.armorClass = 'medium';
    p.kit = [WeaponType.BoltLauncher];

    fire(room, a.id, WeaponType.GrenadeLauncher);
    expect(rejects(toA)).toBe(1);
    expect(w.count('projectileCreated')).toBe(0);

    room.messages.handleMessage(a.id, { type: 'kitUpdate', kit: [WeaponType.BoltLauncher, WeaponType.GrenadeLauncher] } as never);
    expect(p.kit).toEqual([WeaponType.BoltLauncher, WeaponType.GrenadeLauncher]);
    fire(room, a.id, WeaponType.GrenadeLauncher);
    expect(w.count('projectileCreated')).toBe(1);
    expect(rejects(toA)).toBe(1); // no new refusal

    // The wire caps at 3 - a 4-entry announce truncates at ingress
    // (GameServer validates before dispatch; the harness mirrors that
    // hop explicitly), so the 4th weapon still rejects.
    const v = validateMessage({ type: 'kitUpdate', kit: [WeaponType.BoltLauncher, WeaponType.GrenadeLauncher, WeaponType.Disc, WeaponType.Chaingun] });
    expect(v.success).toBe(true);
    if (v.success) {room.messages.handleMessage(a.id, v.data as never);}
    expect(p.kit).toEqual([WeaponType.BoltLauncher, WeaponType.GrenadeLauncher, WeaponType.Disc]);
    fire(room, a.id, WeaponType.Chaingun);
    expect(rejects(toA)).toBe(2);
  });
});
