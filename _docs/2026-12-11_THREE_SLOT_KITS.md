# Three-slot weapon kits (was 4) - design + wire contract

2026-12-11. Carryable primaries reduced 4 to 3. This is the doc for the
parts you cannot see in the code: why the server validates, what the
wire contract is, and how to reverse it.

## The single truth

`KIT_SLOTS` in `shared/weapons.ts` - everything reads it:

- wire sanitize cap (`sanitizeKit` - truncation, not rejection: a long
  kit is sloppy, not forged)
- client `PlayerLoadout.LOADOUT_SLOTS` - menu rows, slot-key loop,
  cycle math, parse slicing all derive
- HUD wslot spans in `dom.ts` are the ONE hardcoded remainder (literal
  HTML, 3 spans) - the keybind side needs nothing (`slot3`/Digit4 is
  still bound, just dead input; it revives free on a revert)

**Revert to 4 = bump KIT_SLOTS + re-add one `<span data-w="3">`.**
Asymmetry to know: `parseLoadout` truncates long saves but resets
short ones, so 4→3 preserved everyone's first three picks, while a
future 3→4 would reset 3-wide saves to default unless someone adds a
pad branch. Accepted deliberately (JP, 2026-12-11).

## Server validation - the actual point

The fire gate (`weaponAllowed` in CombatHandler) refuses primaries
outside the declared kit. Scoped carefully:

- **Primaries only.** Belt throws ride the charge economy, sidearms and
  melee are gear - they bypass. (Test-writing caught that Shotgun is a
  hold-out *sidearm* in this game, not a primary - `isSidearm(13)` -
  the kind of assumption the row flags exist to settle.)
- **Fail-open when undeclared.** Seats that never announce a kit
  (probes, netbots, legacy clients) are ungated. Enforcement starts
  with the first announce - there is no honest path to fire an
  unslotted primary without first declaring a kit that excludes it.
- Gun-game/instagib gates run first and own those rooms outright.

## Wire contract

- `kit` rides the **join handshake** (like perk/held) - re-sent on every
  (re)join, so reclaims and room switches re-seat it naturally.
- `kitUpdate` re-declares mid-match. Unlike perk/class it applies
  INSTANTLY - slots shoulder live client-side, there is no respawn
  bank for kits, so there is nothing to wait for.
- Server stores `kit?: number[]` on the player record. It survives
  respawn and reclaim (never cleared), and `roomSwitch` carries it
  across hops.
- `sanitizeKit`: ints in WEAPONS, deduped, capped at KIT_SLOTS.
- `CLIENT_INTENTS.kitUpdate` declared in worldModel.ts - the
  intentConsumers conformance test enforces both directions.

## Client announce coverage

`armory.emitKit()` funnels every LIVE-kit mutation through
`onKitChanged` (wired to `NetworkManager.sendKitUpdate` in main):

- menu live edits (setLoadoutSlot) - yes
- menu edits while a class swap is banked - NO (correct: the live kit
  did not change; the respawn install in applyPendingClass announces)
- applyPendingClass banked-kit install - yes
- unshoulderLiveSlot (server-forced scrub) - yes
- gun-game/instagib fills + releases - yes

## Migration

Legacy saves are exactly-4-wid comma strings. `parseLoadout` accepts
`length >= 3` and truncates to the first three - nobody's kit wiped.
Per-class default kits re-curated rather than blind-truncated where it
mattered: heavy is `1,3,19` (Disc/Mortar/Bombard) because blind order
would have dropped the *mortar* - the heavy's signature - in favor of
PlasmaCannon. Light drops GL, medium drops PlasmaGun.

## Tests

- `server_bun/tests/scenarios/kitGate.test.ts` (4) - in-kit admission,
  out-of-kit refusal, gear bypass, kitUpdate re-key + wire truncation
  (mirroring the GameServer ingress validate hop the harness bypasses)
- `server_bun/tests/validation.test.ts` - sanitize pins (cap, dedupe,
  junk rejection)
- `client/src/__tests__/loadoutBank.test.ts` - parse migration pins
- fixtures updated: gunGame fills, settings defaults

## Known edges (accepted)

- A modified client can shoulder an unslotted weapon offline - the
  gate is online-only because offline there is no server. Same trust
  model as before, nothing regressed.
- Rejections reuse the class-locked `shotRejected` path - the client
  already handles it (unshoulder scrub), no new UX.
- sizeWatch re-pins in the same batch: parity.ts 909, players.ts 906
  (first-time pins, hitvis instrumentation growth), main.ts 1678,
  vertexAO.ts 1105 (foreign VFX batch) - all per convention, +15% alarm
  retained.
