/** Bow-draw ledger: in-progress draws for chargeDraw weapons. The stamped
 *  start is causal truth: bowDraw rides the reliable JSON lane while the
 *  loose rides the fast shot lane, so comparing arrival times compresses
 *  honest draws by the lane skew. Consumed by the loose; cleared on
 *  death/swap so a banked draw never survives into a later tap.
 *  Extracted from CombatHandler 2026-12-20 (size watch) - behavior identical. */
import { getWeaponStats, chargeFrac } from '../../shared/weapons.ts';
import { simNow } from './simClock.ts';

export interface BowDrawDeps {
  uplinkBiasOf?: (playerId: string) => number;
  setBowDrawing?: (playerId: string, drawing: boolean) => void;
  hb: (key: string) => void;
}

export class BowDrawLedger {
  private draws = new Map<string, { wt: number; start: number }>();

  constructor(private deps: BowDrawDeps) {}

  /** Fire-DOWN on a chargeDraw weapon: stamp the draw start. Validation is
   *  deliberately thin - the stamp costs nothing and pays nothing on its
   *  own; all the money gates live on the loose (shotFired). A draw for a
   *  non-charge weapon, or one the player doesn't hold, is noise: ignored
   *  rather than rejected, since the loose validates again. */
  begin(playerId: string, playerWeapon: number | undefined, playerDead: boolean, msg: { weaponType?: number; fireAt?: number }): void {
    if (playerDead || msg.weaponType === undefined) {return;}
    if (getWeaponStats(msg.weaponType)?.chargeDraw === undefined) {return;}
    if (playerWeapon !== msg.weaponType) {return;} // draws only bank for the held weapon - the held-edge clears on swap
    const bias = this.deps.uplinkBiasOf?.(playerId) ?? 0;
    const stamped = typeof msg.fireAt === 'number' && Number.isFinite(msg.fireAt) ? msg.fireAt + bias : undefined;
    this.draws.set(playerId, { wt: msg.weaponType, start: stamped ?? simNow() });
    this.deps.setBowDrawing?.(playerId, true); // ground-speed tax - cleared on the loose
  }

  /** Weapon swap (held edge) or any lifecycle teardown: drop the draw so
   *  a banked full charge never survives into a later tap-loose. */
  clear(playerId: string): void {
    this.draws.delete(playerId);
    this.deps.setBowDrawing?.(playerId, false);
  }

  /** The loose's charge fraction in [0,1]. New clients carry the causal
   *  draw duration on the loose itself because bowDraw and shotFired use
   *  different network lanes; older clients fall back to the stamped draw
   *  edge, then to the honest tap floor. Consumes the draw. */
  consume(playerId: string, weaponType: number | undefined, drawMs?: number): number {
    const st = weaponType === undefined ? undefined : getWeaponStats(weaponType);
    const cd = st?.chargeDraw;
    if (cd === undefined) {return 1;}
    const d = this.draws.get(playerId);
    this.draws.delete(playerId);
    this.deps.setBowDrawing?.(playerId, false); // the loose frees the feet
    if (drawMs !== undefined && Number.isFinite(drawMs)) {
      this.deps.hb('shot.bowChargeDrawMs');
      return chargeFrac(cd, Math.max(0, Math.min(5000, drawMs)) / 1000);
    }
    // Fallback census: a bow loose WITHOUT the causal drawMs either rides
    // the cross-lane edge stamp (disorder-prone) or nothing at all - frac 0,
    // a minimum-speed arrow the shooter never predicted. Either path is a
    // divergence suspect, so the census has to separate them.
    if (d === undefined || d.wt !== weaponType) {this.deps.hb('shot.bowChargeZero'); return 0;}
    this.deps.hb('shot.bowChargeEdgeFallback');
    return chargeFrac(cd, (simNow() - d.start) / 1000);
  }

  dropPlayer(playerId: string): void {
    this.draws.delete(playerId);
  }
}
