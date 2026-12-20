# Input replication for remote-player extrapolation - research roundup

Question: should remotes extrapolate with replicated inputs (simulating real
movement physics during snapshot gaps) instead of linear dead reckoning?
Sources: Tribes engine paper (Frohnmayer/Gift), SnapNet architecture series,
Netick prediction docs, Unity Netcode staff, Rocket League practitioner
threads, Valorant/Riot netcode posts, Halo:Reach (Aldridge GDC), Gaffer on
Games.

## Who does what

- **Tribes 1/2 (the ancestor)**: the engine's remote extrapolation assumes
  the player "maintains those same inputs until you hear otherwise" (capped
  ~1s default). Tribes replicated inputs and extrapolated with them from
  1998. It worked because Tribes movement is momentum-dominated.
- **Rocket League practitioners**: predict remotes exactly like the local
  player using last-input continuation. Mispredictions are common (stale
  inputs) but correction+replay makes them invisible in practice. Cost:
  replay CPU scales with ping (13 frames of resim at 200ms/60Hz).
- **SnapNet (commercial middleware)**: input replication is a built-in
  per-entity option. Their experience: last-input continuation gives "both
  the least mispredictions and the most forgivable corrections - better to
  show a player doing something late than something they never did."
- **Valorant / CS lineage**: remotes are interpolated through a jitter
  buffer, never predicted/extrapolated with inputs. Their movement is
  instant-acceleration strafing: inputs change every 100-200ms, so any
  extrapolation is noise. They invest in preventing disagreement instead.
- **Unity/Netick docs**: warn hard - fast twitch acceleration makes remote
  prediction "always wrong", inputs are >=200ms stale, hit detection on
  predicted remotes is unreliable. They recommend interpolation + lag comp.
- **Halo:Reach**: lockstep for coop, competitive is state replication with
  heavy artifact management - "technology to sustain the belief of a fun
  shared game"; not input replication for remotes either.

## The decisive variable: movement model, not genre

Every source agrees once you read across them: input replication pays when
velocity is dominated by momentum/inertia (vehicles, skiing, jet thrust -
inputs change rarely relative to the arc of travel), and fails when
velocity is dominated by instant acceleration (strafe-heavy twitch FPS -
inputs ARE the velocity, and they're stale by a full round trip).

**Anabatic is the first case.** Skiing and jets mean the velocity integral
over a 200ms input-staleness window barely moves; the input bits that
matter (ski held, jet on) are held for seconds at a time. This is exactly
why Tribes itself shipped the design. CS-style games are the second case,
which is why their devs all say don't.

## Upsides (measured/claimed in sources)

- Remotes keep arcing, landing, and skiing through loss bursts instead of
  ice-skating linearly - the divergence during a gap is physics-shaped and
  usually small, because the stale input is usually still the true input.
- Corrections that do happen are "forgivable" (SnapNet): the remote was
  doing something plausible, so the correction is a nudge, not a teleport.
- Bandwidth cost is small: inputs compress to a few bits per frame
  (Gaffer: 6 bits raw, ~1 bit/frame when change-encoded), a rounding
  error next to position data already in the same frames.

## Downsides (honest, from sources)

- **Stale-input misprediction is certain, not hypothetical** - the only
  question is magnitude. In a momentum game it's small; in a twitch game
  it's fatal. Ours is momentum.
- **Correction+replay cost scales with ping** if implemented as full
  rollback (Rocket League: ~1ms/frame of resim per remote at 200ms ping).
  Mitigation: we only need extrapolation during gaps, not full-timeline
  prediction - no replay machinery, just continued integration with the
  last input state.
- **Timeline contamination**: full-predicted remotes live on a different
  timeline than interpolated objects - dodging/alignment weirdness
  (SnapNet, Netick). Mitigation: same as above - gap-only extrapolation
  keeps remotes on the interpolation timeline.
- **Divergent perspectives**: two clients can see different remote paths
  during the same loss burst. Cosmetic in our spec (open fields, favor
  the shooter), and hit validation already runs server-side rewind, not
  the victim's render position.

## Alternatives ranked by fit for us

1. **Gap-only input extrapolation (the pilot)**: interpolate normally
   (smooth, correct, rewindable); only when snapshots stop arriving,
   integrate the real movement sim forward with the last replicated input
   instead of linearly. Worst case is bounded by gap length; the common
   case eliminates the ice-skate artifact entirely. Cheapest correct slice.
2. **Full remote prediction (Rocket League style)**: bigger win at very
   high ping but imports the replay-cost and timeline problems whole.
   Not recommended as step one.
3. **Better interpolation (adaptive buffer, hermite/velocity blending)**:
   marginal polish on what we have; does nothing for loss bursts.
4. **Pure interpolation + longer buffer (Valorant style)**: smoother but
   adds latency to every remote always - wrong direction for LAN-feel.

## Interaction with the hitreg proof lane

None negative: painted-hit validation runs against server rewind of wire
positions, not against the victim's render path. If anything the pilot
helps WYSIWYG: what the shooter sees during a loss burst becomes closer
to what the server sim actually did, so fewer paints land on phantom
positions in the first place.

## Bottom line

The industry split is real but it is explained by one variable, and we
sit on the winning side of it. The conservative version (gap-only
extrapolation) caps every downside the sources warn about while removing
the ice-skate artifact that is the last visible non-LAN-feel behavior.
Tribes itself is the existence proof that the design fits this movement
model.

## Landed 2026-12-20

Implemented as option 1 (gap-only): full directional input replication
in a new v4 MOVEKEYS mask group (one byte, emits only on input edges;
PROTOCOL_VERSION 17). Server shadows forward/right/jump/sprint like
ski/jet (moveClaims + botDrive); the remote dead-reckoner consumes all
of it: ground traction converge, sprint motor, air control, auto-hop
jumps. Interpolation unchanged on healthy links. Deployed server
0.1.1231 / client 1797743311; wire presence proven in-fleet (mk counter,
tens of thousands of decoded rows/hour, zero corrections). Tests:
wire.test.ts round-trip/inheritance/corpse-zeroing; remoteInterpDrift
traction/sprint/air-control/jump cases.

