# Cloak / stealth system - architecture and victim-honesty contract

2026-12-18. The full truth of how cloaking works end to end: wire suppression,
the fire-reveal contract, the sensor hierarchy, automated weapons, the energy
economy, bot perception, and the visual system. Companion doc:
`_docs/2026-12-17_UNIVERSAL_ACCESS_COST_SCALING.md` (why the pricing is shaped
the way it is - the edification doctrine). This doc is the WHAT and HOW.

## Design lineage in one paragraph

T1 had no cloak. T2 made it universal-access priced purely by pack-slot
opportunity cost (proven non-degenerate for 20+ years) and split visual stealth
from radar stealth across two different packs. T:A class-locked it for the F2P
unlock economy. Ours is universal access priced by marginal energy cost
(the doctrine doc), with the T2 visual/radar split kept deliberately.

## Wire suppression - real, not cosmetic

The position records themselves never reach enemy clients. This is the part
most games fake; here it is structural:

- `tickRecords.ts` evaluates `hidden` PER-RECIPIENT: teammates keep receiving
  records (they see the ghost shimmer), enemies get nothing, FFA treats
  everyone as hostile.
- The admission queue skips cloaked seats for joiners (`admit.skipCloak`)
  until they decloak; snapshots exclude them.
- Jet/jump position events suppressed (`MessageHandler.ts`).
- The cloak transition edge (playerCloak reliable) is the ONLY thing broadcast,
  and it carries no position - it exists so teammates/reveal windows can drive
  visual transitions.
- Consequence: enemy clients have zero data to leak. No mesh, no ski dust, no
  move audio can even be emitted client-side because nothing streams. Cloaked
  players are silent BECAUSE they are invisible, not because audio was muted.

## The fire-reveal contract

`SHOOT_REVEAL_S = 2` (shared/status.ts). Every shot or belt throw stamps
`lastFireSim` server-side; the client stamps `lastFireAt` locally on the same
trigger pull. Three independent systems read the same predicate
(`shootRevealed(lastFireSim, now)`):

1. Server: position records resume flowing to enemies inside the window.
   Full tracking - position, marker, health bar - not just a shimmer.
2. Enemy clients: the ghost mesh materializes (`remoteVis.ts` ghostT) for the
   window, then re-vanishes if the cloak holds.
3. Bots (server `ServerParties` and offline `botSenses`): aimable inside the
   window only. Plus, as of 2026-12-18, automated weapons (below).
4. The shooter's own first-person gun re-solidifies during the window
   (vmGhost revealNow probe): solid gun = enemies can see you, ghosted = dark.
   The gun is the telltale, no HUD element to learn.

Rules of the contract:

- The cloak bit never drops during reveal. Energy keeps draining; 2s after the
  last shot you are dark again. Reveal is not decloak - one ambush shot costs
  2 seconds of visibility, not the whole channel. (Deliberate divergence from
  T2/T:A, where firing broke cloak outright and cost a new ante.)
- Belt throws count as shots.
- Re-firing re-stamps: sustained fire = sustained visibility.
- `revealT` stays live even before/without a cloak, so fire-then-insta-cloak
  cheese does not work: a late-rising cloak owes the remainder of the window.

## Sensor hierarchy (the T2 answer, kept)

- Pulse sensors CANNOT see cloak. Only the target's own gunfire re-opens him.
- Motion sensors see THROUGH cloak but only while the target moves.
- Jammers beat pulse sweeps but never eyeballs.
- Whoever holds cloak still shows on motion sensors when relocating - patient
  stillness is the counterplay, exactly the T2 shape.

## Automated weapons - blind since 2026-12-18

Before this date, sentry guns/turrets/spider mines/loiter/mortar/hoppers and
escort drones ignored cloak entirely: infiltrators got shot by guns that could
not see, and worse, tracers converging on thin air LEAKED the cloaked position
to every defender - the wire did all that suppression work and a sentry painted
a target indicator. Now:

- `sentryFoe` (deployTicks.ts) - the shared targeting gate for sentry, loiter
  (dive pick AND proximity fuze), spider, mortar, hopper - applies the pulse
  sensor's exact predicate: cloaked and not shoot-revealed = not a target.
- The escort drone's inline loop carries the same line.
- PROXIMITY MINES STAY DUMB, deliberately: stepping inside the fuse radius
  detonates regardless of cloak. Mines are area denial, not sensors. The
  victim-honest division: smart tracking is blind, careless movement still
  kills you. Explosions never cared about light.
- Pinned in `tests/scenarios/deployTargeting.test.ts`: blind while cloaked,
  engages during the reveal window, blind again after expiry.
- Optional future system: motion-sensor detection opening turrets, making the
  deployable network a real detection web. Not built.

## Energy economy

- Flat ante 10 energy to raise cloak (same for all classes).
- Drain is motion-priced: 1/s stationary scaling to 10/s at 100 m/s.
- Class multiplier on the drain (shared/movement.ts `ENERGY.cloakClassMult`):
  light x1, medium x1.5, heavy x2 - the LENIENT reading. Against the 60 tank:
  light 50s stationary, medium 33s, heavy 25s. Strict x1/x2/x4 (heavy 12.5s)
  would kill heavy infiltration AND the corner-sniper use case; it is a
  one-row change if playtests convict the cloaked-heavy ambush.
- Parked middle path: keep lenient drain but scale the ANTE by class - punishes
  pop-in-pop-out without touching patient sniping. Documented, not built.
- Drain applies everywhere the economy runs: server shadow (humans+bots),
  local prediction, offline bots. Class swaps reprice correctly through
  applyClassScale. Server masks the cloak bit when its modeled tank hits zero.
- Pinned in skillEnergy scenario: ordering light < medium < heavy, motion
  pricing stacks multiplicatively.

## Bot perception

Honest in both directions, both implementations: server bots
(`ServerParties`) and offline bots (`botSenses.ts`) use the identical
cloaked-and-not-revealed rule. No wallhack bots, no blind bots.

## Visual system

Two layers, everywhere:

**Layer 1 - the alpha fade.** The body/gun materials fade to ~0.28-0.3.
Transitions are driven, not snapped: the cloak edge retargets `cloakT` and
the per-frame update walks it over 500ms with smoothstep easing (linear fades
read mechanical - VFX timing canon). Toggling mid-fade reverses continuously.
Materials restore their opaque state only when the fade fully bottoms out.

**Layer 2 - the animated shell** (`effects/cloakShell.ts`). A surface-hugging
clone wearing a scanline shader: horizontal bands sweeping up the body in
object space (they stick to the surface through poses), fresnel cyan rim,
slow positional shimmer. Dimmer and colder than the shield hex field on
purpose - stealth reads quieter than defense. The shell breathes in/out with
the same eased transition (uCloakT uniform scales alpha).

First-person specifics (`entities/vmGhost.ts`):

- **The depth twin.** Alpha-blended transparency normally x-rays: with no
  depth writes every interior surface and backface blends through the skin.
  The fix is an invisible depth-only clone of every gun mesh
  (`colorWrite: false`), rendering in the opaque pass ahead of the skin.
  Per pixel only the nearest surface passes the depth test - the gun
  composites as one coherent layer, no innards. Twins ride as identity
  children of shell-clone nodes, so the shell's transform pairing carries
  them for free and they die with the shell's lifecycle.
  - KNOWN TRADE: the twin writes depth as if the gun were solid, so
    transparent effects behind the gun (tracers, smoke) are occluded rather
    than showing through the fade. Inherent to the technique, invisible in
    practice at near-plane.
  - THE Z-FIGHT TRAP: two draw calls of the same triangles do NOT produce
    bit-identical depth (shader compilers reorder fp math per pass). The
    equality test is a knife-edge without `polygonOffset` (factor 1, units 1)
    biasing the twin slightly farther back. Do not remove it.
  - FRAME-LAG TRAP: the twin/skin transform copy must run AFTER all sway and
    animation writes in ViewModel.update (it is the last call). Copying
    pre-write transforms renders the twin one frame stale - constant
    misalignment reads as flicker on a perpetually swaying viewmodel.
- Weapon swap mid-cloak rebuilds the shell+twins over the new weapon (the
  alpha fade already covers every weapon group, hidden ones included).
  Shells parent INTO the weapon group so visibility flips carry them.

Third-person specifics:

- Own body: alpha fade + contoured skinned shell riding the skeleton
  (playerStatus.ts, same facade family as shield/mend). Rigid attachments
  (the gun) get shell clones too - IFF outline hulls are explicitly excluded
  (userData.iffHull), and shell clones skip each other (userData.fxShell /
  material name scan) so shells never nest.
- THE TP GUN HOT-SWAP TRAP: the third-person gun is ONE mesh whose geometry
  is swapped in place on weapon change (playerGun.setWeapon). Shell clones
  re-sync `clone.geometry = src.geometry` every update tick or they render
  the activation-time weapon forever.
- Teammates/revealed enemies: alpha ghost only, no shell (scope cut).
  The remote ghost system is a shared-variant material swap
  (playerGhost.ts) - per-instance alpha animation would fight the refcounted
  cache, which is why the TP body fade is a snap rather than a lerp.
  Ghost variants keep depthWrite inherited for the same self-occlusion win.

**The vignette** (hud.css `.status-vignette.cloak`): broad darkness carries
the claustrophobia (rgba(2,4,14,0.5) at 20vmax), cold blue demoted to edge
accent (~half its original strength). Before the rebalance the blue alone
shaded a fifth of the screen.

## Victim-honesty checklist state (the doctrine's grading)

- Invisible damage is never unanswerable: fire-reveal gives full tracking
  for 2s per shot. DONE.
- Cloaked players are silent because invisible - honest, consistent. DONE.
- Automated defense obeys the same detection rules as sensors. DONE 2026-12-18.
- Positional decloak audio cue: NOT built.
- Motion-sensor counterplay web: partial (motion sensors exist, turret linking
  not built).
- Enemy proximity shimmer (partial visibility at close range): NOT built -
  the rendering machinery (shell materials, uCloakT) is ready if wanted.

## Rendering techniques researched and rejected

- Screen-space refraction / transmission (Predator, Crysis): needs a scene
  copy per frame (three.js transmission pass) or WebGPU-only implementations.
  Wrong cost profile for any-laptop. The refraction look is also photoreal
  glass, off-direction for the procedural-energy house style.
- Screen-door dither: cheap and depth-correct, but read as grainy noise in
  practice - object-space anchoring fixed the swim but not the midness.
  Deleted; git remembers `cloakDither.ts` if ever wanted.
- Hologram-style flicker (time-hash brightness dips): noted as a possible
  addition to the shell, not currently in.
