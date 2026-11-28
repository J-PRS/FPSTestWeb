/**
 * RoomPickups - server-authoritative nuggets. A creature kill drops a
 * gem at the corpse; the first living player to touch it banks a point
 * for their team via the room's score funnel. This is what makes
 * 'nuggets' mode trustworthy: the server sees the kill, the drop, and
 * the touch - no client claim involved; the old 'bank' claim message
 * was removed entirely since this path covers every legit bank.
 */
import type { Vec3, ServerMessage, PlayerState } from './types.ts';
import { WORLD_MODEL, spawnPayload, verbPayload, rosterRow } from '../../shared/worldModel.ts';
import type { Room } from './Room.ts';
import { logger } from './logger.ts';
import { weaponStats } from './weaponStats.ts';
import { perkMods } from '../../shared/perks.ts';
import { aoeImpulse } from '../../shared/combat.ts';
import { hmHeight, hmChord, hmSettleWalkable } from '../../shared/heightfield.ts';
import { NUG_TUMBLE, type PickupKind } from '../../shared/pickups.ts';
import { GRAVITY } from '../../shared/movement.ts';
import { inv } from '../../shared/invariants.ts';
import { simNow } from './simClock.ts';

const PICKUP_R = 2.2;   // planar grab radius, same feel as flag pickup
const TOKEN_R = 3.8;    // headhunt tokens reach further - scooping a
                        // scattered pile at ski speed is the mode's loop
const PICKUP_TTL_S = 60; // dropped loot decays - no infinite accumulation
const MAX_PICKUPS = 64;  // cap so a ball-farm can't flood the room
const NUG_FRICTION = NUG_TUMBLE.friction;

type GrabSeg = { pl: PlayerState; ax: number; ay: number; az: number; abx: number; aby: number; abz: number; len2: number; mx: number; my: number; mz: number; half: number; radMul: number };

type PickupEnt = { id: number; pos: Vec3; ttl: number; kind: PickupKind; val: number; vel: Vec3; armT: number; tacc: number; lockTeam?: string; lockUntil?: number };

export class RoomPickups {
  private pickups = new Map<number, PickupEnt>();
  private nextId = 1;
  /** Last-tick positions for the sweep - a capper crosses the grab ring
   *  between two 20Hz frames at speed; same swept-capsule rule flags use,
   *  or fast grabs tunnel straight through the nugget. */
  private prevPos = new Map<string, Vec3>();
  /** Per-pickup rate limiter for the near-miss probe warn. */
  private nearmissWarnAt = new Map<number, number>();
  /** Set by the room - banks the point or applies the powerup. */
  onCollect: ((playerId: string, kind: PickupKind, val: number) => void) | null = null;

  constructor(private room: Room) {}

  /** armS: collect grace - a pack-thrown nugget mints one of these at the
   *  thrower's feet-ish range; the beat keeps the toss from bank-to-self
   *  on the same frame it lands. */
  /** lockTeam+lockS: the named team can't collect this drop for that
   *  many sim-seconds - headhunt's corpse-scatter rule experiment
   *  (FPS_HH_REGRAB_LOCK_S), breaks the die-at-home-regrab loop. */
  spawn(pos: Vec3, kind: PickupKind = 'gem', opts: { armS?: number; val?: number; lockTeam?: string; lockS?: number; vel?: Vec3 } = {}): void {
    const { armS = 0, val = 1, lockTeam, lockS = 0, vel } = opts;
    if (this.pickups.size >= MAX_PICKUPS) {
      // A saturated pool refusing the objective's income is invisible
      // without this - "kills stopped dropping nuggets" vs "pool full"
      // must be separable in the pickup tallies.
      weaponStats.recordPickup(this.room.mode, kind, 'refused');
      return;
    }
    const id = ((this.nextId += 1) - 1);
    const p = { id, pos: Object.assign({}, pos), ttl: PICKUP_TTL_S, kind, val, vel: vel ? Object.assign({}, vel) : { x: 0, y: 0, z: 0 }, armT: armS, tacc: 0,
      ...(lockTeam ? { lockTeam, lockUntil: simNow() / 1000 + lockS } : {}) };
    this.settleReachable(p);
    // Drops spawn at the victim's eye height - hmSettleWalkable only
    // grounds pos.y when it slides, so a flat-ground death leaves the
    // tag hovering ~1.5m up. Ground it when the spot is over open
    // terrain; on a structure (>2.5m up) corpse height is the reachable
    // spot and grounding would sink the tag under the deck.
    if (this.room.field) {
      const ground = Math.max(hmHeight(this.room.field, p.pos.x, p.pos.z), hmChord(this.room.field, p.pos.x, p.pos.z)) + 0.5;
      if (p.pos.y - ground < 2.5) {p.pos.y = ground;}
    }
    this.pickups.set(id, p);
    logger.debug('Pickup spawned', { room: this.room.name, kind, id });
    weaponStats.recordPickup(this.room.mode, kind, 'spawned');
    this.room.broadcast(spawnPayload(WORLD_MODEL.pickup!, id, 'id', { pos: Object.assign({}, p.pos), kind, val, vel: Object.assign({}, p.vel) }) as ServerMessage);
  }

  /** Match reset - clear the field and tell clients to drop the gems. */
  clear(): void {
    for (const id of this.pickups.keys()) {
      this.room.broadcast(verbPayload(WORLD_MODEL.pickup!, 'gone', 'id', id, { by: null }) as ServerMessage);
    }
    this.pickups.clear();
  }

  snapshot(): { id: number; pos: Vec3; kind: PickupKind; val: number; vel: Vec3 }[] {
    // rosterRow pins the row shape to the declared rosterFields - a
    // snapshot field that drifts from the declaration warns at build
    // time instead of diffing silently on the client.
    return [...this.pickups.values()].map((p): { id: number; pos: Vec3; kind: PickupKind; val: number; vel: Vec3 } => rosterRow(WORLD_MODEL.pickup!, 'id', p.id, { pos: Object.assign({}, p.pos), kind: p.kind, val: p.val, vel: Object.assign({}, p.vel) }) as { id: number; pos: Vec3; kind: PickupKind; val: number; vel: Vec3 });
  }

  /** Nearest live pickup to a point - bots chase these. */
  nearest(pos: Vec3): Vec3 | null {
    let best: Vec3 | null = null;
    let bestD = Infinity;
    for (const p of this.pickups.values()) {
      const d = (p.pos.x - pos.x) ** 2 + (p.pos.z - pos.z) ** 2;
      if (d < bestD) { bestD = d; best = p.pos; }
    }
    return best;
  }

  /** A blast shoved a pickup - gems tumble like everything else, so a
   *  shot near a contested nug can punt it toward you or away from the
   *  camper. Server moves the truth spot AND rebroadcasts a spawn edge:
   *  clients had their own cosmetic knock, this snaps them to agreement. */
  knock(at: Vec3, radius: number, force: number, pull = false): void {
    if (!Number.isFinite(at.x + at.y + at.z + radius + force)) {return;}
    const s = pull ? -1 : 1;
    for (const p of this.pickups.values()) {
      const dx = p.pos.x - at.x, dy = p.pos.y - at.y, dz = p.pos.z - at.z;
      const d = (dx * dx + dy * dy + dz * dz) ** 0.5;
      if (d >= radius) {continue;}
      const mag = aoeImpulse(force, d, radius) * 0.4 * s; // nugs are light but grounded - fraction of player shove
      p.vel.x += (dx / (d || 1)) * mag;
      p.vel.z += (dz / (d || 1)) * mag;
      p.vel.y += Math.abs(mag) * NUG_TUMBLE.upPop; // slight pop - tumble reads as a bounce, not a slide
      // Re-zero the cell accumulator - the client's relaunch() mirror
      // resets tumbleAcc on this same edge; keeping a mid-cell remainder
      // here phases the 50ms grid differently and bounce chaos turns a
      // <50ms offset into a meters-scale rest divergence (nugrest).
      p.tacc = 0;
      // Re-anchor every client's mirror at the knock - without this edge
      // a predicted tumble runs from a stale pos+vel for the whole fall,
      // and the settle broadcast snaps it meters sideways (nugrest).
      this.room.broadcast(spawnPayload(WORLD_MODEL.pickup!, p.id, 'id', { pos: Object.assign({}, p.pos), kind: p.kind, val: p.val, vel: Object.assign({}, p.vel) }) as ServerMessage);
    }
  }

  /** Gems decay by timeout, never by geography - see hmSettleWalkable. */
  private settleReachable(p: { pos: Vec3 }): void {
    if (this.room.field) {hmSettleWalkable(this.room.field, p.pos);}
  }

  private remove(id: number, by: string | null): void {
    if (!this.pickups.delete(id)) {return;}
    this.room.broadcast(verbPayload(WORLD_MODEL.pickup!, 'gone', 'id', id, { by }) as ServerMessage);
  }

  /** Settle verdict + rest-spot resync - one edge puts every client on the
   *  new truth (the drawn chord, not the smooth field). The check runs per
   *  tumble step; only contact (pos clamped to gy) may end the hop. */
  private settleAndResync(p: PickupEnt, gy: number): void {
    if (p.pos.y <= gy && Math.abs(p.vel.x) < NUG_TUMBLE.settle && Math.abs(p.vel.z) < NUG_TUMBLE.settle && Math.abs(p.vel.y) < NUG_TUMBLE.settle) {
      p.vel.z = 0;
      p.vel.y = p.vel.z;
      p.vel.x = p.vel.y;
      p.tacc = 0; // client mirror zeroes its acc on settle too
      this.settleReachable(p);
      // The rest spot is what every client draws - under the drawn
      // surface is the nugget-burial class, not a cosmetic offset.
      const dg = this.room.field
        ? Math.max(hmHeight(this.room.field, p.pos.x, p.pos.z), hmChord(this.room.field, p.pos.x, p.pos.z))
        : Number.NaN;
      inv('pickup-below-ground', !Number.isFinite(dg) || p.pos.y >= dg - 0.5,
        { id: p.id, y: Number(p.pos.y.toFixed(1)) });
      // Resting spot is the new truth - one edge resyncs every client.
      this.room.broadcast(spawnPayload(WORLD_MODEL.pickup!, p.id, 'id', { pos: Object.assign({}, p.pos), kind: p.kind, val: p.val, vel: Object.assign({}, p.vel) }) as ServerMessage);
    }
  }

  private stepTumble(p: PickupEnt, dt: number): void {
      if (p.vel.x !== 0 || p.vel.z !== 0 || p.vel.y !== 0) {
        // Fixed 50ms cells - the client mirror (Nugget.serverTumble)
        // steps the same grid, so friction bleed composes identically.
        // Stepping raw tick dt made the bleed partition-sensitive and
        // rests diverged meters under jitter (the nugrest snaps).
        p.tacc += dt;
        while (p.tacc >= 0.05 && (p.vel.x !== 0 || p.vel.z !== 0 || p.vel.y !== 0)) {
          p.tacc -= 0.05;
          const step = 0.05;
          const bleed = Math.max(0, 1 - NUG_FRICTION * step);
          p.pos.x += p.vel.x * step; p.pos.z += p.vel.z * step;
          p.pos.y += p.vel.y * step; p.vel.y += GRAVITY * step; // world gravity - no soft loose-object fork
          // Ground truth is the drawn chord, not the smooth field - on
          // convex ground the flat triangles dip below the bilinear patch,
          // so a field-rested gem hangs visibly midair (JP's report).
          const gy = this.room.field ? Math.max(hmHeight(this.room.field, p.pos.x, p.pos.z), hmChord(this.room.field, p.pos.x, p.pos.z)) + NUG_TUMBLE.groundLift : p.pos.y;
          if (p.pos.y < gy) {
            p.pos.y = gy;
            // Bounce, not stick: a falling gem hops (vy reflects), only a
            // near-rest contact actually grounds it. Bleed stays off vy - 
            // a vertical airbrake is what made drops read floaty.
            p.vel.y = p.vel.y < -NUG_TUMBLE.settle ? -p.vel.y * NUG_TUMBLE.restitution : 0;
          }
          p.vel.x *= bleed; p.vel.z *= bleed;
          // Settle is a GROUND verdict: a slow hop apex also reads
          // all-axes-quiet mid-flight, and freezing there is the
          // hover-gem bug - only contact (pos clamped to gy) may end it.
          this.settleAndResync(p, gy);
        }
      }
  }


  /** Near-miss probe: a human within 2x reach who does NOT collect is the
   *  "gizmos I can't pick up" report - count the cause and log the geometry
   *  sparsely, or the failure is invisible server-side. */
  private nearMissProbe(p: PickupEnt, pl: PlayerState, planar2: number, reach: number, yGap: number, grabNowS: number): void {
    if (!pl.isBot && planar2 < reach * reach * 4 && (yGap > 6 || planar2 > reach * reach)) {
      this.room.healthBump(yGap > 6 ? 'pickup.nearmissY' : 'pickup.nearmissPlanar');
      const lastW = this.nearmissWarnAt.get(p.id) ?? 0;
      if (grabNowS - lastW > 20) {
        this.nearmissWarnAt.set(p.id, grabNowS);
        logger.warn('pickup near-miss', { room: this.room.name, id: p.id, kind: p.kind, by: pl.id,
          planar: Number(Math.sqrt(planar2).toFixed(2)), yGap: Number(yGap.toFixed(2)), reach: Number(reach.toFixed(2)),
          pAt: [Number(p.pos.x.toFixed(1)), Number(p.pos.y.toFixed(1)), Number(p.pos.z.toFixed(1))],
          plAt: [Number(pl.position.x.toFixed(1)), Number(pl.position.y.toFixed(1)), Number(pl.position.z.toFixed(1))] });
      }
    }
  }

  /** Bank edge: removal, stats, the money-line log, and the collect hook -
   *  one fused tail so a soak can prove the kill/drop/touch/bank funnel
   *  end-to-end from the log alone. */
  private bankPickup(p: PickupEnt, pl: PlayerState): void {
    this.remove(p.id, pl.id);
    weaponStats.recordPickup(this.room.mode, p.kind, 'banked');
    if (p.kind === 'gem' || p.kind === 'tag') {
      logger.debug('Pickup banked', { room: this.room.name, kind: p.kind, by: pl.id });
    }
    this.onCollect?.(pl.id, p.kind, p.val);
  }

  /** Swept-segment grab scan for one pickup - extracted from tick: the
   *  per-pair reach/lock/near-miss gauntlet, ending in remove+bank on contact. */
  private scanGrabSegs(p: PickupEnt, segs: GrabSeg[], grabNowS: number): void {
    for (const s of segs) {
      const { pl } = s;
      if (p.lockUntil && pl.team === p.lockTeam && grabNowS < p.lockUntil) {continue;}
      // Score pickups (gems/tags/tokens) only exist in team modes;
      // powerups are grab-able by anyone alive in any mode.
      if ((p.kind === 'gem' || p.kind === 'tag' || p.kind === 'token') && !pl.team) {continue;}
      const reach = (p.kind === 'token' ? TOKEN_R : PICKUP_R) * s.radMul;
      // Bounding-sphere skip: the grab disc can't touch a segment whose
      // midpoint is past reach + half-seg + the ±6y gate's slack.
      const mdx = s.mx - p.pos.x, mdy = s.my - p.pos.y, mdz = s.mz - p.pos.z;
      const bound = reach + s.half + 6;
      if (mdx * mdx + mdy * mdy + mdz * mdz > bound * bound) {continue;}
      // Swept grab: closest point on this tick's path segment - a
      // point check lets a full-speed ski skip the ring entirely.
      let t = 0;
      if (s.len2 > 0) {
        t = Math.min(1, Math.max(0,
          ((p.pos.x - s.ax) * s.abx + (p.pos.y - s.ay) * s.aby + (p.pos.z - s.az) * s.abz) / s.len2));
      }
      const cx = s.ax + s.abx * t, cy = s.ay + s.aby * t, cz = s.az + s.abz * t;
      // Planar grab - a jump shouldn't put a nugget out of reach,
      // but a jetpack flyover isn't a pickup.
      const yGap = Math.abs(cy - p.pos.y);
      const dxp = cx - p.pos.x, dzp = cz - p.pos.z;
      const planar2 = dxp * dxp + dzp * dzp;
      // Near-miss probe: a human within 2x reach who does NOT collect is
      // the "gizmos I can't pick up" report - count the cause and log
      // the geometry sparsely, or the failure is invisible server-side
      // (client-visual vs server-truth divergence reads exactly like
      // this: the sweep never fires because the truth sits elsewhere).
      this.nearMissProbe(p, pl, planar2, reach, yGap, grabNowS);
      if (yGap > 6) {continue;}
      if (planar2 > reach * reach) {continue;}
      this.bankPickup(p, pl);
      break;
    }
  }

  /** Per-tick swept-segment table - each player's path + reach factor is
   *  pickup-independent; the scan was recomputing both once per
   *  (pickup x player) pair. Built only on grab ticks (10Hz). */
  private buildGrabSegs(players: Map<string, PlayerState>): GrabSeg[] {
    const segs: GrabSeg[] = [];
    for (const pl of players.values()) {
      if (pl.isDead) {continue;}
      const a = this.prevPos.get(pl.id) ?? pl.position;
      const b = pl.position;
      const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
      const half = Math.hypot(abx, aby, abz) / 2;
      segs.push({ pl, ax: a.x, ay: a.y, az: a.z, abx, aby, abz,
        len2: abx * abx + aby * aby + abz * abz,
        mx: a.x + abx / 2, my: a.y + aby / 2, mz: a.z + abz / 2,
        half, radMul: perkMods(pl.perk).pickupRadius });
    }
    return segs;
  }

  tick(dt: number): void {
    if (this.pickups.size === 0) {
      // Stale sweep anchors would span idle time - a fresh nugget must
      // start each segment from the current frame, not an hour-old spot.
      if (this.prevPos.size > 0) {this.prevPos.clear();}
      return;
    }
    const players = this.room.players.getAllPlayers(); // live map - re-iterated, no roster copy per tick
    // 10Hz grab pass: prevPos snapshots only on grab ticks, so the swept
    // segment still covers the full elapsed window - the skipped tick
    // costs ≤50ms on the pickup edge, not a missed grab. Halves the
    // pickups×players pair cost (a cpuprofile line under nugget load).
    const grabNow = (this.room.tickSeq & 1) === 0;
    // Per-tick swept-segment table - each player's path + reach factor is
    // pickup-independent; the inner loop was recomputing both once per
    // (pickup × player) pair.
    const segs: GrabSeg[] = grabNow ? this.buildGrabSegs(players) : [];
    const grabNowS = grabNow ? simNow() / 1000 : 0;
    for (const p of this.pickups.values()) {
      // Headhunt tokens ARE the score - decaying them starves the win
      // condition. Loot (gems/powerups) keeps the 60s decay.
      if (p.kind !== 'token') {p.ttl -= dt;}
      this.stepTumble(p, dt);
      if (p.ttl <= 0) {
        this.remove(p.id, null);
        weaponStats.recordPickup(this.room.mode, p.kind, 'decayed');
        continue;
      }
      if (p.armT > 0) { p.armT -= dt; continue; } // still flying - no grabs
      if (!grabNow) {continue;}
      this.scanGrabSegs(p, segs, grabNowS);
    }
    // Snapshot AFTER the touch pass - next grab tick's segment starts
    // where this one ended (same ordering RoomFlags uses for its sweep).
    // Reuse the stored Vec3 (it must be a snapshot, not an alias - the
    // live position mutates next tick): field writes kill N allocs/tick.
    if (!grabNow) {return;}
    for (const pl of players.values()) {
      const prev = this.prevPos.get(pl.id);
      if (prev) { prev.x = pl.position.x; prev.y = pl.position.y; prev.z = pl.position.z; }
      else {this.prevPos.set(pl.id, Object.assign({}, pl.position));}
    }
    for (const id of this.prevPos.keys()) {
      if (!this.room.players.getPlayer(id)) {this.prevPos.delete(id);}
    }
  }
}