# First-Person Hands / Viewmodel Arms - Reference Doc

> Status: RESEARCH + PROPOSAL, no code yet.
> Question it answers: what does it take for the local player's hands to be
> visible in first person, and what is the cheapest path that does not look
> like Rayman?

## TL;DR

- Floating gloves alone = Rayman. Minimum viable "hands" is **forearm +
  hand**, parented to the weapon grip. The forearm does ~90% of the work.
- **No skeletal skinning required** for the recommended path. A rigid
  two-segment armored arm (forearm mesh + gauntlet hand, wrist hinge) reads
  correctly at viewmodel scale and fits Anabatic's hard-surface art direction
  better than realistic skin would.
- Spike target: **dagger melee swing** - highest payoff (bare weapon looks
  like it levitates), lowest risk, reuses the existing swing envelope
  (`HAMMER_*` / flavor rows in `shared/meleeFlavors.ts`).
- Estimated effort: spike ~1 day of mount-pose tuning; per-weapon grip
  offsets are cheap individually, annoying in aggregate. True IK two-hand
  rigs, finger articulation, and reload hand-off animations stay deferred.

## The problem

Today the viewmodel renders procedural weapons (`weaponsGeo*` family) with
no hands. Guns read acceptably because a floating gun is a genre convention
everyone tolerates; melee reads badly because a floating mace/dagger during
a swing looks like the prop is levitating - there is no grip contact, no
follow-through mass, nothing for the eye to anchor "this is being wielded."
The off-hand `fistGroup` (box-built glove in `weaponsGeo.ts`) is the only
hand-like thing in the game and it is melee-swing decor, not a held weapon.

## What the research says

Sourced 2026-12-19 from public writeups of shipped FPS viewmodel systems:

1. **The dominant technique is not arms - it is hands-on-grip-socket.**
   Hands (or gloves) are modeled in a neutral gripping pose and parented to
   each weapon's grip point, inheriting recoil, bob, sway, and reload tilts
   with zero drift. Reference: "Eliminating the Floating Gun" writeup
   (dev.to arena FPS) mounts sculpted hands inside each weapon's normalized
   pivot group; the weapon carries the hands.
   https://dev.to/chaodong_wen_43e1a29635c8/how-i-built-an-83-mb-60-fps-3d-arena-fps-in-threejs-without-looking-like-a-toy-demo-2od1

2. **True arms are a second tier, and they are a rig problem.** Skinned
   shoulder/elbow/wrist rigs with IK reaching to weapon grip sockets
   ("grip_r"/"grip_l") is how Parallax Engine, Unreal mannequin setups, and
   CRYENGINE procedural weapon animation all do it. This buys organic skin
   deformation and per-frame hand-to-weapon contact solving. Cost: rigging,
   skin weights, per-weapon hold poses, animation clips for draw/holster/
   reload/inspect/throw.
   https://parallaxpro.ai/docs/engine/reference/parallax.viewmodel/
   https://www.cryengine.com/docs/static/engines/cryengine-3/categories/1114113/pages/1605638
   https://www.devunallocated.com/projects/project-killhouse/first-person-character-setup

3. **Procedural beats baked for responsiveness.** The state of the art for
   feel is procedural layering on top of a small set of baked base poses:
   hip pose eased to aim pose, sprint pose, figure-eight bob, smoothed-noise
   sway, spring-damper recoil, landing dip, and named keyframed moves
   (draw/holster/reload/inspect/throw/swing). Anabatic's `HAMMER_*`
   envelope system is already this shape - the swing IS a named keyframed
   move. Hands parented inside the envelope inherit all of it free.
   https://www.devunallocated.com/projects/project-killhouse/procedural-weapon-animations

4. **The viewmodel render pass matters more than the hands themselves.**
   Standard recipe: dedicated mini-scene or overlay pass, narrower FOV
   (55-70 deg vs world ~75-90), `renderer.clearDepth()` so the weapon never
   clips walls, dedicated key/fill/rim lighting (the viewmodel scene does
   not inherit world lighting), and muzzle world-position projection so
   tracers align with the barrel. If Anabatic does not already isolate the
   viewmodel pass, that is a prerequisite worth doing BEFORE hands, because
   hands make clipping artifacts (forearm through a wall) much more visible.
   Sources: Claude-of-Duty render architecture writeup, Fallout Ember
   deepwiki, same dev.to article above.
   https://deepwiki.com/mshumer/Claude-of-Duty/3.1-render-system-architecture
   https://deepwiki.com/chrisfirsttt/fallout-ember/5.3-weapons-system

5. **Failure modes are documented.** The opengame-weapons skill notes the
   recurring sins: showing a cheap/empty hand while the real model loads,
   judging motion from stills instead of at speed in the player's own
   picture, fixing one gun when sixty share the defect. Translated: if we
   build hands, build the mount convention ONCE (grip socket convention)
   and every weapon inherits it; verify in-motion, not in screenshots.
   https://www.skills.sh/opengamehq/opengame/opengame-weapons

## Options ladder (cost vs payoff)

### Rung 0 - nothing (status quo)

Weapons float. Guns: tolerable. Melee: reads broken during swings.

### Rung 1 - rigid armored forearm + gauntlet (RECOMMENDED SPIKE)

- Two rigid meshes: forearm (enters from bottom of frame) + hand/gauntlet
  wrapped on the grip. One wrist hinge; no skinning, no bones.
- Modeled procedurally in `weaponsGeo.ts` style (box + chamfer +
  MeshLambertMaterial palette already in use) OR authored in Blender and
  exported GLB like `dagger.obj` was.
- Mount convention: a `grip` Object3D per weapon family; hand mesh
  parented to it at a tuned offset/rotation. Same pattern the mace/dagger
  props already use (`syncMeleeProp`, `hammerGroup` siblings).
- Why armored gauntlet over skin: (a) fits the hard-surface weapon art,
  (b) rigid construction is honest - no fake skin deformation to expose,
  (c) "energy gauntlet" reads intentional where " Mitten hand" reads Rayman.
- Art-direction note: this is Master Chief / Destiny-vibes, not human.
  If the IP wants human hands eventually, the mount convention carries
  over - only the mesh changes.

### Rung 2 - per-weapon hold poses + draw/holster

- Each weapon gets a tuned grip offset (mace bottom-heavy, dagger forward
  pinch, gun two-hand-ish suggestion via forearm angle).
- Optional: a short draw animation on weapon switch (arms raise into
  frame). Cheap because it is just another envelope on the existing group.

### Rung 3 - second hand / two-hand IK (DEFER)

- Left forearm finding the forend on two-hand weapons, real IK solving.
  This is where skeletal rigs start paying rent. Do not build until rung 1-2
  prove the style lands.

### Rung 4 - full skinned arms + finger poses + reload hand-offs (DEFER)

- Real animation project: rig, weights, per-weapon hold clips, reload
  choreography. Only justified if the game commits to a realism tier it
  does not currently have. Every reference above treats this as the
  expensive end-state, not the starting point.

## Concrete spike plan (dagger)

1. Check whether viewmodel already renders in an isolated pass
   (`clearDepth`, own FOV). If not, that isolation is step zero - hands
   through walls is the most visible artifact class.
2. Build `gauntletHand` + `forearm` meshes procedurally in weaponsGeo
   style: dark armor material matching `gloveMat` palette, segmented
   plates, wrist hinge at grip point.
3. Mount on the dagger prop group at the grip (dagger OBJ has grip at
   origin by the mace contract - same anchor the mace uses).
4. Tune the mount pose until the blade sits correctly in the fist
   through the full swing envelope - verify IN MOTION via the
   `window.__test` headless hook + slow-mo swing, not stills.
5. If the silhouette lands: extract the mount convention
   (`gripMount` Object3D + offset table) so guns/melee all inherit it.
6. If it reads whack even with a forearm: stop, the answer is art
   direction (needs authored arm model), not more code.

## Animating FP hands - specific techniques (deep dig 2026-12-19)

Concrete, shipped-three.js precedents for the animation side, beyond the
general viewmodel survey above:

### Procedural hands with NO skinning exist and ship

- **Saltline (meowsolo.com analysis of a shipped browser FPS)**: hands are
  **lofted through rings of vertices** - no skeleton, no skinning. Finger
  joints are slerped ring-segments cut along the bisecting plane so
  segments never intersect; the trigger finger interpolates between two
  baked poses. Weapon sway/recoil/tilt = **9 damped springs** kicked by
  velocity impulses, integrator substeps at 8 ms when frames run long so
  springs never blow up. Reloads = hand-written keyframes for the left
  hand, smootherstep interpolation, magazine/chamber events at time
  thresholds. This is the existence proof that rung 1 can go further than
  "static gauntlet": articulated fingers procedurally, still no rig.
  https://www.meowsolo.com/blog/saltline-threejs-fps-procedural-assets

### Layered pose stack (the standard architecture)

- **Claude-of-Duty viewmodel stack**: sway+lag (weapon trails camera
  rotation on inertia), bob (sine by movement state), recoil impulse,
  ADS lerp - all as independent procedural layers composited per frame.
  Hands use a **two-bone IK solver** to hold grip points; bone axes are
  standardized (X flexion / Y twist / Z lateral) so clips are readable
  euler deltas on a bind pose.
  https://deepwiki.com/mshumer/Claude-of-Duty/7.2-viewmodel-animation-and-ballistics
- **MasterAllArts rig pipeline** generalizes the layering rule: per frame
  = base pose (mixer) + facial + IK override + procedural spring-damper,
  later layers own specific bones/channels and win conflicts. For FP
  hands the relevant subset is: grip-contact IK (or fixed mount) +
  procedural sway/recoil on top.
  https://masterallarts.com/learn/threejs-from-zero/s3-10-full-character-rig/

### Authored-clip alternative (when you outgrow procedural)

- **cktang88/3d-fps**: gloved arms **skinned to each gun, built offline in
  Blender**, with authored clips for idle/walk/equip/holster/reload; a
  sprint tuck pose, footfall dip+sway, timed hand poses and IK keeping
  the support hand on moving props during reloads. Publishes
  `docs/FP_FRAMING.md` - worth reading before any Blender arm work.
  https://github.com/cktang88/3d-fps

### Practical three.js mechanics that bite

- **Attaching props to bones**: a `Bone` is an `Object3D` - parent the
  prop and it inherits the bone every frame with zero loop code. Three
  traps (paprika3d guide, verified against Mixamo-style rigs):
  1. Child inherits ancestor scale - a 0.01-scaled Armature turns a 1 m
     sword into 1 cm. Fix: `bone.attach(prop)` after posing in world
     space, which solves local transform under any scale/axes.
  2. Child rotation is in the bone's own axes, not world axes.
  3. Copying world transforms per-frame BEFORE `mixer.update()` makes the
     prop trail the hand by one frame - parent, don't copy.
  https://paprika3d.com/docs/guides/threejs-attach-object-to-bone.md
- For Anabatic's rigid-arm path none of the bone traps apply (no mixer,
  no armature scale) - but if rung 3+ ever adopts a skinned rig, the
  attach() rule is the one that matters.

### Agentic angle

- The paprika3d `eval` tool can drive the spring/pose parameters live
  (sway amount, grip offset, forearm angle) against the running game -
  the spike's tuning loop without rebuilds. The 3d-fps and Saltline
  repos are also directly readable as reference implementations an agent
  can mine for constants (spring k/c values, loft ring counts, grip
  offsets).

## Agentic workflow notes (researched 2026-12-19)

The spike's hard part is verification, not code - the mount pose can only
be judged in motion, and screenshot round-trips are slow. The emerging
agentic Three.js tooling fills exactly this gap:

- **Scene-inspection MCP servers** let an agent read the live scene graph
  instead of guessing from code or one screenshot:
  - `paprika3d` (`npx paprika3d serve`): opens the page in headless Chrome,
    exposes `look`/`observe`/`interact`/`perf`/`eval` (try tweaks live,
    undo without touching source) / `model_audit` for GLBs. Vanilla
    Three.js, no page changes required.
    https://paprika3d.com/docs
  - `threejs-devtools-mcp`: 69 tools in 5 modes; live-preview edits stay
    in-browser until `pending_changes` emits paste-ready code - a
    try-before-commit pattern.
    https://github.com/DmitriyGolub/threejs-devtools-mcp
- **Rules files**: version-pinned AGENTS.md blocks are the universal
  baseline (stale `examples/jsm` imports, removed lighting/color-space
  APIs, missing pixelRatio caps are the canonical agent mistakes).
  https://threejsresources.com/ai/rules
- **Converged verification doctrine**: "a scene compiling is not runtime
  proof" - observable stages, judge the frame not the code, iterate one
  variable at a time. This repo already enforces it via check.sh +
  headless e2e + `window.__test` + screenshot gate; the MCP tools would
  add live pose/measure/tune to that loop.
  https://docs.agentkit.best/en/stable/kits/engineer/skills/threejs

**Application to the spike**: step 4 (tune the mount pose) is where an
`eval`-style tool pays - pose the dagger mid-envelope, read the grip
world transform, nudge offsets, re-measure, all without a rebuild or
screenshot. The existing `window.__test` hook already exposes player/
scene state headlessly, so the marginal cost of trying paprika3d (or
threejs-devtools-mcp) against :5400/:5500 is one `npx` install.

## Open questions for the user

- Art direction: armored gauntlet (recommended, cheap, fits) vs human
  skin (needs authored model + probably skinning)?
- Scope of first pass: melee-only hands, or all weapons at once?
- Does the viewmodel already render in a depth-isolated pass? (Needs a
  code check - determines whether step zero exists.)
- Should hands be a `fps-hands` style toggle like other view settings?

## Codebase anchors

- `client/src/entities/viewmodel/weaponsGeo.ts` - procedural weapon
  meshes, `hammerGroup`, `fistGroup` (existing box glove), `syncMeleeProp`
- `client/src/game/combat/fire.ts` - swing fire path, melee() +
  meleeVictimSweep(), prop sync at swing time (~line 586)
- `shared/meleeFlavors.ts` - flavor rows (mace/dagger stats)
- `client/public/assets/models/dagger.obj` - proof asset, grip-at-origin
  contract
- `_docs/2026-12-16_MELEE_FLAVORS_SPEC.md` - parent feature spec
- `_docs/2026-12-18_CLOAK_SYSTEM.md` - adjacent system (cloak+dagger
  backstab identity is the fantasy hands would sell)

## References

- dev.to: "How I Built an 8.3 MB 60 FPS 3D Arena FPS in Three.js" -
  hands-on-grip-socket technique, dedicated viewmodel pass, muzzle
  projection. https://dev.to/chaodong_wen_43e1a29635c8/how-i-built-an-83-mb-60-fps-3d-arena-fps-in-threejs-without-looking-like-a-toy-demo-2od1
- Parallax Engine viewmodel docs - procedural arm layers, IK-to-grip
  sockets. https://parallaxpro.ai/docs/engine/reference/parallax.viewmodel/
- CRYENGINE procedural weapon animations - weapon-target bone + 6DOF
  offsets. https://www.cryengine.com/docs/static/engines/cryengine-3/categories/1114113/pages/1605638
- Claude-of-Duty render architecture - viewmodel separation, own FOV,
  depth isolation. https://deepwiki.com/mshumer/Claude-of-Duty/3.1-render-system-architecture
- Fallout Ember weapons system - WeaponMeshFactory grip-origin
  convention, 4-point viewmodel lighting. https://deepwiki.com/chrisfirsttt/fallout-ember/5.3-weapons-system
- opengame-weapons skill - documented failure modes (empty-hand flash,
  stills-vs-motion judging). https://www.skills.sh/opengamehq/opengame/opengame-weapons
- Dev Unallocated FPS character/animation series - item bone + IK
  targets pattern. https://www.devunallocated.com/projects/project-killhouse/first-person-character-setup
