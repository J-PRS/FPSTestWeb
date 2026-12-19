# Tribes-style terrain: reference

Purpose: what Tribes terrain is for, how the original mappers built it, and
the workflow Wyrd should follow. Read this before touching `genwyrd.js`
or `wyrdcolor.py`. Colour follows shape; shape follows the route layout.

## 1. What the terrain is for

Tribes is a skiing game. Momentum is the core resource: downhill runs
convert height into speed, and speed carries you across the map. Flat
ground bleeds speed, so a flat field is un-skiable no matter how pretty.
Terrain is judged by whether a player can carry speed from one base to
the other, and whether a launch throws them somewhere useful.

Sources: Kate Pitstick, "Team Death Match Maps" (katelyn-mp.com/wp/?p=81),
"Canyon Crusade Revival" (katelyn-mp.com/wp/?p=89); Tribes Depot,
"Raindance" (wiki.tribesdepot.com/wiki/Tribes:_Ascend/Raindance).

## 2. Layout comes first

Mappers start from a route layout, not a heightfield. For FFA/TDM maps the
bases become spawn zones, and the same route logic applies:

- A warped figure-eight: two main ski routes between the bases.
- The two routes converge on a central landmark (a tower, a tree cluster,
  a temple). The landmark is how players orient themselves.
- Other maps are variations on the same shape, offset or stretched.
- Hills that run past the out-of-bounds edge are common, because they
  keep the playfield closed without a visible wall.
- Bases sit on defensible ground with sightlines, and the midfield has
  cover (rocks, buildings, dips) that blocks direct line of sight.

Source: Kate Pitstick, TDM notes (katelyn-mp.com/wp/?p=81); Tribes Papers,
"Tribes 2 Competition Mapping Thumb Guide" (tribespapers.blogspot.com).

## 3. Sculpt for speed

Most development time goes into shaping the ground so a player can ski
quickly end to end. Specific rules that come up repeatedly:

- Ridges and bowls the player can ski along and change direction on.
  Multi-ridged fractal and Voronoi/Worley noise both give this quality
  (Tribes Papers guide).
- Hierarchy: big features, then smaller, then small detail. Uniform noise
  is the failure mode; it reads as soup and gives no route.
- Launch lips that throw a player roughly 10 to 20 m, and runs that feed
  into them.
- Adjust for physics. Canyon Crusade was ported from a heightmap rip and
  reshaped so the hills suit Tribes' speed rules.

## 4. The original tooling: the Terraformer

Tribes 2 generated terrain procedurally as a stack of operations, then
corrected it by hand. Source: Tribes 2 Mod Development Handbook,
modding.tribes2wiki.com/13-terrain/, and the official Tribes 2 Map Editor
guide (pcplanet.scriptmania.com/Tribes2/t2meguide.html).

Operations used in the stack:

| Operation | Role |
| --- | --- |
| General | Base height, height range, water level (always first) |
| fBm Fractal | Bumpy hills |
| Rigid Multifractal | Ridges and sweeping valleys (the ski spines) |
| Canyon Fractal | Vertical canyon ridges |
| Sinus | Overlapping sine waves, rolling hills |
| Bitmap | Imports an existing heightmap |
| Turbulence / Smoothing | Perturbs or smooths another operation |
| Blend | Combines two operations with a scale and operator |
| Filter | Remaps through a curve |
| Thermal Erosion | Material slides past an angle of repose |
| Hydraulic Erosion | Material carried by water |

The usual order: a base fractal, shaped by a mask or blend, then erosion
as the final "weathered" pass. Erosion is what makes it look grown rather
than generated.

The Terrain Editor is the manual pass after the procedural stack. The
intended workflow is "procedural first, manual second".

Tribes 2 mappers also used the Terraform rules stored in shipped `.ter`
files: import a shipped map's rules and re-run them to see what produces
Tribes-like terrain.

## 5. Texture follows shape

Textures are placed by rule (slope, height, curvature), then touched up by
hand with the Texture Painter. Colour is a consequence of the terrain's
form. The T:V and T2 bins use baked albedo plus material layers for this.
See `_docs/2026-06-11_TERRAIN_TEXTURING.md`.

## 6. Scale

Tribes 2 terrain has a `squareSize` setting (default 8). Lower values make
the terrain smaller and the hills steeper; higher values make it wider and
smoother (Anthem's Mapping Tutorial, tribes2.weebly.com). Scale is a
design decision, not a cosmetic one.

## 7. What this means for Wyrd

The current `wyrd.bin` is uniform noise with no route, no landmark, and no
hierarchy. Colour work cannot fix that, and adding erosion on top does not
either. The correct order:

1. **Layout.** Wyrd is an FFA/TDM map, so there are no bases. Lay out an
   open skiing field instead: a loop of two or three ski routes around a
   central landmark, with spawn zones spread along the loop at similar
   travel distance from the centre. No flag or base geometry is needed.
   Record the spawn and landmark coordinates in `maps/wyrd.json` and in
   the gen file.
2. **Spines.** Shape the large ridges and valleys along those routes with a
   rigid multifractal, masked so the routes are the low, fast lines.
3. **Rolling detail.** Add sinus or fBm, blended by a mask so some ground
   is quiet and some is rough.
4. **Erosion.** Thermal then hydraulic, as the final shape pass.
5. **Check.** Skiability (`_tools/mapbake/skisoak.py`), slope bands
   (`terrainstats.js`), and sink traps (`sinkfill.js`).
6. **Colour.** Bake albedo from the finished shape using the slope,
   curvature, and flow masks in `wyrdcolor.py`.

Every step is procedural and periodic, per `concepts/terrain-gen.md`, so
the wrap seam holds. Route coordinates are the one place a finite-tile
coordinate enters the bake. Keep them in the gen file and check the seam
after each step.

## 8. Open questions

- Loop layout for Wyrd: figure-eight, single ring, or open field with a
  landmark? Pick the one that gives the most distinct routes between spawns.
- Spawn placement: elevated knolls for sightlines, or low ground for
  surprise?
- How much out-of-bounds hill is acceptable for the closed-field look?
