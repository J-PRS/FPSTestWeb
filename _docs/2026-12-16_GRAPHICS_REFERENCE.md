# Graphics reference dig - Swarmlake school + Tribes overhauls (2026-12-16)

Research dig at user request: what makes simple-geometry games look amazing,
and what the modded Tribes clients actually changed. Sources named per section.
The question behind it: which of these techniques are cheap enough for Anabatic.

## 1. The Swarmlake school: treatment over geometry

Swarmlake (Dominique Grieshofer, custom engine, NOT UE4, NOT three.js) and
Refunct share one DNA: flat-shaded low-poly primitives where the frame is
carried entirely by treatment. The ingredient list:

1. Tight palette - 5-7 colors, one accent for things that matter
2. Tonemapping + grade IS the art - filmic curve, vibrance; without the grade
   it is gray boxes
3. Bloom doing heavy lifting - emissive accents bleeding into fog
4. Depth through fog and value, not detail - squint test: enemies bright and
   saturated, world calm
5. Fog color = sky horizon color, so the world dissolves instead of ending
6. One glossy reflection plane - doubles perceived richness for almost nothing
7. Motion/scale spectacle - 10,000 simple moving things beat 10 detailed ones

The aesthetic and the performance are the same decision: simple geometry is
both cheap and beautiful once the treatment budget is spent right.

### Web-native examples of the same school

- partii.games/docs/build/shaders-and-look.md - a shader doctrine doc for
  three.js games teaching exactly this: "values carry the picture, colors
  decorate it", palette-first art direction, depth in base color not normal
  maps, fog color = sky horizon. The best written reference found.
- Avdh512/mosslight (GitHub) - three.js low-poly world, tiny internal render
  buffer + CSS image-rendering pixelated, custom PixelGrade pass (filmic tone
  curve, vibrance, cool shadows, Bayer grain, vignette, 40% lean toward a
  hand-picked 42-color palette), UnrealBloom on top. Concrete recipe.
- Laser Drift (webgpu.com showcase) - synthwave arcade shooter, lowpoly craft,
  fog, custom shaders. Note: color grading and depth handling named as the
  craft, not the assets.
- ThreeJS Punk / Night Drive Racing (Anderson Mancini, FWA) - the realism-side
  ceiling: WebGPU + TSL for everything, runs on phones. The FWA interview is
  the best perf-culture reference: thefwa.com/editorial/
  night-drive-racing-game-building-threejs-punk-with-webgpu-and-tsl

## 2. Tribes 1.50 ModernClient (Jobo / Kingdom of Kronos)

Sources: kingdomofkronos.com/beta (feature cards + engineering notes),
moddb.com/mods/tribes150-modernclient, release notes through V46.

### Who

Jobo (ModDB: BaseEncrypt). Kingdom of Kronos is his long-running Tribes RPG
server community; the ModernClient is a one-person rebuild of the T1 client
from the original source, 46 releases / 2,583 commits, release cadence of
multiple versions per week. kingdomofkronos.com front page also runs Tribes RPG
"1998 - Now in your browser" with a self-updating cache, so he is independently
on the Tribes-in-a-browser path (wrapping/porting lineage, vs our clean-room
engine). Discord access gates beta keys.

### How 1998 Tribes terrain worked (the baseline he replaced)

Per Tim Gift's 1999 .plan posts and the T2 reverse-engineering community
(TribesNEXT forums):

- Heightmap grid (8m squares), quadtree-ish LOD, mesh regenerated EVERY FRAME
  from the heightfield for tiles in view
- Software-composited terrain textures: for distant low-detail tiles the CPU
  blended the source texture set plus the baked shadowmap into a composite
  texture on the fly and re-uploaded it continuously. This is why the OpenGL
  port choked - the pipeline was optimized for Glide/manual texture control.
  Close terrain got high-frequency detail textures instead.
- Fixed-function lighting: no dynamic light interaction beyond the frozen
  baked composite; fog cut at ~450m; 256-color textures.

The stock look's flatness was never a polygon problem - it was zero dynamic
light interaction plus a fog wall plus texture resolution.

### What the ModernClient actually does (their engineering notes)

1. Native GLSL raytracer compiled into the engine core (rt.cpp) - not an
   injector. Reads engine heightmaps (GridBlock::getHeightMap), camera vectors
   (TSCamera::getTCW), building geometry directly. Real occlusion: interior
   lights stop at walls, imported buildings shadowed inside. Shadows are a
   pure multiplicative mask over unmodified art ("zero texture alteration" -
   readability/hitbox authenticity preserved). Relief work is skipped past a
   configurable distance; the tracer keeps being optimized so "a busy base
   stops being the expensive place to stand".
2. Normal maps generated OFFLINE with DeepBump over AI-upscaled diffuse art,
   shipped as compressed packs. Craft detail: terrain maps are mean-centred
   and edge-tapered so distant ground stays clean and tiles do not lip at
   seams. Relief is shaded so surfaces facing away from the sun still show
   detail (ambient/hemisphere response, not just Lambert sun). Per-surface
   strength controls for players/weapons/vehicles/world.
3. Water: planar reflection + animated normal surface. Fades at the same rate
   as the ground it sits in (fog consistency, no popping).
4. Fog redesigned from wall to atmosphere: haze starts at a sane distance and
   reaches 100% only at full draw distance (20,000 units). Long sightlines
   read as depth, not occlusion. Biggest single perceptual change.
5. Engine-rendered 360 cubemap skyboxes "with proper atmosphere when you jet
   up to altitude".
6. Dynamic lights integrated into the world: orbs, explosions, muzzle flashes
   light terrain and buildings, not just players.
7. V18+: opt-in "Bake Lighting At Load" - relight the whole map with raytraced
   sun at load time: sun-colored light, soft shadow edges, light falls on
   players too.
8. GPU particle weather: rain/snow anchored to the world (drops splash on
   ground/rooftops, mist on horizon, snow turbulence) instead of sliding with
   the camera.

The TribesNEXT T2-side parallel work (forum discussion 4335) describes the
modern replacement for the mesh churn: ONE static clipmap mesh (grid of
squares subdivided into 8-tri fans, finest at center, LOD stored per-vertex,
~125k tris total) built once in a worker thread, meshoptimizer-indexed,
blending moved into the shader, zero CPU compositing.

## 3. Did T2 get the same treatment? No.

- TribesNEXT QoL patch (Krash, active through 2025): stability/performance/
  compatibility - frame pacing, up to 1000 FPS, borderless, MSAA, FOV slider,
  ultrawide, render scale. Explicitly "simply stability, performance, and
  restored compatibility".
  - One real renderer item: enableHybridTerrain(1) bypasses the original CPU
    baked-composite pipeline and does terrain composition realtime on GPU in
    one or two draw calls - the original look, faster, not a new look.
- ReShade presets (2017 era): injector-level AO/fake DoF/haze/sharpen.
- PlayT2 HD Textures 1.0/2.0: AI upscale/rework packs.
- Irony: the deepest visual overhaul T2 content ever got is Jobo's T1 client,
  which joins live T2 servers and renders T2 through the modern pipeline.

Why the asymmetry: T2 (2001 Torque) was already tolerable, community energy
went into survival (master server deaths, accounts, anti-cheat) not rendering.

## 4. Translation table for Anabatic

Ordered cheapest-first; all consistent with cheap-is-a-feature since none of
it adds geometry:

| Technique | three.js equivalent | Cost/effort |
|---|---|---|
| Fog-as-atmosphere: haze gradient reaching 100% only at draw distance, fog color = sky horizon | FogExp2 or custom fog tuned low + horizon-matched sky | near free, pure tuning, biggest perceptual win |
| Sun shadows over huge terrain | CSM or big ortho shadow camera following player (single map impossible at Tribes scale) | real perf cost - quality-tier it |
| Terrain normal relief | we HAVE the heightfield - derive normals analytically in shader, no DeepBump needed; apply mean-center/edge-taper lesson | cheap, big slope win |
| Terrain splat in one shader pass | already ahead of 1998 (no CPU compositing) | mostly done |
| Static clipmap/LOD mesh | already the architecture | done |
| Dynamic lights touching world (explosions/muzzle) | fake it: pooled point lights or flash decals | cheap fakery available |
| Water planar reflection | three.js Reflector exists | free if water exists |
| Altitude-responsive sky | gradient sky shader keyed to camera height | cheap |
| Palette + grade discipline (Swarmlake layer) | EffectComposer grade pass: filmic curve, vibrance, palette lean, bloom tuning | cheap, needs art direction decision not code |
| GPU-anchored weather | particle systems anchored in world space (already the vfx contract) | consistent with existing vfx rules |

Meta-lesson convergent from both digs: the entire perceived jump is LIGHTING
COHERENCE - shadows grounding objects, fog agreeing with the sky, relief
responding to sun, lights touching the world. Zero new geometry anywhere.
For a skiing game specifically: at speed the player reads terrain texture
quality + shadow relief + horizon depth and almost nothing else. The Raindance
drag-slider comparison on kingdomofkronos.com/beta is the before/after target.

## 5. Procedural skybox techniques (dig 2, same day)

Question: can the skybox be pimped procedurally instead of pulling authored
art? Answer: yes, and for a sun-moving game procedural is the better path,
not just the asset-free one. Sources: three.js examples/webgl_shaders_sky,
vault80.com/blog/procedural-sky (the key read), Nugget8/Three.js-Ocean-Scene,
shff/opengl_sky, Frostbite 2016 sky/clouds course notes, Godot Sky++ shader.

### Base layer options (cheapest first)

1. Analytic scattering (Preetham/Hosek): full gradient dome as a function of
   sun angle - blue zenith, pale horizon, warm sunset spread, sun disc+halo.
   three.js ships it as the Sky example (rayleigh/mie/turbidity uniforms,
   Mars/Titan presets). One pass, no textures, sun-position responsive.
   CAVEAT per Vault 80: raw Preetham is a good gradient but a poor game sky -
   sun disc is ~10^4x sky radiance and clips to white blob, noon blue
   oversaturates, horizon matches no fog color. Their fix is a thin grade
   wrapper: luminance knee rolloff, slight desaturation, and a horizon band
   that converges to the fog color in the lowest ~12 degrees - fog agreement
   becomes structural instead of hand-tuned.
2. Painterly-gradient school: multiplied density/luminosity/twilight
   gradients (Nugget8 ocean), or a hand-authored gradient LUT strip indexed
   by sun height (or IQ cosine palettes). Zero physics, total art control.
   Note: the PubHero Tribes frames are PUSHED pastel, more saturated than
   physics gives - pure physical accuracy is not the target.

### Clouds (the authored-skybox advantage, closable)

- FBM noise on the dome: 3-5 octave fractal noise, slow scroll. Cirrus reads
  fine at 1 layer; cumulus needs 10+ octaves to convince (shff/opengl_sky) -
  cheap trick is cirrus + gradient, skip cumulus.
- Flat cirrus layer with UV distortion + mask (Godot Sky++ pattern) - reads
  great over the scattering base, near-zero cost.
- Ray-marched volumetric cumulus (Frostbite/Nubis/Vault 80: weather map +
  shape noise + detail erosion on a curved shell) - the real thing but heavy
  per-pixel march, wrong budget for us at terrain-facing framerates.

### The killer feature: coherence by construction

Fog color, sun light color, ambient/hemisphere light can all be sampled from
the same sky function every frame. Authored skybox = static texture you
hand-match fog to. Procedural = sky/fog/sun agreement is structural, plus
altitude response (jet high, sky deepens) for free.

### Proposed Anabatic recipe

1. Start from three.js Sky scattering (or stripped Hosek port), not from zero
2. Vault 80 grade wrapper: luminance knee, desaturation control,
   horizon-converges-to-fog band, saturation push for pastel
3. One slow-scrolling FBM cirrus layer, skip volumetrics - at ski speed
   nobody studies individual clouds; they read gradient, atmosphere, sun
4. Wire fog color + sun light color to the same sun-position input
5. Art-direct 2-3 preset times of day, golden hour first (the cheat code)

## 6. Frame analysis: where Anabatic actually is (2026-12-16 dusk screenshot)

Read of the rimrock dusk respawn frame against the above doctrine:

ALREADY WORKING:
- Horizon haze agreement exists - distant dunes genuinely dissolve into the
  orange band instead of ending. The hard part is done.
- Sky gradient correct-ish: deep blue zenith, warm horizon band.
- Terrain curvature normals read - dunes have shape shading, not flat mush.

KILLING IT, in order of visual damage:
1. The sky is EMPTY - bare mathematical gradient, zero content. Every
   PubHero frame has painterly cloud cover doing 70% of the aesthetic work.
   Biggest single gap, exactly the FBM-cirrus fix.
2. The sun has no opinion - sky says dusk (orange horizon, stars out) but
   terrain is lit evenly like overcast afternoon. No directional shadows,
   no warm-facing/cool-facing slope contrast. Slopes are lit by their shape
   (curvature normals), not by a sun. The biggest dead-look contributor.
3. The sand is GLOSSY - specular sheen on dune faces reads wet vinyl, not
   sand. Material roughness too high-gloss or an env/spec term that should
   not be there. Small fix, big realism payoff.
4. Terrain value compression - near dunes, far dunes, valley floor all one
   mid-orange register. The white valley patches pop as plastic because
   nothing else shares that value range. Darker+cooler shadowed slopes give
   depth for free.
5. Stars visible while scene still bright - dusk coherence detail, cheap to
   gate by sun height.

Verdict: the framework is already past the T:V-pro look (fog agreement,
gradient). The missing layer is exactly the treatment pass: clouds, a sun
you can feel, matte terrain, deeper value range. None of it geometry or
assets. Clouds + directional-light-with-shadows is the transform pair.
