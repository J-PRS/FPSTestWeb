import * as THREE from 'three';

/** GPU-driven particle rain: every drop's position is computed in the
 *  vertex shader purely from time, so the CPU does nothing per frame
 *  at any drop count (one draw call, ~800 points). This is the cheap
 *  correct answer for sparse summer rain - the earlier scrolling-shell
 *  idiom (GPU Gems, dense storm rain circa 2004) reads as a hollow
 *  cylinder sliding with the camera, which is exactly what it is.
 *  Drops live in a cylinder around the camera and wrap vertically:
 *  fall out the bottom, re-enter at the top, world-anchored in x/z so
 *  flying forward moves you THROUGH the rain instead of dragging it. */

const COUNT = 800;
const RADIUS = 22; // horizontal half-extent of the rain volume, metres
const HEIGHT = 30; // vertical extent; drops wrap over this
const FALL_SPEED = 13; // m/s - light summer rain, not a storm
const WIND_X = 2.2; // the summer-rain slant
const WIND_Z = 0.7;

const VERT = /* glsl */ `
uniform float uTime;
uniform vec3 uCamPos;
uniform float uPixelRatio;
attribute vec3 seed; // x/z: unit-square position, y: phase 0..1
varying float vFade;

void main() {
  // World-anchored x/z: the drop's horizontal position is fixed in
  //  world space modulo the volume, then re-centred on the camera, so
  //  lateral camera motion sweeps drops past instead of carrying them.
  float span = ${RADIUS.toFixed(1)} * 2.0;
  vec2 base = seed.xz * span + vec2(uTime * ${WIND_X.toFixed(2)}, uTime * ${WIND_Z.toFixed(2)});
  vec2 rel = mod(base - uCamPos.xz, span) - ${RADIUS.toFixed(1)};
  // Fall: phase-wrapped descent, height band relative to the camera so
  //  rain exists above and below the eye regardless of altitude.
  float fall = mod(seed.y * ${HEIGHT.toFixed(1)} + uTime * ${FALL_SPEED.toFixed(1)}, ${HEIGHT.toFixed(1)});
  float y = uCamPos.y + ${HEIGHT.toFixed(1)} * 0.5 - fall;
  vec3 world = vec3(uCamPos.x + rel.x, y, uCamPos.z + rel.y);
  vec4 mv = modelViewMatrix * vec4(world, 1.0);
  gl_Position = projectionMatrix * mv;
  float dist = max(0.1, -mv.z);
  gl_PointSize = clamp(38.0 / dist, 1.0, 22.0) * uPixelRatio;
  // Fade far drops into the fog instead of popping at the volume edge.
  vFade = 1.0 - smoothstep(${(RADIUS * 0.7).toFixed(1)}, ${(RADIUS * 1.35).toFixed(1)}, length(rel));
}
`;

const FRAG = /* glsl */ `
uniform float uOpacity;
varying float vFade;

void main() {
  // Streak sprite drawn in-shader: a thin vertical gradient, brighter
  //  toward the bottom (the drop head), nothing at the edges. Cheaper
  //  than a texture fetch and resolution-free.
  vec2 uv = gl_PointCoord - vec2(0.5);
  float thin = 1.0 - smoothstep(0.04, 0.16, abs(uv.x));
  float tall = smoothstep(0.5, 0.1, abs(uv.y));
  float head = smoothstep(-0.1, -0.45, uv.y) * 0.45 + 0.55;
  float a = thin * tall * head * uOpacity * vFade;
  if (a < 0.004) { discard; }
  gl_FragColor = vec4(0.72, 0.79, 0.92, a);
}
`;

export class RainSheet {
  private points: THREE.Points;
  private mat: THREE.ShaderMaterial;
  private intensity = 0;
  private active = true;
  private time = 0;

  constructor(scene: THREE.Scene) {
    const geo = new THREE.BufferGeometry();
    const seeds = new Float32Array(COUNT * 3);
    const pos = new Float32Array(COUNT * 3); // dummy - the shader owns position
    for (let i = 0; i < COUNT; i += 1) {
      seeds[i * 3] = Math.random();
      seeds[i * 3 + 1] = Math.random();
      seeds[i * 3 + 2] = Math.random();
    }
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('seed', new THREE.BufferAttribute(seeds, 3));
    this.mat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: {
        uTime: { value: 0 },
        uCamPos: { value: new THREE.Vector3() },
        uOpacity: { value: 0 },
        uPixelRatio: { value: Math.min(2, window.devicePixelRatio || 1) },
      },
      transparent: true,
      depthWrite: false,
      fog: false,
    });
    this.points = new THREE.Points(geo, this.mat);
    this.points.frustumCulled = false; // positions are shader-computed
    this.points.renderOrder = 998;
    this.points.visible = false;
    scene.add(this.points);
  }

  setIntensity(v: number): void {
    this.intensity = v;
    this.mat.uniforms.uOpacity.value = 0.55 * Math.min(1.6, v);
  }

  setActive(on: boolean): void { this.active = on; }

  update(dt: number, camPos: THREE.Vector3, _terrain?: unknown): void {
    const on = this.active && this.intensity > 0;
    this.points.visible = on;
    if (!on) {return;}
    this.time += dt;
    this.mat.uniforms.uTime.value = this.time;
    (this.mat.uniforms.uCamPos.value as THREE.Vector3).copy(camPos);
  }
}
