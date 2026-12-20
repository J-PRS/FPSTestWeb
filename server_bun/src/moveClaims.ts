import type { AimGhostReport, ClientMessage, ServerMessage, Vec3, PlayerState } from './types.ts';
import type { PlayerManager } from './PlayerManager.ts';
import { WORLD_MODEL, eventPayload } from '../../shared/worldModel.ts';
import { logger } from './logger.ts';
import { CONFIG } from './config.ts';
import { pushRewindSample } from './rewind.ts';
import { wallNow , wallMs, type WallMs } from './wallClock.ts';
import { CLIENT_STATUS_MASK } from '../../shared/status.ts';
import { inv } from '../../shared/invariants.ts';
import { AIM_GHOST_SHOT_MS } from './aimGhostPolicy.ts';
import { expandPaintStamp } from './paintStamp.ts';

// Movement-claim family - position reports, declared teleports, and the
// plausibility judge that guards them. Split from MessageHandler so the
// dispatch surface stays a routing table; all room/sim hooks arrive
// through the host surface below.

export interface MoveHost {
  playerManager: PlayerManager;
  sendToPlayer(playerId: string, msg: ServerMessage): void;
  broadcast(msg: ServerMessage, excludePlayerId?: string): void;
  hb(key: string, n?: number): void;
  hbMax(key: string, v: number): void;
  /** Room-side announce gate - first position report broadcasts join. */
  announceIfInWorld(player: PlayerState): void;
  moveAuthority(): boolean;
  /** Held input riding the volatile position stream - a superseding
   *  datagram-style input path next to the change-only inputMove
   *  edges: seq-ungated (monotonicity is enforced by the position
   *  seq gate at the call site), so a lost frame costs nothing. */
  moveInput?(playerId: string, input: { forward: number; right: number; jump: number; ski: number; jet?: number }, status?: number, seq?: number, ageMs?: number, fireAt?: number): boolean | void;
  /** Highest inputMove edge seq consumed so far - held-state frames
   *  older than it must not resurrect a released key. */
  inputSeqOf?(playerId: string): number;
  moveReport(playerId: string, pos: Vec3, yaw: number, vel?: Vec3, inputSeq?: number, rttMs?: number):
    { pos: Vec3; vel: Vec3; inputSeq: number; onGround: boolean } | null;
  moveResync(playerId: string, pos: Vec3, yaw: number): void;
  moveMute(playerId: string): void;
  /** Wire-invisible cloak: position-bearing relays must not leak to
   *  non-teammates while this holds (same predicate as tickRecords). */
  cloakHidden?(playerId: string): boolean;
  /** Drawn-ghost reports carry a u16 wireId - resolves back to a seat. */
  idOfWid?(wid: number): string | undefined;
  /** Fresh drawn-ghost report arrived: retroactively test the reporter's
   *  live shells whose flight may already have swept past the drawn body. */
  ghostSweep?(playerId: string, victimId: string, pt: Vec3): void;
}

export class MoveClaims {
  /** Declared-warp cadence - TL beacons are ≥4s apart (TL_COOLDOWN),
   *  joins/respawns are one-offs, so 3s leaves every legal warp free
   *  while a teleport-spam client eats plausibility corrections instead
   *  of free relocation. */
  private lastTeleport = new Map<string, number>();
  /** Throttles the offender-facing warn - a spamming client would otherwise
   *  receive a serverWarn per claim, the same log-IO flood shape the
   *  invalid-message throttle covers. */
  private lastTeleportWarn = new Map<string, number>();

  constructor(private h: MoveHost) {}

  dropPlayer(playerId: string): void {
    this.lastTeleport.delete(playerId);
    this.lastTeleportWarn.delete(playerId);
  }

  handlePosition(playerId: string, msg: Extract<ClientMessage, { type: 'position' }>): void {
    const player = this.h.playerManager.getPlayer(playerId);
    if (!player) {return;}

    const now = wallNow();
    // Liveness stamps on ANY well-formed report - a seq-regressed or
    // plausibility-rejected client is still connected; gating lastSeen
    // inside the judge gates idle-reaps an actively-talking player.
    if (!player.isDead) {player.lastSeen = now; player.lastClaimAt = now;}
    // Shot-exact paint evidence is causal one-shot truth riding a position
    // carrier; unlike movement state it does not go stale when a newer frame
    // wins, and a shooter trading death before the report arrives does not
    // erase what their screen already painted. Unlabeled crosshair aim stays
    // behind the seq gate because it is state-like presence evidence.
    if (msg.aim?.shot !== undefined) {
      this.h.hb('shot.exactPaintRx');
      this.noteGhost(playerId, player, msg.aim, now);
    }
    if (player.isDead) {return;} // corpse movement/input is noise; only the causal evidence above survives
    // Seq-stale stragglers die here, before they can measure. The
    // echo-loop primer: a position frame emitted just before death
    // lands AFTER the respawn reseat (lastSeq survives respawn by
    // design, but only updatePosition consulted it - downstream of the
    // measurement). Corpse-side coordinates diffed against the fresh
    // spawn anchor read as 150-200m of impossible speed, firing the
    // first correction of every echo storm (server logs: 'moved 172.6m
    // in 0.050s' with no prior corrections). updatePosition already
    // drops these; the measurement and the input carry must not see
    // them either - a stale frame would also re-arm held keys.
    if (msg.seq !== undefined && player.lastSeq !== 0 && msg.seq <= player.lastSeq) {return;}
    if (!this.plausible(playerId, player, msg, now)) {return;}

    this.carryInput(playerId, player, msg, now);

    const simTruth = this.h.moveReport(playerId, msg.position, msg.rotation.yaw, msg.velocity, msg.inputSeq, msg.ping);

    if (this.h.moveAuthority()) {
      this.applyAuthority(playerId, player, msg, simTruth, now);
      return;
    }

    // Judge mode: divergence is an anti-cheat SIGNAL, never a correction.
    // The shadow sim replays snapshot inputs at fixed ticks while the
    // client integrates per-frame - honest play drifts past tolerance
    // routinely, and snapping the client on sim drift IS the warp
    // players feel. reconcile() still counts divergences for kicks;
    // the client's own report stays truth (as updatePosition applies).
    this.h.playerManager.updatePosition(playerId, msg.position, msg.rotation, msg.velocity, msg.seq);
    player.hasReceivedPosition = true;
    this.h.announceIfInWorld(player);
    if (msg.ping !== undefined) {player.ping = Math.min(Math.max(1, msg.ping), 2000);}
    pushRewindSample(player, now);
    // Don't broadcast immediately - batched in tickUpdate
  }

  /** Held input rides the volatile frame - the superseding-stream
   *  input path. Two gates: the position seq must be the newest seen
   *  (an unordered older frame must not resurrect a released key),
   *  and the frame's inputSeq must cover the newest edge already
   *  consumed (a frame encoded BEFORE an edge left the client can
   *  otherwise rewind the input that edge just set). Keep the player's
   *  status channel: held frames carry no status bits. */
  private carryInput(playerId: string, player: PlayerState, msg: Extract<ClientMessage, { type: 'position' }>, now: WallMs): void {
    if (msg.input !== undefined && msg.seq !== undefined && msg.seq > player.lastSeq
        && (msg.inputSeq === undefined || msg.inputSeq >= (this.h.inputSeqOf?.(playerId) ?? -1))) {
      this.h.moveInput?.(playerId, msg.input, player.status & CLIENT_STATUS_MASK);
      carryHeldKeys(player, msg.input);
    }

    // inputSeq (not the frame seq) anchors the probe: it's the count of
    // inputMove events the client had consumed when it took this snapshot.
    // msg.ping is the client's own RTT measure riding this frame - the
    // judge credits it as link-transit staleness (see moveJudge).
    if (msg.aim !== undefined && msg.aim.shot === undefined) {this.noteGhost(playerId, player, msg.aim, now);}
  }

  /** Drawn-ghost report: the shooter's rendered position of the remote
   *  under its crosshair. Unknown/self wids drop; stale reports age
   *  out at read time in projContact. */
  private noteGhost(playerId: string, player: PlayerState, aim: NonNullable<Extract<ClientMessage, { type: 'position' }>['aim']>, now: WallMs): void {
    const aimId = this.h.idOfWid?.(aim.wid);
    if (aimId === undefined || aimId === playerId) {
      this.noteExactWidMiss(aim);
      return;
    }
    // Binary-lane paint stamps arrive truncated to u32 ms (the wire tail
    // is 4 bytes, epoch ms needs more) - re-expand against the receive
    // time: the stamp is always within seconds of now, so the modular
    // delta picks the right epoch exactly. JSON-lane full stamps (dev)
    // are already epoch-sized and pass through untouched.
    if (aim.pt !== undefined && aim.pt < 4_294_967_296) {
      aim.pt = expandPaintStamp(aim.pt, now);
    }
    let g = player.aimGhosts;
    if (g === undefined) {g = new Map(); player.aimGhosts = g;}
    const pt = aim.pt === undefined ? {} : { pt: aim.pt };
    const shot = aim.shot === undefined ? {} : { shot: aim.shot };
    const viewLag = aim.viewLagMs === undefined ? {} : { viewLagMs: aim.viewLagMs };
    this.noteViewLagCensus(aim);
    const row = { x: aim.x, y: aim.y, z: aim.z, at: now, direct: aim.d === 1, ...pt, ...shot, ...viewLag };
    g.set(aimId, row);
    this.noteShotGhost(player, aimId, row, now);
    // Reports past the read window credit nothing - prune lazily.
    if (g.size > 8) {for (const [k, v] of g) {if (now - v.at > 2000) {g.delete(k);}}}
    this.noteExactSweep(aim);
    this.h.ghostSweep?.(playerId, aimId, aim);
  }

  private noteViewLagCensus(aim: NonNullable<Extract<ClientMessage, { type: 'position' }>['aim']>): void {
    if (aim.shot === undefined) {return;}
    if (aim.viewLagMs === undefined) {this.h.hb('shot.viewLagMissing');}
    else {this.h.hb('shot.viewLagSumMs', aim.viewLagMs); this.h.hb('shot.viewLagN');}
  }

  private noteExactWidMiss(aim: NonNullable<Extract<ClientMessage, { type: 'position' }>['aim']>): void {
    if (aim.shot !== undefined) {this.h.hb('shot.exactPaintWidMiss');}
  }

  private noteExactSweep(aim: NonNullable<Extract<ClientMessage, { type: 'position' }>['aim']>): void {
    if (aim.shot !== undefined) {this.h.hb('shot.exactPaintSweep');}
  }

  private noteShotGhost(player: PlayerState, victimId: string, row: AimGhostReport, now: WallMs): void {
    if (row.shot === undefined) {return;}
    this.h.hb('shot.exactPaintStored');
    let sg = player.aimGhostShots;
    if (sg === undefined) {sg = new Map(); player.aimGhostShots = sg;}
    const key = `${victimId}|${row.shot}`;
    if (sg?.has(key) !== true) {this.h.hb('shot.exactPaintUnique');}
    // Refresh insertion recency as well as the timestamp: Map#set keeps a
    // re-reported key in its original slot, so cap eviction otherwise drops
    // the freshest redundant evidence first under rapid volleys.
    sg.delete(key);
    sg.set(key, row);
    // Exact reports live for long-flight shells, but they are still
    // evidence windows, not permanent state. Expire age even when the
    // player stops firing, then bound count if simultaneous shots remain.
    for (const [k, v] of sg) {if (now - v.at > AIM_GHOST_SHOT_MS) {sg.delete(k);}}
    // 2.5s at chaingun rate is ~28 exact shots; 32 covers the full
    // client evidence queue instead of dropping the oldest third early.
    while (sg.size > 32) {
      const oldest = sg.keys().next().value;
      if (oldest === undefined) {break;}
      sg.delete(oldest);
    }
  }

  /** Authority mode: the sim owns position - the report only feeds it
   *  yaw/vel hints and carries ping + liveness. Corrections still flow
   *  on divergence (tighter tolerance/throttle inside the sim). */
  private applyAuthority(playerId: string, player: PlayerState, msg: Extract<ClientMessage, { type: 'position' }>,
      simTruth: { pos: Vec3; vel: Vec3; inputSeq: number; onGround: boolean } | null, now: WallMs): void {
    if (simTruth) {
      this.h.sendToPlayer(playerId, {
        type: 'correction',
        seq: msg.seq ?? 0,
        inputSeq: simTruth.inputSeq,
        grounded: simTruth.onGround,
        position: simTruth.pos,
        velocity: simTruth.vel,
        rotation: msg.rotation,
      });
      // Reseat the plausibility anchor at the corrected position: the
      // client's next report legitimately snaps to simTruth.pos, and
      // without this the snap itself reads as a speedhack reject.
      player.lastPosCheckPos = Object.assign({}, simTruth.pos);
      this.muteJudges(player, playerId, now);
    }
    player.rotation.yaw = msg.rotation.yaw; player.rotation.pitch = msg.rotation.pitch;
    player.lastSeen = now;
    if (msg.seq !== undefined && msg.seq > player.lastSeq) {player.lastSeq = msg.seq;}
    player.hasReceivedPosition = true;
    this.h.announceIfInWorld(player);
    if (msg.ping !== undefined) {player.ping = Math.min(Math.max(1, msg.ping), 2000);}
    pushRewindSample(player, now); // player.position is sim truth
  }

  /** Cheat prevention: position plausibility. Compares CONSECUTIVE reports
   *  (lastPosCheck* updates even on reject), so a rejected position
   *  doesn't poison every subsequent check - the old version measured
   *  each new report against a stale accepted pos, spiralling into
   *  permanent rejection once a player got >threshold away.
   *  Returns false when the report is rejected (still counting up the
   *  force-accept streak); true accepts, including the >10 force-accept
   *  resync for a client persisting past corrections. */
  private plausible(playerId: string, player: PlayerState, msg: Extract<ClientMessage, { type: 'position' }>, now: number): boolean {
    // NaN math fails every comparison below - which would LOOK like a
    // reject, except the first report seeds the anchor unconditionally
    // (line ~140) and authority mode feeds the sim after this returns
    // true. One non-finite claim would poison both.
    if (!Number.isFinite(msg.position.x + msg.position.y + msg.position.z
        + (msg.velocity?.x ?? 0) + (msg.velocity?.y ?? 0) + (msg.velocity?.z ?? 0)
        + msg.rotation.yaw + msg.rotation.pitch)) {return false;}
    const dt = Math.max((now - player.lastPosCheckTime) / 1000, 0.05); // floor: bursts of queued packets report ~1ms gaps
    player.lastPosCheckTime = wallMs(now);
    if (!player.hasReceivedPosition || !player.lastPosCheckPos) {
      player.lastPosCheckPos = Object.assign({}, msg.position);
      return true;
    }
    // Field-wise anchor update - plausible() runs per position report
    // (~20Hz/player), a spread per call is steady GC churn on the
    // hottest ingest path (same class as §2.63).
    const dx = msg.position.x - player.lastPosCheckPos.x;
    const dy = msg.position.y - player.lastPosCheckPos.y;
    const dz = msg.position.z - player.lastPosCheckPos.z;
    const dist = (dx * dx + dy * dy + dz * dz) ** 0.5;
    const speed = dist / dt;
    // Grace-window anchor pollution fix (2026-12-18): reports accepted
    // under correctionGrace are pre-snap stragglers - truth from BEFORE
    // the correction the server just committed. Reseeding the anchor
    // from them puts it back on the old trajectory, so the post-snap
    // report then measures the full correction distance as fresh
    // 'speed' and the server rejects the very snap it ordered - the
    // harsh-tier correction echo loop (server log: 'moved 133.4m in
    // 0.050s'). While grace runs the anchor stays pinned at the
    // corrected position: post-snap reports measure small honest
    // deltas, stragglers stay tolerated by the grace itself.
    // Grace reseed is UNCONDITIONAL again (2026-12-18): the distance
    // gate could never catch up after a server-ordered teleport - post-
    // respawn reports cluster at the spawn and never come within 10m of
    // the pre-death anchor, so the instant grace expired the next report
    // measured the full respawn distance as fresh 'speed' and rejected
    // (isoway1f: sim == report exactly, anchor 144m behind - the client
    // was honest, the anchor was a fossil). Grace never rejects anyway,
    // so following the stream costs nothing; what matters is where the
    // anchor sits when grace ENDS, and the end-of-grace stream is the
    // post-snap trajectory. Stragglers dragging it backward mid-grace
    // is the lesser evil now that verdict-before-reseed keeps a reject
    // from poisoning anything.
    // Verdict BEFORE reseed (2026-12-18): reseeding first meant a
    // REJECTED far report dragged the anchor onto the rejected position
    // - the next legit report then measured the full snap distance
    // against the poisoned anchor and rejected too, alternating anchor
    // positions forever. That is the self-sustaining half of the echo
    // loop. Only accepted reports may move the anchor.
    const accept = this.speedVerdict(playerId, player, { dist, dt, speed }, now, msg);
    if (accept) {
      player.lastPosCheckPos.x = msg.position.x;
      player.lastPosCheckPos.y = msg.position.y;
      player.lastPosCheckPos.z = msg.position.z;
    }
    return accept;
  }

  /** Accept-or-reject verdict for one measured report delta. Rejects only
   *  genuine impossibilities: >50m in one report, or speed beyond any
   *  legit combination of skiing + knockback + jetpack. The window has
   *  to be a REAL window - position reports stream at 20Hz, so dt > ~0.5s
   *  means the report chain broke (transport blip, hidden tab, transport
   *  switch), and accumulated distance over a dead interval isn't speed
   *  evidence (34s gap -> 589m at 17m/s used to reject). Reseat the
   *  anchor and resume measuring. A correction we just sent snaps the
   *  client's reports onto sim truth - but reports emitted before the
   *  packet landed still come from the old trajectory and would all
   *  read as impossible speed, so grace mutes the check while those
   *  in-flight stragglers drain. Grace-tolerated accepts must NOT reset
   *  the reject streak: tolerated stragglers are evidence of neither
   *  compliance nor defiance, and resetting on them meant the
   *  force-accept-10 loop breaker could never trip mid-echo-storm. */
  private speedVerdict(playerId: string, player: PlayerState, m: { dist: number; dt: number; speed: number }, now: number, msg?: Extract<ClientMessage, { type: 'position' }>): boolean {
    const { dist, dt, speed } = m;
    const inGrace = now < player.correctionGraceUntil;
    if (inGrace || dt > 0.5 || (dist <= 50 && speed <= 300)) {
      if (!inGrace) {player.consecutiveRejects = 0;}
      return true;
    }
    return this.noteReject(playerId, player, m, now, msg);
  }

  // Reject bookkeeping: heartbeat, first-of-streak warn + correction,
  // then force-accept past 10 so a fighting client resyncs instead of
  // ping-ponging corrections forever.
  private noteReject(playerId: string, player: PlayerState, m: { dist: number; dt: number; speed: number }, now: number, msg?: Extract<ClientMessage, { type: 'position' }>): boolean {
    const { dist, dt, speed } = m;
    player.consecutiveRejects += 1;
    this.h.hb('posrej');
    this.h.hbMax('posrejSpeed', speed);
    // Send correction on the first reject of a streak only - no flood.
    // The warn follows the same rule: every report in a reject streak is
    // the same divergence (unique text also defeats logger burst-collapse),
    // so per-reject logging is ~20 warns/s of pure noise per offender.
    if (player.consecutiveRejects === 1) {
      // Primer forensics: the three positions that decide everything.
      // report=what the client claims now, anchor=what it is measured
      // against (last accepted), sim=server truth. If report sits near
      // sim but far from anchor, the anchor was poisoned/stale; if
      // report is far from both, the client genuinely teleported
      // (undeclared warp); respawnAge ties or clears the respawn race.
      const anchor = player.lastPosCheckPos;
      const sim = player.position;
      logger.warn(`Position rejected: ${playerId} moved ${dist.toFixed(1)}m in ${dt.toFixed(3)}s (${speed.toFixed(0)} m/s)`, {
        report: msg?.position, anchor, sim,
        reportSimGap: msg ? Math.hypot(msg.position.x - sim.x, msg.position.y - sim.y, msg.position.z - sim.z).toFixed(1) : '?',
        graceLeft: Math.max(0, player.correctionGraceUntil - wallMs(now)).toFixed(0),
      });
      const validState = this.h.playerManager.getLastValidState(playerId);
      if (validState) {
        this.h.sendToPlayer(playerId, {
          type: 'correction',
          seq: validState.seq,
          position: validState.position,
          velocity: validState.velocity,
          rotation: validState.rotation,
          // Without the input watermark the client cannot rewind-replay
          // and hard-teleports instead: maximum snap violence plus
          // guaranteed re-divergence - the echo loop's engine (every
          // campaign census shows iseq=none on these). The watermark
          // turns the snap into a coherent replay.
          inputSeq: this.h.inputSeqOf?.(playerId),
        });
        // COMMIT the anchor: reseat the check point AT the corrected
        // position. We just told the client to teleport there - its
        // post-snap report legitimately sits ~far from the rejected
        // pos we recorded above, and without this reseat it is
        // guaranteed-rejected, accumulates to the >10 force-accept,
        // flips lastValid to the far anchor, and the next correction
        // snaps the client BACK - the infinite ping-pong. One anchor,
        // one commit: either the client lands at the correction
        // (accepts immediately) or keeps fighting (rejects count up
        // to the force-accept, which then sticks).
        player.lastPosCheckPos = Object.assign({}, validState.position);
        this.muteJudges(player, playerId, now);
      }
    }
    // Client persisting past corrections (disputed knockback, lost
    // correction packet): force-accept after 10 rejects to resync
    // instead of warping the player forever.
    if (player.consecutiveRejects <= 10) {return false;}
    this.h.hb('posforce');
    logger.warn(`Position force-accepted: ${playerId} after ${player.consecutiveRejects} rejects (resync)`);
    player.consecutiveRejects = 0;
    return true;
  }

  // Declared discontinuity (warp beacon, respawn): position arrives
  // pre-accepted - reseat the plausibility anchor so the NEXT report
  // deltas from here instead of measuring a 50m jump as a speedhack.
  handleTeleport(playerId: string, msg: Extract<ClientMessage, { type: 'teleport' }>): void {
    const player = this.h.playerManager.getPlayer(playerId);
    if (!player || player.isDead) {return;}
    // lastValid* below are written directly, bypassing updatePosition's
    // finite gate - a non-finite warp claim must die here, not after.
    if (!Number.isFinite(msg.position.x + msg.position.y + msg.position.z
        + msg.velocity.x + msg.velocity.y + msg.velocity.z
        + msg.rotation.yaw + msg.rotation.pitch)) {return;}
    const now = wallNow();
    // Honor EVERY declared warp: the client already moved, so refusing
    // the reseat just recreates the warp as impossibly-fast pos reports
    // (the force-accept loop) and starves observers of the relay - the
    // drop never stopped the warp anyway. Abuse is a violation count
    // toward the same kick wiring the diverge counter feeds.
    if ((this.lastTeleport.get(playerId) ?? 0) > now) {
      this.h.hb('teleportSpam');
      // Counted, not surfaced: legit flows (resync reseat + respawn,
      // beacon + death) land inside the window honestly, so serverWarn
      // stays for connection-class notices the player can act on.
      logger.warn('teleport spam: inside cadence window - honored, counted', { playerId });
    }
    this.lastTeleport.set(playerId, now + 3000);
    // Authority mode: the shadow owns position, so a declared warp only
    // reseats where the server can explain it. Near the recorded
    // position covers resync/reconnect/respawn snaps (respawnPlayer
    // already wrote the record at the spawn). The beacon's landing is
    // client-owned, but an accepted skillUse inside the window is
    // evidence a legal warp exists. Anything else is a forged reseat:
    // honoring put the authoritative shadow wherever the claim pointed.
    // Judge mode keeps the honor-everything contract: position is
    // already client-truth there, and the force-accept resync would
    // land it anyway.
    if (this.h.moveAuthority() && this.refuseForgedReseat(playerId, player, msg, now)) {return;}
    // A declared warp landing under the floor is the same buried-body
    // seed a bad spawn is - counted, never refused (the client already
    // moved; refusing recreates the warp as impossibly-fast reports).
    const tg = this.h.playerManager.groundAt?.(msg.position.x, msg.position.z);
    inv('teleport-above-ground', tg === undefined || !Number.isFinite(tg) || msg.position.y >= tg - 0.5,
      { id: playerId, y: Number(msg.position.y.toFixed(1)), ground: tg !== undefined && Number.isFinite(tg) ? Number(tg.toFixed(1)) : 'n/a' });
    player.lastPosCheckPos = Object.assign({}, msg.position);
    player.lastPosCheckTime = wallNow();
    player.consecutiveRejects = 0;
    this.h.playerManager.updatePosition(playerId, msg.position, msg.rotation, msg.velocity, undefined);
    // updatePosition only touches lastValid on a seq bump - a declared
    // teleport has no seq, so seat it manually or the next correction
    // would snap the player back to BEFORE the warp
    player.lastValidPosition = Object.assign({}, msg.position);
    player.lastValidVelocity = Object.assign({}, msg.velocity);
    player.lastValidRotation = Object.assign({}, msg.rotation);
    player.hasReceivedPosition = true;
    this.h.announceIfInWorld(player);
    this.h.moveResync(playerId, msg.position, msg.rotation.yaw);
    // Reports already in flight predate the warp - same drain window
    // corrections and respawns get.
    this.muteJudges(player, playerId, now);
    // Pre-warp samples are a different location entirely - keeping them
    // lets lag-comp rewind land the shooter/target back at the corpse.
    player.history.length = 0;
    pushRewindSample(player, now);
    // Relay so observers snap instead of interpolating across the gap;
    // unless the warp lands on a cloaked seat, whose snap position IS
    // the leak the record gate just closed.
    if (!this.h.cloakHidden?.(playerId)) {
      this.h.broadcast(eventPayload(WORLD_MODEL.player!, 'teleport', 'playerId', playerId, { position: msg.position, velocity: msg.velocity }) as ServerMessage, playerId);
    }
  }

  /** Authority-mode forged-reseat gate: honor warps the server can
   *  explain (near the recorded position = resync/respawn snap, or an
   *  accepted skillUse inside the window = beacon landing); anything
   *  else is counted, warned once per 5s, and refused. */
  private refuseForgedReseat(playerId: string, player: PlayerState, msg: Extract<ClientMessage, { type: 'teleport' }>, now: number): boolean {
    const drift = Math.hypot(
      msg.position.x - player.position.x,
      msg.position.y - player.position.y,
      msg.position.z - player.position.z);
    const skilled = player.lastSkillUse !== undefined && now - player.lastSkillUse < 4000;
    if (drift <= 25 || skilled) {return false;}
    this.h.hb('teleportForged');
    if ((this.lastTeleportWarn.get(playerId) ?? 0) <= now) {
      this.lastTeleportWarn.set(playerId, now + 5000);
      this.h.sendToPlayer(playerId, { type: 'serverWarn', text: 'teleport refused' });
    }
    return true;
  }

  /** Resync claim (alt-tab catch-up): the client is about to snap onto
   *  our stored truth, which makes that truth a declared discontinuity -
   *  same seat discipline as a teleport. Without this the pre-stall
   *  anchor and the hidden interval's stale reports fight the fresh
   *  ones: the shadow stays frozen, StateHash reads a permanent desync,
   *  and every shot claim spawns "implausible" until reconnect.
   *  No teleport broadcast - the stored pos hasn't moved, so remote
   *  clients already interpolate to it. */
  handleResyncSeat(playerId: string): void {
    const player = this.h.playerManager.getPlayer(playerId);
    if (!player || !player.hasReceivedPosition) {return;}
    const now = wallNow();
    player.lastPosCheckPos = Object.assign({}, player.position);
    player.lastPosCheckTime = now;
    player.consecutiveRejects = 0;
    this.h.moveResync(playerId, player.position, player.rotation.yaw);
    this.muteJudges(player, playerId, now);
    // Pre-stall rewind samples are a different timeline - same poison as
    // the pre-warp history a teleport clears.
    player.history.length = 0;
    pushRewindSample(player, now);
  }

  /** Every re-seat (correction out, respawn, room hop, teleport) must
   *  mute BOTH judges for the drain window: plausibility via the grace
   *  timestamp, the shadow sim via moveMute/markReseated - in-flight
   *  pre-warp reports otherwise read as speedhacks on one judge or
   *  divergences on the other. */
  private muteJudges(player: PlayerState, playerId: string, now: number): void {
    player.correctionGraceUntil = wallMs(now + CONFIG.reportGraceMs);
    this.h.moveMute(playerId);
  }
}

/** Shadow the held-key wire bits off a position frame's input block -
 *  extracted so carryInput stays a sequencing gate, not a field table. */
function carryHeldKeys(player: PlayerState, input: NonNullable<Extract<ClientMessage, { type: 'position' }>['input']>): void {
  player.skiing = input.ski ? 1 : 0;
  player.jetting = input.jet ? 1 : 0;
  player.moveF = Math.max(-1, Math.min(1, input.forward || 0));
  player.moveR = Math.max(-1, Math.min(1, input.right || 0));
  player.moveJump = input.jump ? 1 : 0;
  player.moveSprint = input.sprint ? 1 : 0;
}
