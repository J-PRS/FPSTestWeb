# Sky bake plan - volumetric clouds as a texture, not a shader (2026-12-18)

Continuation of `_docs/2026-12-16_PROCEDURAL_SKY.md`. That dig recommended
bake-offline-to-cubemap up front; we then built the *live* raymarched tier
anyway to learn what it actually costs and looks like in-game. This doc
records the verdict and the pivot plan. Decision pending user sign-off.

## 1. What exists now (committed)

- `client/src/world/proceduralSky.ts` - the workshop volumetric raymarcher
  ported in-game: billow multifractal noise (the cauliflower primitive,
  per Schneider's fBm critique), analytical step integration, jittered
  march, horizon converges to fog color by construction.
- `client/src/world/skySwitcher.ts` - owns both sky implementations behind
  the exact AtmosphericSky interface; only the active mesh is mounted;
  vol builds lazily. Default stays atmo.
- ESC-menu sky picker (top of menu, visible only while fps-debug is on):
  live swap + coverage/steps sliders. No key binding; the menu owns the
  mouse. Boot pick: `?sky=vol` or `fps-sky` setting.
- Workshop sources: `_scratch/skyvol.html` (the shader origin),
  `_tools/e2e/_skypanel.ts` / `_skymenu2.ts` (headless proofs),
  shots in `_tools/e2e/shots/sky_panel_*.png`, `sky_menu_debug2.png`.

## 2. The performance verdict: live raymarch does not ship

Per-pixel cost: atmo is a few lines of analytic math (~free). The vol
march is 16 steps x multi-octave 3D noise + 2 light taps per step -
roughly 50-100x the ALU per sky pixel, and sky covers a large share of
the screen in a jetting game.

Industry calibration for what it takes to make this affordable live:

- Horizon Zero Dawn (SIGGRAPH 2015): naive march = **20ms**. Shipped at
  ~2ms only via quarter-res buffer + temporal reprojection updating 1/16
  pixels per frame + 3D texture LUTs replacing noise math. We have none
  of those; our shader is their 20ms version.
- Frostbite (SIGGRAPH 2016): half-res cloud pass minimum; even sky LUT
  updates amortized across 19 frames to fit 60fps budgets.
- Conclusion is not "tune harder" - it is architectural. Without
  quarter-res + temporal reuse + texture LUTs the live march cannot be
  the default tier, and building that machinery is a large project whose
  payoff is moving clouds.

Measured in-game (anecdotal, not a benchmark): 12fps for the naive
32-step/3-tap first cut vs 60fps for tuned 16-step/2-tap, both at
800x600 headless on an RTX 3070 Ti (`_tools/e2e/` sky shots, 2026-12-18).
A controlled 1600x900 rAF comparison (`_tools/e2e/_skyperf.ts`) produced
nonsense numbers (32 steps "faster" than 16) - headless rAF is
vsync/throttle-noise; treat as no data. Fullscreen low-end cost remains
unmeasured, but the theory is not in doubt and does not need measuring.

## 3. Target architecture: bake the sky, ship textures

Pattern reference: Synesthesia's pre-rendered skybox writeup - bake the
volumetric shader offline into cubemaps, ship textures, composite sun
and moon live on top, blend between baked variants. Runtime cost is one
texture fetch per pixel: cheaper than even the current atmo shader, and
better looking because the bake can afford quality no live frame can.

Layers at runtime:

1. **Baked cloud cubemap** (or equirect) - the vol shader rendered
   offline at 64+ steps, high jitter convergence, multiple averaged
   frames if needed to kill grain. This is where the billow clouds,
   cirrus, stars, micro-texture all live.
2. **Live sun composite** - sun disc + tight halo drawn procedurally on
   top, because the sun must track time-of-day and the lighting math.
   Cap luminance below bloom threshold per the sun-comfort doctrine.
   Optionally bake the sun out of the cubemap entirely and always
   composite.
3. **Live scattering gradient underneath or blended** - keeps
   time-of-day tinting and the fog-seam horizon convergence exact at
   runtime (see constraint below).
4. Optional: 2-4 baked variants (clear / scattered / thick / golden)
   cross-faded slowly for sky evolution - memory cost of a few cubemaps,
   zero shader cost.

## 4. Hard constraints the bake must honor

- **Fog seam**: horizon must converge to the terrain fog color. Two
  options: bake the convergence in per-map (rigid, rebake per fog
  change), or bake clouds with alpha and composite over the live
  scattering gradient so the seam stays runtime-exact (preferred - the
  fog contract is per-map data, not sky data).
- **Below-horizon gradient** derives from average distant terrain color
  (Kevin Reid fix) - jet altitude views must read as hazy endless
  terrain. Keep this procedural/live regardless of bake.
- **Sun comfort doctrine** unchanged: disc below bloom threshold, tight
  halo only, no flares, elevation high enough to stay out of combat
  sightlines.
- **Hue rotation + desaturation** rules from the pleasantness research:
  violet-biased zenith, hue rotates down the sky, ~15-30% desaturation,
  warm counterpoint. Already in the shader; the bake inherits them.

## 5. The baker we already own

No new infrastructure needed:

- `_scratch/skyvol.html` is the bake source - it already takes every
  knob as a URL param (yaw/pitch included, so cubemap face orientation
  is just six parameter sets).
- `C:\TEMP\_WEB\headless-test\skyshot.mjs` + the `E2E_GPU=1` puppeteer
  harness already renders shader pages to PNG on the real GPU.
- Bake plan: six 90-degree-FoV square renders per variant (or one
  equirect pass if distortion is acceptable - cubemap preferred, no
  pole pinch), steps=64+, jitter averaged over N frames or high step
  count to converge grain away, output into `client/public/skies/` as
  compressed textures. KTX2/basis if the pipeline supports it, PNG/WebP
  otherwise - size budget matters, this is a browser game.
- Runtime loader: a plain cubemap skybox mesh behind the same
  AtmosphericSky interface, so the SkySwitcher gains a third kind
  ('baked') for free and the menu picker just grows a button.

## 6. What happens to the live vol tier

Keep it in-tree as the bake preview path and the menu's experimental
option - it cost little now that it exists, and it is how you audition
coverage/steps/palette before committing to a bake. It never becomes
the default. If it bit-rots or the maintenance cost shows up, delete it;
the baker only needs the workshop HTML, not the game module.

## 7. Open questions for the spike

- Cubemap resolution vs memory: 1024/face is 24MB raw RGBA - compression
  choice decides viability. Clouds are soft and low-frequency; 512 or
  even 256 per face may suffice, which is what makes this cheap in memory
  too.
- Alpha-carrying clouds over live gradient vs fully baked sky: decide by
  whether time-of-day tinting needs to modulate cloud color (it does for
  golden hour - argues for alpha + runtime tinting of the cloud layer).
- Grain: does a single 64-step bake converge, or do we need multi-frame
  jitter averaging in the baker (trivial to add - same shader, N seeds,
  mean).
- Whether distant-cloud oatmeal survives the bake (it should mostly
  vanish: bake has no temporal jitter constraint, and mipmapping a
  cubemap is exactly the "melt distant detail into haze" fix, for free).
