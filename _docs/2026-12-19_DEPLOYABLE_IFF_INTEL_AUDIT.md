# Deployable IFF markers vs the intel system - audit (2026-12-19)

Question that prompted this: are enemy deployable IFF markers LOS-guarded
like enemy player markers, i.e. do you see nothing by default? Short
answer: yes, same system, same server authority - with one real defect
class (mobile deployables) and a few smaller observations. Nothing here
is implemented yet; this is the audit writeup.

## How the system actually works

### Server owns detection (server_bun/src/serverIntel.ts)

- A per-observer sweep (~1Hz) scans hostiles within SIGHT_M (300m) and
  requires `losClear` - the same structure+terrain occlusion march the
  bots use. Scanning deployables is `sweepDeploys`; scanning players is
  `sweepPlayers`; same sightline honesty for both.
- One sighting stamps the contact into the observer's table AND every
  teammate's table (the shared sensor net), keyed `deploy:<id>` in the
  same namespace as player contacts.
- Constants: SIGHT_M 300, BASE_LINGER_MS 4000 (players),
  DEPLOY_LINGER_MS 60000 (deployables), FRESH_MS 1500.
- Sensor masts feed the same net via `noteSensor` (deployTicks.ts) - a
  mast pulse can light up enemy gear nobody personally eyeballed. That
  is intended design.
- Sensor masts respect jammer bubbles (`r.jammed(...)` gate in
  deployTicks); the eyeball intel sweep does not. Fiction-defensible
  (sensors jam, radios do not) but never consciously decided - see
  observations below.

### The wire is the anti-wallhack boundary

- `intel` messages (~1Hz, seen/mem lists) are the ONLY feed. The client
  store (client/src/game/intel.ts) is explicitly "a render cache, not a
  truth source - a hacked client gains nothing: it can only draw
  contacts the server already stamped for it".
- Feed dead >2.5s = empty set (fail-closed). Contacts the server stops
  stamping die within one feed interval; the client keys markers AFTER
  the gate so a dropped contact loses its marker the same frame rather
  than freezing on screen.

### Client gate (client/src/game/deployables.ts tickDeployMarkers)

- Enemy items with no `intelContact(key)` get NO marker at all.
- Own/team items always marked. Offline, igun, debug overlay bypass
  (dev lanes only).
- Fresh contacts ride the live body; mem (lingering) contacts are meant
  to sit ghosted at last-known - that is the player-system semantic.

### Observed player-facing behavior (as designed)

| Situation | Marker? |
|---|---|
| Enemy deployable never seen by your team | nothing, anywhere |
| One teammate gets one honest LOS glimpse | through-wall dot, whole team |
| Your own / friendly items | always marked |
| Dev lanes (offline/igun/debug) | everything |

## THE DEFECT - mobile deployables break the static assumption

The 60s linger is justified in the sweep comment by "static targets...
cannot walk out of their last-known". The escort drone is not static:
`tickDrone` overwrites `d.pos` to the owner's hover anchor EVERY TICK
(server_bun/src/deployTicks.ts). It is still a row in
`room.deployables.items`, and `sweepDeploys` has no kind filter, so:

1. One glimpse of an enemy drone stamps a 60-SECOND contact. The drone
   shadows its owner, so this is effectively a 60s tracker on the owning
   player - while players themselves only earn BASE_LINGER_MS (4s) of
   memory.
2. Worse: it is not even honest memory. The client draws the deployable
   marker at `item.pos` - the LIVE replicated position - and ignores the
   contact's last-known xyz entirely. The result is a live through-wall
   tracker on a moving target for a full minute, shared team-wide.
   Qualitatively worse intel than the player system ever grants, from
   one glimpse of a pet.

The player system's answer to exactly this is fresh/mem decay: fresh
rides the live body, mem sits ghosted at last-known. The deployable
path implements neither half - no mem flag is even passed to the
marker (no ghosting), and the mem contact position is never used.

### The fix (two small halves, designed but not yet implemented)

Server - kind-aware linger in `sweepDeploys`: mobile kinds (drone)
earn BASE_LINGER_MS like players; true statics keep DEPLOY_LINGER_MS.
The statics rationale stays valid.

Client - implement mem semantics the player path already has:
`intelContact(key)` returns `{x, y, z, fresh}`; when not fresh, render
at the contact's last-known position with the ghost treatment instead
of the live replica position. For statics this changes nothing visible
(they do not move); for anything mobile it converts the wallhack into
honest memory, which is what the anti-wallhack boundary is supposed to
guarantee.

Edge cases already handled correctly (verified during audit):
- Pickup/replant self-corrects: picking up destroys the item (replica
  dies, marker dies same frame); replanting mints a new id with no
  intel yet.
- Destruction needs no intel expiry: the replica disappearing removes
  the marker regardless of contact state.

## Smaller observations (not defects)

- Jammer scope: pulse sweeps respect jammer bubbles, eyeball intel does
  not. Either answer is defensible; it deserves a conscious decision,
  not an accident.
- Observer sweeps raycast from `v.position` (feet), not eye height -
  under-detects over low cover. Consistent across players, deployables
  and bots, so it is a tuning question, not a bug.
- The 60s expiry on statics is sound game design: it forces re-scouting
  rather than painting an enemy base forever after one lucky glance.
  Destruction correctness never depends on the expiry (replica death
  handles it).

## Related in-repo intel facts

- `intel` is in NO_JOURNAL_TYPES (connectionJournal.ts) - the feed does
  not replay across reconnects; contacts rebuild from live sweeps.
- mem ghosting exists for player markers (class 'mem', 50% ghost) and
  simply has no counterpart in the deployable marker path yet.
