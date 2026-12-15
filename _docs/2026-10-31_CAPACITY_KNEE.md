# Capacity knee - 2026-10-31

Single-process seat ceiling, measured with `profload` (real sockets, loopback).

## The measurement that was wrong first

`profload --bots 500` kept reporting `players=74` - bots weren't dying.
The caps worked: `CONFIG.maxPlayers=32` per room, `globalMaxPlayers=128`
per process (config.ts). 200 bots / 2 rooms = 100 wanted, each room took
32 + grace = ~74 total. `FPS_MAX_PLAYERS=500 FPS_GLOBAL_MAX_PLAYERS=2000`
for capacity runs. A stale 512-bot netBot zombie from a previous session
was also alive in the log (its heartbeat showed joins still climbing) - 
`profload --sweep` before trusting a fill number.

## Where the knee is: ~350-370 seats/process

`FPS_MAX_PLAYERS=500 FPS_GLOBAL_MAX_PLAYERS=2000 bun _tools/profload.ts
--bots 500 --rooms prof1 --secs 40` (368 seated):

| metric | value |
|---|---|
| cpuPct | 96.1 of a core |
| tickMsAvg | 40.3ms (50ms budget - ticks dropping) |
| phaseMs.fanout | 31.0 of 40ms |
| phaseMs.sim:proj | 5.0 |
| sendsPerSec | 6,719 (~18Hz effective/seat) |
| sendUsPerCall | 32µs - flat with load, per-call cost is fine |
| cappedPerSec | 685,913 records culled/s - the K=32 cap firing |
| bin:7 egress | 735MB/40s = 18.4MB/s ≈ 147 Mbps |

## The real quadratic was never the wire

`fanoutRecords` computes dSq for every seat × record pair: 368×367 ≈
135k/tick × 20Hz ≈ 2.7M/s - that IS the 31ms fanout phase. The
`MAX_RECORDS=32` cap (4d865a5b) bounded the BYTES sent but not the CPU
loop that decides which records to send.

At N seats: tick CPU ≈ 20Hz × N² distance tests. N=368 → ~2.7M/s;
N=2000 → ~80M/s → the loop alone needs a spatial index, not tuning.

## Second find: intro seats blow the frame

Avg bin:7 frame = 2.16KB, not the capped ~350B. Intro recipients are
cap-exempt AND get full-cadence full records of every entity for the
window; with 364 joins churning through the run, a rotating slice of
seats each carried ~300-record frames. Join bursts at scale are
double-punishing: O(N²) per tick AND O(N) per joiner's frames.

## Fix order for thousands-per-box

1. **Spatial index for the interest loop** - bucket by map cells; a
   recipient only distance-tests records in nearby cells. O(N + visible)
   replaces O(N²). THE blocker for thousands-per-process.
2. **Cap intro seats too** - paced admit already exists; an intro seat
   doesn't need 300 records at once. Cheap fix, big join-storm win.
3. **Sharding** - proven multiplier (24 logical cores, ~2× seats per
   core vs one process); raises the box total but each process's knee
   stays at #1 until the index lands.

## 2026-12-15 follow-up: the first two fixes already landed

Items 1 and 2 are no longer pending: spatial indexing/staggered far emit
landed in `ac14d053`, and paced admit/intro caps landed in `ca74d31a`.
The "fix order" above is therefore historical context, not the current
queue. A same-tool validation run
(`FPS_MAX_PLAYERS=500 FPS_GLOBAL_MAX_PLAYERS=2000 bun _tools/profload.ts
--bots 64 --secs 40 --cpuprof`, 75 seats) measured cpuPct 23.2,
tickMsAvg 1.39, fanout 0.63ms/tick (scanMs 0.55, frameMs 0.11),
sendsPerSec 1260, ccuPerCore 324. This is a different seat count from
the 368-seat knee, so it is directional evidence rather than a new knee.

The follow-up aim-cone cleanup was measured with the same command: the
baseline cpuprofile had atan2 at 13/900 samples, and the rerun after the
dot-product form had 0/811 atan2 samples with scanMs 0.50 vs 0.55. Total
cpuPct moved the wrong way (23.2 to 27.9) because combat mix and room
composition varied, so no total-CPU win is claimed. The dominant remaining
profile row is still socket `send`; quiet-frame cadence reduction remains
valuable but protocol-sensitive because client loss telemetry and ackSeq
pruning currently key on every-tick arrival.

A second follow-up tightened candidate gathering itself. The cell scan now
uses a preordered exact subset of the 7x7 ring: 12 of 49 offsets cannot
enter the 950m center circle from any recipient position inside the center
cell, and `tests/tickFanoutCells.test.ts` proves that boundary geometry.
Occupied bucket references are sorted directly instead of sorting cell keys
and looking every bucket up a second time. The same profload command's
cpuprofiles showed `gatherCandidates` self time moving from 2184ms to 949ms
over 59s (`server_bun/logs/CPU.20261215.011139.51916.0.001.cpuprofile` vs
`server_bun/logs/CPU.20261215.013512.38632.0.001.cpuprofile`), with scanMs
0.50 -> 0.47. Treat this as directional rather than total-CPU proof because
bot combat mix still varies; the algorithmic reduction in scanned cells and
map lookups is exact.

The travel-budget cadence is now derived once per record build instead of
once per recipient x record evaluation; `spd` was already cached there, so
the division/floor pair now rides the same per-tick record slot. The same
profload command measured scanMs 0.47 -> 0.41 and cpuprofile self time for
`recordTier` 1423ms -> 894ms over 59s
(`server_bun/logs/CPU.20261215.013512.38632.0.001.cpuprofile` vs
`server_bun/logs/CPU.20261215.014306.5448.0.001.cpuprofile`). This is still
directional wall-clock evidence; the exact part is removal of duplicated
cadence derivation, not a claimed total-CPU reduction.

The next pass batched clock reads and removed repeated perk-row materialization.
Human sheep metering now samples wall time once per staggered pass instead of
once per human, broadcast publish paths sample once per broadcast for the
250ms drown gate, and hot read-only perk consumers share immutable canonical
loadout rows through `perkModsReadonly` while public `perkMods` keeps its
fresh-mutable-copy contract. Comparing the same profload command's 59s
cpuprofiles (`server_bun/logs/CPU.20261215.014306.5448.0.001.cpuprofile` vs
`server_bun/logs/CPU.20261215.020253.33296.0.001.cpuprofile`), `wallNow` self
time moved 1031ms -> 408ms; `meterHumans` attribution moved 275ms -> 68ms and
`drownSweep` attribution disappeared from the sampled callers. `assign` self
time moved 1513ms -> 0 sampled ms, with `healPerTick` (688ms),
`buildGrabSegs` (275ms), and `nearestTouching` (138ms) no longer attributed.
This is strong caller-level directional evidence, not a total-CPU claim:
scanMs noise moved 0.41 -> 0.44 across those runs while combat mix and socket
`send` still dominate.

The terrain sampler then got the same treatment. The chord lattice cache now
stores one duplicated wrap edge, so neighbor taps are plain +1 reads; in-tile
samples skip both positive-modulo lanes entirely, while out-of-tile positions
keep exact toroidal wrapping. `server_bun/tests/heightfield.test.ts` compares
the optimized sampler bit-for-bit with the prior cached-lattice oracle across
lattice seams, negatives, and wrap boundaries. The same profload command's
59s cpuprofiles moved `hmChord` self time 1767ms -> 1135ms
(`server_bun/logs/CPU.20261215.020253.33296.0.001.cpuprofile` vs
`server_bun/logs/CPU.20261215.021412.47816.0.001.cpuprofile`), with scanMs
noise 0.44 -> 0.42. This is directional evidence only. Two smaller exact
cleanups rode the same pass: the human foe cone rearranged its negative-dot
hypot/division test into a squared backward-branch comparison, and
`classCapsule` uses direct frozen class constants instead of a three-entry
string-keyed map. Neither smaller cleanup gets a timing claim from this run.

Wire metering then lost its per-send string-kind hash: binary callers pass
the wire type byte directly into fixed slots, and the cold `/wire` snapshot
folds those slots back into the historical `bin:N` shape. The same pass
fixed a real observability bug the new regression test exposed: snapshots
used to share the live cumulative objects, so two probe reads could not be
diffed honestly. In the same profload command's 59s profiles, `wireTx`
moved from 496ms sampled self time
(`server_bun/logs/CPU.20261215.021412.47816.0.001.cpuprofile`) to no sampled
`wireTx`/`wireTxBin` row at all
(`server_bun/logs/CPU.20261215.022548.48896.0.001.cpuprofile`). scanMs noise
moved 0.42 -> 0.47, so this is directional bookkeeping evidence only, not a
total-CPU claim.

Per-recipient tier memory then moved from integer-keyed Maps to plain arrays
indexed by wireId, with index zero reserved for the undefined-wireId case
(live ids mint from one). This preserves the recycled-id hysteresis contract
while replacing two hash-table operations per candidate evaluation with
direct indexes; high-id sparsity is left to the JS array rather than a fixed
64K table per recipient. The same profload command's 59s profiles moved
`recordTier` self time 1209ms -> 384ms
(`server_bun/logs/CPU.20261215.022548.48896.0.001.cpuprofile` vs
`server_bun/logs/CPU.20261215.023622.42868.0.001.cpuprofile`), with scanMs
noise 0.47 -> 0.41. Directional evidence only; socket `send` still dominates
total CPU.

The diagnostic file sink then stopped paying synchronous filesystem latency
inside gameplay ticks. Hot warnings now batch through one ordered async
append chain, with a bounded backlog and a process-exit flush; rare error
lines keep synchronous write-before-return durability. Comparing the same
profload command's 59s profiles, logger-owned `appendFileSync` moved from
1023ms self / 1535ms total
(`server_bun/logs/CPU.20261215.023622.42868.0.001.cpuprofile`) to no sampled
`appendFileSync` row at all, with only 148ms self on the async `appendFile`
entry point (`server_bun/logs/CPU.20261215.025254.6052.0.001.cpuprofile`).
scanMs moved 0.41 -> 0.37 across the same two runs, but that remains noise-level
directional evidence rather than a total-CPU claim.

Candidate gathering then got an exact occupancy early-out: most ring cells are
empty on a sparse roster, and an empty cell's near/far classification cannot
change either emit loop, so bucket existence/length is checked before center
and nearest-corner math. Comparing the same profload command's 59s profiles,
`gatherCandidates` self time moved 2070ms -> 623ms
(`server_bun/logs/CPU.20261215.025254.6052.0.001.cpuprofile` vs
`server_bun/logs/CPU.20261215.030140.56520.0.001.cpuprofile`), with scanMs
0.37 -> 0.25. Treat the timing as directional because combat mix still varies;
the exact part is that empty cells are skipped without changing output.

Keyless rooms no longer feed the result signer at all. The leaderboard rejects
unsigned tokens, so canonicalizing every shot/blast on a server with no
`ANABATIC_SIGN_KEY`/`KRIBES_SIGN_KEY` was pure dead work; keyed rooms keep the
same receipt chain unchanged. Comparing the same profload command's 59s
profiles, the `resultSigner` canonicalization subtree moved from 692ms total
(`server_bun/logs/CPU.20261215.030140.56520.0.001.cpuprofile`) to no sampled
`resultSigner`/`canon` rows (`server_bun/logs/CPU.20261215.030659.56720.0.001.cpuprofile`).
scanMs noise moved 0.25 -> 0.30 across those runs, so this is exact dead-work
removal plus directional profile evidence, not a total-CPU claim.

The moveSim body roster then stopped allocating one capsule object per living
player per tick. Rows are stable per seat and refreshed in place, with an
occasional departed-seat sweep so a long-lived room cannot accumulate rows;
`server_bun/tests/moveBodyRows.test.ts` pins row reuse, position refresh, and
corpse filtering. This is exact allocation removal by construction, not a CPU
claim: the same profload command (`bun _tools/profload.ts --bots 64 --secs 40
--cpuprof`, profile `server_bun/logs/CPU.20261215.040136.42304.0.001.cpuprofile`)
still has socket `send` dominating and its small anonymous Room/bodySource rows
are inside run-to-run combat noise.

Input-edge draining then stopped allocating a fresh splice batch plus a fresh
pre-edge input object for every shadow with queued input. The batch and input
snapshot are synchronous per-shadow scratch state, and the drain is extracted
so `tickShadow` stays under its complexity budget. This is exact allocation
removal by construction, not a CPU claim: the edge objects themselves and the
seq snapshots still allocate, and no profload comparison is cited because the
effect is inside run-to-run combat noise.

## Prior context

- 74-seat profile (`server_bun/CPU.20261030.165523.29252.0.001.cpuprofile`)
  said `send` ~36% of CPU - that's uWS internal buffered-write work,
  scaling with egress BYTES, not call count (sendUsPerCall measured
  26-33µs = ~4% of CPU at load).
- Record cap commit `4d865a5b`, send telemetry `a3a7ccf2`.
- `_docs/2026-10-30_NATIVE_ACCEL.md` - why FFI-encode is dead: encode is
  ~1.5% while socket-write work dominates.
