/** Beam intent pair: heal beam and repair/weld beam. Both share the same
 *  tick-is-intent shape - gate, derived origin, normalized dir, latch
 *  hysteresis (keep paying the latched target at the wider hold pad; only
 *  a wider miss falls through to a fresh acquire scan), then pay.
 *  Extracted from CombatHandler 2026-12-20 (size watch) - behavior identical. */
import type { Vec3, PlayerState } from './types.ts';
import { dhypot3 } from '../../shared/dmath.ts';
import {
  WeaponType, HEALBEAM_RANGE, HEALBEAM_DETACH, HEALBEAM_HOLD_COS2,
  HEALBEAM_PER_TICK, HEALBEAM_ENERGY, HEALBEAM_MIN_TICK_S, REPAIR_RANGE,
} from '../../shared/weapons.ts';
import { claimOrigin } from './claimLedger.ts';
import { healPool } from './healPool.ts';
import { FORCE_SEND_MS } from './combatBlast.ts';
import { wallNow, wallMs } from './wallClock.ts';
import type { ShotMsg } from './shotOrder.ts';

export interface BeamIntentDeps {
  beamSweep?: (playerId: string, origin: Vec3, dir: Vec3, range: number, opts: { includeTeammates?: boolean; snapPad?: number; coneCos2?: number }) => { playerId?: string } | null;
  repairTarget?: (playerId: string, origin: Vec3, dir: Vec3, range: number, latch?: number) => number | null;
  repair?: (playerId: string, targetId: number) => void;
  energyOf?: (playerId: string) => number;
  drainEnergy?: (playerId: string, amount: number) => void;
  hb: (key: string) => void;
  friendly: (shooterId: string, targetId: string) => boolean;
  uplinkMsOf: (playerId: string, msg: ShotMsg) => number;
  beamFloodGate: (playerId: string, now: number) => boolean;
  getPlayer: (playerId: string) => PlayerState | undefined;
}

export class BeamIntents {
  private healTicks = new Map<string, number>();
  /** Patient latch: keep paying the latched patient while it connects at
   *  the wider DETACH pad - anti-flicker for edge-hovering aim. */
  private healLatch = new Map<string, string>();
  /** Same hysteresis as healLatch, but targets are static items so the
   *  key is the wire id. */
  private repairLatch = new Map<string, number>();

  constructor(private deps: BeamIntentDeps) {}

  repair(playerId: string, player: PlayerState, msg: ShotMsg, dir: Vec3 | undefined, now: number): boolean {
    const { repairTarget } = this.deps;
    if (msg.weaponType !== WeaponType.Repair || !dir || !repairTarget) {return false;}
    if (this.deps.beamFloodGate(playerId, now)) {return true;}
    const mpos = claimOrigin(player, this.deps.uplinkMsOf(playerId, msg), msg.pos);
    const l = dhypot3(dir.x, dir.y, dir.z) || 1;
    const origin = { x: mpos.x, y: mpos.y, z: mpos.z };
    const dN = { x: dir.x / l, y: dir.y / l, z: dir.z / l };
    // Weld latch hysteresis - the heal beam's contract: keep paying the
    // latched item while it connects at the wider HOLD pad/cone; only a
    // wider miss falls through to a fresh acquire scan (which may latch
    // anything, the same item included). Items are static, so this is
    // purely an anti-flicker measure for edge-hovering aim.
    const latchId = this.repairLatch.get(playerId);
    if (latchId !== undefined) {
      const held = repairTarget(playerId, origin, dN, REPAIR_RANGE, latchId);
      if (held === latchId) {
        this.deps.repair?.(playerId, latchId);
        return false;
      }
      this.repairLatch.delete(playerId);
    }
    const id = repairTarget(playerId, origin, dN, REPAIR_RANGE);
    if (id !== null) {
      this.repairLatch.set(playerId, id);
      this.deps.repair?.(playerId, id);
    }
    return false;
  }

  /** Beam intent (HealBeam): same tick-is-intent shape, but the honest
   *  ray's first contact must be a TEAMMATE - anything earlier (enemy,
   *  creature, wall) shadows the patient and the tick pays nothing.
   *  The ammo is the shooter's own jet tank: pocket-healing a push
   *  costs the medic their climb out. healTicks paces per shooter|
   *  patient pair - the same rate law the repair beam enforces. */
  heal(playerId: string, player: PlayerState, msg: ShotMsg, dir: Vec3 | undefined, now: number): boolean {
    const sweep = this.deps.beamSweep;
    if (msg.weaponType !== WeaponType.HealBeam || !dir || !sweep) {return false;}
    if (this.deps.beamFloodGate(playerId, now)) {return true;}
    const mpos = claimOrigin(player, this.deps.uplinkMsOf(playerId, msg), msg.pos);
    const l = dhypot3(dir.x, dir.y, dir.z) || 1;
    // includeTeammates: the honest ray must CONTACT the patient - damage
    // beams skip friendly bodies, but the heal contact IS a teammate.
    const dN = { x: dir.x / l, y: dir.y / l, z: dir.z / l };
    // Hysteresis: keep paying the latched patient while it connects at
    // the wider DETACH pad; only a wider miss falls through to a fresh
    // SNAP trace (which may re-acquire anyone, latch included).
    const latchId = this.healLatch.get(playerId);
    if (latchId) {
      const lc = sweep(playerId, { x: mpos.x, y: mpos.y, z: mpos.z }, dN, HEALBEAM_RANGE, { includeTeammates: true, snapPad: HEALBEAM_DETACH, coneCos2: HEALBEAM_HOLD_COS2 });
      if (lc?.playerId === latchId && this.deps.friendly(playerId, latchId)) {
        this.healTick(playerId, latchId, now);
        return false;
      }
      this.healLatch.delete(playerId);
    }
    const c = sweep(playerId, { x: mpos.x, y: mpos.y, z: mpos.z }, dN, HEALBEAM_RANGE, { includeTeammates: true });
    if (c?.playerId && this.deps.friendly(playerId, c.playerId)) {
      this.healLatch.set(playerId, c.playerId);
      this.healTick(playerId, c.playerId, now);
    }
    return false;
  }

  private healTick(playerId: string, patientId: string, now: number): void {
    const key = `${playerId}|${patientId}`;
    if (now - (this.healTicks.get(key) ?? -1) < HEALBEAM_MIN_TICK_S * 1000) { this.deps.hb('drop.healPace'); return; }
    this.healTicks.set(key, now);
    if ((this.deps.energyOf?.(playerId) ?? 0) < HEALBEAM_ENERGY) { this.deps.hb('drop.tankDry'); return; }
    this.deps.drainEnergy?.(playerId, HEALBEAM_ENERGY);
    const target = this.deps.getPlayer(patientId);
    if (target && !target.isDead) {
      healPool(target, HEALBEAM_PER_TICK);
      target.forceSendUntil = wallMs(wallNow() + FORCE_SEND_MS);
      this.deps.hb('heal.beam');
    }
  }

  dropPlayer(playerId: string): void {
    this.healLatch.delete(playerId);
    this.repairLatch.delete(playerId);
    // Map deletion mid-iteration is specified-safe in JS.
    for (const key of this.healTicks.keys()) {
      if (key.startsWith(`${playerId}|`) || key.endsWith(`|${playerId}`)) {this.healTicks.delete(key);}
    }
  }
}
