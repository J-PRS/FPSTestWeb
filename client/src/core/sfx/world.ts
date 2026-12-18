import * as THREE from 'three';
import {audio, type LoopHandle, type PositionalLoop} from '../audio.js';
import { ctx, play, osc, sample, layer, noise } from './util.js';

// ---------------------------------------------------------------------------
// Continuous loops - persistent nodes driven per-frame from the game loop.



interface BowDrawLoop { set(frac: number, moving: number): void; stop(): void }
let loops: { wind: LoopHandle | null; ski: LoopHandle | null; skiTex: LoopHandle | null; jet: LoopHandle | null; bow: BowDrawLoop | null } | null = null;
// Samples land individually - one latch per loop so a slow jet_loop
// fetch can't strand the pack on the sawtooth while snow_amb was quick.
const realBound = { wind: false, skiTex: false, jet: false };
const _right = new THREE.Vector3();

// Pack pitch tracks chassis: light frames whine a touch brighter, heavy
// burns low. Rates double as osc-freq multipliers for the synth fallback.
const JET_RATE: Record<string, number> = { light: 1.05, medium: 1, heavy: 0.95 };
let jetCls = 'medium';

function jetLoop(cls: string): LoopHandle | null {
  // No synth stand-in: a 90Hz sawtooth reads as a lawnmower, worse than
  // silence. Null until the real sample lands - swapToRealSamples binds it.
  return audio.sampleLoop('jet_loop', JET_RATE[cls] ?? 1);
}

/** Structural player shape - avoids importing Player (cycle). */
interface LoopPlayer {
  vel: THREE.Vector3;
  jetting: boolean;
  skiing: boolean;
  /** Tier actually simming - a banked class swap only takes on respawn. */
  appliedClass?: string;
}

/** Longbow draw strain - fully procedural, per the odysseus-bow/GameSynth
 *  recipe research (user 2026-12-17: "strain building up pressure").
 *  Two layers tracking the charge as CONTINUOUS values, never clips:
 *  1. CREAK - bandpassed noise, pitch rising with tension (400->1200Hz,
 *     wood fibers tightening), gain following draw MOTION not position:
 *     a held draw is nearly silent because wood only creaks under stress
 *     CHANGE. The stick-slip stutter of real wood is honestly modeled -
 *     a second noise source lowpassed to ~18Hz drives the creak gain as
 *     an audio-rate modulator, so the creak crackles in irregular
 *     pulsing dips instead of hiss-smoothly.
 *  2. TENSION HUM - low triangle climbing 42->88Hz (a string's
 *     fundamental rises with sqrt(tension)), cubic gain ramp: inaudible
 *     early, pressing at full draw. The "pressure building" layer.
 *  The uncock reverse drives the same math for free - moving goes
 *  negative, |moving| creaks the relax exactly like the pull. */
function mkBowDrawLoop(): BowDrawLoop | null {
  const c = ctx();
  if (!c || !audio.noise) {return null;}
  const bus = audio.sfxBus; if (!bus) {return null;}
  // garjan creak model (docs.rs/garjan creak.rs, user 2026-12-17): wood
  // creak is NOT filtered noise - that read as wind. It is a low-freq
  // stick-slip OSCILLATION (wood stress: 25-105 Hz, pitch rising with
  // tension) exciting fixed resonant wood modes, noise only as texture.
  const creak = c.createGain(); creak.gain.value = 0; // the motion gate - all layers sum through here
  creak.connect(bus);
  // Stick-slip excitation: sawtooth at the slip frequency. Fast slip /
  // slow stick is what makes wood ratchet instead of hum.
  const saw = c.createOscillator();
  saw.type = 'sawtooth'; saw.frequency.value = 25;
  // Slip-timing jitter: lowpassed noise audio-rate onto the frequency -
  // chaotic slip intervals are the organic part (garjan: +/-5% per-sample
  // jitter on the phase advance).
  const jitSrc = c.createBufferSource();
  jitSrc.buffer = audio.noise; jitSrc.loop = true;
  const jitLp = c.createBiquadFilter();
  jitLp.type = 'lowpass'; jitLp.frequency.value = 6;
  const jitDepth = c.createGain(); jitDepth.gain.value = 4;
  jitSrc.connect(jitLp).connect(jitDepth).connect(saw.frequency);
  // Modal bank: fixed wood resonances (the body is the wood's, not the
  // excitation's) - parallel bandpasses, descending gains. This is what
  // separates "creak" from "saw wave": the same slip energy sounds like
  // a beam under stress instead of a synth.
  const sawPre = c.createGain(); sawPre.gain.value = 1;
  saw.connect(sawPre);
  const MODES: [freq: number, q: number, g: number][] = [
    [230, 6, 0.9],
    [540, 8, 0.55],
    [1050, 9, 0.3],
  ];
  const modeOuts: GainNode[] = [];
  for (const [freq, q, g] of MODES) {
    const bp = c.createBiquadFilter();
    bp.type = 'bandpass'; bp.frequency.value = freq; bp.Q.value = q;
    const gm = c.createGain(); gm.gain.value = g;
    sawPre.connect(bp).connect(gm).connect(creak);
    modeOuts.push(gm);
  }
  // Fiber texture: noise LOWPASSED to darkness (garjan shapes wood
  // noise at 250 Hz) at a fraction of the saw level - crackle filler,
  // never the body. Bright bandpassed noise was the wind read.
  const texSrc = c.createBufferSource();
  texSrc.buffer = audio.noise; texSrc.loop = true;
  texSrc.playbackRate.value = 0.7;
  const texLp = c.createBiquadFilter();
  texLp.type = 'lowpass'; texLp.frequency.value = 250;
  const texG = c.createGain(); texG.gain.value = 0.35;
  texSrc.connect(texLp).connect(texG).connect(creak);
  // String-stretch hum: recordings carry a faint rising mechanical hum
  // under the creak - quiet tension cue, not a payload layer.
  const hum = c.createOscillator();
  hum.type = 'triangle'; hum.frequency.value = 42;
  const humG = c.createGain(); humG.gain.value = 0;
  hum.connect(humG).connect(bus);
  saw.start(); jitSrc.start(); texSrc.start(); hum.start();
  let alive = true;
  return {
    set: (frac, moving): void => {
      if (!alive) {return;}
      const t = c.currentTime;
      if (frac <= 0) {
        creak.gain.setTargetAtTime(0, t, 0.025);
        humG.gain.setTargetAtTime(0, t, 0.03);
        return;
      }
      const move = Math.min(1, Math.abs(moving) * 0.9);
      // Speed gates amplitude, tension gates pitch - held draw is silent
      // because wood only creaks under stress CHANGE (garjan speed param).
      const level = move * (0.02 + 0.14 * frac * frac);
      creak.gain.setTargetAtTime(level, t, 0.03);
      // Slip pitch rises with tension: 25 Hz lazy groan -> 105 Hz stressed crackle.
      saw.frequency.setTargetAtTime(25 + 80 * frac, t, 0.06);
      jitDepth.gain.setTargetAtTime(2 + 5 * frac, t, 0.06); // more tension, wilder slip timing
      hum.frequency.setTargetAtTime(42 + 46 * frac, t, 0.08);
      humG.gain.setTargetAtTime(0.05 * frac * frac * frac + 0.003 * frac, t, 0.08);
    },
    stop: (): void => {
      if (!alive) {return;}
      alive = false;
      saw.stop(); jitSrc.stop(); texSrc.stop(); hum.stop();
      saw.disconnect(); jitSrc.disconnect(); texSrc.disconnect(); hum.disconnect();
      jitLp.disconnect(); jitDepth.disconnect(); texLp.disconnect(); texG.disconnect();
      sawPre.disconnect(); creak.disconnect(); humG.disconnect();
      for (const gm of modeOuts) {gm.disconnect();}
    },
  };
}

function ensureLoops(): NonNullable<typeof loops> {
  if (!loops) {
    loops = {
      // snow_amb is a real blizzard loop - the Tribes wind bed.
      // jet_loop is the actual Legions jetpack sample.
      wind: audio.sampleLoop('snow_amb') ?? audio.noiseLoop('bandpass', 900),
      // Scrape = continuous bandpass noise body; the footstep sample
      // layers underneath as granular crunch (a single 0.47s step
      // looped on its own just ticks - never reads as sliding).
      ski: audio.noiseLoop('bandpass', 900),
      skiTex: audio.sampleLoop('ski_scrape', 2.6),
      jet: jetLoop(jetCls),
      bow: mkBowDrawLoop(),
    };
  }
  return loops;
}

// Samples fetch async after unlock - swap each synth placeholder for the
// real recording as ITS buffer lands (the bank resolves per-file, so the
// old single latch could lock the sawtooth in when one fetch lagged).
// Build before stop so a failed rebuild keeps the synth playing.
function swapToRealSamples(): void {
  const l = loops;
  if (!l) {return;}
  const jetBuf = !realBound.jet && audio.sample('jet_loop') && audio.sampleLoop('jet_loop', JET_RATE[jetCls] ?? 1);
  if (jetBuf) { realBound.jet = true; l.jet?.stop(); l.jet = jetBuf; }
  const windBuf = !realBound.wind && audio.sample('snow_amb') && audio.sampleLoop('snow_amb');
  if (windBuf) { realBound.wind = true; l.wind?.stop(); l.wind = windBuf; }
  // ski_scrape is a snow-footstep sample - looped ~2.6x it reads as
  // crunching granular texture under the noise scrape, better than
  // filtered noise alone.
  const skiBuf = !realBound.skiTex && audio.sample('ski_scrape') && audio.sampleLoop('ski_scrape', 2.6);
  if (skiBuf) { realBound.skiTex = true; l.skiTex?.stop(); l.skiTex = skiBuf; }
}

/**
 * Per-frame audio state: listener pose + continuous loops (wind whistle by
 * airspeed, ski scrape, jetpack hum). Called from the game loop; safe before
 * the AudioContext unlocks.
 */
// Bow-draw drive state: the creak follows draw MOTION, so the rate is
// derived per frame from the probe delta. Loose jumps the probe to -1 -
// fast silence, the release snap owns the ear by then.
let bowPrevFrac = -1;
export function updateAudio(dt: number, player: LoopPlayer, camera: THREE.PerspectiveCamera, bowFrac = -1): void {
  if (!audio.ready) {return;}

  // Listener: camera position + its right axis drives cheap stereo pan
  _right.set(1, 0, 0).applyQuaternion(camera.quaternion);
  audio.updateListener(camera.position, _right, player.vel);

  // Respawn can land a banked class swap - rebuild the jet loop at the
  // new pitch (loops carry no live rate control, so swap the handle).
  const cls = player.appliedClass ?? 'medium';
  if (cls !== jetCls) {
    jetCls = cls;
    loops?.jet?.stop();
    if (loops) {loops.jet = jetLoop(cls);}
  }
  const l = ensureLoops();
  swapToRealSamples();

  const speed = player.vel.length();
  // Wind whistles with airspeed - THE Tribes sound. Never fully silent:
  // a desert has a base breeze even standing still.
  l.wind?.set(Math.min(0.28, 0.04 + speed / 160 * 0.24));
  // Ski scrape only when flagged - ground contact + speed gating lives
  // on the Player side so this just follows the flag. The floor keeps a
  // slow carve audible - the old pure-speed curve stayed inaudible until
  // ~60 m/s where it only matters at cap anyway.
  const skiGain = player.skiing ? Math.min(0.3, 0.04 + speed / 50 * 0.26) : 0;
  l.ski?.set(skiGain);
  l.skiTex?.set(skiGain * 0.6);
  l.jet?.set(player.jetting ? 0.55 : 0);

  // Longbow draw strain: frac straight from the server-shaped probe,
  // motion derived - the uncock reverse creaks too, for free.
  if (l.bow) {
    const moving = bowFrac >= 0 && bowPrevFrac >= 0 && dt > 0 ? (bowFrac - bowPrevFrac) / dt : 0;
    l.bow.set(bowFrac, moving);
    bowPrevFrac = bowFrac;
  }
}

/** Enemy telegraph/death sounds at world position. */
/** Warp beacon toss - quick electric chirp, rising. */
export function warpThrow(): void {
  const c = ctx();
  if (!c) {return;}
  const bus = audio.sfxBus; if (!bus) {return;}
  const g = c.createGain(); g.connect(bus);
  if (!play(g, 0.45, undefined, 1)) {return;}
  if (layer(g, [['shot_energy', 0.7, 1.5], ['hg_tick', 0.4, 2.2, undefined, 0.06]])) {return;}
  osc('sawtooth', 700, 2600, 0.14, 0.35, g);
}

/** Warp teleport - the money sound: discharge crack + whoosh collapse.
 *  Positional at the ARRIVAL point so distant warps read quiet. */
export function warpJump(pos: THREE.Vector3, emitVel?: THREE.Vector3): void {
  const c = ctx();
  if (!c) {return;}
  const inNode = audio.worldInput(pos, emitVel);
  if (!inNode) {return;}
  const g = c.createGain(); g.connect(inNode);
  try {
    if (!play(g, 0.8, inNode)) { audio.freeInput(inNode); return; }
    if (layer(g, [
      ['sparks', 0.9, 1.15, undefined, 0.2],
      ['shot_energy', 0.65, 0.8],
      ['dash2', 0.55, 1, undefined, 0.12],
      ['explosion_small', 0.4, 1.6, 3000, 0.15],
    ])) {return;}
    noise(0.2, 0.55, g, 'highpass', 2800, 5000);
    osc('sawtooth', 280, 2400, 0.22, 0.45, g);
    osc('sine', 140, 40, 0.3, 0.35, g); // sub-thump under the crack
  } finally { audio.emitterPitch = 1; }
}

/** Jump pad arming - a two-note "ready" chirp at the pad. Positional:
 *  you hear a stand's pad come live across the field, not in your ear. */
export function padArm(pos: THREE.Vector3, emitVel?: THREE.Vector3): void {
  const c = ctx();
  if (!c) {return;}
  const inNode = audio.worldInput(pos, emitVel);
  if (!inNode) {return;}
  const g = c.createGain(); g.connect(inNode);
  try {
    if (!play(g, 0.35, inNode)) { audio.freeInput(inNode); return; }
    if (layer(g, [['hg_tick', 0.7, 1.4], ['shot_energy', 0.4, 1.9, undefined, 0.07]])) {return;}
    osc('sine', 660, 1760, 0.14, 0.35, g);
  } finally { audio.emitterPitch = 1; }
}

// ---------------------------------------------------------------------------
// Remote player move audio - pooled positional loops so you HEAR a disc-
// jockey spooling up behind you, not just see dust. One jet+ski channel
// pair per remote, capped: beyond the cap only silent slots are evicted.
// The wire carries ski but no jet bit - jetting is inferred from a powered
// climb (vel.y past walking jump apex), same read as the remote animation.
// Callers gate on cloak/death upstream, so a cloaked jetter stays silent.
interface RemoteLoops { jet: PositionalLoop | null; ski: PositionalLoop | null; busy: boolean; cls: string; jetSynth: boolean; skiSynth: boolean; }
const remoteLoops = new Map<string, RemoteLoops>();
const REMOTE_LOOP_CAP = 6;

export function remoteMoveAudioGone(id: string): void {
  const l = remoteLoops.get(id);
  if (!l) {return;}
  l.jet?.stop(); l.ski?.stop();
  remoteLoops.delete(id);
}

function acquireRemoteLoops(id: string, cls: string): RemoteLoops | null {
  if (remoteLoops.size >= REMOTE_LOOP_CAP) {
    for (const [k, v] of remoteLoops) {
      if (!v.busy) { remoteMoveAudioGone(k); break; }
    }
    if (remoteLoops.size >= REMOTE_LOOP_CAP) {return null;}
  }
  const r = JET_RATE[cls] ?? 1;
  const jetReal = audio.sample('jet_loop') !== null;
  const skiReal = audio.sample('ski_scrape') !== null;
  const l: RemoteLoops = {
    // Silent until the recording lands - no sawtooth placeholder.
    jet: jetReal ? audio.worldLoop('sample', 'jet_loop', r) : null,
    ski: audio.worldLoop('sample', 'ski_scrape', 1.3) ?? audio.worldLoop('noise', 'bandpass', 2400),
    busy: false,
    cls,
    // Fetched async - a remote that jets before the bank lands gets the
    // sawtooth, which reads as a lawnmower. Flag it so the tick swaps in
    // the real recording once decoded instead of buzzing all session.
    jetSynth: !jetReal,
    skiSynth: !skiReal,
  };
  remoteLoops.set(id, l);
  return l;
}

// Late-arriving samples: swap the synth stand-ins like the local loops.
function swapLateSamples(l: RemoteLoops): void {
  if (l.jetSynth && audio.sample('jet_loop')) {
    const jet = audio.worldLoop('sample', 'jet_loop', JET_RATE[l.cls] ?? 1);
    if (jet) { l.jetSynth = false; l.jet?.stop(); l.jet = jet; }
  }
  if (l.skiSynth && audio.sample('ski_scrape')) {
    const ski = audio.worldLoop('sample', 'ski_scrape', 1.3);
    if (ski) { l.skiSynth = false; l.ski?.stop(); l.ski = ski; }
  }
}

// Acquire-or-null the loop set, re-acquiring across a tier change -
// respawned into a new tier the pack pitch follows the chassis.
function remoteLoopsFor(id: string, jetting: boolean, skiing: boolean, cls: string): RemoteLoops | null {
  let l = remoteLoops.get(id) ?? ((jetting || skiing) ? acquireRemoteLoops(id, cls) : null);
  if (l && l.cls !== cls) { remoteMoveAudioGone(id); l = (jetting || skiing) ? acquireRemoteLoops(id, cls) : null; }
  return l;
}

export function remoteMoveAudio(id: string, pos: THREE.Vector3, jetting: boolean, skiing: boolean, vel: THREE.Vector3, cls = 'medium'): void {
  const speed = vel.length();
  if (!audio.ready) {return;}
  const l = remoteLoopsFor(id, jetting, skiing, cls);
  if (!l) {return;}
  swapLateSamples(l);
  l.busy = jetting || skiing;
  l.jet?.setPos(pos, vel); l.jet?.set(jetting ? 0.45 : 0);
  l.ski?.setPos(pos, vel); l.ski?.set(skiing ? Math.min(0.24, 0.035 + speed / 50 * 0.2) : 0);
}

type CueKind = 'pounce' | 'skitter' | 'splat' | 'dart' | 'zap' | 'launch' | 'die' | 'hit' | 'rustle' | 'squawk';

export function enemyCue(pos: THREE.Vector3, kind: CueKind, emitVel?: THREE.Vector3): void {
  const c = ctx();
  if (!c) {return;}
  const inNode = audio.worldInput(pos, emitVel);
  if (!inNode) {return;}
  const g = c.createGain(); g.connect(inNode);
  try {
    if (!play(g, 0.4, inNode)) { audio.freeInput(inNode); return; }
    CUES[kind](g);
  } finally { audio.emitterPitch = 1; }
}

// Crawler landing: chitin tick-rattle + short hiss + soft leg thud - 
// insectoid, not a monster bellow
function cueSkitter(g: GainNode): void {
  if (sample('hg_tick', g, 0.55, 1.9)) {
    sample('hg_tick', g, 0.45, 2.3, undefined, undefined, 0.035);
    sample('hg_tick', g, 0.35, 1.6, undefined, undefined, 0.075);
    sample('sparks', g, 0.3, 1.8, 4000, 0.15, 0.02);
    sample('punch', g, 0.25, 1.4, 900, 0.05);
    return;
  }
  for (let i = 0; i < 3; i += 1) {noise(0.02, 0.3, g, 'highpass', 4000 - i * 800, 5000);}
  noise(0.1, 0.25, g, 'bandpass', 3500, 5000, 3);
}

// Crawler death: wet pop + squelch, not an alien roar
function cueSplat(g: GainNode): void {
  if (sample('impact', g, 0.7, 0.8)) {
    sample('punch', g, 0.5, 0.6, 600, 0.12, 0.02);
    noise(0.14, 0.3, g, 'lowpass', 900, 150);
    return;
  }
  noise(0.12, 0.5, g, 'lowpass', 1000, 150);
  osc('sine', 160, 50, 0.1, 0.4, g);
}

function cuePounce(g: GainNode): void {
  if (sample('monster1', g, 0.7)) {return;}
  osc('sawtooth', 400, 900, 0.15, 0.45, g);
}

function cueDart(g: GainNode): void {
  if (sample('monster2', g, 0.6, 1.4)) {return;}
  noise(0.25, 0.55, g, 'bandpass', 1500, 3000, 2);
}

function cueZap(g: GainNode): void {
  if (sample('sparks', g, 0.8)) {return;}
  osc('sawtooth', 1800, 400, 0.12, 0.45, g);
}

function cueLaunch(g: GainNode): void {
  if (sample('missile', g, 0.8)) {return;}
  noise(0.3, 0.6, g, 'bandpass', 300, 1200);
}

function cueDie(g: GainNode): void {
  if (sample(`alien_die${1 + Math.floor(Math.random() * 3)}`, g, 0.8)) {return;}
  noise(0.3, 0.5, g, 'lowpass', 1500, 200);
  osc('square', 300, 60, 0.2, 0.35, g);
}

// Brush breaking apart: 3-4 dry snap ticks + a short papery crunch - 
// a tumbleweed should crackle, not squeal
function cueRustle(g: GainNode): void {
  if (sample('hg_tick', g, 0.5, 1.1)) {
    sample('hg_tick', g, 0.4, 0.9, undefined, undefined, 0.03);
    sample('hg_tick', g, 0.35, 1.4, undefined, undefined, 0.07);
    sample('punch', g, 0.2, 2, 1400, 0.04);
    noise(0.1, 0.22, g, 'highpass', 2600, 3500);
    return;
  }
  for (let i = 0; i < 3; i += 1) {noise(0.02, 0.28, g, 'highpass', 3200 - i * 600, 4500);}
  noise(0.12, 0.2, g, 'bandpass', 2400, 4000, 2);
}

// Bird death: short raucous screech (pitched monster bark) + wing
// thrash - dying wildlife, not a monster roar
function cueSquawk(g: GainNode): void {
  if (sample('monster2', g, 0.4, 2.4, undefined, 0.25)) {
    noise(0.16, 0.3, g, 'bandpass', 2800, 5000, 2);
    sample('hg_tick', g, 0.3, 0.8, undefined, undefined, 0.1);
    return;
  }
  osc('sawtooth', 1600, 500, 0.2, 0.5, g);
  noise(0.18, 0.3, g, 'bandpass', 2500, 4500, 2);
}

function cueHit(g: GainNode): void {
  if (sample('sparks', g, 0.5, 1.3)) {return;}
  noise(0.08, 0.35, g, 'highpass', 2000, 3000);
}

const CUES: Record<CueKind, (g: GainNode) => void> = {
  pounce: cuePounce,
  skitter: cueSkitter,
  splat: cueSplat,
  dart: cueDart,
  zap: cueZap,
  launch: cueLaunch,
  die: cueDie,
  hit: cueHit,
  rustle: cueRustle,
  squawk: cueSquawk,
};