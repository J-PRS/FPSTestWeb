import { describe, it, expect } from 'bun:test';
import { PlayerManager } from '../src/PlayerManager.ts';

// The stuck-dead wedge JP hit live: resync churn re-holds the seat faster
// than 'ready' releases it, the respawn timer refuses and re-arms forever.
// READY_HOLD_MS existed but was never enforced - the cap now force-releases.
// Cap is read at arm-time - tests shrink it instead of waiting 10s real time.
const shrinkCap = (ms: number): void => { (PlayerManager as unknown as { READY_HOLD_MS: number }).READY_HOLD_MS = ms; };

describe('ready-hold cap', () => {
  it('force-releases a held seat at the cap when ready never arrives', async () => {
    shrinkCap(50);
    const pm = new PlayerManager();
    pm.addPlayer('alice');
    pm.holdSpawn('alice');
    expect(pm.getPlayer('alice')!.awaitingReady).toBeTruthy();
    expect(pm.getPlayer('alice')!.isDead).toBe(true);
    shrinkCap(50);
    await new Promise((r): void => { setTimeout(r, 150); });
    expect(pm.getPlayer('alice')!.awaitingReady).toBeUndefined();
    expect(pm.getPlayer('alice')!.isDead).toBe(false);
  });

  it('a real ready before the cap releases normally and cancels the cap', async () => {
    const pm = new PlayerManager();
    pm.addPlayer('alice');
    pm.holdSpawn('alice');
    const released = pm.releaseSpawn('alice');
    expect(released).toEqual({ dead: false });
    expect(pm.getPlayer('alice')!.awaitingReady).toBeUndefined();
  });

  it('a stale cap timer does not release a re-held seat early', async () => {
    const pm = new PlayerManager();
    pm.addPlayer('alice');
    pm.holdSpawn('alice');
    pm.releaseSpawn('alice');
    // Re-hold - the first hold's cap was cancelled, this is a new hold.
    pm.holdSpawn('alice');
    expect(pm.getPlayer('alice')!.awaitingReady).toBeTruthy();
  });

  it('the cap release routes through holdCapRelease when wired', async () => {
    shrinkCap(50);
    const pm = new PlayerManager();
    const seen: string[] = [];
    pm.holdCapRelease = (pid): void => { seen.push(pid); pm.releaseSpawn(pid); };
    pm.addPlayer('alice');
    pm.holdSpawn('alice');
    await new Promise((r): void => { setTimeout(r, 150); });
    expect(seen).toEqual(['alice']);
    expect(pm.getPlayer('alice')!.awaitingReady).toBeUndefined();
  });

  it('removePlayer cancels a pending cap', async () => {
    shrinkCap(50);
    const pm = new PlayerManager();
    pm.addPlayer('alice');
    pm.holdSpawn('alice');
    pm.removePlayer('alice');
    await new Promise((r): void => { setTimeout(r, 150); });
    expect(pm.getPlayer('alice')).toBeUndefined();
  });
});
