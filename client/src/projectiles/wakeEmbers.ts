import * as THREE from 'three';
import { getGlowTexture } from '../effects/glowTexture.js';

// Wake embers: small glowing points parked exactly on the projectile's
// wake-proxy hitbox, so the collider's real-time radius is VISIBLE in
// play (the F1 wireframe is a debug view; this is the diegetic read).
// Arrangement = the unique corners of an icosphere - a shell of dots
// reads as volume, not wireframe. Positions are exact (no jitter - the
// user reads SIZE off this); life comes from per-vertex brightness
// flicker and a slow tumble.

interface EmberVert { x: number; y: number; z: number; phase: number; freq: number; base: number; hue: number }

// Dedupe the polyhedron's per-face vertex duplication - corners only,
// shared verts collapse. Detail 1 = 42 unique corners.
function icosphereVerts(): { x: number; y: number; z: number }[] {
  const geo = new THREE.IcosahedronGeometry(1, 1);
  const pos = geo.getAttribute('position');
  const seen = new Set<string>();
  const out: { x: number; y: number; z: number }[] = [];
  for (let i = 0; i < pos.count; i += 1) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const key = `${x.toFixed(3)},${y.toFixed(3)},${z.toFixed(3)}`;
    if (!seen.has(key)) { seen.add(key); out.push({ x, y, z }); }
  }
  geo.dispose();
  return out;
}

export class EmberWake {
  private readonly points: THREE.Points;
  private readonly geo: THREE.BufferGeometry;
  private readonly mat: THREE.PointsMaterial;
  private readonly verts: EmberVert[];
  private readonly colors: Float32Array;
  private t = 0;
  private readonly spinA = 0.4 + Math.random() * 0.5;
  private readonly spinB = 0.3 + Math.random() * 0.4;

  constructor(scene: THREE.Scene) {
    const corners = icosphereVerts();
    const positions = new Float32Array(corners.length * 3);
    this.colors = new Float32Array(corners.length * 3);
    this.verts = corners.map((c, i) => {
      positions[i * 3] = c.x; positions[i * 3 + 1] = c.y; positions[i * 3 + 2] = c.z;
      return {
        x: c.x, y: c.y, z: c.z,
        phase: Math.random() * Math.PI * 2,
        freq: 5 + Math.random() * 7,          // ember shimmer, not strobing
        base: 0.55 + Math.random() * 0.45,
        hue: Math.random(),                    // 0 = red-orange, 1 = hot yellow
      };
    });
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.geo.setAttribute('color', new THREE.BufferAttribute(this.colors, 3));
    this.mat = new THREE.PointsMaterial({
      size: 0.15, sizeAttenuation: true,
      map: getGlowTexture(32),
      transparent: true, depthWrite: false, // depth-tested since the halo is mesh-sized - the x-ray read was only justified while the proxy grew INSIDE the body, and seeing dots through terrain is a lie
      blending: THREE.AdditiveBlending,
      vertexColors: true,
    });
    this.points = new THREE.Points(this.geo, this.mat);
    this.points.frustumCulled = false; // scaled on the object, the unit-sphere bounds would cull wrong
    scene.add(this.points);
  }

  /** Park the shell at pos at the current collider radius. fadeK shrinks
   *  with the death-fade so the shell dies with the ball. */
  update(dt: number, pos: THREE.Vector3, radius: number, fadeK: number): void {
    this.t += dt;
    this.points.position.copy(pos);
    this.points.scale.setScalar(Math.max(radius * fadeK, 0.001));
    this.points.rotation.set(this.t * this.spinA, this.t * this.spinB, 0);
    const attr = this.geo.getAttribute('color') as THREE.BufferAttribute;
    for (let i = 0; i < this.verts.length; i += 1) {
      const v = this.verts[i];
      const glow = v.base * (0.65 + 0.35 * Math.sin(this.t * v.freq + v.phase)) * fadeK;
      this.colors[i * 3] = glow;                               // r
      this.colors[i * 3 + 1] = glow * (0.3 + v.hue * 0.3);     // g - ember orange
      this.colors[i * 3 + 2] = glow * 0.06;                    // b
    }
    attr.needsUpdate = true;
  }

  dispose(scene: THREE.Scene): void {
    scene.remove(this.points);
    this.geo.dispose();
    this.mat.dispose();
  }
}
