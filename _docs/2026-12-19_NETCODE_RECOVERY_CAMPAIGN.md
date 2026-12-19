# Netcode Recovery/Continuity Campaign - Handoff Report (2026-12-19)

Scope: the correctness campaign on the reconnect/continuity surface -
silent-death detection, seat reclaim, cross-restart handoff, tier
selection, witness continuity. Worktree `deploy-roster-heal`, branch
`agent/deploy-roster-heal`, fully integrated into master (`b162b4273`
plus later foreign merges on top).

## Verdict

Every correctness dimension of the recovery surface is now either proven
live with non-vacuous oracles, audited correct-by-design, or convicted as
outside the netcode's control. Cross-restart recovery is at the
server-boot floor: kill -> live-inbound 2036-2054ms measured, with the
client staying on the WebTransport tier end to end.

## What was done this campaign (chronological, final round first)

### Round: recovery latency halved, WT tier survives restarts

Three defects convicted and fixed, all measured by the TIMELINE
instrumentation added to `_tools/e2e/restartheal.ts`:

1. **Flap-damper category error** (`client/src/networking/WebSocketConnection.ts`).
   A connect that never opened (server down, connection refused) read as
   a 0ms-uptime flap and ate the 4x young-session damper - 12s dead time
   per retry across a restart. The damper's premise (a young session
   looping connect->die) never holds for a refused connect. Fix:
   `openedAt` zeroed per attempt in `connect()`; never-opened retries at
   base cadence. Effect: 11.3s -> 4.1s. Pins in `wsReconnect.test.ts`
   (10/10) including the inverse guard - real young-session flaps still
   damped.

2. **Tier-verdict category error** (`client/src/networking/tiers.ts`,
   `tiersWebTransport.ts`) - the bigger fish. Every restartheal epilogue
   showed a deterministic wt -> ws downgrade even with zero lane-deaths.
   Two layers:
   a. Every retry across the server-down window re-probed WT; each probe
      failed at the /wthash fetch (server down = zero information about
      the tier) yet refreshed the 30s miss cache, so the reconnect that
      mattered skipped the probe.
   b. Deeper: the first down-window retry falling to the WS floor handed
      the generation to WebSocketConnection's private retry loop, so the
      probe NEVER re-ran and the client settled WS permanently.
   Fix: server-unreachable is a distinct failure class
   (`wtProbeUnreachable()`) that never caches, and the probe being
   unreachable now fails the connect attempt outright (nothing can
   connect while the server is down anyway); `TieredTransport`'s catch
   cycles the outer loop so every retry re-probes WT fairly.
   Effect: 5/5 reps stay on WT, kill -> live-inbound 2036-2054ms.
   The spec line "TieredTransport re-probes on drop"
   (`_docs/2026-09-26_NETCODE_V2.md`) is now actually true.
   Pins in `tierProbeVerdict.test.ts` (4/4).

3. **Liveness stamps are per-connection facts** (`client/src/networking/wireIn.ts`).
   `resetForReconnect()` now resets `lastLiveRxAt`/`lastJsonRxAt`, which
   persisted across rebuilds and corrupted both lane-stall detector cases.

### Prior rounds (already integrated, summarized)

- **Witness-side roster vanish convicted and fixed**: grace-parked seats
  were wire-silent, so witnesses' phantom sweeps reaped live members.
  Grace seats now get the existing stale-heartbeat treatment; the phantom
  sweep honors the server's stale declaration. peerheal 14/14 with
  zero-missing-window continuity and both audits silent.
- **Cross-restart continuity proven live**: server A killed mid-session,
  handoff PUT/GET verified, server B restores seats, client rides through
  with tickSeq advancing at 20Hz, drift 0.00m, zero re-join edges.
- **Handoff-PUT mystery acquitted**: the multi-day "PUT never lands" was
  the probe measuring itself - the in-proc blob holder shared an event
  loop with puppeteer CDP. External holder -> PUT lands in ms. Production
  dev-watch was never broken; the shutdown path now warns observably.
- **Zombie lane root-caused**: the production signature (lane dead, only
  inputSync trickles) is the WT first-redial-across-restart dying at
  birth server-side ('reliable write rejected', age 0) with no close
  propagation client-side - same Chrome/Bun QUIC interop family as the
  documented 90-113s session death. Outside netcode control; the designed
  mitigation (lane-death detector -> rebuild) carries the seat.

## Evidence board

| Proof | Result |
|---|---|
| restartheal (cross-restart continuity) | 15/15, 6+ consecutive reps, recovery 2036-2054ms, tier wt end-to-end |
| netheal (silent-death recovery) | 8/8 green with the new retry machinery |
| stormheal (reconnect-storm conformance) | 6/6 green |
| peerheal (witness continuity) | 14/14, zero missing windows |
| client vitest | 1229/1229 across 202 files |
| server bun test | 2079 pass, 1 pre-existing foreign sizeWatch fail (fails identically on master) |
| client tsc | clean (pre-existing foreign remotes.ts breakage excluded) |

## Accepted residuals (documented in .agents/memory/decisions.md)

- **WT birth-death**: no reproduction in 10+ runs since the redial-path
  rebuild - possibly timing-correlated with the old convoluted redial
  cadence. Cannot prove a negative; detector+rebuild mitigation stays.
- **Boot bind-pending window**: HTTP up but WT bind still retrying ->
  /wthash reads enabled:false, a false-negative verdict that can settle a
  client on WS until its next natural reconnect. The fix (bootId-triggered
  re-probe cycle) was deliberately rejected: it plays with the exact
  reconnect machinery behind the historical connect-storm disasters to
  fix a sub-second alignment in a rare path.
- **Detection constants** (STALL_MS 4s plain silence, JSON_STALL_MS 10s)
  are conservative by design; tightening was not pursued because the
  birth-death they guard against is not currently reproducing.

## Where things stand / next candidates

- The remaining recovery latency is server B boot+restore time - outside
  netcode scope. The netcode's own share is a few hundred ms.
- The one uncovered evidence dimension: everything proven is
  loopback-harness. WAN chaos (latency/jitter/loss) is pinned by
  seeded-fuzz conformance at the sim level but NOT by browser-level E2E.
  No socket-level WAN shaping exists for browser clients yet (checked:
  no jitter/loss hooks in WtServer beyond counters, none in the e2e
  tools). This was the active frontier when this report was written -
  see below for the shape of the plan.
- Deep-dive gaps G1-G8 (`_docs/2026-10-18_NETCODE_DEEP_DIVE_2.md`) are
  performance/telemetry quality items, several foreign-owned - a
  different campaign from correctness.

## WAN-chaos browser E2E - the planned next proof (not started)

Key design facts established before the pause:
- Loopback never drops, so loss must be synthetic wherever injected.
- For the WS tier, real WAN loss manifests as DELAY (TCP retransmits),
  never message loss - so a latency+jitter-injecting WS proxy is the
  honest shape there.
- For the WT tier, datagram loss IS the design center; server-side test
  hooks dropping outbound/inbound datagrams by percentage
  (`WtServer.writeDatagram` at server_bun/src/WtServer.ts:297 is the
  send funnel) are the cheap honest injection point.
- Oracles that matter: statehash/desync convergence under sustained
  loss, volatile-lane gap tolerance (tickSeq stale-drop), NO false
  lane-death positives under jitter (lanes lossy but alive), claim
  resolution despite delay.

## Process notes for whoever picks this up

- Git protocol: `node _tools/git-safe.mjs commit --message-file <f> -- <files>`;
  merges finalize in the primary checkout with FPS_SAFE_COMMIT=1.
  Version-stamp conflicts in package.json/lock: verify pure-stamp with
  `git show :2:file vs :3:file` diffed, then checkout the HIGHER version
  side. decisions.md conflicts are append-unions - drop the markers,
  keep both blocks.
- Foreign agents are actively working master (melee flavors, hitreg) -
  always check `git status` overlap in the primary before merging, and
  re-verify what the sizeWatch failure pins before assuming it's foreign.
- Probe discipline: oracles must be non-vacuous (the same-playerId
  "reclaim" check proved nothing - playerId is client-generated
  persistent identity). The real oracles are tickSeq progression,
  liveAge, holder PUT/GET counts.
- Python-in-bash heredocs mangle `\\n` escapes - write patch scripts to
  `_scratch/*.py` files instead.
- `E2E_GPU=1` for every browser probe run; run them backgrounded with
  named shell ids - each restartheal rep is ~60-90s.
