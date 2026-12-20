# Networking Orientation

Read this before reading netcode. It names the vocabulary, the four causal
chains every system hangs on, and where the living proof instruments are.
Design spec: WYSIWYG lan-feel shooting — what you see you hit, you hit;
favor the shooter; victim-behind-cover is accepted (open-field game).
20Hz tick is permanent by decree (Krunker/Apex rates, max-CCU headroom).

## Glossary

| Term | Meaning |
| --- | --- |
| judge mode | The server's stance on client position reports: the report IS world truth, broadcast verbatim. The shadow sim (below) is anti-cheat measurement only — it never moves what observers see. |
| witness mode | The opposite stance (corrections flow). Not the production posture. |
| shadow | Server-side per-player physics replica in `moveJudge.ts`, replaying the client's claimed inputs. Divergence between shadow and reports is the cheat/divergence signal. |
| reseat | The shadow teleporting to the client's reported position when motion stayed continuous. Measurement hygiene, invisible to observers in judge mode. Census: `judge.reseat/reseatMaxM`. |
| paint | The client-visible sweep of a victim — the shell connecting with the RENDERED body on the shooter's screen. The hit the shooter actually saw. |
| ghost / ghost claim | The victim position evidence a paint produces (`client/src/game/ghostClaim.ts`) — victim id, position, paint instant, shot id, victim-view staleness. Rides position reports to the server as proof. |
| echo | The server's authoritative answer riding back to the owner (vitals, hits). "exact echo" = carries causal tick/shot identity, not just values. |
| ledger / journal | Dedupe books (e.g. `shotJournal.ts`) that stop replays/retries paying twice. Entries expire; expiry is normal, unpaid expiry of hit evidence is not. |
| renderLag / viewLagMs | How stale the shooter's view of a victim was — per-victim map (`renderLag`) rides clientStats; per-paint scalar (`viewLagMs`) rides paint evidence. The rewind depth input. |
| rewind | Hit validation reconstructing where the victim WAS at the shooter's view epoch, from server history samples (`rewind.ts`). |
| uplink bias | Clock-skew estimate per client, so client-stamped times can be trusted within measured error. |
| edge / input edge | A discrete input transition (key down/up) sent as an event. Carries depth-2 piggyback redundancy — each edge includes its two predecessors. |
| census / hb() | `hb(key)` increments a health counter visible in `/admin/diag`. The proof instruments. `win.*` keys are windowed variants immune to boot-time dilution. |

## The four chains

### 1. Position reports (motion truth, 20Hz)

```
client gameLoop -> remotes.ts sendPosition -> wire encodePosition (binary, POS_Q 1mm grid)
  -> server moveClaims -> judge: verbatim into world truth -> tick broadcast
  -> client RemoteSet -> remoteInterp (hermite buffer, lead-forward render)
```
Still-throttle: parked players heartbeat at 4Hz. Positions quantize at 1mm,
velocities at 5cm/s — both pinned by perceptual-budget tests.

### 2. Paint evidence (the hit the shooter saw)

```
projCollide sweep vs RENDERED bodies -> noteGhostClaim (+paintVictimState staleness)
  -> aimGhostFor picks outstanding claims -> piggybacks on position-report aim tail
  (wid + xyz + verdict + pt paint-epoch + shot id + viewLagMs)
  -> server stores per-shot -> validation matches server shell arrival
```
Exact evidence expires after re-report window (~2.5s); consumption stops
retransmission once the hit edge lands.

### 3. Input edges (what the shadow replays)

```
client inputMove binary events, depth-2 piggyback redundancy
  -> server inputSync -> shadow sim replay (30Hz) -> divergence measurement
```
Multi-loss bursts were the gap class; redundancy collapsed edge gaps
~6000x (census `input.edgeGap/edgeMissed`).

### 4. Rewind validation (was the victim there)

```
shotFired / blast -> combatBlast rewindTarget
  depth = shooterTransit + victimStaleness(renderLag map) - targetTransit
  -> victim history samples at that epoch -> envelope test
```
Fallback when victim entry missing: flat lagMs — census `shot.blastNoRep`
separates measured vs fallback. Verified zero-fallback post 2026-12-20.

## Proof instruments

`_docs/2026-12-20_NETCORRECTNESS_PROOF_REGISTRY.md` maps every correctness
claim to its live census instrument and current reading. Rule: a claim
without a living instrument is a hope, not a proof. Server diag:
`/admin/diag` bearer-authed, per-room health counters.

## Landmarks for a newcomer

- `server_bun/src/moveJudge.ts` — the densest correctness reasoning in the
  repo; read its header comments first.
- `client/src/entities/remoteInterp.ts` — the render-smoothing layer;
  comments explain lead/lag rendering honestly.
- `server_bun/src/CombatHandler.ts` — the fire-pipeline epoch machinery;
  the most correctness-critical code in the repo.
- `shared/wire.ts` — binary format, quantization budgets, aim-tail layout.
