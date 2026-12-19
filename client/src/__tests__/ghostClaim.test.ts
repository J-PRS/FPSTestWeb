import { describe, expect, it, beforeEach } from 'vitest';
import { ghostClaim, ghostClaims, GHOST_CLAIM_CAP, noteGhostClaim, paintCensus } from '../game/ghostClaim.js';
import { notePaintVictimState } from '../game/paintVictimState.js';

describe('painted ghost claim queue', () => {
  beforeEach(() => {
    ghostClaims.length = 0;
    ghostClaim.id = '';
    paintCensus.evidenceUnsent = 0;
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

  it('keeps a full chaingun-rate evidence window before evicting', () => {
    for (let i = 0; i < GHOST_CLAIM_CAP + 4; i += 1) {noteGhostClaim('vic', i, 2, 3, true, `shot${i}`);}
    expect(ghostClaims).toHaveLength(GHOST_CLAIM_CAP);
    expect(ghostClaims[0]?.shot).toBe('shot4');
    expect(paintCensus.evidenceUnsent).toBe(4);
  });
});
