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
| statehash mismatch recovery | `mm`/`transient`/`req` rows client-side | covered client-side; server does not count how often full-state requests arrive - minor gap |
| tick delta vs forceFull cadence | client `tg` tick-gap histogram | covered client-side only |

## Remaining gaps (priority order)

1. **Server-side full-state-request volume** - a rising req rate is an early
   desync signal and currently only the client sees it.
2. **Shot ledger recovery events server-side** - how often a shot arrives via
   resend rather than first try; would have made the pre-fix order-timeout
   class visible without a client dump.
3. **`phantom` splash artifact** - plasma splash hits count as phantom
   (damage never painted) though splash never intersects the victim by
   design. Suspected measurement artifact, not anti-WYSIWYG harm - the
   classifier should exclude aoe-only damage or count it separately.

## Observability lessons recorded

- `:8080/diag` is a phantom path - workers serve `/admin/diag` with the
  bearer token. Endpoints that cannot serve real data must fail loudly,
  never return empty success.
- `/c/TEMP/census-probe.sh` is the canonical one-command probe.
- Every new recovery mechanism added to the netcode must extend this table
  in the same commit.
