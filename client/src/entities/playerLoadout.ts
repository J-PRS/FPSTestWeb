import { isMeleeFlavor, type MeleeFlavor } from '../../../shared/meleeFlavors.js';
import { settings } from '../core/settings.js';
import { SLOT_COUNT, weaponDef, widOf, LANCE_WID } from '../weapons.js';
import { WeaponType, KIT_SLOTS } from '../../../shared/weapons.js';
import { gunGameWeapon, igunChassis } from '../../../shared/gunGame.js';
import { SIDEARM_DRAW_TIME } from './ViewModel.js';
import type { MovementController } from './movement.js';
import type { PlayerInput } from './player/input.js';
import type { PerkId, PerkMods } from '../../../shared/perks.js';
import { CLASS_STATS, CLASS_MODEL_SCALE, HEAVY_ONLY_WEAPONS, MEDIUM_ONLY_WEAPONS, LIGHT_ONLY_WEAPONS, type ArmorClass } from '../../../shared/botClasses.js';
import { PlayerModel, type PlayerModelVariant } from './PlayerModel.js';
import { CLASS_BODY_MAT_REV, CLASS_BODY_VARIANT } from './playerClips.js';
import type * as THREE from 'three';
import type { BeltItem, SkillId } from './Player.js';
import type { DeployKind } from '../../../shared/deployables.js';
import { ChildLogger } from '../core/Logger.js';
import { registerDiag } from '../core/fxDiag.js';

const logger = new ChildLogger('PlayerLoadout');

/** Mutation audit ring - JP 2026-12-12: 'weapons sometimes randomly change'.
 *  Every live-kit mutation (menu pick, server-forced scrub, tier-drop
 *  unshoulder, class adoption, modifier swap) records op+kit+class here;
 *  the Alt+Q dump carries the tail so the next random change names its
 *  own mechanism instead of being guessed at. */
export interface LoadoutAuditRow { t: number; op: string; detail: string; kit: string; cls: string }
const loadoutAudit: LoadoutAuditRow[] = [];
export function auditLoadout(op: string, detail: string, kit: readonly number[], cls: string): void {
  loadoutAudit.push({ t: Math.round(performance.now() / 1000), op, detail, kit: kit.join('/'), cls });
  if (loadoutAudit.length > 30) {loadoutAudit.shift();}
}
export function loadoutAuditRows(): LoadoutAuditRow[] { return loadoutAudit; }

// Alt+Q carries the mutation tail - the next 'weapons randomly changed'
// report reads its own mechanism straight out of the dump.
registerDiag('loadout', () => ({
  audit: loadoutAudit.slice(-14).map((r): string => `${r.t}s ${r.op} ${r.detail} kit[${r.kit}] cls=${r.cls}`),
}));

/**
 * PlayerLoadout - the armory: class-tier banking, perk banking, weapon
 * slots, belt/sidearm/pack picks, and the hold-out secondary swap.
 * Persists every pick to settings; the host keeps the flat fields the
 * rest of the app reads (loadout, weaponIndex, appliedClass, ...).
 */

export interface LoadoutHost {
  perk: PerkId;
  perk2: PerkId;
  appliedPerk: PerkId;
  appliedPerk2: PerkId;
  /** perkMods(appliedPerk) - the sim-read modifiers, banked per life. */
  readonly mods: PerkMods;
  armorClass: ArmorClass;
  appliedClass: ArmorClass;
  loadout: number[];
  weaponIndex: number;
  beltItem: BeltItem;
  meleeFlavor: MeleeFlavor;
  /** Chambered loadable shell (stats.loadable) - the kit lock drops it. */
  loadedShell?: number;
  sidearm: SidearmId;
  packItem: DeployKind;
  skill: SkillId;
  fireTimer: number;
  weaponDrawT: number;
  model: PlayerModel | null;
  scene: THREE.Scene;
  movement: MovementController;
  input: PlayerInput;
  /** Banked charge-draw wid - cleared at the weapon-switch edge so a
   *  skipped fireWeapons tick can't leave the ring on the next gun. */
  bowDrawWid?: number | null;
  onWeaponSwitch: ((index: number) => void) | null;
}

export class PlayerLoadout {
  /** Tier-restricted ordnance - SLOT_DEFS wids derived from the `tier`
   *  markers on the shared stat rows (botClasses tier sets → widOf).
   *  Never a literal list: hardcoded wids go stale on the next append. */
  static readonly HEAVY_ONLY: readonly number[] = [...HEAVY_ONLY_WEAPONS].map(widOf).filter((w): boolean => w >= 0);
  /** Medium-only guns - lights trade them for speed, heavies for ordnance. */
  static readonly MEDIUM_ONLY: readonly number[] = [...MEDIUM_ONLY_WEAPONS].map(widOf).filter((w): boolean => w >= 0);
  /** Light-frame precision gear - heavier chassis can't shoulder them. */
  static readonly LIGHT_ONLY: readonly number[] = [...LIGHT_ONLY_WEAPONS].map(widOf).filter((w): boolean => w >= 0);
  static readonly LOADOUT_SLOTS = KIT_SLOTS;
  /** Per-class kit memory - the four weapon slots are remembered per
   *  tier, so heavy's ordnance rig survives a stint on light. */
  static readonly CLASS_KEY = {
    light: 'fps-loadout-light', medium: 'fps-loadout-medium', heavy: 'fps-loadout-heavy',
  } as const;
  /** Gear picks ride the same per-tier memory as the weapon kit - belt,
   *  sidearm, pack, perk, skill all swap with the chassis. */
  static readonly GEAR_KEY = {
    light: 'fps-gear-light', medium: 'fps-gear-medium', heavy: 'fps-gear-heavy',
  } as const;

  /** The gear half of a kit - banked in pendingGear while a class swap
   *  is pending, live fields otherwise. Same picked-vs-applied split as
   *  the weapon kit: the belt/sidearm/pack/perk/skill you're BUILDING for
   *  the tier must not leak into the life you're still living. */
  private gearPick(): { beltItem: BeltItem; sidearm: SidearmId; packItem: DeployKind; perk: PerkId; perk2: PerkId; skill: SkillId; meleeFlavor: MeleeFlavor } {
    return this.pendingGear ?? this.h;
  }

  /** The picks the menu displays/edits - pending while a swap is banked. */
  menuGear(): { beltItem: BeltItem; sidearm: SidearmId; packItem: DeployKind; perk: PerkId; perk2: PerkId; skill: SkillId; meleeFlavor: MeleeFlavor } {
    return this.gearPick();
  }

  /** Banked gear - non-null while armorClass ≠ appliedClass. Installed by
   *  applyPendingClass alongside the weapon kit. */
  pendingGear: { beltItem: BeltItem; sidearm: SidearmId; packItem: DeployKind; perk: PerkId; perk2: PerkId; skill: SkillId; meleeFlavor: MeleeFlavor } | null = null;

  /** Pre-instagib kit snapshot - non-null while the room modifier owns
   *  the chassis. Live fields only: nothing here touches settings, so a
   *  normal-mode kit survives the instagib room untouched. */
  private instaPrev: { loadout: number[]; beltItem: BeltItem; armorClass: ArmorClass; skill: SkillId; perk: PerkId } | null = null;

  /** True while an instagib room's gameState holds the kit lock - the
   *  loadout menu reads this to hide locked cells (skill/perk stay live). */
  get instagib(): boolean { return this.instaPrev !== null; }

  /** Pre-gungame weapon kit - non-null while the ladder owns the loadout.
   *  Only the weapon band + belt snapshot: class/skill/perk stay live
   *  picks in a gun-game room (the modifier doesn't touch them). */
  private ggPrev: { loadout: number[]; beltItem: BeltItem; igun: boolean; armorClass: ArmorClass | null; weaponIndex: number } | null = null;

  /** Roll that arrived before the lock - stashed for applyGunGame. */
  private pendingGunRoll: { rung: number; wt?: number } | null = null;

  /** True while a gun-game room's gameState holds the weapon lock. */
  get gunGame(): boolean { return this.ggPrev !== null; }

  /** igun variant - the chassis follows the rung weapon's own tier
   *  (untiered = medium), swapping live on every rung edge. Class picks
   *  are dead either way. */
  get igun(): boolean { return this.ggPrev?.igun === true; }

  /** Any room modifier owning the kit - HUD/menu hide dead controls on
   *  either lock (instagib's chassis lock or the ladder's weapon lock). */
  get kitLocked(): boolean { return this.instagib || this.gunGame; }

  /** Gun-game kit lock: the rung's bucket members fill slots 1..N (the
   *  slot keys ARE the pick - any member fires), belt is the hook (the
   *  only belt item the ladder gate lets fire). The rung itself arrives
   *  on 'gunRung' edges - this only holds the shape. */
  applyGunGame(igun = false): void {
    if (this.ggPrev) {return;}
    this.ggPrev = { loadout: this.h.loadout, beltItem: this.h.beltItem, igun, armorClass: igun ? this.h.armorClass : null, weaponIndex: this.h.weaponIndex };
    auditLoadout('ggApply', `igun=${igun ? 1 : 0}`, this.h.loadout, this.h.appliedClass);
    this.pendingLoadout = null;
    this.pendingGear = null;
    // A gunRung edge can beat the gameState that applies this lock - the
    // stashed roll lands here instead of being eaten by the early-return.
    const roll = this.pendingGunRoll;
    this.pendingGunRoll = null;
    this.fillGunSlots(roll?.rung ?? 0, roll?.wt);
    this.h.beltItem = 'hook';
    this.clearSecondarySilent();
    // A chambered loadable dies with the room that owned it - the
    // server's PlayerState is fresh, so a stale loadedShell would fire a
    // phantom shell the authority never spawned. The spear prop is
    // parented to the BoltLauncher group and re-hides on the next
    // setLoadedSpear toggle; emitWeaponSwitch below re-arms the vm.
    this.h.loadedShell = undefined;
    if (igun) {this.h.armorClass = igunChassis(weaponDef(this.currentWid).weaponType);}
    this.applyPendingClass();
    this.emitWeaponSwitch(this.currentWid);
  }

  /** Bucket roll mirror: the dealt member fills every slot - the roll is
   *  luck, not a pick, so slot keys are dead input and mirroring is just
   *  bookkeeping. The server's roll rides 'gunRung.wt'; absent it the
   *  canonical member stands in. */
  private fillGunSlots(rung: number, wt?: number): void {
    const wid = widOf(wt ?? gunGameWeapon(rung, this.ggPrev?.igun === true));
    this.h.loadout = Array.from({ length: PlayerLoadout.LOADOUT_SLOTS }, (): number => wid);
    this.emitKit();
    this.h.weaponIndex = 0;
    this.pendingLoadout = null;
  }

  /** igun chassis from the held slot - a bucket pick or a rung edge can
   *  change the tier, so the body follows whatever's shouldered. */
  private igunSlotChassis(): void {
    if (!this.ggPrev?.igun) {return;}
    this.h.armorClass = igunChassis(weaponDef(this.currentWid).weaponType);
    this.applyPendingClass();
  }

  /** Ladder edge: the rung deals one member (wt rides the wire, absent =
   *  canonical) - the band mirrors it, slot keys stay dead. igun swaps
   *  the chassis to the dealt weapon's tier, live. */
  setGunGameRung(rung: number, wt?: number): void {
    if (!this.ggPrev) {this.pendingGunRoll = { rung, wt }; return;}
    this.clearSecondarySilent();
    this.fillGunSlots(rung, wt);
    this.igunSlotChassis();
    // Fresh gun, fresh cadence - the old weapon's cooldown (a Missile
    // Launcher's 2s beat) must not lock the dealt gun.
    this.refundWeaponCooldown();
    this.emitWeaponSwitch(this.currentWid);
  }

  /** Leaving a gun-game room: hand the pre-lock weapon band + belt back. */
  releaseGunGame(): void {
    const prev = this.ggPrev;
    if (!prev) {return;}
    this.ggPrev = null;
    this.h.loadout = prev.loadout;
    this.emitKit();
    this.h.beltItem = prev.beltItem;
    this.h.weaponIndex = prev.weaponIndex;
    if (prev.igun && prev.armorClass) {this.h.armorClass = prev.armorClass;}
    // A class swap banked mid-match edited the LADDER kit - it can't
    // install over the restored normal kit at the next respawn.
    this.pendingLoadout = null;
    this.applyPendingClass();
    this.emitWeaponSwitch(this.h.loadout[this.h.weaponIndex] ?? 0);
  }

  /** Room-modifier kit lock: every slot railgun, belt hook, light chassis.
   *  Idempotent per room entry; the server re-derives the same truth, this
   *  only keeps prediction/UI from diverging. Perk and skill picks are
   *  untouched - the modifier leaves both selectable. */
  applyInstagib(): void {
    if (this.instaPrev) {return;}
    const rail = widOf(WeaponType.Railgun);
    this.instaPrev = { loadout: this.h.loadout, beltItem: this.h.beltItem, armorClass: this.h.armorClass, skill: this.h.skill, perk: this.h.perk };
    auditLoadout('instaApply', '', this.h.loadout, this.h.appliedClass);
    // Server seat() defaults an undeclared skill to blink and floors perk
    // at jumpstart - mirror both locally so prediction names the same
    // picks the authority shadows. settings untouched: these were never
    // explicit picks, normal mode keeps its own defaults.
    if (!settings.has('fps-skill')) {this.h.skill = 'blink';}
    if (this.h.perk === 'none') {this.h.perk = 'jumpstart';}
    // A banked normal-mode swap must not install over the forced kit at
    // the next respawn - the modifier owns this life's whole loadout.
    this.pendingLoadout = null;
    this.pendingGear = null;
    this.h.loadout = Array.from({ length: PlayerLoadout.LOADOUT_SLOTS }, (): number => rail);
    this.emitKit();
    this.h.beltItem = 'hook';
    this.h.armorClass = 'light';
    this.clearSecondarySilent();
    this.applyPendingClass();
    this.emitWeaponSwitch(this.h.loadout[this.h.weaponIndex] ?? rail);
  }

  /** Leaving an instagib room (or its gameState echo flipping off):
   *  hand the pre-lock kit back through the normal respawn path. */
  releaseInstagib(): void {
    const prev = this.instaPrev;
    if (!prev) {return;}
    this.instaPrev = null;
    this.h.loadout = prev.loadout;
    this.emitKit();
    this.h.beltItem = prev.beltItem;
    this.h.armorClass = prev.armorClass;
    // Same explicit-pick test as apply: a skill chosen inside instagib
    // (has() flipped) is the player's own pick and survives the release.
    if (!settings.has('fps-skill')) {this.h.skill = prev.skill;}
    // Undo only the 'none' floor we applied - a perk re-picked inside
    // instagib (perkUpdate reached the server) must survive the release.
    if (prev.perk === 'none' && this.h.perk === 'jumpstart') {this.h.perk = 'none';}
    this.applyPendingClass();
    this.emitWeaponSwitch(this.h.loadout[this.h.weaponIndex] ?? 0);
  }

  private gearBundle(): string {
    const g = this.gearPick();
    return [g.beltItem, g.sidearm, g.packItem, g.perk, g.perk2, g.skill, g.meleeFlavor].join(',');
  }

  private saveGear(): void {
    settings.set(PlayerLoadout.GEAR_KEY[this.h.armorClass], this.gearBundle());
  }

  private parseGear(c: ArmorClass): { beltItem: BeltItem; sidearm: SidearmId; packItem: DeployKind; perk: PerkId; perk2: PerkId; skill: SkillId; meleeFlavor: MeleeFlavor } {
    const saved = settings.get(PlayerLoadout.GEAR_KEY[c]);
    const f = (saved || ',,,,,').split(',');
    // Legacy 5-field bundles (pre-two-perk saves) end at skill - shift
    // the tail so the old kit migrates with perk2 'none', not a skill
    // id read as a perk.
    const legacy = f.length <= 5;
    const [belt, side, pack, perk, perk2, skill, melee] = legacy
      ? [f[0], f[1], f[2], f[3], 'none', f[4], undefined]
      : f;
    const {h} = this;
    return {
      beltItem: (belt || h.beltItem) as BeltItem,
      sidearm: (side || h.sidearm) as SidearmId,
      packItem: (pack || h.packItem) as DeployKind,
      perk: (perk || h.perk) as PerkId,
      perk2: ((perk2 || h.perk2) || 'none') as PerkId,
      skill: (skill || h.skill) as SkillId,
      meleeFlavor: (isMeleeFlavor(melee) ? melee : h.meleeFlavor) as MeleeFlavor,
    };
  }

  private restoreGear(c: ArmorClass): void {
    const g = this.parseGear(c);
    this.h.beltItem = g.beltItem;
    this.h.sidearm = g.sidearm;
    this.h.packItem = g.packItem;
    this.h.perk = g.perk;
    this.h.perk2 = g.perk2;
    this.h.skill = g.skill;
    this.h.meleeFlavor = g.meleeFlavor;
  }
  // wid derives from SLOT_DEFS by weaponType - hardcoded indices went
  // stale the moment HealBeam appended after Blaster (blaster was
  // wrongly 23 → equipped the heal beam; it's 21).
  static readonly SIDEARM = {
    pistol:   { wid: widOf(WeaponType.Pistol),      label: 'Pistol' },
    revolver: { wid: widOf(WeaponType.Revolver),    label: 'Revolver' },
    shotgun:  { wid: widOf(WeaponType.Shotgun),     label: 'Shotgun' },
    repair:   { wid: widOf(WeaponType.Repair),      label: 'Repair Tool' },
    lance:    { wid: LANCE_WID,                     label: 'Lance' },
    blaster:  { wid: widOf(WeaponType.Blaster),     label: 'Blaster' },
  } as const;
  /** wid lookup per id - kept as SIDEARM_WIDS for existing callers. */
  static readonly SIDEARM_WIDS = Object.fromEntries(
    Object.entries(PlayerLoadout.SIDEARM).map(([k, v]): [string, number] => [k, v.wid])) as Record<SidearmId, number>;

  /** Tap/hold discrimination window. THE one constant for both uses -
   *  a tap-shorter release toggles the latch, and a latched re-press
   *  proves itself a hold at the same line. If these ever diverge the
   *  press has a dead zone where it is neither gesture. */
  private static readonly TAP_MS = 200;

  // Hold-out secondaries: while the bind is held the weapon swaps in and
  // auto-fires at its own cadence; release snaps back to the loadout slot.
  // wids are slot-space indices into SLOT_DEFS.
  secondaryWid: number | null = null;
  // Draw delay - the hold-out key swaps the model in instantly but firing
  // waits for the raise, so the gun isn't shooting through its own holster.
  secondaryDrawT = 0;
  // Tap/hold discrimination (200ms): a quick tap-release LATCHES the
  // sidearm out - a deliberate draw, undone by tapping again or picking
  // any loadout weapon. A longer hold is the classic momentary draw and
  // hides on release. 200ms sits in the evidence cluster for dual-mode
  // keys (UE5 tap/hold default 0.2s, dual-mode voice keys ~180ms) and
  // the failure asymmetry favors the low end: a tap misread as hold is
  // a mild annoyance, a panic-hold misread as latch strands you in the
  // wrong weapon mid-fight.
  private secondaryDownAt = -1;
  // Public read like secondaryWid - the fire gate keys manual-vs-auto
  // off it. Mutations stay inside the armory.
  secondaryLatched = false;
  // Public read like secondaryWid - the fire gate re-engages autofire
  // when a latched sidearm's key is re-held. Mutations stay internal.
  secondaryKeyDown = false;

  // Banked kit - non-null while armorClass ≠ appliedClass: the loadout
  // you're building for the tier you'll respawn as. Live fire always
  // reads h.loadout; the menu and setLoadoutSlot edit THIS, and respawn
  // installs it. Without it a class pick would rewrite the live array
  // and silently change the gun in your hand mid-life.
  pendingLoadout: number[] | null = null;

  /** The kit the menu should display/edit - pending while a class swap
   *  is banked, live otherwise. */
  menuKit(): readonly number[] { return this.pendingLoadout ?? this.h.loadout; }

  constructor(private h: LoadoutHost) {
    // Per-class gear memory wins at boot too - same rule as the loadout
    // keys above. Without this a fresh session reads the SHARED fps-*
    // defaults until the first class switch, so the tier kit never lands.
    this.restoreGear(this.h.armorClass);
  }

  /** Saved kits pre-date the 3-slot shrink as exactly-4-wid strings -
   *  length >= SLOTS parses and truncates the tail slot, anything shorter
   *  is corrupt enough to reset (the old fallback silently wiped kits). */
  static parseLoadout(raw: string): number[] {
    const ids = raw.split(',').map(Number).filter((n): boolean => Number.isInteger(n) && n >= 0 && n < SLOT_COUNT);
    return ids.length >= PlayerLoadout.LOADOUT_SLOTS ? ids.slice(0, PlayerLoadout.LOADOUT_SLOTS) : [0, 2, 6];
  }

  /** Room-modifier perk cap (gameState echo) - 2 default. Slot picks
   *  beyond the cap are refused here and clamped server-side regardless. */
  perkSlots = 2;

  setPerk(p: PerkId, slot: 1 | 2 = 1): void {
    if (this.perkSlots < 1 || (slot === 2 && this.perkSlots < 2)) {return;}
    const g = this.gearPick();
    const key = slot === 1 ? 'perk' : 'perk2';
    const otherKey = slot === 1 ? 'perk2' : 'perk';
    if (p !== 'none' && g[otherKey] === p) {g[otherKey] = g[key];}
    g[key] = p;
    if (!this.pendingGear) {
      settings.set(slot === 1 ? 'fps-perk' : 'fps-perk2', p);
      settings.set(slot === 1 ? 'fps-perk2' : 'fps-perk', g[otherKey]);
    }
    this.saveGear();
  }

  /** Menu pick - records the intent; the swap lands at respawn via
   *  applyPendingClass (the server banks the same pick through
   *  classUpdate so both ends flip together). */
  setArmorClass(c: ArmorClass): void {
    if (this.igun) {return;}
    if (this.instagib && c !== 'light') {return;}
    if (c !== this.h.armorClass) {
      // Stash the kit under the tier being left - the PENDING kit if one
      // was being built, live otherwise - then recall the target tier's
      // remembered kit into the pending slot. Nothing here may touch
      // h.loadout or emit a switch: the class banks at respawn, and the
      // gun in your hand belongs to this life.
      // Deliberate slot edits already persist in setLoadoutSlot - saving
      // the live array here would freeze an authority-forced fallback into
      // the tier memory as if the player had chosen it.
      this.saveGear();
      if (c === this.h.appliedClass) {
        this.pendingLoadout = null; // back to the tier you're wearing - live edits again
        this.pendingGear = null;
      } else {
        const saved = settings.get(PlayerLoadout.CLASS_KEY[c]);
        // Gear banks with the kit - restore into pendingGear, not the
        // live fields (a mid-life perk/pack swap is a free buff).
        this.pendingGear = this.parseGear(c);
        // First visit to a tier carries the current kit as a starting
        // point - unshoulderLocked scrubs the illegal picks at respawn.
        this.pendingLoadout = saved ? PlayerLoadout.parseLoadout(saved) : [...this.h.loadout];
      }
    }
    this.h.armorClass = c;
    settings.set('fps-class', c);
  }

  /** Respawn-time tier application: speed scale, HP pool (via the
   *  maxHealth getter), ordnance unshoulder, and the body model swap
   *  when the silhouette tier flips. */
  applyPendingClass(c: ArmorClass = this.h.armorClass): void {
    const pickedLife = c === this.h.armorClass;
    auditLoadout('applyClass', `c=${c} picked=${pickedLife ? 1 : 0} applied=${this.h.appliedClass}`, this.h.loadout, c);
    if (!this.kitLocked) {
      if (pickedLife && this.pendingLoadout) {
        this.h.loadout = this.pendingLoadout;
        this.pendingLoadout = null;
        settings.set('fps-loadout', this.h.loadout.join(','));
        this.emitKit();
      } else {
        // Settings is the kit truth: a runtime fallback lasts only until
        // the next life boundary. When the seat tier isn't the picked one
        // (classUpdate lost the respawn race), wear THAT tier's remembered
        // kit and leave the banked pick owed for the next respawn.
        const kit = PlayerLoadout.parseLoadout(settings.get(PlayerLoadout.CLASS_KEY[c]));
        if (kit.join(',') !== this.h.loadout.join(',')) {
          this.h.loadout = kit;
          settings.set('fps-loadout', kit.join(','));
          this.emitKit();
        }
      }
    }
    // Gear banks with the kit - belt/sidearm/pack/perk/skill install on
    // the same life boundary, and only when the seat is the picked tier.
    // fps-* mirrors track the LIVE picks.
    if (pickedLife && this.pendingGear) {
      const g = this.pendingGear;
      this.pendingGear = null;
      this.h.beltItem = g.beltItem;
      this.h.sidearm = g.sidearm;
      this.h.packItem = g.packItem;
      this.h.perk = g.perk;
      this.h.perk2 = g.perk2;
      this.h.skill = g.skill;
      this.h.meleeFlavor = g.meleeFlavor;
      settings.set('fps-belt', g.beltItem);
      settings.set('fps-sidearm', g.sidearm);
      settings.set('fps-pack', g.packItem);
      settings.set('fps-perk', g.perk);
      settings.set('fps-perk2', g.perk2);
      settings.set('fps-skill', g.skill);
      settings.set('fps-melee', g.meleeFlavor);
    }
    if (this.h.appliedClass === c) {
      // Same tier, new life: remembered or banked picks can still carry
      // legacy locked weapons, so the live copy gets its runtime scrub.
      this.unshoulderLocked();
      return;
    }
    this.h.appliedClass = c;
    this.h.movement.setSpeedScale(CLASS_STATS[c].speedScale);
    this.h.movement.setBody(CLASS_STATS[c].mass, CLASS_STATS[c].eyeHeight, CLASS_STATS[c].radius);
    this.h.movement.setJumpstart(this.h.mods.jumpstart);
    // Every tier has locked guns now - heavy ordnance, medium's mid punch,
    // and light-frame precision gear all unshoulder on the wrong chassis.
    this.unshoulderLocked();
    // The class IS the body - same GLB remotes see on this player. A
    // tier swap rebuilds the whole model, not a rescale; the hidden /
    // gizmo-off local state reasserts once the new GLB lands.
    const want = CLASS_BODY_VARIANT[c] ?? 'vexa';
    const rev = CLASS_BODY_MAT_REV.has(c);
    if (this.h.model && (this.h.model.variant !== want || this.h.model.mannRev !== rev)) {
      const old = this.h.model;
      const m = new PlayerModel(this.h.scene, want as PlayerModelVariant, rev);
      this.h.model = m;
      m.load().then((): void => {
        m.setScale(CLASS_MODEL_SCALE[c]);
        m.setVisible(false);
        m.setColliderVisible(false);
        old.dispose();
      return; }).catch((error): void => {
        // load() rejects after 4 retries - revert to the still-alive old
        // model instead of leaving h.model on a corpse that never loads.
        this.h.model = old;
        m.dispose();
        logger.warn('Class model swap gave up', { class: c, error: String(error) });
      });
    }
  }

  /** Unshoulder restricted ordnance for the life being played. This is
   *  deliberately memoryless: the player's remembered kit may be illegal
   *  for the seat authority forced on us, but only a menu pick may rewrite
   *  that memory. */
  unshoulderLocked(): void {
    for (let i = 0; i < this.h.loadout.length; i += 1) {
      if (this.lockedFor(this.h.appliedClass, this.h.loadout[i])) {
        this.scrubLiveSlot(i, this.h.appliedClass);
      }
    }
  }

  /** Runtime-only slot replacement - wire kit + viewmodel update, no
   *  settings write. setLoadoutSlot is the user-pick path and stays the
   *  only writer of per-class weapon memory. */
  private scrubLiveSlot(slot: number, cls: ArmorClass): void {
    const {h} = this;
    auditLoadout('scrubSlot', `slot${slot} wid${h.loadout[slot]}`, h.loadout, cls);
    const wid = PlayerLoadout.fallbackWid(cls, h.loadout);
    const other = h.loadout.indexOf(wid);
    if (other !== -1 && other !== slot) {h.loadout[other] = h.loadout[slot]!;}
    h.loadout[slot] = wid;
    this.emitKit();
    if (h.weaponIndex === slot || h.weaponIndex === other) {
      this.emitWeaponSwitch(h.loadout[h.weaponIndex]!);
    }
  }

  /** Unshoulder target for a class-locked slot: the chaingun (every
   *  tier shoulders it) unless it's already equipped - then the first
   *  legal, not-always-carried wid so two slots never hold the same gun. */
  static fallbackWid(cls: ArmorClass, loadout: readonly number[]): number {
    if (!loadout.includes(2)) {return 2;}
    for (let w = 0; w < SLOT_COUNT; w += 1) {
      if (!loadout.includes(w) && !PlayerLoadout.lockedForClass(cls, w)) {return w;}
    }
    return 2;
  }

  /** Slot-space tier gate - the menu gate and unshoulder share it. */
  /** Slot-space tier gate - the menu gate, unshoulder, and the dropup
   *  disabled-flag all read this one truth. */
  static lockedForClass(cls: ArmorClass, wid: number): boolean {
    return (cls !== 'heavy' && PlayerLoadout.HEAVY_ONLY.includes(wid)) ||
           (cls !== 'medium' && PlayerLoadout.MEDIUM_ONLY.includes(wid)) ||
           (cls !== 'light' && PlayerLoadout.LIGHT_ONLY.includes(wid));
  }
  private lockedFor(cls: ArmorClass, wid: number): boolean {
    return PlayerLoadout.lockedForClass(cls, wid);
  }

  /** Respawn-time perk application - the picked perk banks here so its
   *  HP/energy/speed mods never flip mid-life under the server's nose. */
  applyPendingPerk(): void {
    if (this.h.appliedPerk !== this.h.perk || this.h.appliedPerk2 !== this.h.perk2) {
      this.h.appliedPerk = this.h.perk;
      this.h.appliedPerk2 = this.h.perk2;
      this.h.movement.setJumpstart(this.h.mods.jumpstart);
    }
  }

  /** Kill-refund (railgun): ready instantly, but requires a fresh click - 
   *  without needsRelease the still-held trigger would re-fire same-frame. */
  refundWeaponCooldown(): void {
    this.h.fireTimer = 0;
    this.h.input.needsRelease = true;
  }

  /** Wire announce seam - main wires this to NetworkManager.sendKitUpdate.
   *  Every live-kit mutation funnels here so the server's fire gate
   *  tracks the same slots the client shoulders. */
  onKitChanged: ((weaponTypes: number[]) => void) | null = null;
  emitKit(): void {
    if (!this.onKitChanged) {return;}
    this.onKitChanged(this.h.loadout.map((wid): number => weaponDef(wid).weaponType));
  }

  setLoadoutSlot(slot: number, weaponId: number): void {
    const {h} = this;
    // Instagib: the modifier owns every slot - a stray pick (console,
    // stale menu) can't diversify the kit the server would reject anyway.
    if (this.instagib && weaponId !== widOf(WeaponType.Railgun)) {return;}
    // Gun-game: the ladder owns every slot - a stray pick can't diversify
    // the kit the rung gate would reject anyway.
    if (this.gunGame) {return;}
    // Heavy-only ordnance bounces off lighter armor - the menu filters it
    // out, this is the belt line for stale loadouts/console picks. Gates on
    // appliedClass (the tier the server enforces), not armorClass - a mid-
    // life heavy pick banks until respawn; letting it shoulder now would
    // spam class-locked rejections for the rest of the life.
    //
    // While a class swap is banked the edit lands on the PENDING kit - 
    // gated by the tier being built (armorClass), so banking heavy and
    // picking a mortar is legal; it shoulders at respawn. Live edits
    // still gate on appliedClass, the tier the server enforces.
    const kit = this.pendingLoadout ?? h.loadout;
    const gate = this.pendingLoadout ? h.armorClass : h.appliedClass;
    if (this.lockedFor(gate, weaponId)) {return;}
    // Picking a weapon that's already equipped elsewhere swaps the slots
    // instead of duplicating it - standard loadout-menu behavior.
    const other = kit.indexOf(weaponId);
    if (other !== -1 && other !== slot) {kit[other] = kit[slot]!;}
    kit[slot] = weaponId;
    // Persist under the tier the kit belongs to; 'fps-loadout' mirrors
    // the LIVE kit only - it's the construction-time default.
    settings.set(PlayerLoadout.CLASS_KEY[h.armorClass], kit.join(','));
    if (this.pendingLoadout) {return;} // banked kit - nothing re-draws now
    settings.set('fps-loadout', kit.join(','));
    this.emitKit();
    if (h.weaponIndex === slot || h.weaponIndex === other) {
      this.emitWeaponSwitch(kit[h.weaponIndex]!);
    }
  }

  /** Authority-forced scrub: the server just refused this slot's weapon
   *  as class-locked, so the LIVE kit must drop it now. setLoadoutSlot
   *  can't do this job - while a class swap is banked it edits
   *  pendingLoadout and the live gun keeps rejecting every pull. */
  unshoulderLiveSlot(slot: number): void {
    this.scrubLiveSlot(slot, this.h.appliedClass);
  }

  /** Weapon changed: viewmodel/audio hook + the third-person body's
   *  lower→raise swap dip; the hand prop becomes the real weapon. */
  emitWeaponSwitch(wid: number): void {
    // Fire lock for the full swap cycle - a pull-out isn't shootable
    // until the gun is back up (same window SIDEARM_DRAW_TIME paints).
    this.h.weaponDrawT = SIDEARM_DRAW_TIME;
    // A banked draw dies with the weapon that took it. fireWeapons clears
    // the same state next tick, but a skipped update (terrain swap, blink,
    // death gate) can leave the HUD ring up on the new weapon - kill it
    // at the edge. Unconditional: respawn/team locks re-emit the same wid
    // and a stale bank must not survive into the next life either.
    if (this.h.bowDrawWid != null) {
      this.h.bowDrawWid = null;
      this.h.movement.getState().bowDrawing = false;
    }
    this.h.onWeaponSwitch?.(wid);
    // The model's hand prop keys on the WIRE weaponType (remote fires feed
    // it enums) - a raw wid would look the slot index up as an enum and
    // draw the wrong gun (plasma slot 6 → enum 6 = flak).
    this.h.model?.setWeapon(weaponDef(wid).weaponType);
    this.h.model?.weaponSwap();
  }

  setBeltItem(item: BeltItem): void {
    if (this.instagib && item !== 'hook') {return;}
    if (this.gunGame && item !== 'hook') {return;} // only the grapple survives the ladder gate
    this.gearPick().beltItem = item;
    if (!this.pendingGear) {settings.set('fps-belt', item);}
    this.saveGear();
  }
  setSidearm(s: SidearmId): void {
    if (this.instagib || this.gunGame) {return;} // no sidearm under a kit lock
    this.gearPick().sidearm = s;
    if (!this.pendingGear) {settings.set('fps-sidearm', s);}
    this.saveGear();
  }
  setPackItem(p: DeployKind): void {
    if (this.instagib || this.gunGame) {return;} // no pack under a kit lock
    this.gearPick().packItem = p;
    if (!this.pendingGear) {settings.set('fps-pack', p);}
    this.saveGear();
  }
  setSkill(s: SkillId): void {
    this.gearPick().skill = s;
    if (!this.pendingGear) {settings.set('fps-skill', s);}
    this.saveGear();
  }

  setMeleeFlavor(v: MeleeFlavor): void {
    this.gearPick().meleeFlavor = v;
    if (!this.pendingGear) {settings.set('fps-melee', v);}
    this.saveGear();
  }

  get sidearmWid(): number { return (PlayerLoadout.SIDEARM as Record<string, { wid: number }>)[this.h.sidearm]!.wid; }
  get currentWid(): number { return this.h.loadout[this.h.weaponIndex]; }

  /** Hold-out key down - swap the sidearm in and arm its draw timer. The
   *  draw fires on the FIRST down only: key-repeat must not restart the
   *  tap/hold clock or a held key reads as an endless tap. */
  secondaryDown(wid: number): void {
    if (this.kitLocked) {return;} // no sidearm under a kit lock
    if (this.secondaryKeyDown) {return;}
    this.secondaryKeyDown = true;
    this.secondaryDownAt = performance.now();
    if (wid !== this.secondaryWid) {
      this.secondaryWid = wid;
      this.secondaryDrawT = SIDEARM_DRAW_TIME;
      this.emitWeaponSwitch(wid);
    }
  }

  /** Hold-out key released - the tap/hold fork: inside TAP_MS the release
   *  toggles the latch (latched <-> shouldered). A hold-release always
   *  sheathes: while latched the re-held key is the burst-fire window
   *  (autofire while down), so the gesture reads "burst, then stow". */
  secondaryUp(): void {
    if (!this.secondaryKeyDown) {return;} // an up without a down (focus-loss double) carries no information
    this.secondaryKeyDown = false;
    const tap = this.secondaryDownAt >= 0 && performance.now() - this.secondaryDownAt < PlayerLoadout.TAP_MS;
    if (!tap) {
      // Hold-release always sheathes - latched or momentary. The hold
      // gesture means "burst, then stow" in every state.
      this.hideSecondary();
      return;
    }
    if (this.secondaryLatched) {this.hideSecondary();}
    else if (this.secondaryWid !== null) {this.secondaryLatched = true;}
  }

  /** Autofire truth for the fire gate. A momentary hold-out draw bursts
   *  from key-down (that IS the gesture). A latched sidearm re-press is
   *  ambiguous for the tap window - it might be the stow tap - so its
   *  burst only engages once the press proves itself a hold: a clean
   *  tap sheathes without firing a round. */
  get secondaryAuto(): boolean {
    if (this.secondaryWid === null) {return false;}
    if (!this.secondaryLatched) {return true;}
    return this.secondaryKeyDown && performance.now() - this.secondaryDownAt >= PlayerLoadout.TAP_MS;
  }

  /** The key's release was lost with window focus (alt-tab, pointer-lock
   *  drop) - NOT a gesture, so no tap/hold discrimination. A momentary
   *  draw cannot outlive its key: hide it (the alternative is a stuck
   *  autofire nobody is holding). The latch is a deliberate mode and
   *  survives - only the in-progress burst window closes. */
  secondaryKeyLost(): void {
    this.secondaryKeyDown = false;
    if (!this.secondaryLatched) {this.hideSecondary();}
  }

  /** Snap back to the loadout slot - clears the momentary override AND
   *  the latch. */
  private hideSecondary(): void {
    if (this.secondaryWid === null && !this.secondaryLatched) {return;}
    this.secondaryWid = null;
    this.secondaryLatched = false;
    this.emitWeaponSwitch(this.currentWid);
  }

  /** New-life reset: death ends every weapon mode - a fresh spawn
   *  shoulders the loadout slot, never the sidearm. */
  resetSecondary(): void {
    this.clearSecondarySilent();
  }

  /** Silent latch/override clear for explicit weapon picks - the emit is
   *  the caller's job (it knows which wid the pick lands on). Returns
   *  true when an override was actually cleared. */
  private clearSecondarySilent(): boolean {
    const had = this.secondaryWid !== null || this.secondaryLatched;
    this.secondaryWid = null;
    this.secondaryLatched = false;
    return had;
  }

  selectSlot(i: number): void {
    const {h} = this;
    // Kit locks field one gun - slot keys are dead input, not a swap.
    if (this.kitLocked) {return;}
    // An explicit slot pick always outranks a latched/held sidearm -
    // even re-picking the CURRENT slot, since the intent ("my loadout
    // gun") is unambiguous either way.
    const cleared = this.clearSecondarySilent();
    // Draw is always legal: prepping a groundedOnly weapon for touchdown
    // is the play - fire.ts refuses the trigger, not the shoulder.
    if (i !== h.weaponIndex) {
      h.weaponIndex = i;
      this.igunSlotChassis();
      this.emitWeaponSwitch(h.loadout[i]);
    } else if (cleared) {
      this.emitWeaponSwitch(h.loadout[i]);
    }
  }

  cycleWeapon(step: number): void {
    const {h} = this;
    if (this.kitLocked) {return;}
    const cleared = this.clearSecondarySilent();
    const n = h.loadout.length;
    const idx = (h.weaponIndex + step + n) % n;
    if (idx !== h.weaponIndex) {
      h.weaponIndex = idx;
      this.igunSlotChassis();
      this.emitWeaponSwitch(h.loadout[idx]);
    } else if (cleared) {
      // Single-slot kits wrap to themselves - the override clear is
      // still a real weapon change.
      this.emitWeaponSwitch(h.loadout[idx]);
    }
  }
}
export type SidearmId = keyof typeof PlayerLoadout.SIDEARM;  
