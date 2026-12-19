import type * as THREE from 'three';
import { weaponDef } from '../weapons.js';
import { chargeFrac } from '../../../shared/weapons.ts';
import { DISC_RATE } from '../core/config.js';
import { THROW_TOTAL } from './ViewModel.js';
import { CLASS_STATS } from '../../../shared/botClasses.js';
import type { Player, BeltItem } from './Player.js';
import { PlayerLoadout } from './playerLoadout.js';
import { ChildLogger } from '../core/Logger.js';
import { inv } from '../../../shared/invariants.js';
import { finiteVec } from '../../../shared/wire.js';
import { IMPULSE_VY_SCALE } from '../../../shared/movementCore.js';
import { ammoOf, reloadOf, startReload, magReloadS, getWeaponStats, WeaponType, beltThrowCost, BELT_THROW_COST, type AmmoPool } from '../../../shared/weapons.js';

// Trigger + impulse family: weapon/belt fire intent and every
// pos/vel writer that must sync back into the movement controller.
const logger = new ChildLogger('Impulse');

  /** Primary-fire intent: weapon lowered during a belt-throw, a held
   *  secondary auto-fires at its own cadence, and class-locked ordnance
   *  in a stale/banked slot never predicts a shot - the menu greys it
   *  and the server rejects every claim (same gate, appliedClass). */
export function wantFireWeapon(p: Player, wid: number, auto: boolean): boolean {
    if (p.throwLockT > 0 || PlayerLoadout.lockedForClass(p.appliedClass, wid)) {return false;}
    // Swap draw lock - the gun is still coming up; taps ride firePending
    // (kept below) so a press mid-draw fires the moment it's out.
    if (p.weaponDrawT > 0) {return false;}
    // Pool ammo (PlasmaGun pilot): a dry pool doesn't burn fireTimer or
    // play the anim - the next tick re-tries, so the trickle regen IS
    // the sustained cadence once the clip drains. fire.ts does the spend.
    // wid is a loadout SLOT index - the pool keys on the real weaponType.
    const wtNow = weaponDef(wid).weaponType;
    const nowS = performance.now() / 1000;
    if ((ammoOf(p.ammoPool, wtNow, nowS) ?? 1) < 1) {return false;}
    // A mag mid-reload can't fire even with rounds still in it - the gun
    // is down on the table, not jammed.
    if (reloadOf(p.ammoPool, wtNow, nowS) !== undefined) {return false;}
    if (p.armory.secondaryWid !== null) {return secondaryFireIntent(p);}
    return auto ? p.input.mouseHeld : (p.input.firePending || (p.input.mouseHeld && !p.input.needsRelease));
  }

  /** Fire intent while the sidearm overrides the shoulder. Autofire-at-
   *  cadence rides the armory's secondaryAuto truth: momentary hold-out
   *  from key-down, latched re-hold once the press proves itself a hold.
   *  Latched otherwise = just your weapon: manual trigger, same gates as
   *  a loadout slot. */
function secondaryFireIntent(p: Player): boolean {
    if (p.armory.secondaryAuto) {return p.armory.secondaryDrawT <= 0;}
    if (!p.armory.secondaryLatched) {return false;} // settle edge: override without a mode
    if (p.armory.secondaryKeyDown) {return false;} // press still ambiguous - neither burst nor manual
    if (p.armory.secondaryDrawT > 0) {return false;}
    return p.input.firePending || (p.input.mouseHeld && !p.input.needsRelease);
  }

  /** A class-locked pick can't fire - same gate the server enforces. If
   *  one still sits equipped (stale banked loadout, console edit), the
   *  first trigger pull silently unshoulders it to the chaingun - every
   *  class shoulders it - and the pull falls through to the swapped gun. */
function unshoulderOnPull(p: Player, wid: number): number {
    if (p.armory.secondaryWid !== null
        || !PlayerLoadout.lockedForClass(p.appliedClass, wid)) {return wid;}
    p.setLoadoutSlot(p.weaponIndex, PlayerLoadout.fallbackWid(p.appliedClass, p.loadout));
    return p.loadout[p.weaponIndex];
  }

  /** Can a belt throw fire now? Paces on BOTH the 1s belt cadence and the
   *  throw lock - a stretched throw (satchel ≈ 1.9s) outlasts the cadence,
   *  so pacing on the cadence alone let a second throw start inside the
   *  first's wind-up (and its press-gate saw the unspent charges). */
export function beltThrowReady(beltTimer: number, throwLockT: number): boolean {
    return beltTimer <= 0 && throwLockT <= 0;
  }

  /** Can the belt press pay for its item? A chambered loadable shell
   *  exempts the press - the unload refunds, never pays. Without this a
   *  player who chambered their LAST charge could never unload it (the
   *  charge gate swallowed the press before onBelt's unload branch ran).
   *  Generic off the loadable row - javelin-into-bolt AND impact-into-bow
   *  both ride the same unload press (shared/weaponRows.ts). */
/** Belt item id -> the weaponType it chambers as, for rows carrying a
 *  loadable spec. The enum names don't all lowercase-match the item ids
 *  ('impact' vs ImpactGrenade), so this is spelled out. */
const LOADABLE_ITEM_WT: Record<string, number> = {
  javelin: WeaponType.Javelin,
  impact: WeaponType.ImpactGrenade,
};

/** Belt item -> weaponType for throws whose charge isn't the flat
 *  BELT_THROW_COST (shared/weapons BELT_THROW_COSTS). Only multi-charge
 *  rows need a line; every other belt item pays the default. */
const BELT_ITEM_WT: Partial<Record<BeltItem, WeaponType>> = {
  satchel: WeaponType.SatchelCharge,
  smoke: WeaponType.SmokeBomb,
};

function beltItemCost(item: BeltItem): number {
  const wt = BELT_ITEM_WT[item];
  return wt === undefined ? BELT_THROW_COST : beltThrowCost(wt);
}

export function beltPressPaid(charges: number, cost: number, item: string, loadedShell: number | undefined): boolean {
    if (charges >= cost) {return true;}
    // Exempt ONLY the press that is the unload: the item chambered, not
    // just any press while something sits loaded - a disc throw with a
    // spear in the bore still pays for the disc (pin: beltThrow.test).
    // Item ids predate the rows' loadable flags, so the id→wt link is
    // this table: extend it when a belt row grows a loadable spec.
    return LOADABLE_ITEM_WT[item] === loadedShell && getWeaponStats(loadedShell)?.loadable !== undefined;
  }

  /** Charge-draw inversion (Longbow): the press BANKS the draw, the
   *  RELEASE looses - wantFireWeapon's tap/hold logic never applies.
   *  The loose is the ordinary fire path, so cadence/ammo/anim all
   *  ride the same gates every other weapon pays. A swap or death
   *  mid-draw drops the bank silently - the server cleared its own
   *  on the same edges, so neither end invents a charge. */
function standardFireTick(p: Player, wid: number, def: ReturnType<typeof weaponDef>): void {
    // The ordinary trigger path - every non-charge weapon: tap/hold
    // intent through wantFireWeapon, paced by fireTimer. Extracted from
    // fireWeapons when the charge-draw inversion fork landed.
    const wantFire = wantFireWeapon(p, wid, def.auto);
    if (!p.input.mouseHeld) {p.input.needsRelease = false;}
    if (wantFire && p.fireTimer <= 0) {
      p.fireTimer = def.rate;
      p.shootAnimTimer = 0.3;
      p.onWeaponFire?.(def, { origin: p.pos.clone(), dir: p.getAimDir(), playerVel: p.vel.clone() });
    }
  }

function chargeGatesOpen(p: Player, wt: number, nowS: number): boolean {
    return p.throwLockT <= 0 && p.weaponDrawT <= 0
      && reloadOf(p.ammoPool, wt, nowS) === undefined
      && (ammoOf(p.ammoPool, wt, nowS) ?? 1) >= 1;
  }

function chargeDrawTick(p: Player, wid: number, def: ReturnType<typeof weaponDef>): void {
    if (p.bowDrawWid !== null && p.bowDrawWid !== wid) {cancelBowBank(p);} // swapped mid-draw
    if (p.input.reloadPending) {cancelBowBank(p);} // reload cancels the draw - deliberate input, deterministic outcome; the server clears its stamp off the same intent
    const nowS = performance.now() / 1000;
    if (p.input.mouseHeld) {
      // needsRelease latches at the bank: the hold that banked (or got
      // canceled) can never re-bank on its own - the next draw needs a
      // full release and a fresh press, which is the input layer's own
      // reset of the latch. A deliberate press held through the cadence
      // window still banks the moment it opens: that press IS the pull.
      if (p.bowDrawWid === null && !p.input.needsRelease && p.fireTimer <= 0 && chargeGatesOpen(p, def.weaponType, nowS)) { // cadence gates the bank: sub-cadence spam banks no faster than honest rhythm
        p.bowDrawWid = wid;
        p.bowDrawAt = nowS;
        p.input.needsRelease = true;
        p.movement.getState().bowDrawing = true; // 0.7x ground cap while the string is back - prediction walks the same tax the server shadow does
        p.onBowDraw?.(wid);
      }
      return;
    }
    looseChargeDraw(p, def, nowS);
  }

  /** The loose: drop the bank, gate the shot, scale the predicted
   *  shell by the client-measured charge and carry that duration on the
   *  loose - cross-lane arrival order is not causal truth. */
function looseChargeDraw(p: Player, def: ReturnType<typeof weaponDef>, nowS: number): void {
    if (p.bowDrawWid === null) {return;}
    const drawMs = (nowS - p.bowDrawAt) * 1000;
    p.bowDrawWid = null;
    p.movement.getState().bowDrawing = false;
    if (!chargeGatesOpen(p, def.weaponType, nowS)) {return;}
    p.fireTimer = def.rate;
    p.shootAnimTimer = 0.3;
    const cd = getWeaponStats(def.weaponType)?.chargeDraw;
    const st = getWeaponStats(def.weaponType);
    const frac = cd === undefined ? 1 : chargeFrac(cd, nowS - p.bowDrawAt);
    const speedMult = cd === undefined || st === undefined ? 1
      : (cd.minSpeed + (st.speed - cd.minSpeed) * frac) / st.speed;
    // Damage rides the same fraction through its own endpoints - the
    // server's consumeCharge fold measures its own clock, so the paint
    // is a prediction, but a partial draw no longer promises 110 it
    // will never pay (and the tip flat folds on top downstream).
    const dmgScale = cd === undefined || st === undefined ? 1
      : (cd.minDamage + (st.directDamage - cd.minDamage) * frac) / st.directDamage;
    p.onWeaponFire?.(def, { origin: p.pos.clone(), dir: p.getAimDir(), playerVel: p.vel.clone(), speedMult, dmgScale, drawMs });
  }

  /** Bank cancel paths shared by swap/reload/melee - one deterministic
   *  outcome per deliberate input, and the server clears its own stamp
   *  off the same intent edge. */
function cancelBowBank(p: Player): void {
    if (p.bowDrawWid === null) {return;}
    const cd = getWeaponStats(weaponDef(p.bowDrawWid).weaponType)?.chargeDraw;
    p.bowCancelFrom = cd === undefined ? 1 : chargeFrac(cd, performance.now() / 1000 - p.bowDrawAt);
    p.bowCancelAt = performance.now() / 1000;
    p.bowDrawWid = null;
    p.movement.getState().bowDrawing = false;
  }

  /** Per-frame probe for the vm's draw pose: -1 idle, else the client-clock
   *  charge fraction in [0,1]. Presentation only - payment is server truth. */
export function bowChargeProbe(p: Player): number {
    if (p.bowDrawWid === null) {
      // Uncock theater: the string comes forward again - same fraction
      // the limbs/string/arrow all key off, decaying at 4x the draw
      // rate (cancel is a deliberate relax, faster than the pull but
      // never a vanish). Loose never lands here: the arrow FLEW, the
      // snap-forward is its own truth.
      if (p.bowCancelAt < 0) {return -1;}
      const frac = p.bowCancelFrom - (performance.now() / 1000 - p.bowCancelAt) * 4;
      if (frac <= 0) { p.bowCancelAt = -1; return -1; }
      return frac;
    }
    p.bowCancelAt = -1; // a live bank supersedes any dying reverse
    const cd = getWeaponStats(weaponDef(p.bowDrawWid).weaponType)?.chargeDraw;
    return cd === undefined ? 1 : chargeFrac(cd, performance.now() / 1000 - p.bowDrawAt);
  }

  // Weapon triggers: selected weapon (LMB) plus C/F belt throws.
export function fireWeapons(p: Player): void {
    // Dead men don't fire - there was no gate here (belt releases already
    // guard isDead), so holding the trigger through a death spammed
    // shotFired intents the server rejects as 'Shot: shooter dead'.
    if (p.isDead) { p.input.firePending = false; p.input.reloadPending = false; return; }
    let wid = p.armory.secondaryWid ?? p.loadout[p.weaponIndex];
    wid = unshoulderOnPull(p, wid);
    const def = weaponDef(wid);
    // Dry-at-press snapshot for the manual-det click edge: taken BEFORE
    // the trigger resolves, so the click that fires the LAST round can't
    // double as a detonation - the mag only reads dry on the NEXT press.
    const dryPress = (ammoOf(p.ammoPool, def.config.weaponType, performance.now() / 1000) ?? 1) < 1;
    if (getWeaponStats(def.weaponType)?.chargeDraw === undefined) {
      if (p.bowDrawWid !== null) {p.bowDrawWid = null; p.movement.getState().bowDrawing = false;} // non-charge weapon up - no bank survives
      standardFireTick(p, wid, def);
    } else {
      chargeDrawTick(p, wid, def);
    }
    tickMagReload(p, def.config.weaponType, dryPress);
    // Cleared AFTER tickMagReload: the dry-manual-det click edge reads
    // firePending there, and the press tick is the only tick it is true.
    if (p.weaponDrawT <= 0) {p.input.firePending = false;}
    p.input.reloadPending = false;

    beltFireTick(p, def);
  }

  /** Belt item (C key) - the equipped throw; hold to repeat. The throw
   *  lock gates too: a stretched throw (satchel ≈ 1.9s) outlasts the 1s
   *  belt cadence, and pacing on beltTimer alone let a second throw start
   *  inside the first's wind-up. Charges gate the wind-up too - onBelt
   *  re-checks before release, but a dry press still played the full
   *  swing + lock. Multi-charge throws pay their row cost (shared/weapons
   *  BELT_THROW_COSTS via BELT_ITEM_WT). */
function beltFireTick(p: Player, def: ReturnType<typeof weaponDef>): void {
    const beltCost = beltItemCost(p.beltItem);
    if (!p.input.beltHeld) {p.input.beltLatch = false;} // key up - the next chamber toggle wants a fresh press
    if (p.input.beltHeld && !p.input.beltLatch && beltPressPaid(p.beltCharges, beltCost, p.beltItem, p.loadedShell) && beltThrowReady(p.beltTimer, p.throwLockT)) {
      // Chamber toggle or plain throw? The toggle edge-latches: hold-to-repeat
      // is right for ordnance, but a loadable press with the host weapon out
      // re-presses as an UNLOAD - held a beat too long the chamber oscillates
      // load/unload once per cadence tick and the loose reads plain (110, no
      // blast) while the player swears the nade was on the tip.
      const itemWt = LOADABLE_ITEM_WT[p.beltItem];
      if (itemWt !== undefined && getWeaponStats(itemWt)?.loadable?.into === def.weaponType) {p.input.beltLatch = true;}
      p.beltTimer = DISC_RATE;
      // BELT_THROW_TIME lives in Player.ts (canonical, used by fire.ts too);
// inlined here to break the Player <-> playerImpulse cycle (Player imports
// playerImpulse as `imp` for method delegation). Keep in sync if the
// satchel stretch changes.
p.throwLockT = THROW_TOTAL * (p.beltItem === 'satchel' ? 1.9 : 1);
      p.shootAnimTimer = 0.3; // lob raise - same snap as a shot
      p.model?.weaponThrow();
      p.onBelt?.({ origin: p.pos.clone(), dir: p.getAimDir(), playerVel: p.vel.clone() }, p.beltItem);
    }
  }

  /** Magazine reload (reloadMult rows): manual press any time the mag
   *  sits below cap, auto when the trigger pulls on an empty one. The
   *  predicted startReload mirrors the server's intent stamp - the
   *  yourAmmo echo heals any skew. onReload carries the intent send +
   *  the viewmodel dip. Manual-det rows are the exception: the press is
   *  the detonator even when the mag is already full (old charges can
   *  outlive a death/refit), so that no-cycle edge still reaches the
   *  wire with cycling=false instead of faking a reload dip. */
type ReloadEdge = 'none' | 'cycle' | 'det';

/** The reload press is two different intents sharing one key: a magazine
 *  cycle for ordinary guns, and the manual-detonator trigger for Hornet
 *  rows. 'det' means the press must reach the wire but starts no local
 *  cycle (typically because a refill/respawn already restored the mag
 *  while older charges are still live). */
/** Manual-det rows (Hornet): the reload press is the detonator even at a
 *  full mag (old charges can outlive a death/refit), and a fresh trigger
 *  press on a dry mag is the same intent - the lowered gun's click IS the
 *  detonation. clickDet rides firePending, a press edge: a held autofire
 *  trigger never re-edges, so holding fire can't pop the cluster. 'cycle'
 *  not 'det' for the dry click: the empty mag reloads too, exactly like
 *  the reload press at this ammo state. 'none' = not a manual-det row or
 *  a reload already running - the caller's generic edges still apply. */
function manualDetEdge(reloading: boolean, wantManual: boolean, clickDet: boolean, st: NonNullable<ReturnType<typeof getWeaponStats>>, banked: number): ReloadEdge {
  if (st.manualDet !== true || reloading) {return 'none';}
  if (wantManual) {return banked < (st.ammoCap ?? 0) ? 'cycle' : 'det';}
  if (clickDet && banked < 1) {return 'cycle';}
  return 'none';
}

function reloadEdge(pool: AmmoPool, wt: WeaponType, nowS: number, triggerPulled: boolean, wantManual: boolean, clickDet: boolean): ReloadEdge {
  const st = getWeaponStats(wt);
  if (!st) {return 'none';}
  const banked = ammoOf(pool, wt, nowS) ?? (st.ammoCap ?? 0);
  const det = manualDetEdge(reloadOf(pool, wt, nowS) !== undefined, wantManual, clickDet, st, banked);
  if (det !== 'none') {return det;}
  if (wantManual && banked < (st.ammoCap ?? 0)) {return 'cycle';}
  // Manual-det rows (Hornet): auto-reload-on-empty-trigger would detonate
  // the cluster the instant the last round leaves - the exact moment the
  // infiltrator is still lining up sticks. Only a deliberate press may
  // start that weapon's cycle.
  if (triggerPulled && banked < 1 && st.manualDet !== true) {return 'cycle';}
  return 'none';
}

function tickMagReload(p: Player, wtMag: WeaponType, dryPress: boolean): void {
    if (magReloadS(wtMag) <= 0) {return;}
    const nowS = performance.now() / 1000;
    const triggerPulled = p.input.mouseHeld || p.input.firePending;
    const wantManual = p.input.reloadPending && (p.armory.secondaryWid === null || p.armory.secondaryLatched);
    // Fresh press edge only (firePending clears the tick after the press)
    // - the draw lock gates it like any shot so a mid-swap tap can't det,
    // and dryPress keeps the last-round click from doubling as the det.
    const clickDet = dryPress && p.input.firePending && p.weaponDrawT <= 0;
    const edge = reloadEdge(p.ammoPool, wtMag, nowS, triggerPulled, wantManual, clickDet);
    if (edge === 'none') {return;}
    const cycling = edge === 'cycle' && startReload(p.ammoPool, wtMag, nowS);
    if (cycling || edge === 'det') {p.onReload?.(wtMag, cycling);}
  }

  /** Nugget pickup: half the tank back, no free-jet window - unlimited
   *  energy made the toggle skills (cloak/shield/mend) effectively free. */
export function grantJetBoost(p: Player): void {
    p.energy = Math.min(p.energyCap, p.energy + p.energyCap * 0.5);
  }

  /** Nugget pickup: restore a chunk of health, capped at max. */
export function heal(p: Player, fraction: number): void {
    p.health = Math.min(p.maxHealth, p.health + p.maxHealth * fraction);
  }

export function applyKnockback(p: Player, from: THREE.Vector3, force: number): void {
    // Force arrives pre-mass (server sends the raw impulse magnitude and
    // scales its own dv by class mass) - divide here so the predicted and
    // wire echoes land the same delta.
    const f = force / CLASS_STATS[p.appliedClass].mass;
    if (!Number.isFinite(f) || !finiteVec(from)) { inv('impulse-finite', false, { force, from }); return; }
    logger.info('impulse: knockback', { force: Number(f.toFixed(1)), from: { x: Number(from.x.toFixed(1)), y: Number(from.y.toFixed(1)), z: Number(from.z.toFixed(1)) }, velY: Number(p.vel.y.toFixed(1)) });
    const dir = p.pos.clone().sub(from).normalize();
    // Vertical impulse velocity is gravity-priced: the server scales it
    // at the sim funnel (IMPULSE_VY_SCALE), so the mirror scales the
    // directional y and the pop together or every blast reads as
    // divergence at non-reference gravity.
    p.vel.x += dir.x * f; p.vel.z += dir.z * f;
    p.vel.y += (dir.y * f + f * 0.5) * IMPULSE_VY_SCALE;
    // Explosion impulse ungrounds - otherwise ground friction eats the
    // horizontal component while still within the near-ground band.
    p.onGround = false;
    p.syncMovement();
  }

export function applyPull(p: Player, to: THREE.Vector3, force: number, yank = false): void {
    const f = force / CLASS_STATS[p.appliedClass].mass;
    if (!Number.isFinite(f) || !finiteVec(to)) { inv('impulse-finite', false, { force, to }); return; }
    logger.info('impulse: pull', { force: Number(f.toFixed(1)), to: { x: Number(to.x.toFixed(1)), y: Number(to.y.toFixed(1)), z: Number(to.z.toFixed(1)) }, velY: Number(p.vel.y.toFixed(1)) });
    const dir = to.clone().sub(p.pos).normalize();
    p.vel.x += dir.x * f; p.vel.z += dir.z * f;
    // Disc-suck pulls pop +0.3 up off the horizontal; a rope dart flies
    // AT the anchor - its y already lives inside dir, pop would overshoot.
    // Same gravity scaling as knockback - the funnel owns it server-side.
    p.vel.y += (dir.y * f + (yank ? 0 : f * 0.3)) * IMPULSE_VY_SCALE;
    p.onGround = false;
    p.syncMovement();
  }


/** Manual-det empty pose probe: a dry mag on a manualDet weapon drops
 *  the gun to the half-lowered inactive stance until the reload press
 *  (which is the detonation). 1 = fully empty, 0 = anything else. */
export function manualDetEmptyProbe(player: { armory?: { secondaryWid: number | null }; loadout: number[]; weaponIndex: number; ammoPool: Parameters<typeof ammoOf>[0] }): number {
  const widNow = player.armory?.secondaryWid ?? player.loadout[player.weaponIndex];
  const wtNow = widNow === undefined ? undefined : weaponDef(widNow).weaponType;
  const stw = wtNow === undefined ? undefined : getWeaponStats(wtNow);
  if (stw?.manualDet !== true) {return 0;}
  const banked = wtNow === undefined ? undefined : ammoOf(player.ammoPool, wtNow, performance.now() / 1000);
  return (banked ?? 1) < 1 ? 1 : 0;
}

