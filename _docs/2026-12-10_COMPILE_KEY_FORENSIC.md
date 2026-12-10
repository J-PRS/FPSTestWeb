# Compile-hitch forensic state (2026-12-10 late evening)

## What is verified fact

- The boot warm machinery is architecturally sound: veil drop requires 15 consecutive <26ms
  frames of the full live loop; the ~113-program release sweep is shielded behind the veil.
- Post-release straggler compiles are small in count (0-14 per probe run, variance high)
  but each costs 30-50ms+ of synchronous driver validation -> the 60-300ms hitches in
  post-release pacing telemetry.
- JP's worst measured session: 1798ms with +34 programs (19:17). Typical: 65-95ms x2-3.
- Probe hits at 5500: `E2E_GPU=1 bun _probe_joincost.ts` (marks + pacing), `_probe_keytail.ts`
  (full key tails), `_probe_stragglers.ts`.

## Key families observed in post-release compiles (key tails)

1. `...srgb,onBeforeCompile(){}` - patched standard materials whose minified chained-hook
   source collapses to tiny identical text in the dist build. The custom key portion is
   the hook function SOURCE (three.js default), which is:
   - order-dependent (rim-then-grunge vs grunge-then-rim chain outermost wins)
   - minification-fragile in prod builds
2. Keys containing literal shader chunk text (`transformed.x * ws + transformed.y * wc);`) -
   a customProgramCacheKey that embeds shader code - the ribbon/trail family or skinned
   customs. If the embedded text varies per instance, validation can never cover them.
3. `lambert:e.needsUpdate=!0}` - a lambda hook source in the key (debris/effects family).

## Fixes landed tonight (kept - mechanistically correct regardless of measurement)

- `591dc6a5` warm rigs build outline hulls behind the veil (first-enemy hull compile removed)
- `01566786` hull welds cached per source geometry (join wave welds 1x per variant not per bot)
- `fd6dc18b` rim/grunge hooked materials get order-independent composite customProgramCacheKey
  ('rim'/'grunge'/'grunge+rim' from userData.__shhooks) - removes the chain-order key mismatch
  for player body/weapon materials.

## What is NOT solved (tomorrow's thread)

- Which exact objects compile post-release: need object attribution, not just keys. Approach:
  hook WebGLRenderer program acquisition or diff renderer.info.programs before/after with
  material references (programs have .usedTimes / material refs in three internals).
- The shader-text-embedded keys (family 2) - if per-instance variant, they need constant or
  composition-keys like atlasbody ('constant string' precedent in playerModelMerge.ts:357).
- Whether effects.ts/birds.ts overwrite-style onBeforeCompile consumers (particle materials)
  need the same composite-key treatment.
- Probe environment noise: machine contention makes p50=33ms in probes vs JP's 9-10ms live -
  interpret hitch RELATIVE composition, not absolute values.
