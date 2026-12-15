import { createHash, timingSafeEqual } from 'node:crypto';

import type { Room } from './Room.ts';

function hashSecret(s: string): Buffer {
  return createHash('sha256').update(s).digest();
}

/** Spec-protected room gate. The spec names only the env var; the secret
 *  itself lives in the server environment. An unset env secret fails
 *  closed - an operator typo must not silently open the room. Trusted
 *  admin-key joins bypass like every other room-control surface. */
export function roomPasswordAllowed(room: Room, handshake: Record<string, unknown>, trusted: boolean): boolean {
  const envName = room.spec.passwordEnv;
  if (!envName) {return true;}
  if (trusted) {return true;}
  const want = process.env[envName];
  if (!want) {return false;}
  const given = typeof handshake.roomPassword === 'string' && handshake.roomPassword.length <= 256 ? handshake.roomPassword : '';
  return timingSafeEqual(hashSecret(given), hashSecret(want));
}
