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

## CORRECTION (21:00 same evening) - the counts were noise-inflated 10x

Two instrumentation bugs discovered after this doc was written:

1. **__postVeilProgs false-positive flood** (fixed 227ed2f0): the first post-release
   observation frame diffed renderer programs against an EMPTY seenProgs set, sweeping
   the entire validated program set (~150 programs, including the validation sweep
   output) into the capture as false "post-veil compiles". Probes reporting 127-170
   post-release compiles were counting mostly noise. Truthful join-probe count after
   the fix: **15 compiles, zero render stalls**.

2. **Pacing report backgrounding poison** (fixed 0dfa8ced): a backgrounded tab resumes
   with one frame spanning the hidden span (p50=770s in a live dump). Frames over 1s
   no longer advance the observation stats or window clock.

3. **Composer chain gap found + fixed** (1e0f4fe4): the pass materials (EffectMaterial/
   Luminance/Downsampling/Upsampling) compiled on first composer.render(), which
   menu-idle sessions never run - the +17prog/87ms join stall in live dumps. Now
   validated behind the veil in the warm sweep. Verified: all 8 pass programs present
   in the program census 12s into a menu-idle session.

Remaining truthful residuals: ~45 menu-idle compiles at 1-3s post-release (roster
rigs/ambient content spawning after the boot pipeline drains - menu is idle-visual,
low value), 3 compiles in the 3-10s join window (small). The bird/effects/debris
shader-text key families documented above remain untreated but their real cost is
now measured as small - reprioritize accordingly.
