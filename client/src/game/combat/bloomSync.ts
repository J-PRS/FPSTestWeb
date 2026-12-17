/** Bloom-seed self-heal at echo bind.
 *
 * The server draws its cone off a counter that ticks per unique claim
 * arrival - a claim it never received can't skew it (the CSGO
 * random_seed hole). The client predicts with its own per-pull counter;
 * a dropped claim skews the two until the next reclaim reseat - and the
 * join path is the only channel that carried the authority's count.
 *
 * The projectileCreated echo's velocity IS the server's drawn dir, so
 * the seq is recoverable at bind: scan the window around the predicted
 * draw for the seed whose cone angle matches the echoed dir, and solve
 * the implied cone magnitude back into the server's bloom counter.
 * No wire field - the echo already carries everything. */
import { jitter01, coneDir, getWeaponStats, bloomGrow, type WeaponType } from '../../../../shared/weapons.js';
import { idSeed } from '../../../../shared/weaponTable.js';

const TAU = Math.PI * 2;

export interface BloomSolve {
  /** Server counter value that produced the echoed dir. */
  seq: number;
  /** Implied server bloom right after the claim (post-grow). */
  bloom: number;
  /** Residual cone-angle error of the match, degrees. */
  angleDeg: number;
}

/** Match statistics - surfaced on the Alt+Q dump via parity. */
export const bloomSyncStats = { probes: 0, resyncs: 0, misses: 0, drift: 0, netSkew: 0, adopts: 0, echoHolds: 0 };
// diagDump reads it off window - avoids a core->game import cycle.
(window as unknown as { __bloomSync?: typeof bloomSyncStats }).__bloomSync = bloomSyncStats;

interface V3 { x: number; y: number; z: number }

export interface BloomEchoMatch { serverDir: V3; diverged: boolean }

/** Recover the server's cone dir from an echoed velocity and compare it
 *  with the direction this shell predicted. inherit stripping uses the
 *  fire-time owner velocity stored on the shell, the same value the
 *  server rewind is supposed to reproduce. */
export function matchBloomEcho(opts: {
  playerId: string;
  draw: { seq: number; base: V3; radius: number; vel0: V3 };
  echoVel: V3;
  inherit: number;
}): BloomEchoMatch | null {
  const sdx = opts.echoVel.x - opts.draw.vel0.x * opts.inherit;
  const sdy = opts.echoVel.y - opts.draw.vel0.y * opts.inherit;
  const sdz = opts.echoVel.z - opts.draw.vel0.z * opts.inherit;
  const sl = Math.hypot(sdx, sdy, sdz);
  if (sl < 1e-6) {return null;}
  const serverDir = { x: sdx / sl, y: sdy / sl, z: sdz / sl };
  const [u1c, u2c] = jitter01(idSeed(opts.playerId) ^ opts.draw.seq);
  const pred = coneDir(opts.draw.base, u1c * TAU, Math.sqrt(u2c) * opts.draw.radius);
  const cosd = pred.x * serverDir.x + pred.y * serverDir.y + pred.z * serverDir.z;
  // Agreement band, not exactness: stripping inherit leaves residue from
  // vel0 rewind/quantization error (~0.23deg at chain-slug speed, worse
  // slower) - the old 0.99999 (0.26deg) threshold sat inside that noise,
  // so every echo false-positive healed: the counter churned per shot,
  // bloom visibly reset, bullets pulled center as server values got
  // adopted. 0.9998 (1.15deg) clears noise with margin; wrong-seed draws
  // at bloom radii still land far outside it.
  return { serverDir, diverged: cosd <= 0.9998 };
}

/** Recover the seq the server drew for one echoed bloom dir, by
 * scanning ±window around the client's predicted seq for the jitter
 * whose cone ANGLE matches. Returns null when no seed explains the dir
 * - a divergence that isn't a seed skew (wrong claim dir, stalled aim)
 * must never move the counter.
 *
 * Angle alone identifies the seq almost uniquely over ±32 uniform
 * draws (~0.1rad gate ⇒ ~3% collision odds per candidate); the solved
 * offset magnitude then implies the server's pre-grow bloom. */
export function solveBloomSeq(opts: {
  playerId: string;
  weaponType: WeaponType;
  /** Claimed RAW aim dir (pre-jitter) - the base of both cones. */
  baseDir: V3;
  /** Normalized dir recovered from the echoed velocity. */
  serverDir: V3;
  /** The seq this shell predicted with. */
  guessSeq: number;
  /** Scan radius around guessSeq. */
  window?: number;
}): BloomSolve | null {
  const st = getWeaponStats(opts.weaponType);
  const spreadBase = st.spreadBase ?? 0;
  const bloomMax = st.bloomMax ?? 0;
  const win = opts.window ?? 64;
  const d = opts.baseDir, s = opts.serverDir;
  // Tangent basis - the same right/up construction coneDir applies.
  let rx = -d.z, rz = d.x;
  const rl = Math.hypot(rx, rz);
  if (rl < 1e-8) { rx = 1; rz = 0; } else { rx /= rl; rz /= rl; }
  const ux = -rz * d.y, uy = rz * d.x - rx * d.z, uz = rx * d.y;
  // Echoed offset projected into the cone plane → its angle + magnitude.
  const sd = s.x * d.x + s.y * d.y + s.z * d.z;
  const px = s.x - d.x * sd, py = s.y - d.y * sd, pz = s.z - d.z * sd;
  const offsetMag = Math.hypot(px, py, pz);
  if (offsetMag < 1e-4) {return null;} // zero offset = radius≈0 echo, says nothing about seq
  const aServer = Math.atan2(px * ux + py * uy + pz * uz, px * rx + pz * rz);
  let bestSeq = -1, bestAbs = Infinity, bestRadius = 0;
  const lo = Math.max(0, opts.guessSeq - win);
  for (let seq = lo; seq <= opts.guessSeq + win; seq += 1) {
    const [u1, u2] = jitter01(idSeed(opts.playerId) ^ seq);
    const rSqrt = Math.sqrt(u2);
    if (rSqrt < 1e-3) {continue;} // implied radius can't be solved
    const radius = offsetMag / rSqrt;
    // Plausibility: server radius is spreadBase + bloom ≤ spreadBase +
    // bloomMax (≈5% slack for the cone renormalize shrink).
    if (radius > spreadBase + bloomMax + 0.05) {continue;}
    let da = aServer - u1 * TAU;
    da -= Math.round(da / TAU) * TAU;
    const abs = Math.abs(da);
    if (abs < bestAbs) { bestAbs = abs; bestSeq = seq; bestRadius = radius; }
  }
  // ~5.7° gate: a true seed is near-exact; wrong-window luck sits wide.
  if (bestSeq < 0 || bestAbs > 0.1) {return null;}
  const decayed = Math.max(0, Math.min(bloomMax, bestRadius - spreadBase));
  return { seq: bestSeq, bloom: bloomGrow(decayed, opts.weaponType), angleDeg: bestAbs * 180 / Math.PI };
}
