// DOM helpers for the ESC-menu input settings. Kept apart from PlayerInput
// so gameplay input handling does not carry menu-control plumbing.
import { settings } from '../../core/settings.js';

export const aspect = (): number => window.innerWidth / Math.max(1, window.innerHeight);

/* Numeric menu fields - inputmode only hints the mobile keyboard; strip
   non-numeric chars on input so letters can't sit in the box (parsing
   already ignores them, but a field full of junk reads broken). */
export const digitsOnly = (el: HTMLInputElement, decimal = true): void => {
  const re = decimal ? /[^\d.]/g : /\D/g;
  el.addEventListener('input', (): void => {
    const clean = el.value.replace(re, '');
    if (clean !== el.value) {el.value = clean;}
  });
};

export function bindBoolToggle(selector: string, key: 'fps-invert-y' | 'fps-autoski', get: () => boolean, set: (v: boolean) => void): void {
  const btn = document.querySelector(selector) as HTMLButtonElement | null;
  if (!btn) {return;}
  btn.classList.toggle('on', get());
  btn.addEventListener('click', (): void => {
    const v = !get();
    set(v);
    settings.set(key, v);
    btn.classList.toggle('on', v);
  });
}
