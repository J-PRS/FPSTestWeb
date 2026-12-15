# Server hot-path footgun audit - 2026-10-23

Follow-up to the perf arc (`b8e31e93` chord-lattice, `5c08fcb5` publish-fanout,
`e6183494` rewind amortization, `28136805` Math.hypot → dhypot*, `4c442fca`
reconcile squared-distance fast path). This is a *read* of `server_bun/src/`
for remaining per-tick allocations and hot-loop antipatterns - not a profile
run. Ordering is by expected payoff per unit of risk, not by severity.

**Status legend:** `[ ]` todo · `[~]` started, unlanded · `[x]` done

> **Measurement correction (2026-12-15):** `_tools/cpuprof_sum.ts` used to
> weight V8 `hitCount` samples by `timeDeltas`. Those deltas are wall time
> since the previous sample and include idle event-loop gaps, so the old
> "ms" columns were not absolute CPU cost and cross-profile millisecond
> comparisons were invalid. Within one profile the ordering was still
> sample-proportional, row disappearance remains meaningful, and the
> profload cpuPct/CCU numbers were measured independently. The summarizer
> now reports raw sample counts and sample percentages instead. It also
> accepts an optional startup-trim seconds argument because whole-process
> profiles otherwise mix one-time boot work (log rotation, certificate
> reads, room minting) into steady-state hot-path attribution. `profload`
> prints the trim hint measured from server spawn to measurement start.

---

## 1. `projStep` allocates a `Vec3` per projectile per tick  `[x]`

**Landed (f7e962bd):** `projStep(p, dt, g, into?)`; `RoomProjectiles`
reuses `stepScratch` for from + detonate. All consumers synchronous.

`shared/projSim.ts:22`

```ts
export function projStep(p, dt, gravity): Vec3 {
  const from = Object.assign({}, p.pos);   // <-- allocation, every call
  ...
  return from;
}
```

The returned pre-step position feeds swept collision (`stepContact`,
`catchRiders`) and is read-only in every consumer -
`server_bun/src/projContact.ts` only does `from.x/y/z` arithmetic.

Same pattern repeats inside the projectile tick itself:

- `server_bun/src/RoomProjectiles.ts:308` - `proj.stuck ? Object.assign({}, p.pos) : projStep(...)`
- `server_bun/src/RoomProjectiles.ts:309` - `this.detonate(proj, Object.assign({}, p.pos))`

**Fix:** give `projStep` an optional `into?: Vec3` scratch and reuse one object
per `RoomProjectiles` instance; replace the two `Object.assign({}, p.pos)` sites
with property writes into the same scratch. `Object.assign` also walks
enumerable keys - a literal `{x,y,z}` write is cheaper even when allocating.

**Why it's safe:** the scratch is consumed synchronously (`catchRiders` then
`stepContact`) before the next projectile in the loop calls `projStep`, so a
single reused object per room is correct. Client callers
(`client/src/lab/simKit.ts`, `client/src/lab/scenarios.ts`) keep the allocating
form by passing nothing.

**Risk:** low. Covered by `bun test` projectile/ball suites + E2E smoke.

---

## 2. 55 remaining 3-arg `Math.hypot` calls  `[~]`

**Partial (f7e962bd):** projContact + CombatHandler + combatBlast swept
(16 sites - the hot projectile/fire/blast paths). Remaining warm/cold
clusters: `botArsenal.ts` ~15, `CreatureSim.ts` ~4, `Room.ts` ~4,
`claimLedger`/`combatAoe`/`botBeam` 1 each.

`28136805` migrated the hottest five files (moveJudge, ballCombat, BallSim,
beamSweep, RoomMoveSim) to `dhypot2`/`dhypot3`. Remaining clusters:

| File | count | hot? |
|---|---|---|
| `botArsenal.ts` | ~15 | bot brain is 4 Hz staggered - warm, not hot |
| `combatBlast.ts` | ~5 | per AOE event |
| `CombatHandler.ts` | ~5 | per shot/damage event |
| `projContact.ts` | ~3 | per projectile contact test |
| `Room.ts` | ~4 | proximity scans (throttled) |
| `CreatureSim.ts` | ~4 | creature step |
| `claimLedger.ts`, `combatAoe.ts`, `botBeam.ts` | 1 each | event paths |

`Math.hypot` with 3+ args allocates an arguments array in V8/JSC; `dhypot3`
takes three scalars. `projContact.ts` and `CombatHandler.ts` are the ones that
compound with projectile/fire volume.

**Fix:** mechanical swap to `dhypot3` / `dhypot2` (already imported in several
of these files from the earlier migration). No behaviour change - `dhypot3` is
the same formula.

**Risk:** very low.

---

## 3. `JSON.stringify(Object.assign({}, msg, {ev: seq}))`  `[ ]`

`server_bun/src/ConnectionManager.ts:210`

Builds a throwaway object then serialises, per outbound JSON message. The
binary `tickUpdate` path already bypasses JSON (`ConnectionManager.ts:329`
comment confirms). This is the fallback/envelope path.

**Fix:** only worth it if a high-frequency message rides it. Inline the `ev`
field into a single object literal (`{...msg, ev: seq}` is still an allocation,
but one instead of two-into-one). Better: check whether `seq` can be appended
during the existing serialise step. **Verify with `/wire` meter before
touching** - if JSON fallback traffic is negligible, leave it.

**Risk:** low, but measure first.

---

## 4. Spatial grid rebuilt per tick in `RoomMoveSim`  `[x]`

**Landed (f7e962bd):** persistent `gridCells` + `bodyScratch` - cells
length-reset each tick; the per-query sort is kept verbatim (contact
order parity). bodySource iterable reuses the scratch too.

`server_bun/src/RoomMoveSim.ts:~620`

Per tick, per controller with bodies:

```ts
const grid = new Map<number, number[]>();
for (...) { ... grid.set(k, [i]) }
...
idx.sort((a, b) => a - b);       // per query
for (const i of idx) { scratch.push(bodies[i]!) }
```

The 4 m cell grid, one `number[]` per occupied cell, and the per-query sort are
all fresh garbage every tick. It is correct and bounded, and the comment
justifies the 4 m cell size and the sort (contact order parity with the flat
scan). But it is O(bodies) allocations per tick.

**Fix:** reuse a persistent grid - flat typed arrays (`Int32Array` cell heads +
linked list, or `Map` cleared with generation stamps instead of `new Map`),
and sort only the *indices within the 3×3 ring* (bounded, small) rather than
allocating a fresh `idx` array. Keep the sort: it is load-bearing for contact
resolution order.

**Risk:** medium - order sensitivity is documented in the comment. Land with a
scenario test asserting contact-order parity before/after.

---

## 5. `[...map.values()].filter().map()` roster builders  `[ ]`

| site | path | note |
|---|---|---|
| `RoomFlags.ts:154` `snapshot()` | **`flagUpdate` broadcast** | 3 objects per flag, every flag send |
| `Room.ts:669` `noteChatPace` | chat/taunt only | rare |
| `Room.ts:880` | ? | inspect |
| `Room.ts:1168` | per-tick bot list? | **inspect** |
| `RoomDeployables.ts:274` `roster()` | joiner/snapshot | |
| `RoomPickups.ts:86` `snapshot()` | joiner/snapshot | |
| `BallSim.ts:161` `roster()` | joiner only | nested `Object.assign` × 4 |
| `roomScore.ts:48` | scoreboard send | |
| `TickLoop.ts:427` `stateHash` flag lane | hash lane (not every tick) | |

The only one on a *repeating broadcast* is `RoomFlags.snapshot()`; the rest are
join/snapshot or low-frequency. `Room.ts:1168` needs a look - if it runs per
tick it is the expensive one.

**Fix:** hand-rolled `for (const v of map.values())` + preallocated array where
the path repeats. For `RoomFlags.snapshot()` specifically, avoid
`Object.assign({}, f.pos)` / `Object.assign({}, f.home)` by writing literals.

**Risk:** low per site; measure `Room.ts:1168` first.

---

## 6. Nested `Object.assign` for power-scaled AOE stats  `[ ]`

`server_bun/src/combatBlast.ts:475` (also `combatAoe.ts:105`, `:157`)

```ts
const stats = power === undefined ? base
  : Object.assign({}, base, { aoeDamage: base.aoeDamage * power, ... });
```

Clones the whole stats record to vary three fields, per blast. Trivial relative
to the AOE scan that follows, but it is the same "clone to vary N fields" smell
and appears three times.

**Fix:** a `scaleAoe(base, power)` helper returning the three scaled fields plus
a reference to `base` (or a small typed struct), so no full spread.

**Risk:** low - but keep the exact multiplier formula; client prediction
mirrors it and any drift desyncs the blast envelope.

---

## Checked and clean

- **`TickLoop.ts`** - no `JSON`, no unbounded spreads, no per-tick clone of
  the player roster beyond the intentional `getAllPlayers().values()` walk.
- **No `.slice()`** inside server loops.
- **`Math.random` / `Date.now`** confined to seeding (`roomFactory`,
  `leaderboard`, `PlayerManager.spawnRng`), IDs (`resultSigner.nextMatchId`,
  `roomDemo` filenames), and journal/trace timestamps - the sim-determinism
  gate (`shared/` bans `Date.now`/`Math.random`/`new Date` in the pre-commit
  hook) looks intact. Spot check: `RoomProjectiles.ts:266` uses `Date.now()`
  for a *trace* `t`, not sim state.
- **`wireTx`/`wireRx`** already went to a kind table (`28906bbb`); no remaining
  per-send `Map` churn found in `ConnectionManager` beyond the JSON path above.
- **No `Array.from` / spread inside per-tick tick functions** (the six
  `Array.from` sites are ops/metrics/drain paths).

## Suggested order

1. **#1 projStep scratch** - pure win, zero behaviour change.
2. **#2 dhypot3 sweep** - mechanical, shrinks the args-array tax in
   `projContact` / `CombatHandler`.
3. **#4 grid reuse** - biggest remaining structural allocation, but needs the
   contact-order parity test.
4. **#5** - inspect `Room.ts:1168`; fix `RoomFlags.snapshot()` only if flag
   updates measure hot.
5. **#3 / #6** - tidiness; measure with `/wire` and the AOE path before touching.

## Measurement note

None of the above has a before/after profile yet. `bun _tools/profload.ts
--bots 64 --secs 40` is the tool; run it before and after each landed item and
record the phase deltas here (append a "Measured" subsection per item).

## Measured

- **#1/#2/#4 (f7e962bd)** - landed together with the evScratch ring
  (f0ee644a) and rewind sample pool (b4fff89c); isolating each is below
  run noise (~±3% between same-shape 96-socket runs). Combined arc on
  identical load: 36.9% cpuprof'd / ~30-32% plain, 0 drops, 0 held.
- **#3** - done cheaply instead of measuring: `frame()` stamps `ev` in
  place (callers pass fresh literals; the `Object.assign` clone was the
  whole cost). ~1-2K allocs/s removed.
- **#5** - inspected: `Room.ts:1168` (`reshuffleBots`) is match-end only,
  `RoomFlags.snapshot()` is edge-triggered - cold paths, left as-is.
- **#6** - deferred: AOE-clone rate is ~blast-rate (~50/s), below the
  run noise floor.
- **ServerBots wall/row batching (2026-12-15)** - bot heartbeat, rewind,
  and lastValid upkeep now share one wall stamp per room tick and refresh
  lastValid Vec3 rows in place. Command: `FPS_NO_STANDING=1 bun
  _tools/profload.ts --bots 64 --roomspec duel=32 --mode duel --secs 30
  --settle 8 --cpuprof`. Before `CPU.20261215.110045.52140.0.001`:
  wallNow self 13/504 samples (2.6%), 0.379%/client, 264 CCU/core. After
  `CPU.20261215.111051.63404.0.001`: wallNow self 8/497 samples (1.6%),
  0.354%/client, 282 CCU/core. Treat both capacity and sample movement as
  directional noise; the hard claims are removal of repeated wall reads
  plus two Vec3 allocations per bot per tick by construction.
- **TickLoop upkeep cleanup (2026-12-15)** - tick duration/phase
  instrumentation now uses monotonic `performance.now()` instead of
  wall-clock reads (the values are only ever deltas), authority position
  writes mutate the player's rows in place, ping roster scans reuse a
  non-retaining scratch array, and bot-only rooms skip human sheep
  metering before scanning the roster. Command: `FPS_NO_STANDING=1 bun
  _tools/profload.ts --bots 64 --roomspec duel=32 --mode duel --secs 30
  --settle 8 --cpuprof`. Before `CPU.20261215.111051.63404.0.001`:
  wallNow self 8/497 samples (1.6%) with a direct tickRoom parent. After
  `CPU.20261215.112406.23800.0.001`: wallNow self 5/526 samples (1.0%)
  and the remaining parents are dispatch/update/buffered/transit/judge
  paths - no tickRoom parent. Capacity moved the wrong way in the noisy pair (0.354 -> 0.449
  per client, 264 -> 223 CCU/core), so no CPU/capacity win is claimed;
  the hard claims are removal of instrumentation wall reads plus exact
  allocation removal by construction.
- **Sheep-meter hot-path cleanup (2026-12-15)** - shared sheep distance
  checks now use deterministic fixed-arity `dhypot2`/`dhypot3`, energy
  diagnostics refresh one stable row per body instead of allocating a
  fresh `{ke,pe,mech}` object every tick, and both server/client adapters
  reuse one synchronous sample row instead of allocating an object per
  body check. Microbenchmark producer: `_tools/devin_scratch/benchSheep.ts`
  generated the before implementation from `git show HEAD:shared/botSheep.ts`
  and the after implementation from the working copy, then ran best-of-4
  batches of 200k ticks; 14.209ms -> 11.441ms (-19.5%). Production-load
  command: `FPS_NO_STANDING=1 bun _tools/profload.ts --bots 64 --roomspec
  duel=32 --mode duel --secs 30 --settle 8 --cpuprof`; after profile
  `CPU.20261215.113615.24152.0.001` measured 0.347%/client and 288
  CCU/core, but sheep rows remain below combat-mix noise, so no
  production CPU claim is made. The hard claims are exact allocation
  removal by construction plus deterministic shared-math usage.
- **Message/outbox wall-clock batching (2026-12-15)** - valid message
  handling now uses one handling stamp for liveness plus the arrivedAt
  fallback, position ingest no longer re-reads wall time after the
  message/move-claim boundary already stamped liveness, and outbound
  buffered sampling uses the tick collection stamp instead of reading
  wall time per send. Command: `FPS_NO_STANDING=1 bun _tools/profload.ts
  --bots 64 --roomspec duel=32 --mode duel --secs 30 --settle 8 --cpuprof`.
  Before `CPU.20261215.113615.24152.0.001`: wallNow self 9/380 samples
  (2.4%) with updatePosition and per-send bufferedOf parents. After
  `CPU.20261215.115210.59672.0.001`: wallNow self 8/491 samples (1.6%)
  and both the updatePosition/bufferedOf parent rows were absent; remaining parents
  were dispatch/reconcile/tick/pong lanes. Total wallNow and capacity
  remain combat-mix noisy (0.347 -> 0.385 per client, 288 -> 260
  CCU/core), so no CPU/capacity claim is made. The hard claims are exact
  wall-read removal by construction plus disappearance of the convicted
  hot parent rows.
- **Startup-trimmed steady-state profile (2026-12-15)** - command:
  `FPS_NO_STANDING=1 bun _tools/profload.ts --bots 64 --roomspec duel=32
  --mode duel --secs 30 --settle 8 --cpuprof`, profile
  `_scratch/profiles/CPU.20261215.124904.60156.0.001.cpuprofile`, trim
  8.5s reported by profload. Steady-state evidence: 413 samples over
  30.7s; socket `send` 158/413 samples (38.3%), `encodeTickPlayerV4`
  7/413 (1.7%), `stringify` 6/413 (1.5%), hitreg-sensitive `bodySweep`
  5/413 (1.2%); boot-only log-rotation/cert rows disappear. Interpretation:
  the next real server lever remains transport/frame cadence or multi-process
  placement, not RateLimiter, roster scans, or startup file IO.
- **Bot/human sheep input rows (2026-12-15)** - server sheep checks now
  reuse one synchronous input row for bot drive, bot mpc mirror, and human
  metering instead of allocating outer/nested objects per check; humans
  use a dedicated intent-less BrainOut row so they cannot mutate a bot
  brain output through the shared scratch. The same lane removes the
  mobility watchdog's per-tick sample object, drops the unused sheep
  simNow stamp, and uses deterministic `dhypot2` for mobility distance.
  Command: `FPS_NO_STANDING=1 bun _tools/profload.ts --bots 64 --roomspec
  duel=32 --mode duel --secs 30 --settle 8 --cpuprof`. Before
  `CPU.20261215.115210.59672.0.001` simNow self was 4/491 samples (0.8%)
  across two sampled call rows; after `CPU.20261215.120544.46776.0.001`
  simNow self was 1/475 samples (0.2%) on the remaining single call row. Capacity stayed inside the
  noisy band (260 -> 265 CCU/core) and combat-mix noise still dominates
  meterHumans, so no production CPU claim is made. The hard claims are
  exact allocation removal by construction plus disappearance of the
  extra sheep-meter simNow read.
- **V4 tick encode quant rows (2026-12-15)** - `encodeTickPlayerV4` now
  fills the quantization row inside each pooled `TickEncodeScratch` instead
  of allocating a fresh object per record encode. Command: `FPS_NO_STANDING=1
  bun _tools/profload.ts --bots 64 --roomspec duel=32 --mode duel --secs 30
  --settle 8 --cpuprof`. Startup-trimmed before profile
  `CPU.20261215.124904.60156.0.001.cpuprofile` (trim 8.5s): encodeTickPlayerV4
  self 7/413 samples (1.7%). After `CPU.20261215.125835.4944.0.001.cpuprofile`
  (trim 8.6s): encodeTickPlayerV4 self 4/406 samples (1.0%). Capacity moved
  the wrong way in the noisy pair (263 -> 235 CCU/core) and socket `send`
  still dominates both profiles, so no CPU/capacity claim is made; the hard
  claim is exact allocation removal by construction, with the sample share
  movement directional only.
- **Binary ingress/egress wrappers (2026-12-15)** - websocket binary ingress
  now uses Bun's incoming Uint8Array/Buffer view directly, inputMove decoding
  reads fixed-width little-endian bytes without a per-packet DataView, and
  batch encoding writes u16 length prefixes directly. Command: `FPS_NO_STANDING=1
  bun _tools/profload.ts --bots 64 --roomspec duel=32 --mode duel --secs 30
  --settle 8 --cpuprof`. After profile
  `_scratch/profiles/CPU.20261215.144301.28868.0.001.cpuprofile` (trim 8.5s,
  311 steady-state samples): no sampled DataView/decodeInputMove/encodeBatch
  rows and no onMessage-owned buffer-wrap parent row; `onMessage` total was
  63/311 samples (20.3%) versus 36/114 (31.6%) in the prior short noisy
  profile, but the sample counts and combat mix are too different for a CPU
  claim. Capacity measured 272 CCU/core with zero dropped/held frames, inside
  the noisy band. The hard claim is exact wrapper/allocation removal by
  construction plus disappearance of the convicted profile rows.
- **Tick-frame retention/view churn (2026-12-15)** - tick callers now mark
  per-conn arena frames stable through the collect window, skipping the
  generic evScratch ring classification only on that provenance-safe lane;
  generic binary sends keep the copy-on-ring-wrap protection. Tick arenas
  also cache the sized view when consecutive frames share a byte length.
  Command: `FPS_NO_STANDING=1 bun _tools/profload.ts --bots 64 --roomspec
  duel=32 --mode duel --secs 30 --settle 8 --cpuprof`. After profile
  `_scratch/profiles/CPU.20261215.145602.4524.0.001.cpuprofile` (trim 8.5s,
  200 steady-state samples): no isEvScratch samples under the tick path,
  encodeTickFrame self 1/200 samples (0.5%), and capacity measured 307
  CCU/core with zero dropped/held frames. Capacity is inside the noisy
  band, so the hard claims are exact native-call/allocation removal by
  construction plus disappearance of the convicted tick-path rows.
