/**
 * KillFeed - the kill-cam voice of the room: match notices (first blood,
 * spree tiers, streak endings) plus bot taunts delivered over the real
 * chat wire. Split from CombatHandler so the damage funnel stays about
 * damage policy; this file only knows roster lookups + broadcast.
 */
import type { ServerMessage } from './types.ts';
import type { PlayerManager } from './PlayerManager.ts';
import { killTaunt, deathTaunt, envDeathTaunt, spreeTaunt, chatter, comboTailFor, comboCutDelayMs, noteFrag, bulliedBy, type ChatterKind, type TauntLine } from '../../shared/botTaunts.ts';
import { tauntRand } from '../../shared/botRand.ts';
import { logger } from './logger.ts';
import { WeaponType, getWeaponStats } from '../../shared/weapons.ts';
import { evictEldest } from './evictEldest.ts';

type BroadcastFn = (msg: ServerMessage, excludePlayerId?: string) => void;
type SendToPlayerFn = (playerId: string, msg: ServerMessage) => void;

/** UT canon ladder - same thresholds the client's STREAK_NAMES banner
 *  uses so the feed, banner, and booth read one language. */
const SPREE_TIERS: [number, string][] = [
  [5, 'killing spree'], [10, 'rampage'], [15, 'dominating'],
  [20, 'unstoppable'], [25, 'godlike'], [30, 'wicked sick'],
];
/** ann key per spree tier - the client maps these to booth clips.
 *  'killing_spree'/'wicked_sick' have no WARLORD line → TTS fallback. */
const SPREE_ANN: Record<number, string> = {
  5: 'killing_spree', 10: 'rampage', 15: 'dominating',
  20: 'unstoppable', 25: 'godlike', 30: 'wicked_sick',
};
const MULTI_WINDOW_MS = 6000;
const MULTI_NAMES: [number, string][] = [[2, 'double kill'], [3, 'triple kill'], [4, 'quad kill']];

export class KillFeed {
  /** Typing-beat delay supplier - tests stub CombatHandler.tauntDelayMs
   *  (injected here) so sim-time-only runs see taunts inside the frag
   *  loop. */
  private pending = new Set<ReturnType<typeof setTimeout>>();
  /** victimId → killerId - a kill on someone who just fragged YOU is
   *  the revenge line's trigger; cleared implicitly as targets die to
   *  others (each frag overwrites the victim's slot). */
  private lastKiller = new Map<string, string>();
  /** Consecutive deaths per bot - three unanswered deaths is the tilt
   *  threshold; cleared when the bot lands a kill of their own. */
  private deathStreak = new Map<string, number>();
  /** shooterId → {last frag stamp, chain length} - frags inside
   *  MULTI_WINDOW_MS chain into double/triple/quad calls. Sim-time, so
   *  the chain survives pauses and can't be farmed against a lag spike. */
  private lastFrag = new Map<string, { t: number; n: number }>();

  constructor(
    private playerManager: PlayerManager,
    private broadcast: BroadcastFn,
    private tauntDelayMs: () => number,
    /** A bot's line actually landed on the wire - hosts use it to offer
     *  the room a 'reply' notice, so a bark can become a two-bot beat
     *  without any dialogue scripting. */
    private onBotSpoke?: (id: string, vgs?: string) => void,
    /** Team-scoped delivery for tactical VGS chords - canon: only
     *  squadmates hear "Defend our flag!". */
    private sendToPlayer?: SendToPlayerFn,
  ) {}

  /** Resolve a player id to their display name (chosen nick or bot
   *  callsign) so taunts and notices address humans by name. */
  private displayName(id: string): string {
    const p = this.playerManager.getPlayer(id);
    if (p?.name) {return p.name;}
    // Bot ids carry the callsign after the first dash.
    if (id.startsWith('BOT-')) {
      const parts = id.split('-');
      if (parts.length >= 2) {return parts[1]!;}
    }
    return id;
  }

  /** Player fully removed - drop their streak/grudge entries. Both maps
   *  are keyed by live player ids; a churned roster would otherwise bank
   *  one entry per player who ever passed through the room. */
  forget(playerId: string): void {
    this.lastKiller.delete(playerId);
    this.deathStreak.delete(playerId);
    this.lastFrag.delete(playerId);
    for (const [victim, killer] of this.lastKiller) {
      if (killer === playerId) {this.lastKiller.delete(victim);}
    }
  }

  /** Rapid-fire chain ledger: consecutive frags inside MULTI_WINDOW_MS
   *  count up the Quake multi-kill axis. */
  private noteMulti(shooterId: string, now: number): number {
    const prev = this.lastFrag.get(shooterId);
    const multi = prev && now - prev.t < MULTI_WINDOW_MS ? prev.n + 1 : 1;
    this.lastFrag.set(shooterId, { t: now, n: multi });
    if (this.lastFrag.size > 256) {evictEldest(this.lastFrag);}
    return multi;
  }

  /** Self-splash reads as a death, not a frag - no streak credit, no
   *  taunt, just the suicide notice. */
  private selfFrag(targetId: string, label: string | undefined): void {
    const name = this.displayName(targetId);
    this.broadcast({ type: 'matchNotice', text: label === 'Respawn' ? `${name} respawned` : `${name} fragged themselves` });
    this.witness(targetId);
  }

  /** Bots mouth off on the real chat wire - same 'chat' shape players
   *  send, so it lands in the feed indistinguishable from a human line.
   *  The specific edge (revenge, ending a streak) outranks a generic
   *  kill line - it reads as noticing, not noise. */
  private botTaunt(shooterId: string, targetId: string, weapon: number | undefined, air: number | undefined, revenge: boolean, ended: number): void {
    this.deathStreak.delete(shooterId);
    const targetName = this.displayName(targetId);
    if (revenge) {this.say(shooterId, 'revenge', targetName);}
    else if (weapon === WeaponType.Melee) {this.say(shooterId, 'fist', targetName);}
    else if (ended >= 3) {this.say(shooterId, 'streakend', targetName);}
    else if (this.skillKill(weapon, air)) {this.say(shooterId, 'air', targetName);}
    else {
      const t = killTaunt(shooterId, targetName);
      this.botSay(shooterId, t?.text ?? null, true, t?.vgs);
    }
  }

  announce(shooterId: string, targetId: string, opts: { weapon?: number; label?: string; air?: number; endedStreak?: number; now?: number } = {}): void {
    const { weapon, label, air, endedStreak } = opts;
    const now = opts.now ?? 0;
    const victim = this.playerManager.getPlayer(targetId);
    // endedStreak is the streak captured at the kill - applyDamage has
    // already zeroed victim.streak by the time we run.
    const ended = endedStreak ?? victim?.streak ?? 0;
    if (victim) {victim.streak = 0;}
    noteFrag(shooterId, targetId); // pair ledger must precede victimLine's bullied check
    if (targetId.startsWith('BOT-')) {this.victimLine(targetId, shooterId, weapon, air);}
    if (shooterId === 'environment') { this.witness(targetId); return; }
    // Self-splash reads as a death, not a frag - no streak credit, no
    // taunt, just the suicide notice.
    if (shooterId === targetId) {this.selfFrag(targetId, label); return;}

    const shooter = this.playerManager.getPlayer(shooterId);
    if (!shooter) {return;}
shooter.streak += 1;
    const revenge = this.lastKiller.get(shooterId) === targetId;
    this.lastKiller.set(targetId, shooterId);
    // Bounded grudges - a long-running room shouldn't bank one entry
    // per player who ever died.
    if (this.lastKiller.size > 256) {evictEldest(this.lastKiller);}

    // Rapid-fire chain - the Quake multi-kill axis, orthogonal to the
    // per-life spree streak. Only the notice is new; 'air'/'streakend'
    // keep owning the shooter's own line.
    const multi = this.noteMulti(shooterId, now);

    this.notices(shooterId, targetId, shooter.streak, ended, multi);

    // Bots mouth off on the real chat wire - same 'chat' shape players
    // send, so it lands in the feed indistinguishable from a human line.
    // The specific edge (revenge, ending a streak) outranks a generic
    // kill line - it reads as noticing, not noise.
    if (shooterId.startsWith('BOT-')) {this.botTaunt(shooterId, targetId, weapon, air, revenge, ended);}
    this.spectate(shooter, shooterId, targetId, { weapon, air, streak: shooter.streak, ended, multi });
  }

  /** A noteworthy frag got an audience: same-team bots near the kill
   *  credit the shooter ('props' reads as teammate praise, not just the
   *  victim's), their side groans rarely. Only fires on the brag kills - 
   *  skill shots, streak-enders, spree tiers - routine frags stay quiet
   *  so the beat reads as noticing, not a commentary track. */
  private spectate(shooter: { team?: string }, shooterId: string, targetId: string, f: { weapon: number | undefined; air: number | undefined; streak: number; ended: number; multi: number }): void {
    const skill = this.skillKill(f.weapon, f.air);
    if (!skill && f.ended < 3 && f.streak < 3 && f.multi < 2) {return;}
    const victim = this.playerManager.getPlayer(targetId);
    if (!victim?.position) {return;}
    const { allies, foes } = this.audienceNear(shooter, victim.position, shooterId, targetId);
    const pick = (ids: string[]): string => ids[Math.trunc(tauntRand() * ids.length)]!;
    if (allies.length > 0 && tauntRand() < 0.45) {
      this.say(pick(allies), skill ? 'props' : 'cheer', shooterId);
      return;
    }
    if (foes.length > 0 && tauntRand() < 0.25) {this.say(pick(foes), 'groan', shooterId);}
  }

  /** Bots near the kill, split by the shooter's side - the audience
   *  pool for the props/groan beat. */
  private audienceNear(shooter: { team?: string }, at: { x: number; z: number }, shooterId: string, targetId: string): { allies: string[]; foes: string[] } {
    const NEAR = 80;
    const allies: string[] = [], foes: string[] = [];
    for (const [id, p] of this.playerManager.getAllPlayers()) {
      if (!id.startsWith('BOT-') || id === shooterId || id === targetId || p.isDead || !p.position) {continue;}
      const dx = p.position.x - at.x, dz = p.position.z - at.z;
      if (dx * dx + dz * dz > NEAR * NEAR) {continue;}
      (p.team === shooter.team ? allies : foes).push(id);
    }
    return { allies, foes };
  }

  /** The dead bot's half of announce: dying is +1 on the tilt counter
   *  (fragging resets it in announce) - three unanswered deaths earns
   *  the 'tilt' pool instead of the usual death/env line. */
  private victimLine(targetId: string, shooterId: string, weapon?: number, air?: number): void {
    const streak = (this.deathStreak.get(targetId) ?? 0) + 1;
    this.deathStreak.set(targetId, streak);
    if (this.deathStreak.size > 256) {evictEldest(this.deathStreak);}
    const shooterName = this.displayName(shooterId);
    if (bulliedBy(targetId, shooterId)) {this.say(targetId, 'bully', shooterName);}
    else if (streak >= 3) {this.say(targetId, 'tilt', shooterName);}
    else if (this.hardShot(targetId, shooterId, weapon, air)) {
      // The props beat's second half: a victim who gave credit sometimes
      // hears the shooter close it with 'thanks' - the full Tribes
      // banter exchange (air hype → nice shot → thanks).
      if (this.say(targetId, 'props', shooterName)) {this.thanksBeat(shooterId, targetId);}
    }
    else {
      const t = shooterId === 'environment'
        ? envDeathTaunt(targetId)
        : deathTaunt(targetId, shooterName);
      this.botSay(targetId, t?.text ?? null, true, t?.vgs);
    }
  }

  /** Match notices for a scored frag: first blood once, the spree tier
   *  (with the bot crowing about it), godlike increments past the table,
   *  and the streak-ending callout. */
  private notices(shooterId: string, targetId: string, streak: number, ended: number, multi: number): void {
    const shooterName = this.displayName(shooterId);
    if (this.playerManager.killTotal() === 1) {
      this.broadcast({ type: 'matchNotice', text: `${shooterName} draws first blood`, actor: shooterId, ann: 'firstblood' });
    }
    if (multi >= 2) {
      const name = MULTI_NAMES.find(([n]): boolean => n === multi)?.[1] ?? 'multi kill';
      this.broadcast({ type: 'matchNotice', text: `${shooterName} ${name} (${multi})`, multi, actor: shooterId, ann: 'multi' });
    }
    const tier = SPREE_TIERS.find(([n]): boolean => n === streak);
    if (tier) {
      this.broadcast({ type: 'matchNotice', text: `${shooterName} is on a ${tier[1]} (${tier[0]})`, actor: shooterId, ann: SPREE_ANN[streak] });
      if (shooterId.startsWith('BOT-')) {
        const t = spreeTaunt(shooterId);
        this.botSay(shooterId, t?.text ?? null, true, t?.vgs);
      }
    } else if (streak > 30 && streak % 5 === 0) {
      this.broadcast({ type: 'matchNotice', text: `${shooterName} is wicked sick (${streak})`, actor: shooterId, ann: 'wicked_sick' });
    }
    if (ended >= 3) {
      const enderName = this.displayName(shooterId);
      const targetName = this.displayName(targetId);
      this.broadcast({ type: 'matchNotice', text: `${enderName} ended ${targetName}'s ${ended}-kill streak`, actor: shooterId });
    }
  }

  /** Situation chatter from brains (contact/fear/bored/...) and flag
   *  events - kind resolves through the shared pools + cooldown, so a
   *  loud situation still obeys the per-bot throttle. */
  say(id: string, kind: ChatterKind, other?: string, fill?: { d?: string; h?: string }): boolean {
    if (!id.startsWith('BOT-')) {return false;}
    // Replies don't invite replies - a bark→answer beat is the whole
    // trick; letting 'reply' chain would ping-pong the room forever.
    const otherName = other ? this.displayName(other) : other;
    const c = chatter(kind, id, otherName, fill);
    this.botSay(id, c?.text ?? null, kind !== 'reply', c?.vgs, c?.team);
    return c != null;
  }

  /** A compliment was actually spoken - give the shooter a shot at the
   *  closing 'thanks'. The delay matters on two levels: the reply must
   *  land after the props line (which itself carries a typing beat),
   *  and the 20s cooldown means this only fires when the killer DIDN'T
   *  gloat on the frag - quiet killers get the humble answer instead. */
  private thanksBeat(shooterId: string, targetId: string): void {
    if (!shooterId.startsWith('BOT-') || tauntRand() > 0.5) {return;}
    const t = setTimeout((): void => {
      this.pending.delete(t);
      try { this.say(shooterId, 'thanks', targetId); }
      catch (error) { logger.error('thanks beat failed', { playerId: shooterId, err: error instanceof Error ? error.message : String(error) }); }
    }, 2500 + tauntRand() * 2000);
    this.pending.add(t);
  }

  /** A lob that rode half a second of airtime and still connected, on an
   *  explosive shell - the Tribes skill kill (auto-weapon frags don't
   *  qualify: spray kills aren't brag kills). Feeds the shooter's hype
   *  line AND tilts the victim's props roll. */
  private skillKill(weapon: number | undefined, air: number | undefined): boolean {
    // air = the shell's flight time, not the victim's - a point-blank
    // kill on a midair victim isn't the shot being rewarded. ≥50 damage
    // keeps pellet/chip weapons out while the travel requirement keeps
    // hitscan and face-tap lobs out.
    return (air ?? 0) >= 0.5 && weapon != null && (getWeaponStats(weapon)?.directDamage ?? 0) >= 50;
  }

  /** Did the victim die to a hard shot? Long range or midair both count
   * - the 'nice shot' compliment is earned, so it's a roll (~45%) on a
   *  qualifying kill, never a routine death response. A true air-lob
   *  (skillKill) earns a better roll - everyone respects the rainbow. */
  private hardShot(targetId: string, shooterId: string, weapon?: number, air?: number): boolean {
    if (tauntRand() > (this.skillKill(weapon, air) ? 0.7 : 0.45)) {return false;}
    const victim = this.playerManager.getPlayer(targetId);
    const shooter = this.playerManager.getPlayer(shooterId);
    if (!victim?.position || !shooter?.position) {return false;}
    if (Math.abs(victim.velocity.y) > 10) {return true;} // died midair
    const dx = shooter.position.x - victim.position.x;
    const dy = shooter.position.y - victim.position.y;
    const dz = shooter.position.z - victim.position.z;
    return dx * dx + dy * dy + dz * dz > 70 * 70;
  }

  /** A bot died to terrain or its own blast - one nearby spectator gets
   *  the peanut-gallery roll. Proximity keeps it truthful: you mock the
   *  crater you actually watched happen. */
  private witness(targetId: string): void {
    const victim = this.playerManager.getPlayer(targetId);
    if (!victim?.position) {return;}
    const NEAR = 50;
    const near: string[] = [];
    for (const [id, p] of this.playerManager.getAllPlayers()) {
      if (!id.startsWith('BOT-') || id === targetId || p.isDead || !p.position) {continue;}
      const dx = p.position.x - victim.position.x, dz = p.position.z - victim.position.z;
      if (dx * dx + dz * dz < NEAR * NEAR) {near.push(id);}
    }
    if (near.length === 0) {return;}
    this.say(near[Math.trunc((tauntRand() * near.length))]!, 'witness', targetId);
  }

  /** Match-end chatter - one rolled outcome line per bot, spread across
   *  the standings window so the lobby reads as staggered voices rather
   *  than a chorus. */
  matchEnd(entries: { id: string; line: TauntLine }[]): void {
    const step = entries.length > 1 ? Math.min(5000 / entries.length, 1200) : 0;
    entries.forEach((e, i): void => this.botSay(e.id, e.line.text, true, e.line.vgs, false, 200 + i * step + tauntRand() * 400));
  }

  /** Match-start chatter - the gl-hf opener, tighter spread than the gg
   *  beat since the round is already live. */
  matchStart(entries: { id: string; line: TauntLine }[]): void {
    const step = entries.length > 1 ? Math.min(3000 / entries.length, 900) : 0;
    entries.forEach((e, i): void => this.botSay(e.id, e.line.text, true, e.line.vgs, false, 100 + i * step + tauntRand() * 300));
  }

  /** A bot's chat line lands like a typed reply - a beat after the
   *  event, not inside the kill frame, and dropped if the speaker left
   *  the room meanwhile. Timers are tracked so room teardown can drain. */
  private botSay(id: string, line: string | null, inviteReply = true, vgs?: string, vgsTeam?: boolean, extraDelay = 0): void {
    if (!line) {return;}
    let delay = this.tauntDelayMs();
    // Typing pace - a two-letter "ez" lands fast, a gripe takes a beat.
    // Only when the host delays at all (tests pin 0 = instant speech).
    if (delay > 0) {delay += Math.min(line.length * 35, 1400) + extraDelay;}
    const speak = (): void => {
      if (!this.playerManager.getPlayer(id)) {return;}
      // Tactical VGS is team-scoped (canon); plain lines and VG*/VV*
      // chords go to everyone - a 'gg' answer must reach the human who
      // said it, whichever side they're on.
      const team = vgsTeam ? this.playerManager.getPlayer(id)?.team : undefined;
      if (team && this.sendToPlayer) {
        for (const [pid, q] of this.playerManager.getAllPlayers()) {
          if (q.team === team) {this.sendToPlayer(pid, { type: 'chat', playerId: id, text: line, vgs, team: true });}
        }
      } else {
        this.broadcast({ type: 'chat', playerId: id, text: line, vgs });
      }
      if (inviteReply) {this.onBotSpoke?.(id, vgs);}
      // The VGS-combo intent: a rare second chord timed to cut the first
      // sample mid-word - two real chat lines, the listener's audio
      // channel produces the splice. VGS tails are all global scope.
      const tail = vgs ? comboTailFor(vgs) : undefined;
      if (tail) {
        const cut = setTimeout((): void => {
          this.pending.delete(cut);
          try {
            if (!this.playerManager.getPlayer(id)) {return;}
            this.broadcast({ type: 'chat', playerId: id, text: tail.text, vgs: tail.chord });
          } catch (error) { logger.error('VGS combo tail failed', { playerId: id, err: error instanceof Error ? error.message : String(error) }); }
        }, comboCutDelayMs(line)); // land just before the last word
        this.pending.add(cut);
      }
    };
    if (delay <= 0) { speak(); return; }
    const t = setTimeout((): void => { this.pending.delete(t); try { speak(); } catch (error) { logger.error('Bot taunt failed', { playerId: id, err: error instanceof Error ? error.message : String(error) }); } }, delay);
    this.pending.add(t);
  }

  /** Room teardown - drain queued taunts so a dead room can't speak. */
  dispose(): void {
    for (const t of this.pending) {clearTimeout(t);}
    this.pending.clear();
  }
}
