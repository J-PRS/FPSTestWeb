import { describe, expect, it, beforeEach } from 'vitest';
import { ghostClaim, ghostClaims, noteGhostClaim } from '../game/ghostClaim.js';
import { notePaintVictimState } from '../game/paintVictimState.js';

describe('painted ghost claim queue', () => {
  beforeEach(() => {
    ghostClaims.length = 0;
    ghostClaim.id = '';
  });

  it('refreshes the same victim+shot instead of crowding out other shells', () => {
    noteGhostClaim('vic', 1, 2, 3, true, 'shotA');
    noteGhostClaim('vic', 4, 2, 3, true, 'shotA');
    noteGhostClaim('vic', 7, 2, 3, true, 'shotB');
    expect(ghostClaims).toHaveLength(2);
    expect(ghostClaims[0]?.x).toBe(4);
    expect(ghostClaims[1]?.x).toBe(7);
  });

  it('keeps the latest singleton shot-aligned with the active row', () => {
    noteGhostClaim('vic', 1, 2, 3, true, 'shotA');
    noteGhostClaim('vic', 4, 2, 3, true);
    expect(ghostClaim.shot).toBeUndefined();
  });

  it('pins the victim render staleness onto the exact paint evidence', () => {
    notePaintVictimState('vicLag', { viewLagMs: 96, simulating: false });
    noteGhostClaim('vicLag', 1, 2, 3, true, 'shotL');
    expect(ghostClaims[0]?.viewLagMs).toBe(96);
  });
});
