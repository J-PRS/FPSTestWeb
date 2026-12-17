# Procedural sky pipeline - decision dig (2026-12-16)

Research + decision dig at user request, continuing the graphics reference
work (`_docs/2026-12-16_GRAPHICS_REFERENCE.md`). Question arc: can the
skybox be pimped procedurally -> what about authored/AI-generated alternatives
-> what is the licensing landscape -> how do the gorgeous ones get made ->
what is SOTA-free in the agentic age -> how about going procedural.

Verdict up front: **bake offline procedural skies to cubemap with our own
headless GPU harness, composite over the live scattering gradient at
runtime.** Every other path loses on licensing, control, or cost. Decision
pending user sign-off; spike plan at the bottom.

## 1. Constraints discovered along the way

### Sun comfort (user requirement, hard)

User hates that one compass direction becomes harsh/annoying to look at when
a game puts a sun in the sky. Dig revealed: stock Tribes Ascend had exactly
this problem (UE3 bloom + lens flare + light shafts) - so bad the entire
competitive scene ran `Bloom=False`, `bAllowLightShafts=False` in tribes.ini.
The gentle T:A people remember is the competitive-config T:A. Lesson: the
harshness is not the sun disc, it is the reaction layer. The four culprits,
in order of contribution:

1. Bloom bleeding off the sun disc - fix: cap disc luminance below the bloom
   threshold; sun stays a crisp disc, never washes the frame.
2. The mie halo - forward-scatter glow around the sun. High turbidity makes
   a whole hemisphere bright; tighten it so only a few degrees near the disc
   glow.
3. Lens flare ghosts - zero place in a competitive FPS.
4. Sun elevation - the design-level one: a horizon-height golden-hour sun
   sits exactly in combat sightlines in a game where you stare at the
   horizon half the time. Not a rendering bug, geometry.

The stylized cheat the gentle games use: **decouple the golden look from sun
position**. Raise the sun to 30-45 deg elevation (players rarely look that
high in a fight) but keep warm color temperature, warm/cool slope contrast,
and pastel horizon gradient as if it were low. Nobody audits the physics.
Plus: no eye-adaptation darkening when looking sunward. Net: look anywhere
comfortably, world still has an opinion about time of day. Golden hour
becomes a palette preset, not a sun position.

### Frame analysis recap (from the dusk screenshot, in GRAPHICS_REFERENCE)

Already working: horizon haze agreement, sky gradient, dune curvature
shading. Killing it: empty sky (biggest), sun with no opinion, glossy sand,
terrain value compression, stars while bright. The treatment layer - clouds
+ directional sun - is the missing piece, not geometry.

## 2. The options landscape

### Authored skyboxes (asset stores)

Unity Asset Store standard EULA is engine-agnostic, royalty-free, perpetual,
per-seat, modification allowed. BUT: license is only for assets embedded in a
Licensed Product - committing raw skybox textures to a public git repo is
redistribution and not fine. Serving them to browsers during play is fine
(embedding). So: money + repo-hygiene dance (gitignore + build-time fetch or
private assets repo). Poly Haven is CC0 (zero strings) but photographic-
realistic, not the painterly-pastel Tribes look - which basically does not
exist in quality CC0 form anywhere.

### How the gorgeous ones are actually made

1. Photography + HDR stitching (Poly Haven method) - bracketed pano, real
   skies, limited art direction.
2. Offline 3D rendering - the classic game pipeline: Terragen (THE skybox
   tool since the late 90s; most admired game skyboxes came out of it), Vue,
   or Houdini/Blender volumetric clouds path-traced into an equirect. The
   richness (silver linings, translucent edges, multi-scattered light) is
   minutes-per-frame offline rendering, which is why baked beats real-time.
3. AI generation - Blockade Labs Skybox AI et al, 2023+ pipeline.

Common thread: **cost paid offline once, runtime pays nothing.**

### AI generation, SOTA-free agentic landscape (dug 2026-12-16)

Machine constraint measured: RTX 3070 Ti, 8 GB VRAM. Candidates:

- **SpheRoPE** (orhir/SpheRoPE, 2026) - zero-shot rewiring of stock
  FLUX.1/FLUX.2-dev: sphere-aware RoPE replacement + 3-way CFG pulling
  toward valid equirect layout. No training, seam-free, uses models never
  taught panoramas. Actual SOTA trick. FLUX.2-dev wants 24GB but runs on
  8GB quantized+offloaded at minutes/image - fine for overnight batches.
  FLUX licensing: model non-commercial, outputs generally usable - VERIFY
  before shipping.
- **ProGamerGov/sdxl-360-diffusion** - MIT-licensed LoRA on SDXL
  (OpenRAIL-M base, commercial fine). 32k hand-verified equirect training
  images (humans checked seams/poles). Native 2048x1024 + Real-ESRGAN
  upscale. Runs comfortably on 8 GB. Practical winner of the AI paths.
- **ProGamerGov/qwen-360-diffusion** - 20B, "vastly exceeds all other 360
  models" per author, cloud-only for us.
- **Text2Light** (SIGGRAPH Asia 2022) - only true-HDR output (proper sun
  dynamic range), 4K+, but S-Lab research license, typically non-commercial.
  Probably disqualified.
- **DiT360** (Insta360, Oct 2025) - 37 GB VRAM. Not for us.
- Free cloud muscle: Kaggle 30 GPU-h/week, Colab T4, HF Spaces - agent can
  drive batch jobs there for the fat models.

Agentic pipeline that makes AI generation sing: prompt matrix -> ComfyUI
headless (JSON workflow API) batch overnight -> automated seam/pole QA ->
upscale+grade -> **in-game evaluation through the existing headless
screenshot harness** (drop candidate into Anabatic, screenshot real frames,
rank, re-prompt - closed loop nobody else has). Still: seams are a QA fight,
output is a frozen bitmap, artifacts unfixable parametrically, licensing
mildly gray.

## 3. The procedural technique stack (the chosen path)

Craft knowledge, sources: Guerrilla's Nubis (Andrew Schneider, SIGGRAPH
2017, "Authoring Real-Time Volumetric Cloudscapes" - the bible, free video),
Sebastien Hillaire's Frostbite sky work ("A Scalable and Production Ready
Sky and Atmosphere Rendering Technique"), Vault 80's three.js sky grading
writeup, shff/opengl_sky.

1. **Perlin-Worley noise** - the industry-standard cloud primitive. Plain
   Perlin FBM reads as noise/marble; INVERTED Worley cellular noise gives
   cauliflower billow edges. Nubis trick: low-freq Perlin FBM for base
   shape, erode edges with Worley at increasing frequency. Two noise types,
   one multiply-subtract, torn-cotton structure.
2. **The layer cake** - the real secret in every gorgeous reference sky:
   multiple distinct cloud species at different apparent altitudes
   (flat-bottomed stratocumulus low, puffy cumulus mid, wispy cirrocumulus
   high). Procedurally trivial: 2-3 independent noise layers at different
   scales/distortions/heights/drift speeds. One-shot AI generation
   struggles to control this deliberately; noise layers own it.
3. **Lighting math is where beauty lives**:
   - Phase function (Henyey-Greenstein dual-lobe) - silver-lining glow near
     the sun direction; most of the "glorious" in a sunset sky.
   - Beer's Powder - thin cloud edges go luminous instead of gray; two
     lines of math.
   - Multi-scattering approximation (Hillaire octave trick: halve extinction
     + phase eccentricity per bounce octave, sum 2-3) - fakes minutes of
     path tracing in microseconds.
   - Height gradients - dark flat bottoms, bright tops, per layer.
4. **Coverage/weather maps** - second low-freq noise field decides where
   clouds exist. Coherent banks with clear gaps instead of uniform soup;
   one dial = scattered afternoon vs dramatic overcast edge.

## 4. Why we specifically can execute this

**The headless GPU harness IS the bake farm.** The baker is one fragment
shader: 200+ ray-march steps per pixel, 20-octave noise, full multi-scatter
- cost irrelevant offline. Run it in the existing E2E_GPU headless Chrome,
capture 4096px cubemap faces or equirect to PNG/EXR. Zero new
infrastructure; `_tools/` already knows how to screenshot things.

Output advantages vs every other path:

- Seamless by construction - noise evaluated on the sphere has no seam, no
  poles to fix, no QA fight.
- Ours, period - uncopyrightable noise plus our code. Cleanest possible IP
  position, no redistribution dance, commit the bakes anywhere.
- Parametric infinite variants - uniforms ARE the art direction: sun angle,
  turbidity, coverage, palette, layer counts. Bake a dozen skies overnight.
- Moving sky for free: bake 3-4 temporal variants per preset, cross-fade
  slowly in-game - players read it as live clouds at texture-blend cost.
- Altitude response free: bake a high-altitude variant (sky darkens,
  horizon curves) for jet-to-ceiling moments.
- Resolution-independent: need 8K later, re-run the baker.

## 5. Runtime architecture (hybrid, best cost profile)

Not pure texture, not pure shader:

- **Live analytic scattering gradient** (three.js Sky-derived or stripped
  Hosek port) as the base - sun-position responsive, altitude responsive.
- **Vault 80 grade wrapper** on it: luminance knee rolloff (sun disc
  clipping fix), slight desaturation control, horizon band converging to
  the fog color in the lowest ~12 deg (fog agreement becomes structural),
  saturation push for pastel.
- **Baked cloud texture(s) on scrolling dome shells** over the gradient -
  clouds move, painterly richness baked in, near-zero per-frame cost.
- **Sun discipline** (the comfort constraints): disc luminance capped below
  bloom threshold, tight mie halo, no lens flare, no sunward eye adaptation.
- **Coherence wiring**: fog color + directional sun light color + hemisphere
  ambient all sampled from the same sky state every frame. Agreement is
  structural, impossible to mismatch.
- Sun elevation 30-45 deg with golden PALETTE - the decoupling cheat.

## 6. Art-direction targets

The user-pasted reference frames (saved in conversation, not in repo):
scattered fair-weather cumulus over warm low sun; pastel pink-purple layered
sunset; dark moody horizon band. 2-3 presets to start: golden-hour pastel
first (the cheat code), blue midday for readability testing, moody dusk.

Grading loop: bake -> drop into game -> headless screenshot -> compare
against reference frames side by side -> tune uniforms. The harness
automates all of it.

## 7. Spike plan (evening-sized milestones)

1. Baker skeleton: one fragment shader + bake page in `_tools/`, capture
   harness reuse. Milestone: cirrus layer + gradient + sun disc baked to
   cubemap, visible in-game headless.
2. Layer cake: add cumulus layer with Perlin-Worley erosion + coverage map.
   Grade against references.
3. Lighting pass: phase function, powder, multi-scatter octaves, height
   gradients.
4. Runtime composite: scrolling shells over live scattering, fog/sun
   wiring, temporal cross-fade variants.
5. Terrain-side partners (separate small experiments, same treatment pass):
   matte sand (roughness/env fix), directional sun shadows (quality tier),
   value-range push on shadowed slopes.

## 8. What this retires

- No licensing surface of any kind (Asset Store redistribution, FLUX output
  terms, research licenses - all moot).
- No seam/pole QA pipeline needed.
- The empty-sky problem (frame analysis item 1) with a permanent,
  iterable, ours-forever solution.
- Sun-discipline problems are prevented by construction in the grade
  wrapper rather than tuned away later.

Open questions: whether baked-static sun positions hurt if we ever want
continuous time-of-day (mitigation: the gradient is live, only clouds are
baked - clouds care less about sun angle than terrain does); whether 2-3
cross-fading temporal variants read as motion or as dissolve artifacts
(test in spike 4).

## 9. Pilot results (same day, workshop shaders in _scratch/)

Two pilots built and iterated headlessly (GPU screenshots via
headless-test/skyshot.mjs, Chrome --use-angle=default + --enable-gpu):

**2.5D pilot** (`_scratch/skyworkshop.html`) - dome-shell projected noise
layers. Lessons baked in: planar projection pinholes at the zenith (clouds
only exist near the horizon) - the fix is rd.xz/(rd.y+lift) dome-shell
mapping; coverage must be a multiplier mask not a subtraction or you get
universal mist; silhouette detail and interior shading must come from
DIFFERENT noise frequencies (detail in alpha, smooth low-octave density
for lighting) or interiors read as mold speckle. Verdict: decent stylized
sky in ~5 iterations, reads "1999" (user) - flat cutout ancestry visible.

**Volumetric pilot** (`_scratch/skyvol.html`) - true slab raymarcher
(1100-2600m), 3D fbm density, Nubis height envelope, coverage remap,
Beer-Powder light march, analytical per-step integration (arxiv
1609.05344), jittered start. Nine iterations of failure taxonomy, each
worth remembering:
 1. universal thin wraiths - threshold math ate all density
 2. overcast blanket - coverage multiplied in linearly = mist everywhere
 3. dark lens artifacts - saturated cores with flat lighting (light march
    floor + inverse-density ambient occlusion helped, not cured)
 4. pancake deck - shape noise at 2.2km wavelength = one blob per sky;
    fair-weather cumulus need 300-600m features
 5. overhead uniformity - coverage wavelength 12.5km means the whole
    overhead sky is one weather cell: regional uniformity is CORRECT
    (Nubis agrees) but scattered looks need the coverage margins tuned
 6. exposure blowout - sun-lit thin edges at 2-4x luminance stack over
    steps; clouds belong in the 0.5-1.2 band
 7. backlit blobs are physically correct but read wrong when the dark
    side is flat blue-gray - needs warmer ambient + stronger rim
 8. BREAKTHROUGH: scatter margin (only committed noise cells become
    clouds) + thinner extinction + stronger forward scatter = genuine
    billowing broken-deck volumetrics (vol_final_hi.png)
 9. cov 0.25 = blue-dominant scattered look (vol_scattered.png) - real
    sky, not painterly-Terragen yet but volumetrically true

**Cheap-path proof**: 64-step vs 10-step renders keep the SAME structure
and brightness (analytical integration works); 10-step trades banding for
film grain via jitter - exactly what temporal accumulation eats. Real-time
volumetrics on mid GPUs: quarter-res buffer + 10-16 steps + temporal
reprojection, per the mobile UE5 case (60fps on phones at 320x180 cloud
buffer).

**Research synthesis** (arxiv 1609.05344, Nubis/Nubis3 decks, Kenny
Mitchell mobile scaling talk, UE5-mobile case, pmndrs/clouds):
 - Even AAA mobile falls back to 2.5D on low-end (Mitchell: sample the
   same SDF field in 2D cross-section without ray stepping). Our 2.5D
   tier is sanctioned, not a failure.
 - Nubis3's real lesson: they abandoned pure noise for art direction -
   voxel density fields (NVDF) carry the sculpting, noise only up-rezzes
   detail. Pure noise is not art-directable enough at production quality.
 - The quality ladder that falls out: LOW = baked volumetric cubemap
   (offline 64+ steps, zero runtime cost) + live gradient; MID = baked +
   2.5D scrolling shells for motion; HIGH = real-time quarter-res slab
   march + temporal. Same density shader feeds all three - bake it for
   low-end, run it live for high-end.
 - Cloud shadows on terrain (unexplored here) are the sleeper coherence
   feature: project the same coverage field as darkening - near-free and
   ties sky to ground even with cheap clouds.
