// Entity-kind wire declarations for the one-world-model backbone.
// This module is data only: every kind names its fields, channels, verbs,
// and payload shapes here, while worldModel.ts derives emission, patch,
// validation, hash, and diff behavior from those declarations.
import type { SyncChannel } from './stateHash.ts';

export interface KindFieldDecl {
  /** Field name on the sim's entity record (server) and the client replica. */
  name: string;
  /** Wire type - lets inbound checks verify SHAPE, not just presence: a
   *  string where a vec3 belongs poisons a replica as silently as a
   *  missing field. 'vec3' = {x,y,z} finite numbers; 'rot' = {yaw,pitch}; 'arr' = any array; 'obj' = any non-null object. */
  wire: 'num' | 'str' | 'bool' | 'vec3' | 'rot' | 'arr' | 'obj';
  channel: SyncChannel;
  /** Value emitted when the field is absent - the wire's sentinel for
   *  'not set' (deploy teams diff '' server-side, never null). */
  absent?: unknown;
}

export interface WorldKindDecl {
  /** Wire verb prefix: ball => ballSpawn / ballSegment / ballDie. */
  kind: string;
  verbs: { spawn?: string; update?: string; gone?: string; roster?: string };
  /** Lifecycle/mirrored fields a replica MUST agree on - hashed + diffed. */
  fields: KindFieldDecl[];
  /** Spawn payload shape - the full field list a spawn message carries,
   *  in wire order. Declared so the emit can't add a field the client's
   *  spawn handler doesn't consume. */
  spawnFields?: KindFieldDecl[];
  /** Gone payload shape - fields past the id a destroy message carries. */
  goneFields?: KindFieldDecl[];
  /** Update payload shape - fields past the id an update message carries
   *  (only for kinds whose update rides a JSON verb; binary updaters like
   *  ballSegment encode their own frame). */
  updateFields?: KindFieldDecl[];
  /** Roster row shape - the field list a join-time roster row carries.
   *  Spawn ⊄ roster: the roster adds live sim state (enraged, sim state)
   *  the spawn already derived. */
  rosterFields?: KindFieldDecl[];
  /** One-off lifecycle notifies that aren't spawn/update/gone - keyed by
   *  wire type (deployDown, deployUp). Same declared-shape contract:
   *  the emit and the inbound check both read this list. */
  events?: Record<string, KindFieldDecl[]>;
  /** Message-level fields of the roster envelope itself (gameState's
   *  room/mode/scores/map/... - the roster sweep covers ROWS, this
   *  covers the container's own payload). */
  envelope?: KindFieldDecl[];
  /** Message-level fields of the UPDATE envelope (tickUpdate's
   *  ackSeq/inputAck/tickSeq/count wrap the per-player rows). */
  updateEnvelope?: KindFieldDecl[];
}

export const WORLD_MODEL: Record<string, WorldKindDecl> = {
  ball: {
    kind: 'ball',
    verbs: { spawn: 'ballSpawn', update: 'ballSegment', gone: 'ballDie', roster: 'ballRoster' },
    fields: [
      { name: 'variant', wire: 'num', channel: 'edge' },
      { name: 'enraged', wire: 'bool', channel: 'edge' },
      { name: 'targetId', wire: 'str', channel: 'edge' },
    ],
    spawnFields: [
      { name: 'variant', wire: 'num', channel: 'edge' },
      { name: 'colorIdx', wire: 'num', channel: 'edge' },
      { name: 'position', wire: 'vec3', channel: 'sim' },
      { name: 'velocity', wire: 'vec3', channel: 'sim' },
      { name: 'targetId', wire: 'str', channel: 'edge' },
      { name: 'tp', wire: 'vec3', channel: 'edge' },
      { name: 't', wire: 'num', channel: 'sim' },
    ],
    goneFields: [
      { name: 'position', wire: 'vec3', channel: 'sim' },
      { name: 'by', wire: 'str', channel: 'edge' },
    ],
    // ballSegment rides a packed binary frame (wire.ts), not JSON - the
    // list still declares the shape once so the conformance test pins it.
    updateFields: [
      { name: 'kind', wire: 'str', channel: 'edge' },
      { name: 'position', wire: 'vec3', channel: 'sim' },
      { name: 'velocity', wire: 'vec3', channel: 'sim' },
      { name: 'enraged', wire: 'bool', channel: 'edge' },
      { name: 'targetId', wire: 'str', channel: 'edge' },
      { name: 'tp', wire: 'vec3', channel: 'edge' },
      { name: 'et', wire: 'num', channel: 'edge' },
      { name: 'slowT', wire: 'num', channel: 'edge' },
      { name: 'damp', wire: 'num', channel: 'edge' },
      { name: 't', wire: 'num', channel: 'sim' },
    ],
    rosterFields: [
      { name: 'variant', wire: 'num', channel: 'edge' },
      { name: 'colorIdx', wire: 'num', channel: 'edge' },
      { name: 'position', wire: 'vec3', channel: 'sim' },
      { name: 'velocity', wire: 'vec3', channel: 'sim' },
      { name: 'enraged', wire: 'bool', channel: 'edge' },
      { name: 'targetId', wire: 'str', channel: 'edge' },
      { name: 'tp', wire: 'vec3', channel: 'edge' },
      // Segments carry these - a mid-flight joiner replays zeroed
      // timers without them (enrage pull + stall-breaker timing diverge
      // until the next segment lands).
      { name: 'et', wire: 'num', channel: 'edge' },
      { name: 'slowT', wire: 'num', channel: 'edge' },
      { name: 'damp', wire: 'num', channel: 'edge' },
      { name: 't', wire: 'num', channel: 'sim' },
    ],
  },
  creature: {
    kind: 'creature',
    verbs: { spawn: 'crawlSpawn', update: 'crawlEvt', gone: 'crawlDie', roster: 'crawlRoster' },
    fields: [
      { name: 'species', wire: 'str', channel: 'edge' },
      { name: 'state', wire: 'str', channel: 'edge' },
      { name: 'uber', wire: 'bool', channel: 'edge' },
      { name: 'targetId', wire: 'str', channel: 'edge' },
    ],
    spawnFields: [
      { name: 'position', wire: 'vec3', channel: 'sim' },
      { name: 'seed', wire: 'num', channel: 'edge' },
      { name: 'uber', wire: 'bool', channel: 'edge' },
      { name: 'species', wire: 'str', channel: 'edge' },
      { name: 'targetId', wire: 'str', channel: 'edge' },
      { name: 'tp', wire: 'vec3', channel: 'edge' },
      { name: 't', wire: 'num', channel: 'sim' },
    ],
    goneFields: [
      { name: 'position', wire: 'vec3', channel: 'sim' },
      { name: 'by', wire: 'str', channel: 'edge' },
    ],
    updateFields: [
      { name: 'kind', wire: 'str', channel: 'edge' },
      { name: 'sk', wire: 'num', channel: 'edge' },
      { name: 'position', wire: 'vec3', channel: 'sim' },
      { name: 'velocity', wire: 'vec3', channel: 'sim' },
      { name: 'targetId', wire: 'str', channel: 'edge' },
      { name: 'tp', wire: 'vec3', channel: 'edge' },
      { name: 't', wire: 'num', channel: 'sim' },
      // Live LCG state on every edge - a lost edge that consumed a crand
      // draw offsets the replica's whole stream permanently otherwise
      // (join-time roster is the only other seed carrier).
      { name: 'seed', wire: 'num', channel: 'edge' },
    ],
    rosterFields: [
      { name: 'position', wire: 'vec3', channel: 'sim' },
      { name: 'velocity', wire: 'vec3', channel: 'sim' },
      { name: 'uber', wire: 'bool', channel: 'edge' },
      { name: 'seed', wire: 'num', channel: 'edge' },
      { name: 'species', wire: 'str', channel: 'edge' },
      { name: 'state', wire: 'str', channel: 'edge' },
      { name: 'targetId', wire: 'str', channel: 'edge' },
      { name: 'tp', wire: 'vec3', channel: 'edge' },
      { name: 't', wire: 'num', channel: 'sim' },
      // Flyer orbit steering state - never rides edges, so without the
      // roster carrying it a stun/missed-edge offsets the replica's orbit
      // phase forever (up to 2*ORBIT_R standing divergence).
      { name: 'ph', wire: 'num', channel: 'edge' },
      { name: 'od', wire: 'num', channel: 'edge' },
    ],
  },
  deploy: {
    kind: 'deploy',
    verbs: { spawn: 'deploySpawn', update: 'deployHp', gone: 'deployGone' },
    fields: [
      { name: 'kind', wire: 'str', channel: 'edge' },
      { name: 'owner', wire: 'str', channel: 'edge' },
      { name: 'team', wire: 'str', channel: 'edge', absent: '' },
    ],
    spawnFields: [
      { name: 'owner', wire: 'str', channel: 'edge' },
      { name: 'kind', wire: 'str', channel: 'edge' },
      { name: 'pos', wire: 'vec3', channel: 'sim' },
      { name: 'team', wire: 'str', channel: 'edge' },
    ],
    updateFields: [
      { name: 'hp', wire: 'num', channel: 'echo' },
      { name: 'armor', wire: 'num', channel: 'echo' },
      { name: 'src', wire: 'str', channel: 'echo' },
    ],
    // cause names WHY the item left: 'destroyed' (damage/detonation) and
    // 'recycled' (per-owner cap swap) both crumble into debris client-
    // side; silent removals (ttl, owner cleanup, round reset) carry
    // nothing and vanish.
    goneFields: [
      { name: 'cause', wire: 'str', channel: 'edge', absent: '' },
    ],
    // deployDown/deployUp are lifecycle notifies - a wreck flips DOWN
    // and back UP without leaving the roster.
    events: {
      deployDown: [
        { name: 'kind', wire: 'str', channel: 'edge' },
        { name: 'team', wire: 'str', channel: 'edge', absent: null },
        { name: 'respawnS', wire: 'num', channel: 'edge' },
      ],
      deployUp: [],
      // Deployable FX/outcome notifies - visual triggers; damage itself
      // always arrives through the player outcome events.
      turretShot: [
        { name: 'owner', wire: 'str', channel: 'edge' },
        { name: 'targetId', wire: 'str', channel: 'edge' },
      ],
      sentryShot: [
        { name: 'owner', wire: 'str', channel: 'edge' },
        { name: 'x', wire: 'num', channel: 'sim' },
        { name: 'y', wire: 'num', channel: 'sim' },
        { name: 'z', wire: 'num', channel: 'sim' },
      ],
      // Mortar turret: the launch VELOCITY rides the wire - clients spawn
      // a replica mortar shell on the exact arc the server solved; the
      // blast itself arrives via the scheduled bolt (mineBlast funnel).
      mortarShot: [
        { name: 'owner', wire: 'str', channel: 'edge' },
        { name: 'vx', wire: 'num', channel: 'sim' },
        { name: 'vy', wire: 'num', channel: 'sim' },
        { name: 'vz', wire: 'num', channel: 'sim' },
      ],
      mineBoom: [
        { name: 'owner', wire: 'str', channel: 'edge' },
        { name: 'pos', wire: 'vec3', channel: 'sim' },
      ],
      // Medkit dock charge consumed - pid names the healed body (pickup
      // flash + gulp sfx), left is the server's charges-remaining truth
      // so the orb replica never drifts from the dispenser's economy.
      medkitUse: [
        { name: 'pos', wire: 'vec3', channel: 'sim' },
        { name: 'pid', wire: 'str', channel: 'edge' },
        { name: 'left', wire: 'num', channel: 'edge' },
      ],
      // Jump pad discharge - the whoosh/dust burst rides the launch
      // direction so the blast reads along the body's actual arc.
      padBoing: [
        { name: 'pos', wire: 'vec3', channel: 'sim' },
        { name: 'nx', wire: 'num', channel: 'sim' },
        { name: 'ny', wire: 'num', channel: 'sim' },
        { name: 'nz', wire: 'num', channel: 'sim' },
        { name: 'pid', wire: 'str', channel: 'edge' },
        { name: 'dvx', wire: 'num', channel: 'sim' },
        { name: 'dvy', wire: 'num', channel: 'sim' },
        { name: 'dvz', wire: 'num', channel: 'sim' },
      ],
      // Loiter munition commits to a dive - the launch velocity rides the
      // wire so clients fly the replica on the identical line; the blast
      // itself arrives through the mineBoom funnel when the dive lands.
      loiterDive: [
        { name: 'pos', wire: 'vec3', channel: 'sim' },
        { name: 'vx', wire: 'num', channel: 'sim' },
        { name: 'vy', wire: 'num', channel: 'sim' },
        { name: 'vz', wire: 'num', channel: 'sim' },
      ],
      // Hopper hops: launch state rides the wire - clients integrate the
      // identical ballistic arc (same heightfield + gravity both sides);
      // hopperLand heals drift with the server's truth.
      hopperHop: [
        { name: 'owner', wire: 'str', channel: 'edge' },
        { name: 'pos', wire: 'vec3', channel: 'sim' },
        { name: 'vel', wire: 'vec3', channel: 'sim' },
      ],
      hopperLand: [
        { name: 'owner', wire: 'str', channel: 'edge' },
        { name: 'pos', wire: 'vec3', channel: 'sim' },
      ],
      // Hopper bolt: same replica pattern as mortarShot - the solved
      // velocity rides the wire, damage arrives server-side.
      hopperShot: [
        { name: 'owner', wire: 'str', channel: 'edge' },
        { name: 'vx', wire: 'num', channel: 'sim' },
        { name: 'vy', wire: 'num', channel: 'sim' },
        { name: 'vz', wire: 'num', channel: 'sim' },
      ],
      sensorPing: [
        { name: 'team', wire: 'str', channel: 'edge', absent: null },
        { name: 'targets', wire: 'arr', channel: 'edge' },
      ],
      // Inventory station channel: invUse opens it (pid + pin pos + the
      // freeze duration - the local client roots itself for the window,
      // remotes paint the channel), invBreak cancels early (blast
      // knockback, death, the victim leaving the pin), invDone is the
      // completed refit carrying the server's applied class/perks so the
      // local client wears exactly what the authority installed.
      invUse: [
        { name: 'pid', wire: 'str', channel: 'edge' },
        { name: 'pos', wire: 'vec3', channel: 'sim' },
        { name: 'durS', wire: 'num', channel: 'sim' },
      ],
      invBreak: [
        { name: 'pid', wire: 'str', channel: 'edge' },
      ],
      invDone: [
        { name: 'pid', wire: 'str', channel: 'edge' },
        { name: 'cls', wire: 'str', channel: 'edge' },
        { name: 'perk', wire: 'str', channel: 'edge' },
        { name: 'perk2', wire: 'str', channel: 'edge' },
      ],
    },
    // gameState deployables[] row - hp/armor/team ride optional on the
    // snapshot row; spawn edges always carry the full set.
    rosterFields: [
      { name: 'owner', wire: 'str', channel: 'edge' },
      { name: 'kind', wire: 'str', channel: 'edge' },
      { name: 'pos', wire: 'vec3', channel: 'sim' },
      { name: 'hp', wire: 'num', channel: 'echo', absent: null },
      { name: 'armor', wire: 'num', channel: 'echo', absent: null },
      { name: 'team', wire: 'str', channel: 'edge', absent: null },
    ],
  },
  flag: {
    kind: 'flag',
    // flagUpdate IS the whole lifecycle - state/carrier/pos ride the
    // roster feed, so there are no spawn/gone edge verbs to declare.
    verbs: { update: 'flagUpdate' },
    fields: [
      { name: 'state', wire: 'str', channel: 'edge' },
      { name: 'carrier', wire: 'str', channel: 'edge' },
    ],
    rosterFields: [
      // The flag's row key is its team - rosterRow writes it under the
      // idField ('team'), so it does not repeat here.
      { name: 'pos', wire: 'vec3', channel: 'sim' },
      { name: 'home', wire: 'vec3', channel: 'edge' },
      { name: 'state', wire: 'str', channel: 'edge' },
      { name: 'carrier', wire: 'str', channel: 'edge' },
    ],
  },
  node: {
    kind: 'node',
    // nodeUpdate is the whole lattice lifecycle - ownership/build/hp all
    // ride the one roster feed (same pattern as flag). The hashed field
    // list holds edge-channel truth only: hp/build drift on the roster,
    // hashing them would be the phantom-desync class FIELD_CHANNELS bans.
    verbs: { update: 'nodeUpdate' },
    fields: [
      { name: 'owner', wire: 'str', channel: 'edge' },
    ],
    rosterFields: [
      // The row key is the node id - rosterRow writes it under 'id'.
      { name: 'gx', wire: 'num', channel: 'edge' },
      { name: 'gz', wire: 'num', channel: 'edge' },
      { name: 'pos', wire: 'vec3', channel: 'edge' },
      { name: 'owner', wire: 'str', channel: 'edge' },
      { name: 'hp', wire: 'num', channel: 'sim' },
      { name: 'maxHp', wire: 'num', channel: 'edge' },
      { name: 'build', wire: 'num', channel: 'sim' },
      { name: 'buildBy', wire: 'str', channel: 'edge' },
      { name: 'core', wire: 'bool', channel: 'edge' },
    ],
  },
  pickup: {
    kind: 'pickup',
    // Blast knocks rebroadcast pickupSpawn (the edge re-seats clients to
    // the new truth spot) - there is no distinct update verb.
    verbs: { spawn: 'pickupSpawn', gone: 'pickupGone' },
    fields: [
      { name: 'kind', wire: 'str', channel: 'edge' },
      // Rest-spot truth rides the hash: pickups are statics reseated by
      // spawn edges, so a missed knock reseat leaves the replica at the
      // wrong spot FOREVER (the unpickable-zombie-coin class) and only a
      // hashed pos can surface it. Both ends null it while the tumble is
      // in flight - two latency-offset sims can never agree mid-tumble,
      // and the settle edge reseats within the lane's transience grace.
      { name: 'pos', wire: 'vec3', channel: 'edge', absent: null },
    ],
    spawnFields: [
      { name: 'pos', wire: 'vec3', channel: 'sim' },
      { name: 'vel', wire: 'vec3', channel: 'sim', absent: null },
      { name: 'kind', wire: 'str', channel: 'edge' },
      // Token denomination (1/3/9/27); 1 for every other kind.
      { name: 'val', wire: 'num', channel: 'edge', absent: 1 },
    ],
    goneFields: [
      { name: 'by', wire: 'str', channel: 'edge' },
    ],
    // gameState pickups[] row - `kind` rides optional on the snapshot.
    rosterFields: [
      { name: 'pos', wire: 'vec3', channel: 'sim' },
      { name: 'vel', wire: 'vec3', channel: 'sim', absent: null },
      { name: 'kind', wire: 'str', channel: 'edge', absent: null },
      { name: 'val', wire: 'num', channel: 'edge', absent: 1 },
    ],
  },
  projectile: {
    kind: 'projectile',
    // Shells: spawn edge + deterministic replay + destroy, plus bounce
    // keyframes (projectileBounced rides the binary lane, not this verbs
    // table - it is a fixed-layout binary frame, not a declared-field verb).
    verbs: { spawn: 'projectileCreated', gone: 'projectileDestroyed' },
    fields: [
      { name: 'weaponType', wire: 'num', channel: 'edge' },
      { name: 'ownerId', wire: 'str', channel: 'edge' },
    ],
    spawnFields: [
      { name: 'projectileId', wire: 'str', channel: 'edge' },
      { name: 'ownerId', wire: 'str', channel: 'edge' },
      { name: 'position', wire: 'vec3', channel: 'sim' },
      { name: 'velocity', wire: 'vec3', channel: 'sim' },
      { name: 'weaponType', wire: 'num', channel: 'edge' },
      // shotId/pellet echo back the client's intent nonce - bot-spawned
      // shells have none, so omission is legal.
      { name: 'shotId', wire: 'str', channel: 'echo', absent: null },
      { name: 'pellet', wire: 'num', channel: 'echo', absent: null },
      // The server shell's age AT SPAWN ECHO - nonzero when the intent
      // back-dated (lagS) or the echo rode a queue. Remote replicas
      // advance by this exactly (arrival-lag guesses mis-age the arc);
      // srvAge >= ttl means the shell died before it was seen - skip.
      { name: 'age', wire: 'num', channel: 'echo', absent: null },
      // Server wall-ms at broadcast - the client keeps a clock-offset
      // estimate (serverNowMs), so replica age = age + (serverNow - t)
      // is exact: intent lag + echo transit both measured, nothing
      // estimated. The age>sa traj-epoch class collapses to wire truth.
      { name: 't', wire: 'num', channel: 'echo', absent: null },
      // Spawn-time modifier the replica must render (PROJVAR_*).
      { name: 'variant', wire: 'num', channel: 'edge', absent: null },
    ],
    // The contact point: replicas explode where the AUTHORITY detonated
    // the shell, not wherever their replay drifted to - a stamped blast
    // only dedupes its knockback echo when the centers match.
    goneFields: [
      { name: 'position', wire: 'vec3', channel: 'edge', absent: null },
      // Echo of the client's intent nonce - the parity ledger keys the
      // shell's fate by it (srvAt verdict). Absent on bot shells.
      { name: 'shotId', wire: 'str', channel: 'echo', absent: null },
      // The server shell's age at detonation - a still-flying replica is
      // `arrivalAge - srvAge` ahead of the fate, so trajDiv can compare
      // same-epoch positions instead of subtracting a ping estimate.
      { name: 'age', wire: 'num', channel: 'echo', absent: null },
      { name: 'fizzle', wire: 'bool', channel: 'edge', absent: null }, // chambered refire fade - remove quietly
      // Authority planted a reclaimable corpse (stats.plants) - replicas
      // embed at the contact instead of popping. Never re-derived from
      // position: the wire says so or it didn't happen.
      { name: 'planted', wire: 'bool', channel: 'edge', absent: null },
      // Body contact (player/creature), not terrain - the contact lives
      // in server-truth space ~a render-epoch ahead of the replica's
      // stale capsules, so trajDiv on hits measures target lag, not arc
      // error. Lets the probe split the populations honestly.
      { name: 'hit', wire: 'bool', channel: 'edge', absent: null },
      // Swept contact fraction inside the integration step - victim
      // forensics reconstruct the exact hit epoch instead of tick-end.
      { name: 'contactT', wire: 'num', channel: 'edge', absent: null },
      // Absolute ms before the terminal batch end - measured tick dt and
      // birth fast-forward make the fraction insufficient for epoch proof.
      { name: 'contactBackMs', wire: 'num', channel: 'edge', absent: null },
    ],
    // Belt-sticky combo: `projectileId` is the RIDER glued dead-center
    // onto `host` - replicas parent to the host's path the same tick.
    events: {
      projRide: [
        { name: 'host', wire: 'str', channel: 'edge' },
      ],
      // Glue edge: a contact-frozen bomb riding a victim diverges without
      // bound while the wire stays silent (the victim moves, the replica
      // doesn't) - playerId+off reseat the replica onto the same ride.
      projStick: [
        { name: 'playerId', wire: 'str', channel: 'edge', absent: null },
        { name: 'off', wire: 'vec3', channel: 'edge', absent: null },
        { name: 'position', wire: 'vec3', channel: 'edge', absent: null },
      ],
    },
  },
  // The player lane: join announce / leave / gameState roster rows / the
  // per-tick record. Players are the only client-owned kind - the server
  // relays their claimed state rather than simming it, so their verbs
  // carry claimed values instead of sim-derived ones.
  player: {
    kind: 'player',
    verbs: { spawn: 'playerJoined', update: 'tickUpdate', gone: 'playerLeft', roster: 'gameState' },
    fields: [
      { name: 'internalId', wire: 'str', channel: 'edge' },
      { name: 'health', wire: 'num', channel: 'echo' },
      { name: 'isDead', wire: 'bool', channel: 'edge' },
      { name: 'team', wire: 'str', channel: 'edge', absent: null },
    ],
    // playerJoined announce - id rides the 'playerId' key, not 'id'.
    spawnFields: [
      { name: 'name', wire: 'str', channel: 'edge', absent: null },
      { name: 'internalId', wire: 'str', channel: 'edge' },
      { name: 'position', wire: 'vec3', channel: 'sim' },
      { name: 'rotation', wire: 'rot', channel: 'sim' },
      { name: 'team', wire: 'str', channel: 'edge', absent: null },
      { name: 'transport', wire: 'str', channel: 'edge', absent: null },
      { name: 'armorClass', wire: 'str', channel: 'edge' },
      { name: 'weapon', wire: 'num', channel: 'edge', absent: null },
      { name: 'stale', wire: 'bool', channel: 'edge', absent: null }, // declared staleness - ghost, never hide
      { name: 'health', wire: 'num', channel: 'sim' },
      { name: 'isDead', wire: 'bool', channel: 'edge' },
      // Room tick-ms at emission - lets delayed lifecycle copies order
      // themselves against a point-in-time hash.
      { name: 'serverMs', wire: 'num', channel: 'edge', absent: null },
    ],
    goneFields: [
      { name: 'serverMs', wire: 'num', channel: 'edge', absent: null },
    ],
    // Player outcome events - server-declared results. Optional wire
    // fields carry `absent` so omission stays legal.
    events: {
      playerHit: [
        { name: 'shooterId', wire: 'str', channel: 'edge' },
        { name: 'damage', wire: 'num', channel: 'sim' },
        { name: 'health', wire: 'num', channel: 'sim' },
        { name: 'armor', wire: 'num', channel: 'sim', absent: null },
        { name: 'seq', wire: 'num', channel: 'echo', absent: null },
        { name: 'shotId', wire: 'str', channel: 'echo', absent: null },
        // Ghost delta (m): how far the rewind ghost the hit credited on
        // sat off the victim's live truth - only sent when >1.5m so the
        // shooter sees the cheap-hit discrepancy live.
        { name: 'gd', wire: 'num', channel: 'echo', absent: null },
        // Payment lane (body/wake/splash/topup) - hit-forensics rows
        // classify direct-contact truth separately from legitimate splash.
        { name: 'lane', wire: 'str', channel: 'echo', absent: null },
        { name: 'weapon', wire: 'num', channel: 'edge', absent: null },
        // Final blast radius after perks/scaling - proof truth, not a
        // client-side guess from the base weapon row.
        { name: 'br', wire: 'num', channel: 'echo', absent: null },
        { name: 'serverMs', wire: 'num', channel: 'edge', absent: null },
      ],
      playerKill: [
        { name: 'shooterId', wire: 'str', channel: 'edge' },
        { name: 'weapon', wire: 'num', channel: 'edge', absent: null },
        { name: 'streak', wire: 'num', channel: 'edge', absent: null },
        { name: 'air', wire: 'num', channel: 'echo', absent: null },
        // Lifesteal perk paid out on this frag - drives the red implode
        // VFX on the killer; declared so the effect never plays for a
        // melee kill that didn't heal.
        { name: 'steal', wire: 'bool', channel: 'edge', absent: null },
        // Killing blow connected direct (not splash) - gates the booth's
        // precision-kill callout so blast luck never earns it.
        { name: 'direct', wire: 'bool', channel: 'edge', absent: null },
        // Adjudicated death position (server truth at the kill) - lets
        // clients pair rendered corpse ↔ wire loot exactly instead of a
        // proximity guess, so a dogpile can't fling the wrong body's loot.
        { name: 'at', wire: 'vec3', channel: 'edge', absent: null },
        { name: 'serverMs', wire: 'num', channel: 'edge', absent: null },
      ],
      teamUpdate: [{ name: 'team', wire: 'str', channel: 'edge' }],
      // Headhunt: carrier's new held-token total after a grab/drop.
      playerHeld: [{ name: 'n', wire: 'num', channel: 'edge' }],
      // Mid-life weapon swap - remotes redraw the hand prop pre-shot.
      weaponUpdate: [{ name: 'weapon', wire: 'num', channel: 'edge' }],
      playerStale: [{ name: 'stale', wire: 'bool', channel: 'edge' }],
      knockback: [
        { name: 'position', wire: 'vec3', channel: 'sim' },
        { name: 'force', wire: 'num', channel: 'sim' },
        { name: 'pull', wire: 'bool', channel: 'edge', absent: null },
        { name: 'yank', wire: 'bool', channel: 'edge', absent: null },
        { name: 'serverMs', wire: 'num', channel: 'edge', absent: null },
      ],
      playerRespawn: [
        { name: 'internalId', wire: 'str', channel: 'edge' },
        { name: 'position', wire: 'vec3', channel: 'sim' },
        { name: 'rotation', wire: 'rot', channel: 'sim' },
        { name: 'armorClass', wire: 'str', channel: 'edge', absent: null },
        { name: 'health', wire: 'num', channel: 'edge', absent: 100 },
      ],
      teleport: [
        { name: 'position', wire: 'vec3', channel: 'sim' },
        { name: 'velocity', wire: 'vec3', channel: 'sim' },
      ],
      // Server-measured hard landing - remote slam dressing for
      // observers (the owner's local sim already played theirs).
      landed: [
        { name: 'playerId', wire: 'str', channel: 'edge' },
        { name: 'pos', wire: 'vec3', channel: 'sim' },
        { name: 'impact', wire: 'num', channel: 'sim' },
      ],
    },
    // tickUpdate record - id rides 'playerId'; the binary tick frame
    // packs the same fields.
    updateFields: [
      { name: 'position', wire: 'vec3', channel: 'sim' },
      { name: 'rotation', wire: 'rot', channel: 'sim' },
      { name: 'velocity', wire: 'vec3', channel: 'sim' },
      { name: 'health', wire: 'num', channel: 'sim' },
      { name: 'armor', wire: 'num', channel: 'sim', absent: null },
      { name: 'isDead', wire: 'bool', channel: 'edge' },
      // Wire-optional below - the binary frame and old JSON senders omit
      // them when unset; `absent` marks omission as legal, not drift.
      { name: 'ping', wire: 'num', channel: 'sim', absent: null },
      // Directional input replication: the dead-reckoner powers bodies
      //  through gaps along held keys instead of bleeding every runner
      //  to a false stop. Own v4 mask group - emits only on input edges.
      { name: 'moveF', wire: 'num', channel: 'sim', absent: null },
      { name: 'moveR', wire: 'num', channel: 'sim', absent: null },
      { name: 'moveJump', wire: 'num', channel: 'sim', absent: null },
      { name: 'moveSprint', wire: 'num', channel: 'sim', absent: null },
      { name: 'ski', wire: 'num', channel: 'sim', absent: null },
      { name: 'jet', wire: 'num', channel: 'sim', absent: null },
      { name: 'status', wire: 'num', channel: 'edge', absent: null },
      { name: 'sheep', wire: 'num', channel: 'sim', absent: null },
    ],
    // The tickUpdate envelope - ack/watermark keys wrap the row list.
    // Only `updates` is unconditional; the ack trio rides optional.
    updateEnvelope: [
      { name: 'updates', wire: 'arr', channel: 'edge' },
      { name: 'ackSeq', wire: 'num', channel: 'edge', absent: null },
      { name: 'inputAck', wire: 'num', channel: 'edge', absent: null },
      { name: 'tickSeq', wire: 'num', channel: 'edge', absent: null },
      { name: 'count', wire: 'num', channel: 'edge', absent: null },
    ],
    // The gameState envelope's own fields - every key sendWorldState /
    // handleSpectatorHandshake may write. Most are conditional payloads
    // (scores only in team modes, map only when the room carries one),
    // so all declare `absent` - only the two always-written keys warn.
    envelope: [
      { name: 'players', wire: 'arr', channel: 'edge' },
      { name: 'protocolVersion', wire: 'num', channel: 'edge' },
      { name: 'sessionToken', wire: 'str', channel: 'edge', absent: null },
      { name: 'wireIds', wire: 'obj', channel: 'edge', absent: null },
      { name: 'room', wire: 'str', channel: 'edge', absent: null },
      { name: 'mode', wire: 'str', channel: 'edge', absent: null },
      { name: 'instagib', wire: 'bool', channel: 'edge', absent: null },
      { name: 'gungame', wire: 'bool', channel: 'edge', absent: null },
      { name: 'igun', wire: 'bool', channel: 'edge', absent: null },
      { name: 'mapName', wire: 'str', channel: 'edge', absent: null },
      { name: 'team', wire: 'str', channel: 'edge', absent: null },
      { name: 'localPlayerState', wire: 'obj', channel: 'edge', absent: null },
      { name: 'scores', wire: 'obj', channel: 'edge', absent: null },
      { name: 'ffaScores', wire: 'obj', channel: 'edge', absent: null },
      { name: 'pickups', wire: 'arr', channel: 'edge', absent: null },
      { name: 'flags', wire: 'arr', channel: 'edge', absent: null },
      { name: 'deployables', wire: 'arr', channel: 'edge', absent: null },
      { name: 'matchEndsAt', wire: 'num', channel: 'edge', absent: null },
      { name: 'respawnMs', wire: 'num', channel: 'edge', absent: null },
      { name: 'map', wire: 'obj', channel: 'edge', absent: null },
    ],
    // gameState player row - id rides 'id' here (GameStatePlayer.id),
    // unlike the verbs' playerId.
    rosterFields: [
      { name: 'name', wire: 'str', channel: 'edge', absent: null },
      { name: 'internalId', wire: 'str', channel: 'edge' },
      { name: 'position', wire: 'vec3', channel: 'sim' },
      { name: 'rotation', wire: 'rot', channel: 'sim' },
      { name: 'velocity', wire: 'vec3', channel: 'sim' },
      { name: 'isDead', wire: 'bool', channel: 'edge' },
      { name: 'health', wire: 'num', channel: 'sim' },
      { name: 'status', wire: 'num', channel: 'edge' },
      { name: 'held', wire: 'num', channel: 'edge', absent: null },
      { name: 'team', wire: 'str', channel: 'edge', absent: null },
      { name: 'transport', wire: 'str', channel: 'edge', absent: null },
      { name: 'armorClass', wire: 'str', channel: 'edge' },
      // Server-known current weapon (bot loadout / last simmed spawn) -
      // lets a remote draw a real gun before any shot edge reveals it.
      { name: 'weapon', wire: 'num', channel: 'edge', absent: null },
      // Cumulative tally seed for mid-match joiners - the scoreboard
      // otherwise builds from witnessed kill edges only and reads 0.
      { name: 'kills', wire: 'num', channel: 'edge', absent: null },
      { name: 'deaths', wire: 'num', channel: 'edge', absent: null },
      { name: 'stale', wire: 'bool', channel: 'edge', absent: null },
    ],
  },
};
