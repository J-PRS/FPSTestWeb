// Deployable wire handlers - server-owned turrets/mines/stations/drones.
// The server tracks existence and (for sentries) drives combat; clients
// render dumb visuals keyed by the server id so deployGone can remove them.

import * as THREE from 'three';
import type { NetCtx } from './ctx.js';
import { noteDeploy } from '../../core/deployLog.js';
import { padPredict } from '../deployAdopt.js';
import { reconcileReplicas } from '../replicas.js';
import type { DeployKind } from '../../../../shared/deployables.js';
import type { ArmorClass } from '../../../../shared/botClasses.js';

const _padDv = new THREE.Vector3();

export function wireDeployables(ctx: NetCtx): void {
  const { deps, networkManager } = ctx;
  const mgr = () => deps.entities().deployables;
  const localId = (): string => deps.lazyNetworkManager().getLocalPlayerId();

  networkManager.onDeployAck = (eid): void => {
    if (mgr().ackLocal(eid)) {noteDeploy(`claim ACK eid=${eid} - verdict owns the plant`);}
  };
  networkManager.onDeployRefuse = (): void => mgr().refuseLocal();
  networkManager.onDeploySpawn = (id, owner, kind, pos, team): void => {
    deps.lazyDemoManager?.()?.recordDeploySpawned(id, kind, pos);
    // Own plant: the pod path already rendered it - ackLocal stamps the
    // serverId. When no live pod exists (a dead-lane intent replayed
    // post-reclaim, or a claim sent without the pod path) fall back to
    // a remote replica or the item is a ghost the server thinks we see.
    if (owner === localId() && mgr().ackLocal(id)) {
      // ackLocal only stamps the wire id; the §4.7 hash also compares the
      // server's owner/team fields. Copy the echo truth onto the already-
      // rendered local item or every own plant is a permanent false desync.
      const owned = mgr().netEntries().find(([wireId]) => wireId === id)?.[1];
      if (owned) { owned.owner = owner; owned.team = team; }
      noteDeploy(`${kind} ACKED serverId=${id} - server owns the plant`);
      return;
    }
    if (owner === localId()) {noteDeploy(`${kind} spawn echo id=${id} but NO LOCAL ITEM to ack - replica fallback`);}
    mgr().remoteSpawn(id, { owner, kind, pos, team });
    // The pod lands at release - swing the owner's model so the deploy
    // reads as a throw, not a teleporting object.
    deps.world.remotePlayers.get(owner)?.playThrow();
  };
  // Roster replay (resync/snapshot heal): membership-complete truth -
  // reconcile reaps the stranded replicas a missed deployGone left
  // behind, which the old additive deploySpawn replay never could.
  networkManager.onDeployRoster = (rows): void => {reconcileDeployables(ctx, rows);};
  networkManager.onDeployGone = (id, cause): void => {
    mgr().remoteRemove(id, cause);
    deps.lazyDemoManager?.()?.recordDeployGone(id);
  };
  networkManager.onDeployDown = (id): void => {
    mgr().remoteDown(id);
    deps.lazyDemoManager?.()?.recordDeployHp(id, 0);
  };
  networkManager.onDeployUp = (id): void => {
    mgr().remoteUp(id);
    deps.lazyDemoManager?.()?.recordDeployHp(id, 1);
  };
  networkManager.onSensorPing = (id, team, targets): void => mgr().sensorPing(id, team, targets);
  networkManager.onTurretShot = (id, _owner, targetId): void => {
    mgr().remoteTurretShot(id, targetId);
    const target = targetId === localId() ? deps.lazyPlayer().pos
      : deps.world.remotePlayers.get(targetId)?.position;
    if (target) {deps.lazyDemoManager?.()?.recordDeployShot(id, target);}
  };
  networkManager.onSentryShot = (id, owner, x, y, z): void => {
    if (!Number.isFinite(x + y + z)) {deps.logger.warn(`sentryShot #${id} dropped: non-finite target`); return;}
    mgr().remoteSentryShot(id, owner, x, y, z);
    deps.lazyDemoManager?.()?.recordDeployShot(id, { x, y, z });
  };
  networkManager.onMortarShot = (id, owner, vx, vy, vz): void => {
    if (!Number.isFinite(vx + vy + vz)) {deps.logger.warn(`mortarShot #${id} dropped: non-finite velocity`); return;}
    mgr().remoteMortarShot(id, owner, vx, vy, vz);
    const at = mgr().remoteReplicas().get(id)?.pos;
    if (at) {deps.lazyDemoManager?.()?.recordDeployShot(id, at);}
  };
  networkManager.onMineBoom = (id, pos): void => {
    if (!Number.isFinite(pos.x + pos.y + pos.z)) {deps.logger.warn(`mineBoom #${id} dropped: non-finite position`); return;}
    mgr().remoteMineBoom(id, pos);
    deps.lazyDemoManager?.()?.recordDeployBoom(id, pos);
  };
  networkManager.onPadBoing = (id, pos, n, pid, dv): void => {
    if (!Number.isFinite(pos.x + pos.y + pos.z + n.x + n.y + n.z)) {deps.logger.warn(`padBoing #${id} dropped: non-finite payload`); return;}
    mgr().padBoing(id, pos, n);
    // The launch itself: server impulses are journal-blind and the client
    // is move-authoritative, so the victim self-applies the wire-carried
    // dv here - same contract as blast knockback riding hit edges.
    // Without this the pad never launched a connected human at all.
    if (pid === localId() && dv && Number.isFinite(dv.x + dv.y + dv.z)
      && performance.now() - padPredict.at > 600) { // already flying off the local scan's prediction - this edge is its confirmation
      deps.lazyPlayer().movement.impulse(_padDv.set(dv.x, dv.y, dv.z));
    }
  };
  networkManager.onMedkitUse = (id, pos, pid, left): void => {
    if (!Number.isFinite(pos.x + pos.y + pos.z + left)) {deps.logger.warn(`medkitUse #${id} dropped: non-finite payload`); return;}
    mgr().medkitUse(id, pos, pid, left);
  };
  networkManager.onInvUse = (id, pid, pos, durS): void => {
    if (!Number.isFinite(pos.x + pos.y + pos.z + durS)) {deps.logger.warn(`invUse #${id} dropped: non-finite payload`); return;}
    mgr().invChannel(id, true);
    if (pid === localId()) {deps.lazyPlayer().stationFreeze(pos, durS);}
  };
  networkManager.onInvBreak = (id, pid): void => {
    mgr().invChannel(id, false);
    if (pid === localId()) {deps.lazyPlayer().stationRelease();}
  };
  networkManager.onInvDone = (id, pid, cls): void => {
    mgr().invChannel(id, false);
    if (pid === localId()) {deps.lazyPlayer().applyStationRefit(cls as ArmorClass);}
  };
  networkManager.onLoiterDive = (id, pos, vel): void => {
    if (!Number.isFinite(pos.x + pos.y + pos.z + vel.x + vel.y + vel.z)) {deps.logger.warn(`loiterDive #${id} dropped: non-finite payload`); return;}
    mgr().loiterDive(id, pos, vel);
  };
  networkManager.onHopperHop = (id, pos, vel): void => {
    if (!Number.isFinite(pos.x + pos.y + pos.z + vel.x + vel.y + vel.z)) {deps.logger.warn(`hopperHop #${id} dropped: non-finite payload`); return;}
    mgr().hopperHop(id, pos, vel);
    deps.lazyDemoManager?.()?.recordDeployMove(id, pos, vel);
  };
  networkManager.onHopperLand = (id, pos): void => {
    if (!Number.isFinite(pos.x + pos.y + pos.z)) {deps.logger.warn(`hopperLand #${id} dropped: non-finite position`); return;}
    mgr().hopperLand(id, pos);
    deps.lazyDemoManager?.()?.recordDeployMove(id, pos, { x: 0, y: 0, z: 0 });
  };
  networkManager.onHopperShot = (id, owner, vx, vy, vz): void => {
    if (!Number.isFinite(vx + vy + vz)) {deps.logger.warn(`hopperShot #${id} dropped: non-finite velocity`); return;}
    mgr().hopperShot(id, owner, vx, vy, vz);
    const at = mgr().remoteReplicas().get(id)?.pos;
    if (at) {deps.lazyDemoManager?.()?.recordDeployShot(id, at);}
  };
  networkManager.onDeployHp = (id, hp, armor, src): void => {
    if (!Number.isFinite(hp + (armor ?? 0))) {return;}
    mgr().applyDeployHp(id, hp, armor);
    deps.lazyDemoManager?.()?.recordDeployHp(id, hp);
    // A heal tick names its welder - draw the beam. The local player's
    // own weld is already rendered first-person by the repair tool.
    if (src && src !== localId()) {mgr().remoteWeld(src, id);}
  };
}

/** Join-time roster - same reconcile the pickups get: spawn what the
 *  snapshot lists, drop what it doesn't (deployGone missed while down). */
export function reconcileDeployables(ctx: NetCtx, roster: { id: number; owner: string; kind: DeployKind; pos: { x: number; y: number; z: number }; hp?: number; armor?: number; team?: string }[] | undefined): void {
  const mgr = ctx.deps.entities().deployables;
  const localId = ctx.deps.lazyNetworkManager().getLocalPlayerId();
  // Deploy ids are per-room counters - a stale replica from the previous
  // room can sit on a reused id. reconcileReplicas only ensures absent
  // ids, so evict kind/owner mismatches before it runs or they ghost
  // the roster forever (the deploy-hash desync loop).
  for (const d of roster ?? []) {
    const e = mgr.remoteReplicas().get(d.id);
    if (e && (e.kind !== d.kind || e.owner !== d.owner)) {mgr.remoteRemove(d.id);}
  }
  const live = reconcileReplicas(mgr.remoteReplicas(), roster ?? [], {
    rowId: (d): number => d.id,
    ensure: (d) => {
      // Deployables that predate the record window get adopted here - same
      // trick the creature roster lane uses.
      ctx.deps.lazyDemoManager?.()?.recordDeploySpawned(d.id, d.kind, d.pos);
      // Our own plants already exist as local items keyed by serverId - 
      // the roster only carries their hp, not a second visual. When the
      // local plant is MISSING (replayed intent never had a pod) the
      // roster's copy must spawn a replica or the item is invisible.
      if (d.owner === localId) {
        if (!mgr.remoteReplicas().has(d.id)) {mgr.remoteSpawn(d.id, { owner: d.owner, kind: d.kind, pos: d.pos, hp: d.hp, armor: d.armor, team: d.team });}
        if (d.hp !== undefined) {mgr.applyDeployHp(d.id, d.hp, d.armor ?? 0);}
        return undefined;
      }
      mgr.remoteSpawn(d.id, { owner: d.owner, kind: d.kind, pos: d.pos, hp: d.hp, armor: d.armor, team: d.team });
      return mgr.remoteReplicas().get(d.id);
    },
    reap: (_e, id): void => {
      mgr.remoteRemove(id);
      ctx.deps.lazyDemoManager?.()?.recordDeployGone(id);
    },
  });
  // The own lane needs the same cull - remotes don't cover it.
  mgr.cullOwn(live);
}
