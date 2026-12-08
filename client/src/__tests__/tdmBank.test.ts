import { describe, expect, it, vi } from 'vitest';
import { creditKill, type MatchHost } from '../game/bots/botMatch.js';
import { makeScores, MODES } from '../../../shared/teams.js';

// Solo tdm must bank kills into the team score (server onKill parity) -
// the strip only moves when pushScore fires, and winAt can end the match.
const mkHost = (mode: 'tdm' | 'dm' | 'headhunt'): { m: MatchHost; hud: { setTeamScore: ReturnType<typeof vi.fn> } } => {
  const hud = { setTeamScore: vi.fn(), setTeamScoreLabels: vi.fn() };
  const m = {
    over: null,
    scores: makeScores(),
    ffaScores: new Map<string, number>(),
    dmgPool: new Map<string, number>(),
    teamOf: new Map([['bot:x', 'alpha'], ['bot:y', 'bravo']]),
    spec: MODES[mode],
    deps: { world: {}, lazyHud: (): unknown => hud },
    hooks: {},
  } as unknown as MatchHost;
  return { m, hud: hud as { setTeamScore: ReturnType<typeof vi.fn> } };
};

describe('creditKill team banking', (): void => {
  it('tdm: a kill banks the shooter team and pushes the strip', (): void => {
    const { m, hud } = mkHost('tdm');
    creditKill(m, 'bot:x', false);
    expect(m.scores.alpha).toBe(1);
    expect(m.scores.bravo).toBe(0);
    expect(hud.setTeamScore).toHaveBeenCalledWith(1, 0);
  });
  it('tdm: creature frags pay nothing (ptsCreatureKill 0)', (): void => {
    const { m } = mkHost('tdm');
    creditKill(m, 'bot:x', true);
    expect(m.scores.alpha).toBe(0);
  });
  it('dm: ffa path untouched - personal score, no team bank', (): void => {
    const { m } = mkHost('dm');
    creditKill(m, 'bot:x', false);
    expect(m.scores.alpha + m.scores.bravo).toBe(0);
    expect(m.ffaScores.get('bot:x')).toBe(MODES.dm.ptsPlayerKill);
  });
  it('headhunt: team-mode kill banks nothing (held tokens own the score)', (): void => {
    const { m } = mkHost('headhunt');
    creditKill(m, 'bot:x', false);
    expect(m.scores.alpha + m.scores.bravo).toBe(0);
  });
});
