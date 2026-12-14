// soundlab - weapon sfx bench: audition layer recipes through the REAL game
// pipeline (same layer()/sample()/voice-cap path as sfx/weapons.ts), fired in
// bursts at the weapon's natural refire so a recipe is judged the way it is
// heard - 11 cracks a second, overlapping tails and all. Start: chaingun.
// Recipe rows: [sample, gain, rate?, lpf?, cutAfter?, delay?] - same tuple as
// SHOT_LAYERS. The textarea is the lab bench: edit, fire, iterate; presets
// are just starting points.
import { audio } from './core/audio.js';
import { ctx, play, layer, sample } from './core/sfx/util.js';

type Row = [name: string, gain: number, rate?: number, lpf?: number, cutAfter?: number, delay?: number, prob?: number];

const SYNTH_BASE: SynthParams = {
  snapGain: 0.35, crackFreq: 3200, crackEnd: 0.4, crackDecay: 0.009, crackGain: 0.5,
  crackQ: 0.9, bodyFreq: 170, bodyEnd: 0.3, bodyDecay: 0.055, bodyGain: 0.4,
  mechGain: 0.14, mechFreq: 4200, drive: 0.25, spread: 0.18,
};
const PRESETS: { name: string; desc: string; recipe: Row[] | SynthParams }[] = [
  {
    name: 'synth/crack v1',
    desc: 'procedural first pass - snap+downswept noise+sine thump+mech',
    recipe: { ...SYNTH_BASE },
  },
  {
    name: 'synth/heavy cal',
    desc: 'slower deeper sweep, more body - 30mm autocannon feel',
    recipe: { ...SYNTH_BASE, crackFreq: 2200, crackDecay: 0.014, bodyFreq: 120, bodyGain: 0.55, snapGain: 0.28 },
  },
  {
    name: 'synth/buzzsaw',
    desc: 'high fast crack, minimal body, more drive - smg/minigun',
    recipe: { ...SYNTH_BASE, crackFreq: 4200, crackDecay: 0.006, bodyGain: 0.25, drive: 0.45, snapGain: 0.42 },
  },
  {
    name: 'synth/popper',
    desc: 'short and dry, almost no body - toy-like contrast reference',
    recipe: { ...SYNTH_BASE, crackDecay: 0.005, bodyGain: 0.12, snapGain: 0.4, drive: 0.1 },
  },

  {
    name: 'chaingun/current',
    desc: 'exact in-game recipe - T2 crack + bolt-thump punch + faint tick',
    recipe: [
      ['shot_chaingun', 0.9, 1, undefined, 0.075],
      ['punch', 0.7, 0.55, 550, 0.09],
      ['hg_tick', 0.18, 1.6, 3000, 0.03],
    ],
  },
  {
    name: 'chaingun/raw sample',
    desc: 'naked shot_chaingun, no stack - what the bank gives for free',
    recipe: [['shot_chaingun', 0.9]],
  },
  {
    name: 'chaingun/no tick',
    desc: 'current minus the metal tick - is the tick earning its keep?',
    recipe: [
      ['shot_chaingun', 0.9, 1, undefined, 0.075],
      ['punch', 0.7, 0.55, 550, 0.09],
    ],
  },
  {
    name: 'chaingun/heavy bolt',
    desc: 'deeper slower slam - machinery over crack',
    recipe: [
      ['shot_chaingun', 0.85, 1, undefined, 0.075],
      ['punch', 0.9, 0.4, 400, 0.11],
      ['hg_tick', 0.18, 1.6, 3000, 0.03],
    ],
  },
  {
    name: 'chaingun/snapper',
    desc: 'pitched-up crack, tighter cut - SMG-adjacent',
    recipe: [
      ['shot_chaingun', 0.9, 1.3, undefined, 0.06],
      ['punch', 0.5, 0.7, 700, 0.07],
    ],
  },
  {
    name: 'chaingun/mid-heavy',
    desc: 'the old sputter school - slower crack, fat punch, for contrast',
    recipe: [
      ['shot_chaingun', 0.9, 0.8],
      ['punch', 0.8, 0.8],
    ],
  },
  {
    name: 'chaingun/rotary',
    desc: 'doubled crack slightly detuned - minigun wall-of-sound',
    recipe: [
      ['shot_chaingun', 0.7, 1, undefined, 0.07],
      ['shot_chaingun', 0.5, 1.12, undefined, 0.07, 0.012],
      ['punch', 0.6, 0.5, 500, 0.09],
    ],
  },
  // --- research-informed: CoD-style micro-stagger (mechanics 0ms, crack
  // +10ms, body +18ms) - transients never sum, punch comes from shape.
  {
    name: 'chaingun/staggered',
    desc: 'CoD anatomy: tick 0ms, crack +10ms, thump +18ms - peaks never stack',
    recipe: [
      ['hg_tick', 0.25, 1.6, 3000, 0.03],
      ['shot_chaingun', 0.85, 1, undefined, 0.07, 0.01],
      ['punch', 0.7, 0.55, 550, 0.09, 0.018],
    ],
  },
  {
    name: 'chaingun/staggered tight',
    desc: 'staggered + shorter crack cut, pitched up - midrange pain zone minimized',
    recipe: [
      ['hg_tick', 0.25, 1.8, 3000, 0.03],
      ['shot_chaingun', 0.85, 1.15, undefined, 0.055, 0.01],
      ['punch', 0.7, 0.55, 500, 0.08, 0.018],
    ],
  },
  {
    name: 'chaingun/sub-punch',
    desc: 'body lives in the sub zone (300hz lpf), crack quieter - weight not volume',
    recipe: [
      ['hg_tick', 0.2, 1.6, 3000, 0.03],
      ['shot_chaingun', 0.65, 1, undefined, 0.07, 0.01],
      ['punch', 0.85, 0.4, 300, 0.11, 0.018],
    ],
  },
  {
    name: 'chaingun/crisp-high',
    desc: 'crack pitched into the >8k crisp zone, thin body - bright not harsh?',
    recipe: [
      ['shot_chaingun', 0.85, 1.4, undefined, 0.05, 0.008],
      ['hg_tick', 0.22, 2.2, 3000, 0.025],
      ['punch', 0.5, 0.6, 450, 0.07, 0.016],
    ],
  },
  {
    name: 'chaingun/tails 1.5x overlap',
    desc: 'crack cut 135ms - half the shots overlap a tail, half stand alone',
    recipe: [
      ['hg_tick', 0.25, 1.6, 3000, 0.03],
      ['shot_chaingun', 0.85, 1, undefined, 0.135, 0.01],
      ['punch', 0.7, 0.55, 550, 0.09, 0.018],
    ],
  },
  {
    name: 'chaingun/tails 2x overlap',
    desc: 'crack cut 180ms = two tails always overlapping - glue or bed?',
    recipe: [
      ['hg_tick', 0.25, 1.6, 3000, 0.03],
      ['shot_chaingun', 0.85, 1, undefined, 0.18, 0.01],
      ['punch', 0.7, 0.55, 550, 0.09, 0.018],
    ],
  },
  {
    name: 'chaingun/tails 4x overlap',
    desc: 'crack cut 360ms = four overlapping - where the wall of noise starts',
    recipe: [
      ['hg_tick', 0.25, 1.6, 3000, 0.03],
      ['shot_chaingun', 0.85, 1, undefined, 0.36, 0.01],
      ['punch', 0.7, 0.55, 550, 0.09, 0.018],
    ],
  },
  // --- punch-probability: the sub-bed fix. Same staggered anatomy but
  // the body thump fires on a share of shots only - weight without wall.
  {
    name: 'chaingun/punch 40%',
    desc: 'staggered but punch on 40% of shots - sub bed broken, weight kept?',
    recipe: [
      ['hg_tick', 0.25, 1.6, 3000, 0.03],
      ['shot_chaingun', 0.85, 1, undefined, 0.07, 0.01],
      ['punch', 0.7, 0.55, 550, 0.09, 0.018, 0.4],
    ],
  },
  {
    name: 'chaingun/punch 25%',
    desc: 'even sparser body - does the weight survive at 1-in-4?',
    recipe: [
      ['hg_tick', 0.25, 1.6, 3000, 0.03],
      ['shot_chaingun', 0.85, 1, undefined, 0.07, 0.01],
      ['punch', 0.9, 0.5, 500, 0.09, 0.018, 0.25],
    ],
  },
  {
    name: 'audiogen/sharp',
    desc: 'RANKED BEST of Batch5: 16ms attack, 0% sub, 50% crack energy',
    recipe: [
      ['hg_tick', 0.25, 1.6, 3000, 0.03],
      ['lab_mg_sharp', 0.9, 1, undefined, 0.11, 0.01],
      ['punch', 0.6, 0.55, 500, 0.09, 0.018],
    ],
  },
  {
    name: 'audiogen/sharp punch40',
    desc: 'best crack + probability-thinned body - the full research stack',
    recipe: [
      ['hg_tick', 0.25, 1.6, 3000, 0.03],
      ['lab_mg_sharp', 0.9, 1, undefined, 0.11, 0.01],
      ['punch', 0.7, 0.55, 500, 0.09, 0.018, 0.4],
    ],
  },
  {
    name: 'audiogen/ac v4',
    desc: 'ranked #2: autocannon variation 4 (early attack, fast decay)',
    recipe: [
      ['hg_tick', 0.25, 1.6, 3000, 0.03],
      ['lab_mg_ac4', 0.9, 1, undefined, 0.12, 0.01],
      ['punch', 0.6, 0.55, 500, 0.09, 0.018],
    ],
  },
  // --- audiogen Batch5 one-shots (D:/STUFF/[AUDIOGEN]) - 1s sources,
  // cut to rate. Staggered anatomy applied to each crack character.
  {
    name: 'audiogen/meaty',
    desc: 'Batch5 meaty autocannon crack, staggered stack',
    recipe: [
      ['hg_tick', 0.25, 1.6, 3000, 0.03],
      ['lab_mg_meaty', 0.9, 1, undefined, 0.12, 0.01],
      ['punch', 0.6, 0.55, 500, 0.09, 0.018],
    ],
  },
  {
    name: 'audiogen/low-pitched',
    desc: 'Batch5 low-pitched autocannon - heavier caliber read',
    recipe: [
      ['hg_tick', 0.25, 1.6, 3000, 0.03],
      ['lab_mg_low', 0.9, 1, undefined, 0.13, 0.01],
      ['punch', 0.6, 0.55, 500, 0.09, 0.018],
    ],
  },
  {
    name: 'audiogen/autocannon',
    desc: 'Batch5 plain autocannon - the middle-of-road candidate',
    recipe: [
      ['hg_tick', 0.25, 1.6, 3000, 0.03],
      ['lab_mg_autocannon', 0.9, 1, undefined, 0.12, 0.01],
      ['punch', 0.6, 0.55, 500, 0.09, 0.018],
    ],
  },
  {
    name: 'audiogen/fast',
    desc: 'Batch5 fast machinegun - brighter smaller-caliber crack',
    recipe: [
      ['hg_tick', 0.25, 1.6, 3000, 0.03],
      ['lab_mg_fast', 0.9, 1, undefined, 0.1, 0.01],
      ['punch', 0.55, 0.6, 550, 0.08, 0.018],
    ],
  },
  {
    name: 'audiogen/standard',
    desc: 'Batch5 standard machinegun one-shot',
    recipe: [
      ['hg_tick', 0.25, 1.6, 3000, 0.03],
      ['lab_mg_standard', 0.9, 1, undefined, 0.11, 0.01],
      ['punch', 0.6, 0.55, 500, 0.09, 0.018],
    ],
  },
  {
    name: 'audiogen/explosive',
    desc: 'Batch5 explosive-energy - scifi bang, least realistic',
    recipe: [
      ['hg_tick', 0.25, 1.6, 3000, 0.03],
      ['lab_mg_explosive', 0.9, 1, undefined, 0.11, 0.01],
      ['punch', 0.6, 0.55, 500, 0.09, 0.018],
    ],
  },
  {
    name: 'chaingun/two-stage',
    desc: 'metal sear then cannon-ish thump - bolt-action machinery feel',
    recipe: [
      ['hg_clang', 0.3, 1.8, undefined, 0.05],
      ['shot_chaingun', 0.8, 1.05, undefined, 0.065, 0.01],
      ['thud_big', 0.55, 0.7, 600, 0.08, 0.02],
    ],
  },
];

// Bank browser - every sample a recipe can name. Click = naked audition.
const BANK = [
  'shot_chaingun', 'shot_cannon', 'shot_plasma', 'shot_energy', 'shot_laser',
  'shot_rocket', 'shot_shotgun', 'punch', 'thud_big', 'slam_thud', 'hg_tick',
  'hg_clang', 'sparks', 'explosion1', 'explosion2', 'explosion_small',
  'ricochet1', 'ricochet2', 'ricochet3', 'zap_loop', 'whistle',
];

// Audiogen Batch5 candidates - not in the prod preload bank, fetched
// on demand via loadExtra so only the lab pays for them.
const LAB_SAMPLES = [
  'lab_mg_meaty', 'lab_mg_low', 'lab_mg_autocannon',
  'lab_mg_fast', 'lab_mg_standard', 'lab_mg_explosive',
  'lab_mg_sharp', 'lab_mg_ac4',
];

const board = document.getElementById('board')!;
const recipeBox = document.getElementById('recipe') as HTMLTextAreaElement;
const status = document.getElementById('status')!;
const fireBtn = document.getElementById('fire') as HTMLButtonElement;
const jitterEl = document.getElementById('jitter') as HTMLInputElement;
const shotsEl = document.getElementById('shots') as HTMLInputElement;
const intervalEl = document.getElementById('interval') as HTMLInputElement;

let sel: HTMLButtonElement | null = null;

function unlock(): void {
  audio.unlock();
  audio.loadExtra(LAB_SAMPLES);
}

function readRecipe(): Row[] | SynthParams | null {
  try {
    const r = JSON.parse(recipeBox.value) as Row[] | SynthParams;
    if (Array.isArray(r) && r.length === 0) {throw new Error('empty');}
    return r;
  } catch {
    status.textContent = 'recipe json broken - fix and refire';
    return null;
  }
}

// --- procedural synthesis bench -----------------------------------------
// A gunshot crack is physically simple: a 2-5ms broadband snap, a shaped
// noise burst sweeping down (the muzzle blast), a pitch-dropping pressure
// thump, and mechanical clicks. Synthesized, every shot is unique noise -
// the repetition problem cannot exist. Params randomize per shot by
// 'spread'. JSON object in the textarea = synth params; array = layers.
export interface SynthParams {
  snapGain: number;    // initial 2ms broadband click
  crackFreq: number;   // noise bandpass center, swept down to crackEnd ratio
  crackEnd: number;
  crackDecay: number;  // seconds - KEEP under 10ms for crack, longer = zap
  crackGain: number;
  crackQ: number;
  bodyFreq: number;    // pitch-dropping sine thump
  bodyEnd: number;
  bodyDecay: number;
  bodyGain: number;
  mechGain: number;    // metallic click just before the crack
  mechFreq: number;
  drive: number;       // waveshaper aggression on the crack chain 0-1
  spread: number;      // per-shot randomization depth
}

interface NoiseShape {
  type: BiquadFilterType;
  f0: number;
  f1: number;
  q: number;
  peak: number;
}

function noiseBurst(c: BaseAudioContext, dest: AudioNode, t0: number, dur: number, shape: NoiseShape): void {
  const nb = audio.noise;
  if (!nb) {return;}
  const src = c.createBufferSource();
  src.buffer = nb;
  // Random offset into the 2s noise buffer - without this every shot is
  // literally the same waveform and the whole point of synth is lost.
  const off = Math.random() * Math.max(0, nb.duration - dur - 0.05);
  const filt = c.createBiquadFilter();
  filt.type = shape.type; filt.Q.value = shape.q;
  filt.frequency.setValueAtTime(shape.f0, t0);
  filt.frequency.exponentialRampToValueAtTime(Math.max(20, shape.f1), t0 + dur);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(shape.peak, t0 + 0.0015);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  src.connect(filt).connect(g).connect(dest);
  src.start(t0, off, dur + 0.02);
}

function driveCurve(amount: number): Float32Array<ArrayBuffer> {
  const n = 256;
  const curve = new Float32Array(n);
  const k = amount * 50;
  for (let i = 0; i < n; i += 1) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = Math.tanh(k * x) / Math.tanh(k);
  }
  return curve;
}

export function synthShot(p: SynthParams, dest: AudioNode): void {
  const c = ctx();
  if (!c) {return;}
  const t0 = c.currentTime + 0.008; // mech click leads the crack
  const s = (): number => 1 + (Math.random() - 0.5) * p.spread * 2;

  const crackOut: AudioNode = ((): AudioNode => {
    if (p.drive <= 0.01) {return dest;}
    const ws = c.createWaveShaper();
    ws.curve = driveCurve(p.drive);
    ws.connect(dest);
    return ws;
  })();

  // 1. snap: 2ms full-spectrum click - the supersonic transient itself
  noiseBurst(c, crackOut, t0, 0.0025, { type: 'highpass', f0: 4000, f1: 6000, q: 0.5, peak: p.snapGain * s() });
  // 2. crack: shaped noise burst, frequency swept down - the muzzle blast
  noiseBurst(c, crackOut, t0, p.crackDecay, {
    type: 'bandpass',
    f0: p.crackFreq * s(),
    f1: Math.max(200, p.crackFreq * p.crackEnd) * s(),
    q: p.crackQ,
    peak: p.crackGain * s(),
  });
  // 3. body: pressure thump - sine pitch-drop, the kick-drum membrane
  const o = c.createOscillator();
  const og = c.createGain();
  o.type = 'sine';
  o.frequency.setValueAtTime(p.bodyFreq * s(), t0);
  o.frequency.exponentialRampToValueAtTime(Math.max(30, p.bodyFreq * p.bodyEnd), t0 + p.bodyDecay);
  og.gain.setValueAtTime(0.0001, t0);
  og.gain.exponentialRampToValueAtTime(p.bodyGain * s(), t0 + 0.004);
  og.gain.exponentialRampToValueAtTime(0.0001, t0 + p.bodyDecay);
  o.connect(og).connect(dest);
  o.start(t0); o.stop(t0 + p.bodyDecay + 0.02);
  // 4. mech: bolt click leading by a few ms - the sear releasing
  noiseBurst(c, dest, c.currentTime, 0.004, {
    type: 'bandpass', f0: p.mechFreq * s(), f1: p.mechFreq * 0.7, q: 6, peak: p.mechGain * s(),
  });
}

/** One trigger pull through the same voice path as sfx shoot(). Array JSON
 *  = sample layer recipe; object JSON = synth params. */
function fireOnce(recipe: Row[] | SynthParams, jitter: number): void {
  const c = ctx();
  const bus = audio.sfxBus;
  if (!c || !bus) {return;}
  const g = c.createGain(); g.connect(bus);
  if (!play(g, 0.3, undefined, 1)) {return;}
  if (Array.isArray(recipe)) {
    if (!layer(g, recipe as Row[], jitter)) {
      status.textContent = 'samples still loading - click again in a second';
    }
  } else {
    synthShot(recipe as SynthParams, g);
  }
}

function burst(): void {
  unlock();
  const recipe = readRecipe();
  if (!recipe) {return;}
  const jitter = Number(jitterEl.value) / 100;
  const n = Number(shotsEl.value);
  const ms = Number(intervalEl.value);
  status.textContent = '';
  for (let i = 0; i < n; i += 1) {
    setTimeout((): void => fireOnce(recipe, jitter), i * ms);
  }
}

// Right-click a fire button to arm it: picking a preset then auto-plays
// that action, so A/B auditioning is one click per candidate. Persisted -
// the lab remembers your audition mode across sessions.
const armed = {
  burst: localStorage.getItem('soundlab.arm.burst') === '1',
  single: localStorage.getItem('soundlab.arm.single') === '1',
};
function arm(btn: HTMLButtonElement, key: 'burst' | 'single'): void {
  btn.style.borderColor = armed[key] ? '#7ddf7d' : '#55aaff';
  btn.addEventListener('contextmenu', (e): void => {
    e.preventDefault();
    armed[key] = !armed[key];
    localStorage.setItem(`soundlab.arm.${key}`, armed[key] ? '1' : '0');
    btn.style.borderColor = armed[key] ? '#7ddf7d' : '#55aaff';
    status.textContent = armed[key] ? `${btn.textContent} armed - presets auto-play` : 'disarmed';
  });
}

for (const p of PRESETS) {
  const b = document.createElement('button');
  b.className = 'play';
  b.innerHTML = `<b>${p.name}</b><span class="d">${p.desc}</span>`;
  b.addEventListener('click', (): void => {
    unlock();
    recipeBox.value = JSON.stringify(p.recipe, null, 1);
    if (sel) {sel.classList.remove('sel');}
    sel = b; b.classList.add('sel');
    status.textContent = 'loaded - FIRE when ready';
    if (armed.burst) {burst();}
    else if (armed.single) {
      const recipe = readRecipe();
      if (recipe) {fireOnce(recipe, Number(jitterEl.value) / 100);}
    }
  });
  board.append(b);
}

// Divider then the raw bank browser.
const div = document.createElement('div');
div.style.cssText = 'grid-column:1/-1;color:#9cf;padding:8px 0 2px;font-size:12px';
div.textContent = 'SAMPLE BANK - naked auditions for recipe building';
board.append(div);
for (const name of [...BANK, ...LAB_SAMPLES]) {
  const b = document.createElement('button');
  b.className = 'play';
  b.innerHTML = `<b>${name}</b>`;
  b.addEventListener('click', (): void => {
    unlock();
    const c = ctx();
    const bus = audio.sfxBus;
    if (!c || !bus) {return;}
    const g = c.createGain(); g.connect(bus);
    if (!play(g, 0.3, undefined, 1)) {return;}
    if (!sample(name, g, 0.9)) {status.textContent = 'still loading - retry in a second';}
  });
  board.append(b);
}

function syncFireLabel(): void {
  fireBtn.textContent = `FIRE x${shotsEl.value} @ ${intervalEl.value}ms`;
}
for (const el of [shotsEl, intervalEl]) {el.addEventListener('input', syncFireLabel);}
syncFireLabel();

for (const [el, out] of [['jitter', 'jitterv'], ['shots', 'shotsv'], ['interval', 'intervalv']] as const) {
  (document.getElementById(el) as HTMLInputElement).addEventListener('input', (e): void => {
    const v = (e.target as HTMLInputElement).value;
    document.getElementById(out)!.textContent = el === 'jitter' ? (Number(v) / 100).toFixed(2) : v;
    syncFireLabel();
  });
}

fireBtn.addEventListener('click', burst);
fireBtn.title = 'right-click to arm: presets auto-play the burst';
const fire1Btn = document.getElementById('fire1') as HTMLButtonElement;
fire1Btn.addEventListener('click', (): void => {
  unlock();
  const recipe = readRecipe();
  if (recipe) {fireOnce(recipe, Number(jitterEl.value) / 100);}
});
fire1Btn.title = 'right-click to arm: presets auto-play one shot';
arm(fireBtn, 'burst');
arm(fire1Btn, 'single');

// Load the current recipe so FIRE works before any preset click.
recipeBox.value = JSON.stringify(PRESETS[0].recipe, null, 1);
