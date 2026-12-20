import * as THREE from 'three';

import { MAX_HEALTH } from '../core/config.js';
import { CLASS_STATS } from '../../../shared/botClasses.js';
import { REPAIR_ARMOR_MULT } from '../../../shared/weapons.js';

import type { Ball, Targetable } from '../entities/balls.js';
import { ndcToClient } from './ndcScreen.js';

// Scratch vectors - update() iterates bars sequentially, safe to share
const _cameraPos = new THREE.Vector3();
const _cameraDir = new THREE.Vector3();
const _targetPos = new THREE.Vector3();
const _toTarget = new THREE.Vector3();
const _projected = new THREE.Vector3();

interface HealthBar {
  playerId?: string;
  ball?: Targetable;
  damage: number;
  flashTimer: number;
  delayTimer: number;
  life: number;
  maxHealth: number;
  currentHealth: number;
  currentArmor: number;
  el: HTMLDivElement;
  bgEl: HTMLDivElement;
  healthEl: HTMLDivElement;
  armorEl: HTMLDivElement;
  satEl: HTMLDivElement;
  whiteEl: HTMLDivElement;
}

const BAR_WIDTH = 40;
const BAR_HEIGHT = 5;
const FLASH_DURATION = 0.12;
const DELAY_DURATION = 0.3;
const BAR_LIFETIME = 5; // hit-popup linger - a wounded readout, not a flash
const REPAIR_LINGER = 0.4; // weld bar outlives the beam by a beat - no flicker between ticks

/** Structural repair target - deployables.ts Item satisfies this; kept
 *  structural so ui/ doesn't import the game module. */
export interface RepairTarget {
  pos: THREE.Vector3;
  dead: boolean;
  /** Base assets only - a downed generator/sensor/turret already reads
   *  via its darkened hull + smoke; an empty vitals bar on top is noise.
   *  While downed the bar only survives an active weld's ~100ms refresh. */
  downed?: boolean;
  v: { health: number; armor: number; maxHealth: number };
}

export class HealthBarSystem {
  private bars: Map<string, HealthBar> = new Map();
  private ballBars: Map<Targetable, HealthBar> = new Map();
  // Last authoritative health per player - persists beyond bar lifetime so
  // damage predictions accumulate across hits spaced wider than BAR_LIFETIME
  private knownHealth: Map<string, number> = new Map();
  // Last authoritative armor per player - shown as yellow segment on the bar
  private knownArmor: Map<string, number> = new Map();
  // Per-player max from the wire armorClass - a heavy bar drawn against a
  // flat 100 reads full until the target is under half health.
  private knownMax: Map<string, number> = new Map();
  private container: HTMLDivElement;
  private camera: THREE.Camera;

  constructor(camera: THREE.Camera) {
    // oxlint-disable-next-line no-this-alias -- the module singleton IS the diag census seam
    activeHealthBars = this;
    this.camera = camera;

    const style = document.createElement('style');
    style.textContent = `
      #healthbar-container {
        position: absolute; inset: 0; pointer-events: none; overflow: hidden;
      }
      .enemy-hpbar {
        position: absolute;
        width: ${BAR_WIDTH}px;
        height: ${BAR_HEIGHT}px;
        transform: translate(-50%, -50%);
        display: none;
      }
      .enemy-hpbar .bg {
        position: absolute; inset: 0;
        background: rgba(217, 38, 38, 0.2);
        border-radius: 1px;
      }
      .enemy-hpbar .health {
        position: absolute; top: 0; left: 0; height: 100%;
        background: rgba(217, 38, 38, 0.9);
        border-radius: 1px;
      }
      .enemy-hpbar.ally .bg {
        background: rgba(60, 200, 90, 0.2);
      }
      .enemy-hpbar.ally .health {
        background: rgba(60, 200, 90, 0.9);
      }
      .enemy-hpbar .white {
        position: absolute; top: 0; left: 0; height: 100%;
        background: rgba(255, 255, 255, 1.0);
        border-radius: 1px;
        display: none;
      }
      .enemy-hpbar .armor {
        position: absolute; top: 100%; left: 0; height: 2px;
        background: rgba(90, 200, 255, 0.95);
        border-radius: 1px;
        display: none;
      }
      .enemy-hpbar .armor.player-armor {
        top: 0; height: 100%;
        background: rgba(255, 200, 50, 0.9);
        border-radius: 1px;
        display: none;
      }
      .enemy-hpbar .armor-sat {
        position: absolute; top: 0; height: 100%;
        background: repeating-linear-gradient(45deg, rgba(122, 99, 36, 0.9) 0 3px, rgba(74, 63, 28, 0.9) 3px 6px);
        border-radius: 1px;
        display: none;
      }
    `;
    document.head.append(style);

    this.container = document.createElement('div');
    this.container.id = 'healthbar-container';
    document.body.append(this.container);
  }

  spawn(playerId: string, damage: number, health: number, armor?: number): void {
    this.upsertBar(playerId, damage, health, armor);
  }

  // Repair-weld bars - keyed by the item itself; health/armor read LIVE
  // off item.v every frame so the bar visibly climbs with the beam,
  // not just on the tick that spawned it. A short linger absorbs the
  // 100ms fire interval; release the trigger and it fades out.
  private repairBars = new Map<RepairTarget, { bar: HealthBar; armorEl: HTMLDivElement }>();

  /** Beam is touching this item right now - show/refresh its vitals. */
  showRepair(item: RepairTarget): void {
    this.showVitals(item, true, REPAIR_LINGER); // welded things are friendly by definition
  }

  /** Took damage - same live-vitals bar, ally color only for our team's
   *  gear; lingers like a hit popup, not the weld tick. */
  showDamage(item: RepairTarget, ally: boolean): void {
    this.showVitals(item, ally, BAR_LIFETIME);
  }

  private showVitals(item: RepairTarget, ally: boolean, linger: number): void {
    let r = this.repairBars.get(item);
    if (!r) {
      const el = this.createBarEl();
      el.classList.toggle('ally', ally);
      const armorEl = document.createElement('div');
      armorEl.className = 'armor';
      el.append(armorEl);
      r = {
        bar: {
          damage: 0, flashTimer: 0, delayTimer: 0, life: 0,
          maxHealth: item.v.maxHealth, currentHealth: item.v.health,
          currentArmor: item.v.armor ?? 0,
          el, bgEl: el.querySelector('.bg')!, healthEl: el.querySelector('.health')!,
          armorEl,
          satEl: el.querySelector('.armor-sat')!,
          whiteEl: el.querySelector('.white')!,
        },
        armorEl,
      };
      this.repairBars.set(item, r);
    }
    const rr = this.repairBars.get(item)!;
    rr.bar.life = linger;
  }

  private removeRepair(item: RepairTarget): void {
    const r = this.repairBars.get(item);
    if (r) { r.bar.el.remove(); this.repairBars.delete(item); }
  }

  spawnBall(ball: Targetable, damage: number, health: number): void {
    const bar = this.ballBars.get(ball);
    if (bar) {
      this.resetBar(bar, damage, health);
      return;
    }
    this.ballBars.set(ball, this.createHealthBar(damage, health, ball.maxHealth ?? 3, undefined, ball));
  }

  predictDamage(playerId: string, damage: number): void {
    const bar = this.bars.get(playerId);
    const base = bar ? bar.currentHealth : (this.knownHealth.get(playerId) ?? this.knownMax.get(playerId) ?? MAX_HEALTH);
    const health = Math.max(0, base - damage);
    this.upsertBar(playerId, damage, health);
  }

  private upsertBar(playerId: string, damage: number, health: number, armor?: number): void {
    this.knownHealth.set(playerId, health);
    if (armor !== undefined) {this.knownArmor.set(playerId, armor);}
    const bar = this.bars.get(playerId);
    if (bar) {
      this.resetBar(bar, damage, health, armor);
      return;
    }
    this.bars.set(playerId, this.createHealthBar(damage, health, this.knownMax.get(playerId) ?? MAX_HEALTH, playerId, undefined, armor));
  }

  update(dt: number, players: Map<string, { position: { x: number; y: number; z: number }; isDead: boolean; health?: number; armor?: number; team?: string }>, remotePlayers?: Map<string, { position: THREE.Vector3; isDead: boolean }>, _balls?: Ball[], localTeam?: string, marked?: ReadonlySet<string>): void {
    // Sync authoritative health + armor from the server-fed player map
    for (const [playerId, state] of players) {
      if (state.health !== undefined) {
        const prev = this.knownHealth.get(playerId) ?? 0;
        this.knownHealth.set(playerId, state.health);
        // Reset armor on respawn (health jumped back to max)
        if (state.health > prev + 20) {this.knownArmor.set(playerId, 0);}
      }
      if (state.armor !== undefined) {this.knownArmor.set(playerId, state.armor);}
    }

    const cameraPos = _cameraPos;
    this.camera.getWorldPosition(cameraPos);
    const cameraDir = _cameraDir;
    this.camera.getWorldDirection(cameraDir);

    this.updatePlayerBars(dt, players, remotePlayers, { pos: cameraPos, dir: cameraDir }, localTeam, marked);

    // Update ball healthbars
    for (const [ball, bar] of this.ballBars) {
      if (ball.dead) {
        this.removeBallBar(ball);
        continue;
      }
      this.updateBallBar(ball, bar, dt, cameraPos, cameraDir);
    }

    this.updateRepairBars(dt, cameraPos, cameraDir);
  }

  private updateRepairBars(dt: number, cameraPos: THREE.Vector3, cameraDir: THREE.Vector3): void {
    // Repair bars - vitals mirror the live item record so the weld
    // visibly knits the bar shut (and the armor sliver grows past full).
    for (const [item, r] of this.repairBars) {
      if (item.dead) { this.removeRepair(item); continue; }
      // Downed base asset: suppress the idle vitals bar - the wrecked
      // hull + smoke already say "dead". Cap life at the weld linger so
      // a stale damage bar fades fast, while an active repair beam (which
      // re-arms REPAIR_LINGER every tick) keeps the bar on screen.
      if (item.downed) { r.bar.life = Math.min(r.bar.life, REPAIR_LINGER); }
      // The mirror diffs the drop itself - no wire event needed. Rises
      // (welding) never write the ghost: the white cap in paintBar is
      // missing-health-derived, so healing already collapses the trail.
      if (item.v.health < r.bar.currentHealth) {this.noteDrop(r.bar, r.bar.currentHealth - item.v.health);}
      r.bar.currentHealth = item.v.health;
      r.bar.maxHealth = item.v.maxHealth;
      this.updateBar(r.bar, dt,
        _targetPos.set(item.pos.x, item.pos.y + 1.6, item.pos.z),
        { pos: cameraPos, dir: cameraDir }, (): void => this.removeRepair(item));
      const cap = item.v.maxHealth * REPAIR_ARMOR_MULT;
      r.armorEl.style.display = item.v.armor > 0.5 ? 'block' : 'none';
      r.armorEl.style.width = `${BAR_WIDTH * Math.min(1, item.v.armor / cap)}px`;
    }
  }

  private updatePlayerBars(dt: number, players: Map<string, { position: { x: number; y: number; z: number }; isDead: boolean; health?: number; armor?: number; team?: string }>, remotePlayers: Map<string, { position: THREE.Vector3; isDead: boolean }> | undefined, cam: { pos: THREE.Vector3; dir: THREE.Vector3 }, localTeam?: string, marked?: ReadonlySet<string>): void {
    const cameraPos = cam.pos, cameraDir = cam.dir;
    const view = { dt, cameraPos, cameraDir, localTeam };
    for (const [playerId, bar] of this.bars) {
      this.syncPlayerBar(playerId, bar, players, remotePlayers, view, marked !== undefined && !marked.has(playerId));
    }
  }

  private syncPlayerBar(playerId: string, bar: HealthBar, players: Map<string, { position: { x: number; y: number; z: number }; isDead: boolean; health?: number; armor?: number; team?: string }>, remotePlayers: Map<string, { position: THREE.Vector3; isDead: boolean }> | undefined, view: { dt: number; cameraPos: THREE.Vector3; cameraDir: THREE.Vector3; localTeam?: string }, hide: boolean): void {
    const { dt, cameraPos, cameraDir, localTeam } = view;
    const playerState = players.get(playerId);
    const rp = remotePlayers?.get(playerId);
    // Local bots ('bot:', 'BOT-') have a rendered body but no wire-roster
    // entry - a live rp is sufficient authority for the bar.
    if ((!playerState && !rp) || rp?.isDead || playerState?.isDead) {
      this.removeBar(playerId);
      return;
    }

    this.tagAlly(bar, playerState?.team ?? (rp as { team?: string } | undefined)?.team, localTeam);

    const pos = rp ? rp.position : playerState!.position;
    // Wire class decides the pool - class bonuses stay invisible until
    // the roster carries it, which still beats a flat 100 for heavies.
    bar.maxHealth = this.maxFor(playerId, (rp as { armorClass?: string } | undefined)?.armorClass);
    this.syncVitals(playerId, bar);
    // pos is EYE height - a small margin above it is already over the head.
    // renderLift rides along: the slope lift raises the mesh, not the
    // logical position, so anchoring raw eye sinks the bar mid-body.
    // Stack ABOVE the +1.0 indicator marker - the wounded-popup bar at
    // +0.5 collapsed onto the class silhouette at distance. Repair
    // bars use +1.6 for the same reason; +1.8 clears the marker row.
    const targetPos = _targetPos.set(pos.x, pos.y + ((rp as { renderLift?: number } | undefined)?.renderLift ?? 0) + 1.8, pos.z);
    // Marker gate: when the HUD gives this remote no indicator the bar
    // stays hidden too - lifetime/flash still run, so the wounded
    // readout reappears mid-linger if the marker comes back.
    this.updateBar(bar, dt, targetPos, { pos: cameraPos, dir: cameraDir }, (): void => this.removeBar(playerId), hide);
  }

  // Sync health + armor from authoritative state.
  private syncVitals(playerId: string, bar: HealthBar): void {
    const kh = this.knownHealth.get(playerId);
    if (kh !== undefined) {bar.currentHealth = kh;}
    const ka = this.knownArmor.get(playerId);
    if (ka !== undefined) {bar.currentArmor = ka;}
  }

  private updateBallBar(ball: Targetable, bar: HealthBar, dt: number, cameraPos: THREE.Vector3, cameraDir: THREE.Vector3): void {
    const targetPos = _targetPos.set(
      ball.pos.x,
      ball.pos.y + ball.radius + 0.5,
      ball.pos.z
    );
    this.updateBar(bar, dt, targetPos, { pos: cameraPos, dir: cameraDir }, (): void => this.removeBallBar(ball));
  }

  /** Class-aware pool - heavy reads against 200, not 100. */
  private maxFor(playerId: string, cls: string | undefined): number {
    const max = MAX_HEALTH + (CLASS_STATS[cls as keyof typeof CLASS_STATS]?.maxHealth ?? 0);
    this.knownMax.set(playerId, max);
    return max;
  }

  /** Friend-or-foe bar color - wire team wins; offline GameBots carry the
   *  field on their rp record. No team info = red, same as the gizmo tint
   *  rule (teamless modes never turn friendly). Class writes only on flip
   *  so classList churn doesn't run every frame per bar. */
  private tagAlly(bar: HealthBar, theirTeam: string | undefined, localTeam: string | undefined): void {
    const ally = Boolean(localTeam) && theirTeam === localTeam;
    if (ally !== bar.el.classList.contains('ally')) {bar.el.classList.toggle('ally', ally);}
  }

  removeBar(playerId: string): void {
    const bar = this.bars.get(playerId);
    if (bar) {
      bar.el.remove();
      this.bars.delete(playerId);
    }
  }

  /** Player left the roster - drop the bar AND the remembered vitals.
   *  Kept separate from removeBar, which also runs on fade expiry:
   *  knownMax must survive a faded bar or a heavy's next hit re-maxes
   *  at the light default. */
  forgetPlayer(playerId: string): void {
    this.removeBar(playerId);
    this.knownHealth.delete(playerId);
    this.knownMax.delete(playerId);
  }

  removeBallBar(ball: Targetable): void {
    const bar = this.ballBars.get(ball);
    if (bar) {
      bar.el.remove();
      this.ballBars.delete(ball);
    }
  }

  clear(): void {
    for (const [, bar] of this.bars) {
      bar.el.remove();
    }
    this.bars.clear();
    for (const [, bar] of this.ballBars) {
      bar.el.remove();
    }
    this.ballBars.clear();
    for (const [, r] of this.repairBars) {r.bar.el.remove();}
    this.repairBars.clear();
    this.knownHealth.clear();
    this.knownMax.clear();
  }

  private createBarEl(): HTMLDivElement {
    const el = document.createElement('div');
    el.className = 'enemy-hpbar';
    // armor-sat before white: the flash paints over every armor element (see insertBefore below)
    el.innerHTML = '<div class="bg"></div><div class="health"></div><div class="armor-sat"></div><div class="white"></div>';
    this.container.append(el);
    return el;
  }

  private createHealthBar(
    damage: number,
    health: number,
    maxHealth: number,
    playerId?: string,
    ball?: Targetable,
    armor?: number
  ): HealthBar {
    const el = this.createBarEl();
    // Add armor element (yellow segment) if not already present
    let armorEl = el.querySelector('.armor') as HTMLDivElement | null;
    if (!armorEl) {
      armorEl = document.createElement('div');
      armorEl.className = 'armor player-armor';
      // Before .white in paint order: the damage flash is hit-confirm
      // feedback and must not sink under the opaque amber it eroded.
      el.insertBefore(armorEl, el.querySelector('.white'));
    }
    return {
      playerId,
      ball,
      damage,
      flashTimer: FLASH_DURATION,
      delayTimer: DELAY_DURATION,
      life: BAR_LIFETIME,
      maxHealth,
      currentHealth: health,
      currentArmor: armor ?? 0,
      el,
      bgEl: el.querySelector('.bg')!,
      healthEl: el.querySelector('.health')!,
      armorEl,
      satEl: el.querySelector('.armor-sat')!,
      whiteEl: el.querySelector('.white')!,
    };
  }

  /** The damage-ghost record, shared by every bar kind: a health drop of
   *  `dropped` points arms the white trail (flash, then delayed shrink).
   *  Drops landing inside an active ghost window accumulate - a burst
   *  reads as one summed trail; after the window lapses the next drop
   *  starts a fresh one. Paint and decay already live in the unified
   *  updateBar/paintBar path - this is the write side. */
  private noteDrop(bar: HealthBar, dropped: number): void {
    if (bar.delayTimer > 0) {
      bar.damage += dropped;
    } else {
      bar.damage = dropped;
    }
    bar.flashTimer = FLASH_DURATION;
    bar.delayTimer = DELAY_DURATION;
  }

  private resetBar(bar: HealthBar, damage: number, health: number, armor?: number): void {
    this.noteDrop(bar, damage);
    bar.life = BAR_LIFETIME;
    bar.currentHealth = health;
    if (armor !== undefined) {bar.currentArmor = armor;}
    bar.el.style.display = 'block';
  }

  private updateBar(
    bar: HealthBar,
    dt: number,
    targetPos: THREE.Vector3,
    cam: { pos: THREE.Vector3; dir: THREE.Vector3 },
    removeBar: () => void,
    hide = false
  ): void {
    const cameraPos = cam.pos, cameraDir = cam.dir;
    bar.life -= dt;
    if (bar.life <= 0) {
      removeBar();
      return;
    }

    if (bar.delayTimer > 0) {
      bar.delayTimer -= dt;
    } else if (bar.flashTimer > 0) {
      bar.flashTimer -= dt;
    }

    if (hide) {
      bar.el.style.display = 'none';
      return;
    }

    this.paintBar(bar);

    const toTarget = _toTarget.subVectors(targetPos, cameraPos);
    const behind = toTarget.angleTo(cameraDir) > Math.PI / 2;

    const projected = _projected.copy(targetPos);
    projected.project(this.camera);

    if (behind) {
      bar.el.style.display = 'none';
      return;
    }

    const scr = { x: 0, y: 0 };
    ndcToClient(projected.x, projected.y, scr);
    const {x} = scr;
    const {y} = scr;

    const onScreen = x >= 0 && x <= window.innerWidth && y >= 0 && y <= window.innerHeight;
    if (!onScreen) {
      bar.el.style.display = 'none';
      return;
    }

    bar.el.style.display = 'block';
    // transform positioning - compositor-only, no layout work per frame
    bar.el.style.transform = `translate(-50%, -50%) translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
  }

  // Ratio math + element writes - health/armor/damage/white-flash paint.
  /** Squish model (mockup decision 2026-12-16): the bar is FIXED width,
   *  content normalized to maxHealth + armor - full hp with zero armor
   *  reads as a clean full bar, plating squishes everything to fit, and
   *  hp+armor total length reads as the EHP estimate. The squish rescale
   *  makes both pools erode in parallel per hit by construction - the
   *  animation IS the 80/20 soak lesson. Known quirk, accepted: while
   *  armor strips faster than hp the green share renormalizes upward
   *  (hp falls but its bar fraction grows) - the total length stays
   *  honest throughout. Armor past 4x hp is unspendable (the fixed 4:1
   *  depletion ratio means hp zeroes first) - hatched dim as the
   *  redundant encoding, never hue alone. */
  private paintBar(bar: HealthBar): void {
    const armor = bar.currentArmor ?? 0;
    // Squish is a player-bar model only: repair bars carry plating on the
    // cyan under-bar sliver and their currentArmor is a creation-time
    // snapshot - normalizing by it squished the green into reading as
    // damage. Ball bars never armor at all.
    const isPlayerBar = bar.armorEl?.classList.contains('player-armor') === true;
    const scale = bar.maxHealth + (isPlayerBar ? armor : 0);
    const u = BAR_WIDTH / scale;
    const hpW = Math.max(0, Math.min(BAR_WIDTH, bar.currentHealth * u));
    const usefulArmor = Math.min(armor, bar.currentHealth * 4);
    const satArmor = armor - usefulArmor;
    const damageRatio = Math.min(1 - bar.currentHealth / scale, bar.damage / scale);

    bar.healthEl.style.width = `${hpW}px`;
    if (bar.armorEl?.classList.contains('player-armor')) {
      // In-bar segment: gold tail starting where health ends. Repair-bar
      // slivers (class 'armor', under-bar cyan) own their geometry in the
      // repair loop - writing left here AND width=armor/cap there made
      // the sliver overshoot the bar's right edge.
      bar.armorEl.style.display = usefulArmor > 0.5 ? 'block' : 'none';
      bar.armorEl.style.left = `${hpW}px`;
      bar.armorEl.style.width = `${usefulArmor * u}px`;
    }
    if (bar.satEl) {
      // Player-bar hatch only - repair bars render deployable plating as
      // the cyan under-bar sliver, and the 4x-hp saturation rule is a
      // player-soak concept that means nothing for a turret.
      bar.satEl.style.display = isPlayerBar && satArmor > 0.5 ? 'block' : 'none';
      bar.satEl.style.left = `${hpW + usefulArmor * u}px`;
      bar.satEl.style.width = `${satArmor * u}px`;
    }

    if ((bar.flashTimer > 0 || bar.delayTimer > 0) && damageRatio > 0) {
      // oxlint-disable-next-line init-declarations -- assigned later
      let whiteWidth!: number;
      if (bar.delayTimer > 0) {
        whiteWidth = BAR_WIDTH * damageRatio;
      } else {
        const flash = Math.max(0, Math.min(1, bar.flashTimer / FLASH_DURATION));
        whiteWidth = BAR_WIDTH * damageRatio * flash;
      }
      bar.whiteEl.style.display = 'block';
      bar.whiteEl.style.width = `${whiteWidth}px`;
      bar.whiteEl.style.left = `${hpW}px`;
    } else if (bar.whiteEl.style.display !== 'none') {
      bar.whiteEl.style.display = 'none';
    }
  }
}

// Dump census surface - same singleton pattern as indicators.ts.
let activeHealthBars: HealthBarSystem | undefined;

/** Alt+Q census: live player bars by id + repair/ball bar counts. Bars
 *  self-expire on linger, so a leak here means the expiry broke - the
 *  census exists to catch exactly that. */
export function healthBarDiag(): { players: string[]; repairs: number; balls: number } {
  const inst = activeHealthBars as unknown as {
    bars?: Map<string, unknown>;
    repairBars?: Map<unknown, unknown>;
    ballBars?: Map<unknown, unknown>;
  } | undefined;
  if (!inst) {return { players: [], repairs: 0, balls: 0 };}
  return {
    players: inst.bars ? [...inst.bars.keys()] : [],
    repairs: inst.repairBars?.size ?? 0,
    balls: inst.ballBars?.size ?? 0,
  };
}
