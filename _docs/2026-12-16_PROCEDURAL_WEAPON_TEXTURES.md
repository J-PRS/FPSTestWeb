# Procedural Diffuse Texturing for Medieval Melee Weapons

Research notes for texturing the `assets/*.blend` melee weapons (mace_1 first).
Diffuse-only target (albedo baked for the Three.js pipeline); roughness/metalness
are out of scope for now but the same masks drive them later.

Sources:
- Olde Tinkerer Studio, "Procedural edge wear, Blender 4.2" (oldetinkererstudio.com)
- StraySpark Studio, "Believable Edge Wear to Game Assets in Blender"
- Olde Tinkerer Studio, "Procedural Metal Material, Blender 4.1"
- 80.lv: "Stylized PBR Weapons workflow", "Warhammer weapon hand-painted PBR",
  "Wayfinder-inspired sword"
- Sketchfab blog: Marie Lazar, "Viking Shield: stylized textures using baked maps"
- Blender manual: Cycles render baking
- Alan Edwardes, "Baking Ambient Occlusion using Blender"

## The core insight: wear follows curvature

Two surface features predict almost all weathering:

```
Convex edges (high curvature / "pointiness")  -> paint chips, bright worn metal
Concave recesses (cavity / occlusion)         -> dirt, grime, darkening settles
```

If you can read curvature + occlusion as masks, wear placement is procedural
and updates for free when the mesh changes. Every serious workflow
(Substance, hand-painted, pure procedural) is some variation of:
**base fill -> edge wear -> cavity dirt/AO -> color variation -> gradients**.

## The five layers, in order

Consensus order from the 80.lv stylized-weapons writeups:
`Fill > Edges > Cavities/AO > Variation > Lighting/Gradients` (+ roughness later).

1. **Base fill** - flat albedo per material zone (steel head, wood shaft,
   leather wrap). For a mace the canonical zones: steel/iron head, hardwood
   shaft, leather-wrapped grip, sometimes brass/steel collar rings + pommel.
2. **Edge wear** - bright metal exposed on convex edges. Two mask sources:
   - Geometry node `Pointiness` output (Cycles only) through a tightened
     ColorRamp - crush the ramp until only sharp edges read white.
   - AO node with `inside` ENABLED - detects convex shapes; a second AO node
     with `inside` off gives the concave/cavity mask. Combine them with a
     Mix Color node (blend mode Value) for a full curvature read. Works in
     Eevee too, bakes fine in Cycles.
   Then MULTIPLY the edge mask by a Noise texture - pure curvature wear is
   too even, real chipping is patchy. The noise is what sells it.
3. **Cavity dirt / AO bake** - invert the curvature read (or bake real AO in
   Cycles) and mix a darker, desaturated brown-grey into recesses. AO baked
   into the diffuse is standard practice in stylized pipelines: Lazar's
   Viking shield workflow is literally grayscale fills + AO layer on
   multiply + cavity on overlay at ~30% before any color goes on.
   Baking rules: needs non-overlapping UVs (or a second UV map), Cycles
   engine, floating unconnected Image Texture node as the bake target.
4. **Color variation** - large-scale Noise (or two noise octaves combined
   with Mix Color set to Overlay) modulating the base hue slightly. Forged
   metal gets darker blotches (BlenderArtists claymore thread uses
   Musgrave/unnormalized noise for surface variation), wood gets grain
   (Wave texture, bands + distortion ~high, detail high), leather gets
   patchy darkening. Keep it subtle: value shifts of +/-10-15%, not hue flips.
5. **Gradients / lighting bake** - top-to-bottom or tip-to-pommel gradient
   to lead the eye; stylized PBR guides stress this hard for readability.
   Since we're diffuse-only, a slight vertical value gradient baked in
   replaces what specular lighting would do for free in PBR.

## Metal specifics (procedural steel)

- Base color dark gray (#5C5C5C area for iron, lighter for polished steel).
- Unnormalized Noise -> ColorRamp -> subtle albedo mottling; same ramp can
  later drive Roughness.
- Scratches: Wave texture at low scale, high distortion (~70+), detail maxed
  (16), detail roughness ~0.75 - reads as forged/scratched grain.
- Battle-worn maces in reference (fab.com flanged mace, museum refs) read as
  DARK iron, not bright steel: darkened forge finish, micro-scratching,
  light oxidation in recesses. Bright metal only on the flange edges where
  impacts polish/chip them. This is great news for diffuse-only: dark iron
  + bright edge wear + brown cavity dirt is a strong readable look.

## Color palette (medieval mace, from reference)

- Head steel: dark iron blue-grey #3A3F44 to mid grey #5C5C5C, edge-wear
  highlights #9AA0A6 - #C8CCD2
- Brass/bronze accents (collar, pommel, rivets): #6E5626 - #A8823C,
  worn edges #D4B26A
- Hardwood shaft: #4A3220 - #6B4A2E with darker grain #2E2015
- Leather grip wrap: #3D2B1F - #5A4230, desaturated, low contrast
- Dirt/cavity tint: warm dark brown-black #1A120C multiplied in, never pure black

## Diffuse-only gotchas (relevant to our Three.js pipeline)

- No metalness means metals must sell themselves through albedo contrast:
  higher value range on metal zones, strong edge highlights, darker cavity.
  Specular-style bright edging is a cheat that works well in albedo.
- Bake AO INTO the diffuse (multiply, ~60-100% strength in crevices) since
  the client may not run SSAO on small held items.
- Keep gradients aligned to the object, not the world, so the weapon reads
  correctly at any orientation in-game.
- Bake target: 1024 or 2048 PNG, non-overlapping UVs, Cycles bake type
  "Diffuse" with direct/indirect lighting UNCHECKED (color pass only),
  so lighting doesn't get double-counted by the game lighting.

## Plan for mace_1

1. Inspect the mesh: parts, materials, UV state.
2. Build procedural node groups per material zone (head metal, shaft wood,
   grip leather/whatever exists in the file) using the five-layer stack.
3. Variants: (a) battle-worn dark iron + brass accents, (b) brighter polished
   steel, (c) heavy wear / ancient, maybe (d) blued steel or painted.
4. Render turntable-ish screenshots in Blender for review.
5. Bake to diffuse PNGs later once a variant is picked.

## Update: what actually worked for edge wear (mace_1, full-metal rebuild)

Tried in order, verdicts:

1. **Pointiness** - useless here. Each flange/spike is a separate convex part,
   so every vertex is "pointy" and wear covers whole faces -> stone look.
   Pointiness is also per-vertex interpolated: chunky on low-poly.
2. **Inverted AO node** (inside=True) - the Substance-style curvature fake.
   IMPORTANT: raw output is ~1.0 on all open flats and DIPS at sharp edges,
   so the ramp must be inverted (white at low input, black at high). Produces
   genuinely crisp thin lines but they land mostly on concave-adjacent edges
   and are fragile to distance tuning. Good as a supplement, not the hero.
3. **UV-space sharp-edge rasterizer (winner)** - iterate mesh edges in Python,
   compute dihedral angle, and for edges sharper than ~20deg draw the edge's
   UV segments into a float buffer with numpy, 3x3 max-dilate once for line
   width, modulate with coarse value noise, composite onto the baked diffuse
   in linear space. Exact, crisp, resolution-independent, parametric.
   This is how Substance curvature masks behave and it "instantly elevates".
   Script: `_scratch/mace1_texgen/mace1_texvariants2.py` (`edge_wear_pass`).
   Note: faceted low-poly core balls legitimately catch wear on facet edges -
   that is correct behavior, reads as forged-facet wear, don't fight it.

Full-metal build notes: all-metal medieval maces read as ONE material family -
same steel recipe everywhere, zoned by tone: darker shaft (x0.85 tint), brass
or steel pommel, head slightly bluer. Shaft grip pattern: fine high-frequency
ring grooves (Wave bands Z scale ~110) + subtle vertical brushing; low-freq
crosshatch reads as plaid flannel, never do that. Pattern must cover the whole
shaft, not just a grip zone.

## Final: organic two-stage edge wear (what made it not suck)

Iteration 3 of `edge_wear_pass` - the techniques that mattered, per
Substance/hand-painting research:

1. LIGHTER than the base metal, always - wear is polished bare metal catching
   light. edge rgb ~(0.78,0.81,0.86) for dark iron, up to 0.9 for polished.
2. ORGANIC = intensity AND width vary along the edge. Implementation: walk
   each sharp edge in small steps, sample two octaves of perlin noise in
   OBJECT space (mathutils.noise) at the edge position, skip points below a
   noise threshold (gaps, max ~60% coverage), jitter the line perpendicular
   by noise-driven amount (width wobble).
3. TWO-STAGE highlighting (miniature painting trick): wide soft dim halo
   (3x3 splat falloff, dilated 2x, edge*0.55) + thin bright core line on top
   (dilated 1x, full edge color). The halo is what makes it read as worn
   metal rather than a neon outline.
4. WIDTH matters more than expected: at 1024px bake, flange islands are
   ~200px wide, so 1px lines are subpixel garbage on screen. Core needs
   3px+, halo 5-7px. When in doubt dilate.

## Round 3: value structure first (the Roark/Weston Reid workflow)

Sources: Adam Roark "Creating a 3D Hand-Painted Weapon" (aroark.com/store, paywalled but table of contents is informative), Weston Reid Coloso course, polycount canon.

- **Grayscale first, color second.** Build the entire shading in pure value, then colorize through per-material gradient maps (Photoshop gradient map adjustment layers). Procedurally this is: compose one scalar shading signal S, then map it through per-zone color stop lists. One signal, many materials.
- **Banded painterly key light**: dot(normal, lightdir) quantized into hard value steps baked into the diffuse. Creates the forged-faceted 3D read in diffuse-only textures. Range is huge in refs: near-black shadows to near-white highlights.
- **Posterized medium-scale noise** for brushstroke dabs (3 flat levels), fine tooth noise on top. Fine noise reads as grain; chunky posterized noise reads as painting.
- Metal diffuse is almost black in shadow. Mid-gray-everything is what makes procedural metal look like plastic.

## Round 4: edge wear anti-cartoon techniques (chips not lines)

Sources: Adobe Substance Designer docs for the Edge Wear / Metal Edge Wear nodes (parameter semantics), 80.lv DBAL-B2 and Flare Pistol breakdowns, Marmoset hard-surface baking article, Abbas Kiyani gun texturing video, Javier Perez aging-surfaces talk.

- **Metal Edge Wear node semantics**: wear is curvature-driven BUT blended with grunge BETWEEN edges, masked OUT of AO-dark areas, with smoothness-controlled falloff. Wear is a broken zone, not a stroke.
- **Hard gaps**: below a noise threshold the edge is untouched bare metal. Coverage ~45-50%, not 100%. Continuous lines = stencil look.
- **Chip events**: mix big slices/torn chunks with light dulling (ZBrush artists blunt edges varying from big cuts to dulling; restraint: too many large cuts reads stylized).
- **Scratches on flats**: hand-painted incisions with dark+light sides, placed logically (near screws, handles, impact zones). On procedural: random-walk dashed lines, coverage-masked, tapered ends, mostly dark incisions + some bright fresh metal.
- **Directional warps on noise** break stock-procedural monotony.
- Bernert workflow order: Fill > Edges > Cavities/AO > Variation > Lighting/Gradients > Roughness. "Don't use a simple curvature map; use detailed masks, multiple layers, break up edges."
- Noise amount is easy to overdo: user feedback was that 340 scratches + strong chips read as speckle-noise, not wear. Halved count and intensity. Hand-painted = mostly clean surfaces with deliberate sparse wear.

## Round 5: why it was ugly - hue shifts, light-aware wear, bounce light

Sources: polycount hand-painted threads (116811, 127955, 141125), terezarozumkova project diary, "How to Hand Paint Metal" video, androidarts.

- **Monochromatic value shading is the #1 ugly-maker.** "Moving up and down in values of black and white but not playing with hue shifts ends up looking monochromatic. Don't be afraid to add hints of other colors outside your main color family - any color works if it's the same value." Hue must shift across the value range: shadows saturated purple-blue, mids steel, highlights warm-desaturated.
- **"Avoid highlighting every edge evenly. Reduce the highlight where it meets shadow, make it stronger where it meets highlights."** Edge wear intensity must be modulated by the local lighting factor - this alone removes half the flatness.
- **No black shadows** - they should be colored (purple/blue). Check by zooming out.
- **Bounce light**: warm ground bounce on down-facing surfaces, cool sky tint on up-facing, both gated to shadow areas. This is the Warcraft-style color richness.
- **Less detail in shadow** - scratches and noise fade out there; shadows are blended and simple.
- Highlight saturation curve: shadowed areas get saturated highlights close to surface color; as highlight intensity rises it desaturates toward white. Small sharp highlights = shiny metal, big soft highlights = dull metal.
- Hand-painted metals pick ONE light direction and commit (3/4 view or top-down); every detail (bolts, trims) must obey it consistently, including inner/outer edges of rims getting opposite treatment.
- **Too cartoony correction**: hard light/shadow juxtaposition + saturated hue jumps + bright uniform edge lines read cartoon. Fix: compress lighting range (band floor 0.55+), 90% continuous gradients, desaturated shadow stops, edge wear color closer to base metal, bounce light subtle.

## Architecture verdict (after all rounds)

Mesh-map baking + texture-space compositing is the right pipeline: bake position/normals(smooth-shaded!)/AO/inverted-AO/noise once via Blender emission baking, then all art decisions in numpy over texture space. Iteration is seconds. Key gotchas:
- Bake with polygons set to smooth shading or the normal map is per-face flat garbage.
- Author gradient-map palettes in sRGB, convert to linear for compositing - linear-authored palettes render way too bright.
- Preview renders must use emission shaders, not lit materials, or scene lighting double-shades the baked lighting and muddies all judgment.
- Measure mesh geometry (radial profile along axis) to place zone masks; eyeballing z-thresholds misplaces the grip/pommel boundaries.

## Round 6: the tooling pivot (Blender nodes + Material Maker)

Hard-won architecture verdicts:
- **numpy texture-space compositing is a trap** for anything past arithmetic: no proper noise, blur, warp primitives. Every artifact class (seam bleeding, banding, harsh dilation halos) came from hand-rolled primitives.
- **Bake real GI lighting** (Cycles COMBINED bake of a white clay + studio rig) instead of synthesizing light from normal maps. The light bake IS the grayscale painting that hand painters produce; gradient-map it and most of the work is done. Bake with soft large area lights or flange shadows read as harsh artifacts.
- **Blender 5.x gotchas**: ShaderNodeCombineRGB is gone (use CombineColor), engine enum is 'BLENDER_EEVEE' not 'BLENDER_EEVEE_NEXT'.
- Blender-node pipeline (build_nodes.py) works and produces clean output: mesh maps as image inputs + noise/colorramp/mix nodes + EMIT bake. Versions self-archive with timestamps.

## LLM-driveable procedural texture tools (2026-12 survey)

- **matforge-mcp** (Poogni/matforge-mcp): MCP server driving Material Maker's real engine headless. 400+ nodes, GPU renders any node to PNG, exports Godot/Unity/Unreal/Blender/GLTF profiles. Needs Godot 4.7.x console exe + Material Maker source checkout. Installed at: C:\mm\Godot*, repo clone in _scratch/matforge-mcp, MM checkout at _scratch/matforge-mcp/mmmaterial-maker (path warning tolerated). Client: mfclient.py persistent-session wrapper (one-shot-per-call loses graphs - graphs live in the engine session).
- NodeMangler (rust, CLI+GUI, JSON graphs, LLM-oriented) - untested.
- scenic-bpy, materialcraft, ShaderAgent (cloned to _scratch/shaderagent_ref) - all Blender-primitive-bound.
- Material Creator (commercial) runs .sbsar files - backdoor to Substance preset ecosystem.
- Key MM node facts: image node param `image` = absolute path (forward slashes); colorize gradient format {type:Gradient, interpolation:1, points:[{pos,r,g,b,a}]}; blend2 inputs rgba/rgba/mask(f); perlin noise has NO custom uv input - texture-space only, so UV seams break noise continuity -> use Blender-baked object-space noise maps instead; Material node input 0 = albedo, size param is power of 2 (10=1024); connections list uses from/from_port/to/to_port; set_graph_json takes the whole .ptex JSON in one shot (param name `data`); render_node writes PNG to `path`.

## Pipeline status (end of round 6)

Mesh maps baked and stable in assets/mace1_shots/maps/: map_pos (object coords, doubles as seamless noise vector source), map_normal, map_ao, map_edgeao, map_noise, map_noise2, map_light (GI), map_edgecore, map_edgehalo (geometric sharp-edge rasterizations), map_zones (R=head G=grip B=pommel).
Blender-nodes pipeline: WORKING, decent output (_scratch/mace1_texgen/build_nodes.py).
MM pipeline: mechanics proven (image->colorize->blend->render), art iteration not yet done. Graph builder: _scratch/matforge-mcp/run_mace.py.

## Round 7: the normal-channel lighting breakthrough

Sources: Marie Lazar viking-shield workflow (sketchfab blog), Matheus Elias hand-painted revolver (80.lv), WoW diorama article (80.lv).

KEY INSIGHT: pros do NOT use GI/light bakes for painterly directional light. They use the world-space NORMAL MAP channels directly as lighting - the green channel IS a top light. Per-texel lambert has NO cast shadows by construction, which permanently kills the spike-shadow-banding problem while keeping full directional drama. GI bakes are the wrong tool: physically correct shadowing is precisely what hand-painted looks do not want.

Marie Lazar layer stack (grayscale first, then colorize):
1. base grayscale per material
2. AO multiply
3. bent-normal green+blue channels as soft light 20-40% (directional top/front light)
4. cavity overlay ~30%
5. matcap bake overlay 50% on metal (fake reflections)
6. hand-painted vivid-light tweaks + focal hotspot
7. gradient maps per material - cooler in darks, warmer in lights
8. grime overlay, hue variation, hand edge highlights LAST

Procedural adaptation in prep_shading.py: wrapped lambert dot(N,L) + position sweep along L (gradient across planar faces) + top-down readability gradient + blinn spec accents + AO punch, then percentile remap. Result: v10, biggest single quality jump of the project.

Other notes: Matheus Elias configures generators to rely only on curvature+AO with darker colors for flexibility; highlights never straight continuous lines; check macro readability zoomed out; render with base color as emissive and no scene light (what we already do).

## Round 8: brushwork, scratches, damage placement + the MM parameter traps

CRITICAL MM BUG: blend2 node params are amount1/blend_type1 (per-layer suffix), NOT amount/blend_type - unknown params are silently dropped, everything ran at defaults. Enum blend types: 0=normal 2=multiply 4=overlay. Inputs: b=background, l#=layer, a#=opacity mask. The .mmg node sources in the MM checkout are ground truth - read them before guessing params.

MM color management: graph computes in linear, PNG output is sRGB-encoded. Palettes must be authored linearized pow(x,2.2) or everything lifts brightward. Image inputs tile seamlessly - no black background concept.

Palette interpolation trap: blue shadow -> warm highlight path crosses GREEN in the middle if the warm end is too yellow. Route through neutral or slightly purple instead.

Scratches (creativebloq + warzone MPX articles): bright lines visible ONLY where lit (they reflect light) - imperceptible in shadow, so gate by lambert. Placement must make sense - contact areas, not uniform noise. NMM principle (Richard Gray): cutting edge brighter than the broad flat beside it - the bright/dark juxtaposition IS the metallic read.

Posterization (11-11 Memories rendering art): blur slightly + cut into few flat bands + keep some smooth gradient = hand-made feel without cel-cartoon. Implemented: 9 bands, 55% quantized + 45% smooth.

Result: v22 - forged blue-steel, brushstep surfaces, organic broken wear, warm cream highlights, no green contamination.

## Round 9: NMM reflection-model theory

Sources: brushandaxe NMM basics, warhammer-empire NMM-pire, hobbysupermarket NMM guide.

Core insight: metal does not render light, it renders the ENVIRONMENT. The mirror-logic of metal shading:
- up-facing surfaces reflect bright sky, down-facing reflect dark ground
- the transition at the horizon (normal perpendicular to up) is HARD, not gradual - this horizon flip is the metal read
- curved surfaces catch light more than once: main reflection near light + secondary bounce on opposite edge (ground bounce)
- highlight shape follows geometry class: sphere = round concentrated highlight, cylinder = dragged-out band along the axis
- contrast runs near-black to pure white within millimeters - short ramps kill the metal look
- hue climbs with value: steel is blue-grey in shadow, near-white at glint; gold is brown in shadow, ochre mid, cream at glint
- SKS hard-surface article: break edge regularity by multiplying curvature masks with grunge textures (BnW Spots), never raw straight edges

Implemented in v23: sky/ground reflection sigmoid (steepness 9 = hard horizon) composited over lambert, secondary bounce rim on down-facing surfaces.

## Round 10: AI texturing tool landscape (2026-12 survey)

Cloud mesh-aware retexturing:
- Meshy N1 (Nov 2026): native 3D texture generation (not multi-view projection) - kills double-edge seam artifacts, 14s per texture, full PBR to 8K, REST API = agent-scriptable. ~$20/mo, free tier 100 credits. Best quality/effort ratio in existence.
- Tripo/Rodin: similar API pipelines, weaker benchmark quality.
- Scenario: custom-trained style models - train once on reference art direction, all weapons come out consistent. Arguably the right answer for game-wide weapon-family consistency.
Local/free:
- Stable Projectorz v2.4.5 (Igor Aherne): GUI + official agent bridge (loopback JSON socket 127.0.0.1:8765) + spz-mcp reflective MCP server. Textures existing UV'd meshes via multi-view depth-controlnet img2img. Free, runs on RTX 3070 Ti.
- Spellcast3D: his newer batch pipeline (image->3D->retopo->texture, 514 stars, localhost:7770 web app) - for generating NEW assets, not texturing existing meshes. His SIGGRAPH 2026 poster covers the SPZ multiview pipeline.
- ArmorLab: free local node-based PBR materials.
- Academic: TEXTure, Text2Tex, TextureDreamer (extracts BRDF from 3-5 photos) - scriptable but research-grade ergonomics.

Verdict so far: procedural pipeline remains deterministic/free/instant; Meshy API is the pragmatic quality ceiling if cloud acceptable; hybrid pattern = diffusion base + our zone/wear/AO finishing for family consistency.

## Round 11: replication to the full weapon set (mace_2, mace_3, hammer_1)

The pipeline was generalized from mace_1-only to any weapon. New chain per weapon
(all in `_scratch/mace1_texgen/` unless noted):

1. `bake_weapon.py` - blender batch: joins ALL mesh pieces through the **evaluated
   depsgraph data API** (not operators - see traps below), `remove_doubles` to
   collapse overlapping duplicates, smart-UV-project for guaranteed non-overlapping
   islands, bakes pos/normal/AO/edgeAO/noise/noise2 at 1024, splats geometric
   sharp-edge masks (core+halo) into UV space as .npy, saves `prepped.blend`.
   ~4-8 min per weapon, parallelizable across blender instances.
2. `weapon_finish.py` - offline numpy: painterly shading map (normal-channel
   lighting, no GI), zone masks derived from the position map z-channel (no zone
   bake needed), wearmask, padding. Seconds.
3. `_scratch/matforge-mcp/run_weapon.py` - MM graph render (same steel/shaft/brass
   palette graph as mace_1). Seconds.
4. `_scratch/lineup_textured.py` - one-shot comparison render, all four weapons,
   emission/unlit, smooth-shaded, height-normalized.

### Blender traps discovered (cost hours, write once)

- **Operator joins lie**: `bpy.ops.object.convert`+`join` silently captured only
  fragments of multi-piece files (mace_2 joined to 24 verts) because operator
  visibility depends on view-layer/selection context in construction-scene files.
  Data-API join through `obj.evaluated_get(dg).to_mesh()` captures exactly what
  renders. Always.
- **Blender's bundled Python has no PIL** - the process dies with ModuleNotFoundError
  mid-script with no other symptom. Edge masks go out as `.npy`, converted to PNG by
  the offline step.
- **Blend files are construction scenes**: dozens/hundreds of overlapping pieces with
  live modifier stacks. bbox math on raw meshes is meaningless; measure only after
  evaluated join.
- **smart_project does not create a UV layer** if none exists post-join in some paths -
  create `uv_layers.new()` explicitly first.

### v26 batch results + research applied (round 12 findings)

Research findings implemented:

- **"Muddy = colors too close together"** (painter consensus): intra-flat value
  breakup added - broad low-frequency blotch +-7% independent of lighting.
- **Detail dies in shadow**: grain and edge wear now fade in unlit regions
  (lambert-gated), matching what painters do deliberately.
- **Density-adaptive wear**: local edge-density measured by box-blurring the edge
  mask; where edges pack tight (mace_3's stud field) wear lines fade out instead of
  merging into noise. Worked - studs read individually in v26+.
- **Harder metal shadow transitions**: lambert exponent 1.8 -> 2.6 (metal has abrupt
  light/shadow boundaries, not gradual ones).
- **Never pure-black shadows** + byte-median measurement: final textures measured at
  byte median 0.06-0.09 (near black) despite shading-map medians of 0.5 - the palette
  transfer skews dark. v27 raised percentile targets (p5 0.12->0.17, p50 0.55->0.63).

### Open problem: baked-light direction vs presentation rotation

The hammer reads dark in the lineup because presenting its head face-on requires
rotating it 90 degrees about z, which turns the baked-light-facing sides away from
camera. The diffuse texture's lighting is fixed in object space; any display-time
rotation fights it. For in-game use this means: **the viewmodel orientation must be
decided before baking**, and the bake light direction chosen to flatter that exact
orientation. This is the strongest argument for the first-person-fixed-orientation
approach from round 8.

### Current per-weapon state (v27)

- mace_1: reference implementation, good.
- mace_2: best of the batch - ball highlight, collar detail, brass grip rings all read.
- mace_3: studs read individually; mid-density noise reduced. Acceptable.
- hammer_1: readable but darkest of the set; big flat faceted head mostly faces away
  from baked light in any single presentation. Needs either per-weapon light-direction
  tuning or acceptance that hand-painted assets have a "good side".

Files: textures `assets/mace1_shots/versions/mm_<weapon>_v27_wear.png`, comparison
`lineup_textured_v27.png`, per-weapon maps + prepped meshes in
`assets/mace1_shots/maps_<weapon>/`.
