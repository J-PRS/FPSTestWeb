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
});
