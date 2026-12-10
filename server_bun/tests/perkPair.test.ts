/* Two-perk wire semantics: perkUpdate carries both slots, validation
 * gates perk2 through isPerkId, duplicates collapse, the perkSlots room
 * cap clamps, and the pair banks/applies as one (banked if ANY of the
 * four involved ids touches survivability/economy mods). */
import { describe, it, expect } from 'bun:test';
import { WIRE, validateMessage } from '../src/wire.ts';

function mkPlayer(perk = 'none', perk2 = 'none'): { perk: string; perk2: string; pendingPerk?: string; pendingPerk2?: string } {
  return { perk, perk2 };
}

function mkHost(p: ReturnType<typeof mkPlayer>, perkSlots?: number): never {
  return {
    playerManager: { getPlayer: (): unknown => p },
    roomInfo: { mods: (): Record<string, unknown> => (perkSlots === undefined ? {} : { perkSlots }) },
  } as never;
}

function handle(p: ReturnType<typeof mkPlayer>, msg: { perk: string; perk2?: string }, perkSlots?: number): void {
  const h = mkHost(p, perkSlots);
  (WIRE.perkUpdate!.handle as (hh: never, id: string, m: never) => void)(h, 'p1', msg as never);
}

describe('perkUpdate validation', (): void => {
  it('perk2 survives validation when valid, rejects when unknown', (): void => {
    const ok = validateMessage({ type: 'perkUpdate', perk: 'armored', perk2: 'airtank' });
    expect(ok.success).toBe(true);
    if (ok.success) {expect((ok.data as { perk2?: string }).perk2).toBe('airtank');}
    const bad = validateMessage({ type: 'perkUpdate', perk: 'armored', perk2: 'godmode' });
    expect(bad.success).toBe(false);
    // Slot 1 still validates the old way.
    expect(validateMessage({ type: 'perkUpdate', perk: 'godmode' }).success).toBe(false);
    expect(validateMessage({ type: 'perkUpdate', perk: 'regenerator' }).success).toBe(true);
  });
});

describe('perkUpdate pair handling', (): void => {
  it('stat-free pairs apply mid-life, both slots at once', (): void => {
    const p = mkPlayer('none', 'none');
    handle(p, { perk: 'chambered', perk2: 'recon' });
    expect(p.perk).toBe('chambered');
    expect(p.perk2).toBe('recon');
    expect(p.pendingPerk).toBeUndefined();
    expect(p.pendingPerk2).toBeUndefined();
  });

  it('absent perk2 keeps the seated slot - legacy one-slot clients lose nothing', (): void => {
    const p = mkPlayer('none', 'recon');
    handle(p, { perk: 'chambered' });
    expect(p.perk).toBe('chambered');
    expect(p.perk2).toBe('recon');
  });

  it('a banking perk anywhere in the swap banks the WHOLE pair', (): void => {
    // New pair has a banker (regenerator) even though slot 2 is stat-free.
    const p = mkPlayer('chambered', 'recon');
    handle(p, { perk: 'chambered', perk2: 'regenerator' });
    expect(p.perk).toBe('chambered'); // untouched until respawn
    expect(p.perk2).toBe('recon');
    expect(p.pendingPerk).toBe('chambered');
    expect(p.pendingPerk2).toBe('regenerator');
  });

  it('dropping a banker also banks - mid-life regen loss is still a stat flip', (): void => {
    const p = mkPlayer('regenerator', 'none');
    handle(p, { perk: 'chambered', perk2: 'none' });
    expect(p.perk).toBe('regenerator');
    expect(p.pendingPerk).toBe('chambered');
    expect(p.pendingPerk2).toBe('none');
  });

  it('same perk in both slots collapses to one - no double-dip merges', (): void => {
    const p = mkPlayer('none', 'none');
    handle(p, { perk: 'chambered', perk2: 'chambered' });
    expect(p.perk).toBe('chambered');
    expect(p.perk2).toBe('none');
  });

  it('perkSlots 1 clamps slot 2, perkSlots 0 strips both', (): void => {
    const p = mkPlayer('none', 'none');
    handle(p, { perk: 'chambered', perk2: 'recon' }, 1);
    expect(p.perk).toBe('chambered');
    expect(p.perk2).toBe('none');

    const p0 = mkPlayer('none', 'none');
    handle(p0, { perk: 'chambered', perk2: 'recon' }, 0);
    expect(p0.perk).toBe('none');
    expect(p0.perk2).toBe('none');
  });
});
