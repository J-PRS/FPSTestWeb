import { describe, it, expect } from 'bun:test';
import { mkRoom, step, freeze, twoPlayers, watch } from './harness.ts';
import { WeaponType } from '../../../shared/weapons.ts';
import { MoveSim } from '../../../shared/movement.ts';
import { CLASS_STATS } from '../../../shared/botClasses.ts';
import type { ServerMessage } from '../../../shared/protocol.ts';

const flat = {
  getHeight: () => 0,
  getNormal: (_x: number, _z: number, out: { x: number; y: number; z: number }) => {
    out.x = 0; out.y = 1; out.z = 0; return out;
  },
};
const mkWalker = (): MoveSim => {
  const st = CLASS_STATS.medium;
  const s = new MoveSim(flat as never, {
    pos: { x: 0, y: st.eyeHeight, z: 0 }, vel: { x: 0, y: 0, z: 0 },
    yaw: 0, pitch: 0, onGround: true,
  } as never);
  s.speedScale = st.speedScale;
  s.mass = st.mass;
  s.eyeHeight = st.eyeHeight;
  s.bodyRadius = st.radius;
  return s;
};
const run = (s: MoveSim, seconds: number): void => {
  for (let i = 0; i < seconds * 60; i += 1) { s.update(1 / 60); }
};

const chainEdges = (msgs: ServerMessage[], pid: string): { anchor: { x: number; y: number; z: number } | null; len?: number }[] =>
  msgs.filter((m) => m.type === 'chain' && (m as { playerId?: string }).playerId === pid)
    .map((m) => m as unknown as { anchor: { x: number; y: number; z: number } | null; len?: number });

describe('scenario: swinging chain', () => {
  // Terrain contact anchors the rope: the dart retires quietly (no
  // damage, no knockback - the constraint IS the payload) and the
  // 'chain' edge carries anchor+paid-out length to every client.
  it('a ground connect anchors a rope on the owner', () => {
    const room = mkRoom({ bots: 2 }, 'dm');
    const [shooter] = twoPlayers(room);
    freeze(room, shooter.id, { x: 0, y: 33.5, z: 0 });
    const w = watch(room);

    room.projectiles.spawn(shooter.id, WeaponType.Chain,
      { x: 0, y: 33.4, z: 0 }, { x: 0.6, y: -0.8, z: 0 }, { x: 0, y: 0, z: 0 });
    step(room, 40);

    const edges = chainEdges(w.msgs, shooter.id);
    expect(edges.length).toBe(1);
    expect(edges[0]!.anchor).not.toBeNull();
    expect(edges[0]!.anchor!.y).toBeLessThan(33); // it hit something below the throw line
    expect(edges[0]!.len!).toBeGreaterThan(0.5);
    // Not a yank: no impulse rides the attach.
    expect(w.msgs.filter((m) => m.type === 'knockback')).toHaveLength(0);
  });

  // A body connect is a snapped line - the chain is mobility-only, the
  // Hook already owns victim yanks. No attach edge may leave the floor.
  it('a body connect never anchors', () => {
    const room = mkRoom({ bots: 2 }, 'dm');
    const [shooter, victim] = twoPlayers(room);
    freeze(room, shooter.id, { x: -20, y: 33.5, z: 0 });
    freeze(room, victim.id, { x: 0, y: 33.5, z: 0 });
    const w = watch(room);

    room.projectiles.spawn(shooter.id, WeaponType.Chain,
      { x: -20, y: 33.4, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
    step(room, 40);

    expect(chainEdges(w.msgs, shooter.id)).toHaveLength(0);
  });

  // The constraint itself: a body parked past the paid-out length is
  // hauled toward the anchor - the taut spring is the whole point.
  it('a taut rope pulls the body toward the anchor', () => {
    const room = mkRoom({ bots: 2 }, 'dm');
    const [shooter] = twoPlayers(room);
    freeze(room, shooter.id, { x: 20, y: 40, z: 0 });
    room.moveSim.setRope(shooter.id, { x: 0, y: 40, z: 0, len: 10 });

    const before = { ...room.moveSim.simPos(shooter.id)! }; // simPos is a live ref - snapshot
    step(room, 10); // ~0.5s - still airborne, ground friction can't eat the pull
    const after = room.moveSim.simPos(shooter.id)!;

    expect(after.x).toBeLessThan(before.x - 2);
  });

  // Airborne jump is the hop-off: the sim releases the constraint and
  // the release edge reaches every client on the same tick.
  it('an airborne jump hops off and broadcasts the release', () => {
    const room = mkRoom({ bots: 2 }, 'dm');
    const [shooter] = twoPlayers(room);
    freeze(room, shooter.id, { x: 0, y: 45, z: 0 });
    const w = watch(room);
    room.moveSim.setRope(shooter.id, { x: 0, y: 60, z: 0, len: 20 });

    step(room, 5); // falling - airborne by the time the edge lands
    room.moveSim.setInput(shooter.id, { jumpPressed: true, jumpHeld: true });
    step(room, 5);

    const edges = chainEdges(w.msgs, shooter.id);
    expect(edges.some((e) => e.anchor === null)).toBe(true);
  });

  // Death drops the rope with the body - the corpse must not swing.
  it('death releases the rope', () => {
    const room = mkRoom({ bots: 2 }, 'dm');
    const [shooter] = twoPlayers(room);
    freeze(room, shooter.id, { x: 0, y: 40, z: 0 });
    const w = watch(room);
    room.moveSim.setRope(shooter.id, { x: 0, y: 60, z: 0, len: 20 });
    step(room, 2);

    room.players.applyDamage(shooter.id, 9999);
    step(room, 3);

    const edges = chainEdges(w.msgs, shooter.id);
    expect(edges.some((e) => e.anchor === null)).toBe(true);
  });
});

describe('scenario: chain walk-pay bungee', () => {
  // Anchored gait (grounded, no ski/jet) walking away past natural
  // length pays the chain out instead of being stopped at len - the
  // stretch stores as ropePay and the run stays slack.
  it('walking away pays the chain out past natural length', () => {
    const s = mkWalker();
    s.rope = { x: 0, y: s.state.pos.y, z: -2, len: 3 };
    s.setInput({ forward: 1 });
    run(s, 4);

    // Natural length caps the body ~4m out; paid-out chain lets it
    // walk tens of metres and still be attached.
    expect(s.state.pos.z).toBeGreaterThan(12);
    expect(s.rope).toBeDefined();
    expect(s.ropeReleased).toBe(false);
  });

  // Any non-walk gait bleeds the payout at chainContractRate; once the
  // effective length (len + pay) shrinks under the body, ropePull
  // hauls it back toward natural length.
  it('skiing contracts the payout and hauls the body home', () => {
    const s = mkWalker();
    s.rope = { x: 0, y: s.state.pos.y, z: -2, len: 3 };
    s.setInput({ forward: 1 });
    run(s, 3);
    const peak = s.state.pos.z;
    expect(peak).toBeGreaterThan(8);

    s.setInput({ forward: 1, skiHeld: true });
    run(s, 2);
    expect(s.state.pos.z).toBeLessThan(peak - 4);
  });

  // A loaded chain spends its charge on the jump instead of hopping
  // off - the bungee contracts first, the hop fires once pay hits 0.
  it('a loaded chain contracts on jump before it lets go', () => {
    const s = mkWalker();
    s.rope = { x: 0, y: s.state.pos.y, z: -2, len: 3 };
    s.setInput({ forward: 1 });
    run(s, 2);
    expect(s.rope).toBeDefined();

    s.setInput({ jumpPressed: true, jumpHeld: true });
    for (let i = 0; i < 6; i += 1) { s.update(1 / 60); }
    expect(s.rope).toBeDefined(); // charge still spending, not detached

    run(s, 2);
    expect(s.rope).toBeUndefined(); // charge spent -> hop fired
    // (ropeReleased is a per-tick transient - already reset by now.)
  });
});
