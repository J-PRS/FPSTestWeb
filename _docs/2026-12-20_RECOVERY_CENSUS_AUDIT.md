# Recovery-mechanism census coverage audit (2026-12-20)

Rule institutionalized today: **no retry/redundancy/recovery mechanism ships
without its failure counter in the health census**. The input edge-loss class
hid for weeks because prev-piggyback "worked" and nothing counted when it
didn't; the 20-line census convicted it in one afternoon. This doc maps every
recovery mechanism in the netcode to its failure counter and lists remaining
gaps.

## Input lane

| Mechanism | Failure counter | Status |
|---|---|---|
| prev/prev2 piggyback redundancy (depth-2) | `input.edgeGap`, `input.edgeMissed` | covered (added this morning, validated same day: 6494/15min -> 1/15min) |
| seq-order reorder drops | `input.staleDrop` | covered |
| inputSync resend relay (client watermark outruns consumed seq) | `inputgap` | covered (pre-existing) |
| dead-uplink detection + reliable-lane poke | `uplink.stall` | covered (pre-existing) |
| shadow reseat adoption (the normal convergence heal) | `judge.reseat`, `judge.reseatMaxM` | covered (added in this audit - the 2026-12-20 reseat storm was log-visible but census-invisible) |
| shadow divergence correction | `diverge`, `diverge.kb`, `diverge.marginal`, `gapMax` | covered (pre-existing) |

## Shot lane

| Mechanism | Failure counter | Status |
|---|---|---|
| order gate hold (reorder protection) | `order timeout`/`order stale` reject/admit rows client-side, `shot.*` census server-side | covered (admission-law fixed same morning: timeout/stale now admit instead of eating the shell) |
| resend ledger (shot re-emission) | client `ord` row; server side counts dups | partial: no server counter for ledger-driven recovery events |
| bow charge drawMs adoption | `shot.bowChargeDrawMs`, `shot.bowChargeEdgeFallback`, `shot.bowChargeZero` | covered (added this morning, awaiting bow traffic) |

## Evidence lane (painted-hit chain)

| Mechanism | Failure counter | Status |
|---|---|---|
| exact-paint evidence arrival | `exactPaintRx` | covered |
| echo bind failure | `bindMiss` client-side | covered |
| unpaid painted hits | hitvis `unpaid` client-side + terminal census server-side | covered (the non-negotiable) |
| voided hygiene | `voidedHygiene` client-side | covered |

## State lane

| Mechanism | Failure counter | Status |
|---|---|---|
| statehash mismatch recovery | `mm`/`transient`/`req` rows client-side, `resync` counter server-side | covered both ends (verified 2026-12-20 afternoon: wire.ts resync handle bumps health) |
| tick delta vs forceFull cadence | client `tg` tick-gap histogram | covered client-side only |

## Remaining gaps (priority order)

1. ~~Shot ledger recovery events server-side~~ CLOSED 2026-12-20:
   `shot.orderHeld` counts holdbacks at queue time, `shot.orderRecovered`
   now counts shots adjudicated only because the gate held them through
   disorder. `drop.dup` covers resend-as-duplicate arrivals.
2. **`phantom` splash events** - CORRECTED 2026-12-20 evening: not a
   measurement artifact. Self-hits never enter the confirm path at all
   (NetworkManager only confirms remote victims), so phantom events are
   REMOTE victims whose splash the local replica predicted outside the
   envelope while the server judged them inside - victim-position
   divergence flipping rim decisions on plasma's small 2.5m aoe. Real
   divergence, victim-side per spec priority, shares the victim-rewind
   root with the terminal class.

## Observability lessons recorded

- `:8080/diag` is a phantom path - workers serve `/admin/diag` with the
  bearer token. Endpoints that cannot serve real data must fail loudly,
  never return empty success.
- `/c/TEMP/census-probe.sh` is the canonical one-command probe.
- Every new recovery mechanism added to the netcode must extend this table
  in the same commit.
