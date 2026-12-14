// ttslab - click-to-play board for the VGS robot voice: every canon line
// in the shared tree as a grid button, plus SAM voice-parameter controls
// (pitch/speed/mouth/throat) riding the real radio FX chain, so what you
// hear is what players hear.
import { speakVgs, speakVgsTest } from './core/tts.js';
import { TREE, type VgsNode } from '../../shared/vgsTree.js';

const root = document.getElementById('board')!;
const params = { pitch: 64, speed: 72, mouth: 128, throat: 128 };
let custom = false;

function walk(node: Record<string, VgsNode>, chord: string, out: { chord: string; line: string }[]): void {
  for (const [k, n] of Object.entries(node)) {
    if ('line' in n) {out.push({ chord: `V${chord}${k}`, line: n.line });}
    else {walk(n.children, `${chord}${k}`, out);}
  }
}
const lines: { chord: string; line: string }[] = [];
walk(TREE, '', lines);
lines.sort((a, b) => a.chord.localeCompare(b.chord));

for (const { chord, line } of lines) {
  const b = document.createElement('button');
  b.className = 'play';
  b.innerHTML = `<b>${chord}</b> ${line}`;
  b.addEventListener('click', (): void => {
    if (custom) {speakVgsTest(line, params);}
    else {speakVgs(line, 'ttslab');}
  });
  root.append(b);
}

// Voice controls: presets from the casting table + custom sliders.
const cast = document.getElementById('cast')!;
const VOICES: [string, typeof params][] = [
  ['stock', { pitch: 64, speed: 72, mouth: 128, throat: 128 }],
  ['low buzz', { pitch: 48, speed: 74, mouth: 150, throat: 110 }],
  ['reedy', { pitch: 82, speed: 70, mouth: 110, throat: 150 }],
  ['throaty', { pitch: 56, speed: 78, mouth: 128, throat: 170 }],
  ['tinny', { pitch: 90, speed: 80, mouth: 140, throat: 120 }],
  ['gravelpit', { pitch: 40, speed: 66, mouth: 160, throat: 140 }],
  ['clipped', { pitch: 72, speed: 76, mouth: 100, throat: 100 }],
  ['wide mouth', { pitch: 60, speed: 70, mouth: 170, throat: 128 }],
];
for (const [label, v] of VOICES) {
  const b = document.createElement('button');
  b.textContent = label;
  b.addEventListener('click', (): void => {
    custom = true;
    Object.assign(params, v);
    for (const k of ['pitch', 'speed', 'mouth', 'throat'] as const) {
      (document.getElementById(k) as HTMLInputElement).value = String(v[k]);
      (document.getElementById(`${k}v`)!).textContent = String(v[k]);
    }
    speakVgsTest('Shazbot!', params);
  });
  cast.append(b);
}
for (const k of ['pitch', 'speed', 'mouth', 'throat'] as const) {
  const inp = document.getElementById(k) as HTMLInputElement;
  inp.addEventListener('input', (): void => {
    custom = true;
    params[k] = Number(inp.value);
    document.getElementById(`${k}v`)!.textContent = inp.value;
  });
}
(document.getElementById('test')!).addEventListener('click', (): void => {
  speakVgsTest((document.getElementById('text') as HTMLInputElement).value || 'Shazbot!', params);
});
