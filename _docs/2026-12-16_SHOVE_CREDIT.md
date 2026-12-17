# 2026-12-16 - Shove credit: crater kills should reward the shover (design doc)

Status: DESIGN ONLY, no implementation. User asked for the write-up before
committing to the surgery. Read this cold-start before touching the crater
lane; the research verdict and the exact plumbing path are both here.

## The problem

On dedicated servers, a player shoved into lethal terrain by an enemy blast
dies as `environment`: the killfeed reads `SKULL [Cratered] victim`, no frag
on the board, no stats, no credit to the shover. Direct splash kills credit
fine (server applies them with the shooter as owner) - only the
terrain-finishes-the-job case is orphaned. In a blast-physics skiing game
this is THE signature kill of the genre going unrewarded.

The lanes as they exist today (2026-12-16, after the killfeed tag fixes):

- Server-simmed fall damage: `RoomMoveSim.onLanding` -> `Room.ts` ->
  `MessageHandler.fallDamage` -> `serverHit('environment', ...)` with
  `weapon: WeaponType.Cratered`. Server-authoritative by design - fall
  damage never trusts a client claim ("can't be faked upward or dodged
  downward by what a client chooses to report").
- Kill zone: same funnel, `fell out of the arena`, same owner=environment.
- Victim-reported env damage (`envClaims.ts`): carries attacker credit, but
  on authoritySims rooms blast splash never rides it (server sims splash
  directly); the lane mostly carries creature damage + hosted/P2P residue.
- The server move sim tracks `lastImpulseAt` per shadow - but only as a
  wall-clock for moveJudge anti-cheat leniency. WHO shoved is never recorded.
- The victim's CLIENT knows exactly who shoved it (it predicted the impulse,
  `blastForce.ts` stamps) - but that knowledge has no wire lane to ride, and
  giving it one would reopen the trust hole the server-simmed design closed.

## The research verdict: credit the shover, the industry settled this

The Quake-vs-UT contention the user remembered is real; the resolution is
unambiguous:

- Quake (Q1/Q2/Q3): never credited environmental deaths, ever. Community
  response: entire mods built around the gap (Q3knockOut, 2005 - ModDB).
  ("Cratered" is itself Quake's death-message vocabulary - the killfeed tag
  already speaks its language.)
- UT99: stock game did NOT credit either. Wormbo's "Who Pushed Me?" mutator
  (2003, unrealarchive.org) existed solely to add push credit and became one
  of the most popular UT99 mutators ever. Note its own documented caveat:
  it counted TEAM pushes as team kills - deliberate, and correct for us too.
- The 2000-era BeyondUnreal thread "It's sooooo unfair!!" shows the debate
  verbatim: "the person who shot me off should get the frag, and I should
  not eat a suicide" vs the purist "it wasn't a true kill". The purist
  position lost everywhere it was tested.
- Epic settled it: UT2003 dropped the feature, players complained, UT2004
  shipped push credit NATIVELY (BeyondUnreal 2004 thread: "I was really
  disappointed that that function wasn't included in UT2003. I'm glad it's
  in UT2004"). When the developer adopts the mutator, the argument is over.
- Modern consensus: Overwatch made boop credit iconic (Lucio/Pharah
  environmental kills are core skill expression). Renegade X credits the
  last damager on environmental deaths (Totem Arts forums).
- Tribes design intent: the spinfusor ships `kickBackStrength=1750` with
  ZERO direct damage - all splash (Tribes 2 modding handbook, vanilla
  datablock). Shove-cratering is documented core strategy: the explosion
  will "propel him into the ground hard enough to kill him instantly"
  (Tribes Depot, spinfusor usage). The weapon is designed to kill via
  terrain. A Tribes-like without shove credit is the outlier.

## Design decisions (proposed - user has not approved yet)

1. Credit only the last IMPULSE author, never the last damager. This
   side-steps the suicide-denial exploit class: you cannot weaponize your
   own death to deny a frag if only the shover counts (Renegade X credits
   last DAMAGE and suffers the goofy long-window attributions for it).
2. Tight window: ~2.5s, matching the existing `lastImpulseAt` anti-cheat
   leniency window in moveJudge (`wallNow() - sh.lastImpulseAt < 2000`).
   Shove-crater causality is short by nature; long windows produce the
   "I escaped a minute ago then slipped" nonsense.
3. The `[Cratered]` weapon tag stays regardless of credit - the tag says
   HOW they died, the names say who caused it. Credited rows read
   `shover [Cratered] victim`; uncredited stay `SKULL [Cratered] victim`.
4. Self-shove craters stay suicides (owner == victim - the existing
   suicide feed path handles it); team shoves credit the teamkiller (same
   as any other team kill - Who Pushed Me's documented behavior).
5. Kill zone deaths: same credit. Falling out of the arena after a shove
   is causally identical to cratering. (`fell out of the arena` funnel,
   same one-line change.)

## Implementation plan (plumbing verified against the tree)

The impulse funnel is already centralized - this is smaller than it looks:

1. `RoomMoveSim.applyImpulse(playerId, dv, fallBoost)` gains an optional
   `by?: string` param; when present, stores `sh.lastImpulseBy = by`
   alongside the existing `sh.lastImpulseAt = wallNow()` write
   (RoomMoveSim.ts ~651). Shadow state init gains `lastImpulseBy: null`.
2. The blast path threads the shooter: `Room.ts:479` relays impulse events
   `(e) => this.moveSim.applyImpulse(e.playerId, e.dv, e.fallBoost)` - the
   authoring blast knows the shooter; extend the event with `by` and pass
   it through. IMPORTANT: the other applyImpulse callers are SELF-impulses
   (bot recoil botArsenal.ts:417/491, bot dash/bounce ServerBots.ts,
   deployTicks.ts:150) - they must NOT pass `by`, or they overwrite the
   credit. No param, no credit: the absence of `by` is meaningful.
   Open question: should a self-impulse CLEAR a pending credit (jetting
   away breaks the causal chain) or leave it (you were still shoved)?
   Leaning: leave it - the 2.5s window is short enough that over-credit
   beats under-credit; revisit with playtest feel.
3. `onLanding`/`fallDamage`/`killZone`: when the crater/zone death lands
   within the window (`wallNow() - lastImpulseAt < 2500` and `lastImpulseBy`
   names a live enemy player), pass the shover as ownerId to serverHit
   instead of 'environment'. `serverHit` already handles the owner-centric
   path (frag credit, hit ledger, killfeed names) - no new machinery.
   Hmm note: friendly() guard already exists in serverHit for team
   damage; team-kill crediting needs a deliberate decision there.
4. Edge cases to pin in scenario tests (`tests/scenarios/fallDamage.test.ts`
   is the natural home, harness already drives drops):
   - shove then crater inside window -> credited, tagged Cratered
   - crater outside window -> environment, tagged Cratered
   - crater with no impulse -> environment
   - self-blast crater -> suicide path, not a frag
   - shover disconnects before the crater -> environment fallback
   - TWO shovers in the window -> last impulse wins (simplest; assists are
     a separate system if ever wanted)
5. Wire: no protocol change - the kill edge already carries shooter +
   weapon fields. Old clients render the new rows correctly.

## Measurement / provenance

- Forum history: forums.beyondunreal.com threads 13724 (2000) and 127693
  (2004); unrealarchive.org "Who Pushed Me?" mutator page;
  koehler-homepage.de/Wormbo/WhoPushedMe.html; forums.totemarts.games
  topic 75062 (Renegade X attribution window debate); moddb.com
  Q3knockOut; wiki.tribesdepot.com Tribes 2 Spinfusor;
  modding.tribes2wiki.com projectile datablocks.
- Tree facts verified 2026-12-16: RoomMoveSim.ts applyImpulse/~651,
  Room.ts:479 impulse relay, Room.ts:769 onLanding funnel,
  MessageHandler.ts:412/418 serverHit calls, moveJudge.ts 2s leniency
  window, blastForce.ts victim-side impulse stamps.
- Killfeed tag context: the [Cratered]/[Mine] tags landed same-day in the
  killfeed fix batch (uncommitted at time of writing) - see changelog.txt.

## What this doc does NOT cover

- Assist systems (multi-shover credit splitting) - out of scope, last-wins.
- Whether bots' craters credit identically (they should - same shadow sim,
  but bot impulses ride ServerBots paths that must not pass `by` for self
  moves; bot-on-bot blast credit works automatically via the blast event).
- The offline botmatch lane: offline env deaths flow through client-side
  botKill paths; if credit is wanted offline too, mirror the window logic
  client-side (the victim sim already knows the shover - trivially cheap
  offline, but a separate small task).
