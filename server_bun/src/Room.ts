/**
 * Room  -  one match's worth of state: players, sockets, rate limits,
 * message routing, and its own BallSim. GameServer holds a rooms map and
 * dispatches connections to them; today every player lands in "default",
 * but the seam is what turns matchmaking/lobbies/multi-match servers into
 * plumbing instead of surgery.
 *
 * Deliberately owns NO transport specifics beyond the broadcast/send
 * closures it hands to its children  -  a room is just "everyone who shares
 * this match state."
 */
import { PlayerManager } from './PlayerManager.ts';
import { ConnectionManager } from './ConnectionManager.ts';
import { RateLimiter } from './RateLimiter.ts';
import { MessageHandler } from './MessageHandler.ts';
import { BallSim } from './BallSim.ts';
import { CreatureSim } from './CreatureSim.ts';
import { structureColliders } from '../../shared/ballSim.ts';
import { InfluenceMap } from './influenceMap.ts';
import { hmHeight, hmChord, HM_WORLD_SCALE, type Heightfield } from '../../shared/heightfield.ts';
import { beamSweepRay } from './beamSweep.ts';
import type { BeamContact } from './CombatHandler.ts';
import { NOISE_TTL_MS , SERVER_TICK_MS, type V4Last, encodeWidPos, encodeShotEv, WIRE_E_LANDED } from '../../shared/wire.ts';
import { RoomMoveSim } from './RoomMoveSim.ts';
import { type MapSpec, resolveMapSpec } from '../../shared/mapSpec.ts';
import { MODES, pickTeam, makeScores, type ModeId, type ModeSpec, type TeamScores, type TeamId } from '../../shared/teams.ts';
import { ServerBots } from './ServerBots.ts';
import { RoomFlags } from './RoomFlags.ts';
import { FlagPlacer } from './roomFlagPlacer.ts';
import { RoomStructures, dropHullBoxCache, dropHullTriCache, loadHullTris } from './roomStructures.ts';
import { RoomPickups } from './RoomPickups.ts';
import { RoomArena } from './RoomArena.ts';
import { RoomDeployables } from './RoomDeployables.ts';
import { RoomIntel } from './serverIntel.ts';
import { RoomProjectiles } from './RoomProjectiles.ts';
import { RoomGunGame } from './roomGunGame.ts';
import { RoomUnbury } from './roomUnbury.ts';
import { buildRoomInfo } from './roomInfo.ts';
import type { PlayerState, Vec3, ClientMessage,WebSocketData } from './types.ts';
import { CLASS_STATS, classCapsule, classCanFire, type ArmorClass } from '../../shared/botClasses.ts';
import { setInvariantSink } from '../../shared/invariants.ts';
import { logger } from './logger.ts';
import { CONFIG } from './config.ts';
import type { ServerMessage, RoomMods } from '../../shared/protocol.ts';
import type { ResultSigner } from './resultSigner.ts';
import type { ResultToken } from '../../shared/resultToken.ts';
import { WORLD_MODEL, verbPayload, eventPayload } from '../../shared/worldModel.ts';
import { decomposeTokens, POWERUP } from '../../shared/pickups.ts';
import { botRand, tauntRand } from '../../shared/botRand.ts';
import { lcg32, type Lcg } from '../../shared/simRand.ts';
import { MatchClock, type MatchHost } from './roomMatch.ts';
import { EventBus, type RoomEvent } from './roomEvents.ts';
import { MODE_MODULES, type ModeModule } from './modeModules.ts';
import { RoomScore } from './roomScore.ts';
import { ENERGY, MOVEMENT_CONFIG, type BodyCapsule } from '../../shared/movement.ts';
import { BELT_MAX, serverSimmed, isInstagibWeapon, WeaponType } from '../../shared/weapons.ts';
import { igunChassis } from '../../shared/gunGame.ts';
import { chatKindFor, vgsCommandFor, radioAimFor } from '../../shared/botTaunts.ts';
import { perkMods, isPerkId } from '../../shared/perks.ts';
import { healPool } from './healPool.ts';
import { collectServerResult, writeMatchResult } from './matchResults.ts';
import { FORCE_SEND_MS } from './combatBlast.ts';
import type { ServerWebSocket } from 'bun';

import { simNow, simMs } from './simClock.ts';
import { STATUS, SHOOT_REVEAL_S } from '../../shared/status.ts';
import { wallNow, wallMs, type WallMs } from './wallClock.ts';
import type { SessionRegistry } from './sessionRegistry.ts';
import { SimJournal } from './simJournal.ts';
import { RoomDemo } from './roomDemo.ts';
import { RoomHealth } from './roomHealth.ts';

export class Room {
  readonly name: string;
  readonly epoch: number;
  /** Room modifiers - the single truth for every creation-time gate:
   *  unlisted hides the room, noCreatures/noBalls strip ambient sims,
   *  instagib is the railgun kit lock, gungame/igun own the weapon
   *  ladder (+ flat ~200 damage for igun). roomFactory writes the whole
   *  object on mint and on bot-only adoption; consumers read through
   *  mods() so a post-construction flip can never go stale. */
  mods: RoomMods = {};
  // First joiner's mode locks the match  -  later joins inherit it via
  // gameState rather than a per-client URL param.
  readonly mode: string;
  readonly players = new PlayerManager();
  readonly connections = new ConnectionManager();
  readonly rateLimiter = new RateLimiter();
  readonly messages: MessageHandler;
  readonly ballSim: BallSim;
  readonly creatureSim: CreatureSim;
  /** Host-side randomness (loot scatter)  -  tests inject a seeded fn.
   *  Defaults to the injectable botRand stream: construction-time
   *  consumers (bot populate → spawn scatter) run before a harness can
   *  assign `room.rng`, so a plain Math.random default made every room
   *  after the first diverge  -  spawn layout is part of the seed.
   *  Production rooms get a minted private stream instead (ctor `seed`
   *  param) so a recorded match can replay its draw sequence. */
  rng: () => number = (): number => botRand();
  /** Minted room seed + the private stream it drives  -  undefined on
   *  harness rooms (they keep the injectable botRand default). The pair
   *  is the replay/sync-report surface: {rngSeed, state, draws}. */
  rngSeed?: number;
  rngStream?: Lcg;

  /** Grace seats live on the registry session itself (timer included)  -
   *  assigned post-ctor by the factory. `graceInRoom` replaces the old
   *  per-room disconnected map so the countdown can't outlive the
   *  session it belongs to. */
  sessions?: SessionRegistry;
  /** Watching sockets  -  no player record, get broadcasts + ticks. */
  readonly spectators = new Set<string>();
  /** Weapon-attributed kills - soaks read this to separate "the item
   *  earned it" from "the carrier earned it". WeaponType → count. */
  readonly killsByWeapon = new Map<number, number>();
  /** Death cause tally ('w<wt>' player weapon / 'env' / 'self') - the
   *  same kill edge, victim-side, so the ledger reads what kills. */
  readonly deathsByCause = new Map<string, number>();
  /** Room-scoped u16 record ids for v3 tick frames  -  minted lazily on a
   *  player's first record (tickRecords); joiners get the snapshot inside
   *  gameState, everyone else via 'wireIds' deltas broadcast before the
   *  frames that need them. Ids are finite (u16), so a departing player
   *  releases theirs into wireIdRetired  -  after a quiet window the mint
   *  prefers recycled ids over burning toward the 65536 wrap, where
   *  setUint16 would silently alias a live teammate's binding. */
  readonly wireIds = new Map<string, number>();
  /** Reverse of wireIds - drawn-ghost reports (position.aim) carry a
   *  u16 that must resolve back to a seat. Kept in step at the two
   *  write sites (tickRecords mint, depart release). */
  readonly widToId = new Map<number, string>();
  /** Spawn pacing: joiner playerId → seat ids still un-admitted to its
   *  world. gameState ships only admitted seats; the fanout admits a few
   *  per tick via direct playerJoined and gates their records meanwhile  -
   *  an unpaced world sends its biggest tick to the peer least able to
   *  take it (the joiner mid-handshake). */
  readonly admitPending = new Map<string, Set<string>>();
  /** wireId → wall-ms it was released at. */
  readonly wireIdRetired = new Map<number, number>();
  /** wireId → v4 delta-compare basis (last-ENCODED values). Keyed by
   *  wireId, not by pooled-record slot: slot↔player binding shuffles on
   *  every join/leave/suppression, and a slot-carried basis would emit a
   *  mask computed against a different player's values. */
  readonly v4Last = new Map<number, V4Last>();
  nextWireId = 1;
  readonly sessionTokens = new Map<string, string>();
  /** Reconnect shields armed per seat  -  a deliberate flap chains 2.5s
   *  invulnerability windows forever without a cap. */
  readonly reclaimShields = new Map<string, number>();
  readonly lastSentPositions = new Map<string, { x: number; y: number; z: number; vx: number; vy: number; vz: number; yaw: number; pitch: number; hp: number; dead: boolean; ski: number; jet: number; status: number; sheep: number; t: number }>();
  tickSeq = 0;
  /** Per-recipient intro window: pid → seat tickSeq. tickRecords sends
   *  these recipients a per-socket FULL copy of each record (~1s window)
   *  while everyone else stays on deltas  -  join and tickNack recovery
   *  reseed that receiver without doubling the room's egress. Swept by
   *  age in buildRecords. */
  readonly introPlayers = new Map<string, number>();
  /** tickNack recovery pulse: pid → the one fanout tickSeq whose frame
   *  must be a reliable full reseed. Join windows reseed by cadence;
   *  a loss burst needs the next reseed to survive the same loss. */
  readonly tickRecovery = new Map<string, number>();
  /** Stamp a fresh/reclaimed/spectator seat's per-recipient intro window.
   *  Also clears lastSentPositions so every live player emits at least
   *  one record inside the window  -  otherwise a suppressed/idle player
   *  could sit out all 20 ticks and the recipient's first post-window
   *  masked delta would decode against a zero basis. Costs ≤1 extra
   *  record per player per stamp. */
  /** A held-off-spawn seat reported ready  -  materialize the body: the
   *  player record existed since seat() but isDead held it out of every
   *  physical funnel and awaitingReady out of every visible channel.
   *  Dead seats re-arm their respawn timer (onPlayerReconnected armed
   *  one that the awaitingReady guard inside respawnPlayer consumed). */
  releaseReady(playerId: string): void {
    const released = this.players.releaseSpawn(playerId);
    if (released?.dead) {this.messages.combat.ensureRespawn(playerId);}
  }

  markIntro(pid: string): void {
    this.introPlayers.set(pid, this.tickSeq);
    this.lastSentPositions.clear();
  }

  /** Arm the next fanout as one reliable full reseed for this seat. */
  markTickRecovery(pid: string): void {
    this.tickRecovery.set(pid, this.tickSeq + 1);
    this.lastSentPositions.clear();
  }

  /** Rolling health counters for the room heartbeat  -  every subsystem
   *  bumps tagged keys (shot claims, rejects, corrections, desyncs,
   *  implausible damage) and the health meter flushes them to one INFO
   *  line every ~15s so a soak log answers "did anything weird happen"
   *  at a glance instead of needing per-event archaeology. */
  private readonly healthMeter: RoomHealth;
  get health(): Map<string, number> { return this.healthMeter.current; }
  /** Mutual engagement for the fanout cap: victim -> attacker -> expiry
   *  (wall ms). A player who's shooting you must never lose the record
   *  lottery to a distant idle - the cap scorer boosts engaged records
   *  past even the aim-cone. Bumped on every wireHit; lazily pruned. */
  readonly engagedBy = new Map<string, Map<string, number>>();
  private static readonly ENGAGE_MS = 4000;
  noteEngagement(shooterId: string, victimId: string): void {
    if (shooterId === victimId) {return;}
    let m = this.engagedBy.get(victimId);
    if (!m) {m = new Map(); this.engagedBy.set(victimId, m);}
    m.set(shooterId, wallNow() + Room.ENGAGE_MS);
  }
  /** Attackers currently engaged with `victimId` (expired pruned on read).
   *  Hot callers pass one tick timestamp; standalone readers default to a fresh one. */
  engagementOf(victimId: string, now: number = wallNow()): Map<string, number> | undefined {
    const m = this.engagedBy.get(victimId);
    if (!m) {return undefined;}
    for (const [k, t] of m) {if (t < now) {m.delete(k);}}
    if (m.size === 0) {this.engagedBy.delete(victimId); return undefined;}
    return m;
  }
  /** Since-boot totals  -  the rollup window clears per flush, so /metrics
   *  reads this cumulative mirror instead of racing it. */
  get healthTotal(): Map<string, number> { return this.healthMeter.total; }
  /** Domain-event channel  -  combat/chat notifications (kill/hit/fire/
   *  botSpoke/chat) fan out to subscribers wired in the ctor. */
  readonly events = new EventBus();
  healthBump(key: string, n = 1): void {
    this.healthMeter.bump(key, n);
  }

  /** Buried-body failsafe sweep (RoomUnbury): every sim path should pull a
   *  body back to the surface in one tick, but authored spawns, stale
   *  shadows and legacy writes have all leaked players under the field.
   *  Counted in room health  -  if the number stays nonzero there's a
   *  real leak to hunt. */
  /** Leaderboard receipt minter  -  roomFactory wires one per room onto the
   *  event bus; roomMatch mints the signed token at matchEnd. Optional:
   *  unsigned dev rooms still get the record, just no signature. */
  resultSigner: ResultSigner | null = null;
  /** The room's real field landed (attachTerrain)  -  seats picked before
   *  it resolved kept authored anchor y; one unbury sweep lifts them. */
  unburySeats(): void { this.unbury.seats(); }

  spec: MapSpec; // mutable  -  admin hot-reload rewrites it live
  // Server-owned match scoreboard  -  only populated in team modes.
  readonly modeSpec: ModeSpec | null;
  readonly scores: TeamScores = makeScores();
  /** Server-driven filler players, populated from the map spec. */
  readonly bots: ServerBots;
  /** CTF flag authority  -  only when the mode has flags AND the map has bases. */
  flags: RoomFlags | null = null;
  /** Server-side demo capture  -  set when FPS_DEMO names a dir at ctor. */
  demo?: RoomDemo;
  /** The pluggable mode's module (MODE_MODULES registry)  -  owns its sims,
   *  wire feed, bot objective and spawn pools behind one seam. */
  modeModule: ModeModule | null = null;
  // Flag/deploy placement domain  -  standTop surfaces, shelf rescue,
  // deploy floor, home re-snap  -  lives in roomFlagPlacer.ts. The
  // callbacks carry the two room-level effects a re-snap has (structure
  // collider re-attach + skinny mapUpdate push; spawn-anchor re-seat).
  // Declared before the ctor's wireModeFeatures/flags init uses it.
  readonly flagPlacer = new FlagPlacer(this,
    (broadcast): void => { this.structs.attach(); if (broadcast) {this.structs.pushUpdate();} },
    (snapped): void => {
      if (this.modeSpec?.teams && this.modeSpec.flags) {
        this.players.teamBases = { alpha: Object.assign({}, snapped.alpha), bravo: Object.assign({}, snapped.bravo) };
      }
    },
    (rings): void => {
      // Auto-derived stands mint their own spawn rings  -  but only flag
      // modes adopt them (tdm/headhunt spawn off bases they don't play),
      // and authored teamSpawns still win either way.
      if (this.modeSpec?.teams && this.modeSpec.flags && !this.spec.teamSpawns) {
        this.players.teamSpawns = rings;
      }
    });
  /** Effective structure set (authored + dais hulls) and everywhere it
   *  feeds  -  colliders, join echo, skinny mapUpdate diff  -  lives in
   *  roomStructures.ts. Reads live state through this, so declare it
   *  after flagPlacer which the eff list consults. */
  readonly structs = new RoomStructures(this);

  /** Direct carrier check  -  snapshot() clones every flag just to answer
   *  "is id carrying", and per-tick callers (checkStuck, propel gate)
   *  paid it every bot every tick. */
  flagCarriedBy(playerId: string): boolean {
    if (!this.flags) {return false;}
    for (const f of this.flags.flags.values()) {if (f.carrier === playerId) {return true;}}
    return false;
  }
  /** Server-owned ground loot  -  gems/tags score in team modes, powerups
   *  (heal/armor/regen/dd) drop from creature kills in every mode. */
  pickups: RoomPickups | null = null;
  /** Server-owned deployables  -  turrets/mines/stations/drones a `deploy`
   *  claim plants; caps + TTL + teardown live here. */
  readonly gunGame = new RoomGunGame(this);
  readonly unbury = new RoomUnbury(this);
  readonly deployables: RoomDeployables;
  /** Server-truth IFF - per-viewer detection contacts (sensor net +
   *  personal LOS, recon perk memory) feeding the 'intel' wire feed. */
  readonly intel: RoomIntel;
  /** Server-simulated projectiles  -  bot fire spawns real shells here
   *  instead of rolled hitscan (bots-as-legal-players phase 2). */
  readonly projectiles: RoomProjectiles;
  /** Server-side simulations ticked each room tick, in order. A sim
   *  with worldState() also emits its join/resync replay frames (roster
   *  snapshots), so sendWorldState iterates this registry instead of
   *  naming each sim. */
  readonly sims: { name?: string; tick(dt: number): void; worldState?(): ServerMessage[] }[] = [];

  /** Wall ms of the last room tick  -  TickLoop turns the gap into the dt
   *  every sim sees, so interval lag can't drift sim clocks off wall time. */
  lastStepAt = 0;
  /** Measured length of the logical tick currently being integrated. */
  tickDtMs = SERVER_TICK_MS;

  /** Inbound client messages park here until the next tick drains them  -
   *  the Quake/Valve command-buffer pattern: all input lands at phase 0
   *  so sims see a deterministic order (input → sim → fanout) instead of
   *  arrival-time mutations interleaving with bot/projectile ticks. */
  readonly commands: { playerId: string; msg: ClientMessage; at: WallMs }[] = [];
  drainCommands(): void {
    if (this.commands.length === 0) {return;}
    // Sub-tick ordering (the CS2 answer to "I fired first but lost"):
    // claims carrying fireAt adjudicate in click-instant order, not
    // packet-arrival order  -  two shooters inside one 50ms tick resolve
    // by who actually fired first, not whose packet won the wire race.
    // fireAt is the shooter's own server-clock stamp, so clamp it to the
    // physically possible window (arrival - 2× measured uplink transit,
    // minus margin): a skewed/forged stamp degrades to arrival order
    // rather than buying free rewind priority. Unstamped commands keep
    // their arrival slot (sort is stable).
    if (this.commands.length > 1) {
      const key = (c: { playerId: string; msg: ClientMessage; at: WallMs }): number => {
        const f = (c.msg as { fireAt?: number }).fireAt;
        if (typeof f !== 'number' || !Number.isFinite(f)) {return c.at;}
        const transit = this.moveSim.transitOf(c.playerId);
        const jit = this.moveSim.transitVarOf(c.playerId);
        // Margin scales with the link: honest fireAt error IS uplink
        // jitter (the client estimates transit from the same noisy
        // channel), so 4×jitter + 50ms floor covers honest clocks while
        // shrinking the forgeable window from 100ms on stable links.
        return Math.max(Math.min(f, c.at), c.at - (transit * 2 + jit * 4 + 50));
      };
      this.commands.sort((a, b): number => key(a) - key(b));
    }
    for (const c of this.commands) {
      // Contain per command: a throwing handler must not kill the rest
      // of the drain (and the tick that hosts it)  -  the client's binary
      // dispatch got the same treatment; one malformed input = one
      // counted drop, never a stalled queue.
      try { this.messages.handleMessage(c.playerId, c.msg, c.at); }
      catch (error) {
        this.messages.hb('handlerThrow');
        this.messages.hb(`handlerThrow.${c.msg.type}`);
        logger.warn('Handler threw  -  contained, counted', { room: this.name, playerId: c.playerId, type: c.msg.type, error });
      }
    }
    this.commands.length = 0;
  }

  /** Arrival-time muzzle relay - the cosmetic playerShot flash doesn't
   *  adjudicate anything, so it needn't wait ~0-50ms in the command
   *  buffer for the drain. Stamped, cosmetic-path intents only:
   *  projectile-spawning weapons get projectileCreated at drain anyway,
   *  and unstamped claims have no dedupe key so they relay at drain.
   *  The drain skips its own re-emit through earlyRelayed(). Read-only
   *  gates mirror the handler's front door (dead/class); state-mutating
   *  adjudication still happens at drain, in fireAt order. */
  private static readonly EARLY_RELAY_TTL_MS = 5000;
  private static readonly BEAM_INTENT_WTS = new Set<number>([WeaponType.Lightning, WeaponType.Shocklance, WeaponType.Repair, WeaponType.HealBeam]);
  private readonly earlyShots = new Map<string, number>();
  earlyShotRelay(playerId: string, msg: { shotId?: string; weaponType?: number; dir?: Vec3 }): void {
    if (!msg.shotId || msg.weaponType === undefined) {return;}
    const p = this.players.getPlayer(playerId);
    if (!p || p.isDead) {return;}
    // Gungame owns the weapon gate outright (the ladder crosses class
    // tiers on purpose); every other room keeps class + instagib.
    if (this.mods.gungame ? !this.gunGameAllowsFire(playerId, msg.weaponType)
        : (!classCanFire(p.armorClass, msg.weaponType)
          || (this.mods.instagib === true && !isInstagibWeapon(msg.weaponType)))) {return;}
    if (this.mods.gungame) {this.gunGameHeld(playerId, msg.weaponType);}
    // Only intents whose drain path emits a playerShot relay qualify:
    // melee swings, beam intents, and non-simmed weapons all land on the
    // cosmetic emit. A simmed non-beam weapon spawns a shell instead -
    // projectileCreated covers observers, an early flash would double it.
    const cosmetic = msg.weaponType === WeaponType.Melee
      || Room.BEAM_INTENT_WTS.has(msg.weaponType)
      || !serverSimmed(msg.weaponType);
    if (!cosmetic) {return;}
    const wid = this.wireIds.get(playerId);
    if (wid === undefined) {return;} // no binary id: drain's JSON fallback relays instead
    if (!this.earlyShotMark(playerId, msg.shotId)) {return;}
    // Origin is the live truth, not the drain's rewound claimOrigin -
    // a few ms of staleness on a cosmetic flash beats re-deriving the
    // rewind outside the adjudication path.
    this.connections.broadcastBinaryReliable(encodeShotEv(wid, msg.weaponType, p.position, msg.dir), 'volatile', playerId);
  }

  /** Early-relay dedupe + TTL sweep; false when this shotId already
   *  flashed (the drain's relay emit skips it or observers double the
   *  muzzle). */
  private earlyShotMark(playerId: string, shotId: string): boolean {
    const key = `${playerId}:${shotId}`;
    if (this.earlyShots.has(key)) {return false;}
    const now = wallNow();
    this.earlyShots.set(key, now);
    for (const [k, t] of this.earlyShots) {if (now - t > Room.EARLY_RELAY_TTL_MS) {this.earlyShots.delete(k);}}
    if (this.earlyShots.size > 256) {this.earlyShots.delete(this.earlyShots.keys().next().value!);}
    return true;
  }

  /** True when the early relay already flashed this shot - the drain's
   *  relay emit must skip it or observers see a double muzzle. */
  earlyRelayed(playerId: string, shotId?: string): boolean {
    return shotId !== undefined && this.earlyShots.has(`${playerId}:${shotId}`);
  }

  /** Gun-game ladder lives in roomGunGame.ts - these stay as delegates
   *  so the CombatHandler/botArsenal/roomMatch call sites keep the
   *  historical `room.*` names. rung lives on the seat's PlayerState, so
   *  a grace-period reclaim keeps its climb for free. */
  gunRungOf(playerId: string): number { return this.gunGame.rungOf(playerId); }
  gunGameAllowsFire(playerId: string, weaponType: number): boolean { return this.gunGame.allowsFire(playerId, weaponType); }
  gunGameHeld(playerId: string, weaponType: number): void { this.gunGame.held(playerId, weaponType); }
  gunGameSeat(playerId: string): void { this.gunGame.seat(playerId); }
  gunGameReset(): void { this.gunGame.reset(); }
  /** Tests poke this name via cast to fake a climbed rung. */
  setGunRung(playerId: string, rung: number): void { this.gunGame.setRung(playerId, rung); }

  /** Kill bookkeeping off the event bus: weapon tally + cause buckets +
   *  gun-game rungs ride every frag. */
  private onKillEvent(e: Extract<RoomEvent, { type: 'kill' }>): void {
    this.scoring.onKill(e.targetId, e.shooterId);
    const w = e.weapon;
    if (w !== undefined) {this.killsByWeapon.set(w, (this.killsByWeapon.get(w) ?? 0) + 1);}
    const cause = w === undefined ? Room.deathCause(e) : `w${w}`;
    this.deathsByCause.set(cause, (this.deathsByCause.get(cause) ?? 0) + 1);
    this.gunGame.onKill(e.targetId, e.shooterId);
  }

  private static deathCause(e: { targetId: string; shooterId: string }): string {
    if (e.shooterId === 'environment') {return 'env';}
    return e.shooterId === e.targetId ? 'self' : 'other';
  }

  /** Event-bus dispatch table: a spoken line is itself an event worth a
   *  reply - the squad sees it on their own think phases, so an answer
   *  lands a beat later like real chat. */
  private readonly eventSinks: { [K in RoomEvent['type']]?: (e: Extract<RoomEvent, { type: K }>) => void } = {
    kill: (e): void => this.onKillEvent(e),
    hit: (e): void => { this.bots.flinch(e.targetId, e.shooterId); this.scoring.onDamage(e.shooterId, e.targetId, e.damage); },
    fire: (e): void => {
      this.bots.noteHumanFire(e.playerId);
      const shooter = this.players.getPlayer(e.playerId);
      if (shooter) {
        // decloak-on-fire: senses unmask CLOAK for the reveal window.
        // A shortened window (melee) is a BACKDATED stamp: every consumer
        // reads shootRevealed(lastFireSim, now) against the full 2s
        // constant, so paying less means claiming the swing happened
        // further in the past. One predicate, no per-field plumbing.
        const full = SHOOT_REVEAL_S * 1000;
        shooter.lastFireSim = simMs(simNow() - (full - (e.revealMs ?? full)));
        shooter.smokeUntil = simMs(0);
      }
    },
    botSpoke: (e): void => {
      const team = this.players.getPlayer(e.id)?.team;
      // A bot who spoke a command chord issued a real call - teammates
      // get the pin just like a human's VGS. Everything else is a bark.
      const goal = e.vgs ? this.radioGoal(e.vgs, e.id, team) : undefined;
      this.bots.notice(goal ? 'ack' : 'reply', e.id, team, goal);
    },
    chat: (e): void => {
      const kind = chatKindFor(e.text)
        ?? (e.vgs ? vgsCommandFor(e.vgs) : null)
        ?? (this.bots.nameIn(e.text) ? 'mention' : null);
      const team = this.players.getPlayer(e.id)?.team;
      if (kind) {this.bots.notice(kind, e.id, team, e.vgs ? this.radioGoal(e.vgs, e.id, team) : undefined);}
      this.noteChatPace(e.id);
    },
    // Blast aftermath - each emit once carried a bespoke RoomInfo hook;
    // the bus fans it out instead. Claimed blasts punt only flags
    // ('flag'): a client-claimed origin is untrusted, so it must not punt
    // loose pickups - 'pickup' emits only come from server-owned blast
    // paths (shells, mines).
    blast: (e): void => this.deployables.applyBlast(e.pos, e.damage, e.radius, e.shooterId, { scales: e.scales, weapon: e.weapon, splash: e.splash }),
    knock: (e): void => {
      if (e.kind === 'prey') { this.ballSim.knock(e.pos, e.radius, e.force, e.pull); this.creatureSim.knock(e.pos, e.radius, e.force, e.pull); }
      else {(e.kind === 'pickup' ? this.pickups : this.flags)?.knock(e.pos, e.radius, e.force, e.pull);}
    },
    preySplash: (e): void => {
      this.ballSim.splashDamage(e.ownerId, e.pos, e.radius, e.maxDamage);
      this.creatureSim.splashDamage(e.ownerId, e.pos, e.radius, e.maxDamage);
    },
    meleeSweep: (e): void => {
      this.ballSim.meleeSweep(e.playerId, e.pos, e.dir, e);
      this.creatureSim.meleeSweep(e.playerId, e.pos, e.dir, e);
    },
    armor: (e): void => {
      this.ballSim.armorBlast(e.pos, e.radius, e.amount);
      this.creatureSim.armorBlast(e.pos, e.radius, e.amount);
    },
    impulse: (e): void => this.moveSim.applyImpulse(e.playerId, e.dv, e.fallBoost),
    flagDrop: (e): void => this.flags?.dropIfCarrier(e.playerId),
  };

  /** Deploy intent gate: sandboxed modes refuse real deploys outright. */
  deployGate(pid: string, kind: Parameters<Room['deployables']['handleDeploy']>[1], pos: Parameters<Room['deployables']['handleDeploy']>[2], vel: Parameters<Room['deployables']['handleDeploy']>[3]): string | true | number {
    if (this.mods.instagib === true) {return 'instagib';}
    if (this.mods.gungame === true) {return 'gungame';}
    return this.deployables.handleDeploy(pid, kind, pos, vel);
  }

  /** Spatial memory  -  kills/fights/gems/flags leave decaying scent the
   *  brains read for where-the-action-was. See influenceMap.ts. Sized to
   *  the map's tile span; resized by applySpec when that changes. */
  readonly influence: InfluenceMap;
  /** Per-player movement shadow  -  MoveSim fed by inputMove, reconciled
   *  against reported positions. Judge mode: reported pos stays truth,
   *  divergence is the anti-cheat signal. Authority mode
   *  (FPS_MOVE_AUTHORITY): sim pos IS truth  -  GameServer's tick commits
   *  it into the player record and reports only carry aim/ping/liveness. */
  readonly moveSim: RoomMoveSim;
  readonly moveAuthority: boolean;
  /** Match-results journal hook  -  GameServer writes matches.jsonl and
   *  feeds /matches from it. Fired on every win condition. */
  onMatchEnd?: (record: { room: string; mode: string; winner: string; scores: Record<string, number>; players: { id: string; team?: string; kills: number; deaths: number }[]; token?: ResultToken }) => void;
  /** Map-rotation hook  -  GameServer returns the next same-mode spec at
   *  the horn, or null to replay the current map. */
  onRotate?: () => MapSpec | null;
  /** Terrain swap  -  GameServer owns the field cache and attaches the
   *  loaded heightfield to ballSim/moveSim/projectiles. applySpec calls
   *  this when the new spec names a different terrain; without it the
   *  sims keep the OLD map's field while clients load the new one  -
   *  balls bounce on ground that doesn't exist (the rubberband storm). */
  onTerrain?: (spec: MapSpec) => void;

  /** Push the player's armor-class body into its shadow  -  ground speed,
   *  jet mass, and eye height all ride the same class row so the shadow
   *  sim produces the trajectory the client's prediction computes. */
  applyClassScale(playerId: string): void {
    const cls = this.players.getPlayer(playerId)?.armorClass as ArmorClass | undefined;
    const st = CLASS_STATS[cls ?? 'medium'];
    this.moveSim.setSpeedScale(playerId, st?.speedScale ?? 1);
    this.moveSim.setBody(playerId, st?.mass ?? 1, st?.eyeHeight ?? 1.8, st?.radius ?? classCapsule().radius);
    this.moveSim.setArmorClass(playerId, cls ?? 'medium');
  }

  /** A reclaiming client's declared class, applied to the seat now  -  the
   *  reconnect IS the declared discontinuity (respawn re-arm for dead
   *  seats, shield for live). Without it a restart-restore blob's stale
   *  class leaves the client's real kit class-locked until death. Same
   *  field set respawnPlayer's pendingClass block touches. */
  applyClaimedClass(playerId: string, claim: string): void {
    const p = this.players.getPlayer(playerId);
    // Instagib has no class choice - every claim resolves to light. igun
    // resolves to the rung weapon's own tier (untiered = medium): the
    // chassis rides the ladder, so a reclaim's stale pick can't stick.
    let cls = claim;
    if (this.mods.instagib === true) {cls = 'light';}
    else if (this.mods.igun === true) {cls = igunChassis(p?.weapon);}
    if (cls !== 'light' && cls !== 'medium' && cls !== 'heavy') {return;}
    if (!p || p.armorClass === cls) {return;}
    const prev = p.armorClass as ArmorClass;
    p.armorClass = cls;
    // pendingClass survives: it's the rejoiner's banked pick, still
    // owed at respawn - clearing it here would strand the client
    // shouldering the new tier's kit against the old enforced class.
    p.maxHealth = CONFIG.playerMaxHealth + perkMods(p.perk, p.perk2).maxHealth + CLASS_STATS[cls].maxHealth;
    // Chassis-up swaps grant the tier's extra pool like the bot roster's
    // delta heal; chassis-down just clamps into the smaller bar.
    p.health = Math.max(0, Math.min(p.maxHealth,
      p.health + Math.max(0, CLASS_STATS[cls].maxHealth - CLASS_STATS[prev].maxHealth)));
    this.applyClassScale(playerId);
  }

  /** Inventory-station refit - the channel completed, so the banked
   *  next-life picks apply mid-life in place: no death, no spawn
   *  teleport. Reuses the reconnect path's mid-life application (the
   *  chassis health delta + shadow scale ride along), then resupplies
   *  ammo and belt. Health is NOT refilled - a free heal is what the
   *  respawn bank exists to prevent, and the healing pad owns that job.
   *  Returns the applied state for the wire echo, null if the seat is
   *  gone/dead (the channel break already broadcast by then). */
  applyStationRefit(playerId: string): { cls: string; perk: string; perk2: string } | null {
    const p = this.players.getPlayer(playerId);
    if (!p || p.isDead) {return null;}
    if (p.pendingClass) {
      const pick = p.pendingClass;
      this.applyClaimedClass(playerId, pick);
      p.pendingClass = undefined;
    }
    if (p.pendingPerk || p.pendingPerk2) {
      this.applyClaimedPerk(playerId, p.pendingPerk ?? p.perk ?? 'none', p.pendingPerk2 ?? p.perk2);
    }
    // The refit is the skill's mid-life application point too - the
    // channel cost is what a respawn would charge in time.
    if (p.pendingSkill) {
      p.skill = p.pendingSkill;
      p.pendingSkill = undefined;
    }
    if (p.pendingMelee) {
      p.meleeFlavor = p.pendingMelee;
      p.pendingMelee = undefined;
    }
    // The shadow's jet/energy economy rederives from the LIVE perks -
    // the reconnect path never needed this line (the shadow reseats
    // wholesale), the mid-life seam does or a featherjets swap would
    // stay cosmetic client-only.
    this.moveSim.setPerk(playerId, p.perk, p.perk2);
    p.ammoPool.clear(); // absent cell reads full - clear IS the refill
    p.beltCharges = BELT_MAX;
    return { cls: p.armorClass, perk: p.perk ?? 'none', perk2: p.perk2 ?? 'none' };
  }

  /** Same stale-claim seam for perks: the seat's perk came from the blob,
   *  the handshake carries what the rejoiner actually picked. */
  applyClaimedPerk(playerId: string, claim: string, claim2?: string): void {
    const p = this.players.getPlayer(playerId);
    if (!p || !isPerkId(claim)) {return;}
    const c2 = claim2 !== undefined && isPerkId(claim2) && claim2 !== claim ? claim2 : (p.perk2 ?? 'none');
    if (p.perk === claim && (p.perk2 ?? 'none') === c2) {return;}
    p.perk = claim;
    p.perk2 = c2;
    p.pendingPerk = undefined;
    p.pendingPerk2 = undefined;
    p.maxHealth = CONFIG.playerMaxHealth + perkMods(claim, c2).maxHealth + CLASS_STATS[p.armorClass as ArmorClass].maxHealth;
    p.health = Math.min(p.health, p.maxHealth);
  }

  /** Room's current heightfield  -  GameServer updates it on terrain
   *  attach/rotation so gameplay code can resolve ground height. */
  field: Heightfield | null = null;

  /** Non-null while attachTerrain's load is in flight  -  joins defer
   *  seating to it rather than pick a spawn against the missing field
   *  (authored anchor y under the real surface = the buried-seat snap). */
  terrainReady: Promise<Heightfield | null> | null = null;

  /** Test seam, keyed by playerId: resolves once a terrain-deferred
   *  join's continuation has run (seated OR stale-skipped). Only set for
   *  deferred joins  -  awaiting it is the deterministic alternative to
   *  flushing microtasks or sleeping until connections catch up. */
  readonly joinDone = new Map<string, Promise<void>>();

  /** maps/<X>.json filename this room's spec came from  -  the scoreboard's
   *  map title when the spec has no authored `name`. Factory sets it at
   *  birth; mapCatalog's rotation + GameServer's reload keep it current. */
  mapSrc = '';

  /** Wall-clock mint - the match-results ledger reads it for
   *  startedAt/durationMs (room lifetime ≈ match length on single-
   *  match rooms). */
  readonly createdAt = wallNow();

  constructor(name: string, field: Heightfield | null, mode = '', spec?: MapSpec,
      opts: { moveAuthority?: boolean; seed?: number; deferBots?: boolean; epoch?: number; mapSrc?: string } = {}) {
    const { moveAuthority = false, seed, deferBots = false, epoch = 0 } = opts;
    // mapSrc must land before any eff() below - the ctor's structure
    //  merge resolves interior hullboxes by it, and the factory used to
    //  assign it only after construction, freezing hull-less echoes.
    if (opts.mapSrc) {this.mapSrc = opts.mapSrc;}
    if (seed !== undefined) {
      // A minted seed drives this room's draws  -  the spawn layout the
      // ctor below scatters is then part of the replay record.
      this.rngSeed = seed >>> 0;
      this.rngStream = lcg32(this.rngSeed);
      this.rng = this.rngStream;
    }
    // Invariant violations land on the room health counters  -  /metrics
    // exposes them as inv:<name> totals next to the existing tallies.
    setInvariantSink((n, ctx): void => { this.healthBump(`inv:${n}`); logger.warn(`INVARIANT ${n}`, ctx ?? {}); });
    this.name = name;
    this.healthMeter = new RoomHealth(name, (): number => this.players.getHumanCount());
    // Room-instance identity: one number per construction, carried through
    // the restart handoff so a reconnecting client can tell CONTINUATION
    // (same room, resumed) from TRANSITION (reminted) without guessing.
    this.epoch = epoch;
    this.connections.setTopic(`room:${name}`);
    this.connections.serverMsOf = (): number => this.tickSeq * SERVER_TICK_MS;
    // A capped ready-hold releases through the same funnel as a real
    // 'ready' - dead seats re-arm their respawn instead of staying dead.
    this.players.holdCapRelease = (pid): void => this.releaseReady(pid);
    this.field = field;
    this.moveAuthority = moveAuthority && Boolean(field);
    this.spec = spec ?? resolveMapSpec(null);
    this.influence = new InfluenceMap(this.spec.tileSize);
    this.mode = mode || this.spec.mode || '';
    this.modeSpec = Room.deriveModeSpec(this.mode, this.spec);
    this.messages = new MessageHandler(
      this.players,
      this.rateLimiter,
      (msg, exclude): void => this.connections.broadcast(msg, exclude),
      (pid, msg): void => this.connections.sendToPlayer(pid, msg),
      buildRoomInfo(this, name),
    );
    this.moveSim = new RoomMoveSim(field, this.moveAuthority);
    this.wireMoveSim(name);
    this.matchClock = new MatchClock(this.matchHost());
    this.wireHealthTelemetry();
    this.wireMoveSurface();
    this.ballSim = new BallSim(
      this.players,
      (msg): void => this.connections.broadcast(msg),
      (data): void => this.connections.broadcastBinaryReliable(data),
    );
    this.wireBallConfig(field);
    this.creatureSim = this.initCreatures(field);
    this.bots = new ServerBots(this, field);
    this.wireEvents();
    // Mode module BEFORE populate  -  spawn pools it mints (conquest's
    // node-linked rings) must cover the bots' initial seating, not just
    // their respawns.
    this.modeModule = this.makeModeModule();
    this.wireSpawnHooks(deferBots);
    this.wireModeFeatures();
    this.deployables = new RoomDeployables(this);
    this.intel = new RoomIntel(this);
    this.wireDeploySeed();
    this.projectiles = new RoomProjectiles(this, field);
    this.projectiles.attachStructures(this.structs.eff(), loadHullTris(this.mapSrc ?? ''));
    this.registerSims();
  }

  /** Spec overrides ride a derived spec - MODES is shared, mutating leaks. */
  private static deriveModeSpec(mode: string, spec: MapSpec): ModeSpec | null {
    const modeBase = MODES[mode as ModeId] ?? null;
    if (!modeBase || (spec.winAt === undefined && spec.timeLimitS === undefined && spec.ptsPlayerKill === undefined)) {return modeBase;}
    return Object.assign({}, modeBase, { winAt: spec.winAt ?? modeBase.winAt, timeLimitS: spec.timeLimitS ?? modeBase.timeLimitS, ptsPlayerKill: spec.ptsPlayerKill ?? modeBase.ptsPlayerKill });
  }

  /** moveSim callbacks + forensic capture: journal, demo, body source, sim→funnel hooks. */
  private wireMoveSim(name: string): void {
    // FPS_JOURNAL=<path.ndjson> records every sim-affecting moveSim call
    // + periodic state hashes  -  the forensic file a desync leaves behind
    // (replayJournal drives a fresh sim with the same stream).
    const journalPath = process.env.FPS_JOURNAL;
    if (journalPath) {
      const j = new SimJournal();
      j.header = { map: this.spec?.name ?? name, seed: this.rngSeed };
      j.attachFile(journalPath);
      this.moveSim.journal = j;
    }
    // FPS_DEMO=<dir>  -  the server-side demo capture. Records the
    // authoritative wire stream (broadcast tap) + shadow samples into a
    // v7 DemoFile; flushes <dir>/<room>-<wallms>.demo on dispose.
    // Ground truth for desync forensics  -  no loss, no interp.
    const demoDir = process.env.FPS_DEMO;
    if (demoDir) {this.demo = new RoomDemo(this);}
    // Player-vs-player contact: every shadow resolves against the live
    // roster (corpses don't block), so a defender's body is real cover.
    const bodyRows: ({ id: string } & BodyCapsule)[] = [];
    const bodyRowById = new Map<string, { id: string } & BodyCapsule>();
    let bodyRowSweep = 0;
    this.moveSim.bodySource = (): ({ id: string; } & BodyCapsule)[] => {
      // Contact rows are read-only inside MoveSim and valid for one tick.
      // Reusing their object identity keeps the roster scan from paying
      // one capsule object per living body per tick into the GC.
      const out = bodyRows;
      out.length = 0;
      for (const p of this.players.getAllPlayers().values()) {
        if (p.isDead) {continue;}
        const st = CLASS_STATS[p.armorClass as ArmorClass];
        let row = bodyRowById.get(p.id);
        if (!row) {
          row = { id: p.id, x: 0, y: 0, z: 0, h: 0, mass: 0, r: 0, vx: 0, vz: 0 };
          bodyRowById.set(p.id, row);
        }
        row.x = p.position.x; row.y = p.position.y; row.z = p.position.z;
        row.h = st.eyeHeight; row.mass = st.mass; row.r = st.radius;
        row.vx = p.velocity.x; row.vz = p.velocity.z;
        out.push(row);
      }
      // Departed seats must not accumulate rows for the room's lifetime;
      // sweep occasionally rather than paying a second map walk every tick.
      bodyRowSweep += 1;
      if (bodyRowSweep >= 100) {
        bodyRowSweep = 0;
        for (const id of bodyRowById.keys()) {if (!this.players.getPlayer(id)) {bodyRowById.delete(id);}}
      }
      return out;
    };
    // Hard-tolerance trip: the client's input watermark outran our consumed
    // seq for ≥3 reports  -  an input edge died in flight (dead-lane drop).
    // Ask it to re-emit its current input; cooldown lives on the shadow.
    this.moveSim.onInputGap = (pid, lastSeq): void => {
      this.health?.set('inputgap', (this.health?.get('inputgap') ?? 0) + 1);
      this.connections.sendToPlayer(pid, { type: 'inputSync', lastSeq });
    };
    // Dead-uplink trip: a live seat's position/input frames stopped
    // arriving entirely (stalled stream write - the client can't detect
    // it). Poke down the reliable lane so the client re-dials; dead or
    // demoted seats legitimately go quiet, so they don't get nudged.
    this.moveSim.onUplinkStall = (pid): void => {
      const p = this.players.getPlayer(pid);
      if (!p || p.isDead) {return;}
      this.health?.set('uplink.stall', (this.health?.get('uplink.stall') ?? 0) + 1);
      this.connections.sendToPlayer(pid, { type: 'uplinkStall' });
    };
    // T1 collision damage: the shadow measured a hard contact  -  turn it
    // into hp through the same funnel a bite or blast uses so 'fell to
    // death' reads in the kill feed and respawns on schedule.
    this.moveSim.onLanding = (pid, impact): void => {
      const p = this.players.getPlayer(pid);
      if (!p || p.isDead) {return;}
      // T1 charges the full fractional hit  -  but anything under a
      // tenth of the bar is absorbed whole (a stubbed toe isn't a
      // wound; the client still sells dust + thud for the impact).
      // Everyone in earshot hears the slam  -  the owner's local sim
      // already dressed it; this echo is for remote observers only.
      // Unless the lander is cloaked: the impact pos is the same leak
      // the jump/teleport/record gates close.
      if (this.cloakHiddenOf(pid)) {return;}
      const landWid = this.wireIds.get(pid);
      if (landWid === undefined) {this.connections.broadcast({ type: 'landed', playerId: pid, pos: p.position, impact });}
      else {this.connections.broadcastBinaryReliable(encodeWidPos(WIRE_E_LANDED, landWid, p.position, impact), 'volatile');}
      let dmg = (impact - MOVEMENT_CONFIG.fallDamageMinSpeed) * MOVEMENT_CONFIG.fallDamageScale * p.maxHealth;
      // Featherfall: the soak burns the shadow's modeled tank (same pool
      // the jet econ owns) before the hit exists  -  a covered landing
      // fires nothing at all.
      const soak = perkMods(p.perk, p.perk2).fallSoak;
      if (soak > 0) {
        const covered = Math.min(dmg, (this.moveSim.energyOf(pid) ?? 0) * soak);
        if (covered > 0) {this.moveSim.drainEnergy(pid, covered / soak); dmg -= covered;}
      }
      if (dmg >= p.maxHealth * MOVEMENT_CONFIG.fallDamageAbsorbFrac) {this.messages.fallDamage(pid, dmg);}
    };
    // Kill zone  -  the shadow measured the body below the map's floor, so
    // there's nothing to validate: it goes straight into the environment
    // funnel and the player respawns like any other death.
    this.moveSim.onKillZone = (pid): void => {
      const p = this.players.getPlayer(pid);
      if (!p || p.isDead) {return;}
      this.messages.killZone(pid, p.maxHealth);
    };
    // Swinging chain release - cosmetic edge only; the constraint itself
    // already ended inside the shadow. anchor:null tells every client's
    // rope visual to drop the line.
    this.moveSim.onChainRelease = (pid): void => {
      this.connections.broadcast({ type: 'chain', playerId: pid, anchor: null } as ServerMessage);
    };
    this.moveSim.deadOf = (pid): boolean => this.players.getPlayer(pid)?.isDead === true;
  }

  /** connections.on* room-health telemetry hooks. */
  private wireHealthTelemetry(): void {
    // Reclaim desync accounting  -  journal wraps and reclaim gaps are the
    // only ways a reconnected client silently loses event history.
    this.connections.onJournalWrap = (n, byKind): void => {
      this.healthBump('journalWrap', n);
      if (!byKind) {return;}
      for (const [kind, count] of byKind) {this.healthBump(`journalWrap.${kind}`, count);}
    };
    this.connections.onJournalExpire = (n, byKind): void => {
      this.healthBump('journalExpire', n);
      if (!byKind) {return;}
      for (const [kind, count] of byKind) {this.healthBump(`journalExpire.${kind}`, count);}
    };
    this.connections.onReclaimGap = (_pid, n, byKind): void => {
      this.healthBump('reclaimGap', n);
      if (!byKind) {return;}
      for (const [kind, count] of byKind) {this.healthBump(`reclaimGap.${kind}`, count);}
    };
    // A drowned socket is a client-side or path failure  -  count each
    // forced close so it shows in room health, not just the close log.
    this.connections.onDrowned = (): void => this.healthBump('drownedSock', 1);
    this.connections.onReliableDropped = (): void => this.healthBump('reliableDrop', 1);
    this.connections.onReliableHeld = (): void => this.healthBump('reliableHeld', 1);
    this.connections.onVolatileDrowned = (): void => this.healthBump('volatileDrowned', 1);
    // Register→intro-gate-open  -  join-burst drain latency under load.
    this.connections.onIntroDrained = (_pid, ms): void => {
      this.healthBump('introDrainMsSum', ms);
      this.healthBump('introDrainN', 1);
      if (ms > (this.health.get('introDrainMax') ?? 0)) {this.health.set('introDrainMax', ms);}
    };
    // Send-queue depth gauge (KB, worst sample this window)  -  the drown
    // cap only tells us the socket died; this shows it drowning first.
    this.connections.onBuffered = (_pid, bytes): void => {
      const kb = Math.round(bytes / 1024);
      if (kb > (this.health.get('bufMax') ?? 0)) {this.health.set('bufMax', kb);}
    };
  }

  /** Move-shadow world hooks: structures, water, kill floor, energy/groundAt delegates. */
  private wireMoveSurface(): void {
    this.moveSim.attachStructures(this.structs.eff(), loadHullTris(this.mapSrc ?? ''));
    this.moveSim.setWaterLevel(this.spec.water?.swim === false ? undefined : this.spec.water?.level);
    this.moveSim.setKillY(this.spec.killY);
    // Shield soak burns the same tank the jet model owns  -  without this
    // a shielded player under fire runs the sim tank ahead of the real one.
    this.players.energyBurn = (pid, n): boolean => this.moveSim.drainEnergy(pid, n);
    this.players.energyGain = (pid, n): void => this.moveSim.grantEnergy(pid, n);
    // Closure over this.field  -  a mid-match terrain swap must not leave
    // spawn anchors snapping to the old map.
    // Anchors lift to the drawn surface, not just the field  -  an authored
    // point under a chord bridge (gully apex) would otherwise respawn a
    // body whose wire pos sits under the mesh it renders on.
    this.players.groundAt = (x, z): number => (this.field ? Math.max(hmHeight(this.field, x, z), hmChord(this.field, x, z)) : 0);
    this.players.interiorTopAt = (x, z): number => this.moveSim.triData?.topAt(x, z, Infinity) ?? -Infinity;
    this.players.interiorTrappedAt = (x, y, z): boolean => {
      // Escape-ray test at waist height: open-topped hollows (silos, wall
      //  rings, doorless shafts) pass the roof-cover check but trap the
      //  player all the same. 8 horizontal rays, 6m reach - trapped when
      //  geometry blocks all but at most one.
      const tris = this.moveSim.triData;
      if (!tris) {return false;}
      let blocked = 0;
      for (let i = 0; i < 8; i += 1) {
        const a = (i / 8) * Math.PI * 2;
        const t = tris.segT(x, y + 1, z, Math.cos(a) * 6, 0, Math.sin(a) * 6);
        if (Number.isFinite(t) && t >= 0 && t <= 1) {blocked += 1;}
      }
      return blocked >= 7;
    };
  }

  /** Deployable solids + spec-seeded base gear (deployFloor lift). */
  private wireDeploySeed(): void {
    // Deployables are solid  -  the move shadows push bodies out of gear.
    this.moveSim.setDynamic(this.deployables.solidCols);
    // Terrain-map rooms seed at attachTerrain time, not here: the ctor
    // field is the host default (or null), and y=0 grounding against the
    // wrong field buried every base asset under the real terrain (seeded
    // once, never re-seated - JP's under-terrain stations 2026-12-21).
    if (!this.spec.terrain) {this.seedSpecDeploys();}
  }

  /** Mint the spec's base gear against the live field. Idempotent - the
   *  ctor path (terrain-less rooms) and the attachTerrain path both end
   *  here, exactly once per room. */
  seedSpecDeploys(): void {
    if (!this.spec.deploys || this.specDeploysSeeded) {return;}
    this.specDeploysSeeded = true;
    // Ride structure floors: a generator seeded inside a genhouse must
    // stand on its deck (seated high over terrain), not drown in it.
    // max() keeps authored elevations  -  tower sentries never descend.
    this.deployables.seedBase(this.spec.deploys.map((e) => {
      // y=0 means "ground me": open-field stations are authored by xz
      //  only, seated on the live field at seed time. Explicit nonzero
      //  y (rooftops, interior floors) passes through untouched.
      const grounded = { x: e.pos.x, y: e.pos.y, z: e.pos.z };
      if (e.pos.y === 0 && this.field) {
        grounded.y = Math.max(hmHeight(this.field, e.pos.x, e.pos.z), hmChord(this.field, e.pos.x, e.pos.z));
      }
      return Object.assign({}, e, { pos: Object.assign({}, grounded, { y: Math.max(grounded.y, this.flagPlacer.deployFloor(grounded.x, grounded.z, grounded.y)) }) });
    }));
  }
  private specDeploysSeeded = false;

  /** ballSim spec wiring: population, killY, colliders, spawns. */
  private wireBallConfig(field: Heightfield | null): void {
    if (this.mods.noBalls === true) {this.ballSim.population = { base: 0, perPlayer: 0, max: 0 };}
    else if (this.spec.balls) {this.ballSim.population = this.spec.balls;}
    this.ballSim.killY = this.spec.killY ?? -Infinity;
    this.ballSim.onKilled = (by, pos, variant): void => this.scoring.nonPlayerKill(by, pos, variant);
    this.ballSim.colliders = structureColliders(this.structs.eff());
    if (this.spec.ballMix) {this.ballSim.ballMix = this.spec.ballMix;}
    if (this.spec.spawns) {this.players.spawnPoints = this.spec.spawns;}
    // Authored team spheres are CTF-only - a spec that ships bases +
    // teamSpawns for CTF would otherwise seat DM/headhunt/etc spawns at
    // the pads instead of the free circles.
    this.players.teamSpawns = this.mode === 'ctf' ? (this.spec.teamSpawns ?? null) : null;
    this.players.spawnRng = (): number => this.rng();
    this.messages.setBallSim(this.ballSim);
    if (field) {this.ballSim.attachField(field);}
  }

  /** Event-bus subscribe: the eventSinks table is the dispatch. */
  private wireEvents(): void {
    this.events.on((e): void => {
      const h = this.eventSinks[e.type] as ((ev: RoomEvent) => void) | undefined;
      if (h) {h(e);}
    });
  }

  /** Spawn-seat hooks + bot populate (or defer to the terrain attach). */
  private wireSpawnHooks(deferBots: boolean): void {
    // Posted roles spawn at home  -  a defender materializing on a
    // front-line sphere 400m out spends the next minute hiking, which
    // reads as wandering on every post/flag metric. Runners keep pure
    // foe-clearance scoring so the forward spheres stay useful.
    this.players.spawnHomeBias = (id): 1.6 | undefined => {
      const role = this.bots?.roleOf(id);
      return role === 'hof' || role === 'ldefense' || role === 'defense' || role === 'technician' ? 1.6 : undefined;
    };
    // A tasked member materializes toward his JOB, not home  -  the wave
    // member who respawned at base re-ran the lethal transit and died
    // again (katabatic soak: wave d518m median, near1%, dead~850). The
    // pull is softer than the defenders'  -  foe clearance still scores,
    // so a spawn directly on the enemy blob loses on safety.
    this.players.spawnObjective = (id) => {
      const t = this.bots?.taskGoalFor(id);
      return t ? { pos: t.goal, w: 1.6 } : null;
    };
    // Bots populate before humans join so team balancing puts humans on
    // the emptier side. Factory rooms defer the seat to the terrain
    // attach  -  the pick lifts authored anchors via groundAt, which reads
    // 0 pre-field: populating here seats every bot at anchor y under the
    // real surface (announces go out buried, unbury warps them up after).
    if (this.spec.bots) {
      if (deferBots) {this.pendingBots = this.spec.bots;}
      else {this.bots.populate(this.spec.bots);}
    }
  }

  /** Chat lines per speaker inside the spam window  -  a burst of fast
   *  typing is the trigger for a single 'quiet' callout. */
  private chatPace = new Map<string, number[]>();

  /** 4+ lines inside 8s reads as spam. The callout itself is rare (~12%)
   *  and goes to ONE random bot  -  VGQ works as a surprise, not a rule,
   *  and a squad chorus of "Quiet!" would spam the feed worse. */
  private noteChatPace(id: string): void {
    const now = simNow();
    const hits = (this.chatPace.get(id) ?? []).filter((t): boolean => now - t < 8000);
    hits.push(now);
    if (hits.length < 4) { this.chatPace.set(id, hits); return; }
    this.chatPace.delete(id); // burst spent  -  re-arm on the next run
    if (tauntRand() >= 0.12) {return;}
    const bots = [...this.players.getAllPlayers().values()].filter((p): boolean => p.id.startsWith('BOT-') && !p.isDead);
    if (bots.length > 0) {this.messages.killFeed.say(bots[Math.trunc((tauntRand() * bots.length))]!.id, 'quiet', id);}
  }

  /** A team VGS chord → the spot it orders bots toward. 'own'/'enemy'
   *  resolve through the flag table; 'carrier' is OUR flag's runner
   *  ("Chase the enemy flag carrier!" means the thief holding ours);
   *  'actor' is the caller's position. No stand/no flag → no pin. */
  private radioGoal(chord: string, actorId: string, actorTeam?: string): { x: number; y: number; z: number } | undefined {
    const aim = radioAimFor(chord);
    if (!aim) {return undefined;}
    if (aim === 'actor') {return this.players.getPlayer(actorId)?.position;}
    if (!this.flags || !actorTeam) {return undefined;}
    const ours = this.flags.flags.get(actorTeam as TeamId);
    const enemyTeam = actorTeam === 'alpha' ? 'bravo' : 'alpha';
    const theirs = this.flags.flags.get(enemyTeam);
    if (aim === 'own') {return ours?.home;}
    if (aim === 'enemy') {return theirs?.home;}
    // 'carrier'  -  the thief holding OUR flag; beacon info, pos is public
    return ours && ours.state === 'carried' ? ours.pos : undefined;
  }

  /** Server-authoritative melee species  -  the crawl* wire events are the
   *  state-edge stream (retarget/windup/pounce/bite/die); clients replay
   *  the seeded hop sim between them. */
  private initCreatures(field: Heightfield | null): CreatureSim {
    const creatureSim = new CreatureSim(
      this.players,
      (msg): void => this.connections.broadcast(msg),
      (pid, msg): void => this.connections.sendToPlayer(pid, msg),
    );
    creatureSim.pops = this.mods.noCreatures === true ? {} : (this.spec.creatures ?? {});
    creatureSim.colliders = this.ballSim.colliders;
    creatureSim.onBite = (c, targetId): void => {
      // dep:N ids are deployables  -  gnaw their hp, not a player.
      if (targetId.startsWith('dep:')) {
        this.deployables.gnaw(targetId, c.biteDamage);
        return;
      }
      this.messages.crawlerBite(targetId, c.biteDamage, c.species, { x: c.x, y: c.y, z: c.z });
    };
    creatureSim.extraTargets = (): { id: string; pos: Vec3; }[] => this.deployables.creatureTargets();
    creatureSim.targetPos = (id): Vec3 | null => id.startsWith('dep:') ? this.deployables.posOf(id) : null;
    creatureSim.onDetonate = (b): void => {
      const pos = { x: b.x, y: b.y, z: b.z };
      this.messages.mineBlast('environment', pos, b.biteDamage, b.blastRadius, 14);
      this.pushNoise(pos); // bots hear the pop like any other blast
    };
    creatureSim.onKilled = (by, pos): void => this.scoring.nonPlayerKill(by, pos, 0);
    this.messages.setCreatureSim(creatureSim);
    if (field) {creatureSim.attachField(field);}
    return creatureSim;
  }

  // Team bases → spawn anchors, kill-confirmed pickups, CTF flags  -  the
  // per-mode feature set the spec + modeSpec select together.
  private wireModeFeatures(): void {
    const {bases} = this.spec;
    if (this.modeSpec?.teams && bases?.alpha && bases?.bravo) {
      // Spawn anchoring uses the SNAPPED stand positions  -  a defender
      // bias toward a floating/under-terrain authored base sends players
      // to where the flag was authored, not where it actually is.
      const snapped = this.flagPlacer.snapFlagBases({ alpha: bases.alpha, bravo: bases.bravo });
      this.players.teamBases = { alpha: Object.assign({}, snapped.alpha), bravo: Object.assign({}, snapped.bravo) };
    }
    this.pickups = new RoomPickups(this);
    this.pickups.onCollect = (pid, kind, val): void => {
      const p = this.players.getPlayer(pid);
      if (!p) {return;}
      if (kind === 'gem' || kind === 'tag') {
        // Gems also heal  -  server-declared now: the collect IS the intent,
        // so the heal applies here instead of waiting on a claim that a
        // drop could silently lose (credit stayed banked but unclaimed).
        if (kind === 'gem') {
          healPool(p, Math.min(25, Math.round(20 * perkMods(p.perk, p.perk2).healBoost)));
          p.forceSendUntil = wallMs(wallNow() + FORCE_SEND_MS);
          // Client refills half the energy tank on a gem  -  the shadow
          // must too or the next jet run diverges for honest reasons.
          this.moveSim.grantEnergy(pid, ENERGY.max * 0.5 * perkMods(p.perk, p.perk2).energyMax);
        }
        // Score pickups are the belt economy's income: one charge per
        // nugget, capped at the spawn stock. Gems bank only in a gems
        // mode  -  in CTF a gem is heal+credit, not a cap. Tags are tdm's
        // kill-confirmation point; they only ever spawn there.
        p.beltCharges = Math.min(BELT_MAX, p.beltCharges + 1);
        const {team} = p;
        if ((kind === 'tag' || this.modeSpec?.gems) && (team === 'alpha' || team === 'bravo')) {
          this.score(team);
          // Banker credit  -  without it nuggets/tdm leave the personal
          // PTS column blank and hauling objective pays zero honor.
          this.scoring.awardPersonal(pid, 1);
        }
        return;
      }
      if (kind === 'token') {
        // Headhunt: the gem's feel-good rewards (jet refill, belt income)
        // but no bank  -  the token goes in your pocket and your team's live
        // score grows by your holding it. Tiered flat bonus on pickup so
        // grabbing a token has immediate utility (green +40% hp, blue +40%
        // armor, purple +5 belt + 5s 90%-block shield)  -  on top of the
        // sustained hoard drip that still rewards a disengaged carrier.
        p.forceSendUntil = wallMs(wallNow() + FORCE_SEND_MS);
        this.moveSim.grantEnergy(pid, ENERGY.max * 0.5 * perkMods(p.perk, p.perk2).energyMax);
        if (val >= 27) {
          p.beltCharges = Math.min(BELT_MAX, p.beltCharges + 5);
          p.shieldUntil = simMs(simNow() + 5000);
          this.connections.sendToPlayer(pid, { type: 'buff', kind: 'shield', until: p.shieldUntil } as ServerMessage);
        } else {
          p.beltCharges = Math.min(BELT_MAX, p.beltCharges + 1);
        }
        if (val >= 3) {
          p.health = Math.min(p.maxHealth, p.health + p.maxHealth * 0.4);
        }
        if (val >= 9) {
          p.armor = Math.min(POWERUP.maxArmor, p.armor + POWERUP.maxArmor * 0.4);
        }
        // White (1) token: small feel-good heal (legacy base).
        if (val < 3) {
          healPool(p, Math.min(25, Math.round(20 * perkMods(p.perk, p.perk2).healBoost)));
        }
        p.healthEchoAt = wallMs(0); // force an immediate yourHealth echo
        this.connections.sendToPlayer(pid, { type: 'yourHealth', health: p.health, armor: p.armor } as ServerMessage);
        this.scoring.setHeld(p, p.heldTokens + val);
        this.scoring.awardPersonal(pid, val);
        return;
      }
      this.scoring.applyPowerup(p, kind);
    };
    if (this.modeSpec?.flags) {
      if (this.mode === 'rabbit') {
        this.flags = new RoomFlags(this, { alpha: this.flagPlacer.rabbitFlagHome() });
      } else {
        // No authored bases  -  modes are map-agnostic: auto-place both
        // stands so any geometry can host a flag game.
        this.flags = new RoomFlags(this, bases?.alpha && bases?.bravo
          ? this.flagPlacer.snapFlagBases({ alpha: bases.alpha, bravo: bases.bravo })
          : this.flagPlacer.autoFlagBases());
      }
    }
    // What the wire currently carries  -  the join echo and every structure
    // push both emit eff(), so boot-time stands are the baseline
    // any later re-push compares against.
    this.structs.baseline();
  }

  /** The one seam where a gamemode becomes pluggable  -  registry lookup,
   *  null for every mode without a module (all the built-ins today). */
  private makeModeModule(): ModeModule | null {
    return MODE_MODULES[this.mode]?.(this) ?? null;
  }

  /** Re-snaps flag homes against the LIVE heightfield  -  terrain attach
   *  and applySpec re-run it (bases can move with the map). */
  refreshFlagHomes(broadcastUpdate = true): void {
    this.flagPlacer.refreshHomes(broadcastUpdate);
    // Terrain (re)attach  -  mode entities re-snap their positions against
    // the live field the same way flag homes do.
    this.modeModule?.onTerrain?.();
  }

  /** Generator state flips which shield panes exist  -  colliders and the
   *  wire echo share this list, so one call re-syncs every client. */
  refreshPowerStructures(): void {
    this.structs.refreshPower();
  }

  // The tick registry  -  GameServer steps every entry per tick; new
  // server-side systems (deployables, generators) register here instead
  // of editing the tick loop.
  private registerSims(): void {
    // world:'empty' modes (duel) skip the ambient sim STEPS  -  a 2-seat
    // room paying for wildlife it never renders is the 1v1 capacity
    // penalty (_docs/2026-10-23_DUEL_CAPACITY L1). The worldState replay
    // registers either way: hopping ambient->duel otherwise emits no
    // ballRoster/crawlRoster ever again, and the old room's replicas
    // ghost forever client-side (roster reconcile is their only reaper).
    // An empty room's roster is a trivially cheap empty frame.
    const ambient = this.modeSpec?.world !== 'empty';
    const noopTick = (): void => { return; };
    // World sims step first  -  bots and downstream systems see post-step
    // wildlife positions inside the same tick.
    this.sims.push({ name: 'balls', tick: ambient ? (dt): void => this.ballSim.step(dt) : noopTick, worldState: () => [{ type: 'ballRoster', balls: this.ballSim.roster() }] });
    this.sims.push({ name: 'crawl', tick: ambient ? (dt): void => this.creatureSim.step(dt) : noopTick, worldState: () => [{ type: 'crawlRoster', crawlers: this.creatureSim.roster() }] });
    this.sims.push({ name: 'bots', tick: (dt): void => this.bots.tick(dt) });
    if (this.flags) {this.sims.push({ name: 'flags', tick: (dt): void => this.tickFlags(dt), worldState: () => [{ type: 'flagUpdate', flags: this.flags!.snapshot() }] });}
    // The pluggable mode's own sims (conquest's lattice, anything future
    // modules register)  -  same tick + join-replay funnel as built-ins.
    for (const s of this.modeModule?.sims?.() ?? []) {this.sims.push(s);}
    // The roster replays as ONE pickupRoster frame, not per-row spawns:
    // the client reseats positions off the rows AND reaps replicas whose
    // pickupGone it missed - per-row spawns could only add/update, so a
    // zombie coin (bot banked it while the client was alt-tabbed and the
    // edge dropped in the resync window) lived forever.
    if (ambient && this.pickups) {this.sims.push({ name: 'pickups', tick: (dt): void => this.pickups!.tick(dt), worldState: (): ServerMessage[] => [{ type: 'pickupRoster', rows: this.pickups!.snapshot() }] });}
    this.sims.push({ name: 'unbury', tick: (dt): void => this.unbury.tick(dt) });
    // IFF detection sweep - runs in every mode incl. duels: enemy markers
    // gate on it regardless of world content.
    this.sims.push({ name: 'intel', tick: (dt): void => this.intel.tick(dt) });
    if (this.spec.arena) {
      const arena = new RoomArena(this, this.spec.arena);
      this.sims.push({ name: 'arena', tick: (dt): void => arena.tick(dt) });
    }
    // Deployables join the worldState replay: only edges streamed before,
    // so a mid-game joiner saw a compound it never spawned  -  permanent
    // DEPLOY/flag/pickup hash desyncs until something happened to change.
    // Same roster lesson as pickups one block up: the replay is ONE
    // deployRoster frame, not per-row deploySpawn edges - the client
    // reconcile reaps replicas whose deployGone it missed (reconnect
    // blackout, alt-tab), which additive spawns could never remove
    // (the persistent #id:stranded deploy-hash desync loop).
    if (ambient) {this.sims.push({ name: 'deploy', tick: (dt): void => this.deployables.tick(dt), worldState: (): ServerMessage[] => [{ type: 'deployRoster', rows: this.deployables.snapshot() }] });}
    // Live shells replay as spawn edges on join/resync: the client purges
    // volatile fx on a rebase, and without the replay nothing reseeds
    // in-flight ordnance - every resync permanently blinded the client to
    // everything already flying (the invisible-shell victimhit class).
    this.sims.push({ name: 'proj', tick: (dt): void => this.projectiles.tick(dt), worldState: (): ServerMessage[] => this.projectiles.spawnReplay() });
    this.sims.push({ name: 'move', tick: (dt): void => this.moveSim.tick(dt) });
    this.sims.push({ name: 'health', tick: (dt): void => this.healthMeter.tick(dt) });
    // Server-side RTT probe: round-robin one human per cadence tick so
    // the move shadow's transit EMA has a channel the client can't
    // fabricate (it cross-checks the ping riding position frames).
    this.sims.push({ name: 'ping', tick: (): void => this.pingTick() });
    if (ambient) {this.sims.push({ name: 'influence', tick: (dt): void => this.influence.tick(dt) });}
    this.moveSim.health = this.health;
  }

  /** Server-issued ping: one human per cadence window, round-robin, so
   *  each player's transit EMA refreshes every ~500ms×roster. Bots are
   *  skipped  -  their shadow lives on this box, transit is zero. */
  private pingCycle = 0;
  private readonly pingScratch: PlayerState[] = [];
  /** Stamp of the ping each player last received  -  the pong must echo
   *  an actually-issued stamp or it could spoof an RTT (a client sending
   *  `pong{timestamp: now}` unprompted measures rtt≈0  -  the lowball
   *  exploit through the trusted channel). */
  readonly lastPingStamp = new Map<string, number>();
  private pingTick(): void {
    if ((this.pingCycle += 1) % 10 !== 0) {return;}
    const humans = this.pingScratch;
    humans.length = 0;
    for (const p of this.players.getAllPlayers().values()) {if (!p.isBot) {humans.push(p);}}
    if (humans.length === 0) {return;}
    // Unmeasured humans jump the queue  -  the client channel stands alone
    // until the first pong lands, and join grace shouldn't outlast a
    // full round-robin sweep in a big room.
    const target = humans.find((p): boolean => !this.lastPingStamp.has(p.id))
      ?? humans[(Math.trunc(this.pingCycle / 10)) % humans.length]!;
    humans.length = 0; // scratch must not retain departed seats while the room hibernates
    const stamp = wallNow();
    this.lastPingStamp.set(target.id, stamp);
    this.healthBump('ping.sent');
    // clk: the client's clock-offset error the fireAt instrument
    // measured (+ = its serverNow runs behind true). Feeding it back
    // lets the client converge under asymmetric links where stamp+rtt/2
    // can't - re-anchored shells bind `bias x speed` short without it.
    this.sendToPlayer(target.id, { type: 'ping', timestamp: stamp,
      clk: this.moveSim.uplinkBiasOf(target.id) });
  }

  /** Flag tick  -  called from GameServer's room tick. Captures feed the
   *  same bank→teamScore→matchEnd funnel nuggets use (worth winAt/5-ish:
   *  one capture = one score point). */
  tickFlags(dt: number): void {
    const scoredBy = this.flags?.tick(dt);
    if (scoredBy) {this.score(scoredBy);}
  }

  /** Beam-intent resolution: the honest ray a Lightning tick strikes  -
   *  earliest of terrain face, wall, player capsule, or creature wins
   *  (same math as botBeam.beamContact). A creature contact also picks
   *  the chain fork; payment stays in CombatHandler. */
  beamSweep(shooterId: string, muzzle: Vec3, dir: Vec3, range: number, beam: { includeTeammates?: boolean; snapPad?: number; coneCos2?: number } = {}): BeamContact | null {
    const { includeTeammates = false, snapPad, coneCos2 } = beam;
    // One cast for every authority shape  -  rooms resolve the
    // same rays through shared beamSweep.ts.
    return beamSweepRay({
      players: this.players, field: this.field,
      solids: this.projectiles.solidColliders,
      dynSolids: this.deployables.hullCols,
      ballSim: this.ballSim, creatureSim: this.creatureSim,
      waterDomes: (): readonly { x: number; y: number; z: number; r: number }[] => this.deployables.waterDomes(),
      transitOf: (pid): number => this.moveSim.transitOf(pid),
      transitVarOf: (pid): number => this.moveSim.transitVarOf(pid),
      hb: (key): void => this.healthBump(key),
    }, shooterId, muzzle, dir, range, { includeTeammates, snapPad, coneCos2 });
  }

  /** Any player death drops a carried flag  -  called from the damage
   *  funnel. In rabbit the same hook doubles as the flag's birth: the
   *  first corpse of the match is where the flag enters play. */
  flagCarrierDied(playerId: string): void {
    this.flags?.dropIfCarrier(playerId);
    this.flags?.spawnAtCorpse(playerId);
  }

  /** The score/kill economy  -  creature drops, powerup grants, team/FFA
   *  scoring, match-end awards. Own file (roomScore.ts) via ScoreHost. */
  readonly scoring = new RoomScore(this);
  /** Per-player FFA scoreboard  -  lives on RoomScore now; kept as the
   *  public name GameServer/tests already read. */
  get ffaScores(): Map<string, number> { return this.scoring.ffaScores; }

  /** Match lifecycle  -  clock/leader/reset funnel lives in roomMatch.ts;
   *  matchHost adapts Room's fields to the leaf interface it takes. */
  readonly matchClock: MatchClock;
  /** MessageHandler's room-facing surface  -  same lazy-callback pattern
   *  as matchHost: moveSim/matchClock/ballSim are built after `messages`,
   *  so every reference resolves at call time, not at construction. */
  /** Wire-invisible stealth predicate - smoke grant active, or masked
   *  CLOAK claim with modeled tank alive and the shoot-reveal window
   *  closed (lastFireSim is sim-ms domain). */
  cloakHiddenOf(pid: string): boolean {
    const tp = this.players.getPlayer(pid);
    return tp !== undefined
      && (simNow() < (tp.smokeUntil ?? 0)
        || ((tp.status & STATUS.CLOAK) !== 0
          && (this.moveSim.energyOf(pid) ?? 1) > 0
          && simNow() - tp.lastFireSim >= SHOOT_REVEAL_S * 1000));
  }

  /** Built in the constructor  -  field-initializer order would read
   *  mode/modeSpec before they're assigned. */
  private matchHost(): MatchHost {
    // Getters read through `self`  -  object-literal `this` would bind to
    // the literal itself (the recursion bug this fixes avoided).
    // oxlint-disable-next-line no-this-alias -- the returned literal's getters need this outer scope
    const self = this;
    return {
      room: this.name,
      mode: this.mode,
      modeSpec: this.modeSpec,
      scores: this.scores,
      ffaScores: this.scoring.ffaScores,
      getHumanCount: (): number => this.players.getHumanCount(),
      matchPlayers: (): { id: string; team?: string; kills: number; deaths: number; }[] => this.scoring.matchPlayers(),
      broadcast: (msg): void => this.broadcast(msg),
      get resultSigner(): ResultSigner | null | undefined { return self.resultSigner; },
      get mapSrc(): string | undefined { return self.mapSrc; },
      endCleanup: (): void => {
        this.flags?.reset();
        this.modeModule?.reset?.();
        this.pickups?.clear();
        this.deployables.clearAll();
        this.players.resetStats();
        // Fresh match means fresh pockets  -  held tokens don't carry over
        // (syncHeld flushes the 0s so overhead counters don't go stale).
        for (const p of this.players.getAllPlayers().values()) {p.heldTokens = 0;}
        this.scoring.syncHeld();
      },
      reshuffleBots: (): void => {
        const bots = [...this.players.getAllPlayers().values()].filter((p): boolean | undefined => p.isBot);
        if (bots.length < 2 || !this.modeSpec?.teams) {return;}
        // Fisher-Yates on botRand so harness replays stay deterministic,
        // then alternate alpha/bravo  -  sizes stay even, loyalties don't.
        for (let i = bots.length - 1; i > 0; i -= 1) {
          const j = Math.floor(botRand() * (i + 1));
          [bots[i], bots[j]] = [bots[j]!, bots[i]!];
        }
        bots.forEach((p, i): void => { p.team = i % 2 === 0 ? 'alpha' : 'bravo'; });
        for (const p of bots) {
          this.players.respawnPlayer(p.id);
          this.broadcast(eventPayload(WORLD_MODEL.player!, 'teamUpdate', 'playerId', p.id, { team: p.team! }) as ServerMessage);
        }
      },
      respawnAll: (): void => {
        for (const p of this.players.getAllPlayers().values()) {this.players.respawnPlayer(p.id);}
      },
      rotate: (): MapSpec | null => this.onRotate?.() ?? null,
      applySpec: (s): void => this.applySpec(s),
      onMatchEnd: (r): void | undefined => {
        this.dumpResults('end');
        this.onMatchEnd?.(r);
      },
      // 'match' isn't a bot id  -  nobody's actor-excluded, so every bot
      // sees the gg notice on its own think phase and the usual dice
      // decide who bothers replying. matchEnd adds the staggered
      // outcome lines on top  -  the shared chatter cooldown keeps the
      // two paths from double-speaking the same bot.
      onEnded: (w): void => { this.bots.notice('gg', 'match'); this.bots.matchEnd(w); },
      // The opener half of the beat  -  gl-hf as the round goes live.
      onStarted: (): void => { this.bots.matchStart(); },
      // Intermission godmode: the scoreboard is up but the game runs on
      //  -  blasts still shove, nobody can deal damage (Overwatch-style).
      setIntermission: (on): void => { self.players.invulnerable = on; },
    };
  }

  /** ms until the horn; 0 when the clock isn't armed. */
  matchTimeLeftMs(): number {
    return this.matchClock.timeLeftMs();
  }

  checkMatchClock(now: number): void {
    this.matchClock.tick(now);
  }

  /** Admin force-end: resolve with the current leader (or draw) and run
   *  the normal reset funnel. No-op in rooms without a mode. */
  forceEndMatch(): boolean {
    return this.matchClock.forceEnd();
  }

  endMatch(w: string): void { // public  -  ScoreHost calls it on a win
    this.matchClock.end(w);
  }

  /** Team point from a server-observed objective (flag cap, gem touch). */
  score(team: TeamId, n = 1): void {
    this.scoring.score(team, n);
  }

  /** A Room-shaped send for host interfaces  -  RoomScore echoes buffs
   *  through the same path the ctor closures use. */
  sendToPlayer(playerId: string, msg: ServerMessage): void {
    this.connections.sendToPlayer(playerId, msg);
  }

  // Combat noise  -  a short-lived ring of recent loud events (shots,
  // blasts). Bots "hear" these without LOS, which produces emergent
  // scouting: a fight across the map attracts attention.
  private noises: { pos: Vec3; at: number }[] = [];
  private static NOISE_TTL = NOISE_TTL_MS; // old noise fades
  private static NOISE_MAX = 24;

  /** Every broadcast carrying a firing position is audible. */
  broadcast(msg: Parameters<ConnectionManager['broadcast']>[0], exclude?: string): void {
    const t = (msg as { type?: string }).type;
    if (t === 'projectileCreated' || t === 'playerShot') {
      // Hitscan relays carry `pos` (server-stamped), spawns carry `position`.
      const m = msg as { position?: Vec3; pos?: Vec3 };
      const pos = m.position ?? m.pos;
      if (pos) {this.pushNoise(pos);}
    }
    this.connections.broadcast(msg, exclude);
  }

  /** Blasts detonate server-side without a broadcast position  -  the sim
   *  reports them here so bots hear explosions as well as muzzle fire. */
  pushNoise(pos: Vec3): void {
    const now = simNow();
    while (this.noises.length > 0 && now - this.noises[0]!.at > Room.NOISE_TTL) {this.noises.shift();}
    this.noises.push({ pos: Object.assign({}, pos), at: now });
    if (this.noises.length > Room.NOISE_MAX) {this.noises.shift();}
    this.influence.splat(pos, 'opportunity', 0.4);
  }

  /** Recent noise positions within earshot of pos (no LOS required). */
  noisesNear(pos: Vec3, radius: number): Vec3[] {
    const now = simNow();
    const out: Vec3[] = [];
    for (const n of this.noises) {
      if (now - n.at > Room.NOISE_TTL) {continue;}
      const dx = n.pos.x - pos.x, dy = n.pos.y - pos.y, dz = n.pos.z - pos.z;
      if (dx * dx + dy * dy + dz * dz <= radius * radius) {out.push(n.pos);}
    }
    return out;
  }

  playerCount(): number {
    return this.players.getPlayerCount();
  }

  socketOf(playerId: string): ServerWebSocket<WebSocketData> | undefined {
    return this.connections.getConnection(playerId);
  }

  /** Nothing left to serve: no humans, no grace-period ghosts. Bots don't
   *  keep a match alive  -  they exist to serve the humans in it.
   *  A pending terrainReady means a join is deferred on the map load  -
   *  the seat hasn't registered yet, so the room reads "empty" and the
   *  sweep would dispose it mid-join, seating the joiner into a dead
   *  Room that's gone from gs.rooms (the zombie-seat soak bug: join
   *  burst lands, then no ticks/events/keepalives ever). */
  get empty(): boolean {
    return this.players.getHumanCount() === 0 && (this.sessions?.graceInRoom(this.name) ?? 0) === 0
      && this.spectators.size === 0 && this.terrainReady == null;
  }

  /** Seat cap: spec override (a 1v1 duel is 2) or the process-wide budget.
   *  Read off spec so a rotation applySpec re-caps without a field copy. */
  get maxPlayers(): number { return this.spec.maxPlayers ?? CONFIG.maxPlayers; }

  /** Standing lobby  -  minted at boot, exempt from the empty-room sweep.
   *  Hibernates while empty; spec-tracked so a rotation drops the flag
   *  with the spec that carried it. */
  get standing(): boolean { return this.spec.standing === true; }

  /** Balance pick: smallest team gets the newcomer. FFA modes return
   *  undefined. Split from assignTeam so GameServer can pass the pick to
   *  addPlayer  -  the join spawn itself is then already team-aware. */
  nextTeam(): TeamId | undefined {
    if (!this.modeSpec?.teams) {return undefined;}
    let alpha = 0, bravo = 0;
    for (const p of this.players.getAllPlayers().values()) {
      if (p.team === 'alpha') {alpha += 1;}
      else if (p.team === 'bravo') {bravo += 1;}
    }
    return pickTeam({ alpha, bravo });
  }

  /** Human join pick: humans-vs-humans first  -  nobody wants to be the
   *  second human stacked onto the side that already has one  -  then
   *  total size. Bots keep nextTeam; they don't read the human column. */
  nextHumanTeam(): TeamId | undefined {
    if (!this.modeSpec?.teams) {return undefined;}
    let aH = 0, bH = 0, aT = 0, bT = 0;
    for (const p of this.players.getAllPlayers().values()) {
      if (p.team === 'alpha') {aT += 1; if (!p.isBot) {aH += 1;}}
      else if (p.team === 'bravo') {bT += 1; if (!p.isBot) {bH += 1;}}
    }
    if (aH !== bH) {return aH < bH ? 'alpha' : 'bravo';}
    return pickTeam({ alpha: aT, bravo: bT });
  }

  /** Balance join for players added without a team (server bots populate
   *  this way). */
  assignTeam(player: PlayerState): void {
    player.team ??= this.nextTeam();
  }

  /** Admin hot-reload: swap in a re-read map spec without restarting the
   *  room. Mode stays locked (a mode change mid-match would invalidate
   *  scores/teams)  -  everything layout-side applies live: spawn points,
   *  structures, arena, ball mix/population, bot fill. Clients get a
   *  mapUpdate broadcast to rebuild their geometry. */
  applySpec(spec: MapSpec): void {
    dropHullBoxCache(); dropHullTriCache(); // a spec reload is a full re-read - rebaked hulls included
    const terrainChanged = spec.terrain !== this.spec.terrain || spec.heightScale !== this.spec.heightScale || spec.tileSize !== this.spec.tileSize;
    if (spec.tileSize !== this.spec.tileSize) {this.influence.resize(spec.tileSize ?? HM_WORLD_SCALE);}
    this.spec = spec;
    this.applySpecSeating(spec);
    this.applySpecPops(spec);
    // Players must follow the swap too: applySpecPops sets ballSim.killY,
    // but the move sim's plane is what ends a fall. Without this a room
    // swapped into the sky arenas has players dropping through to the plain
    // (and a room swapped out keeps killing on the old map's plane).
    this.moveSim.setKillY(spec.killY);
    // The echo carries the merged list too  -  joiners get stand hulls in
    // their gameState structures, and combat occlusion sees the dais.
    this.messages.setMap(Object.assign({}, spec, { structures: this.structs.eff() }));
    this.structs.baseline(); // the push below is what clients hold now
    this.broadcast({
      type: 'mapUpdate',
      mapName: spec.name ?? (this.mapSrc || undefined),
      bases: spec.bases,
      structures: this.structs.eff(),
      arena: spec.arena ?? null,
      killY: spec.killY,
      ambient: spec.ambient,
      spawns: this.players.spawnPoints ?? undefined,
      teamSpawns: this.players.teamSpawns ?? undefined,
      terrain: spec.terrain,
      heightScale: spec.heightScale,
      tileSize: spec.tileSize,
      fog: spec.fog,
      water: spec.water,
      terrainTex: spec.terrainTex,
      terrainPreset: spec.terrainPreset,
      sky: spec.sky,
      clouds: spec.clouds,
      skin: spec.skin,
      weather: spec.weather,
      atmosphere: spec.atmosphere,
      interiors: spec.interiors,
    });
    // Rotate the sims' heightfield WITH the broadcast  -  clients rebuild on
    // mapUpdate; a sim still running the old field disagrees about where
    // the ground is for the entire match.
    if (terrainChanged) {this.onTerrain?.(spec);}
    this.retuneBots(spec.bots ?? 0);
  }

  /** Spawn pools + seating: mode module re-stamps AFTER the spec-side
   *  pools land  -  a module that owns spawning (conquest's node rings)
   *  must win over authored spheres or a rotation would silently revert
   *  to flat-map seating. */
  private applySpecSeating(spec: MapSpec): void {
    if (spec.spawns) {this.players.spawnPoints = spec.spawns;}
    this.players.teamSpawns = this.mode === 'ctf' ? (spec.teamSpawns ?? null) : null;
    this.modeModule?.onSpec?.(spec);
    this.structs.attach(); // merged authored + stand hulls; refreshFlagHomes re-runs it post-snap
    // Bases can move with a new spec  -  re-snap homes (no update push: the
    // mapUpdate broadcast carries the post-snap list). If the terrain is
    // also rotating the attach below corrects them once it lands.
    this.refreshFlagHomes(false);
  }

  /** Ball/creature population pools for the swapped spec. */
  private applySpecPops(spec: MapSpec): void {
    if (this.mods.noBalls === true) {this.ballSim.population = { base: 0, perPlayer: 0, max: 0 };}
    else if (spec.balls) {this.ballSim.population = spec.balls;}
    if (spec.ballMix) {this.ballSim.ballMix = spec.ballMix;}
    this.ballSim.killY = spec.killY ?? -Infinity;
    this.creatureSim.pops = this.mods.noCreatures === true ? {} : (spec.creatures ?? {});
    this.creatureSim.colliders = this.ballSim.colliders;
  }

  /** Bot seats deferred at ctor (factory rooms wait out the async
   *  terrain load so the pick lifts against the real field)  -  populate
   *  once the attach lands. No-op when nothing was deferred. */
  populateDeferredBots(): void {
    const n = Math.max(0, this.pendingBots - this.bots.count);
    this.pendingBots = 0;
    if (n > 0) {this.bots.populate(n);}
  }
  private pendingBots = 0;

  /** Top up / retire bots toward a spec's bot count (admin reload). */
  private retuneBots(want: number): void {
    if (this.bots.count < want) { this.bots.populate(want - this.bots.count); return; }
    if (this.bots.count <= want) {return;}
    let excess = this.bots.count - want;
    // Snapshot first  -  removePlayerCompletely mutates the map we're walking.
    // oxlint-disable-next-line no-useless-spread
    for (const p of [...this.players.getAllPlayers().values()]) {
      if (excess <= 0) {break;}
      if (!p.isBot) {continue;}
      this.removePlayerCompletely(p.id, 'adminReload', (): void => { return; });
excess -= 1;
    }
  }

  /** Match-results dump: one JSON per end/close so balance reads come
   *  from a pile of real outcomes (map, mode, scores, per-seat kills/
   *  deaths/class/rung/skill/econ). Best-effort - a dump failure can
   *  never take a live room down with it. */
  dumpResults(reason: string, demoPath?: string): void {
    try {
      // A match end inside a still-running room gets its own flush -
      // without it the demo only lands at dispose and "every game"
      // really means "every teardown".
      let demo = demoPath;
      if (reason === 'end' && !demo && this.demo && process.env.FPS_DEMO) {
        demo = this.demo.flush(process.env.FPS_DEMO, 'end');
      }
      writeMatchResult(collectServerResult(this, reason, {
        demo,
        skillOf: (id): unknown => this.bots?.skillOf?.(id),
        econOf: (id): unknown => this.moveSim?.econOf?.(id),
        locoOf: (id): unknown => this.bots?.watchdog?.statsOf?.(id),
      }));
    } catch (error) {
      logger.warn('match-results dump failed', { room: this.name, err: String(error) });
    }
  }

  dispose(): void {
    this.ballSim.stop();
    this.creatureSim.stop();
    this.messages.dispose();
    let demoPath: string | undefined;
    if (this.demo && process.env.FPS_DEMO) {
      try {
        demoPath = this.demo.flush(process.env.FPS_DEMO);
        logger.info('server demo written', { room: this.name, path: demoPath });
      } catch (error) {
        logger.warn('server demo flush failed', { room: this.name, err: String(error) });
      }
    }
    this.dumpResults('close', demoPath);
  }

  /** Full teardown  -  every store moves together or a slot/token leaks. */
  removePlayerCompletely(playerId: string, reason: string, log: (m: string, o?: object) => void): void {
    // Bot cleanup funnels here too  -  callers other than retire/adminReload
    // (idle reap on a hibernating room, future teardown paths) used to
    // leave the brain keyed on a gone player forever. Idempotent: retire
    // already untracked before reaching this.
    const wasBot = this.players.getPlayer(playerId)?.isBot;
    if (wasBot) {this.bots.untrack(playerId);}
    // A carrier leaving drops the flag  -  same rule as dying with it.
    this.flagCarrierDied(playerId);
    this.deployables.clearOwner(playerId);
    this.projectiles.clearOwner(playerId);
    // Headhunt: a carrier leaving scatters their held tokens where they
    // stood  -  same rule as dying with them, minus the corpse bounty.
    if (this.mode === 'headhunt') {
      const leaver = this.players.getPlayer(playerId);
      if (leaver && leaver.heldTokens > 0) {
        for (const val of decomposeTokens(leaver.heldTokens)) {
          this.pickups?.spawn({
            x: leaver.position.x + (this.rng() - 0.5) * 3,
            y: leaver.position.y,
            z: leaver.position.z + (this.rng() - 0.5) * 3,
          }, 'token', { val });
        }
        leaver.heldTokens = 0;
      }
    }
    this.players.removePlayer(playerId);
    this.scoring.dropPlayer(playerId);
    this.messages.onPlayerRemoved(playerId);
    this.sessionTokens.delete(playerId);
    this.reclaimShields.delete(playerId);
    // Removal-without-disconnect paths (kick, idle reap, bot retire)
    // never hit the onClose cleanup  -  the limiter's per-player buckets
    // would sit in this room's map for its life.
    this.rateLimiter.removePlayer(playerId);
    // A pending grace timer is part of the player's teardown: kick/room
    // hop/admin removal during the window would otherwise leave a zombie
    // timer that re-runs this whole funnel later (double playerLeft,
    // double leaves count  -  or worse, tearing down a rejoined player).
    // Terminating here (not only in GameServer's wrapper) keeps the funnel
    // complete when the room is driven directly  -  the session's armed
    // countdown dies with its transition to reaped.
    this.sessions?.terminate(playerId, reason);
    // Retire the wire id: the u16 space wraps at 65536 and a monotonic
    // mint would eventually alias live bindings. Retired ids are reissued
    // only after a reorder-safe quiet window (tickRecords mint), and the
    // remove edge lets clients drop the stale binding now.
    const wid = this.wireIds.get(playerId);
    if (wid !== undefined) {
      this.wireIds.delete(playerId);
      this.widToId.delete(wid);
      this.wireIdRetired.set(wid, wallNow());
      this.v4Last.delete(wid);
      this.connections.broadcast({ type: 'wireIds', add: {}, remove: [wid] });
    }
    this.admitPending.delete(playerId);
    for (const q of this.admitPending.values()) {q.delete(playerId);}
    this.lastSentPositions.delete(playerId);
    this.chatPace.delete(playerId);
    this.connections.broadcast(verbPayload(WORLD_MODEL.player!, 'gone', 'playerId', playerId, { serverMs: this.tickSeq * SERVER_TICK_MS }) as ServerMessage);
    this.balanceTeams();
    log('Player removed', { room: this.name, playerId, reason, remaining: this.playerCount() });
  }

  /** Even out team sizes after a departure by moving bots to the short
   *  side. Bots absorb the swing because flipping a human mid-match is
   *  hostile; a bot doesn't care which jersey it's wearing. No-op in
   *  non-team modes and when the delta is ≤1 (already balanced). */
  balanceTeams(): void {
    if (!this.modeSpec?.teams) {return;}
    const counts = this.players.teamCounts();
    const [big, small] =
      counts.alpha >= counts.bravo
        ? (['alpha', 'bravo'] as const)
        : (['bravo', 'alpha'] as const);
    if (counts[big] - counts[small] < 2) {return;}
    // Dead bots first  -  a corpse's team swap lands on its respawn, so the
    // flip is invisible. Only the bottom quartile is eligible: the team's
    // star mid-carry shouldn't vanish into the enemy jersey.
    const bots = [...this.players.getAllPlayers().values()]
      .filter((p): boolean => p.team === big && Boolean(p.isBot))
      .toSorted((a, b): number => Number(b.isDead) - Number(a.isDead) || (a.kills - a.deaths) - (b.kills - b.deaths));
    const pool = Math.max(1, Math.ceil(bots.length * 0.4));
    for (const p of bots.slice(0, pool)) {
      if (counts[big] - counts[small] < 2) {break;}
      // A flipped carrier would hold the flag in 'carried' forever  -
      // tickCarried requires carrier.team !== flag.team, and the bot's
      // new own-team can't grab or return it. Drop it at their feet.
      this.flagCarrierDied(p.id);
      this.players.setTeam(p.id, small);
      this.moveSim.setTeam(p.id, small);
      this.broadcast(eventPayload(WORLD_MODEL.player!, 'teamUpdate', 'playerId', p.id, { team: small }) as ServerMessage);
counts[big] -= 1;
counts[small] += 1;
    }
    // A flipped carrier's tokens change sides  -  resync the live sums.
    this.scoring.syncHeld();
  }
}

