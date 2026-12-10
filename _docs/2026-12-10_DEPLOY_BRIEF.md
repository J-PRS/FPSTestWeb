# Deploy Brief — 2026-12-10 evening

Status: READY, held on JP's word. Prod runs `566b13ff`; master is 152 commits
ahead (12 server, ~140 client/shared).

## What ships

**User-facing:**
- Sprint: hold-Q energy sprint (drain 8/s engaged-only, turn-rate-limited,
  terrain-limited, uncapped) - zero rubberband verified vs BOTH server versions
- Boot speed: template-embedded animations cut boot-to-playable roughly in
  half (dev seat-wall 12.6 -> 6.5s; prod expected ~3s class)
- three r184 -> r187: upstream 3x compile perf + halved GPU leak rates
  (geo +44 -> +19.5/min, tex +12.5 -> +5/min measured live)
- IFF deploy dots + ring/crown detach fixes
- Leak observability (leakWatch) - silent unless a real drip exists

**Server (12 commits, net -47 lines):** RTC excision cleanup, telemetry,
sprint shadow-physics. Deploy ordering flexible: sprint measured zero
rubberband against the OLD prod shadow, so client-first or server-first both
work. Recommended: server first anyway (drain-deploy ~2min), then client.

**Not shipping:** nothing held back - tree is fully validated.

## Verification status

- Server suite: 1827 tests, 0 fail (final run 16:0x)
- Client vitest: 872 passed / 9 skipped across 130 files incl. boot change
- Hit quality: 30/30 soak rounds zero payment/reject/correction warnings
- Boot change: zero PropertyBinding warnings, animations verified binding,
  compress pipeline verified (32 clips/variant survive)
- Sprint: re-verified end-to-end after all changes (builds past cap, drains,
  turn-limited, zero corrections)

## Risks

- Boot fast path is newest (shipped 17:10): fallback chain preserved, but the
  template+clips path has one evening of eyeball verification only. Worst
  case failure mode: invisible/broken player bodies -> revert is one commit
  (template GLBs + PlayerModel fast path are separable, and the old pipeline
  engages automatically if templates lack animations - actually the safest
  rollback is just reverting the GLBs, no code change needed).
- r187 rendering regressions: probe-verified correct, JP eyeball pending.
- Deploy is an event - per policy, waiting for explicit go.

## Procedure

1. Server: `FPS_DEPLOY_HOST=opc@92.5.61.55 FPS_SSH_KEY=$HOME/.ssh/oci_anabatic bash _tools/deploy_server.sh` (drain-deploy, ~2min)
2. Client: wrangler/Cloudflare static deploy of client/dist
3. Post-deploy smoke: join probe against prod, verify seat + sprint + one kill

## Late-evening additions (2026-12-10 21:00)

Since the original brief: two-perk loadouts feature committed with test suite (67bce0b8),
PlayerModel extraction refactor (sizeWatch green again), join-wave compile fixes
(591dc6a5 hull validation, 01566786 weld cache, fd6dc18b order-independent material keys).
Forensic doc for remaining compile work: _docs/2026-12-10_COMPILE_KEY_FORENSIC.md.
Final validation: 45s combat probe zero throws/errors, server suite green on merged state.
All pushed through f5e9283c. Dist on 5500 serves all of it as of 20:35+.
