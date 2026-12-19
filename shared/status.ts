/**
 * Player status bitmask - toggle-state effects that ride inputMove
 * (client→server) and the tick frame's flag byte (server→client).
 *
 * Bits 1 (isDead) and 2 (skiing) are NOT here: they're part of the same
 * wire byte but owned by movement/death plumbing, not the status channel.
 * Status bits start at 4.
 *
 * Why a bitmask instead of fields: adding a toggle effect used to mean a
 * new field through ~10 layers (protocol, wire, server state, handler,
 * tick diff, client net, remote visual). Now it's: claim a bit below,
 * set it in the client's status computation, handle it in the remote
 * dispatch table. The server relays unknown bits untouched, so a new
 * effect can even ship client-only if no server logic needs it.
 */
export const STATUS = {
  CLOAK: 4,  // invisible to remotes (model, marker, shadow, indicators)
  SHIELD: 8, // energy bubble - damage routes to energy (server: no health damage)
  MEND: 16,  // medkit channel - server regenerates health while up
  // Powerup buffs - SERVER-OWNED bits: the server ORs them onto tick
  // records itself; inputMove claims carrying them are stripped (clients
  // must not be able to claim a regen/dd they never picked up).
  REGEN: 32,
  DD: 64,
  // LG pop-charge on the victim - server-owned like REGEN/DD: the beam
  // banks it, the server advertises the walking-bomb flag on tick records
  // so remotes render the charge shroud. Clients never claim it.
  CHARGED: 128,
} as const;

/** Medkit channel rate - every side that heals while STATUS.MEND is up
 *  (server tick heal, offline bots, local skill channel) reads this. */
export const MEND_HP_PER_SEC = 12;

/** Firing decloaks: a shot out of stealth reveals the shooter for this
 *  long - to remotes (ghost shimmer + HUD marker) AND to enemy senses
 *  (bots/creatures read him visible again). The cloak bit stays set the
 *  whole time; consumers mask it with this window. */
export const SHOOT_REVEAL_S = 2;

/** Melee reveals for a flash, not a window: the swing is a close-range
 *  commitment, not sustained fire. 500ms is still ~10 tick frames at
 *  20Hz - positional truth for the victim's side without the punishment
 *  window a gun pays. */
export const MELEE_REVEAL_S = 0.5;

/** Is a CLOAK-carrying player currently revealed by his own gunfire?
 *  Callers compare against their own clock (server simNow, client frame). */
export function shootRevealed(lastFireSim: number, nowMs: number): boolean {
  return nowMs - lastFireSim <= SHOOT_REVEAL_S * 1000;
}

/** Server-side invisibility predicate for senses: the energy cloak masks
 *  only outside its shoot-reveal window, while a smoke grant hides until
 *  its expiry (fire clears the grant itself, so no reveal window here). */
export function stealthHidden(status: number, lastFireSim: number, smokeUntil: number | undefined, nowMs: number): boolean {
  return (smokeUntil ?? 0) > nowMs || ((status & STATUS.CLOAK) !== 0 && !shootRevealed(lastFireSim, nowMs));
}

/** Mask of every bit the status channel owns (bits ≥4). */
export const STATUS_MASK = 0xFC;

/** Bits the client may legitimately claim in inputMove.status. */
export const CLIENT_STATUS_MASK = STATUS_MASK & ~(STATUS.REGEN | STATUS.DD | STATUS.CHARGED);
