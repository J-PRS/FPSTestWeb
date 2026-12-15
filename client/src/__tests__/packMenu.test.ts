import { describe, expect, it } from 'vitest';
import { packOptions } from '../ui/loadoutMenu.js';

describe('pack loadout menu economy copy', () => {
  it('shows the inventory station belt cost and live cap', () => {
    const inv = packOptions().find((o) => o.v === 'invstation');
    expect(inv).toMatchObject({ label: 'Inventory Station', desc: '4 belt · cap 1' });
  });
});
