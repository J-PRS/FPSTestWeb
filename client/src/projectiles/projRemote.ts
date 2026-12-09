import type * as THREE from 'three';
import type { Terrain } from '../world/terrain.js';
import { sweepPlayer, sweepTerrain } from './sweep.js';
import { sweepBounceTerrain } from './projCollide.js';
import type { Projectile } from './Projectile.js';

  // Planted shell: hold full size for the embed window, then shrink away.
  // Remote replica terrain handling. A replica never CLAIMS a target hit
  // (server owns damage - explode() runs the visual-only path) but it
  // still pops on body contact: a shell tunneling a rendered chest and
  // detonating at the ~1-ping-late destroy edge reads as a pass-through.
  // Terrain is deterministic from spawn state: bounces match the
  // shooter's arc, armed shells die on contact, remote stickies glue on
  // the shared fuse clock. Returns true when the shell exploded this
  // frame.
export function tickRemote(h: Projectile, terrain: Terrain, remotePlayers?: Map<string, THREE.Vector3>, playerClasses?: Map<string, string>): boolean {
    // A discharged beam still respects terrain - the sweep sets hitPoint
    // so update() pops the slug at contact, not at the range cap.
    if (h.rayFired) {sweepTerrain(h, terrain);}
    if (hitTerrain(h, terrain)) {return true;}
    return popOnBody(h, terrain, remotePlayers, playerClasses);
  }

// Contact-fused shells (plasma/bolt/disc - no armTime, no bounce, no
// stick, no embed) die on terrain on remote clients too: the server's
// destroy edge is a loss-prone hint, and without this sweep a lost
// edge leaves the replica streaking 800m+ through the ground until
// ABSOLUTE_TTL_S pops it.
function contactFused(h: Projectile): boolean {
  return !h.canBounce && !h.config.sticks && h.config.armTime === undefined && h.config.embeds === undefined;
}

/** Every terrain-contact gate: bounce budget, armed fuse, contact-fused,
 *  stick, embed. Returns true when the shell exploded this frame. */
function hitTerrain(h: Projectile, terrain: Terrain): boolean {
    if (h.canBounce && sweepBounceTerrain(h, terrain) && !h.collide.bounceOffTerrain(terrain)) {
      h.popClass = 'bounce';
      h.explode(); // bounce budget/graze exhausted - die like a local shard
      return true;
    }
    if (!h.canBounce && h.config.armTime !== undefined && sweepTerrain(h, terrain)) {
      h.popClass = 'armed';
      h.explode(); // armed mortar shell touching terrain on a remote client
      return true;
    }
    if (contactFused(h) && sweepTerrain(h, terrain)) {
      h.popClass = 'terrain';
      h.explode();
      return true;
    }
    if (h.config.sticks && sweepTerrain(h, terrain)) {h.glue.stickAt(h.hitPoint);}
    // Embed-capable shells (javelin) die on contact everywhere - the server
    // never sends a destroy for a dirt hit, so the replica must sense it.
    if (h.config.embeds !== undefined && sweepTerrain(h, terrain)) {
      h.popClass = 'embed';
      h.explode();
      return true;
    }
    return false;
  }

/** Cosmetic body pop - same gates as the live shell's own sweep
 *  (unarmed fuse-bombs + MRV carriers phase through bodies by design;
 *  stickies wait for the wire glue edge). The explode() is visual-only:
 *  no aoeShot, no claims - damage stays a server edge like before. */
function popOnBody(h: Projectile, terrain: Terrain, remotePlayers?: Map<string, THREE.Vector3>, playerClasses?: Map<string, string>): boolean {
    if (!h.bodiesLive || h.config.passThroughTargets || h.config.sticks) {return false;}
    const lp = h.sweepLocal?.();
    if (lp && h.shooterId !== 'local' && sweepPlayer(h, lp, 'local', h.localClass?.(), terrain)) {
      h.popClass = 'body-local';
      h.explode();
      return true;
    }
    if (remotePlayers) {
      for (const [playerId, playerPos] of remotePlayers) {
        if (playerId === h.shooterId) {continue;}
        if (sweepPlayer(h, playerPos, playerId, playerClasses?.get(playerId), terrain)) {
          h.popClass = 'body-remote';
          h.explode();
          return true;
        }
      }
    }
    return false;
  }

