// RemoteDeployables - the visual half of OTHER players' and map-authored
// deployables. Pure cosmetics: targeting and damage run on the server,
// this layer only paints what the wire says (deploySpawn echoes, shot
// broadcasts, wreck/revive edges). Split out of deployables.ts when the
// base-asset visuals grew past the ~900-line file ceiling.

import * as THREE from 'three';
import type { Terrain } from '../world/terrain.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { DeployTurret } from '../entities/DeployTurret.js';
import { DeployMortar } from '../entities/DeployMortar.js';
import { DeployCg } from '../entities/DeployCg.js';
import { DeployShield } from '../entities/DeployShield.js';
import { DeployBeacon } from '../entities/DeployBeacon.js';
import { DeployTether } from '../entities/DeployTether.js';
import { DeployWatersphere } from '../entities/DeployWatersphere.js';
import { DeployPad } from '../entities/DeployPad.js';
import { DeployMedkit } from '../entities/DeployMedkit.js';
import { DeployLoiter } from '../entities/DeployLoiter.js';
import { DeploySpider } from '../entities/DeploySpider.js';
import { DeployJammer } from '../entities/DeployJammer.js';
import { DeployMotion } from '../entities/DeployMotion.js';
import { Hopper } from '../entities/Hopper.js';
import { DeployInvstation } from '../entities/DeployInvstation.js';
import { Explosion } from '../effects/explosion.js';
import { LightningBeam } from '../effects/lightningBeam.js';
import { registerDiag } from '../core/fxDiag.js';
import { markLeakRetained } from '../core/leakWatch.js';
import { onWallClockSweep } from '../effects/arena.js';
import { screenShake } from '../effects/screenShake.js';
import * as sfx from '../core/sfx.js';
import { inv } from '../../../shared/invariants.js';
import { WeaponType } from '../../../shared/weapons.js';
import {DEPLOY_HP, type DeployKind} from '../../../shared/deployables.js';
import { DEPLOY_ITEMS } from '../../../shared/deployItems.js';
import { industrialMat } from '../structures/industrialTex.js';
import { segSolidHit } from '../../../shared/solidWorld.js';
import { Projectile } from '../projectiles/Projectile.js';
import { MORTAR_CONFIG } from '../projectiles/mortarConfig.js';
import { CHAINGUN_CONFIG } from '../projectiles/chaingunConfig.js';
import { fxPuffStream } from '../effects/vfx.js';
import { structureNormalAt } from './structureSpecs.js';
import type { DeployDeps,Item } from './deployables.js';
import { spawnDeployCrumble } from '../effects/deployCrumble.js';
import { pickupBurst } from '../entities/PickupModel.js';
import { powerup } from '../core/sfx/player.js';

import type { DeployRockets } from './deployRockets.js';
import { noteBlastEvent } from './parity.js';

type Foe = { pos: THREE.Vector3; vel: THREE.Vector3; alive: boolean; playerId?: string };

// Mirror of the server HP table for remote-visual items - corrected by
// the first deployHp tick either way.
const DEPLOY_V_CAP = DEPLOY_HP;

const PING_TTL = 3;
// Ping rings share one geometry - every ring is the same unit annulus,
// scaled at runtime. Per-ping RingGeometry was pure churn.
const PING_GEO = new THREE.RingGeometry(0.8, 1, 24);
markLeakRetained(PING_GEO, true); // bounded module static shared by every ping ring

/** Merge a group's direct-child meshes into one mesh per material -
 *  bakes the child's local transform into the geometry. Children in
 *  `skip` keep their own meshes (things that still need to move). */
function mergeByMat(parent: THREE.Group, skip: Set<THREE.Object3D>): void {
  parent.updateMatrixWorld(false);
  const buckets = new Map<string, { mat: THREE.Material; geos: THREE.BufferGeometry[]; cast: boolean }>();
  const consumed: THREE.Mesh[] = [];
  for (const o of parent.children) {
    const m = o as THREE.Mesh;
    if (!m.isMesh || Array.isArray(m.material) || skip.has(m)) {continue;}
    const mat = m.material;
    const key = `${mat.uuid}|${Object.keys(m.geometry.attributes).toSorted().join(',')}|${m.geometry.index ? 'i' : 'n'}`;
    const b = buckets.get(key) ?? { mat, geos: [], cast: false };
    m.updateMatrix();
    b.geos.push(m.geometry.clone().applyMatrix4(m.matrix));
    b.cast = b.cast || m.castShadow;
    buckets.set(key, b);
    consumed.push(m);
  }
  for (const m of consumed) {m.removeFromParent(); m.geometry.dispose();}
  for (const { mat, geos, cast } of buckets.values()) {
    const merged = mergeGeometries(geos, false);
    if (!merged) {continue;}
    for (const g of geos) {if (g !== merged) {g.dispose();}}
    const mesh = new THREE.Mesh(merged, mat);
    mesh.castShadow = cast;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    parent.add(mesh);
  }
}

// Offline mirrors of RoomDeployables' base-asset clock and the base
// turret's envelope - same numbers, read from the shared table.
const BASE_RESPAWN_S = 120;
const BT = DEPLOY_ITEMS.baseturret;
const _aim = new THREE.Vector3();
const _aim2 = new THREE.Vector3();
const _zero = new THREE.Vector3();
const _boingDir = new THREE.Vector3();
const _sn = new THREE.Vector3();


/** Remote-kind registry - one row per kind whose remote visual is just
 *  "make it, seat it, tick it" (the generic Item shape). scans = its
 *  update() also reads the enemies list for cosmetic aiming. Bespoke
 *  kinds (beacon/base-assets/mine/drone/station) keep their own
 *  branches below - forcing them through this table would be worse. */
type RemoteBody = { pos: THREE.Vector3; health: number; armor: number; maxHealth: number;
  unfoldDone(): void; update(dt: number, foes?: unknown): void; dispose(scene: THREE.Scene): void };
type Rspec = NonNullable<(typeof REMOTE_SPEC)[DeployKind]>;
type SpawnVitals = { hp?: number; armor?: number };
const REMOTE_SPEC: Partial<Record<DeployKind, {
  make: (scene: THREE.Scene, terrain: Terrain, pos: THREE.Vector3) => RemoteBody;
  scans?: boolean;
}>> = {
  shield:      { make: (s, t, p) => new DeployShield(s, t, p) },
  turret:      { make: (s, t, p) => new DeployTurret(s, t, p),      scans: true },
  mortar:      { make: (s, t, p) => new DeployMortar(s, t, p),      scans: true },
  cgturret:    { make: (s, t, p) => new DeployCg(s, t, p),          scans: true },
  tether:      { make: (s, t, p) => new DeployTether(s, t, p) },
  watersphere: { make: (s, t, p) => new DeployWatersphere(s, t, p) },
  pad:         { make: (s, t, p) => new DeployPad(s, t, p) },
  medkit:      { make: (s, t, p) => new DeployMedkit(s, t, p) },
  loiter:      { make: (s, t, p) => new DeployLoiter(s, t, p) },
  spider:      { make: (s, t, p) => new DeploySpider(s, t, p),      scans: true },
  jammer:      { make: (s, t, p) => new DeployJammer(s, t, p) },
  motion:      { make: (s, t, p) => new DeployMotion(s, t, p) },
  hopper:      { make: (s, t, p) => new Hopper(s, t, p),            scans: true },
  invstation:  { make: (s, t, p) => new DeployInvstation(s, t, p) },
};

export class RemoteDeployables {
  private remote = new Map<number, Item>();
  /** Server id → item for our OWN plants - deploySpawn echoes back to the
   *  owner, letting server-driven events (turretShot) find the visual. */
  private byId = new Map<number, Item>();
  /** Server-engagement state per deploy id: the turretShot wire names
   *  the real victim every shot - the replica slews there instead of
   *  scanning the client foe pool (which lacks remote players online,
   *  so scanned barrels pointed at creatures while firing at players).
   *  vec is the persistent per-item aim point - no per-frame allocation. */
  private aimState = new Map<number, { targetId: string; until: number; vec: THREE.Vector3 }>();
  /** The remote replica map - roster reconcile drives lifecycle on it. */
  replicas(): Map<number, Item> { return this.remote; }
  private weldBeams = new Map<string, { beam: LightningBeam; last: number; len: number }>();
  private pings: { ring: THREE.Mesh; t: number }[] = [];
  private readonly _weldFrom = new THREE.Vector3();

  constructor(
    private deps: DeployDeps,
    private rockets: DeployRockets,
    /** Remote sentries aim at whatever the shared foe pool currently holds -
     *  cosmetic only (the server picks the real target). */
    private enemies: () => Foe[],
  ) {
    // Map-keyed registry - the newest instance overwrites, so restarts
    // don't duplicate. A stuck beam's census row names welder, visibility,
    // ms since last relay and LENGTH: len>20 with fresh lastMs convicts
    // corrupt relays; huge lastMs convicts the cull.
    registerDiag('weldbeams', () => ({ weldBeams: this.weldCensus() || 'none' }));
    // Wall-clock backstop: the responsive 250ms cull lives in update(),
    // so anything starving that call (an upstream throw in the deployable
    // chain, a wedged frame stage) freezes beams mid-air forever - the
    // 2026-12-14 field conviction (ARA-03 vis at lastMs=92s). Death must
    // not depend on the health of the tick: this sweep reaps any beam
    // 2s past its last relay no matter what the frame loop is doing.
    onWallClockSweep((): void => {
      const now = performance.now();
      for (const [id, w] of this.weldBeams) {
        if (now - w.last <= 2000) {continue;}
        try { w.beam.dispose(); } catch { /* teardown best-effort */ }
        this.weldBeams.delete(id);
      }
    });
  }

  /** Access for the repair ray / bot weld / dome-obstacle scans that live
   *  in the local layer - they read remote gear the same as planted. */
  values(): IterableIterator<Item> { return this.remote.values(); }
  /** Server-id → item pairs - the §4.7 deployable fidelity hash keys
   *  replicas by their wire id, which only the map holds. */
  entries(): IterableIterator<[number, Item]> { return this.remote.entries(); }
  get(id: number): Item | undefined { return this.byId.get(id); }
  ids(): ReadonlySet<number> { return new Set(this.remote.keys()); }
  get size(): number { return this.remote.size; }

  /** deploySpawn echo for a plant we already rendered locally - returns
   *  false when no live local item exists (replayed intent, pod cleared):
   *  the caller must remoteSpawn instead or the item is a ghost. */
  ackLocal(id: number, items: Item[]): boolean {
    // Already stamped (the claimAck eid beat the broadcast echo, or the
    // echo is a replay) - re-stamping another item would glue the id on
    // twice.
    if (this.byId.has(id)) {return true;}
    // Oldest unacked own plant, not the newest: claims go out in seat
    // order and verdicts return in the same FIFO order, so the next ack
    // belongs to the longest-waiting item. Newest-first misstamps when
    // two pods land inside one ping (the older plant then ghost-culls
    // even though the server owns it).
    const next = items.find((i): boolean => !i.dead && i.owner === undefined && i.serverId === undefined);
    if (!next) {return false;}
    next.serverId = id; this.byId.set(id, next);
    return true;
  }

  dropById(id: number): void { this.byId.delete(id); }

  spawn(id: number, spec: { owner: string; kind: DeployKind; pos: { x: number; y: number; z: number }; hp?: number; armor?: number; team?: string }): void {
    const { owner, kind, pos, hp, armor, team } = spec;
    if (kind === 'nugget') {return;} // mints pickups, never a deploySpawn
    if (!Number.isFinite(pos.x + pos.y + pos.z + (hp ?? 0) + (armor ?? 0))) {return;}
    // Server deploy ids are per-room counters - after a room hop a stale
    // replica can sit on a reused id with a different kind/owner. Same-id
    // same-kind is the normal spawn-echo dedupe; anything else is stale.
    const held = this.remote.get(id);
    if (held) {
      if (held.kind === kind && held.owner === owner) {return;}
      this.remove(id);
    }
    const at = new THREE.Vector3(pos.x, pos.y, pos.z);
    const rspec = REMOTE_SPEC[kind];
    let item: Item;
    if (rspec) {
      item = this.rspecItem(id, kind, owner, at, { hp, armor }, rspec);
    } else if (kind === 'beacon') {
      item = this.beaconItem(id, owner, at, hp, armor);
    } else if (kind === 'generator' || kind === 'sensor' || kind === 'baseturret') {
      item = this.baseAssetItem(kind, at, hp, armor, team);
      item.owner = owner;
    } else if (kind === 'invstation' && owner.startsWith('base')) {
      item = this.invKioskItem(id, owner, at, hp, armor, team);
    } else {
      item = this.fallbackItem(id, kind, owner, at, { hp, armor });
    }
    item.serverId = id;
    item.team = team;
    this.remote.set(id, item);
    this.byId.set(id, item);
  }

  /** Registry kinds: make the deploy visual, unfold it, seat it on a
   *  structure face when the pad claims one, then wrap it in the generic
   *  remote Item (server owns lifetime - hurt is a no-op). */
  private rspecItem(id: number, kind: DeployKind, owner: string, at: THREE.Vector3, vit: SpawnVitals, rspec: Rspec): Item {
    const b = rspec.make(this.deps.scene, this.deps.lazyTerrain(), at);
    b.unfoldDone();
    if (vit.hp !== undefined) { b.health = vit.hp; b.armor = vit.armor ?? 0; }
    // Only DeployShield exposes flash() - turret/mortar/cg carry a
    // THREE.Sprite *field* named flash, and ?.bind on it threw, killing
    // every remote spawn of those kinds (DEPLOY DESYNC, invisible guns).
    const bFlash = (b as { flash?: unknown }).flash;
    // Constructors seat on LOCAL terrain. The wire pos is already the
    // server's rest solve (terrain or structure top), so reapply it or a
    // structure plant replica slides down to the terrain underneath -
    // the DEPLOY_DESYNC vertical split that also carried its IFF dot.
    b.pos.copy(at);
    (b as unknown as { group: THREE.Object3D }).group.position.copy(at);
    // A pad seated on a structure tilts to the STRUCTURE's surface
    // (dome cap / flat top), matching the server's launch normal.
    const bSeat = (b as unknown as { seatNormal?: (n: THREE.Vector3) => void }).seatNormal;
    if (bSeat) {
      const sn = structureNormalAt(at.x, at.y, at.z, _sn);
      if (sn) {bSeat.call(b, sn);}
    }
    return {
      kind, candId: `rdep:${id}`, pos: b.pos, dead: false,
      hurt: (): void => { return; }, // server owns its lifetime - deployGone removes it
      update: (dt): void => b.update(dt, rspec.scans ? this.enemies() : undefined),
      dispose: (): void => b.dispose(this.deps.scene),
      v: b, owner, flash: typeof bFlash === 'function' ? (bFlash as () => void).bind(b) : undefined,
      boing: typeof (b as unknown as { boing?: unknown }).boing === 'function' ? ((b as unknown as { boing: () => void }).boing).bind(b) : undefined,
      use: typeof (b as unknown as { use?: unknown }).use === 'function' ? ((b as unknown as { use: (pid: string, left: number) => void }).use).bind(b) : undefined,
      dive: typeof (b as unknown as { dive?: unknown }).dive === 'function' ? ((b as unknown as { dive: (p: { x: number; y: number; z: number }, v: { x: number; y: number; z: number }) => void }).dive).bind(b) : undefined,
      hop: typeof (b as unknown as { hopFrom?: unknown }).hopFrom === 'function' ? ((b as unknown as { hopFrom: (p: { x: number; y: number; z: number }, v: { x: number; y: number; z: number }) => void }).hopFrom).bind(b) : undefined,
      land: typeof (b as unknown as { landAt?: unknown }).landAt === 'function' ? ((b as unknown as { landAt: (p: { x: number; y: number; z: number }) => void }).landAt).bind(b) : undefined,
    };
  }

  /** Primitive fallback for kinds with no bespoke replica (mine/drone/
   *  station): a colored sphere on terrain. Drones chase their owner's
   *  shadow server-side - mirror that anchor or the visual parks at the
   *  pod's landing spot. */
  /** Base-owned inventory station - the T2 walk-up kiosk, not the
   *  throwable canister: waist-high cabinet with a sloped terminal face,
   *  team-lit screen and trim. Permanent fixture reads, so it seats on
   *  the wire pos exactly (interior floors, no terrain re-seat). */
  private invKioskItem(id: number, owner: string, at: THREE.Vector3, hp?: number, armor?: number, team?: string): Item {
    const teamColor = team === 'alpha' ? 0x55_AA_FF : team === 'bravo' ? 0xFF_88_55 : 0x99_AA_BB;
    const group = new THREE.Group();
    const hullMat = industrialMat(0x4E_58_66, 1.2);
    const darkMat = industrialMat(0x33_3A_44, 1);
    const mats: THREE.Material[] = [hullMat, darkMat];
    const geos: THREE.BufferGeometry[] = [];
    const mk = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, rx = 0): THREE.Mesh => {
      geos.push(geo);
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      if (rx !== 0) {m.rotation.x = rx;}
      m.castShadow = true;
      group.add(m);
      return m;
    };
    // Cabinet - tall enough to walk up to, slight taper via two stacked boxes.
    mk(new THREE.BoxGeometry(1.3, 1.1, 0.9), darkMat, 0, 0.55, 0);
    mk(new THREE.BoxGeometry(1.1, 1.0, 0.75), hullMat, 0, 1.55, 0);
    // Sloped terminal face with the lit screen.
    mk(new THREE.BoxGeometry(1.0, 0.55, 0.1), darkMat, 0, 1.7, 0.42, -0.5);
    const screenMat = new THREE.MeshBasicMaterial({ color: teamColor });
    mats.push(screenMat);
    const screen = mk(new THREE.PlaneGeometry(0.8, 0.4), screenMat, 0, 1.72, 0.48, -0.5);
    screen.castShadow = false;
    // Team trim bar across the cabinet waist.
    const trimMat = new THREE.MeshBasicMaterial({ color: teamColor });
    mats.push(trimMat);
    mk(new THREE.BoxGeometry(1.32, 0.07, 0.92), trimMat, 0, 1.06, 0).castShadow = false;
    group.position.copy(at);
    this.deps.scene.add(group);
    let t = Math.random() * 6;
    const update = (dt: number): void => {
      // Screen breathe - a live terminal pulses gently; cheap opacity sin.
      t += dt;
      screenMat.color.setHex(teamColor).multiplyScalar(0.75 + 0.25 * Math.sin(t * 2.2));
    };
    const dispose = (): void => {
      this.deps.scene.remove(group);
      for (const g of geos) {g.dispose();}
      for (const m of mats) {m.dispose();}
    };
    return {
      kind: 'invstation', candId: `rdep:${id}`, pos: group.position, dead: false,
      hurt: (): void => { return; }, update, dispose,
      v: { health: hp ?? 100, armor: armor ?? 0, maxHealth: 100 },
      owner,
    };
  }
  private fallbackItem(id: number, kind: DeployKind, owner: string, at: THREE.Vector3, vit: SpawnVitals): Item {
    const group = new THREE.Group();
    const geo = new THREE.SphereGeometry(kind === 'mine' ? 0.3 : 0.5, 8, 6);
    const mat = new THREE.MeshLambertMaterial({ color: kind === 'mine' ? 0x8A_5A_2A : 0x4A_55_60 });
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = true;
    group.add(m);
    group.position.copy(at); // wire pos is the server's rest solve - never re-seat to local terrain
    this.deps.scene.add(group);
    const update = kind === 'drone'
      ? (): void => {
          const op = this.deps.lazyNetworkManager().getPlayers().get(owner)?.position;
          if (op) {group.position.set(op.x, op.y + 2.5, op.z);}
        }
      : (): void => { return; };
    const dispose = (): void => {
      // Both are fresh per spawn - scene-remove without disposal was the
      // fallbackItem leakWatch conviction (mines/drones churn constantly).
      this.deps.scene.remove(group);
      geo.dispose();
      mat.dispose();
    };
    return {
      kind, candId: `rdep:${id}`, pos: group.position, dead: false,
      hurt: (): void => { return; }, update, dispose,
      v: { health: vit.hp ?? DEPLOY_V_CAP[kind], armor: vit.armor ?? 0, maxHealth: DEPLOY_V_CAP[kind] },
      owner,
    };
  }

  /** Remote beacon - same DeployBeacon visual as a local plant; the item
   *  is a server-lifetime proxy, so hurt is a no-op (deployGone kills it). */
  private beaconItem(_id: number, owner: string, at: THREE.Vector3, hp?: number, armor?: number): Item {
    const b = new DeployBeacon(this.deps.scene, this.deps.lazyTerrain(), at);
    b.unfoldDone();
    if (hp !== undefined) { b.health = hp; b.armor = armor ?? 0; }
    return {
      kind: 'beacon', candId: `rdep:${_id}`, pos: b.pos, dead: false,
      hurt: (): void => { return; },
      update: (dt): void => b.update(dt),
      dispose: (): void => b.dispose(this.deps.scene),
      v: b, owner,
    };
  }

  /** Map-authored base asset - generator block, sensor mast, or base
   *  sentry, built from kit primitives so a down state can kill the glow
   *  without tearing the mesh. Wreck dims the emissive, slumps the hull,
   *  and breathes a thin smoke wisp until it's welded or respawns. The
   *  deck plinth stays lit either way - the socket reads even dead. */
  private baseAssetItem(kind: 'generator' | 'sensor' | 'baseturret', at: THREE.Vector3, hp?: number, armor?: number, team?: string): Item {
    let teamColor = 0x99_AA_BB;
  if (team === 'alpha') {teamColor = 0x55_AA_FF;}
  else if (team === 'bravo') {teamColor = 0xFF_88_55;}
    const group = new THREE.Group();
    const glowMat = new THREE.MeshBasicMaterial({ color: teamColor });
    // Lighter metal than the thrown gear: base assets must read against
    //  dark roof decks and shadowed interiors at 100m+, not blend in.
    const darkMat = industrialMat(0x52_5C_6C, 1.4);
    const hullMat = industrialMat(0x7A_86_98, 1.8);
    // Mounting plinth - a low deck plate with team-lit trim that stays
    // intact when the asset dies, so the site reads as a socket even
    // while its hulk is dark. Sits below the slumped wreck.
    let plinthR = 1.6;
  if (kind === 'generator') {plinthR = 3.4;}
  else if (kind === 'baseturret') {plinthR = 2.2;}
    const plinth = new THREE.Mesh(
      new THREE.CylinderGeometry(plinthR, plinthR + 0.4, 0.35, 8), darkMat);
    plinth.position.y = 0.18;
    group.add(plinth);
    const trim = new THREE.Mesh(new THREE.TorusGeometry(plinthR - 0.05, 0.09, 6, 24), glowMat);
    trim.rotation.x = Math.PI / 2;
    trim.position.y = 0.36;
    group.add(trim);
    // Sentry's rotating head - declared up here so update() can idle-scan
    // it; stays a child of group so wreck slump still tilts the whole rig.
    const head = new THREE.Group();
    const spinMesh = this.buildAssetHull(kind, group, head, glowMat, darkMat, hullMat);
    // Presence scale: T2 base hardware is massive - the gun must read as
    //  an emplacement at 200m, not a dropped toy. Visual-only; server
    //  collision solids are unchanged (slightly generous-to-shooter).
    group.scale.setScalar(kind === 'baseturret' ? 1.6 : 1.35);
    group.position.copy(at);
    // Tower-mounted assets author a real y - terrain is a floor for the
    // buried-y convention, not a ceiling on rooftops.
    group.position.y = Math.max(at.y, this.deps.lazyTerrain().getHeight(at.x, at.z));
    // Lambert hulls cast; Basic glow parts (trim, core, optic) stay off -
    // they'd stamp opaque blobs.
    group.traverse((o): void => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !(m.material instanceof THREE.MeshBasicMaterial)) {m.castShadow = true;}
    });
    // ~9 small meshes per socket site × every base = ~70 draws on
    // bastion. Static body parts merge per material; the scanning head's
    // parts merge per material under `head` (it slews - group nodes only,
    // the merged meshes themselves stay rigid). The sensor dish keeps
    // its own mesh - it still spins.
    mergeByMat(group, new Set<THREE.Object3D>([head, ...(spinMesh ? [spinMesh] : [])]));
    mergeByMat(head, new Set());
    this.deps.scene.add(group);
    const spin = spinMesh;
    const isSentry = kind === 'baseturret';
    let scanT = Math.random() * 6;
    // Slewed head state - the wire writes aimYaw per shot; assigning it
    // straight to rotation.y snapped the bore every fireInterval. Same
    // rule as DeployTurret: rate-limited traverse, wire aim runs the
    // fast catch-up rate since the server already fired.
    let headYaw = 0;
    // Joined mid-wreck: snapshot hp 0 → spawn it already dark.
    const wrecked = hp !== undefined && hp <= 0;
    let downed = wrecked;
    let smokeT = 0;
    if (wrecked) { glowMat.color.setHex(0x18_1C_22); group.rotation.z = 0.07; group.scale.y = 0.82; }
    const item: Item = {
      kind, candId: `rdep:${at.x.toFixed(0)},${at.z.toFixed(0)}`, pos: group.position, dead: false,
      hurt: (dmg): void => this.hurtItem(item, dmg),
      update: (dt): void => {
        if (spin) {spin.rotation.y += dt * 0.8;}
        // Sentry watch sweep - a live base gun scans its arc; a downed
        // one freezes mid-bearing, which doubles as a dead giveaway.
        if (isSentry && !downed) {
          scanT += dt;
          // Engaged yaw wins over the patrol sweep - the offline
          // authority writes aimYaw when it has a firing solution.
          if (item.aimUntil !== undefined && performance.now() > item.aimUntil) { item.aimYaw = undefined; item.aimUntil = undefined; }
          const engaged = item.aimYaw !== undefined;
          const targetYaw = engaged ? item.aimYaw! : Math.sin(scanT * 0.5) * 0.7;
          let dy = targetYaw - headYaw;
          while (dy > Math.PI) {dy -= Math.PI * 2;}
          while (dy < -Math.PI) {dy += Math.PI * 2;}
          const step = (engaged ? 13 : 2.6) * dt;
          headYaw += Math.abs(dy) <= step ? dy : Math.sign(dy) * step;
          head.rotation.y = headYaw;
        }
        // Burnout wisp - a downed asset smokes gently so the site reads
        // "weld me" from across the field, not just "darker box".
        if (downed) {
          smokeT -= dt;
          if (smokeT <= 0) {
            smokeT = 0.35;
            fxPuffStream(group, group.position, {
              count: 2, pos: [0.5, 2.6, 0.5],
              velMin: [-0.2, 0.9, -0.2], velMax: [0.3, 1.9, 0.3],
              lifeMin: 1.6, lifeMax: 2.8, sizeScale: 1.7,
              colA: [0.1, 0.1, 0.11], colB: [0.26, 0.25, 0.24],
              gravity: false,
            }, 'wrecksmoke');
          }
        }
      },
      dispose: (): THREE.Scene<THREE.Object3DEventMap> => this.deps.scene.remove(group),
      v: { health: hp ?? DEPLOY_V_CAP[kind], armor: armor ?? 0, maxHealth: DEPLOY_V_CAP[kind] },
      downed,
      head: isSentry ? head : undefined,
      setDown: (down): void => {
        downed = down;
        glowMat.color.setHex(down ? 0x18_1C_22 : teamColor);
        if (down) { group.rotation.z = 0.07; group.scale.y = 0.82; }
        else { group.rotation.z = 0; group.scale.y = 1; }
      },
    };
    return item;
  }

  /** No server, no wire - solo mode is the authority for map-seeded
   *  assets, so their hurt/down/respawn mirror RoomDeployables here.
   *  Connected, this whole layer stays render-only (hurt is a no-op). */
  // Kind hulls: generator block+pylons, baseturret collar/mantlet/
  // barrels (head slews - stays a group child so wreck slump tilts it),
  // sensor mast+dish. Returns the spin mesh (sensor dish) or null.
  private buildAssetHull(kind: 'generator' | 'sensor' | 'baseturret', group: THREE.Group, head: THREE.Group, glowMat: THREE.Material, darkMat: THREE.Material, hullMat: THREE.Material): THREE.Mesh | null {
    if (kind === 'generator') {
      const hull = new THREE.Mesh(new THREE.BoxGeometry(4.6, 3.4, 4.6), hullMat);
      hull.position.y = 1.7;
      group.add(hull);
      const core = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 1.1, 2.6, 10), glowMat);
      core.position.y = 1.8;
      group.add(core);
      for (const sx of [-1, 1]) {for (const sz of [-1, 1]) {
        const pylon = new THREE.Mesh(new THREE.BoxGeometry(0.7, 4.4, 0.7), darkMat);
        pylon.position.set(sx * 2.1, 2.2, sz * 2.1);
        group.add(pylon);
      }}
      return null;
    }
    if (kind === 'baseturret') {
      // Base defense gun - must read at 200m atop its pillar: tapered
      // armored collar, faceted octagonal gun house, ONE long heavy
      // barrel with recoil shroud and muzzle brake, rear bustle.
      // Single centered bore - the silhouette reads artillery piece,
      // not a stapler, and the aim sweep turns on the bore line.
      const collar = new THREE.Mesh(new THREE.CylinderGeometry(1.9, 2.5, 1.2, 8), darkMat);
      collar.position.y = 0.95;
      group.add(collar);
      // Team-lit socket ring where the mount meets the plinth - reads
      // "this is powered" before the gun itself resolves.
      const collarRing = new THREE.Mesh(new THREE.TorusGeometry(2.1, 0.12, 6, 24), glowMat);
      collarRing.rotation.x = Math.PI / 2;
      collarRing.position.y = 1.55;
      group.add(collarRing);
      head.position.y = 2.4;
      // Gun house - a horizontal octagonal drum reads cast armor where
      // the old slab read shipping crate.
      const house = new THREE.Mesh(new THREE.CylinderGeometry(1.25, 1.25, 2.5, 8), hullMat);
      house.rotation.x = Math.PI / 2;
      head.add(house);
      // Sloped roof casting over the drum.
      const roof = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.4, 2.2), darkMat);
      roof.position.y = 1.15;
      head.add(roof);
      // Trunnion cheeks - the barrel visibly pivots out of armored
      // side plates instead of floating off a flat face.
      for (const sx of [-0.75, 0.75]) {
        const cheek = new THREE.Mesh(new THREE.BoxGeometry(0.5, 1.1, 1.6), darkMat);
        cheek.position.set(sx, 0.1, 1.5);
        head.add(cheek);
      }
      // The one barrel: long tapered bore, fat recoil shroud at the
      // root, ringed muzzle brake at the tip.
      const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.3, 4.6, 10), darkMat);
      barrel.rotation.x = Math.PI / 2;
      barrel.position.set(0, 0.1, 3.6);
      head.add(barrel);
      const shroud = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.48, 1.4, 10), hullMat);
      shroud.rotation.x = Math.PI / 2;
      shroud.position.set(0, 0.1, 1.9);
      head.add(shroud);
      const brake = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.3, 0.8, 10), hullMat);
      brake.rotation.x = Math.PI / 2;
      brake.position.set(0, 0.1, 5.6);
      head.add(brake);
      const brakeRing = new THREE.Mesh(new THREE.TorusGeometry(0.34, 0.08, 6, 12), darkMat);
      brakeRing.position.set(0, 0.1, 5.75);
      head.add(brakeRing);
      const optic = new THREE.Mesh(new THREE.SphereGeometry(0.34, 8, 6), glowMat);
      optic.position.set(0, 0.85, 0.9);
      head.add(optic);
      const ammo = new THREE.Mesh(new THREE.CylinderGeometry(0.8, 0.9, 1.1, 8), darkMat);
      ammo.rotation.x = Math.PI / 2;
      ammo.position.set(0, 0, -1.7);
      head.add(ammo);
      group.add(head);
      return null;
    }
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.55, 9, 8), darkMat);
    mast.position.y = 4.5;
    group.add(mast);
    const dish = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 2.2, 0.25, 12), hullMat);
    dish.rotation.z = Math.PI / 2;
    dish.position.y = 8.4;
    group.add(dish);
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.45, 8, 6), glowMat);
    tip.position.y = 9.6;
    group.add(tip);
    return dish;
  }


  private offline(): boolean { return !this.deps.lazyNetworkManager().isConnected(); }

  /** Offline damage funnel for a base asset - armor soaks, hp drains,
   *  zero marks the wreck and starts the respawn clock (killItem is for
   *  field plants; base gear hulks in place like the server's). */
  private hurtItem(it: Item, dmg: number): void {
    if (!this.offline()) {return;}
    let d = dmg;
    if (it.v.armor > 0) { const soaked = Math.min(it.v.armor, d); it.v.armor -= soaked; d -= soaked; }
    if (it.v.health <= 0) {return;}
    it.v.health -= d;
    if (it.v.health <= 0 && it.serverId !== undefined) {
      it.respawnT = BASE_RESPAWN_S;
      this.down(it.serverId);
      if (it.kind === 'generator' && it.team) {this.deps.basePower?.(it.team, false);}
    }
  }

  /** Offline tickSentry - same nearest-hostile scan, structure LOS, lead
   *  point, and a real bolt. Downed or unpowered (generator out) guns
   *  hold fire, matching the server's powered() gate. */
  private tickOfflineSentry(it: Item, dt: number): void {
    it.fireCd = (it.fireCd ?? Math.random() * BT.fireInterval!) - dt;
    if (it.fireCd > 0) {return;}
    // Dead generator ⇒ the base grid is dark: turrets of that team idle.
    if (it.team) {
      for (const g of this.remote.values()) {
        if (g.kind === 'generator' && g.team === it.team && g.downed) {it.fireCd = 0.5; return;}
      }
    }
    const pick = this.nearestFoe(it);
    if (!pick) {it.fireCd = 0.15; it.aimYaw = undefined; return;}
    const { target, bestD2 } = pick;
    it.fireCd = BT.fireInterval!;
    // Lead the runner - the bolt flies straight at the frozen aim point.
    const dist = Math.sqrt(bestD2);
    const flight = dist / BT.projSpeed!;
    _aim.set(
      target.pos.x + target.vel.x * flight,
      target.pos.y + 1 + target.vel.y * flight * 0.5,
      target.pos.z + target.vel.z * flight,
    );
    // Slew the head onto the firing solution - group yaw is 0 for map
    // spawns, so world yaw is the head yaw.
    if (it.head) {it.aimYaw = Math.atan2(_aim.x - it.pos.x, _aim.z - it.pos.z);}
    this.rockets.spawn(_aim2.copy(it.pos).setY(it.pos.y + 2.2), { pos: _aim.clone(), vel: _zero, alive: true }, 1, it.owner, it.team);
    sfx.shotAt(it.pos, WeaponType.MissileLauncher);
  }

  // Nearest living foe in turret range with structure-LOS clear -
  // muzzle (+2.4) to chest (+1.0); a pad-edge ray would falsely clip
  // its plinth. Returns the foe + its distance² for flight-time lead.
  private nearestFoe(it: Item): { target: Foe; bestD2: number } | null {
    let target: Foe | null = null;
    let bestD2 = BT.range! * BT.range!;
    for (const f of this.deps.botFoes?.(it.team ?? '') ?? []) {
      if (!f.alive) {continue;}
      const d2 = f.pos.distanceToSquared(it.pos);
      if (d2 >= bestD2) {continue;}
      if (segSolidHit(
        { x: it.pos.x, y: it.pos.y + 2.4, z: it.pos.z },
        { x: f.pos.x, y: f.pos.y + 1, z: f.pos.z },
        Projectile.solidColliders, Projectile.solidIndex ?? undefined, it.team)) {continue;}
      bestD2 = d2; target = f;
    }
    return target ? { target, bestD2 } : null;
  }

  /** deployHp broadcast - server is the vitals authority; the local
   *  beam's predicted heal gets corrected by this same write. */
  applyDeployHp(id: number, hp: number, armor: number): void {
    const it = this.byId.get(id);
    if (!it) {return;}
    // Roster reconcile reaches here ungated - a NaN hp/armor row would
    // write poison straight into replica vitals (NaN can't die, NaN armor
    // silently bypasses every soak).
    if (!Number.isFinite(hp) || !Number.isFinite(armor)) { inv('deploy-hp-finite', false, { id, hp, armor }); return; }
    // A drop means something just hit it - surface the same vitals bar a
    // weld shows (rises come from repair claims and stay silent).
    if (hp < it.v.health) {
      this.deps.showItemBar?.(it, it.team !== undefined && it.team === this.deps.world.localTeam);
    }
    it.v.health = hp; it.v.armor = armor;
  }

  /** deployDown - a base asset got shelled into a hulk. It stays in the
   *  world (weldable, respawning), just dark. Same blast read as a plant
   *  dying - a generator going down is the loudest event on the map. */
  down(id: number): void {
    const it = this.byId.get(id);
    if (!it) {return;}
    it.downed = true;
    it.setDown?.(true);
    it.v.health = 0;
    this.deps.world.explosions.push(new Explosion(
      this.deps.scene, it.pos, false, 0, this.deps.lazyTerrain(), 1.6, 0xFF_AA_55));
    sfx.explosionAt(it.pos, true);
    screenShake.blast(it.pos, 3, this.deps.lazyPlayer().pos);
  }

  up(id: number): void {
    const it = this.byId.get(id);
    if (!it) {return;}
    it.downed = false;
    it.setDown?.(false);
    if (this.offline() && it.kind === 'generator' && it.team) {this.deps.basePower?.(it.team, true);}
  }

  /** One weld tick from a remote player/bot - refreshes that welder's
   *  beam from their eye (remote positions are eye height) to the item. */
  remoteWeld(srcId: string, serverId: number): void {
    const item = this.byId.get(serverId);
    const rp = this.deps.world.remotePlayers.get(srcId);
    if (!item || item.dead || !rp) {return;}
    let w = this.weldBeams.get(srcId);
    if (!w) {
      w = {
        beam: new LightningBeam(this.deps.scene, {
          glow: 0x1F_BB_66, core: 0xDC_FF_E8, chain: 0x7D_FF_B8, hit: 0xAA_FF_CC, sparkTop: 0x66_FF_AA,
        }),
        last: 0,
        len: 0,
      };
      this.weldBeams.set(srcId, w);
    }
    // Range invariant: the server validates welds at REPAIR_RANGE (14m),
    // so a longer beam is corrupt data by construction - stale welder
    // position, wrong src mapping, replayed relay. Refusing to paint it
    // is what keeps valley-spanning zombie beams impossible; a legit
    // weld re-fires correctly on the very next tick anyway.
    if (rp.position.distanceTo(item.pos) > 20) {
      w.beam.dispose();
      this.weldBeams.delete(srcId);
      return;
    }
    w.last = performance.now();
    this._weldFrom.copy(rp.position);
    w.len = this._weldFrom.distanceTo(item.pos);
    w.beam.fire(this._weldFrom, item.pos, this.deps.lazyPlayer().pos, 3);
  }

  remove(id: number, cause?: string): void {
    this.byId.delete(id);
    const item = this.remote.get(id);
    if (!item) {return;}
    this.remote.delete(id);
    // dead=true is the healthbar system's only removal signal for
    // vitals bars (showDamage/showRepair key off the item object) -
    // without it a destroyed enemy deployable's bar hung in the air
    // until its 5s life expired.
    item.dead = true;
    // Named-cause deaths burst into hull shards (bombard read) BEFORE the
    // body vanishes - 'destroyed' (damage/detonation) and 'recycled' (cap
    // swap) both qualify; silent removals - ttl, owner cleanup, round
    // reset - carry no cause and just vanish. Mine/loiter detonations
    // ride this too: their blast is the ordnance, the shards are the
    // frame coming apart.
    if (cause !== undefined && cause !== '') {
      spawnDeployCrumble(this.deps.scene, this.deps.lazyTerrain(), this.deps.world.debrisList, item.pos, item.kind);
    }
    item.dispose();
  }

  // --- Sensor pings -------------------------------------------------------
  // A base mast relays hostiles inside its radius to the owning team.
  // The client draws an expanding contact ring at each reported body -
  // pure intel, same read as a motion-tracker blip.

  /** sensorPing - only OUR team's mast intel is drawn; enemy sweeps are
   *  broadcast openly but painting them would hand their radar to us.
   *  localTeam is the authority - getPlayers() excludes the local player,
   *  so the old roster lookup read undefined and this gate never fired:
   *  every mast's pings painted on every client. */
  sensorPing(_id: number, team: string | undefined, targets: { id: string; x: number; y: number; z: number }[]): void {
    if (team !== this.deps.world.localTeam) {return;}
    for (const t of targets) {
      const ring = new THREE.Mesh(
        PING_GEO,
        new THREE.MeshBasicMaterial({ color: 0xFF_55_44, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false }));
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(t.x, t.y + 0.15, t.z);
      this.deps.scene.add(ring);
      this.pings.push({ ring, t: PING_TTL });
    }
  }

  /** Server announced a sentry shot - paint the rocket it represents so
   *  the defender sees the incoming, not just the health loss. */
  turretShot(id: number, targetId: string): void {
    const item = this.byId.get(id);
    if (!item) {return;}
    const aim = this.aimState.get(id) ?? { targetId, until: 0, vec: new THREE.Vector3() };
    aim.targetId = targetId;
    aim.until = performance.now() + 3000;
    this.aimState.set(id, aim);
    const nm = this.deps.lazyNetworkManager();
    const t = nm.getPlayers().get(targetId);
    const tp = targetId === nm.getLocalPlayerId()
      ? this.deps.lazyPlayer().pos
      : t?.position;
    if (!tp) {return;}
    // Positions are feet - home at capsule center or the rocket slams
    // terrain at the target's toes (the damage lands regardless, so the
    // visual was reading as "sentry shoots the ground").
    const target = { pos: new THREE.Vector3(tp.x, tp.y + 1, tp.z), vel: new THREE.Vector3(), alive: true };
    if (item.kind === 'cgturret') {
      // CG mount: the wire pulse = a ~3-bolt burst - paint tracer replicas
      // fanned a hair so the spray reads, not one perfect dart.
      const muzzle = item.pos.clone().add(new THREE.Vector3(0, 1.35, 0));
      for (let i = 0; i < 3; i += 1) {
        const aimPoint = target.pos.clone().add(new THREE.Vector3(
          (Math.random() - 0.5) * 0.9, (Math.random() - 0.5) * 0.5, (Math.random() - 0.5) * 0.9));
        const p = new Projectile(this.deps.scene, muzzle,
          aimPoint.sub(muzzle).normalize(), new THREE.Vector3(), CHAINGUN_CONFIG);
        p.isRemote = true;
        p.shooterId = item.owner ?? null; // deployable fire is owner-authored - unset reads as MINE to the blast gates
        this.deps.world.projectiles.push(p);
      }
      sfx.shotAt(item.pos, WeaponType.Chaingun);
      return;
    }
    this.rockets.spawn(item.pos.clone().add(new THREE.Vector3(0, 1.4, 0)), target, 1, item.owner);
    sfx.shotAt(item.pos, WeaponType.MissileLauncher);
  }

  /** Base sentry bolt - the blast lands at the wire aim point, not on a
   *  tracked body: a still target proxy makes the rocket fly the same
   *  straight line the server flew. */
  sentryShot(id: number, owner: string, x: number, y: number, z: number): void {
    const item = this.byId.get(id);
    if (!item) {return;}
    // The wire aim point IS the firing solution - point the head along
    // the bolt's bearing. Online nothing else writes aimYaw (the scan
    // is the offline authority's), so without this a live base gun does
    // its idle sine sweep while firing at players. 3s silence drops
    // back to the patrol sweep.
    item.aimYaw = Math.atan2(x - item.pos.x, z - item.pos.z);
    item.aimUntil = performance.now() + 3000;
    const target = { pos: new THREE.Vector3(x, y, z), vel: new THREE.Vector3(), alive: true };
    this.rockets.spawn(item.pos.clone().add(new THREE.Vector3(0, 2.2, 0)), target, 1, owner);
    sfx.shotAt(item.pos, WeaponType.MissileLauncher);
  }

  /** Mortar turret fired - the wire carries the solved launch velocity;
   *  spawn a replica mortar shell on the identical arc. Damage arrives
   *  through the server's scheduled bolt, not this body. */
  mortarShot(id: number, owner: string, vx: number, vy: number, vz: number): void {
    const item = this.byId.get(id);
    if (!item) {return;}
    if (item.v instanceof DeployMortar) {item.v.aimAlong(vx, vy, vz);} // tube wears the firing solution
    const muzzle = item.v instanceof DeployMortar
      ? item.v.muzzleWorld(new THREE.Vector3())
      : item.pos.clone().add(new THREE.Vector3(0, DEPLOY_ITEMS.mortar.bodyH, 0));
    const p = new Projectile(this.deps.scene,
      muzzle,
      new THREE.Vector3(vx, vy, vz).normalize(), new THREE.Vector3(), MORTAR_CONFIG);
    p.vel.set(vx, vy, vz);
    p.isRemote = true;
    p.shooterId = owner; // the wire names the mortar's owner - the blast gates read unset as MINE
    this.deps.world.projectiles.push(p);
    sfx.shotAt(item.pos, WeaponType.Mortar);
  }

  /** Server pad discharged - paint the launch FX at the pad along the
   *  real normal dir; the victim's velocity arrives on the wire. */
  padBoing(id: number, pos: { x: number; y: number; z: number }, n: { x: number; y: number; z: number }): void {
    const v = new THREE.Vector3(pos.x, pos.y, pos.z);
    this.byId.get(id)?.boing?.();
    this.deps.lazyEffects().spawnBounce(v, _boingDir.set(n.x, n.y, n.z).normalize());
    sfx.bounce();
  }

  /** Medkit charge grabbed - empty the orb replica for its regen beat
   *  and paint the pickup burst at the dock. The heal itself is the
   *  server's wire health; this layer is the orb state + the feel. */
  medkitUse(id: number, pos: { x: number; y: number; z: number }, pid: string, left: number): void {
    this.byId.get(id)?.use?.(pid, left);
    pickupBurst(new THREE.Vector3(pos.x, pos.y + 1, pos.z), 'heal');
    if (pid === this.deps.lazyNetworkManager().getLocalPlayerId()) {powerup('heal');}
  }

  /** Inventory station channel flare - invUse/invBreak/invDone ride the
   *  same id keyspace as the replica/own-plant maps. */
  invChannel(id: number, active: boolean): void {
    const it = this.byId.get(id) ?? this.remote.get(id);
    const body = it?.v as { setChannel?: (a: boolean) => void } | undefined;
    body?.setChannel?.(active);
  }

  /** Loiter munition committed its dive - the replica flies the same
   *  launch line the server solved; the blast arrives via mineBoom and
   *  the body via deployGone. */
  loiterDive(id: number, pos: { x: number; y: number; z: number }, vel: { x: number; y: number; z: number }): void {
    this.byId.get(id)?.dive?.(pos, vel);
  }

  /** Hopper launched a hop - the replica flies the same ballistic arc the
   *  server integrates (same heightfield + gravity); hopperLand heals drift. */
  hopperHop(id: number, pos: { x: number; y: number; z: number }, vel: { x: number; y: number; z: number }): void {
    this.byId.get(id)?.hop?.(pos, vel);
    this.deps.lazyEffects().spawnJumpDust(new THREE.Vector3(pos.x, pos.y, pos.z)); // creature parity: launch kick
    sfx.enemyCue(new THREE.Vector3(pos.x, pos.y, pos.z), 'launch');
  }

  hopperLand(id: number, pos: { x: number; y: number; z: number }): void {
    this.byId.get(id)?.land?.(pos);
    this.deps.lazyEffects().spawnJumpDust(new THREE.Vector3(pos.x, pos.y, pos.z)); // creature parity: seating thump-dust
    sfx.enemyCue(new THREE.Vector3(pos.x, pos.y, pos.z), 'pounce');
  }

  /** Hopper fired - the wire carries the solved bolt velocity; spawn a
   *  replica on the identical arc. Damage arrives server-side. */
  hopperShot(id: number, owner: string, vx: number, vy: number, vz: number): void {
    const item = this.byId.get(id);
    if (!item) {return;}
    const hopperBody = item.v instanceof Hopper ? item.v : null;
    hopperBody?.aimAlong(vx, vy, vz); // the bolt bearing IS the firing solution
    const muzzle = hopperBody
      ? hopperBody.muzzle(new THREE.Vector3())
      : item.pos.clone().add(new THREE.Vector3(0, DEPLOY_ITEMS.hopper.bodyH, 0));
    const p = new Projectile(this.deps.scene,
      muzzle,
      new THREE.Vector3(vx, vy, vz).normalize(), new THREE.Vector3(), MORTAR_CONFIG);
    p.vel.set(vx, vy, vz);
    p.isRemote = true;
    p.shooterId = owner;
    this.deps.world.projectiles.push(p);
    sfx.shotAt(item.pos, WeaponType.Mortar);
  }

  /** Server tripped a mine - paint the blast at the reported position.
   *  remoteRemove also arrives (deployGone); either order resolves since
   *  the item may already be gone locally. */
  mineBoom(_id: number, pos: { x: number; y: number; z: number }): void {
    noteBlastEvent(pos);
    const v = new THREE.Vector3(pos.x, pos.y, pos.z);
    sfx.explosionAt(v, true);
    // Server-owned blast: its victim knockback arrives on the wire -
    // predict through the stamped path like a projectile so the echo
    // dedupes instead of landing raw. DEPLOY_ITEMS.mine is the envelope.
    const d = DEPLOY_ITEMS.mine;
    this.deps.lazyCombat?.()?.predictLocalShove?.(v, d.blastRadius ?? 6, d.knockback ?? 12, 'push');
    // Same predicted shove the projectile path pays prey sims - the
    // authority knocks balls/nuggets on the blast tick, so without this
    // they flew ballistic until the next segment re-anchored them.
    this.deps.lazyCombat?.()?.applyForceToPrey?.(v, d.blastRadius ?? 6, d.knockback ?? 12, 'push');
  }

  /** Resolve server-named victims to live positions BEFORE any item
   *  ticks. Own adopted plants tick in the host loop a frame earlier -
   *  invisible in a rate-limited slew. 3s silence drops the override
   *  back to the cosmetic scan (turret cadence is 1.25s, cg 0.6s). */
  private resolveAimOverrides(): void {
    const nowMs = performance.now();
    const nm = this.deps.lazyNetworkManager();
    const localId = nm.getLocalPlayerId();
    for (const [id, a] of this.aimState) {
      const item = this.byId.get(id);
      const body = item?.v as { aimOverride?: THREE.Vector3 | null } | undefined;
      if (!item || !body || item.dead) { this.aimState.delete(id); continue; }
      const rp = a.targetId === localId ? undefined : nm.getPlayers().get(a.targetId);
      const tp = a.targetId === localId ? this.deps.lazyPlayer().pos : rp?.position;
      if (tp && !(rp?.isDead ?? false) && nowMs <= a.until) {
        a.vec.set(tp.x, tp.y + 1, tp.z); // feet -> capsule center, same as the shot visual
        body.aimOverride = a.vec;
        continue;
      }
      body.aimOverride = null;
      if (nowMs > a.until) {this.aimState.delete(id);}
    }
  }

  update(dt: number): void {
    this.resolveAimOverrides();
    for (const i of this.remote.values()) {
      // Motion envelope is team-private intel: enemy sensors paint the
      // mast only - their coverage ring would hand us their detection
      // radius. Re-evaluated live (not once at spawn) so a team hop or a
      // late localTeam retracts a painted ring instead of freezing it.
      if (i.kind === 'motion') {
        (i.v as unknown as DeployMotion).showRange = i.team !== undefined && i.team === this.deps.world.localTeam;
      }
      // Same isolation as the local item loop - one throwing replica
      // must not freeze the rest of the chain.
      try { i.update(dt); }
      catch (error) {
        if (!i.errLogged) { i.errLogged = true; this.deps.logger.error(`remote deployable ${i.kind} update threw`, error); }
      }
      // Offline base-asset clock - the server's respawn fuse mirrored:
      // a hulk stands back up after BASE_RESPAWN_S (weld revival is a
      // repair-beam path, not needed solo).
      if (i.respawnT !== undefined && i.respawnT > 0) {
        i.respawnT -= dt;
        if (i.respawnT <= 0 && i.serverId !== undefined) {
          i.respawnT = 0;
          this.up(i.serverId);
          i.v.health = i.v.maxHealth;
        }
        continue;
      }
      if (i.kind === 'baseturret' && !i.downed && this.offline()) {this.tickOfflineSentry(i, dt);}
    }
    for (let i = this.pings.length - 1; i >= 0; i -= 1) {
      const p = this.pings[i]!;
      p.t -= dt;
      const k = 1 - p.t / PING_TTL;
      p.ring.scale.setScalar(1 + k * 6);
      (p.ring.material as THREE.MeshBasicMaterial).opacity = 0.85 * (1 - k);
      // Geometry is the shared PING_GEO (never disposed); the material is
      // per-ring for the fade and must die with it - scene-remove without
      // the dispose was the sensorPing x114 leakWatch conviction.
      if (p.t <= 0) {
        this.deps.scene.remove(p.ring);
        (p.ring.material as THREE.Material).dispose();
        this.pings.splice(i, 1);
      }
    }
    this.tickWeldBeams(dt);
  }

  /** Weld beam frame lane: animate, expire 250ms past the last relay.
   *  deployHp cadence is ~100ms, so a real weld never gaps long enough
   *  to flicker while a stopped one clears fast. */
  private tickWeldBeams(dt: number): void {
    const nowMs = performance.now();
    for (const [id, w] of this.weldBeams) {
      // Per-beam isolation: one throwing beam.update must not kill the
      // cull loop itself - an unisolated throw here means NO beam ever
      // expires, whatever its age (the 2026-12-14 accumulation shape).
      try { w.beam.update(dt); }
      catch (error) {
        if (!(w as { errLogged?: boolean }).errLogged) {
          (w as { errLogged?: boolean }).errLogged = true;
          this.deps.logger.error('weld beam update threw', error);
        }
      }
      if (nowMs - w.last > 250) { w.beam.dispose(); this.weldBeams.delete(id); }
    }
  }

  /** Weld-beam census for the diagnostics dump - a beam stuck in the air
   *  is either re-fired forever (lastMs small - the welder never stops)
   *  or cleanup-broken (lastMs huge) - the dump convicts which. */
  weldCensus(): string {
    const now = performance.now();
    return [...this.weldBeams.entries()].map(([id, w]) => {
      const vis = w.beam.visible ? 'vis' : 'hid';
      return `${id.slice(-6)} ${vis} lastMs=${Math.round(now - w.last)} len=${Math.round(w.len)}`;
    }).join(' ');
  }

  dispose(): void {
    for (const p of this.pings) {this.deps.scene.remove(p.ring);}
    this.pings.length = 0;
    for (const i of this.remote.values()) {i.dispose();}
    this.remote.clear();
    for (const w of this.weldBeams.values()) {w.beam.dispose();}
    this.weldBeams.clear();
  }
}
