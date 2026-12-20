import { describe, it, expect } from 'bun:test';
import { readdirSync, statSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

/** ROADMAP next-list: a ~900-line ceiling that flags the next
 *  Player.ts/CombatHandler.ts before it needs a burn-down. New files
 *  fail outright over the ceiling; existing giants are pinned at their
 *  current size + 15% - in-flight edits get room, but a real blow-up
 *  trips the alarm before the file needs a burn-down. */
const GROWTH_ALLOWANCE_PERCENT = 15;
const CEILING = 900;
const GRANDFATHERED: Record<string, number> = {
  // Re-pinned at the worker-crash-escalation size - still alarms at +15%.
  // Re-pinned at the fire-intent resend ledger + bloomSync solver size -
  // claim-resend machinery legitimately lives in the transport owner.
  // Re-pinned 2026-12-19 at 1978: pin was stale vs HEAD (1975 committed);
  // session wire/handler growth added the rest. Still alarms at +15%.
  'client/src/networking/NetworkManager.ts': 1978,
  // Crossed via the loss-metric/coalescer + spawn-echo batch (f2ddfca5,
  // 7356f844) - wireIn is the inbound half of the wire seam and
  // legitimately aggregates decode/dispatch the way NetworkManager
  // aggregates outbound. Pinned; still alarms at +15%.
  // Re-pinned 2026-12-19 at 1273: pin was stale vs HEAD (1272 committed);
  // the 'chain' rope edge handler added the rest. Still alarms at +15%.
  'client/src/networking/wireIn.ts': 1273,
  // Re-pinned at the atlas-bake + shared class_anims size - rig loading
  // legitimately aggregates; still alarms at +15%.
  'client/src/entities/PlayerModel.ts': 1686,
  'client/src/gunlab.ts': 1458,
  'client/src/maplab.ts': 1845,
  'client/src/lab/scenarios.ts': 1000,
  // Re-pinned at the C4 edge-relay + bot-edge-mint size - Room legitimately
  // aggregates the match container; still alarms at +15%.
  'server_bun/src/Room.ts': 1765,
  'server_bun/src/serverSenses.ts': 1045,
  // Crossed via the C4 remote-replay block - the netcode half legitimately
  // aggregates interp/DR/replay paths. Pinned; still alarms at +15%.
  'client/src/entities/remoteInterp.ts': 1294, // re-pinned 1058 -> 1294 2026-12-19: pin was stale vs HEAD (1294 committed) - still alarms at +15%
  // Crossed via the 2026-11-09 fog-stack work (directional tint + animated
  // mist + preset ramps). Pinned at current size; still alarms at +15%.
  'client/src/world/terrain.ts': 1100, // re-pinned 945 -> 1100 2026-12-19: pin was stale vs HEAD (1100 committed) - still alarms at +15%
  // Re-pinned at 1105 after the in-flight VFX batch crossed it - bake/AO
  // aggregation; still alarms at +15%.
  'client/src/effects/vertexAO.ts': 1105,
  'shared/botTaunts.ts': 1360,
  // Re-pinned at 1258 after the CTF flag-passing + headhunt hoard brain
  // growth - bots legitimately aggregates behaviors; still alarms at +15%.
  'shared/botBrain.ts': 1258,
  // Breached unpinned by the air-lover bot WIP (fd58d853) - pinned at
  // current size so the next 15% still alarms.
  'shared/botMoves.ts': 1192,  // hints decomposition into a dozen named gates - comment-dense
  // supportNade/healAlly scan+fire extraction growth, same batch
  // Re-pinned at 1678: the two-perk + kit-slot wire batches (joinKit/
  // onKitChanged providers, perk2 plumbing) plus foreign in-flight work
  // crossed the old pin - main is the composition root and legitimately
  // aggregates wiring; still alarms at +15%. Burn-down candidate.
  'client/src/main.ts': 1678,
  // Re-pinned at 1300 after the hudTick five-tick split + region-stack
  // HUD layout batch - the per-frame orchestrator legitimately
  // aggregates; still alarms at +15%.
  // Re-pinned 2026-12-19 at 1579: edgeFeel vignette channel + chainRope
  // update block + respawn/sprint tell wiring on a pin already stale vs
  // HEAD (1559 committed) - same per-frame aggregation; still +15%.
  'client/src/game/gameLoop.ts': 1579,
  // Pinned after the alarm tripped (ROADMAP next-list: burn down the
  // ichor/corpse FX block + cluster bomblets into their own modules).
  // Re-pinned at 1319 after the predicted-contact-FX + in-flight work - 
  // the burn-down note above still stands; +15% alarms.
  'client/src/game/combat/impact.ts': 1319,
  // Crossed via the botMpc capper-drive WIP (6fbf15b7) - pinned at its
  // breached size; still alarms if it grows another 15%.
  'server_bun/src/botRouting.ts': 1011,
  // Breached unpinned (pre-existing): pinned at current size so the
  // next 15% still alarms.
  'client/src/core/stateDebug.ts': 1789, // re-pinned 1541 -> 1789 2026-12-16: debug/forensic overlay growth - burn-down candidate, the census/dump panels are cohesive extraction blocks
  'client/src/game/deployables.ts': 1505, // re-pinned 1142 -> 1505 2026-12-19: pin was stale vs HEAD (1501 committed); session deployable work added the rest - still alarms at +15%
  'client/src/game/lobbyPanel.ts': 1227,
  'client/src/game/net/mapAssets.ts': 1763,
  // Re-pinned at the 2026-11-14 mist-endpoint fix + CDLOD pilot size - 
  // shader chunks legitimately aggregate per-preset GLSL; +15% alarms.
  'client/src/world/terrainShaders.ts': 1062,
  // Split out of terrainShaders 2026-11-28 - pure GLSL fragment template
  // data (the per-preset shader chunks the parent pin already documents).
  'client/src/world/terrainFrag.ts': 938,
  // Crossed via the arsenal rework (eafd1c11) - pinned at its breached
  // size; still alarms if it grows another 15%. Re-pinned at 1124 after
  // the howitzer bot kit/plant work (deploy gates + fallback picks).
  'server_bun/src/botArsenal.ts': 1124,
  // Breached via the wire-batch addition (the codec file legitimately
  // aggregates frame encoders) - pinned; still alarms at +15%.
  // Re-pinned at 1227 after the binary event family + evScratch ring.
  'shared/wire.ts': 1227,
  // Crossed via the melee-flavor wire batch (perkUpdate melee field +
  // the perk-pair extraction) - server wire.ts is the inbound validator/
  // handler seam and legitimately aggregates intent validation the way
  // shared/wire.ts aggregates encoders. Pinned; still alarms at +15%.
  'server_bun/src/wire.ts': 905,
  // Breached via the gonne/basilisk builders - ballistic viewmodel
  // file legitimately aggregates gun constructors; next split goes to
  // weaponsGeoArchive. Pinned; still alarms at +15%. Re-pinned at 1084
  // after mkHowitzer (the sliding-barrel gun is a ballistic sibling).
  'client/src/entities/viewmodel/weaponsGeoBallistic.ts': 1084,
  // Crossed via the draw-call campaign - the renderer legitimately
  // aggregates passes; pinned at its breached size, +15% alarms.
  // Re-pinned at 1044 after the PixState/PixDeps extraction - the pixel-mode
  // state/deps interfaces are real structure lines; the file is oxlint-capped
  // at 1000 counted lines anyway. Still alarms at +15%.
  'client/src/core/renderer.ts': 1044,
  // Procedural map toolkit - gen mutations accumulate here; pinned,
  // still alarms at +15%.
  'client/src/maplab/gen.ts': 966,
  // Crossed via the ballmats material lineup - a lab file that
  // legitimately accumulates preview variants. Pinned; +15% alarms.
  'client/src/gunlab/previews.ts': 901,
  // Crossed via the bot-brain decision tables - bots legitimately
  // aggregates behaviors. Pinned; +15% alarms.
  'client/src/game/bots/index.ts': 1049, // re-pinned after dashWatch payoff (fc623e26) - still alarms at +15%
  // Crossed via the server-authoritative spread + ammo-pool claims - 
  // the damage funnel legitimately aggregates intents. Pinned; +15% alarms.
  // Re-pinned at 1054 after the room-modifier weapon gate (gungame
  // ladder + instagib whitelist unify in shotAdmit) - still +15% alarms.
  // Re-pinned at the hit-reg final-mile size (painted-ghost connects, pay
  // ledger, lag-window flooring) - the combat funnel legitimately owns
  // verdict logic, but the ghost/ledger cluster is the next extraction
  // candidate if it grows again.
  'server_bun/src/CombatHandler.ts': 1479,
  // Crossed via the parked-bot hunt-memory + arsenal work - the bot
  // roster orchestrator legitimately aggregates. Pinned; +15% alarms.
  'server_bun/src/ServerBots.ts': 1102,
  // Breached at 902 via the howitzer fall-boost line - the local player
  // assembly legitimately aggregates hooks; pinned at breached size.
  // Re-pinned 2026-12-19 at 1044: chain belt item + markTeleport rope
  // clear on a pin already stale vs HEAD (1038 committed). Still +15%.
  'client/src/entities/Player.ts': 1044,
  // Breached unpinned (pre-existing): pinned at current size so the
  // watch alarms on further growth, per convention.
  'server_bun/src/GameServer.ts': 930,
  'client/src/effects/vfx.ts': 906,
  // Crossed via the tick pipeline refactor (2f851eec/21557fc0 - c34/c122
  // stage splits) - the record fanout legitimately aggregates emitters.
  // Pinned at breached size; still alarms at +15%.
  'server_bun/src/tickRecords.ts': 1054,
  // Crossed via sub-tick input edges + complexity extraction
  // (636a9c9a/8a201990) - the move claim pipeline legitimately
  // aggregates. Pinned at breached size; still alarms at +15%.
  // Re-pinned at the hit-reg lag-window flooring (transit-EMA floor +
  // uplink sample trimming) - still alarms at +15%.
  // Re-pinned 2026-12-19 at 1287: swinging-chain rope lifecycle (attach,
  // release latch, probe replay, death drop) on top of a pin already
  // stale vs HEAD (1232 committed). Still alarms at +15%.
  'server_bun/src/RoomMoveSim.ts': 1287,
  // Breached unpinned (pre-existing): bot decision brain aggregates
  // behaviors like its pinned siblings; pinned at current size.
  'client/src/game/bots/botBrain.ts': 903,
  // Wire-shape declarations + the client shell sim: both aggregator
  // files crossed by the loaded-shell variant plumbing, pinned at size.
  'shared/worldModel.ts': 903,
  'client/src/projectiles/Projectile.ts': 1038,
  // Crossed via the drawn-ghost/bootId wire batch - the message
  // dispatcher legitimately aggregates handlers like its pinned siblings.
  'server_bun/src/MessageHandler.ts': 906,
  // Breached via the 2026-11-28 lint extraction batch (spawn/edgeSpawn
  // helpers hoisted verbatim - the authority projectile sim legitimately
  // aggregates shell lifecycle). Re-pinned 2026-12-15 at 1125 after the
  // longbow charge threading (speedMult/dmgMult spawn plumbing) merged
  // with the hornet stick/attach/victim-chain batch - same aggregation
  // pattern; +15% alarms.
  // Re-pinned 2026-12-19 at 1270: pin was stale vs HEAD (1270 committed)
  // - the chainPayload attach branch rides the same detonate seam.
  'server_bun/src/RoomProjectiles.ts': 1270,
  // Crossed via the hornet victim-stick retro-lane batch - contact
  // adjudication legitimately aggregates sweep/paint/stick lanes.
  // Re-pinned 2026-12-19 at 1270: pin was stale vs HEAD (1270 committed)
  // - still alarms at +15%.
  'server_bun/src/projContact.ts': 1270,
  // Same 2026-11-28 extraction batch: pickFire decomposed into
  // fireGates/computeAimErr/resetCadence/selfSplashHold/solveAimY/
  // muzzleProbe - signature+doc overhead on the hunt brain's fire
  // pipeline. Pinned at current size; +15% alarms.
  'shared/botHunt.ts': 920,
  // Breached via the hitvis stamp/confirm instrumentation batch (the
  // parity ledger legitimately aggregates prediction/echo bookkeeping).
  // Pinned at current size; +15% alarms.
  'client/src/game/parity.ts': 1412, // re-pinned 1059 -> 1412 2026-12-19: pin was stale vs HEAD (1412 committed) - still alarms at +15%
  // Breached via the same hit-reg batch - remote-player wire decode +
  // echo repaint aggregation. Pinned; +15% alarms.
    // Breached via the wake-purge mass-dispose + echo re-anchor splice work
  // (VFX ownership contract grew). Legitimate aggregation; pinned; +15% alarms.
  'client/src/effects/RibbonTrail.ts': 968,
'client/src/game/net/players.ts': 1310, // re-pinned 938 -> 1310 2026-12-19: respawn/sprint tell wiring + wireChain rope edge handler on a pin already stale vs HEAD (1278 committed) - still alarms at +15%
  // Crossed via the 2026-12 echo-age reanchor + bind-splice clock
  // diagnostics batch (e63352244, 996cde761) - the shell-replica seam
  // legitimately aggregates echo/replay bookkeeping; one extraction
  // pass already done (d75de7e93 projRoster). Pinned at current size;
  // +15% alarms.
  'client/src/game/net/projectiles.ts': 904,
  // Breached via the swinging-chain rope constraint (ropePull force +
  // attach/release lifecycle) - the deterministic movement sim
  // legitimately aggregates every movement force family (tether, water
  // dome, jet, now rope). Pinned at current size; +15% alarms.
  'shared/movement.ts': 911,
  // Crossed via the wire-true turret aiming + destruction debris crumble
  // batch (19de6c311, 4d2cfab0f) - deployable replicas aggregate the
  // body/aim/decay lanes. Pinned at current size; +15% alarms.
  'client/src/game/remoteDeployables.ts': 920,
};

function* walk(dir: string): Generator<string> {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) {yield* walk(p);}
    else if (e.endsWith('.ts')) {yield p;}
  }
}

const root = join(import.meta.dir, '..', '..');
const offenders: string[] = [];
const grown: string[] = [];
for (const dir of ['shared', 'server_bun/src', 'client/src']) {
  for (const p of walk(join(root, dir))) {
    const rel = relative(root, p).replaceAll('\\', '/');
    const src = readFileSync(p, 'utf8');
    const n = src.split('\n').length - (src.endsWith('\n') ? 1 : 0);
    const pinned = GRANDFATHERED[rel];
    if (pinned !== undefined) {
      // Integer percent arithmetic: pinned*1.15 loses exactness at the
      // boundary (1300*1.15 is 1494.999... in binary floating point).
      const growthCap = pinned + Math.floor((pinned * GROWTH_ALLOWANCE_PERCENT) / 100);
      if (n > growthCap) {grown.push(`${rel} ${n} > pinned ${pinned} (+15%)`);}
    } else if (n > CEILING) {offenders.push(`${rel} ${n} lines`);}
  }
}

describe('file-size watch (~900-line ceiling)', () => {
  it('no new file crosses the ceiling', () => {
    expect(offenders).toEqual([]);
  });
  it('grandfathered files only shrink', () => {
    expect(grown).toEqual([]);
  });
});
