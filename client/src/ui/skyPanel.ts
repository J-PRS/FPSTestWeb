import type { SkySwitcher, SkyKind } from '../world/skySwitcher.js';

// Dev sky panel - F2 anywhere (shipped, not dev-host gated: the :5500
// preview build needs it too). Opens a small picker, undocks the mouse
// so the user can click it. The pointerlockchange handler in overlayInput
// would treat that unlock as an ESC-menu open, so we hand it a one-shot
// suppression token.
//
// The panel is a dev tool but harmless enough for prod: worst case a
// player finds a graphics quality switch.

let suppressUnlockMenuOnce = false;

/** overlayInput calls this on every lock exit - true means "this unlock
 *  was the sky panel undocking the mouse, don't open the ESC menu". */
export function consumeSkyPanelUnlock(): boolean {
  const v = suppressUnlockMenuOnce;
  suppressUnlockMenuOnce = false;
  return v;
}

export function initSkyPanel(getSky: () => SkySwitcher | null): void {
  let panel: HTMLElement | null = null;

  const close = (): void => {
    panel?.remove();
    panel = null;
  };

  const open = (): void => {
    const sky = getSky();
    if (!sky) {return;}
    panel = document.createElement('div');
    panel.id = 'sky-panel';
    panel.style.cssText = [
      'position:fixed', 'top:12px', 'left:12px', 'z-index:10000',
      'background:rgba(8,10,16,0.88)', 'border:1px solid rgba(120,150,200,0.35)',
      'border-radius:6px', 'padding:10px 12px', 'color:#cfd8e8',
      'font:12px/1.5 monospace', 'user-select:none', 'min-width:170px',
    ].join(';');

    const title = document.createElement('div');
    title.textContent = 'SKY (F2)';
    title.style.cssText = 'opacity:0.6;margin-bottom:6px;letter-spacing:1px';
    panel.append(title);

    const mkBtn = (kind: SkyKind, label: string): void => {
      const b = document.createElement('button');
      b.textContent = label;
      const paint = (): void => {
        const on = sky.getKind() === kind;
        b.style.cssText = `display:block;width:100%;margin:2px 0;padding:5px 8px;text-align:left;cursor:pointer;border:1px solid ${on ? '#7fb2ff' : 'rgba(120,150,200,0.25)'};border-radius:4px;background:${on ? 'rgba(80,130,220,0.35)' : 'rgba(30,38,54,0.6)'};color:#cfd8e8;font:12px monospace`;
      };
      b.addEventListener('click', (): void => {
        sky.setKind(kind);
        refresh();
      });
      b.dataset.kind = kind;
      paint();
      panel!.append(b);
    };

    const refresh = (): void => {
      close();
      open();
    };

    mkBtn('atmo', 'Atmospheric (classic)');
    mkBtn('vol', 'Volumetric clouds');

    // Vol tuning sliders - live uniform writes, no rebuild
    const vol = sky.getVol();
    const tuning = vol?.getTuning() ?? { coverage: 0.18, marchSteps: 16 };
    const mkSlider = (o: { label: string; min: number; max: number; step: number; val: number; fmt: (v: number) => string; apply: (v: number) => void }): void => {
      const { label, min, max, step, val, fmt, apply } = o;
      const row = document.createElement('div');
      row.style.cssText = 'margin-top:8px';
      const lab = document.createElement('div');
      lab.style.cssText = 'display:flex;justify-content:space-between;opacity:0.8';
      const name = document.createElement('span');
      name.textContent = label;
      const num = document.createElement('span');
      num.textContent = fmt(val);
      lab.append(name);
      lab.append(num);
      const inp = document.createElement('input');
      inp.type = 'range';
      inp.min = String(min);
      inp.max = String(max);
      inp.step = String(step);
      inp.value = String(val);
      inp.style.cssText = 'width:100%';
      inp.addEventListener('input', (): void => {
        const v = Number.parseFloat(inp.value);
        num.textContent = fmt(v);
        apply(v);
      });
      row.append(lab);
      row.append(inp);
      panel!.append(row);
    };

    mkSlider({ label: 'coverage', min: 0, max: 0.6, step: 0.01, val: tuning.coverage, fmt: (v) => `${Math.round(v * 100)}%`, apply: (v) => {
      sky.getVol()?.setTuning(v, undefined);
    } });
    mkSlider({ label: 'steps', min: 8, max: 48, step: 1, val: tuning.marchSteps, fmt: (v) => `${v}`, apply: (v) => {
      sky.getVol()?.setTuning(undefined, v);
    } });

    const hint = document.createElement('div');
    hint.textContent = 'persist: fps-sky = atmo|vol';
    hint.style.cssText = 'opacity:0.45;margin-top:8px;font-size:10px';
    panel.append(hint);

    document.body.append(panel);

    // Undock the mouse. Suppress the ESC-menu that the lock exit would
    // otherwise trigger (one-shot - a real ESC later still opens it).
    if (document.pointerLockElement) {
      suppressUnlockMenuOnce = true;
      document.exitPointerLock();
    }
  };

  window.addEventListener('keydown', (e: KeyboardEvent): void => {
    if (e.code !== 'F2') {return;}
    e.preventDefault();
    if (panel) {close();} else {open();}
  });
}
