import * as THREE from 'three';

import * as sfx from '../../core/sfx.js';
import { Explosion } from '../../effects/explosion.js';
import { screenShake } from '../../effects/screenShake.js';
import { Projectile } from '../../projectiles/Projectile.js';
import { noteShellBirth, noteShotWt } from '../parity.js';
import {
  GRENADE_CONFIG, BELT_DISC_CONFIG, BELT_DISC_PUSH_CONFIG, BELT_STICKY_CONFIG,
  CLUSTER_CONFIG, JAVELIN_CONFIG, IMPACT_CONFIG, REMOTE_RAILGUN_CONFIG,
  ARMORNADE_CONFIG, PROXY_CONFIG, SATCHEL_CONFIG, HEALNADE_CONFIG,
  CONC_CONFIG, HOOK_CONFIG, CHAIN_CONFIG, EMP_CONFIG, STONE_CONFIG, SMOKE_CONFIG,
} from '../../projectiles/index.js';
import { weaponDef, type WeaponDef } from '../../weapons.js';
import { MELEE_REVEAL_S, SHOOT_REVEAL_S } from '../../../../shared/status.js';
import { BELT_THROW_TIME, type BeltItem } from '../../entities/Player.js';
import type { ProjectileConfig } from '../../projectiles/types.js';
import { THROW_RELEASE, meleeSwingTimes } from '../../entities/ViewModel.js';
import { MELEE_FLAVORS } from '../../../../shared/meleeFlavors.js';
import { syncMeleeProp } from '../../entities/viewmodel/weaponsGeo.js';
import { spawnDrift } from '../../debug/netProbe.js';
import {
  EXPLOSION_VFX_RADIUS, MELEE_RANGE,
} from '../../core/config.js';
import { ScorchDecal } from '../../effects/scorch.js';
import { fxPuff } from '../../effects/vfx.js';
import { swingArcView } from '../../effects/swingTrails.js';
import { getWeaponStats, WeaponType, beltThrowCost, BELT_MAX, serverSimmed, payShotCost, spendAmmo, jitter01, coneDir, PROJVAR_LOADED, PROJVAR_TIPPED, TIP_FLAT_DIRECT, IGUN_AOE_MULT } from '../../../../shared/weapons.js';
import { chamberedEligible, projectileInherit } from '../../../../shared/perks.js';
import { classCanFire } from '../../../../shared/botClasses.js';
import { idSeed } from '../../../../shared/weaponTable.js';
import type { CombatDeps, FireArgs } from '../combat.js';
import type { WorldState } from '../worldState.js';
import type { BlastArgs } from '../blastForce.js';
import type { Targetable } from '../../entities/balls.js';
import { nextShotId } from '../projectileRegistry.js';
import { GRAVITY } from '../../../../shared/movementCore.js';
import { ownBirthLead } from '../net/trajProbe.js';

// Shot dir scratch - rebuilt per shot, never retained
const _flakDir = new THREE.Vector3();
const _meleeHitPos = new THREE.Vector3();
const _meleeToT = new THREE.Vector3();
const _meleeProbe = new THREE.Vector3();

export interface FireHooks {
  onTargetDestroyed: (t: Targetable, impulse?: THREE.Vector3, weaponType?: number) => void;
  applyForceToRemotes: (a: BlastArgs) => void;
}

// Weapon trigger handlers: every onX translates a FireArgs into spawned
// projectiles (or a melee sweep), kicks the viewmodel, and reports the shot
// to the server. The explosion/impact side lives in combat.ts.
// Muzzle lead: shells spawn at the EYE (FireEvent origin = player.pos)
// so every shot's glow envelope materializes wrapped around the camera - 
// a half-meter push down the aim line clears the near plane. The CLAIMED
// spawn moves too (same origin in the shot message), keeping server
// tracking and remote replicas consistent with what the shooter sees.
const MUZZLE_LEAD = 1;
// Shoulder drop (third person only): the eye-point origin reads as
// forehead-fired on the chase cam - a small parallel offset puts the
// launch at chest/gun height. First person keeps the Quake rule:
// spawn exactly on the aim line from the eye/crosshair. The offset
// rides the claimed origin, so what the 3P shooter sees is what
// remote replicas render.
const SHOULDER_DROP = 0.35;
const _spawnOrigin = new THREE.Vector3();


/** Latest sample at-or-before (now - backMs); older than the whole ring
 *  clamps to the oldest entry. Exported for ghost-epoch reads that need
 *  a caller-chosen back-off (remote-shell body sweeps). */
export function histAt(hist: WorldState['localPosHistory'], backMs: number): WorldState['localPosHistory'][number] | undefined {
  if (hist.length === 0) {return undefined;}
  const tAt = performance.now() - backMs;
  let s = hist[0]!;
  for (const h of hist) {if (h.t <= tAt) {s = h;}}
  return s;
}



/** Chambered: a pull fades the owner's previous predicted shells -
 * explode() is the quiet shrink-out (no blast paint); the server's
 * fizzle edge lands a transit later to retire the echoed replica. */
export function fadeChambered(deps: CombatDeps, weaponType: number): void {
  if (deps.lazyPlayer().mods.singleChamber <= 0 && (getWeaponStats(weaponType)?.singleChamber ?? 0) <= 0) {return;}
  // Sub-interval guns are exempt from the perk entirely - a fast pull
  // must not fade the shell it never earned a ramp on.
  const _chamberSt = getWeaponStats(weaponType);
  if (!chamberedEligible(_chamberSt?.fireInterval, _chamberSt?.burst)) {return;}
  // Owner-scoped, not isRemote: offline every shell is a local sim, but
  // bots' carry shooterId while the local player's predicted shells
  // leave it null - a chambered pull must not pop a bot's bolt too.
  for (const old of deps.world.projectiles) {if (!old.isRemote && old.shooterId == null && !old.exploded) {old.explode();}}
}

/** One-shot TTS (time-to-shoot) marker - invisible, no debug overlays.
 *  Records the first fired shot's performance.now() (ms since navigation
 *  start) on dev hosts or when ?tts=1 is present. Production https builds
 *  without the param never record it. */
function markTtsShot(): void {
  const _w = window as unknown as { __ttsShot?: number };
  if (_w.__ttsShot === undefined
      && (import.meta.env.DEV || window.location.protocol !== 'https:'
          || new URLSearchParams(window.location.search).has('tts'))) {
    _w.__ttsShot = performance.now();
    try { performance.mark('tts:shot'); } catch { /* ignore */ }
  }
}

function spawnProjectile(deps: CombatDeps, config: ProjectileConfig, e: FireArgs, quiet = false, claimType?: number): Projectile | undefined {
  // Same law as combat.ts's onWeaponFire gate: a weapon the authority
  // calls class-locked must not spawn a predicted shell or send an
  // intent - every pull otherwise spam-rejects for the life (belt
  // throws reach this without passing fireWeapon).
  if (!deps.lazyPlayer().armory.kitLocked && !classCanFire(deps.lazyPlayer().appliedClass, config.weaponType)) {return undefined;}
  markTtsShot();
  if (deps.inputTracking.isTabHidden()) {return undefined;}
  if (deps.lazyDemoManager()?.isPlaying) {return undefined;}

  // claimType: a chambered shell claims as its HOST weapon (the
  // authority substitutes the spawn) - the launcher keeps its own sfx
  // and intent id while the shell flies the loaded config's sim.
  if (!quiet) {sfx.shoot(claimType ?? config.weaponType);}
  // Decloak-on-fire: bot senses mask this player's cloak for the reveal
  // window, same rule the server applies to its own bots.
  deps.lazyPlayer().lastFireAt = config.weaponType === WeaponType.SmokeBomb ? -Infinity : performance.now();
  _spawnOrigin.copy(e.origin).addScaledVector(e.dir, MUZZLE_LEAD);
  if (deps.lazyPlayer().thirdPerson) {_spawnOrigin.y -= SHOULDER_DROP;}
  // INSTANT SHOOTING: pure client spawn - the predicted shell leaves
  // the live muzzle, always. (Rewind-mirroring the server's birth epoch
  // made the spawn point ping-dependent - shells visibly spawned ~1m
  // behind a fast skier and blended forward over ~150ms. The server
  // still rewinds its own authoritative shell; any arc divergence is
  // an echo-bind problem, not a feel problem - trajDiv watches it.)
  // Every spawn below claims a wire identity - the nonce is what binds
  // the projectileCreated echo back to this shell. Minting only for
  // needsServerTracking left untracked shells (bomblets, MRV children)
  // registering server-side with no id to link: 'no local shell' warns.
  // needsServerTracking keeps governing the damage-claim path; the nonce
  // costs a map entry, pruned on death.
  const shotId = nextShotId(deps.world.projectileRegistry);
  const { spawnDir, cfg2, bonus } = launchKinematics(deps, config, e);
  fadeChambered(deps, config.weaponType);
  const p = new Projectile(deps.lazyScene(), _spawnOrigin, spawnDir, e.playerVel, cfg2);
  // Probe baseline: snapshot the launch velocity BEFORE the pre-age /
  // click-latency fast-forwards - they gravity-age p.vel along the arc
  // (by design - the server's rewound birth ages identically), so the
  // spawnDrift comparison against post-fast-forward vel read the aging
  // itself as phantom drift (~0.8m/s storms at probe latency).
  const vel0 = p.vel.clone();
  // Birth-lead pre-age: echoes systematically correct shells FORWARD
  // (alS-negative reseats in every dump - the authority's rewound birth
  // ages server shells past the click-time prediction), so fly the
  // prediction forward by the measured lead at spawn. Self-calibrating:
  // the echo residual feeds ownBirthLead. Offline the EMA never leaves 0.
  if (ownBirthLead.seconds > 0) {p.advanceBy(ownBirthLead.seconds);}
  // Birth-instant honesty: the shell logically exists since the CLICK,
  // not since the frame that processed it. Input-to-frame latency (up to
  // a full frame) is exactly the systematic replica-youth the hitvis
  // youthAvg measures (~13ms = 1.3m at bombard speed) - the pre-echo
  // phantom window. Aging the replica by the measured latency aligns it
  // with the server shell, which the birth-queue fix already ages the
  // same way. Consumed once: auto-fire re-shots are frame-timed by
  // design, only the edge-triggered shot carries click latency.
  const inp = deps.lazyPlayer().input;
  if (inp.fireAt >= 0) {
    const lat = Math.max(0, (performance.now() - inp.fireAt) / 1000);
    inp.fireAt = -1;
    // Freshness gate: a click older than one long frame (50ms) is stale -
    // either the frame rate collapsed or the edge belonged to a weapon
    // that never spawns a shell (melee), and fast-forwarding either way
    // births the replica meters off the true arc. Discard instead.
    if (lat > 0.001 && lat <= 0.05) {
      // Fast-forward along the arc, not just the age field: the server
      // shell was born aged and flies ahead by latency x speed - the
      // replica must cover the same span or every pre-echo position is
      // systematically short. Ballistic step matches the integrator
      // (drag over <=50ms is sub-centimeter at these speeds). prevPos
      // stays at the spawn point so the first sweep covers the
      // fast-forwarded span - point-blank victims inside it still paint.
      const g = cfg2.gravity ? -GRAVITY : 0;
      p.pos.x += p.vel.x * lat;
      p.pos.y += p.vel.y * lat - 0.5 * g * lat * lat;
      p.pos.z += p.vel.z * lat;
      p.vel.y -= g * lat;
      p.age = lat;
    }
  }
  // Wire-driven bounce pilot: GL shells in authority rooms replay server
  // keyframes instead of self-deciding reflections (see Projectile).
  if (cfg2.bounces === true && deps.lazyNetworkManager()?.authoritySims()) {p.wireDriven = true;}
  p.directBonus = bonus;
  deps.world.projectiles.push(p);
  p.shooterTeam = deps.world.localTeam ?? null;
  p.shotId = shotId;
  deps.world.projectileRegistry.byShotId.set(p.shotId, p);
  noteShotWt(shotId, config.weaponType);
  noteShellBirth(shotId);
  (p as unknown as { spawnWallMs?: number }).spawnWallMs = performance.now();
  wireProjectileHooks(deps, p, config, e, cfg2);
  sendSpawnClaim(deps, p, config, e, cfg2, { quiet, claimType, vel0 });
  return p;
}

/** Bloom jitter + momentum-cap: derives the spawn dir and the config
 *  the shell actually flies with. Bloom weapons: the CLAIM ships the
 *  raw aim dir - the server seeds the cone itself off this shotId. The
 *  predicted shell draws the same jitter so prediction lands inside
 *  the server's scatter, not its own. Momentum perk: cap the launch
 *  speed, pay the excess back as a direct-hit bonus stamped on the
 *  shell (orig/cap, capped at 1.5x). cfg2 drives BOTH the local sim
 *  and the wire claim - the server's arc replay must see the capped
 *  flight or it diverges. */
function launchKinematics(deps: CombatDeps, config: ProjectileConfig, e: FireArgs): { spawnDir: THREE.Vector3; cfg2: ProjectileConfig; bonus: number } {
  let spawnDir = e.dir;
  if (e.bloomRadius !== undefined) {
    // Counter-seeded cone - the server draws idSeed(playerId) ^ seq; the
    // local player id mirrors the counter per pull (lockstep off rejects).
    const [u1, u2] = jitter01(idSeed(deps.lazyNetworkManager().getLocalPlayerId()) ^ (e.bloomSeq ?? 0));
    const jd = coneDir(e.dir, u1 * Math.PI * 2, Math.sqrt(u2) * e.bloomRadius);
    spawnDir = _flakDir.set(jd.x, jd.y, jd.z).clone();
  }
  const {mods} = deps.lazyPlayer();
  const cap = mods.projSpeedCap;
  const inherit = projectileInherit(config.inherit, mods);
  // maxLifetime scales by the same cut ratio so the capped shell keeps
  // its original flight RANGE (slower = longer alive, not shorter reach).
  const capped = cap > 0 && config.speed > cap;
  // chargeDraw looses: the banked draw scales muzzle speed - the
  // prediction must fly the same arc the server-measured shell does or
  // every partial draw is a mid-flight echo jink. Both cuts compose as
  // one speed here, and lifetime stretches by the same ratio so the
  // slowed shell keeps its original flight RANGE, not its lifetime.
  const speed = (capped ? cap : config.speed) * (e.speedMult ?? 1);
  const cfg2 = speed !== config.speed || inherit !== (config.inherit ?? 0.5)
    ? Object.assign({}, config, { speed, maxLifetime: (config.maxLifetime ?? 12) * (config.speed / speed), inherit })
    : config;
  // chargeDraw trail follows the draw: speedMult IS the linear charge
  // proxy (minSpeed + range*frac)/speed, so a tap leaves a faint wisp
  // and a full draw streaks at the config's full presence. Only touches
  // the per-shot clone - the shared config table stays pristine.
  if (e.speedMult !== undefined && cfg2.ribbonWidth !== undefined) {
    cfg2.ribbonWidth *= e.speedMult;
    if (cfg2.ribbonLife !== undefined) {cfg2.ribbonLife *= 0.5 + 0.5 * e.speedMult;}
  }
  const bonus = cap > 0 && config.speed > cap ? Math.min(1.5, config.speed / cap) : 1;
  return { spawnDir, cfg2, bonus };
}

/** Record + FX hooks: demo recording of the fired event (and the bounce
 *  callback the recorder needs), plus the ray-burst discharge visuals
 *  (remote railgun: beam flash along the slug's velocity line +
 *  capacitor zap at the discharge point - the damage is the normal
 *  explosion claim at the resolved endpoint, this is pure FX). */
function wireProjectileHooks(deps: CombatDeps, p: Projectile, config: ProjectileConfig, e: FireArgs, cfg2: ProjectileConfig): void {
  const demoManager = deps.lazyDemoManager();
  if (demoManager?.isRecording) {
    const velocity = e.dir.clone().normalize().multiplyScalar(cfg2.speed).addScaledVector(e.playerVel, cfg2.inherit ?? 0.5);
    p.demoProjectileId = demoManager.recordProjectileFired(
      { x: _spawnOrigin.x, y: _spawnOrigin.y, z: _spawnOrigin.z },
      { x: velocity.x, y: velocity.y, z: velocity.z },
      config.weaponType
    );
    p.onDemoBounce = (pos, vel, normal): void => {
      if (p.demoProjectileId) {demoManager.recordProjectileBounce(p.demoProjectileId, pos, vel, normal);}
    };
  }
  if (config.rayBurst) {
    const beamColor = config.glowColor;
    p.onRayBurst = (from, to): void => {
      deps.lazyEffects().spawnBeam(from, to, beamColor);
      sfx.at(from, 'shot_energy', 0.9, 1.3);
    };
  }
}

/** Send shot to server so remote clients see it (weaponType selects
 *  their visual config). The claim MUST carry the same
 *  inherited-velocity flight the Projectile sim runs - omitting
 *  playerVel*0.5 makes the server's arcBlockedAt replay a slower,
 *  undeflected arc that clips walls the real shell cleared ("flight
 *  blocked" rejects on honest hits). Simmed weapons go claimless: the
 *  intent is all we send - the server spawns its own authoritative
 *  shell and echoes shotId on projectileCreated, which
 *  linkOwnProjectile binds to this predicted shell. Contact and blast
 *  outcomes arrive as broadcasts. quiet = one pellet of a burst fan:
 *  the pull sends ONE intent and the server fans the whole spread
 *  itself, echoing a pellet index. Non-simmed shells (bomblets,
 *  cookoff scatter) are prediction-only - the server's own
 *  carrier/body sim owns every authoritative spawn, so nothing claims
 *  a spawn over the wire anymore. */
function sendSpawnClaim(deps: CombatDeps, p: Projectile, config: ProjectileConfig, e: FireArgs, cfg2: ProjectileConfig, claim: { quiet: boolean; claimType?: number; vel0?: THREE.Vector3 }): void {
  const { quiet, claimType, vel0 } = claim;
  const velocity = e.dir.clone().normalize().multiplyScalar(cfg2.speed).addScaledVector(e.playerVel, 0.5);
  // NetProbe: claimed-vs-flown drift - must stay ~0 or the server's
  // arc replay diverges (the 'flight blocked' phantom-reject class).
  // Jittered shells (bloom cones) SKIP this: their claim is the RAW
  // aim dir by design - the server re-derives the identical seeded
  // jitter off shotId, so |claimVel - p.vel| measures the cone angle,
  // not a bug (chaingun spray read as a 24 m/s "drift" storm).
  if (e.bloomRadius === undefined) {spawnDrift(velocity.distanceTo(vel0 ?? p.vel));}
  if (serverSimmed(claimType ?? config.weaponType) && !quiet) {
    deps.lazyNetworkManager().sendShotFired({
      weaponType: claimType ?? config.weaponType,
      dir: { x: e.dir.x, y: e.dir.y, z: e.dir.z },
      pos: { x: _spawnOrigin.x, y: _spawnOrigin.y, z: _spawnOrigin.z },
      // The claim carries our live velocity so the server spawns with
      // the SAME inherited flight - the echo then matches prediction
      // and reanchorTo converges to ~zero instead of a mid-air jink.
      vel: { x: e.playerVel.x, y: e.playerVel.y, z: e.playerVel.z },
      shotId: p.shotId ?? undefined,
      drawMs: e.drawMs,
    });
  }
}

// Belt items release mid-throw-anim; compute fresh aim at release time
// (player may be skiing fast - stale origin would be meters off)
function freshFireArgs(deps: CombatDeps): FireArgs {
  const player = deps.lazyPlayer();
  return {
    origin: player.pos.clone(),
    dir: new THREE.Vector3(
      Math.cos(player.pitch) * Math.sin(player.yaw),
      Math.sin(player.pitch),
      Math.cos(player.pitch) * Math.cos(player.yaw)
    ).normalize(),
    playerVel: player.vel.clone(),
  };
}

// Belt loadout → the projectile it throws. Belt sticky reuses the
// launcher's glue bomb - same fuse, same chain rule, hand-thrown arc.
const BELT_THROWS: Record<BeltItem, ProjectileConfig> = {
  disc: BELT_DISC_CONFIG,
  pushdisc: BELT_DISC_PUSH_CONFIG,
  grenade: GRENADE_CONFIG,
  cluster: CLUSTER_CONFIG,
  javelin: JAVELIN_CONFIG,
  sticky: BELT_STICKY_CONFIG,
  impact: IMPACT_CONFIG,
  conc: CONC_CONFIG,
  remoterailgun: REMOTE_RAILGUN_CONFIG,
  armornade: ARMORNADE_CONFIG,
  proxy: PROXY_CONFIG,
  satchel: SATCHEL_CONFIG,
  heal: HEALNADE_CONFIG,
  hook: HOOK_CONFIG,
  chain: CHAIN_CONFIG,
  emp: EMP_CONFIG,
  stone: STONE_CONFIG,
  smoke: SMOKE_CONFIG,
};

// Chamber/loose lane race: loadItem rides the reliable lane, shotFired
// volatile - a loose inside the transit skew reaches the server first
// and spawns a PLAIN shell (arrow damage paid, no tip blast; the
// predicted blast was already suppressed waiting on the wire). Hold
// the host weapon's trigger until the toggle has had time to land.
const CHAMBER_SETTLE_MS = 150;
let lastLoadItem: { wt: number; at: number } | null = null;

/** Ms left in the chamber-settle window for this weapon's loadable
 *  host, else 0 - only the INTO weapon's shots can reorder against the
 *  toggle, so every other trigger passes untouched. */
function chamberSettleDelay(deps: CombatDeps, wt: number): number {
  const pend = lastLoadItem;
  if (pend === null || deps.lazyNetworkManager()?.isConnected() !== true) {return 0;}
  if (getWeaponStats(pend.wt)?.loadable?.into !== wt) {return 0;}
  return Math.max(0, CHAMBER_SETTLE_MS - (performance.now() - pend.at));
}

function onBelt(deps: CombatDeps, _e: FireArgs, item: BeltItem): void {
  const p = deps.lazyPlayer();
  // Ordnance economy: a dry belt can't throw - server enforces the same
  // rule on the spawn claim, this gate just saves the animation/no-op.
  const config = BELT_THROWS[item] ?? BELT_DISC_CONFIG;
  const cost = beltThrowCost(config.weaponType);
  // Chamberable shell (stats.loadable): the belt press with the host
  // weapon out rams it down the bore instead of throwing - the next
  // trigger sends it (fireWeapon), and a second belt press slides it
  // back into the belt with the charge. The authority toggles the same
  // way on the loadItem intent.
  const spec = getWeaponStats(config.weaponType).loadable;
  // Namespace trap: currentWeapon is a wid (slot index), spec.into a
  // weaponType (wire id) - the coincidence wid0==wt0 is all that ever
  // chambered a javelin; convert or every non-zero-slot host is unreachable.
  const heldWt = weaponDef(p.currentWeapon).weaponType;
  if (spec !== undefined && heldWt === spec.into) {
    const timeScale = BELT_THROW_TIME[item] ?? 1;
    deps.lazyViewModel()?.startThrow(timeScale);
    setTimeout((): void => {
      const pl = deps.lazyPlayer();
      if (pl.isDead || weaponDef(pl.currentWeapon).weaponType !== spec.into) {return;}
      if (pl.loadedShell === config.weaponType) {
        pl.loadedShell = undefined;
        pl.beltCharges = Math.min(BELT_MAX, pl.beltCharges + cost);
      } else if (pl.loadedShell === undefined && pl.beltCharges >= cost) {
        pl.beltCharges -= cost;
        pl.loadedShell = config.weaponType;
      } else {return;}
      deps.lazyNetworkManager()?.sendLoadItem(config.weaponType);
      lastLoadItem = { wt: config.weaponType, at: performance.now() };
      deps.lazyViewModel()?.setLoadedSpear(pl.loadedShell !== undefined, pl.loadedShell);
    }, THROW_RELEASE * timeScale * 1000);
    return;
  }
  if (p.beltCharges < cost) {return;}
  // Some throws are a deliberate plant, not a flick - the anim stretch and
  // the release delay must agree or the bomb leaves the hand early.
  const timeScale = BELT_THROW_TIME[item] ?? 1;
  deps.lazyViewModel()?.startThrow(timeScale);
  // Dying mid wind-up must not release - the server rejects dead-player
  // claims, leaving a local ghost projectile.
  setTimeout((): void => {
    const pl = deps.lazyPlayer();
    if (pl.isDead || pl.beltCharges < cost) {return;}
    pl.beltCharges -= cost;
    // The javelin's juice is the THROW - a speedline whip on release so a
    // spear leaving the hand reads as force, not a lob.
    if (item === 'javelin') {deps.lazySpeedLines?.().burst();}
    spawnProjectile(deps, config, freshFireArgs(deps));
  }, THROW_RELEASE * timeScale * 1000);
}

// Pellet fan (flak/shotgun): one trigger = a poisson-disc spread of
// projectiles - even coverage without clumping, rotated per shot so the
// pattern isn't visually memorized. One shot sfx for the whole burst.
function spawnFan(deps: CombatDeps, config: ProjectileConfig, e: FireArgs, count: number, spread: number): void {
  sfx.shoot(config.weaponType);
  const simmed = serverSimmed(config.weaponType);
  // Authority fans are a deterministic Vogel spiral (RoomProjectiles.spawn)
  // - predicting a different point set guarantees every pellet re-anchors
  // onto a foreign arc and ghosts hits the server can't make. Same basis,
  // same index order; shared stats override the def's cosmetic values.
  const st = getWeaponStats(config.weaponType);
  const n = simmed && st?.burst ? st.burst : count;
  const sp = simmed && st?.pelletSpread !== undefined ? st.pelletSpread : spread;
  let rx = -e.dir.z, rz = e.dir.x; const ry = 0;
  const rl = Math.hypot(rx, rz);
  if (rl < 1e-8) {rx = 1; rz = 0;} else {rx /= rl; rz /= rl;}
  const ux = ry * e.dir.z - rz * e.dir.y, uy = rz * e.dir.x - rx * e.dir.z, uz = rx * e.dir.y - ry * e.dir.x;
  const golden = Math.PI * (3 - Math.sqrt(5));
  const registry = deps.world.projectileRegistry;
  // Simmed fans ride ONE intent per pull - the server fans the spread
  // itself and echoes pellet indices, so each predicted pellet registers
  // under its own `${pullId}#${idx}` slot for the echo bind.
  const pullId = simmed ? nextShotId(registry) : '';
  for (let i = 0; i < n; i += 1) {
    const r = Math.sqrt((i + 0.5) / n) * sp;
    const a = i * golden;
    const ox = Math.cos(a) * r, oy = Math.sin(a) * r;
    _flakDir.set(
      e.dir.x + rx * ox + ux * oy,
      e.dir.y + ry * ox + uy * oy,
      e.dir.z + rz * ox + uz * oy).normalize();
    const p = spawnProjectile(deps, config, { origin: e.origin, dir: _flakDir.clone(), playerVel: e.playerVel }, true);
    if (p && simmed) {
      p.fanSlot = `${pullId}#${i}`;
      p.pullShotId = pullId;
      registry.byFanSlot.set(p.fanSlot, p);
    }
  }
  if (simmed) {
    deps.lazyNetworkManager().sendShotFired({
      weaponType: config.weaponType,
      dir: { x: e.dir.x, y: e.dir.y, z: e.dir.z },
      pos: { x: e.origin.x, y: e.origin.y, z: e.origin.z },
      vel: { x: e.playerVel.x, y: e.playerVel.y, z: e.playerVel.z },
      shotId: pullId,
    });
  }
}

// Trigger dispatch: kick + spawn shape come from the def. 'beam' never
// reaches here - combat.ts routes it to the lightning module, which owns
// its own tick/raycast loop.
/** Spend gates ahead of any spawn - a refused pull must not charge
 *  energy or ammo, arm recoil, or draw a ghost shell prediction. */
function spendFireGates(deps: CombatDeps, def: WeaponDef, e: FireArgs): boolean {
  // Class lock ahead of every spend - a refused pull must not charge
  // energy or ammo, and must not spawn the ghost shell prediction.
  if (!deps.lazyPlayer().armory.kitLocked && !classCanFire(deps.lazyPlayer().appliedClass, def.config.weaponType)) {return false;}
  // Energy-paid weapons (Blaster): the jet tank IS the magazine - the
  // shared payShotCost gate keeps client prediction, server intent and
  // bot fire on one formula; a dry tank can't draw a ghost bolt.
  if (!payShotCost(def.config.weaponType, '', (): number => deps.lazyPlayer().energy,
    (_id, n): void => { const pl = deps.lazyPlayer(); pl.energy = Math.max(0, pl.energy - n); })) {return false;}
  // Pool ammo (PlasmaGun pilot): the predicted debit mirrors the server's
  // intent gate - a desync reject just closes the ledger, no ghost bolt.
  if (!spendAmmo(deps.lazyPlayer().ammoPool, def.config.weaponType, performance.now() / 1000)) {return false;}
  // Deploy weapons (howitzer): feet on dirt and not skiing, or the pull
  // is dead. Ahead of the recoil arm so a refused shot can't arm it.
  if (getWeaponStats(def.config.weaponType).groundedOnly
    && (!deps.lazyPlayer().onGround || deps.lazyPlayer().getInputState().skiHeld)) {return false;}
  // Launcher recoil (howitzer): momentum opposite the shot. Aimed up off
  // dirt the kick is the fall damage; airborne it's propulsion.
  const recoil = getWeaponStats(def.config.weaponType).recoilImpulse ?? 0;
  if (recoil > 0) {
    deps.lazyPlayer().movement.impulse({ x: -e.dir.x * recoil, y: -e.dir.y * recoil, z: -e.dir.z * recoil });
    // The kick alone under-measures as a fall - arm the sim's fall
    // multiplier so the next landing reads the impact it felt like.
    deps.lazyPlayer().movement.armFallBoost(3);
  }
  deps.lazyViewModel()?.kick(def.kick);
  return true;
}

/** Chambered shell (stats.loadable): the host weapon's trigger sends the
 *  loaded belt projectile instead of its own - the claim rides the HOST's
 *  weaponType so the authority's simmedShot swaps the spawn identically.
 *  A weapon the row doesn't declare never reaches this. */
function fireChamberedShell(deps: CombatDeps, def: WeaponDef, e: FireArgs): boolean {
  const ld = deps.lazyPlayer().loadedShell;
  if (ld === undefined) {return false;}
  const lspec = getWeaponStats(ld)?.loadable;
  if (lspec?.into !== def.config.weaponType) {return false;}
  const cfg = Object.values(BELT_THROWS).find((c): boolean => c.weaponType === ld);
  deps.lazyPlayer().loadedShell = undefined;
  deps.lazyViewModel()?.setLoadedSpear(false);
  // Tip inversion: no substitution - the host's own shell flies, stamped
  // tipped. The payload is the authority's business (variant on the
  // claim); the replica just needs the stamp so its impact reads as a
  // blast, not a puncture.
  if (lspec.tip === true) {
    const shot = spawnProjectile(deps, def.config, e);
    if (shot) {
      shot.applyVariant(PROJVAR_TIPPED);
      // Paint/credit mirror of the authority's dmgMult fold: cap x (charge +
      // flat/row). directBonus IS the cap bonus fresh out of spawnProjectile,
      // so this one multiplication reproduces the server's directBonus
      // bit-for-bit - the number that pops up is the number it pays.
      const row = getWeaponStats(def.config.weaponType)?.directDamage ?? 1;
      shot.directBonus = (shot.directBonus ?? 1) * ((e.dmgScale ?? 1) + TIP_FLAT_DIRECT / row);
    }
    return true;
  }
  if (cfg) {
    const shot = spawnProjectile(deps, cfg, e, false, def.config.weaponType);
    if (shot) {
      shot.directBonus = (shot.directBonus ?? 1) * (lspec.dmgMult ?? 1);
      shot.applyVariant(PROJVAR_LOADED); // charged tight-coil - mirrors the edge replicas draw
    }
  }
  return true;
}

function fireWeapon(deps: CombatDeps, def: WeaponDef, e: FireArgs): void {
  // A chamber toggle still in flight: defer the whole pull (gates,
  // kick, claim) until the reliable copy has had time to beat the
  // volatile shotFired. fireTimer was already spent by the trigger
  // tick, so the delay can't stack into a burst.
  const settleIn = chamberSettleDelay(deps, def.config.weaponType);
  if (settleIn > 0) {
    setTimeout((): void => {
      const pl = deps.lazyPlayer();
      // The bank may have been swapped or the body died during the
      // wait - a stale def must not loose the weapon no longer held.
      if (pl.isDead || weaponDef(pl.currentWeapon).weaponType !== def.config.weaponType) {return;}
      fireWeapon(deps, def, e);
    }, settleIn);
    return;
  }
  if (!spendFireGates(deps, def, e)) {return;}
  if (fireChamberedShell(deps, def, e)) {return;}
  if (def.pellets) { spawnFan(deps, def.config, e, def.pellets.count, def.pellets.spread); return; }
  if (def.bloom) {
    // Bloom: claim the RAW aim dir - the server owns the cone. The
    // predicted shell jitters inside spawnProjectile off the same
    // shotId seed. player.bloom drives both the jitter radius here and
    // the HUD arms; it grows after the shot lands, like the server's.
    const pl = deps.lazyPlayer();
    const drawRadius = def.bloom.base + pl.bloom;
    const p = spawnProjectile(deps, def.config, { origin: e.origin, dir: e.dir, playerVel: e.playerVel,
      bloomRadius: drawRadius, bloomSeq: pl.bloomSeq });
    // Keep the draw on the shell - the spawn echo carries the server's
    // drawn dir, and the bind solver recovers the seq it used when the
    // counters skew (a dropped claim).
    if (p) {p.bloomDraw = { seq: pl.bloomSeq, base: e.dir.clone(), radius: drawRadius, vel0: e.playerVel.clone() };}
    pl.bloomSeq += 1;
    pl.bloom = Math.min(def.bloom.max, (pl.bloom + def.bloom.rate) * def.bloom.exp);
    pl.bloomDecay = def.bloom.decay; // residue drains at the growing weapon's rate (swap-safe)
    return;
  }
  const plain = spawnProjectile(deps, def.config, e);
  // Untipped charge-draw loose: fold the charge damage scale the same way -
  // a tap paints what a tap pays instead of the full-draw row figure.
  if (plain && e.dmgScale !== undefined) {plain.directBonus = (plain.directBonus ?? 1) * e.dmgScale;}
}

// Terrain contact: march the fist ray against the heightfield. A swing
// that reaches dirt relocates the whole punch FX to the contact point - 
// punching the ground should read as punching the ground, not air near it.
function meleeGroundContact(playerPos: THREE.Vector3, dir: THREE.Vector3, terrain: ReturnType<CombatDeps['lazyTerrain']>, range = MELEE_RANGE): THREE.Vector3 | null {
  for (let d = 0.4; d <= range; d += 0.4) {
    _meleeProbe.copy(playerPos).addScaledVector(dir, d);
    if (_meleeProbe.y - terrain.getHeight(_meleeProbe.x, _meleeProbe.z) < 0.4) {
      return _meleeProbe.clone();
    }
  }
  return null;
}

// Swing presentation: the swipe that sells the arc, the punch puff at
// the resolved contact point, a scorch + dirt spray + thud on terrain
// hits, and the camera kick. All visuals - the damage/force side stays
// in melee() below.
//
// The FX are TIMED TO THE ANIMATION, not to the keypress: the whoosh
// goes with the strike and the impact lands on the contact frame ~130ms
// later. Feedback that arrives before the hammer does reads as lag
// rather than weight, and the hit number popping a beat after the press
// is what sells the connect.
function meleeSwingFx(deps: CombatDeps, e: FireArgs, fxPos: THREE.Vector3, groundHit: THREE.Vector3 | null, hitAt: THREE.Vector3[], meleeDamage: number): void {
  const player = deps.lazyPlayer();
  const stats = getWeaponStats(WeaponType.Melee);
  const landed = hitAt.length > 0;
  const vm = deps.lazyViewModel();
  // The flavor prop swap syncs here - the props render only during
  // swings, so swing-time is the whole sync surface (weaponsGeo).
  if (vm) {syncMeleeProp(vm.hammerGroup, player.appliedMeleeFlavor);}
  vm?.swing(landed, player.appliedMeleeFlavor); // landed = connect dwell - the head stops on them
  const mirrored = vm?.swingMirrored ?? false;
  const flavor = player.appliedMeleeFlavor;
  // Sword blade trail (swingTrails.swordTrailStart) is parked: it read
  // wrong in play. The smear below is the effect again. Re-enable by
  // starting the trail here and gating the smear on it.
  const swordTrailed = false;
  const swingTimes = meleeSwingTimes(player.appliedMeleeFlavor);
  // The whoosh and the slash arc belong to the STRIKE, not to the press:
  // the smear appearing a frame after the keypress read as a white flash
  // that landed before the hammer did.
  window.setTimeout((): void => {
    sfx.shoot(WeaponType.Melee);
    // The slash arc - the actual "swing" read. One smear along the chop
    // (the hammer smacks sideways), pinned to the camera so it can't lag
    // behind at speed. It peaks with the contact and fades after it.
    // The smear leans with the chop - mirrored backswing, mirrored tilt.
    // The maul smashes down, not across: a steeper, wider, duller streak
    // reads as a blunt impact instead of a blade's bright slash.
    const maul = flavor === 'maul';
    // The sword's edge is a thin line, so its streak is too - the default
    // 0.42 band read as a blunt slab on a blade.
    const width: Partial<Record<string, number>> = { maul: 0.6, sword: 0.18 };
    // The sword pilot draws its own blade trail from the prop's edge
    // path; the smear is the fallback when the prop wasn't loaded.
    if (!swordTrailed) {
      swingArcView(deps.lazyScene(), deps.lazyCamera(),
        maul ? 0xC9_BB_9E : 0x9F_D8_FF,
        (mirrored ? -1 : 1) * (maul ? 1.15 : 0.65),
        width[flavor] ?? 0.42);
    }
  }, swingTimes.strike * 1000);
  window.setTimeout((): void => {
    const at = landed ? hitAt[0]! : (groundHit ?? fxPos);
    deps.world.explosions.push(new Explosion(
      deps.lazyScene(), at, true, 0, deps.lazyTerrain(),
      (stats.aoeRadius * 0.7) / EXPLOSION_VFX_RADIUS, 0xAA_DD_FF, 'punch',
    ));
    screenShake.blast(at, stats.aoeRadius, player.pos);
    if (landed) {
      // The number pops WITH the hit, not with the press.
      for (const h of hitAt) {deps.lazyDamageNumbers().spawn(h, meleeDamage, '#aaddff', deps.lazyCamera());}
      deps.lazyHud().showHitMarker();
      // The crack that sells it - positional impact on a confirmed hit.
      sfx.at(at, 'impact', 1);
      sfx.hitMarker(true);
      // Contact sparks + a shake bump - feedback that says HOW HARD.
      fxPuff(at, {
        count: 10, pos: [0.3, 0.3, 0.3],
        velMin: [-5, 1, -5], velMax: [5, 6, 5],
        lifeMin: 0.12, lifeMax: 0.35, sizeScale: 1,
        colA: [0.6, 0.85, 1], colB: [0.3, 0.5, 0.9], additive: true,
      });
      screenShake.add(0.22);
    }
    if (groundHit) {
      deps.world.scorches.push(new ScorchDecal(deps.lazyScene(), deps.lazyTerrain(), groundHit, 1.4));
      // Dirt spray kicked up off the fist - brown, gravity-bound, short.
      fxPuff(groundHit, {
        count: 14, pos: [0.4, 0.1, 0.4],
        velMin: [-3.5, 2.5, -3.5], velMax: [3.5, 8, 3.5],
        lifeMin: 0.25, lifeMax: 0.7, sizeScale: 1.6,
        colA: [0.32, 0.26, 0.18], colB: [0.5, 0.42, 0.3],
      });
      sfx.at(groundHit, 'slam_thud', 0.9);
      screenShake.add(0.28);
    }
    deps.lazySpeedLines?.().surge(player.pos, at, 0xAA_DD_FF, 8);
    screenShake.swingKick(1, landed);
  }, swingTimes.contact * 1000);
}

/** The victim sweep - split out of melee() so the swing orchestration
 *  reads as intent -> victims -> feedback -> wire, not a branch thicket.
 *  Prediction must mirror the server cone exactly (one swept cone,
 *  per-flavor rows). */
function meleeVictimSweep(deps: CombatDeps, hooks: FireHooks, player: ReturnType<CombatDeps['lazyPlayer']>, dir: THREE.Vector3, flavor: (typeof MELEE_FLAVORS)[keyof typeof MELEE_FLAVORS], serverPaid: boolean): THREE.Vector3[] {
  const hitAt: THREE.Vector3[] = [];
  for (const t of deps.targets) {
    if (t.dead) {continue;}
    _meleeToT.copy(t.pos).sub(player.pos);
    const dist = _meleeToT.length();
    if (dist > flavor.reach + (t.hitRadius ?? t.radius)) {continue;}
    _meleeToT.divideScalar(dist || 1);
    if (_meleeToT.dot(dir) < flavor.arcDot) {continue;}
    t.applyKnockback(player.pos, flavor.knockback, true); // directed shove - server recomputes the same impulse in meleeSweep
    hitAt.push(t.pos.clone());
    deps.reportTargetDamage?.(t, flavor.damage);
    if (t.takeDamage(flavor.damage, { serverPaid })) {hooks.onTargetDestroyed(t, t.vel, WeaponType.Melee);}
    else if (!t.hideHealthBar) {deps.lazyHealthBarSystem().spawnBall(t, flavor.damage, t.health);}
  }
  return hitAt;
}

// Melee sweep - the arc check happens around a point pushed forward
// centered ahead of the fist so the puncher is outside its own radius.
function melee(deps: CombatDeps, hooks: FireHooks, e: FireArgs): void {
  fadeChambered(deps, WeaponType.Melee);
  const player = deps.lazyPlayer();
  const stats = getWeaponStats(WeaponType.Melee);
  // The flavor row overrides the shared swing numbers - prediction must
  // read the same row the server re-derives (one swept cone, per-flavor
  // rows). APPLIED flavor, never the menu pick: the flip lands at the
  // life boundary the server banks on.
  const flavor = MELEE_FLAVORS[player.appliedMeleeFlavor] ?? MELEE_FLAVORS.mace;
  const meleeDamage = flavor.damage;
  const meleeRange = flavor.reach;
  // decloak-on-fire, melee terms: the server backdates the same stamp so
  // the window closes MELEE_REVEAL_S after the swing, not the 2s a gun
  // pays - the telltale must match what enemies actually see.
  player.lastFireAt = performance.now() - (SHOOT_REVEAL_S - MELEE_REVEAL_S) * 1000;
  _meleeHitPos.copy(player.pos).addScaledVector(e.dir, meleeRange * 0.7);

  const groundHit = meleeGroundContact(player.pos, e.dir, deps.lazyTerrain(), meleeRange);

  // Connected rooms pay the creature cone from the swing intent itself
  // (server derives pos/dir) - claiming the contact too would double-pay.
  const serverPaid = deps.lazyNetworkManager()?.authoritySims() === true;

  // Hit positions are banked; the FEEDBACK fires on the animation's
  // contact frame (see meleeSwingFx). The damage itself resolves now - 
  // the server adjudicates the swing intent, and a late damage apply
  // would desync the predicted health.
  const hitAt = meleeVictimSweep(deps, hooks, player, e.dir, flavor, serverPaid);

  // Swing FX - the swing itself plus the contact-frame feedback.
  meleeSwingFx(deps, e, groundHit ?? _meleeHitPos, groundHit, hitAt, meleeDamage);

  // The swing intent rides shotFired - the server derives the arc point
  // itself and relays the fire for observers. pos rides along so the
  // sweep anchors at the claimed eye, not an estimated rewind.
  const networkManager = deps.lazyNetworkManager();
  if (networkManager?.isConnected()) {
    networkManager.sendShotFired({
      weaponType: WeaponType.Melee, dir: { x: e.dir.x, y: e.dir.y, z: e.dir.z },
      pos: { x: e.origin.x, y: e.origin.y, z: e.origin.z },
      // The swing pays real damage - a nonce makes its intent ledger
      // resends + reclaim replays dedupe-safe (server shotDup) instead
      // of best-effort.
      shotId: nextShotId(deps.world.projectileRegistry),
    });
  }
  // igun: the punch IS the blast envelope - server pays aoeDamage×10,
  // so the predicted splash number/health dip reads the same law here
  // (impact.ts applies the identical mult for projectile splash).
  hooks.applyForceToRemotes({ pos: _meleeHitPos, radius: stats.aoeRadius, force: stats.knockbackForce, forceMode: 'push', aoeDamage: deps.world.igun === true ? stats.aoeDamage * IGUN_AOE_MULT : stats.aoeDamage, directHitTargetId: null, forceMultiplier: 1, weaponType: WeaponType.Melee });
}
export function createFire(deps: CombatDeps, hooks: FireHooks) {

  return {
    spawnProjectile: (c: ProjectileConfig, e: FireArgs, quiet = false): Projectile | undefined => spawnProjectile(deps, c, e, quiet),
    fireWeapon: (d: WeaponDef, e: FireArgs): void => fireWeapon(deps, d, e),
    onBelt: (e: FireArgs, item: BeltItem): void => onBelt(deps, e, item),
    onMelee: (e: FireArgs): void => melee(deps, hooks, e),
  };
}
