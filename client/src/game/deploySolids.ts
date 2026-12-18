// Dynamic deployable hull rows. Rewritten in place every tick: count-only
// signatures can cancel a remove+spawn and leave a dead hull colliding as
// an invisible wall while the replacement visual has no body.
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
    let c = out[n];
    if (!c) {
      c = { cx: 0, cy: 0, cz: 0, hx: 0, hy: 0, hz: 0, cos: 1, sin: 0 };
      out.push(c);
    }
    c.cx = i.pos.x; c.cy = i.pos.y + def.bodyH / 2; c.cz = i.pos.z;
    c.hx = def.bodyR; c.hy = def.bodyH / 2; c.hz = def.bodyR;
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
}
