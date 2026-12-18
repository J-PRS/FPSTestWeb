import type { SkySwitcher, SkyKind } from '../world/skySwitcher.js';
import { settings } from '../core/settings.js';

// Sky picker - the SKY section at the top of the ESC menu (index.html
// #sky-pick). Visible only while debug mode (fps-debug) is on; the menu
// itself already owns the mouse, so no pointer-lock gymnastics. The
// switcher reference is registered from main.ts after scene creation.

let sky: SkySwitcher | null = null;

export function registerSkySwitcher(sw: SkySwitcher): void {
  sky = sw;
}

function paintButtons(atmoBtn: HTMLButtonElement, volBtn: HTMLButtonElement): void {
  const kind = sky?.getKind();
  atmoBtn.classList.toggle('on', kind === 'atmo');
  volBtn.classList.toggle('on', kind === 'vol');
}

export function wireSkyPick(): void {
  const root = document.getElementById('sky-pick');
  if (!root) {return;}
  const atmoBtn = document.getElementById('sky-atmo') as HTMLButtonElement | null;
  const volBtn = document.getElementById('sky-vol') as HTMLButtonElement | null;
  const cov = document.getElementById('sky-cov') as HTMLInputElement | null;
  const covVal = document.getElementById('sky-cov-val');
  const steps = document.getElementById('sky-steps') as HTMLInputElement | null;
  const stepsVal = document.getElementById('sky-steps-val');
  if (!atmoBtn || !volBtn || !cov || !steps) {return;}

  const pick = (kind: SkyKind) => (): void => {
    if (!sky) {return;}
    sky.setKind(kind);
    // Persisted so a reload keeps the pick - same key the boot read uses.
    settings.set('fps-sky', kind);
    paintButtons(atmoBtn, volBtn);
    // The vol sky builds lazily on first pick - sync the sliders to its
    // live uniforms once it exists.
    const t = sky.getVol()?.getTuning();
    if (t) {
      cov.value = String(t.coverage);
      steps.value = String(t.marchSteps);
      if (covVal) {covVal.textContent = `${Math.round(t.coverage * 100)}%`;}
      if (stepsVal) {stepsVal.textContent = `${t.marchSteps}`;}
    }
  };
  atmoBtn.addEventListener('click', pick('atmo'));
  volBtn.addEventListener('click', pick('vol'));

  cov.addEventListener('input', (): void => {
    const v = Number.parseFloat(cov.value);
    if (covVal) {covVal.textContent = `${Math.round(v * 100)}%`;}
    sky?.getVol()?.setTuning(v, undefined);
  });
  steps.addEventListener('input', (): void => {
    const v = Number.parseFloat(steps.value);
    if (stepsVal) {stepsVal.textContent = `${v}`;}
    sky?.getVol()?.setTuning(undefined, v);
  });

  // Initial slider state from boot params (vol may not exist yet - the
  // constructor values are the boot values either way).
  const t = sky?.getVol()?.getTuning();
  if (t) {
    cov.value = String(t.coverage);
    steps.value = String(t.marchSteps);
    if (covVal) {covVal.textContent = `${Math.round(t.coverage * 100)}%`;}
    if (stepsVal) {stepsVal.textContent = `${t.marchSteps}`;}
  } else {
    if (covVal) {covVal.textContent = `${Math.round(Number.parseFloat(cov.value) * 100)}%`;}
    if (stepsVal) {stepsVal.textContent = steps.value;}
  }
  paintButtons(atmoBtn, volBtn);

  // Visibility follows the debug flag live - same fps:set event the
  // menu DEBUG toggle and F1 both fire, no reload needed.
  const syncVisibility = (): void => {
    root.hidden = settings.get('fps-debug') !== 1;
  };
  syncVisibility();
  window.addEventListener('fps:set', (e: Event): void => {
    if ((e as CustomEvent).detail?.key === 'fps-debug') {syncVisibility();}
  });
}
