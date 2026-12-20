import type { PlayerState, Vec3, Rotation, GameStatePlayer } from './types.ts';
import { CONFIG } from './config.ts';
import { logger } from './logger.ts';
import { STATUS } from '../../shared/status.ts';
import { perkMods, effectiveResist } from '../../shared/perks.ts';
import { CLASS_STATS } from '../../shared/botClasses.ts';
import { POWERUP } from '../../shared/pickups.ts';
import { BELT_MAX } from '../../shared/weapons.ts';
import { ENERGY } from '../../shared/movement.ts';
import { WORLD_MODEL, rosterRow } from '../../shared/worldModel.ts';
import { SpawnPicker } from './spawnPicker.ts';
import type { SpawnPoint } from '../../shared/mapSpec.ts';
import type { TeamId } from '../../shared/teams.ts';
import { SPAWN_PROTECT_MS } from '../../shared/constants.ts';
import { simNow, simMs } from './simClock.ts';
import { inv, invEq } from '../../shared/invariants.ts';
import { wallNow, wallMs } from './wallClock.ts';
import { ConnectionManager } from './ConnectionManager.ts';

let internalIdCounter = 0;

function nextInternalId(): string {
  return `${wallNow()}_${(internalIdCounter += 1)}`;
}

export class PlayerManager {
  private players: Map<string, PlayerState> = new Map();
  /** Cap timer per held seat - READY_HOLD_MS was declared but never
   *  enforced, so resync churn could re-hold a seat faster than 'ready'
   *  released it and wedge the player dead/off-spawn forever. The cap
   *  makes "held forever" impossible by construction. */
  private holdCaps: Map<string, ReturnType<typeof setTimeout>> = new Map();
  /** Room wires the ready funnel so a capped hold releases through the
   *  same path as a real 'ready' (dead seats re-arm their respawn). */
  holdCapRelease?: (playerId: string) => void;
  // Kept as a counter, not a scan - Room.empty asks every room every tick.
  private humans = 0;
  /** Spawn anchors - map specs override, default is the config ring. */
  spawnPoints: SpawnPoint[] | null = null;
  /** Highest interior floor at (x,z) - undefined when the map has no
   *  triangle bake. Spawn scatter rejects points under interior cover:
   *  ring scatters are open-field semantics, and a spawn inside a
   *  sealed interior is a trap. */
  interiorTopAt: ((x: number, z: number) => number) | null = null;
  interiorTrappedAt: ((x: number, y: number, z: number) => boolean) | null = null;
  /** Team-owned spawn spheres from the map spec - when set, team members
   *  spawn inside their own sphere volumes (T2 SpawnSphere semantics). */
  teamSpawns: { alpha?: SpawnPoint[]; bravo?: SpawnPoint[] } | null = null;
  /** Spawn jitter source - Room wires its seeded rng so soaks/tests can
   *  reproduce a spawn layout. */
  spawnRng: () => number = Math.random;

  /** Team home bases - when set, team members spawn near their own flag
   *  instead of the generic farthest-from-everyone ring. */
  teamBases: { alpha: Vec3; bravo: Vec3 } | null = null;

  /** Match intermission (end→reset window): nobody takes damage - the
   *  game keeps running around the pinned scoreboard, Overwatch-style.
   *  MatchClock flips this through the MatchHost hook. */
  invulnerable = false;

  /** Sink for energy burns the sim must mirror - shield soak in
   *  applyDamage burns the move shadow's modeled tank. Room wires it. */
  energyBurn?: (playerId: string, energy: number) => void;
  /** Sink for event-driven energy income the sim must mirror - Inverter
   *  hit grants top the move shadow's modeled tank. Room wires it. */
  energyGain?: (playerId: string, energy: number) => void;

  /** Ground height at (x,z) - Room wires its live heightfield. Spawn
   *  anchors are authored data: a point buried under the terrain lifts to
   *  the surface instead of spawning a player inside the ground. */
  groundAt?: (x: number, z: number) => number;

  /** Room wires the bot roster here - posted roles get a strong pull
   *  toward the home sphere so they respawn at the stand they're meant
   *  to hold. Must return undefined (not 0) for unaffiliated ids - the
   *  picker's `homeBias ?? (teamPool ? 0 : 2)` fallback only engages on
   *  undefined, and humans rely on that own-base pull on maps that ship
   *  a flat `spawns` list (bastion: the flat-pool foe-clearance pick
   *  once dropped joins on the far base). */
  spawnHomeBias?: (playerId: string) => number | undefined;
  /** A tasked member's job position - when set, spawn scoring pulls
   *  toward the task instead of the home sphere (a wave member who
   *  respawns at base just re-runs the lethal transit). */
  spawnObjective?: (playerId: string) => { pos: Vec3; w: number } | null;

  private readonly spawnPicker = new SpawnPicker({
    players: (): Map<string, PlayerState> => this.players,
    spawnPoints: (): SpawnPoint[] | null => this.spawnPoints,
    teamSpawns: (): { alpha?: SpawnPoint[]; bravo?: SpawnPoint[]; } | null => this.teamSpawns,
    teamBases: (): { alpha: Vec3; bravo: Vec3; } | null => this.teamBases,
    homeBias: (id): number | undefined => this.spawnHomeBias?.(id),
    objective: (id): { pos: Vec3; w: number; } | null => this.spawnObjective?.(id) ?? null,
    groundAt: (): ((x: number, z: number) => number) | undefined => this.groundAt,
    interiorTopAt: (): ((x: number, z: number) => number) | undefined => this.interiorTopAt ?? undefined,
    interiorTrappedAt: (): ((x: number, y: number, z: number) => boolean) | undefined => this.interiorTrappedAt ?? undefined,
    rng: (): number => this.spawnRng(),
  });

  addPlayer(playerId: string, team?: TeamId, perk = 'none', armorClass = 'medium', isBot = false, perk2 = 'none'): PlayerState {
    const picked = this.spawnPicker.pick(playerId, team);
    // NaN pick = invisible player server-wide (clients drop its rows) - 
    // a mid-map drop beats a spawn that broadcasts nothing.
    const spawn = Number.isFinite(picked.x + picked.y + picked.z)
      ? picked : { x: 0, y: 50, z: 0 };
    const cls = armorClass === 'light' || armorClass === 'heavy' ? armorClass : 'medium';
    const maxHealth = CONFIG.playerMaxHealth + perkMods(perk, perk2).maxHealth + CLASS_STATS[cls].maxHealth;

    const player: PlayerState = {
      id: playerId,
      internalId: nextInternalId(),
      position: Object.assign({}, spawn),
      rotation: { yaw: 0, pitch: 0 },
      velocity: { x: 0, y: 0, z: 0 },
      health: maxHealth,
      perk,
      perk2,
      armorClass: cls,
      maxHealth,
      isDead: false,
      team,
      kills: 0,
      deaths: 0,
      streak: 0,
      lastSeen: wallNow(),
      pendingRespawn: false,
      lastSeq: 0,
      lastValidPosition: Object.assign({}, spawn),
      lastValidVelocity: { x: 0, y: 0, z: 0 },
      lastValidRotation: { yaw: 0, pitch: 0 },
      hasReceivedPosition: false,
      joinAnnounced: false,
      lastPosCheckTime: wallMs(0),
      lastPosCheckPos: Object.assign({}, spawn),
      consecutiveRejects: 0,
      correctionGraceUntil: wallMs(0),
      ping: 0,
      skiing: 0,
      jetting: 0,
      moveF: 0,
      moveR: 0,
      moveJump: 0,
      moveSprint: 0,
      status: 0,
      lastFireSim: simMs(-Infinity),
      history: [],
      forceSendUntil: wallMs(0),
      protectedUntil: simMs(simNow() + SPAWN_PROTECT_MS),
      healCredit: 0,
      beltCharges: BELT_MAX,
      ammoPool: new Map(),
      heldTokens: 0,
      beltAcc: 0,
      armor: 0,
      regenUntil: simMs(0),
      ddUntil: simMs(0),
      shieldUntil: simMs(0),
      empUntil: simMs(0),
      smokeUntil: simMs(0),
      lastDamageAt: simMs(simNow()), // spawn counts as the ramp's t=0
      charge: 0,
      chargeT: 0,
      chargeEchoed: 0,
      chargeEchoAt: wallMs(0),
      healthEchoAt: wallMs(0),
      ammoEchoAt: wallMs(0),
      ammoDebitLog: new Map(),
      bloom: 0,
      bloomAt: 0,
      bloomSeq: 0,
    };

    // Bots stamp p.isBot after this returns - the counter must key on
    // the join call's own answer, not the field's late arrival.
    const was = this.players.get(playerId);
    if (was) {
      // Re-seat (grace-expired reclaim, flap past the shield cap, fresh
      // socket on a stale record): the old row's wallet rides along - 
      // an F5 must never tax your tokens or your belt stock.
      player.heldTokens = was.heldTokens;
      player.beltCharges = was.beltCharges;
      player.ammoPool = was.ammoPool;
      player.bloom = was.bloom;
      player.bloomAt = was.bloomAt;
      player.bloomSeq = was.bloomSeq;
      player.kills = was.kills;
      player.deaths = was.deaths;
      player.streak = was.streak;
      // Vitals too - a re-seat is not a respawn: keep the wounds (an F5
      // can't be a free heal), capped at the fresh record's pool.
      player.health = Math.min(was.health, maxHealth);
      player.armor = was.armor;
      player.charge = was.charge;
      player.chargeT = was.chargeT;
      player.isDead = was.isDead;
    }
    if (was && !was.isBot) {this.humans -= 1;}
    if (!isBot) {this.humans += 1;}
    this.players.set(playerId, player);
    return player;
  }

  removePlayer(playerId: string): PlayerState | undefined {
    const cap = this.holdCaps.get(playerId);
    if (cap) {clearTimeout(cap); this.holdCaps.delete(playerId);}
    const player = this.players.get(playerId);
    if (player) {
      if (!player.isBot) {this.humans -= 1;}
      this.players.delete(playerId);
    }
    return player;
  }

  /** Drop the spawn shield - firing calls this; tests use it to reach
   *  the damage path without sleeping 2s. */
  breakShield(playerId: string): void {
    const p = this.players.get(playerId);
    if (p) {p.protectedUntil = simMs(0);}
  }

  /** A client that never sends 'ready' can't hold its seat off-spawn
   *  forever - the cap matches the veil's own 8s force-drop timer. */
  static readonly READY_HOLD_MS = 10_000;

  /** Hold the seat's body out of the world until the client reports
   *  ready (session veil dropped). isDead=true makes every physical
   *  funnel - applyDamage, projContact, blast shove, beams, turret
   *  targeting - skip the body for free; awaitingReady itself gates
   *  the visible channels (records, join announce, join rosters). A
   *  second call keeps the ORIGINAL snapshot - a double-reclaim must
   *  not fold the forced isDead into the saved state. */
  holdSpawn(playerId: string): void {
    const p = this.players.get(playerId);
    // Bots have no 'ready' handshake - a held bot seat wedges dead
    // forever while the sim keeps shooting (frozen body + live shots).
    if (!p || p.awaitingReady || p.isBot) {return;}
    const ar = { at: wallNow(), dead: p.isDead, hp: p.health };
    p.awaitingReady = ar;
    p.isDead = true;
    const prev = this.holdCaps.get(playerId);
    if (prev) {clearTimeout(prev);}
    const cap = setTimeout((): void => {
      this.holdCaps.delete(playerId);
      const cur = this.players.get(playerId);
      // Identity guard - a released-then-reheld seat is a NEW hold with
      // its own cap; this stale timer must not release it early.
      if (cur?.awaitingReady !== ar) {return;}
      logger.warn('ready hold force-released at cap - client never reported ready', { playerId });
      if (this.holdCapRelease) {this.holdCapRelease(playerId);}
      else {this.releaseSpawn(playerId);}
    }, PlayerManager.READY_HOLD_MS);
    this.holdCaps.set(playerId, cap);
  }

  /** Release a held body back into the world: restore the snapshotted
   *  state and re-arm a spawn shield off the RELEASE (the client is
   *  only vulnerable from the moment it can actually see/act). Returns
   *  the saved entry so callers can re-arm respawn for dead seats;
   *  undefined when the seat wasn't held - 'ready' is a no-op then. */
  releaseSpawn(playerId: string): { dead: boolean } | undefined {
    const p = this.players.get(playerId);
    const ar = p?.awaitingReady;
    if (!p || !ar) {return undefined;}
    const cap = this.holdCaps.get(playerId);
    if (cap) {clearTimeout(cap); this.holdCaps.delete(playerId);}
    p.awaitingReady = undefined;
    p.isDead = ar.dead;
    p.health = ar.hp;
    if (!ar.dead) {p.protectedUntil = simMs(simNow() + SPAWN_PROTECT_MS);}
    return { dead: ar.dead };
  }

  getPlayer(playerId: string): PlayerState | undefined {
    return this.players.get(playerId);
  }

  /** Mid-match team swap - callers broadcast teamUpdate. */
  setTeam(playerId: string, team: TeamId): void {
    const p = this.players.get(playerId);
    if (p) {p.team = team;}
  }

  /** Live player counts per team. */
  teamCounts(): { alpha: number; bravo: number } {
    let alpha = 0, bravo = 0;
    for (const p of this.players.values()) {
      if (p.team === 'alpha') {alpha += 1;}
      else if (p.team === 'bravo') {bravo += 1;}
    }
    return { alpha, bravo };
  }

  getAllPlayers(): Map<string, PlayerState> {
    return this.players;
  }

  getOtherPlayers(playerId: string): PlayerState[] {
    const others: PlayerState[] = [];
    for (const [id, p] of this.players) {
      if (id !== playerId) {
        others.push(p);
      }
    }
    return others;
  }

  getPlayerCount(): number {
    return this.players.size;
  }

  /** Humans only - server bots don't keep a match alive on their own. */
  getHumanCount(): number {
    return this.humans;
  }

  /** Active humans - a human counted only if a position claim landed
   *  inside `windowMs`. Pings/clientStats keep `lastSeen` fresh forever,
   *  so an AFK hidden tab (claims dead, keepalives live) is a seat but
   *  not a player - /rooms reports this as `active`. */
  getActiveHumanCount(windowMs: number, now = wallNow()): number {
    let n = 0;
    for (const p of this.players.values()) {
      if (!p.isBot && p.lastClaimAt !== undefined && now - p.lastClaimAt < windowMs) {n += 1;}
    }
    return n;
  }

  toGameStatePlayer(player: PlayerState): GameStatePlayer {
    return rosterRow(WORLD_MODEL.player!, 'id', player.id, {
      name: player.name,
      internalId: player.internalId,
      position: Object.assign({}, player.position),
      rotation: Object.assign({}, player.rotation),
      velocity: Object.assign({}, player.velocity),
      isDead: player.isDead,
      health: player.health,
      status: player.status,
      held: player.heldTokens || undefined,
      team: player.team,
      // Live udp volatile lane shows as '<tier>+udp' - transport stays
      // pure on the record (caps/tier-counts key on it), the composite
      // is emit-time only.
      transport: ConnectionManager.udpLive?.(player.id) ? `${player.transport ?? 'ws'}+udp` : player.transport,
      armorClass: player.armorClass,
      weapon: player.weapon, // not `||` - BoltLauncher=0 is a real weapon
      kills: player.kills,
      deaths: player.deaths,
      stale: player.stale || undefined,
    }) as unknown as GameStatePlayer;
  }

  updatePosition(playerId: string, position: Vec3, rotation: Rotation, velocity: Vec3, seq?: number): void {
    const player = this.players.get(playerId);
    // Wire boundary: a non-finite claim would poison lastValid* and the
    // broadcast for every observer - refuse it before it lands.
    if (!Number.isFinite(position.x + position.y + position.z + velocity.x + velocity.y + velocity.z + rotation.yaw + rotation.pitch)) {return;}
    // A stale/reordered report must not regress position - all lanes are
    // ordered now, but a replayed or duplicated packet would otherwise
    // teleport the player backward through plausible() checks.
    if (player && (seq === undefined || seq > player.lastSeq || player.lastSeq === 0)) {
      // Mutate in place - this is the server's hottest ingest (a spread
      // per field per report was steady GC churn); field-wise writes
      // also keep any alias of player.position coherent.
      player.position.x = position.x; player.position.y = position.y; player.position.z = position.z;
      player.rotation.yaw = rotation.yaw; player.rotation.pitch = rotation.pitch;
      player.velocity.x = velocity.x; player.velocity.y = velocity.y; player.velocity.z = velocity.z;
      // Liveness is stamped once at the message boundary - re-reading wall
      // time here would duplicate the same proof for the hottest ingest.
      if (seq !== undefined && seq > player.lastSeq) {
        player.lastSeq = seq;
        player.lastValidPosition.x = position.x; player.lastValidPosition.y = position.y; player.lastValidPosition.z = position.z;
        player.lastValidVelocity.x = velocity.x; player.lastValidVelocity.y = velocity.y; player.lastValidVelocity.z = velocity.z;
        player.lastValidRotation.yaw = rotation.yaw; player.lastValidRotation.pitch = rotation.pitch;
      }
    }
  }

  getLastSeq(playerId: string): number {
    const player = this.players.get(playerId);
    return player?.lastSeq ?? 0;
  }

  getLastValidState(playerId: string): { position: Vec3; velocity: Vec3; rotation: Rotation; seq: number } | null {
    const player = this.players.get(playerId);
    if (!player) {return null;}
    return {
      position: Object.assign({}, player.lastValidPosition),
      velocity: Object.assign({}, player.lastValidVelocity),
      rotation: Object.assign({}, player.lastValidRotation),
      seq: player.lastSeq,
    };
  }

  applyDamage(targetId: string, damage: number): { killed: boolean; newHealth: number; newArmor: number; endedStreak: number } {
    const target = this.players.get(targetId);
    if (!target || target.isDead) {
      return { killed: false, newHealth: 0, newArmor: 0, endedStreak: 0 };
    }
    if (this.invulnerable || simNow() < target.protectedUntil) {
      return { killed: false, newHealth: target.health, newArmor: target.armor, endedStreak: 0 };
    }
    // NaN damage would write NaN into health - health<=0 is never true
    // on NaN, so the player becomes unkillable AND broadcasts NaN hp.
    inv('damage-finite', Number.isFinite(damage) && damage >= 0, { id: targetId, dmg: damage });
    if (!Number.isFinite(damage) || damage < 0) {
      return { killed: false, newHealth: target.health, newArmor: target.armor, endedStreak: 0 };
    }
    // Energy shield: while the flag is up the hit routes to the player's
    // energy tank, not their health - the client drains dmg/10 energy and
    // drops the flag when the pool bottoms out (inputMove carries it).
    if (target.status & STATUS.SHIELD && !(simNow() < target.empUntil)) {
      this.energyBurn?.(targetId, damage / ENERGY.shieldDmgPerEnergy);
      return { killed: false, newHealth: target.health, newArmor: target.armor, endedStreak: 0 };
    }

    const incoming = this.computeIncoming(target, damage);
    target.lastDamageAt = simMs(simNow()); // regenerator ramp resets on any hit that lands
    const preHp = target.health;
    target.health -= incoming;
    // The pool law: THIS hit must not overshoot the pool. Seeded pools
    // (scenario fixtures, superbot, claimed records) may legitimately
    // sit over max already - only a path that PUSHES over is named.
    inv('health-in-pool', target.health <= target.maxHealth + 0.01 || preHp > target.maxHealth + 0.01,
      { id: targetId, hp: Number(target.health.toFixed(1)), max: target.maxHealth, dmg: Number(incoming.toFixed(1)) });
    if (target.health <= 0) {
      target.health = 0;
      target.isDead = true;
      target.diedAt = wallNow();
      target.status = 0; // death strips every channel - a cloaked/mending corpse is a lie
      target.skiing = 0; target.jetting = 0; // held keys die too - the wire bit can't outlive the body
      target.moveF = 0; target.moveR = 0; target.moveJump = 0; target.moveSprint = 0;
target.deaths += 1;
      // Killstreak counts the current life - deaths++ without this let
      // a dead player's wire streak keep climbing across lives. The
      // ended streak rides out on the result: applyDamage zeroes it
      // before the kill feed reads victim.streak for the callout.
      const endedStreak = target.streak;
      target.streak = 0;
      target.pendingRespawn = true;
      target.armor = 0;
      target.regenUntil = simMs(0);
      target.ddUntil = simMs(0); target.shieldUntil = simMs(0); target.empUntil = simMs(0); target.smokeUntil = simMs(0);
      // NOTE: `charge` survives the kill - applyHit pops the corpse's bank.
      return { killed: true, newHealth: 0, newArmor: 0, endedStreak };
    }

    return { killed: false, newHealth: target.health, newArmor: target.armor, endedStreak: 0 };
  }

  // Perk resist → hoard plating → timed shield → armor soak, in that
  // order. Armor pool: absorbs armorAbsorb of the hit while it lasts,
  // overflow leaks to health (100hp/100armor taking 100 → 80hp/20armor).
  private computeIncoming(target: PlayerState, damage: number): number {
    // Perk damage resist - the join-declared table owns the modifier,
    // the server applies it so the number can't be client-inflated.
    let incoming = damage * (1 - effectiveResist(perkMods(target.perk, target.perk2), target.health, target.maxHealth));
    // Hoard plating: flat -1 per `platingPer` held tokens PLUS, for the
    // Plated perk, +1 per `hpPlating` current hp - heavies on a hoard
    // shrug chip spam by design; the counter is burst. Per damage
    // INSTANCE. Min 1 keeps hits registering (feedback/killfeed live).
    const mods = perkMods(target.perk, target.perk2);
    const plating = Math.floor((target.heldTokens ?? 0) / mods.platingPer)
      + (mods.hpPlating > 0 ? Math.floor(target.health / mods.hpPlating) : 0);
    incoming = Math.max(1, incoming - plating);
    if (simNow() < target.shieldUntil) { incoming = incoming * 0.1; }
    if (target.armor > 0) {
      const soaked = Math.min(target.armor, incoming * POWERUP.armorAbsorb);
      target.armor -= soaked;
      incoming -= soaked;
    }
    return incoming;
  }

  respawnPlayer(playerId: string): { position: Vec3; rotation: Rotation; armorClass: string } | null {
    const player = this.players.get(playerId);
    // A held seat must not be revived by its own respawn timer (a dead
    // reclaimer re-arms one on reconnect) - releaseSpawn restores the
    // true dead state and the 'ready' handler re-arms the timer.
    if (!player || player.awaitingReady) {return null;}

    // Banked classUpdate - the tier swap takes effect at the new life so
    // the sim scale and HP pool change at a declared discontinuity, never
    // mid-life.
    if (player.pendingClass && player.pendingClass !== player.armorClass) {
      const cls = player.pendingClass;
      logger.warn('respawn class swap', { id: playerId, from: player.armorClass, to: cls });
      player.armorClass = cls;
      player.maxHealth = CONFIG.playerMaxHealth + perkMods(player.perk, player.perk2).maxHealth + CLASS_STATS[cls].maxHealth;
    }
    player.pendingClass = undefined;

    // Banked perkUpdate - same respawn rule: the perk's HP pool, regen,
    // and jet economy re-derive here, never mid-life.
    if ((player.pendingPerk && player.pendingPerk !== player.perk) || (player.pendingPerk2 && player.pendingPerk2 !== player.perk2)) {
      if (player.pendingPerk) {player.perk = player.pendingPerk;}
      player.perk2 = player.pendingPerk2 ?? player.perk2;
      player.maxHealth = CONFIG.playerMaxHealth + perkMods(player.perk, player.perk2).maxHealth + CLASS_STATS[player.armorClass as keyof typeof CLASS_STATS].maxHealth;
    }
    player.pendingPerk = undefined;
    player.pendingPerk2 = undefined;

    // Banked skill pick - same boundary. No stat rederivation: the skill
    // is pure identity for the skillUse gate, so the swap is one field.
    if (player.pendingSkill) {player.skill = player.pendingSkill;}
    player.pendingSkill = undefined;
    if (player.pendingMelee) {player.meleeFlavor = player.pendingMelee;}
    player.pendingMelee = undefined;

    // The refit formula is the only source of a health pool - 
    // a missing class-bonus or double-add shows up here by name.
    invEq('health-pool-formula', player.maxHealth,
      CONFIG.playerMaxHealth + perkMods(player.perk, player.perk2).maxHealth + CLASS_STATS[player.armorClass as keyof typeof CLASS_STATS].maxHealth,
      0.01, { id: playerId, cls: player.armorClass, perk: player.perk });
    // A correct formula can still yield a dead pool - a negative class
    // bonus deep enough is a spawn-kill, not a class. invEq catches
    // drift from the formula; this catches a legal-but-absurd result.
    inv('pool-positive', player.maxHealth > 0, { id: playerId, max: player.maxHealth });

    const picked = this.spawnPicker.pick(playerId, player.team);
    // Degenerate field / poisoned spot table → NaN spawn seeds a NaN
    // record whose wire rows every client drops: revive at the last
    // finite anchor instead of spawning an invisible player.
    const spawn = Number.isFinite(picked.x + picked.y + picked.z)
      ? picked : ((((((Object.assign({}, player.lastValidPosition)))))));
    player.position = Object.assign({}, spawn);
    player.rotation = { yaw: Math.atan2(-spawn.x, -spawn.z), pitch: 0 };
    player.velocity = { x: 0, y: 0, z: 0 };
    player.health = player.maxHealth;
    player.isDead = false;
    player.status = 0; // a corpse carries no channels - toggles died with them
    player.skiing = 0; player.jetting = 0; // respawn waits for a fresh inputMove - stale held bits would broadcast a ghost key until then
    player.moveF = 0; player.moveR = 0; player.moveJump = 0; player.moveSprint = 0;
    player.lastFireSim = simMs(-Infinity); // respawn is a fresh cloak, not the old one's reveal
    player.armor = 0;
    player.regenUntil = simMs(0);
    player.ddUntil = simMs(0);
    player.smokeUntil = simMs(0);
    player.lastDamageAt = simMs(simNow()); // a fresh life is a fresh ramp
    player.charge = 0;
    player.beltCharges = BELT_MAX;
    player.loadedShell = undefined; // a chambered shell dies with the body
    player.ammoPool.clear(); // absent cell = full pool - clear IS the refill
    player.ammoDebitLog.clear();
    player.bloom = 0;
    player.heldTokens = 0;
    player.beltAcc = 0;
    player.pendingRespawn = false;
    // lastSeq survives: the client's frame counter is monotone per
    // connection, and zeroing it re-opens the seq gate to stale
    // pre-death frames (seq>0) - they'd regress position to the corpse
    // spot and re-arm held keys.
    player.lastValidPosition = Object.assign({}, spawn);
    player.lastValidVelocity = { x: 0, y: 0, z: 0 };
    player.lastValidRotation = { yaw: 0, pitch: 0 };
    // World admission survives respawn: the server just placed the body
    // at a known spawn, so this is unlike initial join/menu state where
    // no in-world position truth exists yet. lastPosCheck* below still
    // re-anchors movement validation at that spawn.
    player.lastPosCheckTime = wallMs(0);
    player.lastPosCheckPos = Object.assign({}, spawn);
    // The respawn IS a server-committed teleport: the client learns of
    // it ~RTT/2 late, and reports its still-dead client emitted from
    // the corpse site in that window arrive here AFTER the reseat -
    // corpse-to-spawn distance reads as impossible speed and fires the
    // first correction of every echo storm (isofinal/isoiseq server
    // logs: 'moved 172.6m in 0.050s' hard on respawn edges). Mute the
    // plausibility judge for the same straggler window corrections use;
    // post-spawn reports measure small honest deltas from here.
    player.correctionGraceUntil = wallMs(wallNow() + CONFIG.reportGraceMs);
    player.consecutiveRejects = 0;
    // Rewind buffer: corpse-side samples must not survive the respawn -
    // hit validation and muzzle checks would rewind to the death site.
    // But the pre-death journal is not garbage: a hit in flight across
    // the death boundary rewinds to a pre-death instant, and without
    // these samples it validates against the spawn point and voids
    // (offM 60m measured in the field). Preserve it - rewindFrame only
    // consults it for fire instants before diedAt.
    player.preDeathHistory = player.history.slice();
    player.history.length = 0;
    player.history.push({ t: wallNow(), x: spawn.x, y: spawn.y, z: spawn.z, vx: 0, vy: 0, vz: 0 });
    player.protectedUntil = simMs(simNow() + SPAWN_PROTECT_MS);

    return { position: Object.assign({}, player.position), rotation: Object.assign({}, player.rotation), armorClass: player.armorClass };
  }

  /** Fresh match - wipe everyone's K/D so the journal records per-match
   *  stats, not career totals. */
  resetStats(): void {
    for (const p of this.players.values()) { p.kills = 0; p.deaths = 0; p.streak = 0; }
  }

  /** Total kills across the roster - `=== 1` exactly at a match's first kill
   *  (resetStats zeroes the table, so it can't lag a match boundary). */
  killTotal(): number {
    let n = 0;
    for (const p of this.players.values()) {n += p.kills;}
    return n;
  }

  addKill(playerId: string): void {
    const player = this.players.get(playerId);
    if (player) {
player.kills += 1;
    }
  }
}
