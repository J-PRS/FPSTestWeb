import * as THREE from 'three';
import { UNGRADE_GLSL } from '../core/gradeGlsl.js';
import type { AtmosphereSpec } from '../../../shared/mapSpec.js';

// Procedural volumetric sky - the _scratch/skyvol.html workshop shader
// ported onto the AtmosphericSky interface so the two are swappable at
// construction time (scene.ts, ?sky=vol / fps-sky setting). Differences
// from the analytic sky: true slab-raymarched cumulus (billow multifractal
// density, Nubis height envelope, Beer-Powder lighting, analytical step
// integration so low step counts stay correct), cirrus wisps, a visible
// sun disc, and a cobalt/azure gradient with hue rotation. The horizon
// seam converges to the terrain fog color exactly like the analytic sky,
// so the fog melt is preserved in both modes.
//
// Cost note: the cloud march is the most expensive sky we have (steps x
// density evaluations, each with 3D noise + a short light march). It is
// the OPTIONAL tier - the analytic sky stays the default fallback for
// weak hardware, and skysteps trades quality for cost within this mode.

const vertexShader = /* glsl */`
  varying vec3 vDir;
  void main() {
    vDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const fragmentShader = /* glsl */`
  varying vec3 vDir;
  uniform vec3 fogColor;
  uniform vec3 horizonColor;
  uniform vec3 sunPosition;   // world-space sun position (direction only)
  uniform float coverage;     // cloud coverage dial 0..1
  uniform float marchSteps;   // primary raymarch steps
  uniform float cloudTime;    // wind drift clock
  uniform float palette;      // 0 = golden, 1 = azure

  #define SLAB_BOT 1100.0
  #define SLAB_TOP 2600.0
  ${UNGRADE_GLSL}

  // ---------- noise ----------
  float hash13(vec3 p3){
    p3 = fract(p3 * 0.1031);
    p3 += dot(p3, p3.zyx + 31.32);
    return fract((p3.x + p3.y) * p3.z);
  }
  float hash12(vec2 p){
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
  float vnoise2(vec2 p){
    vec2 i = floor(p), f = fract(p);
    vec2 u = f*f*(3.0-2.0*f);
    float a = hash12(i);
    float b = hash12(i+vec2(1.,0.));
    float c = hash12(i+vec2(0.,1.));
    float d = hash12(i+vec2(1.,1.));
    return mix(mix(a,b,u.x), mix(c,d,u.x), u.y);
  }
  float fbm2(vec2 p, int oct){
    float v = 0.0, amp = 0.5;
    for(int i=0;i<6;i++){
      if(i>=oct) break;
      v += amp * vnoise2(p);
      p = p*2.03 + vec2(17.3, 9.1);
      amp *= 0.5;
    }
    return v;
  }
  float vnoise3(vec3 p){
    vec3 i = floor(p), f = fract(p);
    vec3 u = f*f*(3.0-2.0*f);
    float n000 = hash13(i);
    float n100 = hash13(i+vec3(1.,0.,0.));
    float n010 = hash13(i+vec3(0.,1.,0.));
    float n110 = hash13(i+vec3(1.,1.,0.));
    float n001 = hash13(i+vec3(0.,0.,1.));
    float n101 = hash13(i+vec3(1.,0.,1.));
    float n011 = hash13(i+vec3(0.,1.,1.));
    float n111 = hash13(i+vec3(1.,1.,1.));
    return mix(
      mix(mix(n000,n100,u.x), mix(n010,n110,u.x), u.y),
      mix(mix(n001,n101,u.x), mix(n011,n111,u.x), u.y), u.z);
  }
  float fbm3(vec3 p, int oct){
    float v = 0.0, amp = 0.55;
    for(int i=0;i<5;i++){
      if(i>=oct) break;
      v += amp * vnoise3(p);
      p = p*2.04 + vec3(13.7, 7.3, 5.1);
      amp *= 0.5;
    }
    return v;
  }
  // billow multifractal: abs() per octave makes puffy rounded lobes split
  // by sharp creases; weighting concentrates detail on the lobe tops -
  // the cauliflower primitive plain fbm lacks (Schneider's critique)
  float billow3(vec3 p, int oct){
    float sum = 0.0, amp = 0.5, weight = 1.0, norm = 0.0;
    for(int i=0;i<5;i++){
      if(i>=oct) break;
      float n = min(abs(vnoise3(p)*2.0 - 1.0)*1.4, 1.0);
      n = n * (2.0 - n);
      sum += amp * n * weight;
      norm += amp;
      weight = clamp(n*1.5, 0.0, 1.0);
      amp *= 0.5;
      p = p*2.04 + vec3(13.7, 7.3, 5.1);
    }
    return sum / max(norm, 1e-4);
  }

  // ---------- palettes ----------
  struct Palette {
    vec3 zenith, horizon, haze;
    vec3 sunTint, mie;
    vec3 cloudLit, cloudShadow, ambient;
    float sunI, mieK, mieI;
  };
  Palette pal(float preset){
    Palette P;
    if(preset < 0.5){
      P.zenith = vec3(0.216, 0.325, 0.573);
      P.horizon = vec3(0.976, 0.663, 0.451);
      P.haze = vec3(0.949, 0.671, 0.502);
      P.sunTint = vec3(1.0, 0.55, 0.28);
      P.mie = vec3(1.0, 0.72, 0.45);
      P.cloudLit = vec3(1.06, 0.86, 0.68);
      P.cloudShadow = vec3(0.55, 0.50, 0.62);
      P.ambient = vec3(0.45, 0.42, 0.55);
      P.sunI = 1.7; P.mieK = 900.0; P.mieI = 0.55;
    } else {
      // azure: violet-biased zenith (pure zero-red cobalt is eye-straining),
      // hue rotates down to pale warm cyan at the horizon
      P.zenith = vec3(0.062, 0.130, 0.560);
      P.horizon = vec3(0.400, 0.640, 0.860);
      P.haze = vec3(0.660, 0.795, 0.905);
      P.sunTint = vec3(1.0, 0.92, 0.78);
      P.mie = vec3(1.0, 0.95, 0.85);
      P.cloudLit = vec3(1.05, 1.03, 1.0);
      P.cloudShadow = vec3(0.58, 0.63, 0.75);
      P.ambient = vec3(0.55, 0.62, 0.75);
      P.sunI = 1.9; P.mieK = 1400.0; P.mieI = 0.40;
    }
    return P;
  }

  vec3 skyGrad(vec3 rd, vec3 sunDir, Palette P){
    float elev = max(rd.y, 0.0);
    vec3 col = mix(P.horizon, P.zenith, pow(elev, 0.22));
    float sunAmt = max(dot(rd, sunDir), 0.0);
    float spread = pow(sunAmt, 3.0) * pow(1.0 - elev, 2.0);
    col += P.sunTint * spread * 0.45;
    float halo = pow(sunAmt, P.mieK);
    col += P.mie * halo * P.mieI;
    float halo2 = pow(sunAmt, 90.0);
    col += P.mie * halo2 * P.mieI * 0.35;
    if(rd.y < 0.0){ col = mix(col, P.haze, clamp(-rd.y*8.0, 0.0, 1.0)); }
    return col;
  }
  vec3 sunDisc(vec3 rd, vec3 sunDir, Palette P){
    float c = dot(rd, sunDir);
    float disc = smoothstep(0.99965, 0.99985, c);
    vec3 tint = P.mie * vec3(1.0, 0.82, 0.62);
    return tint * disc * P.sunI;
  }

  // ---------- volumetric density ----------
  float coverageAt(vec2 xz){
    if(coverage < 0.05) return 0.0;
    vec2 w = xz + vec2(cloudTime*7.0, cloudTime*1.5); // wind drift
    float f = fbm2(w*0.00008 + vec2(3.1, 7.7), 3);
    float w2 = fbm2(w*0.00019 + vec2(9.2, 1.4), 2);
    float spread = clamp((f - 0.5)*2.6 + 0.5 + (w2 - 0.5)*0.7, 0.0, 1.0);
    return clamp(spread + (coverage - 0.5)*0.8, 0.0, 1.0);
  }
  float cloudDensity(vec3 p){
    float cov = coverageAt(p.xz);
    if(cov < 0.01) return 0.0;
    float hf = clamp((p.y - SLAB_BOT) / (SLAB_TOP - SLAB_BOT), 0.0, 1.0);
    // Nubis envelope: dense flat floor, billowing top
    float env = pow(hf, 1.2) * pow(1.0 - hf, 1.1) * 2.9;
    vec3 q = p * 0.0013;
    q.xz += vec2(cloudTime*0.010, cloudTime*0.002); // shape drift with wind
    float warp = fbm3(q*2.1 + vec3(0.0, p.y*0.001, 0.0), 2)*0.6;
    float shape = billow3(q + warp*0.35, 4);
    float base = shape * env * 2.05;
    float detail = fbm3(p*0.0052, 2);
    float dfade = clamp(1.0 - length(p.xz - cameraPosition.xz)/22000.0, 0.15, 1.0);
    base -= detail * (1.0 - base) * 0.18 * dfade;
    float dens = clamp((base - (1.0 - cov) - 0.12) / max(cov, 0.06), 0.0, 1.0)*0.92;
    return dens;
  }

  float lightTransmittance(vec3 p, vec3 sunDir){
    float stepL = 180.0;
    float acc = 0.0;
    for(int i=1;i<=2;i++){
      vec3 sp = p + sunDir * stepL * float(i);
      acc += cloudDensity(sp);
    }
    float beer = exp(-acc * stepL * 0.007);
    float powder = 1.0 - exp(-acc * stepL * 0.007 * 2.0);
    return max(beer * mix(1.0, powder, 0.6), 0.16);
  }

  vec4 marchClouds(vec3 ro, vec3 rd, vec3 sunDir, Palette P, out float cloudT){
    cloudT = 1e9;
    if(abs(rd.y) < 0.012) return vec4(0.0);
    float t0 = (SLAB_BOT - ro.y) / rd.y;
    float t1 = (SLAB_TOP - ro.y) / rd.y;
    float tmin = max(min(t0, t1), 0.0);
    float tmax = max(t0, t1);
    if(tmax <= tmin || tmin > 60000.0) return vec4(0.0);
    tmax = min(tmax, 60000.0);

    int N = int(marchSteps + 0.5);
    float segLen = (tmax - tmin) / float(N);
    float jitter = hash12(gl_FragCoord.xy + fract(cloudTime)*127.0) * segLen;
    float t = tmin + jitter;

    vec3 accCol = vec3(0.0);
    float trans = 1.0;
    float cosA = dot(rd, sunDir);
    float hg = 0.6 + 0.4 * pow(max(cosA, 0.0), 6.0) * 4.5;

    for(int i=0;i<64;i++){
      if(i >= N) break;
      if(trans < 0.03) break;
      vec3 p = ro + rd * (t + segLen*0.5);
      float dens = cloudDensity(p);
      if(dens > 0.003){
        float lightT = lightTransmittance(p, sunDir);
        float hInSlab = clamp((p.y - SLAB_BOT) / (SLAB_TOP - SLAB_BOT), 0.0, 1.0);
        vec3 ambient = mix(P.cloudShadow, P.cloudLit*0.55, hInSlab) * 0.95;
        ambient *= 1.0 - dens*0.45;
        vec3 sunC = P.cloudLit * lightT * hg * 1.1;
        vec3 stepCol = (ambient * 1.25 + sunC) * 0.62;
        // analytical integration over the step: brightness no longer
        // depends on step count, so the low-steps tier stays correct
        float sigma = dens * 0.016;
        float stepTrans = exp(-sigma * segLen);
        float integ = (1.0 - stepTrans) / max(sigma, 1e-5);
        accCol += trans * stepCol * sigma * integ;
        trans *= stepTrans;
        if(cloudT > 1e8) cloudT = t;
      }
      t += segLen;
    }
    return vec4(accCol, 1.0 - trans);
  }

  void main(){
    vec3 rd = normalize(vDir);
    vec3 sunDir = normalize(sunPosition);
    Palette P = pal(palette);
    vec3 ro = cameraPosition;

    vec3 col = skyGrad(rd, sunDir, P) + sunDisc(rd, sunDir, P);

    float cloudT;
    vec4 cl = marchClouds(ro, rd, sunDir, P, cloudT);

    // distant clouds melt into atmosphere - and the melt uses the terrain
    // fog color so cloud deck, sky and fogged ground share one seam
    float hazeF = cloudT > 1e8 ? 1.0 : 1.0 - exp(-cloudT * 0.000022);
    vec3 hazeCol = mix(P.haze, fogColor, 0.55);
    vec3 cloudCol = mix(cl.rgb, hazeCol, hazeF * 0.8);
    col = mix(col, cloudCol, clamp(cl.a, 0.0, 1.0));

    // cirrus: thin high-altitude wisps in large patches
    if(rd.y > 0.02){
      float ct = (9500.0 - ro.y) / max(rd.y, 0.02);
      if(ct < 90000.0){
        vec2 cuv = (ro + rd*ct).xz * 0.00035;
        float cir = fbm2(vec2(cuv.x*0.55, cuv.y*1.9) + vec2(11.0 + cloudTime*0.004, 3.0), 4);
        cir = smoothstep(0.52, 0.78, cir);
        float cir2 = fbm2(vec2(cuv.x*0.9, cuv.y*5.0) + vec2(4.0, 17.0), 3);
        cir2 = smoothstep(0.55, 0.85, cir2);
        float cptch = fbm2(cuv*0.22 + vec2(7.0, 13.0), 2);
        cptch = smoothstep(0.42, 0.72, cptch);
        float cirA = clamp(cir*0.75 + cir2*0.35, 0.0, 1.0) * 0.20 * cptch;
        cirA *= smoothstep(0.02, 0.12, rd.y);
        float fwd = pow(max(dot(rd, sunDir), 0.0), 4.0);
        vec3 cirCol = mix(P.cloudLit, P.mie, 0.35) * (1.05 + fwd*0.8);
        col = mix(col, cirCol, cirA * (1.0 - cl.a));
      }
    }
    // faint zenith stars in daytime - the stylized high-atmosphere cheat
    if(rd.y > 0.35){
      vec2 sg = floor(rd.xz/(rd.y*0.012));
      float sh = fract(sin(dot(sg, vec2(12.9898, 78.233)))*43758.5453);
      if(sh > 0.9985){
        float star = smoothstep(0.35, 0.65, rd.y) * (1.0 - cl.a);
        col += vec3(0.9, 0.95, 1.0) * star * 0.35;
      }
    }
    // micro-variation so the gradient never reads as a mathematical ramp
    col *= 1.0 + (fbm2(rd.xz/max(rd.y,0.15)*2.0, 2) - 0.5) * 0.045;

    // horizon convergence: h=0 is exactly the terrain fog color so fogged
    // ground meets the sky color-for-color (same contract as the analytic
    // sky); the painted horizon tint owns the band just above it
    vec3 haze = mix(fogColor, horizonColor, smoothstep(0.0, 0.05, rd.y));
    col = mix(haze, col, smoothstep(0.0, 0.2, rd.y));

    // soft knee + lift, then the Vault80-style desat: saturated spectral
    // blue is eye-straining, every production sky grade pulls it back
    col = col / (1.0 + col*0.30);
    col = pow(col, vec3(0.92));
    float lum = dot(col, vec3(0.299, 0.587, 0.114));
    col = mix(col, vec3(lum), 0.16);

    gl_FragColor = vec4(ungradeColor(clamp(col, 0.0, 1.0)), 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export interface ProceduralSkyParams {
  fogColor?: THREE.Color;
  coverage?: number;
  marchSteps?: number;
  palette?: number; // 0 golden, 1 azure
}

export class ProceduralSky {
  private mesh: THREE.Mesh;
  private material: THREE.ShaderMaterial;
  private sunPosition: THREE.Vector3;
  private timeOfDay = 0.5;
  private sunAzimuth = 0;
  private time = 0;

  constructor(scene: THREE.Scene, params: ProceduralSkyParams = {}) {
    const geometry = new THREE.SphereGeometry(4000, 64, 32);
    this.sunPosition = new THREE.Vector3(0, 1, 0);
    const fog = params.fogColor ?? new THREE.Color(0xBB_D0_E8);

    this.material = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: {
        sunPosition: { value: this.sunPosition },
        fogColor: { value: fog.clone() },
        horizonColor: { value: fog.clone() },
        coverage: { value: params.coverage ?? 0.3 },
        marchSteps: { value: params.marchSteps ?? 32 },
        cloudTime: { value: 0 },
        palette: { value: params.palette ?? 1 },
      },
      side: THREE.BackSide,
      depthWrite: false,
    });

    this.mesh = new THREE.Mesh(geometry, this.material);
    this.mesh.name = '__sky'; // same tag as the analytic sky - baked skyboxes hide it, spec tuning finds it
    this.mesh.userData.sky = this;
    scene.add(this.mesh);

    this.setTimeOfDay(0.38);
  }

  /** Interface-compatible subset with AtmosphericSky: only the sun
   *  positioning is meaningful here - scattering multipliers (rayleigh,
   *  mie, turbidity) have no analog in this shader and are ignored. */
  setAtmosphere(params: AtmosphereSpec): void {
    if (params.timeOfDay !== undefined || params.sunAzimuth !== undefined) {
      this.setTimeOfDay(params.timeOfDay ?? this.timeOfDay, params.sunAzimuth ?? this.sunAzimuth);
    }
  }

  resetAtmosphere(): void {
    this.setTimeOfDay(0.38);
  }

  /** Same sun-position math as AtmosphericSky so the directional light,
   *  terrain shading and shadow frustum stay coherent whichever sky is
   *  mounted - the swap must not move the sun. */
  setTimeOfDay(t: number, azimuthDeg = this.sunAzimuth): void {
    this.timeOfDay = Math.max(0, Math.min(1, t));
    this.sunAzimuth = ((azimuthDeg % 360) + 360) % 360;
    const angle = (this.timeOfDay - 0.25) * Math.PI * 2;
    const az = (this.sunAzimuth * Math.PI) / 180;
    const sunDist = 1000;
    const horiz = Math.cos(angle);
    this.sunPosition.set(
      horiz * Math.cos(az) * sunDist,
      Math.sin(angle) * sunDist,
      horiz * Math.sin(az) * sunDist
    );
  }

  getSunPosition(): THREE.Vector3 {
    return this.sunPosition.clone();
  }

  getSunDirection(): THREE.Vector3 {
    return this.sunPosition.clone().normalize();
  }

  setFogColor(color: THREE.Color): void {
    this.material.uniforms.fogColor!.value.copy(color);
  }

  setHorizonColor(color: THREE.Color): void {
    this.material.uniforms.horizonColor!.value.copy(color);
  }

  isDay(): boolean {
    return this.timeOfDay > 0.25 && this.timeOfDay < 0.75;
  }

  followCamera(cameraPosition: THREE.Vector3): void {
    this.mesh.position.copy(cameraPosition);
  }

  /** Live tuning for the dev sky panel - uniforms only, no rebuild. */
  setTuning(coverage?: number, marchSteps?: number): void {
    if (coverage !== undefined) {this.material.uniforms.coverage!.value = coverage;}
    if (marchSteps !== undefined) {this.material.uniforms.marchSteps!.value = marchSteps;}
  }
  getTuning(): { coverage: number; marchSteps: number } {
    return {
      coverage: this.material.uniforms.coverage!.value as number,
      marchSteps: this.material.uniforms.marchSteps!.value as number,
    };
  }

  update(dt: number): void {
    this.time += dt;
    this.material.uniforms.cloudTime!.value = this.time;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}
