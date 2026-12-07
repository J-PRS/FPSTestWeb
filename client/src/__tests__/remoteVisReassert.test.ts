import { describe, it, expect } from 'vitest';
import { reassertVis } from '../entities/remoteVis.js';
import type { RemotePlayer } from '../entities/RemotePlayer.js';

// Level-triggered visibility: whatever the edge gates dropped during the
// GLB load window, the state after reassertVis must read only the flags.

function fakePlayer(flags: { dead?: boolean; cloak?: boolean; revealT?: number; frustum?: boolean; stale?: boolean }): { p: RemotePlayer; vis: boolean[]; ghost: boolean[]; det: boolean[] } {
  const vis: boolean[] = [];
  const ghost: boolean[] = [];
  const det: boolean[] = [];
  const p = {
    isDead: flags.dead ?? false,
    cloakHidden: flags.cloak ?? false,
    cloakGhost: false,
    staleHidden: flags.stale ?? false,
    frustumHidden: flags.frustum ?? false,
    revealT: flags.revealT ?? 0,
    ghostT: 0,
    model: {
      setVisible: (v: boolean): void => { vis.push(v); },
      setSceneDetached: (v: boolean): void => { det.push(v); },
      setGhost: (v: boolean): void => { ghost.push(v); },
    },
    auras: { hide: (): void => undefined, show: (): void => undefined },
    gizmo: { attach: (): void => undefined, hide: (): void => undefined },
  };
  // reassertVis reads p._model for setGhost and p.model for visibility -
  // in the real class _model IS the PlayerModel wrapper and .model its
  // facade; here one fake serves both.
  (p as { _model?: unknown })._model = p.model;
  return { p: p as unknown as RemotePlayer, vis, ghost, det };
}

describe('reassertVis - level-triggered visibility restore', () => {
  it('live uncloaked player ends visible and attached', () => {
    const { p, vis, det } = fakePlayer({});
    reassertVis(p);
    expect(vis[vis.length - 1]).toBe(true);
    expect(det[det.length - 1]).toBe(false);
  });

  it('cloaked player ends hidden', () => {
    const { p, vis } = fakePlayer({ cloak: true });
    reassertVis(p);
    expect(vis[vis.length - 1]).toBe(false);
  });

  it('cloaked but freshly-fired player shimmers visible', () => {
    const { p, vis, ghost } = fakePlayer({ cloak: true, revealT: 1.5 });
    reassertVis(p);
    expect(vis[vis.length - 1]).toBe(true);
    expect(ghost[ghost.length - 1]).toBe(true);
    expect(p.ghostT).toBeGreaterThan(0);
  });

  it('dead player ends hidden regardless of other flags', () => {
    const { p, vis } = fakePlayer({ dead: true, revealT: 2 });
    reassertVis(p);
    expect(vis[vis.length - 1]).toBe(false);
  });

  it('frustum-hidden player stays visible-flagged but detached', () => {
    const { p, vis, det } = fakePlayer({ frustum: true });
    reassertVis(p);
    expect(vis[vis.length - 1]).toBe(true);
    expect(det[det.length - 1]).toBe(true);
  });
});
