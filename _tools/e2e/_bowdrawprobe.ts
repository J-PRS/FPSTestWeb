// bowdrawprobe.ts - render the bow-draw loop graph in an OfflineAudioContext
// and measure spectral character: creak = low pulsed modal energy, wind = flat broadband.
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';

const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core') as typeof import('puppeteer-core');
const CHROME = process.env.CHROME_PATH
  ?? ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome'].find((p) => existsSync(p));

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: true,
  args: ['--use-gl=angle', '--mute-audio', '--no-sandbox'],
});
const page = await browser.newPage();
page.on('pageerror', (e) => console.error('[pageerror]', e instanceof Error ? e.message : e));
const result = await page.evaluate(async () => {
  const sr = 44100; const secs = 2;
  const c = new OfflineAudioContext(1, sr * secs, sr);
  // noise buffer stand-in (white)
  const nb = c.createBuffer(1, sr, sr);
  const nd = nb.getChannelData(0);
  for (let i = 0; i < nd.length; i += 1) {nd[i] = Math.random() * 2 - 1;}
  const creak = c.createGain(); creak.gain.value = 0;
  creak.connect(c.destination);
  const saw = c.createOscillator();
  saw.type = 'sawtooth'; saw.frequency.value = 25;
  const jitSrc = c.createBufferSource(); jitSrc.buffer = nb; jitSrc.loop = true;
  const jitLp = c.createBiquadFilter(); jitLp.type = 'lowpass'; jitLp.frequency.value = 6;
  const jitDepth = c.createGain(); jitDepth.gain.value = 4;
  jitSrc.connect(jitLp).connect(jitDepth).connect(saw.frequency);
  const sawPre = c.createGain(); sawPre.gain.value = 1;
  saw.connect(sawPre);
  for (const [freq, q, g] of [[230, 6, 0.9], [540, 8, 0.55], [1050, 9, 0.3]] as const) {
    const bp = c.createBiquadFilter();
    bp.type = 'bandpass'; bp.frequency.value = freq; bp.Q.value = q;
    const gm = c.createGain(); gm.gain.value = g;
    sawPre.connect(bp).connect(gm).connect(creak);
  }
  const texSrc = c.createBufferSource(); texSrc.buffer = nb; texSrc.loop = true;
  texSrc.playbackRate.value = 0.7;
  const texLp = c.createBiquadFilter(); texLp.type = 'lowpass'; texLp.frequency.value = 250;
  const texG = c.createGain(); texG.gain.value = 0.35;
  texSrc.connect(texLp).connect(texG).connect(creak);
  saw.start(); jitSrc.start(); texSrc.start();
  // drive: mid draw ramping - frac 0.7, moving
  creak.gain.setTargetAtTime(0.1, 0, 0.03);
  saw.frequency.setTargetAtTime(25 + 80 * 0.7, 0, 0.06);
  const rendered = await c.startRendering();
  const d = rendered.getChannelData(0);
  // measurements: rms, crest factor (pulsed-ness), spectral centroid rough via zero-crossing rate
  let sum2 = 0; let peak = 0; let zc = 0;
  for (let i = 1; i < d.length; i += 1) {
    sum2 += d[i]! * d[i]!;
    peak = Math.max(peak, Math.abs(d[i]!));
    if ((d[i]! >= 0) !== (d[i - 1]! >= 0)) {zc += 1;}
  }
  const rms = Math.sqrt(sum2 / d.length);
  // band energies via crude Goertzel at mode freqs vs broadband
  const goertzel = (f: number): number => {
    const n = 4000; const k = Math.round((n * f) / sr);
    const w = (2 * Math.PI * k) / n;
    let s0 = 0; let s1 = 0; let s2v = 0;
    for (let i = 20_000; i < 20_000 + n; i += 1) {
      s0 = d[i]! + 2 * Math.cos(w) * s1 - s2v;
      s2v = s1; s1 = s0;
    }
    return Math.sqrt(s1 * s1 + s2v * s2v - 2 * Math.cos(w) * s1 * s2v) / n;
  };
  return {
    rms: +rms.toFixed(4),
    crest: +(peak / rms).toFixed(2),
    zcPerSec: Math.round(zc / secs),
    e230: +goertzel(230).toFixed(4),
    e540: +goertzel(540).toFixed(4),
    e1050: +goertzel(1050).toFixed(4),
    e4000: +goertzel(4000).toFixed(4),
  };
});
console.log(JSON.stringify(result));
await browser.close();
