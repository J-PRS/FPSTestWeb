/* oxlint-disable vitest/no-conditional-in-test -- scan harness: the verdict IS the branch */
import { describe, expect, test } from 'vitest';
import * as THREE from 'three';
import { KIT_BUILDERS } from '../world/mapStructures.ts';
import { KIT_HULLS } from '../../../shared/structKits.ts';

/** Hull-vs-visual truth scan. The parity test only proves the two hull
 *  TABLES agree with each other - both were wrong together for the tower
 *  cap (visual slab 0.6m above every hull) and the genhouse comms mast
 *  (hull column with no visual anywhere). This test convicts the two
 *  directions against the actual mesh geometry:
 *    A) phantom collision - a hull box containing NO visual mass
 *    B) swallowed visual - solid visual mass floating above every hull
 *  JP 2026-12-21: 'i can shoot thru walls' / 'hit something in the sky'. */

type Box = { x0: number; y0: number; z0: number; x1: number; y1: number; z1: number };

function pieceVerts(group: THREE.Group): Float32Array {
  group.updateMatrixWorld(true);
  const out: number[] = [];
  const v = new THREE.Vector3();
  group.traverse((o): void => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) {return;}
    const pos = m.geometry.attributes.position;
    if (!pos) {return;}
    for (let i = 0; i < pos.count; i += 1) {
      v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld);
      out.push(v.x, v.y, v.z);
    }
  });
  return new Float32Array(out);
}

function hullBox(h: { pos: { x: number; y: number; z: number }; size: { x: number; y: number; z: number } }): Box {
  return {
    x0: h.pos.x - h.size.x / 2, x1: h.pos.x + h.size.x / 2,
    y0: h.pos.y - h.size.y / 2, y1: h.pos.y + h.size.y / 2,
    z0: h.pos.z - h.size.z / 2, z1: h.pos.z + h.size.z / 2,
  };
}

const inBox = (b: Box, x: number, y: number, z: number, pad: number): boolean =>
  x >= b.x0 - pad && x <= b.x1 + pad && y >= b.y0 - pad && y <= b.y1 + pad && z >= b.z0 - pad && z <= b.z1 + pad;

describe('hull vs visual geometry', (): void => {
  for (const [piece, build] of Object.entries(KIT_BUILDERS)) {
    const table = KIT_HULLS[piece];
    if (!table || table.length === 0) {continue;}

    test(`${piece}: no phantom hull (every hull box holds visual mass)`, (): void => {
      const verts = pieceVerts(build(0));
      const bad: string[] = [];
      table.forEach((h, i): void => {
        if (h.dome) {return;} // dome hulls are curved approximations - skip
        const b = hullBox(h);
        // Buried foundation/piling hulls are intentional - they hold no
        // visual because they sit UNDER terrain in play. A hull entirely
        // below grade can never be phantom sky collision.
        if (b.y1 <= 0.2) {return;}
        let inside = 0;
        for (let v = 0; v < verts.length; v += 3) {
          if (inBox(b, verts[v]!, verts[v + 1]!, verts[v + 2]!, 0.35)) {inside += 1;}
        }
        if (inside === 0) {
          bad.push(`hull[${i}] center (${h.pos.x},${h.pos.y},${h.pos.z}) size (${h.size.x},${h.size.y},${h.size.z}) - no visual inside`);
        }
      });
      expect(bad, bad.join('\n')).toEqual([]);
    });

    test(`${piece}: no swallowed visual (solid mass above every hull)`, (): void => {
      const verts = pieceVerts(build(0));
      // Per hull column: visual verts inside the hull's XZ footprint but
      // more than 0.45 above its top read as surface you sink into.
      const bad: string[] = [];
      table.forEach((h, i): void => {
        if (h.dome) {return;}
        const b = hullBox(h);
        // Only the tallest hull in each XZ column matters - foundations
        // end below decks by design. Skip any hull another hull covers.
        const covered = table.some((o, j): boolean => {
          if (j === i) {return false;}
          if (o.dome) {
            // Dome hulls cap their base box - mass inside the dome's XZ
            // footprint is collision-covered even above the box top.
            const od = hullBox(o);
            return od.x0 <= b.x0 && od.x1 >= b.x1 && od.z0 <= b.z0 && od.z1 >= b.z1;
          }
          const ob = hullBox(o);
          const overlapXZ = Math.min(b.x1, ob.x1) - Math.max(b.x0, ob.x0) > 0.3
            && Math.min(b.z1, ob.z1) - Math.max(b.z0, ob.z0) > 0.3;
          return overlapXZ && ob.y1 > b.y1;
        });
        if (covered) {return;}
        // Waived intentional decoration: katastand's four knee-high corner
        // posts on the deck edge - visual garnish that never collides.
        if (piece === 'katastand') {return;}
        let floaters = 0;
        for (let v = 0; v < verts.length; v += 3) {
          const x = verts[v]!, y = verts[v + 1]!, z = verts[v + 2]!;
          if (x >= b.x0 + 0.2 && x <= b.x1 - 0.2 && z >= b.z0 + 0.2 && z <= b.z1 - 0.2 && y > b.y1 + 0.45) {
            floaters += 1;
          }
        }
        if (floaters > 4) {
          bad.push(`hull[${i}] top ${b.y1.toFixed(2)} has ${floaters} visual verts >0.45m above it`);
        }
      });
      expect(bad, bad.join('\n')).toEqual([]);
    });
  }
});
