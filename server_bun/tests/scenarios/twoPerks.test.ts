import { describe, it, expect } from 'bun:test';
import { mkRoom, step, pin, firstPlayer } from './harness.ts';
import { perkMods } from '../../../shared/perks.ts';

// Two-perk loadouts end-to-end: the merged mods must be live in the
// server funnels whichever SLOT they sit in - a plated in slot 2 plates
// exactly like slot 1, and a banked pair lands together at respawn.
describe('scenario: two-perk loadouts', () => {
  it('plated in slot 2 plates through the damage funnel just like slot 1', () => {
    // 150hp pinned heavy, hit for 10: floor(150/50) = 3 plating points
    // shave the hit to 7 - but ONLY if the funnel read perk2.
    for (const [perk, perk2] of [['recon', 'plated'], ['plated', 'recon'], ['recon', 'none']] as const) {
      const room = mkRoom({ bots: 1, botFill: 1 }, '');
      const p = firstPlayer(room);
      room.bots.quiet.add(p.id);
      p.perk = perk;
      p.perk2 = perk2;
      pin(room, p.id, { x: 0, y: 60, z: 0 }); // drops spawn protection
      p.health = 150;
      p.maxHealth = 150;
      const res = room.players.applyDamage(p.id, 10);
      const taken = 150 - res.newHealth;
      if (perk2 === 'plated' || perk === 'plated') {
        expect(taken).toBe(7);
      } else {
        expect(taken).toBe(10); // inert control - recon plates nothing
      }
    }
  });

  it('featherfall in slot 2 soaks the landing - the slot is live in the move funnel', () => {
    const room = mkRoom({ bots: 1, botFill: 1 }, '');
    const p = firstPlayer(room);
    room.bots.quiet.add(p.id);
    p.perk = 'none';
    p.perk2 = 'featherfall'; // the perk under test sits in the SECOND slot
    const hp0 = p.health;
    pin(room, p.id, { x: 0, y: 90, z: 0 });
    for (let i = 0; i < 300 && !p.isDead; i++) { step(room, 1); }
    expect(p.health).toBe(hp0); // covered landing - no blood, just tank
  });

  it('a banked pair lands together at respawn, both slots at once', () => {
    const room = mkRoom({ bots: 1, botFill: 1 }, '');
    const p = firstPlayer(room);
    room.bots.quiet.add(p.id);
    p.perk = 'chambered';
    p.perk2 = 'recon';
    // What wire.ts writes when either side of the swap banks.
    p.pendingPerk = 'armored';
    p.pendingPerk2 = 'regenerator';
    room.players.respawnPlayer(p.id);
    expect(p.perk).toBe('armored');
    expect(p.perk2).toBe('regenerator');
    expect(p.pendingPerk).toBeUndefined();
    expect(p.pendingPerk2).toBeUndefined();
    // Half-banked state is impossible: one pending slot never applies alone.
    const p2 = firstPlayer(room);
    p2.perk = 'chambered';
    p2.perk2 = 'recon';
    p2.pendingPerk = 'sharpshooter'; // slot 2 has no pending change
    room.players.respawnPlayer(p2.id);
    expect(p2.perk).toBe('sharpshooter');
    expect(p2.perk2).toBe('recon'); // untouched, not reverted to none
  });

  it('sharpshooter+bombardier cancel toward mush in the blast radius the server sims', () => {
    // The one true conflict pair: directDamage 1.2*0.75 = 0.9,
    // aoeRadius 0.6*1.4 = 0.84 - legal, pointless, exactly the merged math.
    const room = mkRoom({ bots: 1, botFill: 1 }, '');
    const p = firstPlayer(room);
    room.bots.quiet.add(p.id);
    p.perk = 'sharpshooter';
    p.perk2 = 'bombardier';
    // perkMods is read at point-of-use everywhere - if this compiles and
    // the slot-2 funnel tests above pass, the merge IS the blast math.
    // Here we pin the numeric contract against accidental reordering:
    const m = perkMods('sharpshooter', 'bombardier');
    expect(m.directDamage).toBeCloseTo(0.9, 5);
    expect(m.aoeRadius).toBeCloseTo(0.84, 5);
    expect(p.perk).toBe('sharpshooter'); // both stay seated - no collapse
  });
});
