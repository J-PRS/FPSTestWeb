import type * as THREE from 'three';
import { AtmosphericSky, type AtmosphericSkyParams } from './atmosphericSky.js';
import { ProceduralSky, type ProceduralSkyParams } from './proceduralSky.js';
import type { AtmosphereSpec } from '../../../shared/mapSpec.js';

// SkySwitcher - one object, two skies. Presents the exact AtmosphericSky
// interface to every consumer (gameLoop fog wiring, scene sun sync,
// mapAssets spec tuning) while owning both implementations and swapping
// which one is mounted in the scene. Only the active sky's mesh sits in
// the scene at any time - no double render cost, no '__sky' name
// collision, and the inactive implementation costs nothing but memory.
// The vol sky builds lazily on first pick so default boot never pays
// its shader compile.

export type SkyKind = 'atmo' | 'vol';

export class SkySwitcher {
  private scene: THREE.Scene;
  private atmo: AtmosphericSky;
  private vol: ProceduralSky | null = null;
  private active: AtmosphericSky | ProceduralSky;
  private kind: SkyKind = 'atmo';
  private atmoParams: AtmosphericSkyParams;
  private volParams: ProceduralSkyParams;
  // Cached so a freshly-mounted sky inherits the live fog/horizon state
  private lastFog: THREE.Color | null = null;
  private lastHorizon: THREE.Color | null = null;

  constructor(scene: THREE.Scene, atmoParams: AtmosphericSkyParams, volParams: ProceduralSkyParams, initial: SkyKind) {
    this.scene = scene;
    this.atmoParams = atmoParams;
    this.volParams = volParams;
    this.atmo = new AtmosphericSky(scene, atmoParams);
    this.active = this.atmo;
    if (initial === 'vol') {this.setKind('vol');}
  }

  getKind(): SkyKind {return this.kind;}

  /** The vol instance if built - the dev panel tunes its uniforms live. */
  getVol(): ProceduralSky | null {return this.vol;}

  setKind(kind: SkyKind): void {
    if (kind === this.kind) {return;}
    const next = kind === 'vol' ? this.ensureVol() : this.atmo;
    const prevMesh = SkySwitcher.meshOf(this.active);
    if (prevMesh.parent === this.scene) {this.scene.remove(prevMesh);}
    this.active = next;
    this.kind = kind;
    const mesh = SkySwitcher.meshOf(this.active);
    if (mesh.parent !== this.scene) {this.scene.add(mesh);}
  }

  private ensureVol(): ProceduralSky {
    if (!this.vol) {
      // The constructor scene.add()s its own mesh - pull it right back
      // out; only the active sky may be mounted ('__sky' name is unique).
      this.vol = new ProceduralSky(this.scene, this.volParams);
      const m = SkySwitcher.meshOf(this.vol);
      if (m.parent === this.scene) {this.scene.remove(m);}
      if (this.lastFog) {this.vol.setFogColor(this.lastFog);}
      if (this.lastHorizon) {this.vol.setHorizonColor(this.lastHorizon);}
    }
    return this.vol;
  }

  /** Internal mesh access for the swap - both classes keep mesh private. */
  private static meshOf(sky: AtmosphericSky | ProceduralSky): THREE.Mesh {
    return (sky as unknown as { mesh: THREE.Mesh }).mesh;
  }

  // --- the AtmosphericSky interface, delegated ---
  setAtmosphere(params: AtmosphereSpec): void {this.active.setAtmosphere(params);}
  resetAtmosphere(): void {this.active.resetAtmosphere();}
  setTimeOfDay(t: number, azimuthDeg?: number): void {this.active.setTimeOfDay(t, azimuthDeg);}
  getSunPosition(): THREE.Vector3 {return this.active.getSunPosition();}
  getSunDirection(): THREE.Vector3 {return this.active.getSunDirection();}
  setFogColor(color: THREE.Color): void {
    this.lastFog = color.clone();
    this.active.setFogColor(color);
  }
  setHorizonColor(color: THREE.Color): void {
    this.lastHorizon = color.clone();
    this.active.setHorizonColor(color);
  }
  isDay(): boolean {return this.active.isDay();}
  followCamera(pos: THREE.Vector3): void {this.active.followCamera(pos);}
  update(dt: number): void {
    this.active.update(dt);
    // The inactive sky's clock doesn't advance - fine: sun positions are
    // absolute, and the vol cloud drift resuming from an older time is
    // invisible in practice.
  }
  dispose(): void {
    this.atmo.dispose();
    this.vol?.dispose();
  }
}
