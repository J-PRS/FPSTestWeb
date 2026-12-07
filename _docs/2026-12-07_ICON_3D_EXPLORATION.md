# 2026-12-07 - Icon 3D exploration: Blender MCP pipeline, verdict, and what was learned

Status: EXPLORATION PARKED - the 2D `icon_star.png` remains the shipping
favicon. The 3D pipeline is built, working, and preserved for a future round.

## Summary

Spent a session attempting to recreate/beat the juiced 2D favicon
(`client/assets/icons/icon_star.png`) as a true 3D Cycles render driven
entirely through Blender MCP. Reached a genuinely dimensional artifact
render (v21) that still does not beat the original at the job that matters:
crisp graphic legibility at 16-64px. Parked with the full pipeline intact.

## Artifacts (all in client/assets/icons/)

- `icon_master.blend` - the complete 3D scene: lathed bezel ring with
  weathered chipped-paint-over-metal material, grime disc, capsule/chamfer
  X-bar + heraldic star glyph (exact geometry from icon_juice.py constants:
  X_LEN 290, X_T 58, STAR_OUT 170, STAR_IN 40), nested emissive core,
  procedural studio world, compositor glare chain, Cycles + OptiX.
  Reopenable and re-renderable as-is.
- `icon3d_render.png` - final v21 render, 512px.
- `icon_diff.py` - pixel-diff harness: `python icon_diff.py [render] [ref]`
  writes `icon_diff_report.png` (ref | render | amplified heatmap strip) and
  prints MAE overall + per-region (outer-field / ring-band / disc /
  glyph-core). Run with uv: `uv run --no-project --with pillow --with numpy
  python icon_diff.py`. Reference composes transparent over teal.

## Blender MCP setup (both servers now coexist)

- Community `mcp-for-blender` (addon v1.8) on port 9876 - the build tool:
  execute_blender_code + viewport screenshots. Devin MCP entry `blender`.
- Official Blender Lab server v1.0.3 (projects.blender.org/lab/blender_mcp)
  - addon `bl_ext.user_default.mcp` installed in Blender 5.2, port 9877
  (changed in addon prefs because both default to 9876; prefs saved).
  Server clone at `C:\Users\JPrice\blender_mcp`, Devin MCP entry
  `blender-lab` in `%APPDATA%/devin/mcp_config.json` launched via
  `uv --directory ... run blender-mcp` with env BLENDER_MCP_PORT=9877.
  Ships the full Blender API + manual as MCP resources. NOTE: the
  blender-lab entry was added mid-session so it only loads in NEW sessions.
- RTX 3070 Ti detected for Cycles via OptiX; 512px 128-192spp renders take
  seconds. GPU beats expectation.

## Hard-won technical findings (the actual value of the session)

1. **Never `bpy.ops.wm.read_factory_settings` through MCP** - it unloads
   the addon and the socket bridge dies permanently (both ports, no
   recovery). Had to kill and relaunch Blender. Delete objects instead.
2. **The inverted-normals saboteur**: a hand-lathed profile wound the wrong
   way gives every front face normal pointing AWAY from camera. Cycles still
   renders the surface (backface visible) but it is shaded as if facing
   backwards - no amount of light or paint brightness helps. Cost ~5
   iterations of chasing "too dark" before a 2-line normal audit
   (`pp.normal.z` sign count) exposed it. DIAGNOSE GEOMETRY BEFORE
   MATERIALS.
3. **Metallic materials mirror the world; a flat void world = flat metal.**
   The single biggest lever for the metal look was a procedural studio
   environment in the World shader (dark sky + bright softbox strip), not
   any material knob. (Confirmed by the literature: studio HDRI is the
   standard answer.)
4. **Dielectric specular is white at grazing angles regardless of paint
   color** - a flat facet sitting at grazing angle (hexagonal torus outer
   chamfer) produces a wide silver fresnel band that no paint color can fix.
   `Specular IOR Level` and coat weight barely dent it because the ambient
   environment feeds it diffusely too. Fix is geometric: bezel profile with
   a flat FRONTAL face (facing camera+key) instead of a round torus where
   every surface curves away.
5. **Enamel paint is dielectric, not metal** - metallic 0.9 on "painted"
   surfaces is why everything kept reading chrome.
6. **Emission in Eevee does not light other objects.** The original
   "lit-from-within" inner-ring gleam of the 2D icon only becomes REAL light
   transport in Cycles - and indeed the best moment of the render is the
   cyan GI pool the emissive core spills onto the inner bezel lip. This is
   the one thing 3D does that 2D fakery genuinely cannot.
7. **Blender 5.x API drift bites**: compositor moved to
   `scene.compositing_node_group` (no more scene.node_tree); Glare node has
   no properties, everything is input sockets (Type/Quality/Threshold are
   menu+value inputs); `extensions.package_install` lost its `filepath`
   kwarg - `package_install_files(filepath=..., repo='user_default')` works.
   `describe_node_type` before touching any node is the correct workflow.
8. **Bloom discipline**: compositor FOG_GLOW threshold is the difference
   between "hot core with tight halo" and "structureless white blob". The
   nested-core silhouette (0.4 scale composite shape) only reads when the
   threshold sits above the body emission but below the core.

## Why the OG still wins (honest verdict)

- The 2D icon is GRAPHIC: flat saturated color fields, silhouette-first,
  every pixel serving legibility at 16px. It cheats freely (cyan-tinted
  highlights, impossible uniform blue) and cheating is what icons need.
- The 3D render is PHOTOGRAPHIC: physically truthful light means dark
  midtones, white speculars, grazing fresnel - a fight against the very
  thing that makes it real. At favicon sizes the physical detail collapses
  to noise while the graphic shapes survive.
- The AI-generated weathered reference (user's image_cfc29770.jpg) shows
  the 3D direction COULD work as a large-format brand artifact (loading
  screen, store art, Discord avatar) - but that is a different deliverable
  than a favicon.

## If round 2 happens

- The .blend is one material-mood pass from the reference look: chip
  threshold/weights are the dials, blade-style star with metallic edge
  frames, disc register lift to mid-gray grime.
- Render the master at 1024 and re-run icon_diff.py for a number.
- Consider keeping the OG glyph composited OVER a 3D-rendered ring+disc:
  hybrid where the graphic star stays vector-crisp but the bezel is real.
- blender-lab server evaluation never happened (installed but unused) -
  worth a look next session for its API-docs-as-resources workflow.

Provenance: all findings above produced through the live MCP session
2026-12-07, renders in client/assets/icons/icon3d_render.png v1-v21,
diff numbers from icon_diff.py runs quoted in-session (MAE 32.4 -> 27.8).
