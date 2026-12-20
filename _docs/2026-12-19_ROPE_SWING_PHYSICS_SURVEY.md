# Rope / Grapple Swing Physics - Implementation Survey

2026-12-19. Research pass for the Chain belt item (WeaponType.Chain = 54,
`shared/movementForces.ropePull`). Question asked: is our port of the
QuakeC swinging hook correct, and is there a smoother or more efficient
model? Sources are cited inline; all web claims link to the page fetched.

## TL;DR

- Our current model is a faithful QuakeC port but uses a **soft spring**
  (`chainSpring: 30` per metre of over-stretch). The game-physics
  literature converges on **velocity projection** (delete the outward
  radial velocity component when taut, keep tangential) as the correct
  primitive for a "solid rope" feel. It is simpler, has zero tuning
  constants, is stable at any timestep, and is what several shipped
  grapples effectively do.
- Recommendation: swap `ropePull` to radial velocity projection. ~15
  lines, deletes `chainSpring`/`chainKillStretch` config, keeps
  slack/taut asymmetry, fixed length, jump hop-off, timeout, death drop.
- Cost is a non-issue either way (~15 flops per roped body per tick).

## Reference implementations surveyed

### QuakeC hook.qc (Perecli Manole, 1997) - our direct ancestor

Source: `swhook13` download (user-provided), plus
`fastdl.idtech.space/~quake/ctf/src/hook.qc` (CTF derivative) and
`code.nephatrine.net/QuakeArchive/team-fortress/src/tag/v2.50/hook.qc`
(Wedge's Quakeworld-friendly variant).

Mechanics, per 0.01 s think:

```
chainvec = hook.origin - player.origin
if distance > chainLength:                    // taut only; slack = free
    velpart = velocity component along chainvec (outward positive)
    f2 = (distance - chainLength) * 5         // spring prop. to stretch
    if velpart > 0 (moving away):
        if stretch > 25: velocity -= velpart  // kill escape velocity
        f1 = f2
    else (moving toward):
        f1 = max(0, f2 - |velpart|)           // deficit only, no double-pull
    velocity += normalize(chainvec) * f1
```

Player agency: R reels chain in (min 40), W pays out (max 1000),
jump while airborne = hop off with +200 vel_z, SHIFT retracts, weapons
stay live (hook is a flag + separate entity, not a weapon state).
Autos: death, teleport, target death drop the hook.

Known caveat from the readme itself: listen servers can't hold 100 Hz,
so it only feels right on dedicated servers. Ours runs inside the
existing deterministic move sim at our normal tick rate, so this
particular problem does not transfer - but the *constants* were tuned
for 0.01 s steps, which is why our port retuned them.

### Tribes Vengeance grapple

Sources: GameSpot walkthrough, StrategyWiki gameplay page, Neoseeker
weapon guide, GameSpy preview.

- Fixed-length pivot around the attach point; momentum-preserving
  ("the only weapon not affected by your momentum" - the shot does not
  inherit player velocity, so what you point at is where it goes).
- Signature plays: ceiling hang (jetpack-free hang), 180-degree ski
  turn by grappling to the side, corner 90-degree turns, momentum-
  preserving direction changes.
- Attaches to *moving* things: enemy players (drags you toward them,
  slows them), flags, vehicles/pods.
- Limited ammo (~15 shots per weapon), fire-again detaches.

Matches our "fixed length set at attach, pivot only" intent exactly.
Gaps vs ours: no moving anchors (static world contacts only), no
player/flag attach, no ammo economy (we charge 1 nugget per throw via
the belt plumbing, similar effect).

### Apex Legends Pathfinder grapple

Sources: Polygon interview with Respawn gameplay engineer Chris
Winder, TheGamer/SlytherGames guides, apexmovement.tech tech wiki.

Different model: an **active powered winch**, not a passive constraint.

- Pulls the player toward the point; strafe/look direction applies a
  lateral "curl" force so players can steer the arc (Winder: "a small
  force so players can curl the grapple").
- Detach when aim leaves roughly a 90-degree cone of the point.
- Tech like "Super Grapple" (connect during reel-in for a shifted
  acceleration curve) and "Jump Grapple" (jump on attach for height)
  show the feel lives in the *reel-in* phase.

Verdict: closest shipped analog to our old Hook impulse, not to Chain.
Confirms there are two valid grapple schools - powered reel (Apex) vs
passive pivot (QuakeC/T:V) - and Chain is the latter by design.

### Game-physics literature (the "is a spring wrong?" question)

- **physicsarcade.xyz "How Rope and Swing Mechanics Work"**: a rope
  pulls but never pushes; taut removes the velocity component pointing
  away from the anchor, tangential survives = circular motion. Explicit
  table: stiff spring "explodes above a stiffness threshold / elastic,
  sags / high cost" vs positional constraint "stable at any stiffness /
  taut, immediate / low cost". Recommends the standard split we already
  use: one constraint for gameplay physics, cosmetic chain for render.
- **coolasjake.github.io grappling-hooks postmortem** (GMTK 2024 game):
  spring joints bounce and are hard to debug; applying *force* toward
  the pivot loses speed every discrete step (Pythagorean loss - the
  non-tangential share is deleted each tick). Their fix is velocity
  redirection: rotate velocity into the rope frame, zero/cap the radial
  component, rotate back - "perfect momentum preservation". Also names
  "gravity leak": gravity integrated before the constraint lets the
  body sag below rope length; fixed by re-projecting position to max
  range and adding the same delta back into velocity.
- **vancisesam.com rope-swinging devlog**: pure spring absorbs momentum
  unless speed+distance are perfect; fixed-length + kill-radial-velocity
  works but feels like a "rod" and kills momentum on non-tangent
  entries; best result was latching with velocity redirected to be
  tangent to the circle at grab time.
- **PBD/XPBD/Verlet references** (mysimulator.uk, learn.physics-
  simulation.org, docs.mint.gg, Owlree blog, Semen1996/xpbd-method-rope):
  multi-link ropes use position-based distance constraints solved by
  Gauss-Seidel relaxation. The single-constraint case degenerates to
  exactly the velocity/position projection described above - i.e. our
  one-body rope IS the PBD primitive with N=1 link. Multi-link
  simulation is unnecessary for gameplay (and the literature says so:
  cheap games use one constraint + a render-only chain).

## Where our implementation sits

`ropePull` (`shared/movementForces.ts:93`) currently does, per step:

```
dist   = |pos - anchor|
excess = dist - rope.len
if excess <= 0: return                        // slack = free fall
u      = (pos - anchor) / dist                // anchor->body, outward
velPart= dot(vel, u)                          // + = moving away
if velPart > 0:
    if excess > chainKillStretch (1.5 m):
        vel -= u * velPart                    // delete outward share
    accel = excess * chainSpring (30)
else:
    accel = max(0, excess * chainSpring - |velPart|)  // deficit only
vel -= u * accel * dt                         // spring accel, inward
```

### What matches the references

- Taut-only asymmetry: rope pulls, never pushes; slack = free fall.
- Tangential velocity untouched = pendulum preserved.
- Fixed length set once at attach (`chainPayload` computes owner-anchor
  distance; nothing mutates `rope.len` afterward).
- Kill-escape-velocity past a stretch threshold = QuakeC's 25-unit rule.
- Release keeps velocity; jump hop-off; timeout; death/teleport drop.
- Constraint runs late in `step()` (post-gravity, post-air-control,
  pre-integration) - the ordering coolasjake says avoids gravity leak.
- Single gameplay constraint + separate cosmetic `chainRopes` line =
  the recommended architecture.

### What the literature says is weak

1. **Soft spring feel.** `excess * 30` gives ~30 m/s^2 per metre of
   stretch - gentle enough to never explode at 60 Hz, but it produces
   rope *give*: visible sag under load, a small bounce when the spring
   unloads, and momentum absorption on hard catches. For a "solid
   rope" (user's stated target: Tribes/Quake feel), the references say
   this is the wrong primitive.
2. **The deficit term is dimensionally mushy.** `excess*K` is m/s^2;
   `|velPart|` is m/s. Subtracting them inside one acceleration works
   numerically only because the units happen to land in a sane range at
   our tick rate. It is a heuristic port of QuakeC's `f2 - |velpart|`
   (which at 100 Hz was also mixing units, but Quake didn't care).
   A velocity-space formulation removes the ambiguity entirely.
3. **Stretch is unbounded in the spring regime.** Nothing caps `excess`
   except the kill-velocity rule past 1.5 m; a fast body can sit at
   1.4 m of stretch indefinitely, which reads as a bungee, not a rod.

## Recommended model: radial velocity projection

```
if dist <= rope.len: return                  // slack: untouched
velPart = dot(vel, u)                        // outward positive
if velPart > 0: vel -= u * velPart           // delete outward share
```

Properties, mapped to the survey:

- **Exact pendulum**: tangential component bitwise preserved; this is
  coolasjake's "velocity redirecting" and physicsarcade's "removes the
  component pointing away" in their purest form.
- **Bounded stretch without a position pass**: the constraint runs
  after gravity/air-control and before integration, so each tick's
  outward velocity (including gravity's contribution) is deleted before
  it can move the body. `dist` can exceed `len` only by whatever excess
  existed when the rope went taut plus sub-tick drift - it cannot
  ratchet outward. No pos-projection or "gravity leak" correction
  needed (that problem exists for *force-based* solvers; velocity
  projection is exact per-tick).
- **Zero tuning surface**: `chainSpring` and `chainKillStretch` delete;
  only `chainMaxTime` and `chainJumpOff` remain. Stability is
  structural, not a tuned stiffness - the failure mode the literature
  warns about (spring explosion) cannot occur.
- **Same cost**: one dot product + conditional vector subtract, cheaper
  than the current spring+deficit math.
- **Momentum-perfect release**: velocity at release is exactly what the
  player built - the property every guide identifies as the whole feel.
- **Energy honesty**: the only energy removed is outward radial KE,
  which a real inextensible rope also cannot store. Matches QuakeC's
  kill-velocity rule but applied continuously instead of past a
  threshold.

Trade accepted: no rope-stretch give. If playtesting wants a little
elasticity, add back a *small* positional or velocity spring on top -
but start rigid; it is the TV/Quake feel the design targets.

## Secondary findings

- **Late-join/mid-swing visibility**: the `'chain'` wire edge is not
  journaled, so a client joining while a player is roped sees no rope
  line and (correctly) no physics until the next edge. Same class as
  `landed` - acceptable for pilot, revisit if replays/spectate matter.
- **Moving anchors**: T:V grapples flags/players/pods. Ours attaches to
  static world contact only (`chainPayload` requires a terrain/struct
  hit with `at.y > FLOOR_Y + 1`). Supporting moving anchors means the
  shadow sim needs a per-tick anchor position lookup - a real feature,
  not a tweak. Deliberately out of scope for v1.
- **No swing assist**: QuakeC/T:V are conservative (energy only from
  gravity + player input). Apex-style pump/assist would violate our
  speed-cap validation surface; not recommended.
- **Grounded launch**: QuakeC cleared `FL_ONGROUND` when rising fast on
  the rope so wall-swing arcs aren't eaten by ground friction. Our sim
  has no equivalent; a grounded rope launch loses a tick or two before
  going airborne. Minor; revisit if wall-swing feels sticky.
- **Bot exclusion**: already handled - Chain is out of the bot wildcard
  belt pool, so no AI must model the constraint.

## Decision

Pending user call: keep the QuakeC-faithful soft spring (current,
tunable via `chainSpring`) or adopt velocity projection (recommended -
simpler, zero constants, matches the "solid rope" target). The change
is confined to `ropePull` in `shared/movementForces.ts` plus deleting
two `MOVEMENT_CONFIG` keys; `chain.test.ts` assertions still hold
(the pull test should pass *more* cleanly - perfectly taut).
