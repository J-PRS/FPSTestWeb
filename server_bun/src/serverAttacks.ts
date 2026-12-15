import { simMs } from './simClock.ts';
import { getWeaponStats, WeaponType, scaledDirectDamage, isInstagibWeapon, INSTAGIB_RAILGUN_DAMAGE, HEALBEAM_ENERGY, HEALBEAM_PER_TICK, HEALBEAM_RANGE } from '../../shared/weapons.ts';
import { gunGameAllows } from '../../shared/gunGame.ts';
import { healPool } from './healPool.ts';
import { lgTickDamage } from '../../shared/combat.ts';
import { perkMods, flyRampMult, mergeChamber, blastPairedDirect } from '../../shared/perks.ts';
import { segSolidHit } from '../../shared/solidWorld.ts';
import type { CombatHandler, CombatDeps } from './CombatHandler.ts';
import { wallNow , wallMs} from './wallClock.ts';

// Server-owned attacks - no client claim to validate because the sim
// (creature AI, server bots) IS the attacker. They still route through
// serverHit/applyHit so kill credit and respawns stay in lockstep.

// Structural slice - geometry reads + the damage funnels, nothing else.
export type AttackHost = Pick<CombatHandler,
  '_solids' | 'solidIndex' | 'chargeBank' | 'playerManager' | 'hb' | 'friendly' | 'serverHit'
> & { deps: Pick<CombatDeps, 'energyOf' | 'drainEnergy' | 'mods' | 'gunRungOf' | 'gunGameHeld'> };

export function crawlerAttack(h: AttackHost, targetId: string, damage: number, species = 'crawler', from?: { x: number; y: number; z: number }): void {
    // A creature wedged inside/behind geometry can't bite through it -
    // contact range is the sim's gate; the wall is ours.
    if (from && h._solids.length > 0) {
      const target = h.playerManager.getPlayer(targetId);
      if (target) {
        const eye = { x: target.position.x, y: target.position.y + 1, z: target.position.z };
        if (segSolidHit(from, eye, h._solids, h.solidIndex ?? undefined)) {return;}
      }
    }
    const label = `${species[0]!.toUpperCase()}${species.slice(1)} bite`;
    h.serverHit('environment', targetId, damage, label, { hb: 'crawlbite' });
  }

/** Direct-shell damage: slugger bonus re-derived, not sent (cap + row
 *  speed decide it identically on both ends); the chambered fly ramp
 *  pays the pull's patience on the direct line only. Instagib/igun is
 *  the flat 200 slug - airtime ramp, perk multipliers and the slugger
 *  speed bonus all sit out (the ladder's difficulty is handling, not
 *  damage). */
export function shellDamage(weaponType: number, airtime: number | undefined, stats: ReturnType<typeof getWeaponStats>, sm: ReturnType<typeof perkMods>, mods: { instagib?: unknown; igun?: unknown }): number {
  const slug = sm.projSpeedCap > 0 && stats.speed > sm.projSpeedCap ? Math.min(1.5, stats.speed / sm.projSpeedCap) : 1;
  const fly = flyRampMult(mergeChamber(sm, stats), airtime, stats.fireInterval ?? 0.5, stats.burst);
  if (mods.igun === true || (mods.instagib === true && weaponType === WeaponType.Railgun)) {return INSTAGIB_RAILGUN_DAMAGE;}
  return (scaledDirectDamage(weaponType, airtime) || stats.aoeDamage) * blastPairedDirect(sm.directDamage, stats.aoeRadius) * slug * fly;
}

/** Modifier backstops: instagib whitelist and the gungame ladder cover
 *  the body-less intents (knife-range punch, beam ticks, hold-out
 *  sidearms) - bot melee/kit drift can't land damage the modifier
 *  doesn't allow (spawn() already refused the body). */
function modGatePasses(h: AttackHost, shooterId: string, weaponType: number, mods: { instagib?: unknown; gungame?: unknown; igun?: unknown }): boolean {
  if (mods.instagib === true && !isInstagibWeapon(weaponType)) {return false;}
  if (mods.gungame === true && !gunGameAllows(h.deps.gunRungOf?.(shooterId) ?? 0, weaponType, mods.igun === true)) {return false;}
  if (mods.gungame === true) {h.deps.gunGameHeld?.(shooterId, weaponType);}
  return true;
}

/** Heal beam: same tick/cadence path as the damage beam, but the
 *  payload is HP on a friend and the ammo is the shooter's own jet
 *  tank - pocket-healing a push costs the bot its climb out.
 *  Returns true when the attack was handled (heal or refusal). */
function botHealBeam(h: AttackHost, shooter: { position: { x: number; y: number; z: number } }, shooterId: string, targetId: string): boolean {
  const target = h.playerManager.getPlayer(targetId);
  if (!target || target.isDead || !h.friendly(shooterId, targetId)) {return true;}
  const dist = Math.hypot(target.position.x - shooter.position.x, target.position.y - shooter.position.y, target.position.z - shooter.position.z);
  if (dist > HEALBEAM_RANGE) {return true;}
  const tank = h.deps;
  if (tank.energyOf && (tank.energyOf(shooterId) ?? 0) < HEALBEAM_ENERGY) {return true;}
  tank.drainEnergy?.(shooterId, HEALBEAM_ENERGY);
  healPool(target, HEALBEAM_PER_TICK);
  target.forceSendUntil = wallMs(wallNow() + 900);
  h.hb('heal.beam');
  return true;
}

/** Reach is judged at CONTACT time, not aim time: the swing may be
 *  aimed at a lastSeen memory point while the live target skis away
 *  - a 4.5m punch landing at 100m was real (melee probe: 60-137m
 *  hits). Same contract fireAtBall's bug punch already honors. */
function meleeInReach(h: AttackHost, shooter: { position: { x: number; y: number; z: number } }, targetId: string, radius: number): boolean {
  const target = h.playerManager.getPlayer(targetId);
  if (!target || target.isDead) {return false;}
  const d = Math.hypot(target.position.x - shooter.position.x, target.position.y - shooter.position.y, target.position.z - shooter.position.z);
  return d <= radius + 2.4; // swing radius + capsule
}

/** Bot beams ramp down like human ones - the beam-rider loadout pays
 *  the same hold-decay a client's beam does. Banked charge pays the
 *  victim's next shield when the bolt lands on an enemy. */
function beamDamage(h: AttackHost, shooterId: string, targetId: string, perk: string, perk2?: string): number {
  const n = h.chargeBank.step(shooterId, targetId);
  const victim = h.playerManager.getPlayer(targetId);
  if (victim && !victim.isDead && !h.friendly(shooterId, targetId)) {h.chargeBank.bank(victim, h.chargeBank.withheldFor(n));}
  return lgTickDamage(n) * blastPairedDirect(perkMods(perk, perk2).directDamage, getWeaponStats(WeaponType.Lightning)?.aoeRadius);
}

export function botAttack(h: AttackHost, shooterId: string, targetId: string, weaponType: number, airtime?: number, opts: { shotId?: string; gd?: number; dmgScale?: number } = {}): void {
  const { shotId, gd, dmgScale = 1 } = opts;

    const shooter = h.playerManager.getPlayer(shooterId);
    if (!shooter || shooter.isDead) {return;}
    const mods = h.deps.mods?.() ?? {};
    if (!modGatePasses(h, shooterId, weaponType, mods)) {return;}
    if (weaponType === WeaponType.HealBeam) {
      botHealBeam(h, shooter, shooterId, targetId);
      return;
    }
    shooter.protectedUntil = simMs(0); // firing breaks your own spawn shield
    // Melee carries its damage on the aoe line (instant cone, directDamage 0)
    // - falling back to it keeps bot punches non-zero. airtime feeds the
    // skillshot ramp for sim shells (melee/beam callers pass none).
    const stats = getWeaponStats(weaponType);
    if (weaponType === WeaponType.Melee && !meleeInReach(h, shooter, targetId, stats?.aoeRadius ?? 3.2)) {return;}
    const sm = perkMods(shooter.perk, shooter.perk2);
    // dmgScale: the shell's own spawn-time multiplier (chambered loads,
    // charge draws) - re-derived perks stay inside shellDamage; this is
    // the piece only the projectile record knew. Default 1: bodiless
    // intents (bot melee/beams) carry no shell scale.
    let damage = shellDamage(weaponType, airtime, stats, sm, mods) * dmgScale;
    if (weaponType === WeaponType.Lightning) {damage = beamDamage(h, shooterId, targetId, shooter.perk, shooter.perk2);}
    h.serverHit(shooterId, targetId, damage, 'Bot hit', { weapon: weaponType, shotId, air: airtime, direct: true, lane: airtime === undefined ? 'wake' : 'body', gd });
  }

