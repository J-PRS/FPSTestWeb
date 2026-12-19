/** Low-rate owner echoes riding TickFanout: replicated state the owner
 *  cannot see in its own excluded tick record converges here instead of
 *  waiting for a lucky edge. Extracted from tickRecords. */
import type { Room } from './Room.ts';
import type { PlayerState } from './types.ts';
import { lgChargeAt } from '../../shared/combat.ts';
import { heldBuffRates, POWERUP } from '../../shared/pickups.ts';
import { BELT_MAX, BELT_REGEN_S, ammoOf, reloadOf, WEAPONS } from '../../shared/weapons.ts';
import { healPerTick } from './tickHelpers.ts';
import { healPool } from './healPool.ts';
import { CONFIG } from './config.ts';
import { wallMs } from './wallClock.ts';
import { SERVER_TICK_MS } from '../../shared/wire.ts';

function sendHealth(room: Room, playerId: string, p: PlayerState, now: number): void {
  p.healthEchoAt = wallMs(now);
  room.connections.sendToPlayer(playerId, {
    type: 'yourHealth', health: p.health, armor: p.armor,
    dead: p.isDead,
    pos: { x: p.position.x, y: p.position.y, z: p.position.z },
    inWorld: p.hasReceivedPosition,
    serverMs: room.tickSeq * SERVER_TICK_MS,
  });
}

/** Continuous vitals heartbeat: health/armor/dead/pos echoed per owner
 *  at ~2Hz regardless of edge traffic. Liveness is replicated STATE,
 *  not an event - the wire law (Halo:Reach) is that truth replicates
 *  continuously and edges are flavor. Runs ahead of skipRecord: a quiet
 *  seat is exactly the one losing edges. Shares healthEchoAt with the
 *  heal echo - one stamp, one cadence, no double-sends. */
export function tickVitalsEcho(room: Room, playerId: string, p: PlayerState, now: number): void {
  if (p.isBot || p.awaitingReady) {return;} // no socket / not yet seated
  if (now - p.healthEchoAt < 500) {return;}
  sendHealth(room, playerId, p, now);
}

/** Health channels the server owns: medkit channel (flag), regenerator
 *  perk (passive), regen powerup (timed), plus the headhunt hoard drip.
 *  Server-owned heals never reach the owner through tickUpdate - self is
 *  excluded - so the low-rate echo keeps their hp converged. */
export function tickServerHeals(room: Room, playerId: string, p: PlayerState, now: number, simT: number): void {
  let heal = healPerTick(p, simT); // regenUntil is sim domain
  // Held tokens trickle hp/armor/belt only 8s+ after the last hit -
  // HELD_BUFF.graceMs keeps it sustain, not tanking.
  const hb = heldBuffRates(p.heldTokens, simT - p.lastDamageAt);
  heal += hb.hp / CONFIG.tickRate;
  if (hb.armor > 0) {p.armor = Math.min(POWERUP.maxArmor, p.armor + hb.armor / CONFIG.tickRate);}
  // Ambient drip stacks with the hoard rate - both feed the same
  // fractional accrual.
  if (!p.isDead && p.beltCharges < BELT_MAX) {
    p.beltAcc += (hb.belt + 1 / BELT_REGEN_S) / CONFIG.tickRate;
    if (p.beltAcc >= 1) {
      const n = Math.min(BELT_MAX - p.beltCharges, Math.floor(p.beltAcc));
      p.beltCharges += n;
      p.beltAcc -= n;
    }
  }
  if (heal <= 0 && hb.armor <= 0) {return;}
  healPool(p, heal);
  // Capping out always echoes - the channel ends here, so the final hp
  // would otherwise wait on the next discrete event.
  if (now - p.healthEchoAt >= 500 || p.health >= p.maxHealth) {
    sendHealth(room, playerId, p, now);
  }
}

/** Pool ammo echo: the client predicts spends, so a rejected intent or
 *  an accrual-epoch difference leaves its pool ~1 low. While any pool
 *  sits below cap, echo the post-accrual counts at the healthEcho
 *  cadence - self-converging, and silent once the clip refills. */
export function tickAmmoEcho(room: Room, playerId: string, p: PlayerState, now: number): void {
  // Humans only: bot pools accrue on the arsenal sim clock - a wall-clock
  // accrual stamp here would freeze their regen (and bots have no socket).
  if (p.isBot || p.ammoPool.size === 0 || now - p.ammoEchoAt < 500) {return;}
  const rows: [number, number, number?][] = [];
  const shots: Record<string, string[]> = {};
  let belowCap = false;
  for (const [wt] of p.ammoPool) {
    const n = ammoOf(p.ammoPool, wt, now / 1000)!; // cells only exist for capped weapons
    // Mag weapons: the reload's remaining ms rides as a third element
    // (remaining-time, not a stamp - the client's perf clock shares no
    // epoch with this wall clock).
    const rl = reloadOf(p.ammoPool, wt, now / 1000);
    rows.push(rl ? [wt, n, rl.leftS * 1000] : [wt, n]);
    const debitIds = p.ammoDebitLog.get(wt) ?? [];
    if (debitIds.length > 0) {shots[String(wt)] = [...debitIds];}
    if (n < (WEAPONS[wt]?.ammoCap ?? 0) - 0.01) {belowCap = true;}
  }
  if (!belowCap) {return;}
  p.ammoEchoAt = wallMs(now);
  room.connections.sendToPlayer(playerId, { type: 'yourAmmo', ammo: rows, at: now, shots });
  for (const ids of p.ammoDebitLog.values()) {ids.length = 0;}
}

/** The carrier is the one client that can't see the CHARGED status bit
 *  (own records are excluded from fanout) - echo their decayed bank at
 *  0.5Hz so a walking bomb can hear itself crackle. A final 0 lands the
 *  moment the bank drains so the warning doesn't linger. */
export function tickChargeEcho(room: Room, playerId: string, p: PlayerState, now: number, simT: number): void {
  const acc = lgChargeAt(p.charge, p.chargeT, simT / 1000); // chargeT is sim domain
  const live = acc > 0.5;
  if (!live && p.chargeEchoed <= 0) {return;}
  if (live && now - p.chargeEchoAt < 500) {return;}
  p.chargeEchoAt = wallMs(now);
  p.chargeEchoed = live ? acc : 0;
  room.connections.sendToPlayer(playerId, { type: 'yourCharge', charge: p.chargeEchoed });
}
