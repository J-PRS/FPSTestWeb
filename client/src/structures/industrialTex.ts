/**
 * industrialTex - procedural hull surfacing for base assets and gear.
 * One 256px canvas generated once at boot, shared by every material:
 * zero per-frame cost, no texture fetches, palette-neutral grayscale
 * so it multiplies cleanly over any hull color and fits every map.
 *
 * Layers: broad mottling (large-scale tonal variation), panel seams
 * with rivets (the machined-plate read), sparse scratches and edge
 * wear. Values stay near white - the map multiplies material color,
 * so mid-gray would halve every hull's brightness.
 */
import * as THREE from 'three';

let tex: THREE.CanvasTexture | null = null;

/** Tiny deterministic rng - the texture must be identical across
 *  clients because shell/wireframe positions are visual-only anyway,
 *  but stable output keeps screenshots comparable frame to frame. */
function mulberry(seed: number): () => number {
  let a = seed;
  return (): number => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function industrialTexture(): THREE.CanvasTexture {
  if (tex) {return tex;}
  const S = 256;
  const cv = document.createElement('canvas');
  cv.width = S; cv.height = S;
  const g = cv.getContext('2d')!;
  const rnd = mulberry(1337);

  // Base: near-white so material colors survive the multiply.
  g.fillStyle = '#F2F2F2';
  g.fillRect(0, 0, S, S);

  // Broad mottling: soft blotches at very low alpha - kills the flat
  // plastic look at distance without reading as noise.
  for (let i = 0; i < 90; i += 1) {
    const x = rnd() * S, y = rnd() * S, r = 14 + rnd() * 40;
    const v = 226 + Math.floor(rnd() * 24);
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, `rgba(${v},${v},${v},0.16)`);
    grad.addColorStop(1, 'rgba(242,242,242,0)');
    g.fillStyle = grad;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }

  // Panel seams: 4x4 plate grid, slight jitter so it reads stamped,
  // not printed. Dark thin lines, plus a light catch-line below for
  // the beveled-lip trick.
  const cell = S / 4;
  for (let i = 0; i <= 4; i += 1) {
    const jx = (rnd() - 0.5) * 3;
    const jy = (rnd() - 0.5) * 3;
    g.strokeStyle = 'rgba(120,120,120,0.55)';
    g.lineWidth = 1.4;
    g.beginPath(); g.moveTo(i * cell + jx, 0); g.lineTo(i * cell + jx, S); g.stroke();
    g.beginPath(); g.moveTo(0, i * cell + jy); g.lineTo(S, i * cell + jy); g.stroke();
    g.strokeStyle = 'rgba(255,255,255,0.5)';
    g.lineWidth = 1;
    g.beginPath(); g.moveTo(i * cell + jx + 1.6, 0); g.lineTo(i * cell + jx + 1.6, S); g.stroke();
    g.beginPath(); g.moveTo(0, i * cell + jy + 1.6); g.lineTo(S, i * cell + jy + 1.6); g.stroke();
  }

  // Rivets: one per panel corner neighborhood.
  for (let px = 0; px < 4; px += 1) {
    for (let py = 0; py < 4; py += 1) {
      for (const [cx, cy] of [[0.1, 0.1], [0.9, 0.1], [0.1, 0.9], [0.9, 0.9]] as const) {
        const x = (px + cx!) * cell + (rnd() - 0.5) * 4;
        const y = (py + cy!) * cell + (rnd() - 0.5) * 4;
        g.fillStyle = 'rgba(140,140,140,0.7)';
        g.beginPath(); g.arc(x, y, 1.6, 0, Math.PI * 2); g.fill();
        g.fillStyle = 'rgba(255,255,255,0.55)';
        g.beginPath(); g.arc(x - 0.6, y - 0.6, 0.8, 0, Math.PI * 2); g.fill();
      }
    }
  }

  // Scratches: sparse thin dark strokes, mostly short, random angles.
  g.strokeStyle = 'rgba(150,150,150,0.5)';
  for (let i = 0; i < 26; i += 1) {
    const x = rnd() * S, y = rnd() * S, a = rnd() * Math.PI, l = 4 + rnd() * 18;
    g.lineWidth = 0.7 + rnd() * 0.6;
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l);
    g.stroke();
  }

  tex = new THREE.CanvasTexture(cv);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 2;
  return tex;
}

/** Clone-ready Lambert with the industrial skin. `repeat` scales the
 *  plate grid to the part's size - big surfaces get more panels. */
export function industrialMat(color: number, repeat = 1): THREE.MeshLambertMaterial {
  const t = industrialTexture().clone();
  t.repeat.set(repeat, repeat);
  t.needsUpdate = true;
  return new THREE.MeshLambertMaterial({ color, map: t });
}
