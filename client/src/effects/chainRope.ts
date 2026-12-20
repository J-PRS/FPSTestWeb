import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/** Swinging chain rope visual - one InstancedMesh of oval links per
 *  attached body, strung anchor->body every frame. Cosmetic only: the
 *  wire 'chain' edge owns attach/release truth and the movement sim
 *  owns the physics; this just draws the line the QuakeC hook drew
 *  with its LineRenderer, upgraded to actual chain links.
 *
 *  Links are a single merged torus instanced ~LINK_LEN apart with an
 *  alternating 90-degree twist (the classic chain read). Slack rope
 *  (dist < paid-out len) sags on a quadratic bezier droop; taut rope
 *  is a straight run. One draw call per rope, ~LINK_CAP matrix
 *  composes per frame - cheap enough that no pooling is needed. */

const LINK_LEN = 0.18;   // pitch between links (m)
const LINK_CAP = 384;    // max links per rope (~69m rope at full pitch)
const SAG_GAIN = 0.45;   // bezier droop per metre of slack
const SAG_MAX = 0.22;    // droop cap as a fraction of rope len
const GRIP_DROP = 0.8;   // body end sits at belt/chest, not eye height
const WHIP_TIME = 0.6;   // seconds of attach-settle oscillation
const WHIP_AMP = 0.16;   // metres of sideways whip at attach
const RETRACT_TIME = 0.4;  // seconds for the chain to reel back on release
const GROUND_CLEAR = 0.08; // covers worst-case link half-extent (~0.053: width axis goes vertical on horizontal runs) + gap

const _X = new THREE.Vector3(1, 0, 0);
const _mid = new THREE.Vector3();
const _tan = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _p0 = new THREE.Vector3();
const _p1 = new THREE.Vector3();
const _qAlign = new THREE.Quaternion();
const _qTwist = new THREE.Quaternion();
const _q = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const _sag = new THREE.Vector3();
const _down = new THREE.Vector3(0, -1, 0);
const _perp = new THREE.Vector3();
const _end = new THREE.Vector3();
const _e = new THREE.Vector3(); // chain start = anchor + eye offset
const _crest = new THREE.Vector3();
const _ONE = new THREE.Vector3(1, 1, 1);
const _whp = { amp: 0, age: 0 }; // reusable whip args - string() reads synchronously

// Rectangular plate link with beveled corners, long axis +X, face in
// the XY plane - a rounded-rect ring extruded thin. Reads forged
// angular, not wire oval.
function plateLink(): THREE.BufferGeometry {
  const rect = (w: number, h: number, r: number): THREE.Shape => {
    const s = new THREE.Shape();
    const x = -w / 2, y = -h / 2;
    s.moveTo(x + r, y);
    s.lineTo(x + w - r, y);
    s.absarc(x + w - r, y + r, r, -Math.PI / 2, 0, false);
    s.lineTo(x + w, y + h - r);
    s.absarc(x + w - r, y + h - r, r, 0, Math.PI / 2, false);
    s.lineTo(x + r, y + h);
    s.absarc(x + r, y + h - r, r, Math.PI / 2, Math.PI, false);
    s.lineTo(x, y + r);
    s.absarc(x + r, y + r, r, Math.PI, Math.PI * 1.5, false);
    return s;
  };
  const outer = rect(0.2, 0.095, 0.02);
  outer.holes.push(rect(0.157, 0.055, 0.015));
  const geo = new THREE.ExtrudeGeometry(outer, {
    depth: 0.022, bevelEnabled: true, bevelThickness: 0.005, bevelSize: 0.005,
    bevelSegments: 1, curveSegments: 5,
  });
  geo.translate(0, 0, -0.016);
  return geo;
}
const linkGeo = plateLink();
const linkMat = new THREE.MeshStandardMaterial({ color: 0x4E_54_5C, metalness: 0.35, roughness: 0.85 });

// Anchor head: an X-grapnel left embedded at the contact point -
// raised hub + eye ring (the chain pivot), 4 legs that deploy from a
// folded stowed claw to nail tips buried in the surface. Forged
// spreader steel; the whole thing reads as one object with the dart.
const _FWD = new THREE.Vector3(0, 0, 1);
const _hd = new THREE.Vector3();
const _sv = new THREE.Vector3();
const _ev = new THREE.Vector3();
const _tv = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _sp = new THREE.Vector3();
const _qt = new THREE.Quaternion();
const _qr = new THREE.Quaternion();
// Seat samples: 8 points around the X at strap-mid radius - far enough
// inboard that the driven nails (r~0.46, meant to penetrate) don't
// count as clipping.
const SEAT_R = 0.33;
const SEAT_PTS = [45, 135, 225, 315, 0, 90, 180, 270].map((deg) => {
  const a = (deg * Math.PI) / 180;
  return new THREE.Vector3(Math.cos(a) * SEAT_R, Math.sin(a) * SEAT_R, 0);
});
const DEPLOY_MS = 180;
const EYE_DIST = 0.24; // group origin (surface contact) -> eye ring height
// Same forged oxide as the chain links, fully diffuse: the game
// reserves specular for special cases (cannonballs etc), a shiny
// grapple head reads plasticky here.
const headMat = new THREE.MeshStandardMaterial({ color: 0x4E_54_5C, metalness: 0, roughness: 1 });
// X-grapnel: a low hub with a raised eye (the chain pivot) and 4 flat
// legs splayed on the surface in an X - each leg ends in a nail that
// bites the ground. Legs deploy folded back (-Z, stowed claw) then
// snap flat.
const FOLD_ANGLE = 1.4; // rad the legs swing through on deploy
const _Y = new THREE.Vector3(0, 1, 0);
const _Z = new THREE.Vector3(0, 0, 1);

function headStaticGeo(): THREE.BufferGeometry {
  // Base disc rides the contact plane (top face flush at z=0) so the
  // hub can't float; neck + eye carry the pivot proud of the X.
  const base = new THREE.CylinderGeometry(0.1, 0.11, 0.06, 10);
  base.rotateX(Math.PI / 2); base.translate(0, 0, -0.03);
  const hub = new THREE.CylinderGeometry(0.075, 0.085, 0.14, 8);
  hub.rotateX(Math.PI / 2); hub.translate(0, 0, -0.1);
  const neck = new THREE.CylinderGeometry(0.02, 0.03, 0.07, 6);
  neck.rotateX(Math.PI / 2); neck.translate(0, 0, -0.185);
  const eye = new THREE.TorusGeometry(0.05, 0.015, 8, 18);
  eye.translate(0, 0, -0.235);
  return mergeGeometries([base, hub, neck, eye])!;
}
const headGeo = headStaticGeo();
// Leg strap in head-local space: wide flat bar along +X, top face
// flush with the contact plane (z=0) so nothing clips on flat ground.
// Per-leg rotation about Z splays the X.
const legGeo = (() => {
  // Strap runs 0.05..0.36, then a flattened 4-sided pyramid tapers to
  // a point at 0.47 - the nail sits in the taper like a real arm.
  const strap = new THREE.BoxGeometry(0.31, 0.14, 0.05);
  strap.translate(0.205, 0, -0.025);
  const root = new THREE.BoxGeometry(0.16, 0.15, 0.06);
  root.translate(0.1, 0, -0.03);
  const tip = new THREE.ConeGeometry(0.05, 0.11, 4);
  tip.rotateZ(-Math.PI / 2); // apex -> +X
  tip.rotateX(Math.PI / 4); // flats face up/down, not corner-on
  tip.scale(1, 1.4, 0.5); // base flats = strap's 0.14 wide x 0.05 thick
  tip.translate(0.415, 0, -0.025);
  return mergeGeometries([strap, root, tip])!;
})();
// Nail bolt: a real driven pin in leg-local space, authored at the
// DRIVEN pose (nail.position.z = 0): big flat head riding on the
// strap's upper face (z=-0.05), shaft through the arm, chisel tip
// ~0.16 into the surface. Separate mesh so phase 2 of the deploy
// can drive it down after the arm is flat; NAIL_Z_REST hovers it
// above the arm first so the drive reads as a slam, not a grow.
const nailGeo = (() => {
  // Chunky forged bolt: wide washer head, thick shaft, big chisel tip.
  const head = new THREE.CylinderGeometry(0.05, 0.044, 0.034, 6);
  head.rotateX(Math.PI / 2); head.translate(0, 0, -0.064);
  const shaft = new THREE.CylinderGeometry(0.02, 0.02, 0.18, 6);
  shaft.rotateX(Math.PI / 2); shaft.translate(0, 0, 0.04);
  const tip = new THREE.ConeGeometry(0.02, 0.06, 6);
  tip.rotateX(Math.PI / 2); tip.translate(0, 0, 0.15);
  return mergeGeometries([head, shaft, tip])!;
})();
const NAIL_X = 0.375; // nail sits in the arm's tapered tip
const NAIL_Z_REST = -0.15; // hovering above the arm pre-drive
const NAIL_Z_DRIVE = 0; // driven pose = authored pose
// X silhouette: 4 legs at 45/135/225/315 deg, pre-rotated quats.
const LEG_QUATS = [45, 135, 225, 315].map((deg) =>
  new THREE.Quaternion().setFromAxisAngle(_Z, (deg * Math.PI) / 180));

function makeHead(): { group: THREE.Group; legs: THREE.Object3D[]; nails: THREE.Object3D[] } {
  const group = new THREE.Group();
  group.add(new THREE.Mesh(headGeo, headMat));
  const legs: THREE.Object3D[] = [];
  const nails: THREE.Object3D[] = [];
  for (const q of LEG_QUATS) {
    const leg = new THREE.Group();
    leg.quaternion.copy(q);
    leg.add(new THREE.Mesh(legGeo, headMat));
    const nail = new THREE.Mesh(nailGeo, headMat);
    nail.position.set(NAIL_X, 0, NAIL_Z_REST);
    leg.add(nail);
    group.add(leg);
    legs.push(leg);
    nails.push(nail);
  }
  return { group, legs, nails };
}

interface RopeHead { group: THREE.Group; legs: THREE.Object3D[]; nails: THREE.Object3D[] }
interface Rope { anchor: THREE.Vector3; eye: THREE.Vector3; vlen: number; born: number; diedAt: number; head: RopeHead | null; mesh: THREE.InstancedMesh }
interface Flight { sid: string; a: THREE.Vector3; b: THREE.Vector3; seen: boolean; diedAt: number; mesh: THREE.InstancedMesh }

class ChainRopes {
  private ropes = new Map<string, Rope>();
  private flights = new Map<object, Flight>();
  private ground: { getHeight(x: number, z: number): number } | null = null;

  attach(id: string, anchor: { x: number; y: number; z: number }, scene: THREE.Scene, dir?: { x: number; y: number; z: number }): void {
    const cur = this.ropes.get(id);
    if (cur) {
      // Re-attach mid-retract: revive with fresh whip + measured length.
      cur.anchor.set(anchor.x, anchor.y, anchor.z);
      cur.diedAt = 0;
      cur.vlen = -1;
      cur.born = performance.now();
      if (dir) {
        _hd.set(dir.x, dir.y, dir.z);
        if (_hd.lengthSq() > 1e-6 && cur.head) {
          cur.head.group.quaternion.setFromUnitVectors(_FWD, _hd.normalize());
        }
        cur.eye.copy(this.eyeOff(dir));
      }
      return;
    }
    const mesh = new THREE.InstancedMesh(linkGeo, linkMat, LINK_CAP);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false; // instance spread exceeds the unit-sphere bounds
    mesh.count = 0;
    scene.add(mesh);
    // Anchor head - the dart's deployed end, +Z along the embed axis
    // (dir points INTO the surface: terrain normal at the hit point).
    const head = makeHead();
    head.group.position.set(anchor.x, anchor.y, anchor.z);
    if (dir) {
      _hd.set(dir.x, dir.y, dir.z);
      if (_hd.lengthSq() > 1e-6) {head.group.quaternion.setFromUnitVectors(_FWD, _hd.normalize());}
    }
    scene.add(head.group);
    this.ropes.set(id, {
      anchor: new THREE.Vector3(anchor.x, anchor.y, anchor.z),
      eye: this.eyeOff(dir),
      vlen: -1, // visual paid-out length, measured belt->anchor on first update
      born: performance.now(),
      diedAt: 0,
      head,
      mesh,
    });
  }

  /** Detach: start the reel-in, the mesh drops when the free end
   *  reaches the body (or the owner vanishes - see update). */
  release(id: string): void {
    const r = this.ropes.get(id);
    if (r && r.diedAt === 0) {r.diedAt = performance.now();}
  }

  private drop(id: string): void {
    const r = this.ropes.get(id);
    if (!r) {return;}
    r.mesh.parent?.remove(r.mesh);
    r.head?.group.parent?.remove(r.head.group);
    this.ropes.delete(id);
  }

  /** Seat the X on the terrain: sample the heightfield around the
   *  head, find the deepest poke above the contact plane along the
   *  embed axis, and lift the head out of the surface by exactly that
   *  much. Rigid X on curved ground can't conform - this guarantees
   *  no strap/hub pixel clips, at the cost of a cm or two of float
   *  over dips. Nails are exempt (they're meant to penetrate). */
  private seatHead(r: Rope, anchor: THREE.Vector3): void {
    const h = r.head, g = this.ground;
    if (!h || !g) {return;}
    const q = h.group.quaternion;
    _ev.set(0, 0, 1).applyQuaternion(q); // embed axis, into the surface
    let lift = 0;
    for (const s of SEAT_PTS) {
      _sv.copy(s).applyQuaternion(q);
      const wx = anchor.x + _sv.x, wz = anchor.z + _sv.z;
      _tv.set(wx - anchor.x, g.getHeight(wx, wz) - anchor.y, wz - anchor.z);
      const pen = _tv.dot(_ev);
      if (pen > lift) {lift = pen;}
    }
    if (lift > 0) {h.group.position.addScaledVector(_ev, -lift);}
  }

  /** Two-phase grapnel deploy, like the real thing: phase 1 (first
   *  ~60%) the arms swing from folded-back stowed claw to flat on the
   *  surface; phase 2 the nail bolts drive into the ground along the
   *  embed axis. qLeg = RotZ(phi) * RotY(fold). */
  private poseHead(r: Rope, now: number): void {
    const h = r.head;
    if (!h) {return;}
    const t = Math.min(1, (now - r.born) / DEPLOY_MS);
    const armT = Math.min(1, t / 0.6);
    const e = 1 - (1 - armT) * (1 - armT);
    _qTwist.setFromAxisAngle(_Y, FOLD_ANGLE * (1 - e));
    const nailT = Math.min(1, Math.max(0, (t - 0.55) / 0.45));
    const nz = NAIL_Z_REST + (NAIL_Z_DRIVE - NAIL_Z_REST) * (1 - (1 - nailT) * (1 - nailT));
    for (let i = 0; i < 4; i += 1) {
      _qAlign.copy(LEG_QUATS[i]!).multiply(_qTwist);
      h.legs[i]!.quaternion.copy(_qAlign);
      h.nails[i]!.position.z = nz;
    }
  }

  /** Per-leg terrain conform: each arm pitches/rolls to the local
   *  heightfield so it lies on the slope and its nail drives into the
   *  local surface, not the anchor point's normal. Tilt is composed
   *  innermost (canonical leg frame: +X radial, +Y tangential, +Z
   *  embed) and scaled by the deploy ease so folded legs settle into
   *  conform. Alive ropes only - a retracting head is airborne. */
  private conformLegs(r: Rope): void {
    const h = r.head, g = this.ground;
    if (!h || !g) {return;}
    const t = Math.min(1, (performance.now() - r.born) / DEPLOY_MS);
    const armT = Math.min(1, t / 0.6);
    const e = 1 - (1 - armT) * (1 - armT);
    if (e <= 0) {return;}
    const anchor = h.group.position;
    const hq = h.group.quaternion;
    for (let i = 0; i < 4; i += 1) {
      _dir.set(1, 0, 0).applyQuaternion(LEG_QUATS[i]!).applyQuaternion(hq);
      _tan.set(0, 1, 0).applyQuaternion(LEG_QUATS[i]!).applyQuaternion(hq);
      // Pitch: slope along the leg's radial reach (near hub -> tip).
      _sp.copy(anchor).addScaledVector(_dir, 0.12);
      const h0 = g.getHeight(_sp.x, _sp.z);
      _sp.addScaledVector(_dir, 0.33);
      const h1 = g.getHeight(_sp.x, _sp.z);
      const hd = Math.hypot(_dir.x, _dir.z);
      let pitch = Math.atan2(h1 - h0, 0.33 * Math.max(hd, 1e-3));
      if (Math.abs(pitch) < 0.03) {pitch = 0;} // heightfield noise floor
      pitch = Math.max(-0.4, Math.min(0.4, pitch)) * e;
      // Roll: slope across the arm's width at mid-reach.
      _sp.copy(anchor).addScaledVector(_dir, 0.3);
      _tv.copy(_tan).multiplyScalar(0.07);
      const hp = g.getHeight(_sp.x + _tv.x, _sp.z + _tv.z);
      const hm = g.getHeight(_sp.x - _tv.x, _sp.z - _tv.z);
      let roll = Math.atan2(hm - hp, 0.14);
      if (Math.abs(roll) < 0.03) {roll = 0;}
      roll = Math.max(-0.3, Math.min(0.3, roll)) * e;
      _qr.setFromAxisAngle(_Y, pitch).multiply(_qt.setFromAxisAngle(_X, roll));
      const leg = h.legs[i]!;
      leg.quaternion.multiply(_qr);
      // Seat: hinge the arm about its root so the mid-strap point
      // touches local ground - tilt alone leaves dips floating and
      // pokes exposed shaft. Rotation (not translation) keeps the
      // arm's root attached to the hub.
      _sp.set(0.3, 0, 0).applyQuaternion(leg.quaternion).applyQuaternion(hq).add(anchor);
      const float = _sp.y - g.getHeight(_sp.x, _sp.z);
      const seat = Math.max(-0.3, Math.min(0.3, -Math.atan(float / 0.25))) * e;
      if (seat !== 0) {leg.quaternion.multiply(_qt.setFromAxisAngle(_Y, seat));}
    }
  }

  /** In-flight chain dart: links strung shooter->dart, straight run.
   *  key is the Projectile object; callers re-issue every frame and the
   *  seen sweep drops darts that stopped being reported (hit, ttl,
   *  despawn) - no release call needed on the flight path. sid is the
   *  shooter's player id: update() resolves it live so the chain end
   *  tracks a moving shooter through the death retract too. */
  flight(key: object, scene: THREE.Scene, sid: string, b: THREE.Vector3): void {
    let f = this.flights.get(key);
    if (!f) {
      const mesh = new THREE.InstancedMesh(linkGeo, linkMat, LINK_CAP);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.count = 0;
      scene.add(mesh);
      f = { sid, a: new THREE.Vector3(), b: new THREE.Vector3(), seen: false, diedAt: 0, mesh };
      this.flights.set(key, f);
    }
    f.sid = sid;
    f.b.copy(b);
    f.seen = true;
  }

  clear(): void {
    for (const id of this.ropes.keys()) {this.drop(id);}
    for (const f of this.flights.values()) {f.mesh.parent?.remove(f.mesh);}
    this.flights.clear();
  }

  /** World offset tip(anchor) -> eye ring: the chain's true attach
   *  point, EYE_DIST back along -embed (out of the surface). */
  private eyeOff(dir?: { x: number; y: number; z: number }): THREE.Vector3 {
    const v = new THREE.Vector3();
    if (dir) {
      v.set(dir.x, dir.y, dir.z);
      if (v.lengthSq() > 1e-6) {v.normalize().multiplyScalar(-EYE_DIST);}
    }
    return v;
  }

  /** String links along the quadratic bezier A->C->B. whipAmp > 0 adds
   *  the damped attach-snap wave; 0 = clean run (flights, settled
   *  ropes). Control C == chord midpoint collapses to a straight line.
   *  base offsets the instance index so callers can append segments;
   *  returns links written (caller owns mesh.count). */
  private string(mesh: THREE.InstancedMesh, a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, whip: { amp: number; age: number }, base = 0): number {
    const dist = a.distanceTo(b);
    if (dist < 0.05) {return 0;}
    const count = Math.min(LINK_CAP, Math.max(2, Math.ceil(dist / LINK_LEN)));
    let w = 0;
    for (let i = 0; i < count; i += 1) {
      const t0 = i / count, t1 = (i + 1) / count;
      const u0 = 1 - t0, u1 = 1 - t1;
      _p0.set(
        u0 * u0 * a.x + 2 * u0 * t0 * c.x + t0 * t0 * b.x,
        u0 * u0 * a.y + 2 * u0 * t0 * c.y + t0 * t0 * b.y,
        u0 * u0 * a.z + 2 * u0 * t0 * c.z + t0 * t0 * b.z,
      );
      _p1.set(
        u1 * u1 * a.x + 2 * u1 * t1 * c.x + t1 * t1 * b.x,
        u1 * u1 * a.y + 2 * u1 * t1 * c.y + t1 * t1 * b.y,
        u1 * u1 * a.z + 2 * u1 * t1 * c.z + t1 * t1 * b.z,
      );
      // Terrain drape: clamp BOTH segment endpoints before measuring the
      // tangent. Endpoints are shared between adjacent links, so they
      // clamp identically - links stay contiguous, keep their pitch, and
      // orient along the draped surface instead of the buried curve.
      const g = this.ground;
      if (g) {
        const f0 = g.getHeight(_p0.x, _p0.z) + GROUND_CLEAR;
        if (_p0.y < f0) {_p0.y = f0;}
        const f1 = g.getHeight(_p1.x, _p1.z) + GROUND_CLEAR;
        if (_p1.y < f1) {_p1.y = f1;}
      }
      _tan.subVectors(_p1, _p0);
      const segLen = _tan.length();
      if (segLen < 1e-4) {continue;}
      _mid.addVectors(_p0, _p1).multiplyScalar(0.5);
      if (whip.amp > 0) {
        // Sideways offset perpendicular to the segment - cross(dir,
        // down) is horizontal for normal ropes, falls back to X on
        // vertical runs.
        _tan.divideScalar(segLen);
        _perp.crossVectors(_tan, _down);
        if (_perp.lengthSq() < 1e-4) {_perp.crossVectors(_tan, _X);}
        _perp.normalize();
        _mid.addScaledVector(_perp, Math.sin(i * 0.9 - whip.age * 35) * whip.amp);
        _qAlign.setFromUnitVectors(_X, _tan);
      } else {
        _qAlign.setFromUnitVectors(_X, _tan.divideScalar(segLen));
      }
      _qTwist.setFromAxisAngle(_X, (i & 1) * Math.PI * 0.5);
      _q.copy(_qAlign).multiply(_qTwist);
      // Center backstop: the endpoint clamps keep links contiguous, but
      // a sharp peak between them can still dip the midpoint under.
      // Structures are not covered (OBB pushout is a follow-up).
      if (g) {
        const floor = g.getHeight(_mid.x, _mid.z) + GROUND_CLEAR;
        if (_mid.y < floor) {_mid.y = floor;}
      }
      _m.compose(_mid, _q, _ONE);
      mesh.setMatrixAt(base + w, _m);
      w += 1;
    }
    mesh.instanceMatrix.needsUpdate = true;
    return w;
  }

  /** Highest terrain poke above the A->B chord, as a crest point the
   *  rope wraps: from there both sides run straight (the chain cuts
   *  the corner at the obstruction instead of draping down the far
   *  slope). null when nothing meaningful blocks the chord. */
  private crest(a: THREE.Vector3, b: THREE.Vector3): THREE.Vector3 | null {
    const g = this.ground;
    if (!g) {return null;}
    const dist = a.distanceTo(b);
    if (dist < 6) {return null;}
    const n = Math.min(48, Math.ceil(dist / 2));
    let best = 0.1, bt = 0; // 0.1m of poke before a bend is worth drawing
    for (let i = 1; i < n; i += 1) {
      const t = i / n;
      const ex = g.getHeight(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t) + GROUND_CLEAR
        - (a.y + (b.y - a.y) * t);
      if (ex > best) {best = ex; bt = t;}
    }
    if (bt === 0) {return null;}
    _crest.set(a.x + (b.x - a.x) * bt, 0, a.z + (b.z - a.z) * bt);
    _crest.y = g.getHeight(_crest.x, _crest.z) + GROUND_CLEAR;
    return _crest;
  }

  /** String each rope's links along anchor->body every frame. Slack
   *  rope (dist < len) droops on a bezier; taut is a straight run.
   *  getPos returning undefined (departed remote, cleared self) drops
   *  the rope - same law as every other remote-owned visual. */
  update(getPos: (id: string) => THREE.Vector3 | undefined, ground?: { getHeight(x: number, z: number): number }): void {
    this.ground = ground ?? null;
    const now = performance.now();
    for (const [id, r] of this.ropes) {
      const to = getPos(id);
      if (!to) {this.drop(id); continue;}
      _a.copy(r.anchor);
      _b.copy(to);
      _b.y -= GRIP_DROP; // sim pos is eye height; the line leaves the belt
      _e.copy(_a).add(r.eye); // chain runs eye-ring -> body, not tip -> body
      const dist = _e.distanceTo(_b);
      if (r.diedAt !== 0) {
        // Reel-in: the head IS the chain's free end - it reels home
        // tip-first while the links bunch down behind its eye. _end is
        // the TIP path; the drawn chain starts a beat behind at the eye.
        const t = (performance.now() - r.diedAt) / RETRACT_TIME;
        if (t >= 1) {this.drop(id); continue;}
        const e = 1 - (1 - t) * (1 - t);
        _end.set(_a.x + (_b.x - _a.x) * e, _a.y + (_b.y - _a.y) * e, _a.z + (_b.z - _a.z) * e);
        _sag.addVectors(_end, _b).multiplyScalar(0.5);
        _whp.amp = WHIP_AMP * 0.5; _whp.age = t * 3;
        if (r.head) {
          r.head.group.position.copy(_end);
          _hd.subVectors(_b, _end);
          if (_hd.lengthSq() > 1e-6) {
            _hd.normalize();
            r.head.group.quaternion.setFromUnitVectors(_FWD, _hd);
            _e.copy(_end).addScaledVector(_hd, -EYE_DIST); // chain starts at the eye
          } else {_e.copy(_end);}
        } else {_e.copy(_end);}
        this.poseHead(r, now);
        r.mesh.count = this.string(r.mesh, _e, _b, _sag, _whp);
        continue;
      }
      if (dist < 0.05) {r.mesh.count = 0; continue;}
      // Wire len is eye->anchor; the drawn line is belt->anchor. Freeze
      // the visual length on the first frame so a taut rope doesn't
      // fake 0.8m of slack from the grip drop.
      if (r.vlen < 0) {r.vlen = dist;}
      const slack = Math.max(0, r.vlen - dist);
      if (slack > 0.05) {
        // Control point droops below the chord midpoint - a slack chain
        // hangs under gravity, it does not bow sideways.
        _mid.addVectors(_e, _b).multiplyScalar(0.5);
        _sag.copy(_mid).addScaledVector(_down, Math.min(slack * SAG_GAIN, r.vlen * SAG_MAX));
      } else {_sag.addVectors(_e, _b).multiplyScalar(0.5);}
      // Attach whip: a damped wave races anchor->body right after the
      // catch (the rope visibly snaps tight), then the run goes clean.
      const age = (performance.now() - r.born) / 1000;
      const whip = age < WHIP_TIME ? WHIP_AMP * Math.exp(-age * 5) : 0;
      _whp.amp = whip; _whp.age = age;
      // Taut run blocked by a crest: wrap it - straight anchor->crest
      // and crest->body, so the chain cuts the corner at the tallest
      // poke instead of draping back down the far slope. Slack ropes
      // keep the bezier (drape-on-ground is the right slack look).
      const cr = slack <= 0.05 ? this.crest(_e, _b) : null;
      if (cr) {
        _mid.addVectors(_e, cr).multiplyScalar(0.5);
        _end.addVectors(cr, _b).multiplyScalar(0.5);
        const n1 = this.string(r.mesh, _e, cr, _mid, _whp);
        r.mesh.count = Math.min(LINK_CAP, n1 + this.string(r.mesh, cr, _b, _end, _whp, n1));
      } else {
        r.mesh.count = this.string(r.mesh, _e, _b, _sag, _whp);
      }
      // Embedded head holds the anchor point, seated on the terrain;
      // legs keep deploying.
      if (r.head) {
        r.head.group.position.copy(_a);
        this.seatHead(r, _a);
      }
      this.poseHead(r, now);
      this.conformLegs(r);
    }
    this.updateFlights(getPos);
  }

  /** Paid-out dart chains + their post-death retracts. flight() marks
   *  seen BEFORE update runs each frame; unmarked flights are dead
   *  darts. Flags clear at the bottom for the next frame. */
  private updateFlights(getPos: (id: string) => THREE.Vector3 | undefined): void {
    for (const [key, f] of this.flights) {
      // Shooter end tracks live - covers both the paid-out run and the
      // post-death retract (f.b stays frozen at the dart's last pos).
      const sp = getPos(f.sid);
      if (sp) {f.a.copy(sp); f.a.y -= GRIP_DROP;}
      if (!f.seen) {
        // Dart retired: reel the paid-out chain back to the shooter.
        if (f.diedAt === 0) {f.diedAt = performance.now();}
        const t = (performance.now() - f.diedAt) / RETRACT_TIME;
        if (t >= 1) {f.mesh.parent?.remove(f.mesh); this.flights.delete(key); continue;}
        const e = 1 - (1 - t) * (1 - t);
        _end.set(f.b.x + (f.a.x - f.b.x) * e, f.b.y + (f.a.y - f.b.y) * e, f.b.z + (f.a.z - f.b.z) * e);
        _sag.addVectors(_end, f.a).multiplyScalar(0.5);
        _whp.amp = WHIP_AMP * 0.5; _whp.age = t * 3;
        f.mesh.count = this.string(f.mesh, _end, f.a, _sag, _whp);
        continue;
      }
      _whp.amp = 0;
      const cr = this.crest(f.a, f.b);
      if (cr) {
        _mid.addVectors(f.a, cr).multiplyScalar(0.5);
        _end.addVectors(cr, f.b).multiplyScalar(0.5);
        const n1 = this.string(f.mesh, f.a, cr, _mid, _whp);
        f.mesh.count = Math.min(LINK_CAP, n1 + this.string(f.mesh, cr, f.b, _end, _whp, n1));
      } else {
        _mid.addVectors(f.a, f.b).multiplyScalar(0.5);
        _sag.copy(_mid); // paid-out flight chain runs taut
        f.mesh.count = this.string(f.mesh, f.a, f.b, _sag, _whp);
      }
      f.seen = false;
    }
  }
}

export const chainRopes = new ChainRopes();
