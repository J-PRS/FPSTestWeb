/**
 * report.ts - graded playtest report (gameforge pattern, minimal).
 *
 * Every probe run emits the SAME report shape so regressions diff across
 * days instead of living in one-off logs. Verdict ladder:
 *   SOLID    - clean run, no exceptions, fps healthy, progress continuous
 *   PLAYABLE - minor issues (fps dips, short droughts)
 *   ROUGH    - sustained low fps, stuck episodes, long event droughts
 *   BROKEN   - uncaught exceptions / console error flood / run incomplete
 *
 * Usage: const rep = new PlaytestReport('wake-soak'); rep.watchPage(page);
 *   rep.mark('joined'); rep.notePos(x, z); ... await rep.finish(dir, meta)
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import type { Page } from 'puppeteer-core';

export type Verdict = 'SOLID' | 'PLAYABLE' | 'ROUGH' | 'BROKEN';

interface Issue { severity: 'critical' | 'major' | 'minor'; kind: string; detail: string; atS: number }

export class PlaytestReport {
  private readonly t0 = Date.now();
  private readonly issues: Issue[] = [];
  private readonly marks: { name: string; atS: number }[] = [];
  private readonly fpsSeries: number[] = [];
  private lastPos: { x: number; z: number } | null = null;
  private lastPosChangeAt = Date.now();
  private lastMarkAt = Date.now();
  private inputActing = false;
  private completed = false;

  constructor(readonly scenario: string) {}

  /** Attach console/exception capture to a puppeteer page. */
  watchPage(page: Page): void {
    page.on('pageerror', (e): void => {
      this.issues.push({ severity: 'critical', kind: 'exception', detail: String(e).slice(0, 300), atS: this.now() });
    });
    page.on('console', (m): void => {
      if (m.type() !== 'error') {return;}
      const t = m.text();
      if (/favicon|deprecat/i.test(t)) {return;}
      this.issues.push({ severity: 'major', kind: 'console-error', detail: t.slice(0, 300), atS: this.now() });
    });
  }

  private now(): number { return (Date.now() - this.t0) / 1000; }

  /** Progress heartbeat - droughts measured between these. */
  mark(name: string): void {
    this.marks.push({ name, atS: this.now() });
    this.lastMarkAt = Date.now();
  }

  /** Feed an fps sample (probe-side rAF count or __test read). */
  noteFps(fps: number): void { this.fpsSeries.push(fps); }

  /** Feed the player position; call setInputActing(true) while the probe
   *  drives inputs - movement expected but absent = stuck. */
  notePos(x: number, z: number): void {
    if (!this.lastPos || Math.hypot(x - this.lastPos.x, z - this.lastPos.z) > 0.5) {
      this.lastPos = { x, z };
      this.lastPosChangeAt = Date.now();
    }
  }
  setInputActing(on: boolean): void { this.inputActing = on; }

  /** Periodic check - call every few seconds from the probe loop. */
  checkPulse(): void {
    const stuckS = (Date.now() - this.lastPosChangeAt) / 1000;
    if (this.inputActing && stuckS > 8) {
      this.issues.push({ severity: 'major', kind: 'stuck', detail: `no movement for ${stuckS.toFixed(0)}s under input`, atS: this.now() });
      this.lastPosChangeAt = Date.now(); // one row per episode
    }
    const droughtS = (Date.now() - this.lastMarkAt) / 1000;
    if (droughtS > 20) {
      this.issues.push({ severity: 'minor', kind: 'event-drought', detail: `${droughtS.toFixed(0)}s without progress`, atS: this.now() });
      this.lastMarkAt = Date.now();
    }
  }

  /** Close the run and write report.json + report.md into dir. */
  finish(dir: string, meta: Record<string, unknown> = {}): { verdict: Verdict; json: string } {
    this.completed = true;
    mkdirSync(dir, { recursive: true });
    const fpsAvg = this.fpsSeries.length ? this.fpsSeries.reduce((a, b) => a + b, 0) / this.fpsSeries.length : 0;
    const fpsMin = this.fpsSeries.length ? Math.min(...this.fpsSeries) : 0;
    if (fpsAvg > 0 && fpsAvg < 30) {this.issues.push({ severity: 'major', kind: 'low-fps', detail: `avg ${fpsAvg.toFixed(0)}`, atS: this.now() });}
    const crit = this.issues.filter((i) => i.severity === 'critical').length;
    const maj = this.issues.filter((i) => i.severity === 'major').length;
    const min = this.issues.filter((i) => i.severity === 'minor').length;
    const verdict: Verdict = crit > 0 ? 'BROKEN' : maj > 2 ? 'ROUGH' : maj > 0 || min > 2 ? 'PLAYABLE' : 'SOLID';
    const report = {
      scenario: this.scenario, verdict, durationS: Number(this.now().toFixed(1)),
      fps: { avg: Number(fpsAvg.toFixed(1)), min: fpsMin, samples: this.fpsSeries.length },
      issues: this.issues, marks: this.marks, meta, at: new Date().toISOString(),
    };
    writeFileSync(`${dir}/report.json`, JSON.stringify(report, null, 2));
    const md = [
      `# playtest: ${this.scenario} - ${verdict}`,
      ``,
      `duration ${report.durationS}s | fps avg ${report.fps.avg} min ${fpsMin} | issues ${crit}c/${maj}m/${min}n`,
      ``,
      `## issues`,
      ...this.issues.map((i) => `- [${i.severity}] ${i.kind} @${i.atS.toFixed(0)}s - ${i.detail}`),
      ``,
      `## timeline`,
      ...this.marks.map((m) => `- ${m.atS.toFixed(1)}s ${m.name}`),
    ].join('\n');
    writeFileSync(`${dir}/report.md`, md);
    return { verdict, json: `${dir}/report.json` };
  }
}
