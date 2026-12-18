import * as THREE from 'three';
import { BotBrain, type BrainCtx } from '../../../shared/botBrain.js';
import { rollSkill } from '../../../shared/botSkill.js';
import { STATUS } from '../../../shared/status.js';
import { CLASS_STATS } from '../../../shared/botClasses.js';
import { PERKS } from '../../../shared/perks.js';
import { PACK_KINDS } from '../../../shared/deployables.js';
import { codeFor } from '../core/keybinds.js';
import { urlParams } from '../core/params.js';
import { Player, BELT_ITEMS, SKILL_ORDER } from '../entities/Player.js';
import { SLOT_COUNT, weaponDef } from '../weapons.js';
import type { NetworkManager } from '../networking/NetworkManager.js';
import type { WorldState } from '../game/worldState.js';
import type { Terrain } from '../world/terrain.js';
export interface PilotDeps {
  player: Player;
  networkManager: NetworkManager;
  world: WorldState;
  terrain: Terrain;
  /** The entity registry - nuggets carry the loose-token positions. */
  entities: { nuggets: { pos: THREE.Vector3 }[] };
}

// Soak driver: the shared BotBrain steers the LOCAL player through the
// real input fields (keys/jet/mouse/yaw) - prediction, wire inputs, and
// fire paths are identical to a human holding those buttons. Lives behind
// ?autopilot - never constructed in a normal session.

const TICK_MS = 50;      // think+slew cadence - GameBot thinks ~10Hz, 50ms keeps it lively
const SLEW = 5;          // rad/s - the same wrist speed GameBot.locomote uses

function slew(cur: number, want: number, maxDelta: number): number {
  let d = want - cur;
  if (d > Math.PI) {d -= Math.PI * 2;}
  if (d < -Math.PI) {d += Math.PI * 2;}
  return cur + Math.max(-maxDelta, Math.min(maxDelta, d));
}

const COVER_CLASSES = ['light', 'medium', 'heavy'] as const;
const PERK_KEYS = Object.keys(PERKS);

/** Content coverage: each death banks the next class and rebuilds the
 *  pending kit from a rotating cursor over every weapon that class may
 *  legally fire (sidearms excluded - they ride their own hold-out), so a
 *  long soak sweeps the whole arsenal through the parity probes instead
 *  of hammering whatever the spawn kit happened to carry. Belt, pack,
 *  perk and skill rotate on the same clock - one death, one step each. */
function allLegalWeapons(cls: string): number[] {
  const legal: number[] = [];
  for (let wid = 0; wid < SLOT_COUNT; wid += 1) {
    const def = weaponDef(wid);
    if (!def || def.sidearm || Player.lockedForClass(cls as never, wid)) {continue;}
    legal.push(wid);
  }
  return legal;
}

function legalWeapons(cls: string): number[] {
  const legal = allLegalWeapons(cls);
  // ?pinweap=<wid> pins the soak to one weapon - hitreg/parity probes that
  // need every paint to share one damage table instead of aliasing across
  // the rotation. Illegal-for-class falls back to the full rotation.
  const pin = Number(urlParams.get('pinweap') ?? Number.NaN);
  if (Number.isFinite(pin) && legal.includes(pin)) {return [pin];}
  return legal;
}

/** Kit rewrite against the class being kitted - a rotating cursor over
 *  every legal weapon, LOADOUT_SLOTS at a time. */
function rotateKit(player: Player, cls: string, rot: number): void {
  const legal = legalWeapons(cls);
  if (legal.length === 0) {return;}
  const slots = Player.LOADOUT_SLOTS;
  const cursor = (rot * slots) % legal.length;
  for (let i = 0; i < slots; i += 1) {
    player.armory.setLoadoutSlot(i, legal[(cursor + i) % legal.length]!);
  }
}

function pinKit(player: Player, cls: string, wid: number): void {
  const legal = allLegalWeapons(cls);
  if (!legal.includes(wid)) {return;}
  const slots = Player.LOADOUT_SLOTS;
  const fill = legal.filter((w): boolean => w !== wid);
  for (let i = 0; i < slots; i += 1) {
    player.armory.setLoadoutSlot(i, i === 0 ? wid : (fill[(i - 1) % Math.max(1, fill.length)] ?? wid));
  }
}

function rotateCoverage(player: Player, nm: NetworkManager, rot: number): void {
  const cls = COVER_CLASSES[rot % COVER_CLASSES.length]!;
  nm.sendClassUpdate(cls);
  player.armory.setArmorClass(cls);
  rotateKit(player, cls, rot);
  player.setBeltItem(BELT_ITEMS[rot % BELT_ITEMS.length]!);
  player.setPackItem(PACK_KINDS[rot % PACK_KINDS.length]!);
  const perk = PERK_KEYS[rot % PERK_KEYS.length]!;
  player.setPerk(perk as never);
  nm.sendPerkUpdate(perk);
  player.setSkill(SKILL_ORDER[rot % SKILL_ORDER.length]!);
}

function pilotSkill(pos: THREE.Vector3): ReturnType<typeof rollSkill> {
  return rollSkill({ x: pos.x, y: pos.y, z: pos.z }, 'medium');
}

function nearestWireEnemy(nm: NetworkManager, world: WorldState, player: Player): { pos: { x: number; y: number; z: number }; dist: number } | null {
  let best: { x: number; y: number; z: number } | null = null;
  let bestD = Infinity;
  for (const [id, rec] of nm.getPlayers()) {
    if (rec.isDead || (world.localTeam && rec.team && rec.team === world.localTeam)) {continue;}
    const rp = world.remotePlayers.get(id);
    const pos = rp ? rp.position : rec.position;
    const dist = Math.hypot(pos.x - player.pos.x, pos.y - player.pos.y, pos.z - player.pos.z);
    if (dist < bestD) {bestD = dist; best = pos;}
  }
  return best ? { pos: best, dist: bestD } : null;
}

function brainContext(deps: PilotDeps, nm: NetworkManager, world: WorldState, terrain: Terrain, player: Player, skill: ReturnType<typeof rollSkill>): BrainCtx {
  const p = player;
  // Enemies from the wire roster - same truth the senses render. Aim where
  // a human aims: the rendered mesh, not the wire record running ahead of it.
  const enemies: BrainCtx['enemies'] = [];
  for (const [id, rec] of nm.getPlayers()) {
    if (world.localTeam && rec.team && rec.team === world.localTeam) {continue;}
    const rp = world.remotePlayers.get(id);
    enemies.push({ id, pos: rp ? rp.position : rec.position, vel: rec.velocity, alive: !rec.isDead, aimY: -0.7, hpFrac: (rec.health ?? 100) / 200 });
  }
  // Nearest loose token as the pickup read - headhunt brains chase it.
  let pickup: { x: number; y: number; z: number } | null = null;
  let bestD = Infinity;
  for (const nug of deps.entities.nuggets) {
    const d = Math.hypot(nug.pos.x - p.pos.x, nug.pos.z - p.pos.z);
    if (d < bestD) {bestD = d; pickup = { x: nug.pos.x, y: nug.pos.y, z: nug.pos.z };}
  }
  return {
    id: nm.getLocalPlayerId(),
    pos: p.pos,
    vel: p.vel,
    enemies,
    pickup,
    groundY: (x, z): number => terrain.getHeight(x, z),
    now: performance.now(),
    energy: p.energy,
    moveSkill: skill.movement,
    thrift: skill.thrift,
    airLove: skill.airLove,
    speedScale: CLASS_STATS[p.appliedClass].speedScale,
    healthFrac: p.health / p.maxHealth,
    held: p.heldTokens,
    team: world.localTeam || undefined,
  };
}

export function startBotPilot(deps: PilotDeps): () => void {
  const { player, networkManager: nm, world, terrain } = deps;
  const brain = new BotBrain({ x: player.pos.x, y: player.pos.y, z: player.pos.z });
  // Server/offline bots feed the brain their rolled skill matrix; omitting
  // it made the external pilot a distorted movement personality.
  const skill = pilotSkill(player.pos);
  const fwdKey = codeFor('forward');
  const skiKey = codeFor('ski');
  const aimPoint = new THREE.Vector3();
  let aimFreshUntil = 0;
  let thinkAcc = 0;
  let dest: { x: number; y: number; z: number } | null = null;
  let move: { ski?: boolean; jet?: boolean; jump?: boolean; park?: boolean } | undefined;
  let firing = false;
  let releaseUntil = 0; // semi-auto pulse - needsRelease demands a mouse-up gap
  let cycleNextAt = performance.now() + 8000 + Math.random() * 6000;
  let coverRot = 0;
  let coverArmed = true;
  let kitRot = 0;
  let kitNextAt = performance.now() + 20_000;
  const seekEnemy = urlParams.has('seekenemy');
  const aimLock = urlParams.has('aimlock') && (location.hostname === 'localhost' || location.hostname === '127.0.0.1');
  const pinSlot = Number(urlParams.get('pinweap'));
  const pinnedWeapon = urlParams.has('pinweap') && Number.isFinite(pinSlot);
  if (pinnedWeapon) {
    let kitCls = player.appliedClass;
    if (Player.lockedForClass(player.appliedClass as never, pinSlot)) {
      const legalCls = COVER_CLASSES.find((cls): boolean => !Player.lockedForClass(cls as never, pinSlot));
      if (legalCls) {
        kitCls = legalCls;
        nm.sendClassUpdate(legalCls);
        player.armory.setArmorClass(legalCls);
      }
    }
    // Pin at boot too, not only after the 20s coverage rotation: the
    // first third of a probe otherwise measures whatever spawn kit the
    // menu happened to remember (the mixed Disc/Flak rows in a Chaingun
    // probe).
    pinKit(player, kitCls, pinSlot);
    player.armory.selectSlot(0);
  }

  const think = (): void => {
    const p = player;
    if (pinnedWeapon && p.loadout[0] !== pinSlot) {
      // Class application/respawn reinstalls the tier's persisted kit.
      // A controlled pin is an invariant for the whole probe, not a boot
      // mutation that the next class application may silently overwrite.
      pinKit(p, p.appliedClass, pinSlot);
      p.armory.selectSlot(0);
    }
    const out = brain.think(0.1, brainContext(deps, nm, world, terrain, p, skill));
    ({ dest, move } = out);
    if (seekEnemy) {
      // Harness lane: production hitreg probes must close even when spawn
      // terrain hides a passive victim. Gameplay senses still own firing;
      // this only keeps the feet pointed at the nearest wire enemy.
      const nearest = nearestWireEnemy(nm, world, p);
      if (nearest) {
        dest = { x: nearest.pos.x, y: nearest.pos.y, z: nearest.pos.z };
        // Close the sale, then STOP: skiing through the victim at 10-25m/s
        // makes the deterministic aimlock bloom-miss for the whole probe,
        // so hitreg validation measured harness motion rather than the
        // stationary painted-hit contract.
        const close = nearest.dist < 40;
        move = { ...move, ski: !close, jet: !close && nearest.dist > 35, park: close };
      }
    }
    firing = Boolean(out.fire);
    if (aimLock && seekEnemy) {
      const nearest = nearestWireEnemy(nm, world, p);
      if (nearest) {
        // Deterministic harness aim: hitreg probes measure validation,
        // not whether the coverage brain's human-like aim error happens
        // to connect inside a 45s window. Torso height matches brain aimY.
        aimPoint.set(nearest.pos.x, nearest.pos.y - 0.7, nearest.pos.z);
        aimFreshUntil = performance.now() + 1500;
        if (nearest.dist < 90) {firing = true;}
      }
    }
    // Wander the slots like a human scroll - the brain always fires the
    // selection, so slow cycling spreads shots across the simmed weapon
    // table instead of hammering the spawn sidearm all soak.
    if (!pinnedWeapon && !firing && performance.now() >= cycleNextAt) {
      cycleNextAt = performance.now() + 8000 + Math.random() * 6000;
      p.armory.cycleWeapon(1);
    }
    // Kit rotation on the wall clock, not just the deathbed: the brain
    // survives too well for per-death rotation alone to sweep anything.
    // Editing the LIVE kit mid-life is the same move the menu allows -
    // the slots swap at the next draw, no respawn needed. Only while no
    // class swap is banked (edits would land in the pending kit instead).
    if (!pinnedWeapon && performance.now() >= kitNextAt && !p.armory.pendingLoadout) {
      kitNextAt = performance.now() + 30_000 + Math.random() * 15_000;
      kitRot += 1;
      rotateKit(p, p.appliedClass, kitRot);
    }
    if (out.fire) {
      aimPoint.set(out.fire.aim.x, out.fire.aim.y, out.fire.aim.z);
      aimFreshUntil = performance.now() + 1500;
    }
    // Toggle-skill bits the brain claims - same STATUS mask a human's
    // inputMove carries; the player's own tank gates what sticks.
    if (out.status !== undefined) {
      p.status.setCloaked(Boolean(out.status & STATUS.CLOAK));
      p.status.setShielded(Boolean(out.status & STATUS.SHIELD));
      p.status.setMending(Boolean(out.status & STATUS.MEND));
    }
  };

  const drive = (dt: number): void => {
    const p = player;
    // Steer: wrist-speed yaw toward the brain's destination, forward when
    // it's past arm's reach. Same policy as GameBot.locomote.
    if (dest) {
      const mdx = dest.x - p.pos.x, mdz = dest.z - p.pos.z;
      const md = Math.hypot(mdx, mdz);
      if (md > 0.01) {p.yaw = slew(p.yaw, Math.atan2(mdx, mdz), SLEW * dt);}
      p.input.keys[fwdKey] = md > 0.5 && !move?.park;
    }
    p.input.keys[skiKey] = Boolean(move?.ski);
    p.input.jumpHeld = Boolean(move?.jump);
    p.input.jetPending = Boolean(move?.jet) && p.energy > 0;

    // Aim: track the last fire point a beat after the trigger releases.
    if (performance.now() < aimFreshUntil) {
      const eyeY = p.pos.y + CLASS_STATS[p.appliedClass].eyeHeight;
      const ax = aimPoint.x - p.pos.x, ay = aimPoint.y - eyeY, az = aimPoint.z - p.pos.z;
      p.yaw = slew(p.yaw, Math.atan2(ax, az), SLEW * dt);
      p.pitch = slew(p.pitch, Math.atan2(ay, Math.hypot(ax, az)), SLEW * dt);
    }
    // Trigger: autos ride mouseHeld; semi-autos need a release edge or
    // needsRelease pins the second shot - pulse a short up-gap.
    if (firing && performance.now() >= releaseUntil) {
      p.input.mouseHeld = true;
      p.input.firePending = true;
      releaseUntil = performance.now() + 140 + Math.random() * 120;
    }
    if (!firing || p.input.needsRelease) {p.input.mouseHeld = false;}
    if (!firing) {p.input.needsRelease = false;}
  };

  const iv = setInterval((): void => {
    const dt = TICK_MS / 1000;
    const p = player;
    // Human override: pointer lock means a real person took the seat - 
    // the InputHandler owns every field we write, so hands entirely off.
    // Unlock hands the keys back and the brain picks up where it left.
    if (document.pointerLockElement) {return;}
    // Dead: hands off - the server respawn timer owns the return. The
    // deathbed is where the coverage rotation banks: class/kit/gear picks
    // all install at the next respawn, so one death = one step through
    // the arsenal.
    if (p.isDead || !nm.isConnected()) {
      p.input.keys[fwdKey] = false; p.input.keys[skiKey] = false;
      p.input.jumpHeld = false; p.input.jetPending = false; p.input.mouseHeld = false;
      if (p.isDead && coverArmed) {
        coverArmed = false;
        // A pinned weapon is a controlled experiment, not content coverage:
        // class rotation would make the pin illegal and silently fall back
        // to the full arsenal (the Disc rows inside a Chaingun probe).
        if (!pinnedWeapon) {
          coverRot += 1;
          rotateCoverage(p, nm, coverRot);
        }
      }
      return;
    }
    coverArmed = true;

    thinkAcc += dt;
    if (thinkAcc >= 0.1) {
      thinkAcc = 0;
      think();
    }
    drive(dt);
  }, TICK_MS);

  return (): void => {
    clearInterval(iv);
    player.input.keys[fwdKey] = false;
    player.input.keys[skiKey] = false;
    player.input.jumpHeld = false;
    player.input.jetPending = false;
    player.input.mouseHeld = false;
  };
}
