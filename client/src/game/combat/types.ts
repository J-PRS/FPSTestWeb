// Shared combat funnel types - leaf module so impact/projectiles can
// type-import without pulling the composition root (combat.ts) into a
// value cycle. Split from combat.ts.
import type * as THREE from 'three';
import type { ViewModel } from '../../entities/ViewModel.js';
import type { Ball, Targetable } from '../../entities/balls.js';
import type { Nugget } from '../../entities/Nugget.js';
import type { DamageNumberManager } from '../../effects/damageNumbers.js';
import type { SweepObstacle } from '../../projectiles/Projectile.js';
import type { FragMessages } from '../../ui/FragMessages.js';
import type { HealthBarSystem } from '../../ui/HealthBarSystem.js';
import type { ExplosionTracker } from '../../utils/ExplosionTracker.js';
import type { setupInputTracking } from '../../utils/InputTracking.js';
import type { createBlastForce } from '../blastForce.js';
import type { GameContext } from '../context.js';
import type { Deployables } from '../deployables.js';
import type { SpeedLines } from '../../effects/speedLines.js';

export interface CombatDeps extends GameContext {
  lazyScene(): THREE.Scene;
  lazyCamera(): THREE.Camera;
  lazyViewModel(): ViewModel | undefined;
  lazyHealthBarSystem(): HealthBarSystem;
  lazyDamageNumbers(): DamageNumberManager;
  /** Deployable registry - the repair beam's heal targets live here. */
  lazyDeployables?: () => Deployables;
  /** Optional - melee swing whoosh rides the speed-lines surge path. */
  lazySpeedLines?: () => SpeedLines;
  fragMessages: FragMessages;
  inputTracking: ReturnType<typeof setupInputTracking>;
  explosionTracker: ExplosionTracker;
  // Shootable turret shells: the live bolt list for the projectile sweep,
  // removal of an intercepted bolt, and chain-cookoff of bolts caught in
  // a mega blast. Entities owns the bolt storage, combat owns the check.
  turretBolts?: () => SweepObstacle[];
  /** Shield domes - hostile shells detonate on the field (deployables). */
  shieldObstacles?: () => SweepObstacle[];
  consumeBolt?: (bolt: SweepObstacle) => void;
  cookBoltsNear?: (pos: THREE.Vector3, radius: number) => THREE.Vector3[];
  // Damage → aggro: feed each creature's threat table so shared-PvE
  // targeting picks shooters, not just whoever stands nearest.
  reportTargetDamage?: (target: object, amount: number, attackerId?: string) => void;
  /** Nugget Wars local authority: a hit on a `bot:*` id resolves HERE
   *  (no server to claim to). Returns true when it consumed the hit -
   *  callers then skip the predictDamage/sendShot path. */
  botHit?: (playerId: string, dmg: number, fromPos: THREE.Vector3, attackerId?: string, weaponType?: number, air?: number) => boolean;
  /** Offline local-victim funnel - the mirror of botHit for damage the
   *  local player owes themselves (lightning self-shock). Online callers
   *  must not invoke it: the server owns the payment. */
  localHit?: (dmg: number, fromPos: THREE.Vector3, attackerId: string, weaponType?: number) => void;
  /** A creature died by local hands - DM scoring credits the killer
   *  ('local' when unset; offline bot shells carry their bot id). */
  onCreatureKilled?: (shooterId?: string) => void;
  balls: Ball[];
  targets: Targetable[]; // balls + crawlers - shootable/blastable
  nuggets: Nugget[];
}

export type FireArgs = { origin: THREE.Vector3; dir: THREE.Vector3; playerVel: THREE.Vector3; bloomRadius?: number; bloomSeq?: number; speedMult?: number; dmgScale?: number; drawMs?: number };

/** One explosion call - named args beat the old 15-positional-param
 *  signature where every call site had to comment which holes were empty. */
export interface ExplosionArgs {
  pos: THREE.Vector3;
  radius: number;
  force: number;
  forceMode: 'push' | 'pull';
  aoeDamage: number;
  forceMultiplier: number;
  shooterId?: string;
  directHit?: boolean;
  directHitTargetId?: string | null;
  age?: number;
  sendAOE?: (pos: { x: number; y: number; z: number }, targetId: string | null) => void;
  explosionTint?: string | number;
  /** Decoupled from gameplay `radius` - damage covers the shock ring. */
  vfxRadius?: number;
  /** Impact VFX override - resolved from weaponType when unset. Tipped
   *  arrows pass the tip source's recipe explicitly: their weaponType is
   *  the host's (attribution), so a config lookup would read the wrong row. */
  vfx?: 'splash' | 'punch' | 'energy' | 'kinetic' | 'concussion' | 'arc' | 'bolt' | 'flak' | 'shellburst' | 'impact' | 'impactTipped' | 'smoke';
  /** Kill attribution - railgun refunds its cooldown. */
  weaponType?: number;
  /** Boom voice override - a tipped arrow attributes to the host weapon
   *  but detonates like its tip; without this the blast plays the host's
   *  kinetic dirt-thud instead of an explosion. */
  sfxWeaponType?: number;
  /** Shell's flight time - offline kill-feed `[1.3s]` tag. */
  air?: number;
  /** Detonating shell's nonce - lets blastForce stamp splash predictions
   *  against the shell-fate ledger like direct hits already do. */
  shotId?: string | null;
  /** Shared-validator pre-flight of this blast's aoeShot claim - false
   *  means the server will reject it, so nothing the claim pays for
   *  (remote damage/knockback, self splash, plating) may be predicted. */
  claimLegal?: boolean;
  /** Crumble weapons (bombard): the impact path already spawned the rock
   *  shards - the blast presenter draws no dome, voice, shake or scorch,
   *  but still runs the force/splash. */
  crumbles?: boolean;
}

export interface CombatCtx {
  deps: CombatDeps;
  applyExplosionForce: ReturnType<typeof createBlastForce>['applyExplosionForce'];
  /** Local-body shove prediction only - remote blasts use this so the
   *  wire knockback dedupes against a stamp instead of landing raw. */
  predictLocalShove: ReturnType<typeof createBlastForce>['predictLocalShove'];
  /** Remote-authored blasts shove replayed prey sims too - without this
   *  enemy explosions left client ball/nugget replays ballistic until the
   *  next segment re-anchor (the 15-30m rubberband bursts). */
  applyForceToPrey: ReturnType<typeof createBlastForce>['applyForceToPrey'];
  lg: { tickBeam: (dt: number) => void };
  chainRamp: Map<number, { t: number; n: number }>;
  /** Explosion pipeline entry - injected by createCombat so impact.ts
   *  never value-imports projectiles.ts (the import-cycle break). */
  processExplosion: (a: ExplosionArgs) => void;
}

