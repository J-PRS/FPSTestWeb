import { describe, it, expect } from 'bun:test';
import { ammoOf, spendAmmo, startReload, reloadOf, AMMO_AUTHORITY_SLACK_S, type AmmoPool } from '../../shared/weapons.ts';
import { WeaponType } from '../../shared/weaponTable.ts';
import { mkRoom, pin, seat } from './scenarios/harness.ts';
import type { ServerMessage } from '../../shared/protocol.ts';
import { TickFanout, type FanoutMetrics } from '../src/tickRecords.ts';
import { wallNow, setWallNow } from '../src/wallClock.ts';

// PlasmaGun pilot economy: 20-round pool, regen 1 round per 2× fireInterval
// (0.2s) PAUSED while firing (one interval after the last shot) unless the
// pool is dry - a clean 2s full-rate burst, then half-cadence sustain.
describe('weapon ammo pool', () => {
  it('drains the clip under sustained fire, then trickles at half cadence', () => {
    const pool: AmmoPool = new Map();
    let t = 0;
    let fired = 0;
    // Full-cadence pulls every 0.1s: regen is paused one interval past
    // each shot, so exactly the 20-round clip fires - no accrual mid-burst.
    for (let i = 0; i < 20; i += 1) {
      if (spendAmmo(pool, WeaponType.PlasmaGun, t)) {fired += 1;}
      t += 0.1;
    }
    expect(fired).toBe(20);
    expect(spendAmmo(pool, WeaponType.PlasmaGun, t)).toBe(false); // dry
    // Next 1s of trigger-holding at a dry pool: regen ignores the pause
    // and funds ~5 rounds (one per 0.2s) - the half-cadence trickle.
    let trickle = 0;
    for (let i = 0; i < 10; i += 1) {
      if (spendAmmo(pool, WeaponType.PlasmaGun, t)) {trickle += 1;}
      t += 0.1;
    }
    expect(trickle).toBeGreaterThanOrEqual(4);
    expect(trickle).toBeLessThanOrEqual(6);
    t += 4;
    expect(ammoOf(pool, WeaponType.PlasmaGun, t)!).toBeCloseTo(20, 0);
  });

  it('pauses regen one fire interval after the last shot - mid-pool only', () => {
    const pool: AmmoPool = new Map();
    spendAmmo(pool, WeaponType.PlasmaGun, 0); // shotAt=0, ammo=19
    // Inside the pause window (shotAt + 0.1): no accrual.
    expect(ammoOf(pool, WeaponType.PlasmaGun, 0.05)!).toBeCloseTo(19, 5);
    // Past the window: 0.4s of idle regen at 1/0.2s = +2, capped at 20.
    expect(ammoOf(pool, WeaponType.PlasmaGun, 0.5)!).toBe(20);
  });

  it('uncapped weapons never gate; a cleared pool reads full again', () => {
    const pool: AmmoPool = new Map();
    expect(ammoOf(pool, WeaponType.Disc, 0)).toBeUndefined();
    expect(spendAmmo(pool, WeaponType.Disc, 0)).toBe(true);
    for (let i = 0; i < 25; i += 1) {spendAmmo(pool, WeaponType.PlasmaGun, i * 0.05);}
    expect(ammoOf(pool, WeaponType.PlasmaGun, 25 * 0.05)!).toBeLessThan(20);
    pool.clear(); // respawn path - absent cell = full pool
    expect(ammoOf(pool, WeaponType.PlasmaGun, 0)!).toBe(20);
  });

  it('authority slack borrows only boundary residue and repays it in accrual time', () => {
    const pool: AmmoPool = new Map([[WeaponType.PlasmaGun, { ammo: 0.98, t: 1, shotAt: -Infinity }]]);
    expect(spendAmmo(pool, WeaponType.PlasmaGun, 1)).toBe(false); // strict client/bot gate unchanged
    expect(spendAmmo(pool, WeaponType.PlasmaGun, 1, 0.05)).toBe(true);
    const cell = pool.get(WeaponType.PlasmaGun)!;
    expect(cell.ammo).toBe(0);
    expect(cell.t).toBeCloseTo(1.004, 6); // 0.02 rounds x 0.2s/round
    expect(spendAmmo(pool, WeaponType.PlasmaGun, 1, 0.05)).toBe(false); // no machine-gun borrowing inside the debt window
    expect(ammoOf(pool, WeaponType.PlasmaGun, 1.003)!).toBe(0);
    expect(ammoOf(pool, WeaponType.PlasmaGun, 1.204)!).toBeCloseTo(1, 5);
  });

  it('clock residue cannot strand client-funded dry-trickle shots', () => {
    const client: AmmoPool = new Map();
    const strictControl: AmmoPool = new Map();
    const authority: AmmoPool = new Map();
    let strictMisses = 0;
    let authorityMisses = 0;
    for (let i = 0; i < 100; i += 1) {
      const fireS = i * 0.1;
      if (!spendAmmo(client, WeaponType.PlasmaGun, fireS)) {continue;}
      // The server debits the stamped instant; a 2ms clock residual is
      // ordinary even on loopback. Arrival jitter is irrelevant here
      // precisely because the stamped instant, not arrival, is the ledger.
      const stampedS = fireS - 0.002;
      if (!spendAmmo(strictControl, WeaponType.PlasmaGun, stampedS)) {strictMisses += 1;}
      if (!spendAmmo(authority, WeaponType.PlasmaGun, stampedS, AMMO_AUTHORITY_SLACK_S)) {authorityMisses += 1;}
    }
    expect(strictMisses).toBeGreaterThan(0); // control: the boundary is real, not a vacuous pin
    expect(authorityMisses).toBe(0);
  });

});

describe('weapon ammo pool authority', () => {
  it('server intent path debits the shooter pool on each accepted shot', async () => {
    const room = mkRoom({ bots: 2 });
    const a = room.players.addPlayer('SHOOTER', 'alpha', 'none', 'medium');
    pin(room, a.id, { x: 0, y: 31, z: 0 });
    a.hasReceivedPosition = true; // skipRecord skips humans with no inputMove yet
    a.lastSeen = wallNow();
    seat(room, a.id); // sendToPlayer needs a live socket
    for (let i = 0; i < 3; i += 1) {
      room.messages.handleMessage(a.id, {
        type: 'shotFired', seq: i + 1,
        dir: { x: 1, y: 0, z: 0 },
        pos: { x: a.position.x, y: a.position.y, z: a.position.z },
        weaponType: WeaponType.PlasmaGun,
        shotId: `ammo-${i}`,
      } as never);
      await Bun.sleep(120); // above the 0.1s cadence law so the gate passes
    }
    // 3 debits less whatever the ~360ms accrual returned - well under cap.
    const banked = a.ammoPool.get(WeaponType.PlasmaGun)?.ammo;
    expect(banked).toBeGreaterThan(15);
    expect(banked).toBeLessThan(19.5);
    expect(room.health.get(`ammoPool.wt${WeaponType.PlasmaGun}`)).toBeGreaterThanOrEqual(3);

    // Below-cap pool echoes the server count to the owner (yourAmmo) -
    // the echo lives in the fanout's per-player loop, not the sim step.
    const sent: ServerMessage[] = [];
    const origSend = room.connections.sendToPlayer.bind(room.connections);
    room.connections.sendToPlayer = ((id: string, m: ServerMessage): void => {
      sent.push(m);
      origSend(id, m);
    }) as typeof room.connections.sendToPlayer;
    const metrics = { recordsBuilt: 0, recordsSuppressed: 0, recordsIdleReaped: 0,
      recordsSent: 0, recordsTierSkipped: 0, recordsStopped: 0, bytesSent: 0,
      tickFramesDropped: 0, tickFramesHeld: 0, recordsCapped: 0, recordsAimPromoted: 0, recordsScanned: 0, scanNs: 0, frameNs: 0 } as FanoutMetrics;
    new TickFanout(metrics, () => undefined).buildRecords(room, room.players.getAllPlayers(), wallNow());
    const echo = sent.find((m) => m.type === 'yourAmmo') as { ammo: [number, number][]; shots?: Record<string, string[]> } | undefined;
    expect(echo).toBeDefined();
    const [wt, n] = echo!.ammo.find(([w]) => w === WeaponType.PlasmaGun)!;
    expect(wt).toBe(WeaponType.PlasmaGun);
    expect(n).toBeGreaterThan(15);
    expect(n).toBeLessThan(20);
    expect(echo?.shots?.[String(WeaponType.PlasmaGun)]).toEqual(['ammo-0', 'ammo-1', 'ammo-2']);
    expect(a.ammoDebitLog.get(WeaponType.PlasmaGun)).toEqual([]);
  });

  it('holds a reordered pool shot for its causal predecessor instead of rejecting it dry', () => {
    const base = 1_800_000_000_000;
    let now = base;
    setWallNow(() => now);
    try {
      const room = mkRoom({ bots: 2 });
      const a = room.players.addPlayer('SHOOTER', 'alpha', 'none', 'medium');
      pin(room, a.id, { x: 0, y: 31, z: 0 });
      a.hasReceivedPosition = true;
      a.lastSeen = wallNow();
      seat(room, a.id);
      const rejected: ServerMessage[] = [];
      const origSend = room.connections.sendToPlayer.bind(room.connections);
      room.connections.sendToPlayer = ((id: string, m: ServerMessage): void => {
        if (m.type === 'shotRejected') {rejected.push(m);}
        origSend(id, m);
      }) as typeof room.connections.sendToPlayer;
      const fire = (shotSeq: number, fireAt: number): void => {
        room.messages.handleMessage(a.id, {
          type: 'shotFired',
          dir: { x: 1, y: 0, z: 0 },
          pos: { x: a.position.x, y: a.position.y, z: a.position.z },
          weaponType: WeaponType.PlasmaGun,
          shotId: `order-${shotSeq}`,
          fireAt,
          shotSeq,
        } as never);
      };
      fire(1, base - 1000); // initializes this weapon's causal stream
      const simmedAfterWarmup = room.health.get('shot.serverSim') ?? 0;
      a.ammoPool.set(WeaponType.PlasmaGun, { ammo: 1.9, t: base / 1000, shotAt: -Infinity });
      now = base + 250;
      fire(3, base + 100); // arrives before seq2 and must wait, not spend first
      expect(room.health.get('shot.serverSim') ?? 0).toBe(simmedAfterWarmup);
      now = base + 300;
      fire(2, base);
      expect(rejected.filter((m) => m.type === 'shotRejected' && m.reason === 'Shot: ammo dry')).toEqual([]);
      expect(room.health.get('shot.serverSim') ?? 0).toBe(simmedAfterWarmup + 2);
    } finally {
      setWallNow();
    }
  });

  it('admits shots recovered past the causal wait instead of eating them', () => {
    const base = 1_800_000_000_000;
    let now = base;
    setWallNow(() => now);
    try {
      const room = mkRoom({ bots: 2 });
      const a = room.players.addPlayer('SHOOTER', 'alpha', 'none', 'medium');
      pin(room, a.id, { x: 0, y: 31, z: 0 });
      a.hasReceivedPosition = true;
      a.lastSeen = wallNow();
      seat(room, a.id);
      const rejected: ServerMessage[] = [];
      const origSend = room.connections.sendToPlayer.bind(room.connections);
      room.connections.sendToPlayer = ((id: string, m: ServerMessage): void => {
        if (m.type === 'shotRejected') {rejected.push(m);}
        origSend(id, m);
      }) as typeof room.connections.sendToPlayer;
      const fire = (shotSeq: number, fireAt: number): void => {
        room.messages.handleMessage(a.id, {
          type: 'shotFired',
          dir: { x: 1, y: 0, z: 0 },
          pos: { x: a.position.x, y: a.position.y, z: a.position.z },
          weaponType: WeaponType.PlasmaGun,
          shotId: `timeout-${shotSeq}`,
          fireAt,
          shotSeq,
        } as never);
      };
      fire(1, base - 1000);
      const simmedAfterWarmup = room.health.get('shot.serverSim') ?? 0;
      now = base + 100;
      fire(3, base + 100);
      expect(room.health.get('shot.serverSim') ?? 0).toBe(simmedAfterWarmup); // held for missing predecessor
      now = base + 550;
      fire(3, base + 100); // ordinary reliable/ledger duplicate after the wait budget
      expect(rejected.some((m) => m.type === 'shotRejected' && m.shotId === 'timeout-3')).toBe(false);
      expect(room.health.get('shot.serverSim') ?? 0).toBe(simmedAfterWarmup + 1); // timeout admits, never eats
      now = base + 650;
      fire(4, base + 200);
      expect(room.health.get('shot.serverSim') ?? 0).toBe(simmedAfterWarmup + 2);
      fire(2, base); // the lost predecessor, finally recovered by the ledger
      expect(rejected.some((m) => m.type === 'shotRejected' && m.shotId === 'timeout-2')).toBe(false);
      expect(room.health.get('shot.serverSim') ?? 0).toBe(simmedAfterWarmup + 3); // stale admit - the shell exists
    } finally {
      setWallNow();
    }
  });

  it('debits pool ammo at the stamped fire instant, not jittered arrival', async () => {
    const base = 1_800_000_000_000;
    let now = base;
    setWallNow(() => now);
    try {
      const room = mkRoom({ bots: 2 });
      const a = room.players.addPlayer('SHOOTER', 'alpha', 'none', 'medium');
      pin(room, a.id, { x: 0, y: 31, z: 0 });
      a.hasReceivedPosition = true;
      a.lastSeen = wallNow();
      seat(room, a.id);
      const rejected: ServerMessage[] = [];
      const origSend = room.connections.sendToPlayer.bind(room.connections);
      room.connections.sendToPlayer = ((id: string, m: ServerMessage): void => {
        if (m.type === 'shotRejected') {rejected.push(m);}
        origSend(id, m);
      }) as typeof room.connections.sendToPlayer;

      // The client ledger fires exactly what its own pool funds. Delivery
      // jitter is 0..349ms with reordering, the normal WT datagram shape.
      const clientPool = new Map() as AmmoPool;
      const events: { fireS: number; arrMs: number; shotId: string; shotSeq: number }[] = [];
      for (let i = 0; i < 60; i += 1) {
        const fireS = i * 0.1;
        if (!spendAmmo(clientPool, WeaponType.PlasmaGun, fireS)) {continue;}
        events.push({ fireS, arrMs: base + fireS * 1000 + ((i * 37) % 350), shotId: `s${i}`, shotSeq: i + 1 });
      }
      events.sort((x, y) => x.arrMs - y.arrMs);
      for (const ev of events) {
        now = ev.arrMs;
        room.messages.handleMessage(a.id, {
          type: 'shotFired', seq: 1,
          dir: { x: 1, y: 0, z: 0 },
          pos: { x: a.position.x, y: a.position.y, z: a.position.z },
          weaponType: WeaponType.PlasmaGun,
          shotId: ev.shotId,
          fireAt: base + ev.fireS * 1000,
          shotSeq: ev.shotSeq,
        } as never);
        await Bun.sleep(0);
      }
      expect(rejected.filter((m) => m.type === 'shotRejected' && m.reason === 'Shot: ammo dry')).toEqual([]);
    } finally {
      setWallNow();
    }
  });
});

// GrenadeLauncher magazine (reloadMult pilot): 6 shells, no trickle at
// all - the only refill is a reload costing 4x the 0.5s fire interval.
describe('magazine reload', () => {
  it('drains the mag and never trickles - dry forever without a reload', () => {
    const pool: AmmoPool = new Map();
    for (let i = 0; i < 6; i += 1) {expect(spendAmmo(pool, WeaponType.GrenadeLauncher, i * 0.5)).toBe(true);}
    expect(spendAmmo(pool, WeaponType.GrenadeLauncher, 3)).toBe(false);
    // Minutes pass: a mag is not a pool - nothing accrues.
    expect(ammoOf(pool, WeaponType.GrenadeLauncher, 300)!).toBe(0);
    expect(spendAmmo(pool, WeaponType.GrenadeLauncher, 300)).toBe(false);
  });

  it('reload gates spends mid-cycle and refills exactly at the end', () => {
    const pool: AmmoPool = new Map();
    spendAmmo(pool, WeaponType.GrenadeLauncher, 0);
    spendAmmo(pool, WeaponType.GrenadeLauncher, 0.5);
    expect(startReload(pool, WeaponType.GrenadeLauncher, 1)).toBe(true);
    // 2s reload (4 x 0.5): still down at 2.99, full at 3.
    expect(spendAmmo(pool, WeaponType.GrenadeLauncher, 2.99)).toBe(false);
    expect(ammoOf(pool, WeaponType.GrenadeLauncher, 2.99)!).toBe(4); // no refund mid-reload
    expect(spendAmmo(pool, WeaponType.GrenadeLauncher, 3)).toBe(true);
    expect(ammoOf(pool, WeaponType.GrenadeLauncher, 3)!).toBe(5); // full minus the one just spent
  });

  it('startReload refuses full mags, live reloads and non-mag weapons', () => {
    const pool: AmmoPool = new Map();
    expect(startReload(pool, WeaponType.GrenadeLauncher, 0)).toBe(false); // full
    expect(startReload(pool, WeaponType.Disc, 0)).toBe(false); // no mag row
    spendAmmo(pool, WeaponType.GrenadeLauncher, 0);
    expect(startReload(pool, WeaponType.GrenadeLauncher, 0.5)).toBe(true);
    expect(startReload(pool, WeaponType.GrenadeLauncher, 0.6)).toBe(false); // already running
  });

  it('reloadOf reports progress and clears at completion', () => {
    const pool: AmmoPool = new Map();
    spendAmmo(pool, WeaponType.GrenadeLauncher, 0);
    startReload(pool, WeaponType.GrenadeLauncher, 1);
    expect(reloadOf(pool, WeaponType.GrenadeLauncher, 1)!.frac).toBeCloseTo(0, 5);
    expect(reloadOf(pool, WeaponType.GrenadeLauncher, 2)!.frac).toBeCloseTo(0.5, 1);
    expect(reloadOf(pool, WeaponType.GrenadeLauncher, 3)).toBeUndefined(); // done
    // accrue then clears the cell state - a later read sees no reload.
    ammoOf(pool, WeaponType.GrenadeLauncher, 3);
    expect(reloadOf(pool, WeaponType.GrenadeLauncher, 3)).toBeUndefined();
  });

  it('server: the reload intent stamps the pool and dry claims auto-start it', async () => {
    const room = mkRoom({ bots: 0 });
    const a = room.players.addPlayer('GUNNER', 'alpha', 'none', 'medium');
    pin(room, a.id, { x: 0, y: 31, z: 0 });
    a.hasReceivedPosition = true;
    a.lastSeen = wallNow();
    seat(room, a.id);
    // Burn the mag through the intent path.
    for (let i = 0; i < 6; i += 1) {
      room.messages.handleMessage(a.id, {
        type: 'shotFired',
        dir: { x: 1, y: 0, z: 0 },
        pos: { x: a.position.x, y: a.position.y, z: a.position.z },
        weaponType: WeaponType.GrenadeLauncher,
        shotId: `mag-${i}`,
      } as never);
      await Bun.sleep(520); // cadence law: 0.5s
    }
    expect(a.ammoPool.get(WeaponType.GrenadeLauncher)?.ammo ?? 0).toBeLessThan(1);
    // The 7th claim rejects AND auto-starts the reload server-side.
    const rejected: ServerMessage[] = [];
    const origSend = room.connections.sendToPlayer.bind(room.connections);
    room.connections.sendToPlayer = ((id: string, m: ServerMessage): void => {
      if (m.type === 'shotRejected') {rejected.push(m);}
      origSend(id, m);
    }) as typeof room.connections.sendToPlayer;
    room.messages.handleMessage(a.id, {
      type: 'shotFired',
      dir: { x: 1, y: 0, z: 0 },
      pos: { x: a.position.x, y: a.position.y, z: a.position.z },
      weaponType: WeaponType.GrenadeLauncher,
      shotId: 'mag-dry',
    } as never);
    expect(a.ammoPool.get(WeaponType.GrenadeLauncher)?.reloadEnd).toBeDefined();
    expect(rejected.find((m) => m.type === 'shotRejected')).toMatchObject({ shotId: 'mag-dry', ammoSpent: false });
    // A reload intent while one runs no-ops - no re-stamp, no extend.
    const end = a.ammoPool.get(WeaponType.GrenadeLauncher)!.reloadEnd!;
    room.messages.handleMessage(a.id, { type: 'reload', weaponType: WeaponType.GrenadeLauncher } as never);
    expect(a.ammoPool.get(WeaponType.GrenadeLauncher)!.reloadEnd).toBe(end);
  }, 10_000);
});
