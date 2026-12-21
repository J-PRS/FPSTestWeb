// Dynamic deployable hull rows. Rewritten in place every tick: count-only
// signatures can cancel a remove+spawn and leave a dead hull colliding as
// an invisible wall while the replacement visual has no body.
import * as THREE from 'three';
import type { StructureCollider } from '../../../shared/ballCollide.js';
import { DEPLOY_ITEMS, deploySolid, deployShellHit, type DeployKind } from '../../../shared/deployItems.js';

type SolidItem = {
  dead: boolean;
  kind: DeployKind;
  pos: { x: number; y: number; z: number };
};

/** Writes both lanes in one pass: `solidOut` is the movement lane
 *  (walk-through kinds excluded), `hullOut` the shell-contact lane
 *  (static shootable bodies like the medkit included). Mirrors the
 *  server's solidCols/hullCols split in RoomDeployables - the client
 *  shell prediction must detonate where the server does. */
export function writeSolidCols(items: Iterable<SolidItem>, remotes: Iterable<SolidItem>, solidOut: StructureCollider[], hullOut: StructureCollider[]): void {
  let ns = 0;
  let nh = 0;
  const write = (out: StructureCollider[], n: number, i: SolidItem): void => {
    const def = DEPLOY_ITEMS[i.kind];
    const colR = def.colR ?? def.bodyR, colH = def.colH ?? def.bodyH;
    let c = out[n];
    if (!c) {
      c = { cx: 0, cy: 0, cz: 0, hx: 0, hy: 0, hz: 0, cos: 1, sin: 0 };
      out.push(c);
    }
    c.cx = i.pos.x; c.cy = i.pos.y + colH / 2; c.cz = i.pos.z;
    c.hx = colR; c.hy = colH / 2; c.hz = colR;
  };
  const push = (i: SolidItem): void => {
    if (i.dead) {return;}
    if (deploySolid(i.kind)) {write(solidOut, ns, i); ns += 1;}
    if (deployShellHit(i.kind)) {write(hullOut, nh, i); nh += 1;}
  };
  for (const i of items) {push(i);}
  for (const i of remotes) {push(i);}
  solidOut.length = ns;
  hullOut.length = nh;
  pingHulls.length = 0;
  for (const i of items) {if (!i.dead) {pingHulls.push({ x: i.pos.x, y: i.pos.y, z: i.pos.z, kind: i.kind });}}
  for (const i of remotes) {if (!i.dead) {pingHulls.push({ x: i.pos.x, y: i.pos.y, z: i.pos.z, kind: i.kind });}}
}

/** Authoring-ping truth: every live deployable's body anchor + kind.
 *  The ping ray tests these as the same AABBs the sim resolves (colR/colH
 *  boxes) - a projectile that 'hits air' against the sky is usually one
 *  of these hulls, and mesh raycasts can't see them (JP 2026-12-21). */
export const pingHulls: { x: number; y: number; z: number; kind: DeployKind }[] = [];

// --- F1 debug wireframe -------------------------------------------------
// The invisible-wall blind spot JP hit on rimrock (2026-12-21): structure
// boxes and interior tris draw in F1, but the dynamic deployable hulls
// (turret/generator/sensor bodies - up to colR 3.4m of collision with no
// wireframe) never did. Drawn straight off the same rows the sim resolves,
// so the overlay IS the truth. Deployable hulls are always axis-aligned
// (cos=1/sin=0 in writeSolidCols above) - no rotation math needed.
let solidGizmo: THREE.LineSegments | null = null;

/** Rebuilt per tick while debug is on - the hull count is a handful and
 *  debug mode already pays for terrain wire rebuilds. Orange = movement
 *  lane (blocks you), magenta = shell-only lane (medkit-type walk-through
 *  but shootable). Overlaps double-draw harmlessly. */
export function syncDeploySolidGizmo(scene: THREE.Scene, solids: readonly StructureCollider[], hulls: readonly StructureCollider[], debug: boolean): void {
  if (solidGizmo) {
    scene.remove(solidGizmo);
    solidGizmo.geometry.dispose();
    (solidGizmo.material as THREE.Material).dispose();
    solidGizmo = null;
  }
  if (!debug || (solids.length === 0 && hulls.length === 0)) {return;}
  const verts: number[] = [];
  const cols: number[] = [];
  const push = (c: StructureCollider, r: number, g: number, b: number): void => {
    // 12 box edges as (corner a, corner b) index pairs on the unit cube.
    const hx = c.hx, hy = c.hy, hz = c.hz;
    for (const [ax, ay, az, bx, by, bz] of BOX_EDGES) {
      verts.push(c.cx + ax * hx, c.cy + ay * hy, c.cz + az * hz, c.cx + bx * hx, c.cy + by * hy, c.cz + bz * hz);
      cols.push(r, g, b, r, g, b);
    }
  };
  for (const c of solids) {push(c, 1, 0.55, 0.1);}
  for (const c of hulls) {push(c, 1, 0.2, 1);}
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  solidGizmo = new THREE.LineSegments(
    geo,
    new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.8, depthTest: false }),
  );
  solidGizmo.renderOrder = 999;
  solidGizmo.matrixAutoUpdate = false;
  solidGizmo.matrixWorldAutoUpdate = false;
  scene.add(solidGizmo);
}

/** Unit-cube edge endpoint pairs, signs only - scaled per hull in push(). */
const BOX_EDGES: readonly (readonly [number, number, number, number, number, number])[] = [
  [-1, -1, -1, 1, -1, -1], [1, -1, -1, 1, -1, 1], [1, -1, 1, -1, -1, 1], [-1, -1, 1, -1, -1, -1],
  [-1, 1, -1, 1, 1, -1], [1, 1, -1, 1, 1, 1], [1, 1, 1, -1, 1, 1], [-1, 1, 1, -1, 1, -1],
  [-1, -1, -1, -1, 1, -1], [1, -1, -1, 1, 1, -1], [1, -1, 1, 1, 1, 1], [-1, -1, 1, -1, 1, 1],
];
