import { dcos, dsin } from './dmath.ts';
// structKits.ts - collision hull tables for the structKit pieces in
// client/src/structures/. Pure data so BOTH ends can use it: the server
// expands `kind:'kit'` spec entries into yaw-OBBs, the client renders
// the real builder. pos = box CENTER in piece-local space (origin at
// ground). Keep in step with the builders - each piece's hull table is
// the contract between its authored spec and its rendered mesh.
export interface Vec3like { x: number; y: number; z: number }

export interface KitHull {
  pos: Vec3like; size: Vec3like; rotY?: number;
  /** Hemisphere radius - the entry is a dome cap, not a box. pos.y/size.y
   *  bound it (spring line at pos.y - size.y/2); size.x/z stay 2r so the
   *  bounding-box consumers (index, overlap lint) work unchanged. */
  dome?: number;
}

/** Fold sub-piece hulls into a parent frame - mirrors compound() in
 *  structKit.ts (same yaw math: x' = x·cos + z·sin, z' = -x·sin + z·cos). */
function fold(entries: readonly (readonly [KitHull[], number, number] | readonly [KitHull[], number, number, number])[]): KitHull[] {
  const out: KitHull[] = [];
  for (const [hulls, x, z, rotY = 0] of entries) {
    const c = dcos(rotY), s = dsin(rotY);
    for (const h of hulls) {
      out.push({
        pos: { x: h.pos.x * c + h.pos.z * s + x, y: h.pos.y, z: -h.pos.x * s + h.pos.z * c + z },
        size: h.size,
        rotY: rotY + (h.rotY ?? 0) || undefined,
        dome: h.dome,
      });
    }
  }
  return out;
}
// oxlint-disable-next-line max-params -- hull-table constructor: the positional box(x,y,z,w,h,d) IS the data, an options bag would double every table entry's width for zero read gain
const box = (x: number, y: number, z: number, w: number, h: number, d: number, rotY?: number): KitHull =>
  ({ pos: { x, y, z }, size: { x: w, y: h, z: d }, rotY });

/** Hemisphere-on-plinth - the cap is a REAL dome collider (segment
 *  sweep solves the sphere quadratic, bodies read the closed-form cap
 *  height), so no box approximation eats the air over the slope. The
 *  plinth stays boxy: an octagonal skirt pair is close enough there. */
const domeHulls = (r: number, b = 1.8): KitHull[] => [
  // Full-width plinth only to grade; the deep footing NECKS below like
  // the visual skirt's root - a fat underground box would swallow
  // neighboring walls' hulls in authored compounds.
  box(0, (b + 0.7) / 2, 0, r * 1.85, b - 0.7, r * 1.85),
  box(0, (b + 0.7) / 2, 0, r * 1.85, b - 0.7, r * 1.85, Math.PI / 4),
  box(0, -6, 0, r * 1.2, 10, r * 1.2),                          // buried root piling (-11...-1) - THE ground contact; pieces seat on footprint max so the plinth is intentionally elevated
  { pos: { x: 0, y: b + r / 2, z: 0 }, size: { x: r * 2, y: r, z: r * 2 }, dome: r },
];

// - per-piece hulls, matching structures.ts builder defaults - 
// Builder sidecar (structures.ts mkWallRun): pos.y = h/2, size.y = h+0.4
// - center sits lower so the skirt buries instead of floating collision
// 0.4m above the visual wall top.
const WALLRUN_18: KitHull[] = [box(0, 2.1, 0, 20.4, 4.6, 1.8)];
// Short runs for authored compounds - mkWallRun(8)/(6)/(7@2.2).
const WALLSTUB_8: KitHull[] = [box(0, 2.1, 0, 10.4, 4.6, 1.8)];
const CURTAIN_6: KitHull[] = [box(0, 2.1, 0, 8.4, 4.6, 1.8)];
const LOWWALL_7: KitHull[] = [box(0, 1.1, 0, 9.4, 2.6, 1.8)];
const ENDPOST_2: KitHull[] = [box(0, 2.3, 0, 2, 4.6, 2)];
const ENDPOST_3: KitHull[] = [box(0, 2.3, 0, 3, 4.6, 3)];
// Wall-stub hulls share the mkWallRun sidecar: pos.y = h/2.

// Tall gate face (~21m): stubs at ±7.15, mouth towers at ±3.9, full-
// height slot. Hoisted so bastion can fold the same hull set twice.
const GATEHOUSE: KitHull[] = [
  box(-7.15, 10, 0, 9.7, 20.4, 1.8),
  box(7.15, 10, 0, 9.7, 20.4, 1.8),
  box(-3.9, 10.8, 0, 3.4, 21.6, 3.4),
  box(3.9, 10.8, 0, 3.4, 21.6, 3.4),
];

// Power vault hulls (mkGenHouse 16×14, h=7, rear door -Z). Hoisted so
// the bastion fold can reuse the same set.
const GENHOUSE: KitHull[] = [
  // Walls and deck carry a ~22m foundation below the base plane: the
  // vault seats on the footprint MAX (deck must clear dirt), so the
  // downhill face needs buried skirt to stand on, not air.
  ...fold([
    [[box(0, -7.5, 0, 18.4, 29.4, 1.8)], 0, 7],
    [[box(0, -7.5, 0, 16.4, 29.4, 1.8)], -8, 0, Math.PI / 2],
    [[box(0, -7.5, 0, 16.4, 29.4, 1.8)], 8, 0, Math.PI / 2],
    [[box(0, -7.5, 0, 5.5, 29.4, 1.8)], -5.25, -7],
    [[box(0, -7.5, 0, 5.5, 29.4, 1.8)], 5.25, -7],
    [[box(0, -7.3, 0, 2, 29.4, 2)], -3, -7],
    [[box(0, -7.3, 0, 2, 29.4, 2)], 3, -7],
  ]),
  box(0, -10.5, 0, 14.8, 23, 12.8), // deck → foundation fill
  box(0, 7.5, 0, 16, 1, 14),        // roof
  // Comms mast - the antenna IS rendered (mkCommsMast on the vent crown)
  // but the visual is 0.3 thin; the hull used to be a 2.2-wide column of
  // invisible sky-collision (JP hit it aiming at open sky 2026-12-21).
  // Tightened to 0.7 - still forgiving for a needle, no longer a wall.
  box(0, 13.25, 0, 0.7, 6.9, 0.7),   // comms mast on the vent crown - covers the antenna tip
  box(0, 9, 0, 4.4, 1.6, 3.2),      // vent stack
];

// Bunker hulls (mkBunker 12×10, door +Z) - hoisted for the bastion fold.
const BUNKER: KitHull[] = [
  ...fold([
    [[box(0, 2.1, 0, 14.4, 4.6, 1.8)], 0, -5],
    [[box(0, 2.1, 0, 12.4, 4.6, 1.8)], -6, 0, Math.PI / 2],
    [[box(0, 2.1, 0, 12.4, 4.6, 1.8)], 6, 0, Math.PI / 2],
    [[box(0, 2.1, 0, 3.75, 4.6, 1.8)], -4.125, 5],
    [[box(0, 2.1, 0, 3.75, 4.6, 1.8)], 4.125, 5],
    [ENDPOST_2, -2.75, 5],
    [ENDPOST_2, 2.75, 5],
  ]),
  box(0, 4.6, 0, 12, 0.8, 10), // roof
];

export const KIT_HULLS: Record<string, KitHull[]> = {
  // Base pieces
  // Deck box above grade + a necked root piling below (mirrors the
  // loft's taper) - fat footing underground would clash with neighbors.
  katastand: [box(0, 1.95, 0, 6.4, 2.5, 6.4), box(0, -6.5, 0, 4, 13, 4)],
  // Hull top rides 0.6 past the shaft top: the cap plate visual (thick
  // 0.6) sits ON the shaft at h, so a hull ending at h let feet and
  //  turret bases sink into the black cap - JP's 'no collision on the
  //  top slab' 2026-12-21.
  tower:     [box(0, 6.3, 0, 9, 12.6, 9)],
  wallrun:   WALLRUN_18,
  wallstub:  WALLSTUB_8,
  curtain:   CURTAIN_6,
  lowwall:   LOWWALL_7,
  gendome:   domeHulls(5),
  landpad:   [box(0, 0.9, 0, 9.45, 1.8, 9.45)],
  // Sky-arena tiles - the Air Arena's walkway grid. arenapanel is a 12m
  // grated deck tile (top at 2.2), arenapier the column under it (18m
  // of shaft, scaled up for the long drops).
  arenapanel:[box(0, 1.1, 0, 12, 2.2, 12)],
  // Two boxes approximating the pier loft's taper (4.2m at the foot, 2.8m at
  // the head) - one 4.2 box put collision 0.7m proud of the visible head, so
  // a body flying past the shaft's neck hit invisible geometry.
  arenapier: [box(0, 5.4, 0, 4.2, 10.8, 4.2), box(0, 15.3, 0, 2.9, 9, 2.9)],
  commast:   [box(0, 5.95, 0, 2.2, 11.9, 2.2)], // covers the antenna tip decor
  ramp:      [box(0, 1.25, 6, 5, 2.5, 12)],
  wallgate:  fold([
    [[box(0, 2.1, 0, 6, 4.6, 1.8)], -6, 0],
    [[box(0, 2.1, 0, 6, 4.6, 1.8)], 6, 0],
    [ENDPOST_3, -3, 0],
    [ENDPOST_3, 3, 0],
  ]),
  // Enterables - wall hulls stay separate so interiors are hollow.
  bunker: BUNKER,
  flagtower: [
    ...fold([
      [[box(0, 2.2, 0, 10.4, 4.8, 1.8)], 0, -4],
      [[box(0, 2.2, 0, 10.4, 4.8, 1.8)], -4, 0, Math.PI / 2],
      [[box(0, 2.2, 0, 10.4, 4.8, 1.8)], 4, 0, Math.PI / 2],
      [[box(0, 2.2, 0, 2.5, 4.8, 1.8)], -2.75, 4],
      [[box(0, 2.2, 0, 2.5, 4.8, 1.8)], 2.75, 4],
      [[box(0, 2.4, 0, 2, 4.8, 2)], -1.9, 4],
      [[box(0, 2.4, 0, 2, 4.8, 2)], 1.9, 4],
    ]),
    box(0, 4.75, 0, 10.9, 0.7, 10.9), // ledge
    box(0, 7.8, 0, 5.76, 6.8, 5.76), // shaft - extends over the spire cap so the 11.1 perch stands on collision, not air
  ],
  // Power vault - mirrors mkGenHouse (16×14, h=7, rear door on -Z).
  // Deck + roof hulls ride with the folded walls so the interior floor
  // is structure, not terrain.
  genhouse: GENHOUSE,
  // Midfield scatter
  pillar:  [box(0, 5.55, 0, 3, 11.1, 3)], // covers the cap plate (thick 0.5) - was sinking into the cap
  obelisk: [box(0, 7.35, 0, 3.36, 14.7, 3.36)], // covers the needle tip
  shard:   [box(1, 4.6, 0, 4.08, 9.2, 4.08)], // w=3.4 × 1.2 visual pad
  boulder: [box(0, 1, 0, 3.6, 2, 3.6)],
  // mkArch feet are leaning slabs (w=2.6, h=7.4), not end posts.
  arch:    [box(-4.5, 3.7, 0, 2.6, 7.4, 2.6), box(4.5, 3.7, 0, 2.6, 7.4, 2.6),
            box(0, 7.85, 0, 11.6, 1.1, 1.4)],
  // Tall gate face (~21m - a jet hop over it is a real climb): stubs at
  // ±7.15, mouth towers at ±3.9. The slot between them is FULL height - 
  // a 'shield' spec seats the whole opening, so a dead generator leaves
  // a real breach instead of a doggy door.
  gatehouse: GATEHOUSE,
  // The whole compound - mirrors mkBastion's layout table.
  bastion: fold([
    // genhouse straddles the rear wall - half out, door face in midfield.
    [GENHOUSE, 0, -23],
    // West column tower+dome, east column bunker+pad, comms on the axis.
    [[box(0, 7.3, 0, 10, 14.6, 10)], -13, -9], // +0.6 covers the column tower cap plate
    [BUNKER, 13, -9, -Math.PI / 2],
    [domeHulls(4.6), -13, 9],
    [[box(0, 0.9, 0, 8.82, 1.8, 8.82)], 13, 9],
    [[box(0, 5.95, 0, 2.2, 11.9, 2.2)], 0, -14], // commast cover incl. tip
    // Front: gatehouse + curtains ending at the corner towers.
    [GATEHOUSE, 0, 18],
    [[box(0, 2.1, 0, 9.4, 4.6, 1.8)], -15.5, 18],
    [[box(0, 2.1, 0, 9.4, 4.6, 1.8)], 15.5, 18],
    // Side faces: gatehouse each + curtains fore and aft.
    [GATEHOUSE, -20, -1, -Math.PI / 2],
    [GATEHOUSE, 20, -1, Math.PI / 2],
    [[box(0, 2.1, 0, 8.4, 4.6, 1.8)], -20, -16.5, -Math.PI / 2],
    [[box(0, 2.1, 0, 8.4, 4.6, 1.8)], -20, 14.5, -Math.PI / 2],
    [[box(0, 2.1, 0, 8.4, 4.6, 1.8)], 20, -16.5, Math.PI / 2],
    [[box(0, 2.1, 0, 8.4, 4.6, 1.8)], 20, 14.5, Math.PI / 2],
    // Rear stubs flank the vault door gap and run to the side curtains.
    [[box(0, 2.1, 0, 14.4, 4.6, 1.8)], -14, -23],
    [[box(0, 2.1, 0, 14.4, 4.6, 1.8)], 14, -23],
    // Corner towers - endPost(5, 4.5): every curtain/wall end is
    // swallowed by the post, nothing pokes through the joint.
    [[box(0, 2.7, 0, 4.5, 5.4, 4.5)], -20, 18],
    [[box(0, 2.7, 0, 4.5, 5.4, 4.5)], 20, 18],
    [[box(0, 2.7, 0, 4.5, 5.4, 4.5)], -20, -21.75],
    [[box(0, 2.7, 0, 4.5, 5.4, 4.5)], 20, -21.75],
  ]),
};

export const KIT_PIECES = Object.keys(KIT_HULLS);

/** Pieces that may carry a flag home - local Y of the STANDING surface
 *  (× spec scale). katastand's slab tops at 3.2; flagtower's flag perch
 *  is the spire cap top (~11.1) - JP's authoring call 2026-12-21: the
 *  flag rides the tower crown, not the mid ledge.
 *  flagStandTop snaps bases onto these; every other kit is ignored. */
export const KIT_STAND_TOP: Record<string, number> = {
  katastand: 3.2,
  flagtower: 11.1,
  // Sky-arena deck tile - a flag authored on a panel homes on its deck
  // rather than being read as a terrain mesa and walked downhill.
  arenapanel: 2.2,
};

/** Spec y is advisory for kit pieces - same rule flag homes already
 *  live by: seat the base plane on the actual heightfield so authored
 *  maps can't float or bury. The wire echoes the spec objects, so
 *  mutating in place carries the seated height to clients for free.
 *
 *  Seating reads the LOWEST sample across the footprint, not the center:
 *  a piece straddling a dune edge with center-height seating hangs its
 *  ends in the air (walls, gatehouses - wide and exactly the wrong
 *  pieces to float). Burying the uphill side is the designed look - 
 *  every kit's skirt expects a metre or two of dirt. */
/** Enterables with their own deck (genhouse's slab tops at +1m) seat
 *  HIGH instead: base on the max sample so the floor clears terrain
 *  everywhere inside - walking into a building onto dirt is the bug.
 *  Node structures too: their footing runs 12m under the base plane
 *  precisely so the piece can seat PROUD. */
const DECKED_PIECES = new Set(['genhouse', 'gendome', 'katastand']);

/** A shield pane's footprint reach - its own half-extents, no hulls. */
function paneReach(size: Vec3like | undefined): number {
  return Math.max(size?.x ?? 0, size?.z ?? 0) / 2;
}

/** Farthest hull corner of a kit piece in world XZ, scale applied -
 *  the reach a terrain probe must cover to seat the whole footprint. */
function kitReach(piece: string, k: number): number {
  let reach = 0;
  for (const h of KIT_HULLS[piece] ?? []) {
    reach = Math.max(reach,
      (Math.abs(h.pos.x) + h.size.x / 2) * k,
      (Math.abs(h.pos.z) + h.size.z / 2) * k);
  }
  return reach;
}

/** Terrain min/max over center + the four footprint extremes. Five
 *  probes per piece is enough - terrain is a smooth heightfield, a
 *  knife-edge between corners can't exceed the corner samples by much. */
function probeRange(pos: Vec3like, cos: number, sin: number, reach: number, getHeight: (x: number, z: number) => number | undefined): { min: number; max: number } {
  let min = Infinity, max = -Infinity;
  for (const [ox, oz] of [[0, 0], [reach, 0], [-reach, 0], [0, reach], [0, -reach]] as const) {
    const h = getHeight(pos.x + ox * cos + oz * sin,
                        pos.z - ox * sin + oz * cos);
    if (h === undefined) {continue;}
    if (h < min) {min = h;}
    if (h > max) {max = h;}
  }
  return { min, max };
}

export function seatKits(
  list: readonly { kind: string; pos: Vec3like; size?: Vec3like; piece?: string; rotY?: number; scale?: number }[] | undefined,
  getHeight: (x: number, z: number) => number | undefined,
): void {
  if (!list) {return;}
  for (const s of list) {
    // 'shield' panes seat their BASE on the field too - a pane authored
    // a metre off the ground either floats (enemies ski under a "gate")
    // or buries (an opaque seam eats the bottom of the arch).
    if (s.kind !== 'kit' && s.kind !== 'shield') {continue;}
    // Footprint reach in world XZ: farthest hull corner (kits - rotY of
    // the spec itself moves with the piece, so sample its yaw) or the
    // pane's own half-extents.
    const k = s.scale ?? 1;
    const reach = s.kind === 'kit' ? kitReach(s.piece ?? '', k) : paneReach(s.size);
    if (s.kind === 'kit' && reach === 0) {continue;} // unknown piece - nothing to seat
    const cos = dcos(s.rotY ?? 0), sin = dsin(s.rotY ?? 0);
    // Enterables with their own deck (genhouse's slab tops at +1m) seat
    // HIGH instead: base on the max sample so the floor clears terrain
    // everywhere inside - walking into a building onto dirt is the bug.
    // Node structures too: their footing runs 12m under the base plane
    // precisely so the piece can seat PROUD - uphill footing buries into
    // the slope while the dome crown/pedestal deck stays fully exposed.
    // Center/min seating reads as a half-sunk dome.
    const floored = DECKED_PIECES.has(s.piece ?? '');
    const { min, max } = probeRange(s.pos, cos, sin, reach, getHeight);
    if (min !== Infinity) {s.pos.y = floored ? max : min;}
  }
}
