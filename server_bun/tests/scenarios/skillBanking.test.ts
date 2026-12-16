/* Skill-pick banking: the Q skill rides perkUpdate, banks UNCONDITIONALLY
 * (unlike stat-free perks - every skill is an active ability, so a live
 * swap is a free cooldown-and-effect mid-fight), and applies at respawn
 * or station refit. Before the wire existed the skill was join-only and
 * mid-match picks were silently dead (skillUse rejected by identity).
 */
import { describe, it, expect } from 'bun:test';
import { validateMessage } from '../../src/wire.ts';
import { mkRoom, firstPlayer } from './harness.ts';

describe('perkUpdate skill wire validation', () => {
  it('skill survives validation when a short string, absent is legacy-legal', () => {
    const ok = validateMessage({ type: 'perkUpdate', perk: 'armored', skill: 'blink' });
    expect(ok.success).toBe(true);
    if (ok.success) {expect((ok.data as { skill?: string }).skill).toBe('blink');}
    expect(validateMessage({ type: 'perkUpdate', perk: 'armored' }).success).toBe(true);
  });

  it('rejects oversized or non-string skills', () => {
    expect(validateMessage({ type: 'perkUpdate', perk: 'armored', skill: 'x'.repeat(17) }).success).toBe(false);
    expect(validateMessage({ type: 'perkUpdate', perk: 'armored', skill: 42 }).success).toBe(false);
  });
});

describe('scenario: skill pick banks at the life boundary', () => {
  it('mid-life the seated skill is untouched; respawn applies the pick', () => {
    const room = mkRoom({ bots: 1 });
    const p = firstPlayer(room);
    p.skill = 'dash';
    room.messages.handleMessage(p.id, { type: 'perkUpdate', perk: 'chambered', skill: 'blink' });
    // chambered is stat-free so the PERK applies live - the skill must not.
    expect(p.skill).toBe('dash');
    expect(p.pendingSkill).toBe('blink');

    const res = room.players.respawnPlayer(p.id);
    expect(res).not.toBeNull();
    expect(p.skill).toBe('blink');
    expect(p.pendingSkill).toBeUndefined();
  });

  it('re-picking the seated skill cancels the bank', () => {
    const room = mkRoom({ bots: 1 });
    const p = firstPlayer(room);
    p.skill = 'dash';
    room.messages.handleMessage(p.id, { type: 'perkUpdate', perk: 'chambered', skill: 'blink' });
    expect(p.pendingSkill).toBe('blink');
    room.messages.handleMessage(p.id, { type: 'perkUpdate', perk: 'chambered', skill: 'dash' });
    expect(p.pendingSkill).toBeUndefined();
  });

  it('absent skill leaves any banked pick untouched - legacy clients lose nothing', () => {
    const room = mkRoom({ bots: 1 });
    const p = firstPlayer(room);
    p.skill = 'dash';
    room.messages.handleMessage(p.id, { type: 'perkUpdate', perk: 'chambered', skill: 'blink' });
    room.messages.handleMessage(p.id, { type: 'perkUpdate', perk: 'recon' });
    expect(p.pendingSkill).toBe('blink');
  });

  it('station refit is the mid-life application point', () => {
    const room = mkRoom({ bots: 1 });
    const p = firstPlayer(room);
    p.skill = 'dash';
    p.isDead = false;
    room.messages.handleMessage(p.id, { type: 'perkUpdate', perk: 'chambered', skill: 'blink' });
    expect(p.skill).toBe('dash');
    room.applyStationRefit(p.id);
    expect(p.skill).toBe('blink');
    expect(p.pendingSkill).toBeUndefined();
  });
});
