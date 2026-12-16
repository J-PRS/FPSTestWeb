import { describe, it, expect } from 'bun:test';
import { bootServer, sleep, until } from './helpers.ts';
import { NetClient } from '../../../tools/netbot/netClient.ts';
import { LatencyLink } from '../../../tools/netbot/latency.ts';
import { WeaponType } from '../../../shared/weapons.ts';
import { afterEach } from 'bun:test';

// The invisible-shell painpoint, end to end over real sockets: a shell
// spawned before a client joins used to be permanently invisible to that
// client (the spawn edge is a lossy one-shot, nothing ever re-emitted).
// The proj sim's worldState replay (join/resync) and the projRosterReq
// fill (steady-state) are the two repair halves this pins.
describe.skipIf(!process.env.FPS_SOAK)('netbot - projectile replication repair', () => {
  let env: ReturnType<typeof bootServer> | null = null;
  const clients: NetClient[] = [];

  afterEach(() => {
    for (const c of clients.splice(0)) {c.close();}
    env?.server.stop(true);
    env?.gs.stop();
    env = null;
  });

  const join = async (id: string): Promise<NetClient> => {
    const nc = new NetClient(env!.url, id, new LatencyLink({ pingMs: 0, jitterMs: 0, lossRate: 0 }), { mode: 'dm' });
    clients.push(nc);
    await nc.connect();
    return nc;
  };

  it('a client joining mid-flight receives the in-flight shell via worldState replay', async () => {
    env = bootServer();
    const first = join('nb_early');
    await sleep(600);
    const room = [...env.gs.rooms.values()].find((r) => r.players.getPlayer('nb_early'));
    expect(room).toBeDefined();
    // High airburst-bound plasma so the shell outlives the join window.
    const pid = room!.projectiles.spawn('nb_early', WeaponType.PlasmaGun,
      { x: 0, y: 250, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 0 });
    expect(pid).toBeTruthy();
    await sleep(400); // age the shell so a replay is unmistakable
    await join('nb_late');
    const late = clients[1]!;
    await until(() => late.tel.gameStates > 0, 8000);
    await until(() => late.tel.projCreated.some((p) => p.projectileId === pid), 3000);
    const seen = late.tel.projCreated.find((p) => p.projectileId === pid);
    expect(seen).toBeDefined();
    // A replayed spawn carries the shell's age - live edges are ~0.
    expect(seen!.age).toBeGreaterThan(0.2);
    void first;
  }, 20_000);

  it('projRosterReq re-emits a live shell spawn edge to the requester', async () => {
    env = bootServer();
    await join('nb_early');
    await sleep(600);
    const room = [...env.gs.rooms.values()].find((r) => r.players.getPlayer('nb_early'))!;
    const pid = room.projectiles.spawn('nb_early', WeaponType.PlasmaGun,
      { x: 0, y: 250, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 0 });
    expect(pid).toBeTruthy();
    const asker = clients[0]!;
    await until(() => asker.tel.gameStates > 0, 8000);
    // The live edge needs its socket round-trip before the count means anything.
    await until(() => asker.tel.projCreated.some((p) => p.projectileId === pid), 3000);
    const before = asker.tel.projCreated.filter((p) => p.projectileId === pid).length;
    expect(before).toBe(1); // the live spawn edge, seen at spawn time
    asker.send({ type: 'projRosterReq', ids: [pid!] } as never);
    await until(() => asker.tel.projCreated.filter((p) => p.projectileId === pid).length >= 2, 3000);
    expect(asker.tel.projCreated.filter((p) => p.projectileId === pid).length).toBeGreaterThanOrEqual(2);
  }, 20_000);
});
