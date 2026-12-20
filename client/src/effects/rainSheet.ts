import * as THREE from 'three';

/** Scrolling-texture shell rain - the GPU Gems precipitation idiom:
 *  nested camera-following cylinders painted with a streak texture,
 *  scrolled downward per layer. Constant cost at any intensity (3 draw
 *  calls, zero per-frame CPU beyond a texture offset), and the streaks
 *  read as rain where dot particles read as snow. Layered radii scroll
 *  at different speeds for free parallax. */

interface RainLayer {
  mesh: THREE.Mesh;
  tex: THREE.Texture;
  speed: number; // uv per second
  baseOpacity: number;
}

function streakTexture(seed: number): THREE.Texture {
  const S = 256;
  const cv = document.createElement('canvas');
  cv.width = S; cv.height = S;
  const ctx = cv.getContext('2d')!;
  ctx.clearRect(0, 0, S, S);
  // Streaks: thin slightly-diagonal verticals, alpha varied per drop.
  //  Both axes wrap (draw the wrapped copy) so the scroll never seams.
  let rng = seed >>> 0;
  const rand = (): number => { rng = (rng * 1664525 + 1013904223) >>> 0; return rng / 0xFFFFFFFF; };
  const N = 70;
  for (let i = 0; i < N; i += 1) {
    const x = rand() * S;
    const y = rand() * S;
    const len = 14 + rand() * 30;
    const slant = 1.5 + rand() * 2.5; // px of x drift over the drop - the summer-rain diagonal
    const w = 0.7 + rand() * 0.9;
    const a = 0.14 + rand() * 0.3;
    const draw = (ox: number, oy: number): void => {
      const grad = ctx.createLinearGradient(x + ox, y + oy, x + slant + ox, y + len + oy);
      grad.addColorStop(0, 'rgba(190,205,235,0)');
      grad.addColorStop(0.35, `rgba(190,205,235,${a})`);
      grad.addColorStop(1, `rgba(215,228,248,${a * 0.85})`);
      ctx.strokeStyle = grad;
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.moveTo(x + ox, y + oy);
      ctx.lineTo(x + slant + ox, y + len + oy);
      ctx.stroke();
    };
    for (const ox of [0, -S, S]) {
      for (const oy of [0, -S, S]) { draw(ox, oy); }
    }
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

const LAYERS: { r: number; h: number; repX: number; repY: number; speed: number; opacity: number }[] = [
  { r: 7, h: 16, repX: 5, repY: 1.6, speed: 1.9, opacity: 0.55 },
  { r: 15, h: 22, repX: 7, repY: 1.8, speed: 1.4, opacity: 0.42 },
  { r: 28, h: 30, repX: 9, repY: 2.0, speed: 1.0, opacity: 0.3 },
];

export class RainSheet {
  private layers: RainLayer[] = [];
  private group = new THREE.Group();
  private intensity = 0;
  private active = true;

  constructor(scene: THREE.Scene) {
    LAYERS.forEach((cfg, i) => {
      const tex = streakTexture(1337 + i * 7919);
      tex.repeat.set(cfg.repX, cfg.repY);
      const mat = new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        side: THREE.DoubleSide,
        fog: false,
      });
      const geo = new THREE.CylinderGeometry(cfg.r, cfg.r * 0.92, cfg.h, 24, 1, true);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.frustumCulled = false;
      mesh.renderOrder = 998; // weather layer - after world, before hud-less vfx
      this.group.add(mesh);
      this.layers.push({ mesh, tex, speed: cfg.speed, baseOpacity: cfg.opacity });
    });
    this.group.visible = false;
    scene.add(this.group);
  }

  setIntensity(v: number): void {
    this.intensity = v;
    for (const l of this.layers) {
      (l.mesh.material as THREE.MeshBasicMaterial).opacity = l.baseOpacity * Math.min(1.6, v);
    }
  }

  setActive(on: boolean): void { this.active = on; }

  update(dt: number, camPos: THREE.Vector3, _terrain?: unknown): void {
    const on = this.active && this.intensity > 0;
    this.group.visible = on;
    if (!on) {return;}
    this.group.position.copy(camPos);
    for (const l of this.layers) {
      l.tex.offset.y = (l.tex.offset.y + dt * l.speed) % 1;
    }
  }
}
