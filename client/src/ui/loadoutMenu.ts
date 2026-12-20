// Loadout bar - the bottom-center chip row of the ESC menu. Custom
// dropups, not <select>: a native popup is OS chrome and breaks the
// game-menu illusion. Chip face + styled option list opening upward.
import { SKILL_ORDER, Player, type SkillId, BELT_ITEMS, type BeltItem } from '../entities/Player.js';
import { PERKS, PERK_ORDER, type PerkId } from '../../../shared/perks.js';
import type { ArmorClass } from '../../../shared/botClasses.js';
import { SLOT_DEFS, widOf } from '../weapons.js';
import { MELEE_FLAVORS, MELEE_FLAVOR_ORDER, type MeleeFlavor } from '../../../shared/meleeFlavors.js';
import { WeaponType } from '../../../shared/weapons.js';
import { PlayerLoadout, type SidearmId } from '../entities/playerLoadout.js';
import { codeFor, codeLabel } from '../core/keybinds.js';
import { PACK_KINDS, type DeployKind } from '../../../shared/deployables.js';
import { DEPLOY_ITEMS } from '../../../shared/deployItems.js';

export interface LoadoutDeps {
  lazyPlayer: () => Player;
  /** Online only - class picks get announced so the server banks the
   *  same tier swap for respawn. Absent offline. */
  lazyNetworkManager?: () => { sendClassUpdate(armorClass: string): void; sendPerkUpdate(perk: string, perk2?: string, skill?: string, melee?: string): void } | null;
}

interface DropOpt { v: string; label: string; desc?: string; disabled?: boolean }
interface Drop { el: HTMLElement; setValue(v: string): void; setOptions?(o: DropOpt[]): void; markUsed?(used: ReadonlySet<string>): void; }

const BELT_LABELS: Record<BeltItem, string> = {
  disc: 'Implodisc', pushdisc: 'Disc', grenade: 'Grenade', cluster: 'Cluster Bomb',
  javelin: 'Javelin', sticky: 'Sticky Bomb', impact: 'Impact Grenade',
  conc: 'Concussion Grenade',
  remoterailgun: 'Remote Railgun', armornade: 'Armor Grenade',
  proxy: 'Proxy Grenade', satchel: 'Satchel Charge', heal: 'Heal Grenade',
  hook: 'Hookshot', chain: 'Grapnel', emp: 'EMP Grenade', stone: 'Stone', smoke: 'Smoke Bomb',
};

// Chip width is measured, not hardcoded - canvas-measure the widest
// option (uppercased, same font as .lo-opt) + padding + caret so no
// label ever overflows and no chip is wider than it needs to be.
const measureCtx = document.createElement('canvas').getContext('2d')!;
function dropWidth(options: { label: string }[]): number {
  measureCtx.font = `600 ${0.78 * 16}px ${getComputedStyle(document.body).fontFamily}`;
  let w = 0;
  for (const o of options) {w = Math.max(w, measureCtx.measureText(o.label.toUpperCase()).width);}
  return Math.ceil(w) + 11 * 2 + 8 + 12; // padding + gap + caret
}

let openDrop: HTMLElement | null = null;
let kitLocked = false;

/** Locked kits hide most cells - the surviving drops go label-width so
 *  the bar shrink-wraps them; unlocked keeps the option-list floor. */
function compactDrops(ui: BarUi): void {
  for (const d of [ui.beltDrop, ui.skillDrop, ui.perkDrop, ui.perk2Drop, ui.classDrop, ui.sidearmDrop, ui.packDrop]) {
    if (d) {d.el.style.minWidth = kitLocked ? '0px' : `${Number(d.el.dataset.loW ?? 0)}px`;}
  }
}

interface BarUi {
  slotDrops: Drop[]; slotCells: HTMLElement[]; beltDrop: Drop | null; skillDrop: Drop | null;
  perkDrop: Drop | null; perk2Drop: Drop | null; perkCell: HTMLElement | null; perk2Cell: HTMLElement | null; classDrop: Drop | null; sidearmDrop: Drop | null; meleeDrop: Drop | null; meleeLabel: HTMLElement | null;
  packDrop: Drop | null; beltLabel: HTMLElement | null; skillLabel: HTMLElement | null;
  sidearmLabel: HTMLElement | null; packLabel: HTMLElement | null;
  sidearmCell: HTMLElement | null; packCell: HTMLElement | null; skillCell: HTMLElement | null; meleeCell: HTMLElement | null;
  armorTiles: { v: string; el: HTMLElement }[];
  /** Whole-group boxes - instagib hides ARMOR/WEAPONS/KIT-row-A outright
   *  (kit is forced); only SKILL + PERK stay live. */
  armorBox: HTMLElement | null; weaponBox: HTMLElement | null; kitBoxA: HTMLElement | null;
}

type MkDropOpts = { faceOpts?: DropOpt[]; cols2?: boolean; clearV?: string };
type MkDrop = (options: DropOpt[], onPick: (v: string) => void, opts?: MkDropOpts) => Drop;

// Panel construction - three labeled groups (ARMOR / WEAPONS / KIT) inside
// one bottom sheet. Class is a tile picker because its tradeoff (speed vs
// HP) reads at a glance; everything else stays a dropup chip.
function buildRows(bar: HTMLElement, deps: LoadoutDeps, mkDropFn: MkDrop, refreshAll: () => void): BarUi {
  const ui: BarUi = {
    slotDrops: [], slotCells: [], beltDrop: null, skillDrop: null, perkDrop: null, perk2Drop: null, perkCell: null, perk2Cell: null,
    classDrop: null, sidearmDrop: null, packDrop: null, meleeDrop: null, meleeLabel: null,
    beltLabel: null, skillLabel: null, sidearmLabel: null, packLabel: null,
    sidearmCell: null, packCell: null, skillCell: null, meleeCell: null, armorTiles: [],
    armorBox: null, weaponBox: null, kitBoxA: null,
  };

  const mkGroup = (title: string, showHead = true): HTMLElement => {
    const g = document.createElement('div');
    g.className = 'lo-group';
    const h = document.createElement('div');
    if (showHead) {
      h.className = 'lo-head';
      h.textContent = title;
      g.append(h);
    }
    const cells = document.createElement('div');
    cells.className = 'lo-cells';
    g.append(cells);
    bar.append(g);
    return cells;
  };

  // --- ARMOR: tile picker, not a dropup - headless like the other
  // groups; three labeled tiles need no banner to read as armor class.
  const armorCells = mkGroup('ARMOR', false);
  ui.armorBox = armorCells;
  const tiles = document.createElement('div');
  tiles.className = 'lo-tiles';
  armorCells.append(tiles);
  const classTileEls: { v: string; el: HTMLElement }[] = [];
  const pickClass = (v: string): void => {
    const player = deps.lazyPlayer();
    if (player.armory.igun) {return;}
    if (player.armory.instagib && v !== 'light') {return;}
    player.setArmorClass(v as ArmorClass);
    deps.lazyNetworkManager?.()?.sendClassUpdate(v);
    announceGear(deps); // the recall just re-picked perks+skill - server banks the same bundle
    // Re-face EVERYTHING for the tier just picked - weapons, belt,
    // sidearm, pack, perks, skill all recall with the chassis (menuGear
    // is pending-aware). Driving only the weapon slots here left the
    // gear chips showing the previous tier until an unrelated edit
    // happened to trigger a full refresh (user 2026-12-19).
    refreshAll();
  };
  const refreshTiles = (): void => {
    const cur = deps.lazyPlayer()?.armorClass ?? 'medium';
    for (const t of classTileEls) {t.el.classList.toggle('sel', t.v === cur);}
  };
  for (const cls of ['light', 'medium', 'heavy'] as const) {
    const t = document.createElement('div');
    t.className = 'lo-tile';
    const name = document.createElement('span');
    name.className = 'lo-tile-name';
    name.textContent = cls.toUpperCase();
    t.append(name);
    t.addEventListener('click', (e): void => { e.stopPropagation(); pickClass(cls); });
    tiles.append(t);
    classTileEls.push({ v: cls, el: t });
  }
  ui.armorTiles = classTileEls;
  // Drop-compatible shim: refreshLoadout drives faces via setValue.
  ui.classDrop = { el: tiles, setValue: (): void => refreshTiles() };

  // --- WEAPONS: one numbered cell per slot. No group head - every cell
  // is already captioned, the banner just ate vertical space. ---
  const weaponCells = mkGroup('WEAPONS', false);
  weaponCells.classList.add('lo-slots');
  ui.weaponBox = weaponCells;
  // Filter by armorClass - the tier the menu edits (a banked class swap
  // edits that tier's kit, so its legal picks must show). lazyPlayer can
  // be unborn at wire-up - default the flag pass to medium.
  const weaponOpts = weaponOptsFor(deps.lazyPlayer()?.armorClass ?? 'medium');
  const allWeaponOpts = ALL_WEAPON_OPTS;
  for (let i = 0; i < Player.LOADOUT_SLOTS; i += 1) {
    const { cell, cap } = mkCellDom(weaponCells);
    cap.textContent = `WEAPON (${i + 1})`; // panel grammar is ROLE (KEY) - matches SIDEARM (F), BELT (C)
    const drop = mkDropFn(weaponOpts, (v): void => deps.lazyPlayer().setLoadoutSlot(i, Number(v)), { faceOpts: allWeaponOpts });
    cell.append(drop.el);
    ui.slotDrops.push(drop);
    ui.slotCells.push(cell);
  }

  // --- KIT: two rows - SIDEARM+BELT+MELEE+PACK up top (4-cell),
  // SKILL+PERK+PERK2 under (3-cell). ---
  const kitRowA = mkGroup('KIT', false);
  kitRowA.classList.add('lo-grid4');
  ui.kitBoxA = kitRowA;
  const kitRowB = mkGroup('KIT', false);
  kitRowB.classList.add('lo-grid3');
  mkKitCells(ui, kitRowA, kitRowB, deps, mkDropFn);

  return ui;
}



/** KIT-row cells: sidearm/belt/pack/skill/perk drops, each in
 *  its own labelled cell across the two kit rows. */
function mkKitCells(ui: BarUi, kitRowA: HTMLElement, kitRowB: HTMLElement, deps: LoadoutDeps, mkDropFn: MkDrop): void {
const sidearm = mkCellDom(kitRowA);
ui.sidearmCell = sidearm.cell;
ui.sidearmLabel = sidearm.cap;
ui.sidearmDrop = mkDropFn(
  // The SIDEARM table owns id→wid+label - the menu derives, so a new
  // sidearm is one table entry, not a menu edit.
  Object.entries(PlayerLoadout.SIDEARM)
    .map(([v, s]): { v: string; label: string } => ({ v, label: s.label }))
    .toSorted(byLabel),
  (v): void => deps.lazyPlayer().setSidearm(v as SidearmId),
);
sidearm.cell.append(ui.sidearmDrop.el);

const belt = mkCellDom(kitRowA);
ui.beltLabel = belt.cap;
ui.beltDrop = mkDropFn(
  BELT_OPTS,
  (v): void => deps.lazyPlayer().setBeltItem(v as BeltItem),
);
belt.cell.append(ui.beltDrop.el);

const melee = mkCellDom(kitRowA);
ui.meleeCell = melee.cell;
ui.meleeLabel = melee.cap;
ui.meleeDrop = mkDropFn(
  MELEE_FLAVOR_ORDER.map((f): { v: string; label: string } => ({ v: f, label: MELEE_FLAVORS[f].label })).toSorted(byLabel),
  (v): void => {
    deps.lazyPlayer().setMeleeFlavor(v as MeleeFlavor);
    announceGear(deps);
  },
);
melee.cell.append(ui.meleeDrop.el);

const pack = mkCellDom(kitRowA);
ui.packCell = pack.cell;
ui.packLabel = pack.cap;
ui.packDrop = mkDropFn(
  packOptions(),
  (v): void => deps.lazyPlayer().setPackItem(v as DeployKind),
);
pack.cell.append(ui.packDrop.el);

const skill = mkCellDom(kitRowB);
ui.skillCell = skill.cell;
ui.skillLabel = skill.cap;
ui.skillDrop = mkDropFn(
  // Display names, not raw ids: 'medkit' reads as a pickup item while the
  // skill is an active channel - the rest of the game (HUD MENDING, the
  // toggleMend channel, STATUS.MEND) already calls it Mend.
  SKILL_ORDER.map((s): { v: SkillId; label: string; } => ({ v: s, label: SKILL_DISPLAY[s] ?? s[0].toUpperCase() + s.slice(1) })).toSorted(byLabel),
  (v): void => {
    deps.lazyPlayer().setSkill(v as SkillId);
    announceGear(deps);
  },
);
skill.cell.append(ui.skillDrop.el);

const perkAll = PERK_ORDER.map((p): { v: PerkId; label: string; desc: string; } => ({ v: p, label: PERKS[p].name, desc: PERKS[p].blurb }))
  .toSorted(byLabel);
// 'none' is not a menu row - right-clicking the slot chip clears it.
// It survives in the face union so the emptied slot still reads "No Perk".
const perkOpts = perkAll.filter((o): boolean => o.v !== 'none');
// Both slots announce together: the pair banks/applies server-side as
// one, and picking the OTHER slot's perk swaps the two (weapon-slot
// precedent) - reordering is one click, never a dead pick.
const announcePerks = (): void => announceGear(deps);
const perk = mkCellDom(kitRowB);
ui.perkCell = perk.cell;
perk.cap.textContent = 'PERK 1';
ui.perkDrop = mkDropFn(
  perkOpts,
  (v): void => {
    deps.lazyPlayer().setPerk(v as PerkId, 1);
    announcePerks();
  },
  { faceOpts: perkAll, cols2: true, clearV: 'none' }, // grid cols - 20 perks stack taller than the menu otherwise
);
perk.cell.append(ui.perkDrop.el);
const perk2 = mkCellDom(kitRowB);
ui.perk2Cell = perk2.cell;
perk2.cap.textContent = 'PERK 2';
ui.perk2Drop = mkDropFn(
  perkOpts,
  (v): void => {
    deps.lazyPlayer().setPerk(v as PerkId, 2);
    announcePerks();
  },
  { faceOpts: perkAll, cols2: true, clearV: 'none' },
);
perk2.cell.append(ui.perk2Drop.el);
}

/** Gear announce - perks + skill ride one perkUpdate. Fires on every
 *  effective-pick change: without the class-tile leg the server keeps
 *  the old tier's perks/skill while the respawn installs the recalled
 *  ones client-side (the HP-pool desync + dead-Q bug). */
function announceGear(deps: LoadoutDeps): void {
  const g = deps.lazyPlayer()?.menuGear;
  if (!g) {return;}
  deps.lazyNetworkManager?.()?.sendPerkUpdate(g.perk, g.perk2, g.skill, g.meleeFlavor);
}

const SKILL_DISPLAY: Partial<Record<SkillId, string>> = { medkit: 'Mend' };

const byLabel = (a: { label: string }, b: { label: string }): number => a.label.localeCompare(b.label);

export function packOptions(): DropOpt[] {
  return PACK_KINDS.map((kind): DropOpt => ({ v: kind, label: DEPLOY_ITEMS[kind].label })).toSorted(byLabel);
}

const BELT_OPTS: DropOpt[] = BELT_ITEMS.map((b) => ({ v: b, label: BELT_LABELS[b] })).toSorted(byLabel);
const BELT_HOOK_ONLY: DropOpt[] = [{ v: 'hook', label: BELT_LABELS.hook }];
const RAIL_WID = widOf(WeaponType.Railgun);

// Only equippable weapons list - the class gate hides other tiers'
// ordnance outright; grayed-out dead options were pure noise.
function weaponOptsFor(cls: ArmorClass): DropOpt[] {
  return SLOT_DEFS
    .map((def, wid): { v: string; label: string; name: string; tier: number; sidearm: boolean; disabled: boolean; } => {
      const tag = TIER_TAG.get(String(wid));
      return {
        v: String(wid),
        label: (tag ? `${tag} ` : '') + def.config.displayName,
        name: def.config.displayName,
        tier: tag ? 1 : 0,
        sidearm: Boolean(def.sidearm),
        disabled: Player.lockedForClass(cls, wid),
      };
    })
    .filter((o): boolean => !o.sidearm && !o.disabled)
    // SLOT_DEFS order is wire identity (wid = index) - the MENU sorts by
    // name instead; v stays the wid so picks never reshuffle. Tier-locked
    // ordnance trails the standard list - [H]/[M]/[L] sort before letters.
    .toSorted((a, b): number => a.tier - b.tier || a.name.localeCompare(b.name));
}

/** Faint-mark weapons already sitting in a sibling slot - one open
 *  list then shows the whole kit at a glance. */
function markSlotUse(player: Player, slotDrops: Drop[]): void {
  const kit = player.menuKit.map(String);
  slotDrops.forEach((d, i): void => {
    const used = new Set(kit);
    used.delete(kit[i]); // this slot's pick keeps the bright .sel, not 'used'
    d.markUsed?.(used);
  });
}



function mkDrop(
deps: LoadoutDeps,
refresh: () => void,
initialOptions: DropOpt[],
onPick: (v: string) => void,
opts: MkDropOpts = {},
): Drop {
  const {faceOpts, cols2 = false, clearV} = opts;
  const el = document.createElement('div');
  el.className = 'lo-chip lo-drop';
  const face = document.createElement('span');
  el.append(face);
  const caret = document.createElement('span');
  caret.className = 'lo-caret';
  caret.textContent = '▴';
  el.append(caret);
  const list = document.createElement('div');
  list.className = cols2 ? 'lo-list cols2' : 'lo-list';
  el.append(list);
  let options = initialOptions;
  let currentV = '';
  const rebuild = (): void => {
    // Measure the widest list this drop can EVER show (faceOpts = the
    // union) not the currently filtered one - class swaps re-call
    // setOptions, and a per-class measurement resized the whole bar.
    const w = dropWidth(faceOpts ?? options);
    // Width lives on the LIST (it's absolutely positioned, can overflow
    // the face) - under a kit lock the face shrinks to its label.
    el.dataset.loW = String(w);
    el.style.minWidth = kitLocked ? '0px' : `${w}px`;
    list.style.minWidth = `${w}px`;
    list.innerHTML = '';
    for (const o of options) {
      const it = document.createElement('div');
      it.className = 'lo-opt';
      if (o.disabled) {it.classList.add('locked');}
      // 'none' isn't a perk - banner it across both columns.
      if (cols2 && o.v === 'none') {it.classList.add('full');}
      const name = document.createElement('span');
      name.className = 'lo-name';
      name.textContent = o.label;
      it.append(name);
      if (o.desc) {
        // Perks are the only invisible pick - everything else
        // self-explains in a second of firing it.
        it.classList.add('has-desc');
        const d = document.createElement('span');
        d.className = 'lo-desc';
        d.textContent = o.desc;
        it.append(d);
      }
      it.dataset.v = o.v;
      it.addEventListener('click', (e): void => {
        e.stopPropagation();
        // oxlint-disable-next-line vitest/no-conditional-in-test -- rule misfires on the it() item-builder above
        // oxlint-disable-next-line vitest/no-conditional-in-test -- rule misfires on the it() item-builder above
        if (o.disabled) {return;} // tier-locked - visible but unshoulderable
        onPick(o.v);
        el.classList.remove('open');
        openDrop = null;
        refresh();
      });
      list.append(it);
    }
  };
  rebuild();
  el.addEventListener('click', (e): void => {
    e.stopPropagation();
    const was = el.classList.contains('open');
    openDrop?.classList.remove('open');
    el.classList.toggle('open', !was);
    openDrop = was ? null : el;
  });
  // Hidden clear: right-click empties a slot without spending a visible
  // menu row on the absence pick. Generic but opt-in per slot - only
  // perks pass a clearV, everything else has no legal empty state.
  el.addEventListener('contextmenu', (e): void => {
    if (clearV === undefined) {return;}
    e.preventDefault();
    e.stopPropagation();
    onPick(clearV);
    openDrop?.classList.remove('open');
    openDrop = null;
    refresh();
  });
  return {
    el,
    setValue(v): void {
      currentV = v;
      // faceOpts resolves labels the filtered list can't - an equipped
      // heavy weapon on lighter armor must name itself, not print "6".
      face.textContent = options.find((o): boolean => o.v === v)?.label
        ?? faceOpts?.find((o): boolean => o.v === v)?.label ?? v;
      list.querySelectorAll<HTMLElement>('.lo-opt').forEach((o): boolean =>
        o.classList.toggle('sel', o.dataset.v === v));
    },
    setOptions(next): void {
      options = next;
      rebuild();
      // The equipped value may have survived the filter - re-face it.
      this.setValue(currentV);
    },
    // 'used' = equipped in a sibling slot - a faint tint reads "already
    // in the kit" without competing with this slot's bright .sel.
    markUsed(used): void {
      list.querySelectorAll<HTMLElement>('.lo-opt').forEach((o): void => {
        const v = o.dataset.v ?? '';
        o.classList.toggle('used', v !== currentV && used.has(v));
      });
    },
  };
}

export function wireLoadoutBar(deps: LoadoutDeps): { refreshLoadout(): void; closeDrops(): void } {
  const loadoutBar = document.getElementById('loadout-bar');

  // Clicking the bar's dead space closes any open dropup
  loadoutBar?.addEventListener('click', (): void => {
    openDrop?.classList.remove('open');
    openDrop = null;
  });

  const ui = loadoutBar ? buildRows(loadoutBar, deps, (o, p, w): Drop => mkDrop(deps, refreshLoadout, o, p, w), (): void => refreshLoadout()) : null;

  function refreshLoadout(): void {
    if (!ui) {return;}
    const player = deps.lazyPlayer();
    // Room modifiers own parts of the kit: instagib forces chassis+gun+
    // belt outright (only skill/perk live); gun game keeps class/skill/
    // perk but the ladder owns the weapon band and the belt is hook-only.
    const insta = player.armory.instagib;
    const gg = player.armory.gunGame;
    const {igun} = player.armory;
    kitLocked = insta || gg;
    const cap = player.armory.perkSlots;
    if (ui.perkCell) {ui.perkCell.style.display = cap < 1 ? 'none' : '';}
    if (ui.perk2Cell) {ui.perk2Cell.style.display = cap < 2 ? 'none' : '';}
    // The class is the durable lock signal - inline min-width set before
    // or after races rebuilds, the CSS rule can't be outrun.
    document.getElementById('loadout-bar')?.classList.toggle('lo-lock', kitLocked);
    compactDrops(ui);
    applyLoadoutLocks(insta, gg, igun);
    syncLoadoutDrops(player, insta, gg);
    refreshLoadoutLabels();
  }

  /** Cells the room rules hide outright - instagib/gg strip armor,
   *  weapon, kit, sidearm and pack; igun strips just the chassis row. */
  function applyLoadoutLocks(insta: boolean, gg: boolean, igun: boolean): void {
    if (!ui) {return;}
    const strip = insta || gg ? 'none' : '';
    ui.weaponBox?.style.setProperty('display', strip);
    ui.kitBoxA?.style.setProperty('display', strip);
    ui.sidearmCell?.style.setProperty('display', strip);
    ui.packCell?.style.setProperty('display', strip);
    if (ui.armorBox) {ui.armorBox.style.display = (insta || igun) ? 'none' : '';}
  }

  /** Repopulate every drop's options + current value off the player's
   *  menu picks - instagib collapses the slot list to the rail only and
   *  the belt to hook-only. */
  function syncLoadoutDrops(player: ReturnType<typeof deps.lazyPlayer>, insta: boolean, gg: boolean): void {
    if (!ui) {return;}
    const opts = insta
      ? weaponOptsFor('light').filter((o): boolean => o.v === String(RAIL_WID))
      : weaponOptsFor(player.armorClass);
    ui.slotDrops.forEach((d, i): void => { d.setOptions?.(opts); d.setValue(String(player.menuKit[i])); });
    markSlotUse(player, ui.slotDrops);
    ui.beltDrop?.setOptions?.(insta || gg ? BELT_HOOK_ONLY : BELT_OPTS);
    ui.beltDrop?.setValue(player.menuGear.beltItem);
    ui.skillDrop?.setValue(player.menuGear.skill);
    syncPerkPairDrops(ui, player.menuGear.perk, player.menuGear.perk2);
    ui.classDrop?.setValue(player.armorClass);
    ui.sidearmDrop?.setValue(player.menuGear.sidearm);
    ui.packDrop?.setValue(player.menuGear.packItem);
    ui.meleeDrop?.setValue(player.menuGear.meleeFlavor);
    syncPendingMarks(ui, player);
  }

/** Banked picks dim their cell - the face shows the PICK, and perk /
 *  perk2 / skill / melee only seat at the next respawn or station refit
 *  (server pendingGear). Belt / sidearm / pack are live-read, so they
 *  never pend. The weapon kit pends only while a class swap is banked -
 *  same-tier slot edits swap the gun in hand immediately. */
function syncPendingMarks(bar: BarUi, player: ReturnType<LoadoutDeps['lazyPlayer']>): void {
  const g = player.menuGear;
  const pend = (cell: HTMLElement | null | undefined, on: boolean): void => { cell?.classList.toggle('pending', on); };
  pend(bar.perkCell, g.perk !== player.appliedPerk);
  pend(bar.perk2Cell, g.perk2 !== player.appliedPerk2);
  pend(bar.skillCell, g.skill !== player.appliedSkill);
  pend(bar.meleeCell, g.meleeFlavor !== player.appliedMeleeFlavor);
  const kitPending = player.armory.pendingLoadout !== null;
  for (const c of bar.slotCells) {pend(c, kitPending);}
  const classPending = player.armorClass !== player.appliedClass;
  for (const t of bar.armorTiles) {t.el.classList.toggle('pending', classPending && t.v === player.armorClass);}
}

  /** Key-cap hints ride the current keybinds - re-stamp on every refresh
   *  so a rebind shows up without a menu rebuild. */
  function refreshLoadoutLabels(): void {
    if (!ui) {return;}
    if (ui.beltLabel) {ui.beltLabel.textContent = `BELT (${codeLabel(codeFor('belt'))})`;}
    if (ui.skillLabel) {ui.skillLabel.textContent = `SKILL (${codeLabel(codeFor('skill'))})`;}
    if (ui.sidearmLabel) {ui.sidearmLabel.textContent = `SIDEARM (${codeLabel(codeFor('sidearm'))})`;}
    if (ui.packLabel) {ui.packLabel.textContent = `PACK (${codeLabel(codeFor('deploy'))})`;}
    if (ui.meleeLabel) {ui.meleeLabel.textContent = `MELEE (${codeLabel(codeFor('melee'))})`;}
  }

  // Menu close must not strand an open dropup - resume, then next ESC
  // shows a list floating over a face that isn't asking for it.
  function closeDrops(): void {
    openDrop?.classList.remove('open');
    openDrop = null;
  }

  return { refreshLoadout, closeDrops };
}

/** Perk pair drops: both current values plus the cross-tint - the other
 *  slot's pick reads faint in each list, clickable (the pick swaps the
 *  slots) but visibly already in the kit. 'none' never tints: both
 *  slots may sit empty. Split out of syncLoadoutDrops for the lint
 *  complexity ceiling. */
function syncPerkPairDrops(ui: { perkDrop?: Drop | null; perk2Drop?: Drop | null }, p1: string, p2: string): void {
  ui.perkDrop?.setValue(p1);
  ui.perk2Drop?.setValue(p2);
  ui.perkDrop?.markUsed?.(p2 === 'none' ? new Set() : new Set([p2]));
  ui.perk2Drop?.markUsed?.(p1 === 'none' ? new Set() : new Set([p1]));
}

function mkCellDom(parent: HTMLElement): { cell: HTMLElement; cap: HTMLSpanElement } {
  const cell = document.createElement('div');
  cell.className = 'lo-cell';
  const cap = document.createElement('span');
  cap.className = 'lo-cap';
  cell.append(cap);
  parent.append(cell);
  return { cell, cap };
}

// Sidearms are chosen in their own row - a primary slot offering them
// would let a loadout double-carry the hold-out tier. Tier-locked
// ordnance stays listed but tagged [H]/[M]/[L] and grayed out -
// lockedForClass flags it in the list AND gates it in setLoadoutSlot.
const TIER_TAG = new Map<string, string>([
  ...Player.HEAVY_ONLY.map((w): readonly [string, "[H]"] => [String(w), '[H]'] as const),
  ...Player.MEDIUM_ONLY.map((w): readonly [string, "[M]"] => [String(w), '[M]'] as const),
  ...Player.LIGHT_ONLY.map((w): readonly [string, "[L]"] => [String(w), '[L]'] as const),
]);

// Label source for filtered-out picks AND the chip-width floor: union of
// every class's list, so a [H]-tagged name can't widen the slot on heavy
// then shrink it on light - the bar stops resizing per class. Lives past
// TIER_TAG: weaponOptsFor reads it and module consts init top-down.
const ALL_WEAPON_OPTS: DropOpt[] = [...new Map(
  (['light', 'medium', 'heavy'] as const).flatMap((c): DropOpt[] => weaponOptsFor(c))
    .map((o): [string, DropOpt] => [o.v, o]),
).values()].toSorted((a, b): number => a.label.localeCompare(b.label));
