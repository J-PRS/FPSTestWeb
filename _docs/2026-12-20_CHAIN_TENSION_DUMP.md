# Chain "Tension Dump" - parked OP idea

> Status: DOCUMENTED, NOT BUILT. User flagged it as too strong on
> arrival; written down so the design space is on record. Do not
> implement without a big balance pass.

## The idea

Fire the chain and KEEP HOLDING the throw button instead of releasing.
While held, the chain enters a "full tension" mode: it actively reels
you toward max tautness regardless of gait - walk, ski, jet, doesn't
matter - winding the rope to its shortest effective length and storing
maximum potential energy. Then any movement-mode activation (ski,
jet, jump) discharges that stored energy as a powered launch.

Player-facing loop: anchor at your feet -> hold fire -> get yanked
in / rope winds to max -> hit ski -> slingshot launch with stored
energy on top of normal swing physics.

## Why it's OP

- **Free speed from nothing.** A normal rope swing requires pumping
  and timing; this converts a button hold into guaranteed max-tension
  storage, then a guaranteed discharge. No skill expression, pure
  resource conversion.
- **Anchor-at-feet degenerate case.** Shoot the grapnel straight down,
  hold: the reel-in drags you into the ground anchor and the discharge
  launches you vertically with energy proportional to whatever the
  winch can store - effectively a jetpack that ignores fuel and
  cooldown.
- **No counterplay.** Victim can't see the charge-up (or it's a held
  button, trivially readable), can't escape a winch, and the discharge
  is faster than any current movement verb.
- **Breaks the movement ceiling.** Current chain tops out at swing
  physics; this adds an energy store on top, so max speed becomes
  (swing speed + dump impulse) - every balance number downstream
  (hit registration, travel times, map scale) assumes the old ceiling.

## Mechanics sketch (if ever revisited)

- Input: throw button held = reel-in engaged (needs a journaled
  "charge" input or a held-state flag; release or mode-change fires
  the dump). Same wire class as the deferred T:V-style reel-in spec -
  no protocol change required.
- Sim: while held, effective rope length shrinks at a contract rate
  (existing `ropePull`/`ropePay` machinery is the right shape - pay
  goes negative or a `charge` scalar grows); stored energy ~ charge^2
  or charge * taut-deficit.
- Discharge: on ski/jet/jump while charged, add impulse along the
  rope axis proportional to stored energy, capped hard.
- The walk-pay bungee already shipped is the *opposite* lever (walk
  extends, gait contracts) and is self-limiting by design; this idea
  removes the self-limiting part, which is exactly why it's OP.

## Cheaper variants worth considering instead

- **Tap-to-reel, not hold**: each press reels a fixed 2m with a
  cooldown - keeps the winch verb, loses the "hold for max" degenerate.
- **Charge decay**: stored energy bleeds off over ~1s so you can't
  pre-load and stroll around charged.
- **Discharge cap at walk/ski speed parity**: dump can at most match
  what a good swing already produces - flavor, not power.
