/**
 * Screen-edge feel channel - sibling of screenShake. One eased level fed
 * by two inputs:
 *
 *  - sustain: a persistent 0..1 level, fed per-frame from horizontal
 *    speed (sprint burn, ski runs, blast launches all read the same way).
 *  - punch: one-shot beats (blink/warp/dash/sprint engage, hard landing,
 *    respawn) that decay fast.
 *
 * The level drives ONLY the grade-pass vignette boost - the screen edge
 * dims/desaturates with the moment. Camera.fov deliberately does NOT
 * move: FOV kicks are the first thing competitive players strip, and a
 * widening lens mid-fight reads as disorientation, not juice.
 */
class EdgeFeel {
  private sustain = 0;
  private punchLvl = 0;
  private level = 0;

  /** Persistent channel level 0..1 - call every frame with the current
   *  speed mapping; 0 when nothing fast is happening. */
  setSustain(v: number): void { this.sustain = Math.max(0, Math.min(1, v)); }

  /** One-shot beat. ~0.5 = skill accent, ~1.0 = headline teleport. */
  add(amount: number): void {
    if (!document.hidden) {this.punchLvl = Math.min(1.5, this.punchLvl + amount);}
  }

  /** Eased 0..~0.85 output - the vignette boost the grade pass reads. */
  get boost(): number { return Math.min(0.85, this.level); }

  update(dt: number): void {
    this.punchLvl *= Math.exp(-dt * 4.5); // ~0.5s tail, same family as shake
    const target = Math.min(1.5, this.sustain + this.punchLvl);
    const rate = target > this.level ? 10 : 4;
    this.level += (target - this.level) * Math.min(rate * dt, 1);
    if (this.level < 0.002) {this.level = 0;}
  }
}

export const edgeFeel = new EdgeFeel();
