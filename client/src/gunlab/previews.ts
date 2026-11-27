// gunlab previews - creature, pickup, and deployable builders for the
// lab rail. Creature previews are a REAL species instance, not a mesh
// copy: the lab gets a flat-terrain stub + the actual SpeciesSwarm, so
// the preview IS the in-game instanced renderer (writeInstances pose,
// instanceColor tints, TerrainFoot skirt, blob shadow, head tracking
// the camera). The returned Group is a proxy - the body draws through
// the swarm's InstancedMeshes in the lab scene; an invisible bounds box
// gives inspect's Box3 fit something to frame.
import { ballParts } from '../entities/balls.js';
import * as THREE from 'three';
import { initSwarms, type LabEntity } from '../entities/swarms.js';
import { AmbientBirds } from '../effects/birds.js';
import { DeployTurret } from '../entities/DeployTurret.js';
import { DeployMortar } from '../entities/DeployMortar.js';
import { DeployCg } from '../entities/DeployCg.js';
import { DeployShield } from '../entities/DeployShield.js';
import { DeployStation } from '../entities/DeployStation.js';
import { DeployBeacon } from '../entities/DeployBeacon.js';
import { DeployDrone } from '../entities/DeployDrone.js';
import { DeployTether } from '../entities/DeployTether.js';
import { DeployWatersphere } from '../entities/DeployWatersphere.js';
import { SWARM_SPECS } from '../game/species/registry.js';
import type { Terrain } from '../world/terrain.js';
import { PICKUP_ACCENT, pickupParts } from '../entities/PickupModel.js';
import { metalMat } from '../entities/procMetal.js';
import { getGlowTexture } from '../effects/glowTexture.js';
import { bakeWearOnly } from '../effects/vertexAO.js';
import { EMIT_GAIN } from '../core/config.js';
import type { PickupKind } from '../../../shared/pickups.js';
import { mkFlagPlate } from '../game/flagRun.js';
import { mkFlagMesh } from '../game/ctfFlags.js';
import { TEAM_COLORS } from '../../../shared/teams.js';
import { PlayerModel, type PlayerModelVariant } from '../entities/PlayerModel.js';
import { VerletRagdoll, GunDrop, collectBones } from '../entities/verletRagdoll.js';
import { PlayerDebris } from '../effects/debris.js';
import { CLASS_BODY_MAT_REV, CLASS_BODY_VARIANT, type AnimationState } from '../entities/playerClips.js';
import { CLASS_MODEL_SCALE, classCapsule, type ArmorClass } from '../../../shared/botClasses.js';

// The one live-body tick - whichever preview proxy is parked owns it.
// gunlab's render loop reads it through this holder so proxy builders
// can install/clear it without reaching into the main module.
import { mkBastion, mkBaseTower, mkWallRun, mkWallGate, mkGenDome, mkLandingPad, mkCommsMast, mkKataStand, mkBunker, mkFlagTower, mkPillar, mkObelisk, mkArch, mkShard } from '../structures/structures.js';
import { ramp } from '../structures/structKit.js';
import { KIT_BUILDERS } from '../world/mapStructures.js';
import { resolveMapSpec, parseMapSpecJson } from '../../../shared/mapSpec.js';
import { WEAPON_CONFIGS } from '../projectiles/index.js';
import { shellMesh } from '../effects/projectileVisuals.js';
import bastionJson from '../../../maps/bastion.json';
export const previewLive: { tick: ((dt: number) => void) | null } = { tick: null };

// Camera world position is what creature AI and deployable tracking
// aim at - installed once by initPreviews since the tables below are
// built lazily, possibly before a camera exists.
// oxlint-disable-next-line init-declarations -- assigned later (callback/beforeEach)
let cam!: THREE.Camera;
export function initPreviews(camera: THREE.Camera): void { cam = camera; }

const _camW = new THREE.Vector3();
const _zero = new THREE.Vector3();
let swarmsReady = false;
// All instanced creature rendering parents under ONE layer - swarm
// InstancedMeshes, blob shadows, bolt meshes, TerrainFoot, trail dots.
// Whichever proxy currently owns the layer owns the creature, so inspect
// recentring and FPS placement carry the real body instead of leaving it
// parked at world origin inside the camera.
const creatureLayer = new THREE.Group();
const LAB_SCENE = creatureLayer as unknown as THREE.Scene;
const LAB_TERRAIN = {
  getHeight: (): number => 0,
  getHeightVisual: (): number => 0,
  getRenderedHeight: (): number => 0,
  getNormal: (): THREE.Vector3 => new THREE.Vector3(0, 1, 0),
  // Swarm blob shadows + terrainBlend read the SAME uniform objects a
  // real Terrain exposes - a flat 1×1 zero field keeps the stub honest.
  heightU: (() => {
    const hmap = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
    hmap.needsUpdate = true;
    return {
      heightMap: { value: hmap as THREE.DataTexture | null },
      hmWorldScale: { value: 1000 },
      hScale: { value: 60 },
    };
  })(),
  // Decal APIs the deployables call when seating - a real handle object
  // so intensity tweens still land somewhere; there's just no clipmap
  // shader on the other end.
  addFieldRing: (x: number, z: number, r: number, tint: readonly number[]): { x: number; z: number; r: number; intensity: number; tint: readonly number[]; } => ({ x, z, r, intensity: 0.5, tint }),
  removeFieldRing: (): undefined => undefined,
  addScorch: (): null => null,
  addSplat: (): null => null,
} as unknown as Terrain;

function ensureSwarms(): void {
  if (swarmsReady) {return;}
  // The full live registry, shrunk to single-specimen buffers - a new
  // species shows up in the lab the moment it's registered, no lab edit.
  const labSpecs = Object.fromEntries(
    Object.entries(SWARM_SPECS).map(([k, s]) => [k, Object.assign({}, s, {capacity: 8})]),
  );
  initSwarms(LAB_SCENE, LAB_TERRAIN, labSpecs);
  swarmsReady = true;
}

function creatureProxy(spawn: () => LabEntity): THREE.Group {
  ensureSwarms();
  const c = spawn();
  const proxy = new THREE.Group();
  // Invisible bounds sized off the entity's gameplay radius - gives
  // inspect's Box3 fit something sane to frame for overlord or gnat alike.
  const r = Math.max(c.radius, 0.4);
  const bounds = new THREE.Mesh(new THREE.BoxGeometry(r * 2.6, r * 2.2, r * 2.6), new THREE.MeshBasicMaterial());
  bounds.visible = false;
  bounds.position.y = r * 0.9;
  proxy.add(bounds, creatureLayer);
  // Live-body anchor - the swarm's instances sit wherever the creature
  // crawled, so the invisible bounds box can't be trusted to frame it.
  proxy.userData.liveFocus = (): THREE.Vector3 => c.pos;
  // Explicit dispose, NOT a 'removed' listener - inspect re-parents this
  // proxy (vm.group → scene) and 'removed' fires on every reparent,
  // which would slaughter the creature on each mode toggle.
  proxy.userData.disposeCreature = (): void => { c.dispose(); previewLive.tick = null; };
  // Feed playerPos in PROXY space, not world space: inspect mode
  // recentres/rotates the proxy, so a world-space camera pos would leave
  // the AI aiming at a phantom - the barrel misses you by exactly the
  // recentre offset. Local space keeps aim honest under any placement.
  previewLive.tick = (dt): void => {
    proxy.updateMatrixWorld();
    c.update(dt, LAB_TERRAIN, proxy.worldToLocal(cam.getWorldPosition(_camW)));
  };
  return proxy;
}

// Every species that can spawn under the shared ctor is a lab button -
// plus the ambient buzzard kettle, a whole boid system rather than one
// species instance (shrunk to lab scale or it orbits past the horizon).
export const CREATURES: [label: string, build: () => THREE.Group][] = [
  ...Object.entries(SWARM_SPECS)
    .filter(([, s]): ((scene: THREE.Scene, terrain: Terrain, pos: THREE.Vector3) => LabEntity) | undefined => s.spawn)
    .map(([name, s]): [string, () => THREE.Group] =>
      [name, (): THREE.Group<THREE.Object3DEventMap> => creatureProxy((): LabEntity => s.spawn!(LAB_SCENE, LAB_TERRAIN, new THREE.Vector3()))]),
  // The live ball: the same swarm parts + instance-colour path the game
  // writes (writeBallInstance), so a lab view shows what a player sees.
  ['ball', (): THREE.Group<THREE.Object3DEventMap> => {
    const g = new THREE.Group();
    const hue = new THREE.Color(1, 0.25, 0.25);
    ballParts().forEach((p, i): void => {
      const m = new THREE.InstancedMesh(p.geometry, p.material, 1);
      m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(3).fill(1), 3);
      const s = i === 1 ? 1.07 : 1;
      m.setMatrixAt(0, new THREE.Matrix4().makeScale(s, s, s));
      m.setColorAt(0, i === 0 ? hue : new THREE.Color(1, 1, 1));
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) {m.instanceColor.needsUpdate = true;}
      g.add(m);
    });
    return g;
  }],
  // Material lineup on the real ball geometry: default toon+hull first,
  // then alternates. Transmission needs scene.environment (baked in
  // gunlab boot). The reversed-hull DOES fail on transparent fills -
  // its BackSide shell shades over the core; 'glass+hull' proves it.
  ['ballmats', (): THREE.Group<THREE.Object3DEventMap> => {
    const g = new THREE.Group();
    const geo = ballParts()[0]!.geometry;
    // The lab mounts the game's AtmosphericSky + bakes it into
    // scene.environment - a transmissive ball shows the sky through
    // and around it, no fake studio needed.
    const mkBall = (mat: THREE.Material, hull: boolean, x: number, label: string): void => {
      const b = new THREE.Mesh(geo, mat);
      b.position.set(x, 0, 0);
      b.userData.label = label;
      g.add(b);
      if (hull) {
        const h = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0xFF_FF_FF, side: THREE.BackSide }));
        h.position.set(x, 0, 0);
        h.scale.setScalar(1.12);
        g.add(h);
      }
    };
    const toon = ballParts()[0]!.material; // the real ramp material
    const hue = new THREE.MeshToonMaterial({ color: 0xFF_40_40, gradientMap: (toon as THREE.MeshToonMaterial).gradientMap });
    mkBall(hue, true, -7, 'default');
    const glass = (): THREE.MeshPhysicalMaterial => new THREE.MeshPhysicalMaterial({
      color: 0xFF_FF_FF, transmission: 1, roughness: 0.08, metalness: 0,
      ior: 1.5, thickness: 1, envMapIntensity: 1,
    });
    mkBall(glass(), false, -4.7, 'glass');
    mkBall(glass(), true, -2.4, 'glass+hull');
    mkBall(new THREE.MeshPhysicalMaterial({
      color: 0xFF_E0_B0, transmission: 1, roughness: 0.15, metalness: 0,
      ior: 1.55, thickness: 1, envMapIntensity: 1,
      attenuationColor: new THREE.Color(0xFF_95_00), attenuationDistance: 0.6,
    }), false, 0, 'amber');
    mkBall(new THREE.MeshPhysicalMaterial({
      color: 0xD0_E8_FF, transmission: 1, roughness: 0.05, metalness: 0,
      ior: 1.33, thickness: 0.8, envMapIntensity: 1,
      attenuationColor: new THREE.Color(0x33_88_CC), attenuationDistance: 1.2,
    }), false, 2.3, 'water');
    mkBall(new THREE.MeshPhysicalMaterial({
      color: 0xD8_FF_E0, transmission: 1, roughness: 0.2, metalness: 0,
      ior: 1.6, thickness: 1.2, envMapIntensity: 1,
      attenuationColor: new THREE.Color(0x11_AA_44), attenuationDistance: 0.5,
    }), false, 4.6, 'jade');
    mkBall(new THREE.MeshStandardMaterial({
      color: 0x99_CC_FF, transparent: true, opacity: 0.3,
      roughness: 0.1, metalness: 0.1, envMapIntensity: 1.4,
      emissive: 0x22_44_66, emissiveIntensity: 0.3,
    }), false, 6.9, 'cheap fake');
    // Fresnel rim shell: grazing-angle glow over the glass - the edge
    // reads like the toon hull but occludes nothing (additive + no
    // depth write). This is the transparent-safe outline.
    {
      mkBall(glass(), false, 9.2, 'glass+fresnel');
      const rim = new THREE.Mesh(geo, new THREE.ShaderMaterial({
        transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.BackSide,
        vertexShader: `varying vec3 vN; varying vec3 vV;
          void main() { vN = normalMatrix * normal; vec4 mv = modelViewMatrix * vec4(position, 1.0); vV = -mv.xyz; gl_Position = projectionMatrix * mv; }`,
        fragmentShader: `varying vec3 vN; varying vec3 vV;
          void main() { float f = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 3.0); gl_FragColor = vec4(vec3(1.0), f * 0.9); }`,
      }));
      rim.position.set(9.2, 0, 0);
      rim.scale.setScalar(1.08);
      g.add(rim);
    }
    // Semi-transparent hull: the toon recipe with alpha - the band
    // outline survives but the core shows through. Cheap fallback.
    {
      mkBall(glass(), false, 11.5, 'glass+hull α');
      const h = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
        color: 0xFF_FF_FF, side: THREE.BackSide, transparent: true, opacity: 0.55, depthWrite: false,
      }));
      h.position.set(11.5, 0, 0);
      h.scale.setScalar(1.12);
      g.add(h);
    }
    // Iridescence: thin-film interference - soap-bubble/oil-slick
    // rainbow riding on a transmissive shell. Needs the env bake.
    mkBall(new THREE.MeshPhysicalMaterial({
      color: 0xFF_FF_FF, transmission: 0.85, roughness: 0.1, metalness: 0,
      ior: 1.4, thickness: 0.8,
      iridescence: 1, iridescenceIOR: 1.3, iridescenceThicknessRange: [100, 400],
    }), false, 13.8, 'iridescent');
    // Frosted glass: transmission + high roughness - the background
    // blurs instead of bending; milk-glass read.
    mkBall(new THREE.MeshPhysicalMaterial({
      color: 0xFF_FF_FF, transmission: 0.9, roughness: 0.55, metalness: 0,
      ior: 1.5, thickness: 1.2,
    }), false, 16.1, 'frosted');
    // Candy coat: clearcoat lacquer over a colored base - car paint.
    mkBall(new THREE.MeshPhysicalMaterial({
      color: 0xC8_18_18, roughness: 0.35, metalness: 0.1,
      clearcoat: 1, clearcoatRoughness: 0.08,
    }), false, 18.4, 'candy');
    // Chrome: no color - pure env reflection. The mirror ball.
    mkBall(new THREE.MeshStandardMaterial({
      color: 0xFF_FF_FF, roughness: 0.05, metalness: 1, envMapIntensity: 1.5,
    }), false, 20.7, 'chrome');
    // Neon: emissive carries the read - no lighting needed at all.
    mkBall(new THREE.MeshStandardMaterial({
      color: 0x11_00_22, emissive: 0xFF_20_C0, emissiveIntensity: 2.2,
      roughness: 0.4, metalness: 0,
    }), false, 23, 'neon');
    // Velvet: sheen retroreflects at grazing - the cloth/felt look.
    mkBall(new THREE.MeshPhysicalMaterial({
      color: 0x30_28_80, roughness: 0.9, metalness: 0,
      sheen: 1, sheenColor: new THREE.Color(0x80_70_FF), sheenRoughness: 0.4,
    }), false, 25.3, 'velvet');
    // Toon family - gradientMap texels ARE the shade. Gray ramps give
    // the usual cel bands; an RGB ramp tints each band (duotone).
    const rampTex = (rgb: number[]): THREE.DataTexture => {
      const px = new Uint8Array(rgb.length / 3 * 4);
      for (let i = 0; i < rgb.length / 3; i += 1) {px.set([rgb[i * 3]!, rgb[i * 3 + 1]!, rgb[i * 3 + 2]!, 255], i * 4);}
      const d = new THREE.DataTexture(px, rgb.length / 3, 1, THREE.RGBAFormat);
      d.minFilter = THREE.NearestFilter; d.magFilter = THREE.NearestFilter; d.needsUpdate = true;
      return d;
    };
    const gray = (v: number[]): number[] => v.flatMap((x): number[] => [x, x, x]);
    // Hard 2-band anime - light or shadow, no mid. (Dark bands stay
    // readable: 60-90% of diffuse, not near-black.)
    mkBall(new THREE.MeshToonMaterial({ color: 0xFF_50_50, gradientMap: rampTex(gray([130, 255])) }),
      true, 27.6, 'toon2');
    // 5-step - still cel, but reads rounder.
    mkBall(new THREE.MeshToonMaterial({ color: 0x50_80_FF, gradientMap: rampTex(gray([110, 140, 175, 215, 255])) }),
      true, 29.9, 'toon5');
    // Duotone sunset - RGB ramp paints shade bands navy → orange.
    mkBall(new THREE.MeshToonMaterial({ color: 0xFF_FF_FF,
      gradientMap: rampTex([60, 50, 130, 200, 100, 40, 255, 190, 70]) }), false, 32.2, 'duotone');
    // Halftone-ish - a noisy ramp dithers the bands (screenprint read).
    {
      const nz = new Uint8Array(24 * 3);
      for (let i = 0; i < 24; i += 1) {const v = i < 12 ? 120 : 255; nz.set([v, v, v], i * 3);}
      for (let i = 0; i < 60; i += 1) {const j = Math.floor(Math.random() * 24) * 3; nz[j] = 140 + (Math.random() * 115);
      nz[j + 1] = nz[j];
      nz[j + 2] = nz[j];}
      mkBall(new THREE.MeshToonMaterial({ color: 0xFF_C0_40, gradientMap: rampTex([...nz]) }), false, 34.5, 'halftone');
    }
    // Ink - pale fill, BLACK hull: the comic-ink outline instead of glow.
    mkBall(new THREE.MeshToonMaterial({ color: 0xE8_E0_D0, gradientMap: rampTex(gray([180, 255])) }),
      false, 36.8, 'ink');
    {
      const h = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0x10_10_10, side: THREE.BackSide }));
      h.position.set(36.8, 0, 0);
      h.scale.setScalar(1.12);
      g.add(h);
    }
    // Shader tier - the cool stuff the stock materials can't do. All
    // are plain ShaderMaterial, no textures, no lights needed.
    const timeMats: THREE.ShaderMaterial[] = [];
    const _v = `varying vec3 vN; varying vec3 vV; varying vec3 vP;
      void main() { vN = normalMatrix * normal; vec4 mv = modelViewMatrix * vec4(position, 1.0); vV = -mv.xyz; vP = position; gl_Position = projectionMatrix * mv; }`;
    // Hologram - scanlines + fresnel rim + flicker, additive: the
    // sci-fi projection. uTime ticks via previewLive.
    {
      const mat = new THREE.ShaderMaterial({
        transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
        uniforms: { uTime: { value: 0 } },
        vertexShader: _v,
        fragmentShader: `varying vec3 vN; varying vec3 vV; varying vec3 vP; uniform float uTime;
          void main() {
            float f = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 1.5);
            float scan = 0.55 + 0.45 * sin(vP.y * 90.0 + uTime * 6.0);
            float flick = 0.85 + 0.15 * sin(uTime * 23.0);
            vec3 c = vec3(0.35, 0.85, 1.0) * (0.3 + 0.7 * f) * scan * flick;
            gl_FragColor = vec4(c, 0.65);
          }`,
      });
      timeMats.push(mat);
      mkBall(mat, false, 39.1, 'hologram');
    }
    // X-ray - INVERTED fresnel: brightest where the face points at you,
    // dark at the silhouette (the depth-read of a medical scan).
    {
      const mat = new THREE.ShaderMaterial({
        transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
        vertexShader: _v,
        fragmentShader: `varying vec3 vN; varying vec3 vV;
          void main() {
            float f = pow(abs(dot(normalize(vN), normalize(vV))), 2.0);
            gl_FragColor = vec4(vec3(0.4, 0.9, 0.7) * f, 0.8);
          }`,
      });
      mkBall(mat, false, 41.4, 'x-ray');
    }
    // Pearl - matcap from a radial-gradient DataTexture: the soft
    // porcelain/abalone read with zero env cost.
    {
      const px = new Uint8Array(64 * 64 * 4);
      for (let y = 0; y < 64; y += 1) {for (let x = 0; x < 64; x += 1) {
        const dx = (x - 26) / 32, dy = (y - 30) / 32;
        const l = Math.max(0, 1 - Math.hypot(dx, dy));
        const i = (y * 64 + x) * 4;
        px.set([180 + 75 * l, 200 + 55 * l, 235 + 20 * l, 255], i);
      }}
      const mc = new THREE.DataTexture(px, 64, 64, THREE.RGBAFormat);
      mc.needsUpdate = true;
      mkBall(new THREE.MeshMatcapMaterial({ matcap: mc, color: 0xFF_F0_E8 }), false, 43.7, 'pearl');
    }
    // Normals - MeshNormalMaterial paints world normals as RGB.
    // Psychedelic, free, and secretly useful for normal debugging.
    mkBall(new THREE.MeshNormalMaterial(), false, 46, 'normals');
    // Edge-glow trio - the wear vertex attribute IS edge distance, so
    // real geometry edges can carry the glow (no texture, no post).
    mkBall(new THREE.MeshBasicMaterial({ color: 0x40_E8_FF, wireframe: true, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }),
      false, 48.3, 'wireglow');
    {
      const mat = new THREE.ShaderMaterial({
        uniforms: { uTime: { value: 0 } },
        vertexShader: `attribute float wear; varying float vW; varying vec3 vN; varying vec3 vV;
          void main() { vW = wear; vN = normalMatrix * normal; vec4 mv = modelViewMatrix * vec4(position, 1.0); vV = -mv.xyz; gl_Position = projectionMatrix * mv; }`,
        fragmentShader: `varying float vW; varying vec3 vN; varying vec3 vV; uniform float uTime;
          void main() {
            vec3 fill = vec3(0.04, 0.05, 0.08); // near-black body
            float edge = smoothstep(0.45, 0.8, vW);
            float pulse = 0.8 + 0.2 * sin(uTime * 4.0);
            vec3 c = fill + vec3(0.2, 0.9, 1.0) * edge * pulse * 1.6;
            // Fresnel rim keeps the silhouette readable on the dark fill.
            float f = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 4.0) * 0.5;
            gl_FragColor = vec4(c + vec3(0.1, 0.5, 0.6) * f, 1.0);
          }`,
      });
      timeMats.push(mat);
      mkBall(mat, false, 50.6, 'edgeglow');
    }
    {
      const mat = new THREE.ShaderMaterial({
        uniforms: { uTime: { value: 0 } },
        vertexShader: `attribute float wear; varying float vW; varying vec3 vP;
          void main() { vW = wear; vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        fragmentShader: `varying float vW; varying vec3 vP; uniform float uTime;
          void main() {
            float band = smoothstep(0.12, 0.0, abs(fract(vP.y * 0.5 - uTime * 0.3) - 0.5) - 0.35);
            float edge = smoothstep(0.4, 0.75, vW);
            vec3 c = vec3(0.05, 0.03, 0.08) + vec3(1.0, 0.3, 0.6) * edge + vec3(0.4, 0.9, 1.0) * band;
            gl_FragColor = vec4(c, 1.0);
          }`,
      });
      timeMats.push(mat);
      mkBall(mat, false, 52.9, 'scan');
    }
    // One tick feeds every animated shader in the row.
    previewLive.tick = (dt): void => { for (const m of timeMats) {m.uniforms.uTime!.value += dt;} };
    return g;
  }],
  ['buzzard', (): THREE.Group<THREE.Object3DEventMap> => creatureProxy(() => {
    const kettle = new AmbientBirds(LAB_SCENE, 0.08);
    return {
      pos: kettle.birds[0]!.group.position, radius: 2.5,
      update: (dt, _t, p): void => kettle.update(dt, p, LAB_TERRAIN),
      dispose: (): void => kettle.dispose(),
    };
  })],
];

// Pickup previews - every kind is the same tumbling gem body (mesh +
// additive halo sprite) sold by its PICKUP_ACCENT tint, so the table
// builds straight off that map: new kinds appear here automatically.
const NUGGET_R = 0.3; // Nugget.ts NUGGET_RADIUS - keep in step
function buildNugget(kind: PickupKind): () => THREE.Group {
  return (): THREE.Group<THREE.Object3DEventMap> => {
    const g = new THREE.Group();
    const base = new THREE.Color(PICKUP_ACCENT[kind]);
    const emit = base.clone().lerp(new THREE.Color(0xFF_FF_FF), 0.33).multiplyScalar(EMIT_GAIN);
    // Diegetic kinds get the real pickupParts body+accent - the same
    // shapes/materials Nugget builds in-game. Null parts keep the plain
    // gem (gem kind itself).
    const parts = pickupParts(kind);
    // oxlint-disable-next-line init-declarations -- assigned later (callback/beforeEach)
    let gem!: THREE.Mesh;
    if (parts) {
      gem = new THREE.Mesh(parts.body, metalMat(parts.bodyColor));
      gem.add(new THREE.Mesh(parts.accent, new THREE.MeshBasicMaterial({ color: emit })));
    } else {
      gem = new THREE.Mesh(
        new THREE.IcosahedronGeometry(NUGGET_R, 0),
        new THREE.MeshBasicMaterial({ color: emit }),
      );
    }
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({
      map: getGlowTexture(32),
      color: base.clone().multiplyScalar(EMIT_GAIN),
      transparent: true, opacity: 0.55,
      depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    halo.scale.setScalar(1.1);
    g.add(gem, halo);
    // Glow-behind trick: the billboard is coplanar with the model's
    // center, so wherever the surface falls behind that plane the sprite
    // crops the silhouette. Each frame park it just past the body on the
    // far side of the camera (proxy-local space - inspect recentres and
    // rotates the proxy, so a world-space offset would drift).
    previewLive.tick = (): void => {
      g.updateMatrixWorld();
      const local = g.worldToLocal(cam.getWorldPosition(_camW));
      halo.position.copy(local.normalize().multiplyScalar(-0.25));
    };
    g.userData.disposeCreature = (): void => { previewLive.tick = null; };
    return g;
  };
}
export const PICKUPS: [label: string, build: () => THREE.Group][] =
  (Object.keys(PICKUP_ACCENT) as PickupKind[]).map((k): [PickupKind, () => THREE.Group] => [k, buildNugget(k)]);

// Base structures - the structKit compositions, real builders straight
// out of structures.ts. Big pieces: liveFocus parks the camera framing
// on the compound center rather than the group origin.
export const STRUCTURES: [label: string, build: () => THREE.Group][] = [
  // The deployed map verbatim - same bastion.json + resolveMapSpec +
  // KIT_BUILDERS path the game renders, so the lab can never show a
  // stale layout. Flat terrain here (no seatKits): authored y stands.
  ['[MAP] bastion', (): THREE.Group<THREE.Object3DEventMap> => {
    const spec = resolveMapSpec(parseMapSpecJson(JSON.stringify(bastionJson)));
    const g = new THREE.Group();
    for (const s of spec.structures ?? []) {
      if (s.kind === 'kit') {
        const mk = KIT_BUILDERS[s.piece ?? ''];
        if (!mk) {continue;}
        const piece = mk(s.team ? TEAM_COLORS[s.team] : 0x59_F2_FF);
        piece.position.set(s.pos.x, s.pos.y, s.pos.z);
        piece.rotation.y = s.rotY ?? 0;
        if (s.scale && s.scale !== 1) {piece.scale.setScalar(s.scale);}
        g.add(piece);
      } else if (s.kind === 'shield' && s.size.y > 0) {
        const color = s.team ? TEAM_COLORS[s.team] : 0x59_F2_FF;
        const pane = new THREE.Mesh(
          new THREE.BoxGeometry(s.size.x, s.size.y, Math.max(0.25, s.size.z)),
          new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false }));
        pane.position.set(s.pos.x, s.pos.y + s.size.y / 2, s.pos.z);
        pane.rotation.y = s.rotY ?? 0;
        g.add(pane);
      }
    }
    // Frame alpha's compound - the authored cluster center.
    g.userData.liveFocus = (): THREE.Vector3 => new THREE.Vector3(-500, 40, 60);
    return g;
  }],
  ['bastion', (): THREE.Group<THREE.Object3DEventMap> => {
    const g = mkBastion();
    g.userData.liveFocus = (): THREE.Vector3 => new THREE.Vector3(0, 4, -4);
    return g;
  }],
  ['katastand', (): THREE.Group<THREE.Object3DEventMap> => mkKataStand()],
  ['bunker',   (): THREE.Group<THREE.Object3DEventMap> => mkBunker(12, 10, 4.2)],
  ['flagtower', (): THREE.Group<THREE.Object3DEventMap> => mkFlagTower()],
  ['tower',    (): THREE.Group<THREE.Object3DEventMap> => mkBaseTower(9, 12)],
  ['wallrun',  (): THREE.Group<THREE.Object3DEventMap> => mkWallRun(18, 4.2)],
  ['wallgate', (): THREE.Group<THREE.Object3DEventMap> => mkWallGate(18, 4.2, 6)],
  ['ramp',     (): THREE.Group<THREE.Object3DEventMap> => ramp(5, 12, 2.5)],
  ['gendome',  (): THREE.Group<THREE.Object3DEventMap> => mkGenDome(5)],
  ['landpad',  (): THREE.Group<THREE.Object3DEventMap> => mkLandingPad(4.5)],
  ['commast',  (): THREE.Group<THREE.Object3DEventMap> => mkCommsMast(10)],
  ['pillar',   (): THREE.Group<THREE.Object3DEventMap> => mkPillar()],
  ['obelisk',  (): THREE.Group<THREE.Object3DEventMap> => mkObelisk()],
  ['arch',     (): THREE.Group<THREE.Object3DEventMap> => mkArch()],
  ['shard',    (): THREE.Group<THREE.Object3DEventMap> => mkShard()],
];

// Deployable previews - real entity instances (real .group, real update
// loop) parked on the lab terrain stub. The group's own bounds feed
// inspect's Box3 fit, so no invisible proxy mesh is needed.
interface LabItem {
  group: THREE.Group;
  update?: (dt: number, p: THREE.Vector3) => void;
  dispose: (scene: THREE.Scene) => void;
}
function itemProxy(spawn: () => LabItem): THREE.Group {
  const it = spawn();
  const proxy = new THREE.Group();
  proxy.add(it.group);
  bakeWearOnly(proxy, { grime: true });
  proxy.userData.liveFocus = (): THREE.Vector3 => it.group.getWorldPosition(new THREE.Vector3());
  proxy.userData.disposeCreature = (): void => { it.dispose(LAB_SCENE); previewLive.tick = null; };
  if (it.update) {
    previewLive.tick = (dt): void => {
      proxy.updateMatrixWorld();
      it.update!(dt, proxy.worldToLocal(cam.getWorldPosition(_camW)));
    };
  }
  return proxy;
}
export const ITEMS: [label: string, build: () => THREE.Group][] = [
  // Flag on its floor plate - the flagrun pad + the shared flag mesh,
  // the in-game pair previewed as one piece - plus each half alone.
  ['flag', (): THREE.Group<THREE.Object3DEventMap> => {
    const g = new THREE.Group();
    g.add(mkFlagPlate(TEAM_COLORS.alpha));
    const flag = mkFlagMesh('alpha');
    flag.position.y = 0.46; // pole inserts into the socket mouth
    g.add(flag);
    return g;
  }],
  ['flag alone', (): THREE.Group<THREE.Object3DEventMap> => mkFlagMesh('alpha')],
  ['stand',     (): THREE.Group<THREE.Object3DEventMap> => mkFlagPlate(TEAM_COLORS.alpha)],
  ['sentry',  (): THREE.Group<THREE.Object3DEventMap> => { ensureSwarms(); const d = new DeployTurret(LAB_SCENE, LAB_TERRAIN, _zero); const proxy = new THREE.Group(); proxy.add(d.group, creatureLayer); proxy.userData.liveFocus = (): THREE.Vector3 => d.group.getWorldPosition(new THREE.Vector3()); proxy.userData.disposeCreature = (): void => { d.dispose(LAB_SCENE); previewLive.tick = null; }; previewLive.tick = (dt): void => { proxy.updateMatrixWorld(); d.update(dt, []); }; bakeWearOnly(proxy, { grime: true }); return proxy; }],
  ['mortar',  (): THREE.Group<THREE.Object3DEventMap> => itemProxy(() => { const d = new DeployMortar(LAB_SCENE, LAB_TERRAIN, _zero);
      d.unfoldDone(); const wrap = new THREE.Group(); wrap.add(d.group, creatureLayer);
      return { group: wrap, update: (dt) => { d.update(dt, []); }, dispose: (s): void => d.dispose(s) }; })],
  ['minigun', (): THREE.Group<THREE.Object3DEventMap> => itemProxy(() => { const d = new DeployCg(LAB_SCENE, LAB_TERRAIN, _zero);
      d.unfoldDone(); const wrap = new THREE.Group(); wrap.add(d.group, creatureLayer);
      return { group: wrap, update: (dt) => { d.update(dt, []); }, dispose: (s): void => d.dispose(s) }; })],
  ['shield',  (): THREE.Group<THREE.Object3DEventMap> => itemProxy(() => { const d = new DeployShield(LAB_SCENE, LAB_TERRAIN, _zero);
      return { group: d.group, update: (dt): void => d.update(dt), dispose: (s): void => d.dispose(s) }; })],
  ['station', (): THREE.Group<THREE.Object3DEventMap> => itemProxy(() => { const d = new DeployStation(LAB_SCENE, LAB_TERRAIN, _zero);
      return { group: d.group, update: (dt, p): void => { d.update(dt, p); }, dispose: (s): void => d.dispose(s) }; })],
  ['beacon',  (): THREE.Group<THREE.Object3DEventMap> => itemProxy(() => { const d = new DeployBeacon(LAB_SCENE, LAB_TERRAIN, _zero);
      return { group: d.group, update: (dt): void => d.update(dt), dispose: (s): void => d.dispose(s) }; })],
  ['drone',   (): THREE.Group<THREE.Object3DEventMap> => itemProxy(() => { const d = new DeployDrone(LAB_SCENE, LAB_TERRAIN, _zero);
      return { group: d.group, update: (dt, p) => d.update(dt, p, 0, []), dispose: (s): void => d.dispose(s) }; })],
  ['tether',  (): THREE.Group<THREE.Object3DEventMap> => itemProxy(() => { const d = new DeployTether(LAB_SCENE, LAB_TERRAIN, _zero);
      d.unfoldDone(); return { group: d.group, update: (dt): void => d.update(dt), dispose: (s): void => d.dispose(s) }; })],
  ['watersphere', (): THREE.Group<THREE.Object3DEventMap> => itemProxy(() => { const d = new DeployWatersphere(LAB_SCENE, LAB_TERRAIN, _zero);
      d.unfoldDone(); return { group: d.group, update: (dt): void => d.update(dt), dispose: (s): void => d.dispose(s) }; })],
];

// Class lineup - all three armor classes at once (only three exist, a
// picker would be ceremony). REAL PlayerModel instances on the class
// bodies (scifisoldier/cybersoldier/polyart GLBs) so the silhouette,
// fit scale and idle animation are the shipping ones - same trick the
// old classlineup page did by hand, but through the real pipeline.
const CLASS_LINEUP: [cls: ArmorClass, x: number, labelY: number][] = [
  ['light',  -1.9, 2.1],
  ['medium',  0, 2.5],
  ['heavy',   2.4, 3.2],
];
function mkTextSprite(text: string, y: number): THREE.Sprite {
  const cv = document.createElement('canvas');
  cv.width = 256; cv.height = 64;
  const ctx = cv.getContext('2d')!;
  ctx.font = '600 30px monospace';
  ctx.fillStyle = '#9cf';
  ctx.textAlign = 'center';
  ctx.fillText(text.toUpperCase(), 128, 42);
  const tex = new THREE.CanvasTexture(cv);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
  s.scale.set(1.6, 0.4, 1);
  s.position.y = y;
  return s;
}
/** One lineup entry: body variant, world x, floating label text+height,
 *  capsule tier (collider wire) and scale tier. */
type LineupEntry = [variant: PlayerModelVariant, x: number, label: string, labelY: number, capsule: ArmorClass, matRev: boolean, scale?: number, yaw?: number];
interface LineupDebris { d: PlayerDebris; t: number; s: number }
interface LineupFlash { m: THREE.Mesh; l: THREE.PointLight; t: number; s: number; j?: boolean }
interface LineupDecal { m: THREE.Mesh; t: number; s: number; life: number; grow: number }

function tickLineupDebris(debris: LineupDebris[], dt: number, elapsed: number): void {
  for (let i = debris.length - 1; i >= 0; i -= 1) {
    const e = debris[i]!;
    e.d.update(dt * e.s);
    if (elapsed - e.t > 8 / e.s) {e.d.dispose(); debris.splice(i, 1);}
  }
}

function tickLineupFlashes(flashes: LineupFlash[], elapsed: number): void {
  for (let i = flashes.length - 1; i >= 0; i -= 1) {
    const f = flashes[i]!;
    const k = (elapsed - f.t) / (0.35 / f.s);
    if (k >= 1) {
      LAB_SCENE.remove(f.m, f.l);
      f.m.geometry.dispose(); (f.m.material as THREE.Material).dispose();
      flashes.splice(i, 1);
    } else {
      f.m.scale.setScalar(1 + k * 5);
      const o = 0.9 * (1 - k);
      // Juicy strobes alternate bright/dim - the flicker IS the effect.
      (f.m.material as THREE.MeshBasicMaterial).opacity = f.j ? o * (Math.floor(k * 6) % 2 === 0 ? 1 : 0.15) : o;
      f.l.intensity = 60 * (1 - k);
    }
  }
}

function tickLineupDecals(decals: LineupDecal[], elapsed: number): void {
  for (let i = decals.length - 1; i >= 0; i -= 1) {
    const d = decals[i]!;
    const k = (elapsed - d.t) / (d.life / d.s);
    if (k >= 1) {
      LAB_SCENE.remove(d.m);
      d.m.geometry.dispose(); (d.m.material as THREE.Material).dispose();
      decals.splice(i, 1);
    } else {
      d.m.scale.setScalar(1 + k * d.grow);
      (d.m.material as THREE.MeshBasicMaterial).opacity = (d.life < 1 ? 0.7 : 0.55) * (1 - k);
    }
  }
}

// Barrel-direction arrow (posedump's ?gunArrow=1, always on in the
// lineup) - mounted guns have drifted 180° before without it.
// Parented to the model root, NOT the gun group: the mount can
// hold the cached gun template, so meshes added there leak into
// every PlayerModel that shares it afterwards (arrows in-game).
function mountGunArrow(pm: PlayerModel): void {
  const g = (pm as unknown as { gunCtl: { group?: THREE.Group } }).gunCtl.group;
  const root = pm.object3D;
  if (!g || !root) {return;}
  const am = new THREE.MeshBasicMaterial({ color: 0xFF_22_22 });
  const arrow = new THREE.Group();
  arrow.add(new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.9).rotateX(Math.PI / 2).translate(0, 0, 0.95), am));
  arrow.add(new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.28).rotateX(Math.PI / 2).translate(0, 0, 1.55), am));
  root.add(arrow);
  g.updateWorldMatrix(true, false);
  root.updateWorldMatrix(true, false);
  arrow.applyMatrix4(root.matrixWorld.clone().invert().multiply(g.matrixWorld));
}

// Invisible bounds for inspect's Box3 fit - the GLB resolves async,
// so without a synchronous volume the fit lands on the label sprite
// and parks the camera inside the body. Wide box for lineups, a
// body-sized column for solos.
function lineupBounds(entries: LineupEntry[], boundsX: number, boundsW: number): THREE.Mesh {
  const spanH = Math.max(...entries.map((e): number => e[3])) + 0.6;
  const bounds = new THREE.Mesh(
    new THREE.BoxGeometry(boundsW > 0 ? boundsW : 2.6, spanH, boundsW > 0 ? 1.4 : 2.6),
    new THREE.MeshBasicMaterial());
  bounds.visible = false;
  bounds.position.set(boundsW > 0 ? boundsX : 0, spanH / 2, 0);
  return bounds;
}

interface GibFx {
  debris: LineupDebris[];
  flashes: LineupFlash[];
  downAt: Map<PlayerModel, { t: number; s: number }>;
  decals?: LineupDecal[];
  pending?: { at: number; fn: () => void }[];
}

// Juicy gib - staged: flash WHILE the body is still up (~90ms of
// anticipation), then the model hides as wave 1 of its real chunks
// flies, wave 2 lands ~50ms later. The flash is the cover for the
// body->pieces swap; the stagger reads as tearing, not teleport.
function spawnJuicyGibFx(m: PlayerModel, fx: GibFx, elapsed: number, speed: number): void {
  const w = (m as unknown as { model?: THREE.Group }).model
    ?.getWorldPosition(new THREE.Vector3()) ?? new THREE.Vector3();
  const c = LAB_SCENE.worldToLocal(w.clone());
  const cx = c.x, cy = c.y + 1, cz = c.z;
  // Strobing flash - the Nuclear Throne black/white flicker; a
  // steady glow doesn't cover the swap half as hard.
  const flash = new THREE.Mesh(
    new THREE.IcosahedronGeometry(0.4, 1),
    new THREE.MeshBasicMaterial({ color: 0xFF_CC_66, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }));
  flash.position.set(cx, cy, cz);
  const light = new THREE.PointLight(0xFF_AA_44, 60, 12);
  light.position.set(cx, cy + 0.5, cz);
  LAB_SCENE.add(flash, light);
  fx.flashes.push({ m: flash, l: light, t: elapsed, s: speed, j: true });
  // Anticipation = flash + strobes only; squash read as weird
  // on a skinned body (the rig fights scale edits mid-anim).
  // Dust ring - communicates the burst's direction; dies fast.
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.3, 1, 24),
    new THREE.MeshBasicMaterial({ color: 0xBB_AA_88, transparent: true, opacity: 0.7, side: THREE.DoubleSide, depthWrite: false }));
  ring.rotation.x = -Math.PI / 2; ring.position.set(cx, 0.06, cz);
  LAB_SCENE.add(ring);
  fx.decals!.push({ m: ring, t: elapsed, s: speed, life: 0.4, grow: 6 });
  // Scorch mark - the kill earns a spot on the ground for ~5s.
  const scorch = new THREE.Mesh(
    new THREE.CircleGeometry(0.9, 20),
    new THREE.MeshBasicMaterial({ color: 0x11_11_11, transparent: true, opacity: 0.55, depthWrite: false }));
  scorch.rotation.x = -Math.PI / 2; scorch.position.set(cx, 0.04, cz);
  LAB_SCENE.add(scorch);
  fx.decals!.push({ m: scorch, t: elapsed, s: speed, life: 5, grow: 0.4 });
  let parts: { geo: THREE.BufferGeometry; pos: THREE.Vector3 }[] | undefined;
  try { parts = m.deathParts() ?? undefined; } catch { /* generic chunks */ }
  if (parts) {for (const p of parts) {LAB_SCENE.worldToLocal(p.pos);}}
  const half = parts ? Math.ceil(parts.length / 2) : 0;
  const mkDebris = (chunk?: { geo: THREE.BufferGeometry; pos: THREE.Vector3 }[], count?: number): void => {
    fx.debris.push({ d: new PlayerDebris(LAB_SCENE, LAB_TERRAIN,
      { x: cx, y: cy, z: cz }, new THREE.Color(0x55_AA_FF),
      { parts: chunk, count, power: 0.45, impulseDir: new THREE.Vector3(0, 1, -0.3).normalize().multiplyScalar(0.15) }), t: elapsed, s: speed });
  };
  fx.downAt.set(m, { t: elapsed, s: speed }); // respawn clock rides along
  fx.pending!.push({ at: elapsed + 0.09 / speed, fn: (): void => {
    m.setVisible(false); mkDebris(parts?.slice(0, half));
  } });
  fx.pending!.push({ at: elapsed + 0.14 / speed, fn: (): void => {
    mkDebris(parts?.slice(half), parts ? undefined : 8);
  } });
}

// The real kill effect - posed body parts + debris burst + impulse,
// same path gibVictim takes on the wire.
function spawnGibFx(m: PlayerModel, fx: GibFx, elapsed: number, speed: number): void {
  let parts: { geo: THREE.BufferGeometry; pos: THREE.Vector3 }[] | undefined;
  try { parts = m.deathParts() ?? undefined; } catch { /* generic chunks */ }
  // Shards parent under creatureLayer (re-parented into the
  // active proxy for inspect) while part.pos bakes are world -
  // convert BOTH into layer space or the layer's transform
  // double-applies and the burst lands offset from the body.
  const w = (m as unknown as { model?: THREE.Group }).model
    ?.getWorldPosition(new THREE.Vector3()) ?? new THREE.Vector3();
  const c = LAB_SCENE.worldToLocal(w.clone());
  const cx = c.x, cy = c.y + 1, cz = c.z;
  if (parts) {
    for (const p of parts) {LAB_SCENE.worldToLocal(p.pos);}
  }
  // Blast from below + ahead like a disc landing at the feet -
  // the upward geyser is what reads "pulverized", a flat push
  // just scatters gravel. Team-vivid color sells "that was a
  // body", neutral grey reads as concrete rubble.
  fx.debris.push({ d: new PlayerDebris(LAB_SCENE, LAB_TERRAIN,
    { x: cx, y: cy, z: cz }, new THREE.Color(0x55_AA_FF),
    { parts, impulseDir: new THREE.Vector3(0, 1, -0.3).normalize().multiplyScalar(0.15) }), t: elapsed, s: speed });
  // Cheap stand-in for the game's explosion flash - expanding
  // additive shell + light, dies in ~0.35s.
  const flash = new THREE.Mesh(
    new THREE.IcosahedronGeometry(0.4, 1),
    new THREE.MeshBasicMaterial({ color: 0xFF_CC_66, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }));
  flash.position.set(cx, cy, cz);
  const light = new THREE.PointLight(0xFF_AA_44, 60, 12);
  light.position.set(cx, cy + 0.5, cz);
  LAB_SCENE.add(flash, light);
  fx.flashes.push({ m: flash, l: light, t: elapsed, s: speed });
  m.setVisible(false);
  fx.downAt.set(m, { t: elapsed, s: speed });
}

function mkLineup(entries: LineupEntry[], boundsX = 0, boundsW = 0, focusX = 0): () => THREE.Group {
  return (): THREE.Group<THREE.Object3DEventMap> => {
    const proxy = new THREE.Group();
    const models: PlayerModel[] = [];
    // Gib preview - the real PlayerDebris pulverize (posed body parts +
    // impulse burst) then the body respawns ~1.6s later.
    const debris: { d: PlayerDebris; t: number; s: number }[] = [];
    const flashes: { m: THREE.Mesh; l: THREE.PointLight; t: number; s: number; j?: boolean }[] = [];
    // Flat marks + rings: dust dies fast, scorch outlives the chunks.
    const decals: { m: THREE.Mesh; t: number; s: number; life: number; grow: number }[] = [];
    const downAt = new Map<PlayerModel, { t: number; s: number }>();
    // Verlet ragdolls - body stays VISIBLE and flops; same respawn clock.
    const ragdolls = new Map<PlayerModel, { r: VerletRagdoll; t: number; s: number }>();
    const gunDrops: { g: GunDrop; s: number }[] = [];
    // Deferred death beats - flash-first juicy gib staging.
    const pending: { at: number; fn: () => void }[] = [];
    let elapsed = 0;
    // Last picked team tint/outline - reapplied per body as GLBs resolve
    // (setOutline's hull clone needs the skinned meshes loaded first).
    let teamSel = 'neutral';
    let markSel = 'none';
    let sideSel = 'enemy';
    const TEAM_HEX: Record<string, number> = { red: 0xC0_30_30, blue: 0x30_60_C0 };
    // Mark palette - enemy: Overwatch scarlet (TF2 brick 0xB8_38_3B if
    // too loud). ally: squad green (OW's light-blue ally ~0x66_A3_FF is
    // the other classic). neutral: plain white mark.
    const SIDE_HEX: Record<string, number> = { enemy: 0xF0_4A_4A, ally: 0x44_CC_55, neutral: 0xDD_DD_DD };
    const applyTeam = (m: PlayerModel): void => {
      m.setTeamTint(TEAM_HEX[teamSel] ?? null);
      const mark = markSel === 'outline' || markSel === 'out+rim' ? SIDE_HEX[sideSel]! : null;
      const rim = markSel === 'rim' || markSel === 'out+rim' ? SIDE_HEX[sideSel]! : null;
      m.setOutline(mark);
      m.setRim(rim);
    };
    for (const [variant, x, label, ly, capsule, matRev, scale, yaw] of entries) {
      const pm = new PlayerModel(LAB_SCENE, variant, matRev);
      // The gizmo defaults to the generic capsule - without the class
      // sizes the collider wireframe would lie about light/heavy.
      pm.setColliderCapsule(classCapsule(capsule));
      pm.load().then((): void => {
        if ((pm as unknown as { _disposed?: boolean })._disposed) {return;}
        if (scale) {pm.setScale(scale);} // real tier silhouette, not raw rig height
        pm.setPosition(x, 0, 0);
        // 0 = the rig's authored forward; legacy GLBs face -Z while the
        // inspect camera sits at +Z, so those entries pass yaw:Math.PI.
        pm.setRotation(yaw ?? 0, 0);
        mountGunArrow(pm);
        applyTeam(pm);
      return; }).catch((): void => undefined);
      models.push(pm);
      const sprite = mkTextSprite(label, ly);
      sprite.position.x = x;
      proxy.add(sprite);
    }
    proxy.add(creatureLayer); // PlayerModel.scene = LAB_SCENE = creatureLayer
    proxy.add(lineupBounds(entries, boundsX, boundsW));
    proxy.userData.liveFocus = (): THREE.Vector3 => new THREE.Vector3(focusX, 1.4, 0);
    // Anim rail hook - gunlab's right panel drives all bodies in
    // lockstep so a state flaw (ski tuck, strafe stride) shows at once.
    proxy.userData.anims = {
      set: (s: AnimationState): void => { for (const m of models) {m.forceAnimationState(s);} },
      dir: (f: number, side: number): void => { for (const m of models) {m.setLocomotionVector(f, side);} },
      cur: (): AnimationState => models[0]?.animationState,
      // Authored rest pose - the T-pose the builder/skeleton bind to.
      bind: (): void => { for (const m of models) {m.setBindPose();} },
      // Weapon picker - swaps each body's hand prop to the real weapon
      // silhouette so scale reads against the lineup.
      weapon: (wt: number): void => { for (const m of models) {m.setWeapon(wt);} },
      // Team paint preview - neutral restores; red/blue tint the bodies.
      team: (t: string): void => { teamSel = t; for (const m of models) {applyTeam(m);} },
      // Enemy-mark overlay - outline hull / fresnel rim / both, combined
      // with whatever tint is picked.
      mark: (t: string): void => { markSel = t; for (const m of models) {applyTeam(m);} },
      // Mark color side - enemy/ally/neutral.
      side: (t: string): void => { sideSel = t; for (const m of models) {applyTeam(m);} },
      // The real kill effect - posed body parts + debris burst + impulse,
      // same path gibVictim takes on the wire.
      gib: (speed = 1): void => {
        for (const m of models) {
          spawnGibFx(m, { debris, flashes, downAt }, elapsed, speed);
        }
      },
      // Juicy gib - staged: flash WHILE the body is still up (~90ms of
      // anticipation), then the model hides as wave 1 of its real chunks
      // flies, wave 2 lands ~50ms later. The flash is the cover for the
      // body→pieces swap; the stagger reads as tearing, not teleport.
      gibJuicy: (speed = 1): void => {
        for (const m of models) {
          spawnJuicyGibFx(m, { debris, flashes, downAt, decals, pending }, elapsed, speed);
        }
      },
      // Verlet ragdoll - same sim RemotePlayer.playDeath drives. The body
      // stays on screen and flops under the point constraints.
      ragdoll: (speed = 1): void => {
        for (const m of models) {
          const inner = (m as unknown as { model?: THREE.Object3D }).model;
          if (!inner) {continue;}
          const r = new VerletRagdoll(collectBones(inner), new THREE.Vector3(0, 1.2, -1).multiplyScalar(speed));
          if (!r.valid) {continue;}
          ragdolls.set(m, { r, t: elapsed, s: speed });
          // Same drop as playDeath - the held gun detaches and arcs free.
          const gun = (m as unknown as { gunCtl?: { group?: THREE.Object3D } }).gunCtl?.group;
          if (gun) {gunDrops.push({ g: new GunDrop(gun, LAB_SCENE, r ? new THREE.Vector3(0, 1.2, -1).multiplyScalar(speed) : new THREE.Vector3()), s: speed });}
        }
      },
    };
    // Wire toggle rides along: gunlab calls this on every ▧ wire flip so
    // the class hit capsules show exactly while the tri overlay does.
    proxy.userData.colliderWire = (on: boolean): void => {
      for (const m of models) {m.setColliderVisible(on, true);}
    };
    proxy.userData.disposeCreature = (): void => { pending.length = 0; for (const d of debris) {d.d.dispose();} for (const f of flashes) {f.m.geometry.dispose(); (f.m.material as THREE.Material).dispose();} for (const d of decals) {d.m.geometry.dispose(); (d.m.material as THREE.Material).dispose();} for (const m of models) {m.dispose();} previewLive.tick = null; };
    previewLive.tick = (dt): void => {
      elapsed += dt;
      for (const m of models) {m.update(dt);}
      tickLineupDebris(debris, dt, elapsed);
      tickLineupFlashes(flashes, elapsed);
      tickLineupDecals(decals, elapsed);
      for (let i = pending.length - 1; i >= 0; i -= 1) {
        if (elapsed >= pending[i]!.at) {pending[i]!.fn(); pending.splice(i, 1);}
      }
      for (const g of gunDrops) {g.g.step(dt * g.s, LAB_TERRAIN);}
      for (const [m, e] of ragdolls) {
        e.r.step(dt * e.s, LAB_TERRAIN); e.r.apply(); // after m.update so our writes win
        if (e.r.still > 0.5) {ragdolls.delete(m);} // settled - freeze on the final pose
      }
      for (const [m, d] of downAt) {
        if (elapsed - d.t > 1.6 / d.s) {m.setVisible(true); m.forceAnimationState('idle'); downAt.delete(m);}
      }
    };
    return proxy;
  };
}
const SOLO_X = 0;
const BRUTE_ENTRY: LineupEntry = ['brute' as PlayerModelVariant, 4.4, 'brute', 3, 'heavy', false];
const BRAWLER_ENTRY: LineupEntry = ['brawler' as PlayerModelVariant, 6.4, 'brawler', 2.4, 'medium', false];
const SCOUT_ENTRY: LineupEntry = ['scout' as PlayerModelVariant, 8.2, 'scout', 2, 'light', false];
export const CLASSES: [label: string, build: () => THREE.Group][] = [
  ['classes', mkLineup(CLASS_LINEUP.map(([cls, x, ly]): LineupEntry => [CLASS_BODY_VARIANT[cls] as PlayerModelVariant, x, cls, ly, cls, CLASS_BODY_MAT_REV.has(cls), CLASS_MODEL_SCALE[cls]]), 1.25, 9.6, 1.25)],
  ['light',  mkLineup([[CLASS_BODY_VARIANT.light as PlayerModelVariant, SOLO_X, 'light', 2.1, 'light', CLASS_BODY_MAT_REV.has('light'), CLASS_MODEL_SCALE.light]])],
  ['medium', mkLineup([[CLASS_BODY_VARIANT.medium as PlayerModelVariant, SOLO_X, 'medium', 2.5, 'medium', CLASS_BODY_MAT_REV.has('medium'), CLASS_MODEL_SCALE.medium]])],
  ['heavy',  mkLineup([[CLASS_BODY_VARIANT.heavy as PlayerModelVariant, SOLO_X, 'heavy', 3.2, 'heavy', CLASS_BODY_MAT_REV.has('heavy'), CLASS_MODEL_SCALE.heavy]])],
  ['brute',  mkLineup([[BRUTE_ENTRY[0], SOLO_X, 'brute', 3, 'heavy', false]])],
  ['juggernaut', mkLineup([['juggernaut' as PlayerModelVariant, SOLO_X, 'juggernaut', 3, 'heavy', false]])],
  ['jugg og', mkLineup([['juggernaut_og' as PlayerModelVariant, SOLO_X, 'jugg og', 3, 'heavy', false]])],
  ['Heavy Lineup', mkLineup([
    // bld + scp are benched - the Blender sculpts aren't lineup quality.
    [CLASS_BODY_VARIANT.heavy as PlayerModelVariant, -7.7, 'heavy', 3.2, 'heavy', CLASS_BODY_MAT_REV.has('heavy'), CLASS_MODEL_SCALE.heavy],
    ['juggernaut' as PlayerModelVariant, -5.5, 'jugg', 3, 'heavy', false],
    ['juggernaut_og' as PlayerModelVariant, -3.3, 'og', 3, 'heavy', false],
    ['juggernaut_brick' as PlayerModelVariant, -1.1, 'brick', 3, 'heavy', false],
    ['juggernaut_wedge' as PlayerModelVariant, 1.1, 'wedge', 3, 'heavy', false],
    ['juggernaut_kit' as PlayerModelVariant, 3.3, 'kit', 3, 'heavy', false],
    ['juggernaut_shell' as PlayerModelVariant, 5.5, 'shell', 3, 'heavy', false],
  ], -1.1, 14, 0)],
  ['Light Lineup', mkLineup([
    ['scout' as PlayerModelVariant, -4.4, 'scout', 2, 'light', false],
    ['light_plate' as PlayerModelVariant, -2.2, 'plate', 2, 'light', false],
    ['light_brick' as PlayerModelVariant, 0, 'brick', 2, 'light', false],
    ['light_shell' as PlayerModelVariant, 2.2, 'shell', 2, 'light', false],
  ], -1.1, 6.5, 0)],
  ['dreadnought', mkLineup([['dreadnought' as PlayerModelVariant, SOLO_X, 'dreadnought', 3, 'heavy', false]])],
  ['brawler', mkLineup([[BRAWLER_ENTRY[0], SOLO_X, 'brawler', 2.4, 'medium', false]])],
  ['scout',  mkLineup([[SCOUT_ENTRY[0], SOLO_X, 'scout', 2, 'light', false]])],
  // Legacy class bodies - pre-swap rigs kept for side-by-side compare.
  // The old GLBs face -Z, the M2M rigs +Z - the π yaw keeps fronts to camera.
  ['legacy', mkLineup([
    ['mannequin' as PlayerModelVariant, -1.9, 'light(mann)', 2.1, 'light', true, undefined, Math.PI],
    ['mannequin' as PlayerModelVariant, 0, 'medium(mann)', 2.5, 'medium', false, undefined, Math.PI],
    ['polyart' as PlayerModelVariant, 2.4, 'heavy(poly)', 3.2, 'heavy', false, undefined, Math.PI],
  ], 0.3, 9.6, 0.3)],
  ['mann',  mkLineup([['mannequin' as PlayerModelVariant, SOLO_X, 'mannequin', 2.5, 'medium', false, undefined, Math.PI]])],
  ['polyart', mkLineup([['polyart' as PlayerModelVariant, SOLO_X, 'polyart', 3.2, 'heavy', false, undefined, Math.PI]])],
];

// Shell picks - one rail entry per unique (meshType, bodyRadius) across
// the real weapon configs, same geometry+material the live pool uses.
export const PROJECTILES: [label: string, build: () => THREE.Group][] = (() => {
  const seen = new Set<string>();
  const rows: [label: string, build: () => THREE.Group][] = [];
  for (const c of WEAPON_CONFIGS) {
    const key = `${c.meshType}:${c.bodyRadius}`;
    if (seen.has(key)) {continue;}
    seen.add(key);
    const cfg = c;
    rows.push([cfg.displayName ?? cfg.name, (): THREE.Group<THREE.Object3DEventMap> => {
      const g = new THREE.Group();
      g.add(shellMesh(cfg));
      return g;
    }]);
  }
  return rows;
})();
