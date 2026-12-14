// gunlab right-rail anim cluster - anim-state buttons, weapon/team/mark/
// side pickers, scale+dir rows. Split from gunlab.ts for the file-length
// cap. animSel/bindHeld are rail-local module state (single-instance lab).
import type { AnimationState } from '../entities/playerClips.js';
import { MODEL_BUILDERS } from '../entities/viewmodel/weaponsGeo.js';
import { WeaponType } from '../../../shared/weaponTable.js';

export interface AnimRailDeps {
  state: { heldWt?: number | null; heldTeam?: string; heldMark?: string; heldSide?: string };
  saveState: () => void;
  archiveGroup: () => { userData: { anims?: unknown } } | null;
}

// --- right rail: anim states, when the preview exposes a driver ----
// A preview parks `userData.anims = { set(state), dir?(f,side) }` - the
// classes lineup drives all three bodies in lockstep through it.
const animRail = document.getElementById('animrail')!;
const ANIM_STATES: AnimationState[] = ['idle', 'walk', 'run', 'jump', 'ski', 'jet', 'shoot', 'throw', 'hit', 'death'];
// Facing-frame (fwd, side) - same convention as PlayerModel.setLocomotionVector.
const DIR_BTNS: [label: string, v: [number, number]][] = [
  ['FL', [0.7, -0.7]], ['F', [1, 0]], ['FR', [0.7, 0.7]],
  ['L', [0, -1]], ['·', [0, 0]], ['R', [0, 1]],
  ['BL', [-0.7, -0.7]], ['B', [-1, 0]], ['BR', [-0.7, 0.7]],
];
interface AnimHook { set: (s: AnimationState) => void; dir?: (f: number, s: number) => void; weapon?: (wt: number) => void; team?: (t: string) => void; mark?: (t: string) => void; side?: (t: string) => void; gib?: (speed?: number) => void; gibJuicy?: (speed?: number) => void; ragdoll?: (speed?: number) => void; bind?: () => void }
let animSel: AnimationState | '' = '';
let bindHeld = false;

// Held-weapon picker - same builders the viewmodel rail uses (+ the
// chaingun's ballistic builder) so hand props match real silhouettes.
// heldWt persists across F5 - the lineup rebuilds every reload, so
// re-applying the saved pick is the only way it stays armed.
function mkWeaponSel(deps: AnimRailDeps, hook: AnimHook): HTMLSelectElement {
  const wsel = document.createElement('select');
  wsel.className = 'wsel';
  const wts = [...MODEL_BUILDERS.keys(), WeaponType.Chaingun, WeaponType.Autocannon].toSorted((a, b): number => a - b);
  for (const wt of wts) {
    const o = document.createElement('option');
    o.value = String(wt);
    o.textContent = WeaponType[wt] ?? String(wt);
    wsel.append(o);
  }
  if (deps.state.heldWt != null && wts.includes(deps.state.heldWt)) {wsel.value = String(deps.state.heldWt);}
  hook.weapon!(Number(wsel.value));
  wsel.addEventListener('change', (): void => {
    deps.state.heldWt = Number(wsel.value);
    deps.saveState();
    hook.weapon!(deps.state.heldWt);
  });
  return wsel;
}

// Team paint preview - neutral/red/blue, persisted like heldWt.
function mkTeamSel(deps: AnimRailDeps, hook: AnimHook): HTMLSelectElement {
  const tsel = document.createElement('select');
  tsel.className = 'wsel';
  for (const t of ['neutral', 'red', 'blue']) {
    const o = document.createElement('option');
    o.value = t; o.textContent = t;
    tsel.append(o);
  }
  if (deps.state.heldTeam) {tsel.value = deps.state.heldTeam;}
  hook.team!(tsel.value);
  tsel.addEventListener('change', (): void => {
    deps.state.heldTeam = tsel.value;
    deps.saveState();
    hook.team!(tsel.value);
  });
  return tsel;
}

// Enemy-mark overlay - outline hull / fresnel rim / both; independent of
// the team tint so they combine freely.
function mkMarkSel(deps: AnimRailDeps, hook: AnimHook): HTMLSelectElement {
  const msel = document.createElement('select');
  msel.className = 'wsel';
  for (const t of ['none', 'outline', 'rim', 'out+rim']) {
    const o = document.createElement('option');
    o.value = t; o.textContent = t;
    msel.append(o);
  }
  if (deps.state.heldMark) {msel.value = deps.state.heldMark;}
  hook.mark!(msel.value);
  msel.addEventListener('change', (): void => {
    deps.state.heldMark = msel.value;
    deps.saveState();
    hook.mark!(msel.value);
  });
  return msel;
}

// Mark color side - enemy scarlet / ally green / neutral white.
function mkSideSel(deps: AnimRailDeps, hook: AnimHook): HTMLSelectElement {
  const ssel = document.createElement('select');
  ssel.className = 'wsel';
  for (const t of ['enemy', 'ally', 'neutral']) {
    const o = document.createElement('option');
    o.value = t; o.textContent = t;
    ssel.append(o);
  }
  if (deps.state.heldSide) {ssel.value = deps.state.heldSide;}
  hook.side!(ssel.value);
  ssel.addEventListener('change', (): void => {
    deps.state.heldSide = ssel.value;
    deps.saveState();
    hook.side!(ssel.value);
  });
  return ssel;
}

export function paintAnimRail(deps: AnimRailDeps): void {
  animRail.innerHTML = '';
  const hook = deps.archiveGroup()?.userData.anims as AnimHook | undefined;
  if (!hook) {animRail.style.display = 'none'; return;}
  animRail.style.display = '';
  for (const s of ANIM_STATES) {
    const b = document.createElement('button');
    b.textContent = s;
    if (s === animSel) {b.classList.add('active');}
    b.addEventListener('click', (): void => { animSel = s; bindHeld = false; hook.set(s); paintAnimRail(deps); });
    animRail.append(b);
  }
  // Rest-pose button last - clears animSel, bones snap to the authored T.
  if (hook.bind) {
    const b = document.createElement('button');
    b.textContent = 'tpose';
    if (bindHeld) {b.classList.add('active');}
    b.addEventListener('click', (): void => { animSel = ''; bindHeld = true; hook.bind!(); paintAnimRail(deps); });
    animRail.append(b);
  }
  if (hook.weapon) {animRail.append(mkWeaponSel(deps, hook));}
  if (hook.team) {animRail.append(mkTeamSel(deps, hook));}
  if (hook.mark) {animRail.append(mkMarkSel(deps, hook));}
  if (hook.side) {animRail.append(mkSideSel(deps, hook));}
  appendScaleBtns(deps, hook.gib, 'pulverize');
  appendScaleBtns(deps, hook.gibJuicy, 'pulv juicy');
  if (hook.ragdoll) {
    const b = document.createElement('button');
    b.textContent = 'ragdoll';
    b.addEventListener('click', (): void => hook.ragdoll!());
    animRail.append(b);
  }
  if (hook.dir) {appendDirRow(deps, hook);}
}

// Full-scale + 0.1x preview buttons for a scale-taking hook.
function appendScaleBtns(deps: AnimRailDeps, fn: ((s: number) => void) | undefined, base: string): void {
  if (!fn) {return;}
  for (const [label, s] of [[base, 1], [`${base} 0.1x`, 0.1]] as const) {
    const b = document.createElement('button');
    b.textContent = label;
    b.addEventListener('click', (): void => fn(s));
    animRail.append(b);
  }
}

function appendDirRow(deps: AnimRailDeps, hook: AnimHook): void {
  const drow = document.createElement('div');
  drow.className = 'dirrow';
  for (const [label, [f, s]] of DIR_BTNS) {
    const b = document.createElement('button');
    b.textContent = label;
    b.disabled = label === '·';
    b.addEventListener('click', (): void => hook.dir!(f, s));
    drow.append(b);
  }
  animRail.append(drow);
}

