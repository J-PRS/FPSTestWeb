// objectFuzz - deploy-lane membership convergence under seeded chaos.
//
// The wireFuzz conformance harness covers the player lane; the object
// lanes had no equivalent until the 2026-12-18 production dump showed
// deploy replicas stranding forever when a deployGone edge died in a
// reconnect blackout. This fuzz drives random plant/destroy churn on
// the real room while replicas ride a lossy reordering capture of the
// broadcast stream; resync ops deliver the membership-complete
// deployRoster replay exactly as the snapshot heal does. The invariant
// is the spec property: after any resync, and always at the end,
// replica membership == room truth. Loss without resync may diverge -
// that is the desync the statehash exists to detect; the roster heal
// is what must close it.
import { describe, it, expect } from 'bun:test';
import { mkRoom, step, lcg } from './harness.ts';
import type { ServerMessage } from '../../src/types.ts';

const KINDS = ['mine', 'turret', 'sensor'] as const;

describe('object-lane convergence fuzz', () => {
  it('replica membership converges to room truth after resync under loss + reorder', () => {
    const SEEDS = [3, 17, 42, 91];
    for (const seed of SEEDS) {
      const rng = lcg(seed);
      const room = mkRoom({ bots: 0 }, 'dm', seed);
      const deploySim = room.sims.find((s) => s.name === 'deploy');
      expect(deploySim?.worldState, `seed=${seed}: dm registers the deploy sim`).toBeDefined();

      // Two planters pinned apart so per-player caps and blast edges
      // both fire in the churn.
      const owners: string[] = [];
      for (const tag of ['a', 'b']) {
        const id = `ofz_${seed}_${tag}`;
        room.players.addPlayer(id);
        const p = room.players.getPlayer(id)!;
        p.hasReceivedPosition = true;
        p.position = { x: tag === 'a' ? -10 : 10, y: 31, z: 0 };
        owners.push(id);
      }

      // Replicas: client-shaped membership views riding the union stream.
      const reps = [0, 1].map((i) => ({ id: `orep_${i}`, member: new Map<number, { owner: string; kind: string }>(), queue: [] as ServerMessage[] }));
      const prevB = room.broadcast.bind(room);
      room.broadcast = (m: ServerMessage, ex?: string) => {
        if (m.type === 'deploySpawn' || m.type === 'deployGone') {
          for (const r of reps) {r.queue.push(structuredClone(m));}
        }
        prevB(m, ex);
      };

      const deliver = (rep: (typeof reps)[number], m: ServerMessage): void => {
        if (m.type === 'deploySpawn') {
          const s = m as { id: number; owner: string; kind: string };
          rep.member.set(s.id, { owner: s.owner, kind: s.kind });
        } else if (m.type === 'deployGone') {
          rep.member.delete((m as { id: number }).id);
        } else if (m.type === 'deployRoster') {
          // The client reconcile semantics: membership IS the roster.
          rep.member.clear();
          for (const row of (m as { rows: { id: number; owner: string; kind: string }[] }).rows) {
            rep.member.set(row.id, { owner: row.owner, kind: row.kind });
          }
        }
      };
      const resync = (rep: (typeof reps)[number]): void => {
        for (const f of deploySim!.worldState!()) {deliver(rep, f as ServerMessage);}
      };
      const truth = (): Set<number> => new Set(room.deployables.snapshot().map((r) => r.id));
      const membershipOf = (rep: (typeof reps)[number]): string =>
        [...rep.member.keys()].toSorted((x, y) => x - y).join(',');
      const truthStr = (): string => [...truth()].toSorted((x, y) => x - y).join(',');

      const violations: string[] = [];
      const OPS = 120;
      let resyncs = 0;
      let planted = 0;
      let destroyed = 0;
      for (let op = 0; op < OPS; op++) {
        const roll = rng();
        if (roll < 0.3) {
          // Plant through the real claim path - caps, TTL and blast
          // gates all stay live, so the churn models production edges.
          const owner = owners[Math.floor(rng() * owners.length)]!;
          const p = room.players.getPlayer(owner)!;
          // Belt economy isn't the property under test - keep the pool
          // wet like a player hoovering nuggets would.
          p.beltCharges = 99;
          const before = room.deployables.snapshot().length;
          room.deployables.handleDeploy(owner, KINDS[Math.floor(rng() * KINDS.length)]!, {
            x: p.position.x + (rng() - 0.5) * 4, y: p.position.y, z: p.position.z + (rng() - 0.5) * 4,
          });
          if (room.deployables.snapshot().length > before) {planted++;}
        } else if (roll < 0.45) {
          // Destroy a live one - the gone edge a blackout would eat.
          const live = room.deployables.snapshot();
          if (live.length > 0) {room.deployables.remove(live[Math.floor(rng() * live.length)]!.id, 'destroyed'); destroyed++;}
        } else if (roll < 0.6) {
          // Loss burst: drop 1-3 queued messages on a random replica -
          // the stranded-replica repro. Gone edges are the payload that
          // matters; which ones land is the seed's business.
          const rep = reps[Math.floor(rng() * reps.length)]!;
          for (let k = 0; k <= Math.floor(rng() * 3) && rep.queue.length > 0; k++) {rep.queue.splice(Math.floor(rng() * rep.queue.length), 1);}
        } else if (roll < 0.7) {
          // Reorder: reverse a replica's queue.
          const rep = reps[Math.floor(rng() * reps.length)]!;
          rep.queue.reverse();
        } else if (roll < 0.82) {
          // Resync: the snapshot heal path. Membership must equal truth
          // the moment the roster lands - anything less is a reap hole.
          const rep = reps[Math.floor(rng() * reps.length)]!;
          rep.queue.length = 0; // a resync supersedes the edge backlog
          resync(rep);
          resyncs++;
          if (membershipOf(rep) !== truthStr()) {
            violations.push(`seed=${seed} op=${op} ${rep.id}: post-resync membership [${membershipOf(rep)}] != truth [${truthStr()}]`);
          }
        }
        step(room, 1);
        // Most ops drain most of the queue - edges mostly arrive.
        for (const rep of reps) {
          while (rep.queue.length > 0 && rng() < 0.85) {deliver(rep, rep.queue.shift()!);}
        }
      }

      // Clean window: flush everything, then the final resync every
      // reconnect ends with. Membership must be exact for BOTH replicas.
      for (const rep of reps) {
        while (rep.queue.length > 0) {deliver(rep, rep.queue.shift()!);}
        resync(rep);
        resyncs++;
      }
      for (const rep of reps) {
        expect(membershipOf(rep), `seed=${seed} ${rep.id}: final membership != room truth [${truthStr()}]`).toBe(truthStr());
      }

      // Non-vacuous: the run must have exercised real churn, and the
      // resync invariant must have fired mid-run, not just at the end.
      expect(resyncs).toBeGreaterThan(4);
      expect(planted, `seed=${seed}: vacuous run - no plant ever landed`).toBeGreaterThanOrEqual(5);
      expect(destroyed, `seed=${seed}: vacuous run - no destroy ever fired`).toBeGreaterThanOrEqual(2);
      expect(violations).toEqual([]);
    }
  });
});
