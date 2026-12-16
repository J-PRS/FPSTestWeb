/**
 * Deploy-belt economy - the pure math behind throwing a pack item.
 *
 * A pack item is a *thrown pod*: it leaves the hand, arcs, and only seats
 * once it lands. The belt charge is spent at release (the same beat a
 * belt throw pays), so a throw can never be free no matter how long the
 * pod sails. Caps are enforced by recycling at seating, not by gating
 * the throw.
 */
import { DEPLOY_ITEMS } from '../../../shared/deployItems.js';
import type { DeployKind } from '../../../shared/deployables.js';

/** Belt charge a pack item costs - the shared per-kind table the server
 *  bills handleDeploy against. */
export function packCost(kind: DeployKind): number {
  return DEPLOY_ITEMS[kind].cost;
}

/** Can the selected pack item leave the hand? Pure belt economics - the
 *  cap is NOT the gate's business. The charge is paid at release, and
 *  both ends recycle the oldest plant at seating, so rapid re-throws
 *  can't stack past cap: each pod retires the previous as it touches
 *  down, and the worst a player can do is waste their own belt. The
 *  airborne-counting cap gate this replaces produced the 2026-12-16
 *  'cant drop second one' report: an invstation pod sailing downhill
 *  for seconds (cap 1) hard-locked every re-throw until it touched
 *  down or fizzled, and on rimrock that read as a dead key. */
export function canThrowPack(beltCharges: number, cost: number): boolean {
  return beltCharges >= cost;
}
