import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { contactEpochRetryNeeded, exactHitEpochMs, hitEpochScanPos, scanCensusD, scanNearestShell } from '../game/net/players.js';
import { noteShellCorpse, noteShotWt, victimhitBlastExcess, victimhitJudgeable, victimhitShellExcess } from '../game/parity.js';
import { classCapsule } from '../../../shared/botClasses.js';

type Deps = Parameters<typeof scanNearestShell>[0];

function shell(shooterId: string, shotId: string, x: number, wt = 1): unknown {
  const pos = new THREE.Vector3(x, 0, 0);
  return { shooterId, shotId, dead: false, pos, rendered: pos, config: { weaponType: wt }, age: 0.4, renderOffset: new THREE.Vector3(1, 0, 0), popClass: 'wire' };
}

function depsFor(projectiles: unknown[]): Deps {
  return {
    world: { projectiles },
    logger: { info: (): void => undefined },
  } as unknown as Deps;
}

describe('victimhit exact attribution', (): void => {
  it('a non-pierce exact live shell is ordering-pending, not hit geometry', (): void => {
    const shooter = `vh-live-${Date.now()}`;
    const scan = scanNearestShell(
      depsFor([shell(shooter, 'wrong', 1), shell(shooter, 'exact', 5)]),
      shooter,
      new THREE.Vector3(0, 0, 0),
      'exact',
    );
    expect(scan.src).toBe('exact-live');
    expect(scan.best).toBe(Infinity);
    expect(scan.shell).toContain('live sa0.40 ro1.0 popwire');
  });

  it('a piercing exact live shell is correct behavior, not hit geometry', (): void => {
    const shooter = `vh-pierce-${Date.now()}`;
    const scan = scanNearestShell(
      depsFor([shell(shooter, 'exact', 5, 20)]),
      shooter,
      new THREE.Vector3(0, 0, 0),
      'exact',
    );
    expect(scan.src).toBe('exact-pierce');
    expect(scan.best).toBe(Infinity);
  });

  it('an exact corpse wins, but an exact miss is unknown rather than nearest-guess noise', (): void => {
    const shooter = `vh-corpse-${Date.now()}`;
    noteShellCorpse(shooter, 1, { x: 1, y: 0, z: 0 }, 'wrong');
    noteShellCorpse(shooter, 1, { x: 5, y: 0, z: 0 }, 'exact', null, { shellAge: 0.7, renderOff: 2.5, pop: 'wire', truth: { x: 0.5, y: 0, z: 0 } });
    const exact = scanNearestShell(depsFor([shell(shooter, 'exact', 1)]), shooter, new THREE.Vector3(0, 0, 0), 'exact');
    expect(exact.src).toBe('exact');
    expect(exact.best).toBeCloseTo(5);
    expect(exact.shell).toContain('sa0.70 ro2.5 popwire ct- cb- td0.5');
    expect(exact.truthD).toBeCloseTo(0.5);
    expect(exact.renderOff).toBeCloseTo(2.5);
    const capped = scanNearestShell(depsFor([shell(shooter, 'exact', 1)]), shooter, new THREE.Vector3(0, 0, 0), 'exact', classCapsule('medium'));
    expect(capped.best).toBeCloseTo(4.37, 1);
    expect(capped.truthD).toBeCloseTo(0.02, 1);
    const missing = scanNearestShell(depsFor([]), shooter, new THREE.Vector3(0, 0, 0), 'missing');
    expect(missing.src).toBe('exact-miss');
    expect(missing.best).toBe(Infinity);
  });

  it('terminal server truth is the hitreg distance; visual overshoot stays a separate render defect', (): void => {
    const pos = { x: 0, y: 0, z: 0 };
    const base = { best: 138, bestWt: 3, src: 'exact', shellCount: 1 };
    expect(scanCensusD({ ...base, truthD: 0.8, renderOff: 138 }, 'shot', pos)).toBe(0.8);
    expect(scanCensusD({ ...base, truthD: 5, renderOff: 138 }, 'shot', pos)).toBe(5);
    expect(scanCensusD({ ...base, truthD: 0.8, renderOff: 1 }, 'shot', pos)).toBe(0.8);
    expect(scanCensusD({ ...base, renderOff: 138 }, 'shot', pos)).toBe(138);
    noteShotWt('piercing-miss', 20);
    expect(scanCensusD({ best: Infinity, bestWt: undefined, src: 'exact-miss', shellCount: 0 }, 'piercing-miss', pos)).toBe(-4);
    noteShotWt('flak-miss', 6);
    expect(scanCensusD({ best: Infinity, bestWt: undefined, src: 'exact-miss', shellCount: 0 }, 'flak-miss', pos)).toBe(-4);
    noteShotWt('lightning-miss', 12);
    expect(scanCensusD({ best: Infinity, bestWt: undefined, src: 'exact-miss', shellCount: 0 }, 'lightning-miss', pos)).toBe(-4);
    expect(scanCensusD({ ...base, truthD: 9, pop: 'body-local' }, 'shot', pos)).toBe(-6);
    expect(scanCensusD({ ...base, truthD: 9, pop: 'wire' }, 'shot', pos)).toBe(9);
  });

  it('hit-epoch scans use buffered victim truth instead of the post-hit position', (): void => {
    const current = new THREE.Vector3(10, 0, 0);
    const epoch = new THREE.Vector3(2, 3, 4);
    const out = new THREE.Vector3();
    const vic = { pos: current, sampleGhostAt: (_ms: number, o: THREE.Vector3): boolean => { o.copy(epoch); return true; } };
    expect(hitEpochScanPos(vic, 5000, out)).toBe(out);
    expect(out.equals(epoch)).toBe(true);
    expect(hitEpochScanPos({ ...vic, sampleGhostAt: (): boolean => false }, 5000, out)).toBe(current);
    expect(hitEpochScanPos(vic, undefined, out)).toBe(current);
    const stamped = { ...vic, wireServerMs: 5000 };
    expect(hitEpochScanPos(stamped, 5000, out)).toBe(out);
    expect(hitEpochScanPos(stamped, 5050, out)).toBe(current);
    expect(hitEpochScanPos({ ...vic, ghostSpanAt: (): number => 50 }, 5000, out)).toBe(out);
    expect(hitEpochScanPos({ ...vic, ghostSpanAt: (): number => 100 }, 5000, out)).toBe(current);
    expect(hitEpochScanPos({ ...vic, ghostSpanAt: (): undefined => undefined }, 5000, out)).toBe(current);
  });

  it('terminal contact fractions name the exact intra-tick hit epoch', (): void => {
    expect(exactHitEpochMs(5050, 1)).toBe(5050);
    expect(exactHitEpochMs(5050, 0)).toBe(5000);
    expect(exactHitEpochMs(5050, 0.375)).toBeCloseTo(5018.75);
    expect(exactHitEpochMs(5050, 0.375, 118)).toBe(4932);
  });

  it('uncovered tick-end victim epochs retry for splash lanes too', (): void => {
    const deps = { world: { remotePlayers: new Map([['vic', {}]]) } } as unknown as Parameters<typeof contactEpochRetryNeeded>[0];
    const scan = { best: 1, bestWt: 1, src: 'exact', shellCount: 1, contactT: 0.5, tx: 1 };
    expect(contactEpochRetryNeeded(deps, 'vic', 5000, 'body', scan, { exact: false, covered: true })).toBe(true);
    expect(contactEpochRetryNeeded(deps, 'vic', 5000, 'splash', scan, { exact: false, covered: false })).toBe(true);
    expect(contactEpochRetryNeeded(deps, 'vic', 5000, 'splash', scan, { exact: false, covered: true })).toBe(false);
    expect(contactEpochRetryNeeded(deps, 'vic', 5000, 'splash', scan, { exact: true, covered: false })).toBe(false);
    expect(contactEpochRetryNeeded(deps, 'vic', undefined, 'splash', scan, { exact: false, covered: false })).toBe(false);
  });

  it('probe classification excludes artifacts and subtracts splash radius plus rewind gap', (): void => {
    const row = { d: 5, shooter: 'vh-budget', wt: 23, bd: 5, gd: 1, src: 'exact', q: false };
    expect(victimhitJudgeable(row)).toBe(true);
    expect(victimhitShellExcess(row)).toBeCloseTo(1.5);
    expect(victimhitBlastExcess(row)).toBeCloseTo(1.5);
    expect(victimhitShellExcess({ d: 1, shooter: 'vh-wake', wt: 3, sa: 0.1, q: false })).toBeCloseTo(0.2);
    expect(victimhitShellExcess({ d: 1, shooter: 'vh-wake', wt: 3, sa: 1, q: false })).toBe(0);
    expect(victimhitShellExcess({ ...row, hl: 'body' })).toBeCloseTo(2.8);
    expect(victimhitShellExcess({ ...row, hl: 'splash' })).toBeCloseTo(1.5);
    expect(victimhitJudgeable({ ...row, q: true })).toBe(false);
    expect(victimhitJudgeable({ ...row, d: -3 })).toBe(false);
    expect(victimhitJudgeable({ ...row, d: -6 })).toBe(false);
    const remote = { ...row, lane: 'remote' as const, sm: true, ep: true };
    expect(victimhitJudgeable({ ...remote, ct: undefined })).toBe(true);
    expect(victimhitJudgeable({ ...remote, ep: false, ct: undefined })).toBe(false);
    expect(victimhitJudgeable({ ...remote, hl: 'body', ct: 0.5, eh: true })).toBe(true);
    expect(victimhitJudgeable({ ...remote, hl: 'body', ct: 0.5, eh: false })).toBe(false);
    expect(victimhitJudgeable({ ...remote, hl: 'splash', ct: 0.5, eh: false })).toBe(true);
    expect(victimhitJudgeable({ ...remote, ct: 0.5, eh: true })).toBe(false);
    expect(victimhitJudgeable({ ...remote, sm: false })).toBe(false);
    expect(victimhitJudgeable({ ...remote, vr: 30 })).toBe(false);
    expect(victimhitJudgeable({ ...remote, vr: 10 })).toBe(true);
  });
});
