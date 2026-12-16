import { describe, expect, it } from 'vitest';
import { ShellJerkProbe, shellObs, simJerksByWt } from '../projectiles/shellObs.js';

describe('ShellJerkProbe bounce suppression', (): void => {
  it('suppresses the exact sim frame where bounce count changes', (): void => {
    shellObs.jerksSim = 0;
    simJerksByWt.clear();
    const p = new ShellJerkProbe();
    const base = { dt: 0.1, wt: 6, offLen: 0, own: false, bouncy: true, clearance: 5 };
    p.sample({ ...base, rx: 0, ry: 0, rz: 0, sx: 0, sy: 0, sz: 0, age: 0, bouncesTaken: 0 });
    p.sample({ ...base, rx: 10, ry: 0, rz: 0, sx: 10, sy: 0, sz: 0, age: 0.1, bouncesTaken: 0 });
    p.sample({ ...base, rx: 8, ry: 0, rz: 0, sx: 8, sy: 0, sz: 0, age: 0.2, bouncesTaken: 1 });
    expect(shellObs.jerksSim).toBe(0);
    expect(simJerksByWt.size).toBe(0);
  });

  it('does not count the birth sample as a velocity reversal for shells spawned far from origin', (): void => {
    shellObs.jerks = 0;
    shellObs.jerksSim = 0;
    simJerksByWt.clear();
    const p = new ShellJerkProbe();
    const base = { dt: 0.016, wt: 1, offLen: 0, own: false, bouncy: false, clearance: 5, bouncesTaken: 0 };
    p.sample({ ...base, rx: 100, ry: 0, rz: 0, sx: 100, sy: 0, sz: 0, age: 0 });
    p.sample({ ...base, rx: 100, ry: 0, rz: 1, sx: 100, sy: 0, sz: 1, age: 0.016 });
    p.sample({ ...base, rx: 100, ry: 0, rz: 2, sx: 100, sy: 0, sz: 2, age: 0.032 });
    expect(shellObs.jerks).toBe(0);
    expect(shellObs.jerksSim).toBe(0);
  });

  it('quiesces only the immediate velocity pair after an authority reseat', (): void => {
    shellObs.jerks = 0;
    shellObs.jerksSim = 0;
    simJerksByWt.clear();
    const p = new ShellJerkProbe();
    const base = { dt: 0.1, wt: 5, offLen: 0, own: false, bouncy: true, clearance: 5, bouncesTaken: 0 };
    p.sample({ ...base, rx: 0, ry: 0, rz: 0, sx: 0, sy: 0, sz: 0, age: 0 });
    p.sample({ ...base, rx: 10, ry: 0, rz: 0, sx: 10, sy: 0, sz: 0, age: 0.1 });
    p.sample({ ...base, rx: 20, ry: 0, rz: 0, sx: 20, sy: 0, sz: 0, age: 0.2 });
    p.noteAuthorityReseat(0.25);
    p.sample({ ...base, rx: 12, ry: 0, rz: 0, sx: 12, sy: 0, sz: 0, age: 0.3 });
    expect(shellObs.jerks).toBe(0);
    expect(shellObs.jerksSim).toBe(0);
  });
});
