# Trap: persisted fps-mode=classic leaks into online sessions - the frozen-pod year

Cost: a multi-day user-visible "deployable pods freeze mid-flight" episode,
dozens of wrong-first guesses (Brave occlusion, timer rounding, rAF
throttling, dt starvation, demo-pause, boot-hold, hidden-offline gates),
and several piecemeal patches that each fixed one symptom while the class
stayed alive. Written down so nobody re-derives it.

## The symptom that misleads

Thrown deployable pods (medkit) freeze mid-air in the user's live sessions:
`ttl=8.00, glances=0` - `updatePod` never runs once. Everything else looks
normal: render at 60fps, bots fight, projectiles fly, network is clean.
Works in Chrome, broken in Brave, on both localhost and prod. Every
headless repro passes. Reads as a browser/platform bug - actually the
client was running a franken-ruleset the whole time.

## The mechanism

`urlParams.mode` is `live().get('mode') || settings.get('fps-mode')` -
the persisted SOLO-tab menu pick is a fallback. `fps-mode` lives in
localStorage, which is **per-browser**. The user had `classic` persisted
in Brave (picked once in the solo menu, forgotten) and not in Chrome.
That is the entire Brave-vs-Chrome mystery - no occlusion API, no timer
precision, no rAF throttling was ever involved. `gl=Brave` in the dumps
was a red herring correlation.

The poisoned pick then split the client in two because `isClassic` had
no single authority:

- `main.ts` resolves classicness through `resolveClassicMode()` in
  `core/bootClassic.ts`, which knows the invariant: `mode !== 'classic'
  || urlParams.room` -> false. A room kills classic. So main booted the
  online headhunt session correctly and even logged `classic=false`.
- `gameLoop.ts:109`, `entities.ts:464`, `waveDirector.ts:108` each did
  `const CLASSIC_MODE = urlParams.isClassic` - a raw read of the menu
  pick, captured in a module/ctor const, bypassing `resolveClassicMode`
  entirely. For them the session WAS classic, forever.

Result: `tickEntities` took the classic branch every frame -
`entities.updateDeployableLifecycle(dt, rawDt)` was never called, nor
`updateSpeciesAll`/`updateDeployables`. Pods spawned a visual mesh at
throw time (which is why you SEE the pod) but their sim was never ticked
(which is why it freezes). The diag line and the sim disagreed within
one process - a franken-ruleset.

## The patch layers that kept the class alive

This bug class was *already known* and had been patched piecemeal at
least three times, each patch proof that the root was never fixed:

1. `gameLoop.ts` HUD: `setClassicScore(CLASSIC_MODE && !networkManager.isConnected())`
   with a comment literally describing the trap: "a joined session in the
   same page keeps CLASSIC_MODE true and the readout would linger over
   the online HUD". The HUD got the guard; the lifecycle gates 6 lines
   of architecture away did not.
2. `main.ts` `kickoffNetwork`: `classicBlocksWire = urlParams.mode === 'classic'
   && !urlParams.room` - a THIRD re-implementation of the same invariant,
   for the connect path only.
3. `resolveClassicMode` itself - the authoritative resolver nothing
   outside main.ts consumed.

Four copies of one rule, three of them ad-hoc, and the hottest consumer
(the per-frame entity tick) used the rawest one. Piecemeal patching is
how the bug survived a year: every fix narrowed the visible symptom
surface without touching the duplicated truth.

## The fix (2026-12-18)

One invariant, one place:

- `params.ts` `isClassic` is now `urlParams.mode === 'classic' && !urlParams.room`.
  The getter itself encodes "a room kills classic". It reads live, so a
  same-page join (lobby replaceState to /s/<room> with no reload) flips
  it false the moment the path lands.
- All three capture sites deleted: gameLoop reads `urlParams.isClassic`
  at each use, waveDirector same, entities passes `classicMode: () =>
  urlParams.isClassic` as a thunk into ballField instead of a snapshot
  boolean. Never capture a live ruleset value in a module const.
- The old `&& !isConnected()` HUD guards stay as belt-and-suspenders
  (a mid-join frame can race the replaceState) but are no longer load-bearing.
- Regression test: `params.test.ts` "isClassic: a room kills it even with
  a persisted classic pick", including the same-page-join flip.

## The rule

**A value that can change meaning during the session (ruleset, mode,
room identity) must have exactly one live reader. Module-level
`const X = urlParams.anything` for gameplay rules is a bug by
construction** - the URL and settings are live inputs (switchRoom,
lobby joins, menu picks), and a boot-time copy is a lie the moment any
of them move. If a resolver function exists (`resolveClassicMode`),
either every consumer goes through it or it does not exist - a resolver
nothing consumes is decoration.

Corollary for per-browser bugs: before theorizing about browser engine
internals (occlusion, timers, throttling), diff the *inputs*: localStorage
settings are per-browser and per-origin, and `settings.get` fallbacks in
url getters mean two browsers are two different configs. `diff the
settings, not the engine`.

## Diagnostics that split it

The decisive instrument was the `gates:` row in the Alt+Q dump - per-frame
counters on every branch of the sim path, written into gameLoop simTick /
tickEntities and rendered in diagDump:

```
gates: loop=923 sim=903 tickEnt=899 lcFacade=0 xDemo=0 xBoot=4 xHidOff=0 classic=899 dtZero=0 hidFrame=0 hidden=0
```

`tickEnt=899` climbing with `lcFacade=0` flat and `classic=899` matching
`tickEnt` 1:1 named the exact branch in one dump, ending weeks of gate
theorizing. Lesson: when a pipeline has N early-exit branches and you
cannot repro locally, stop deducing which one fires - count all of them
in production and read one dump. Deduction scales with code reading;
counters scale with one user round-trip.

Supporting evidence trail (all dead ends, kept so nobody re-walks them):
`hidFrame=0`/`hidden=0` ruled out the Brave occlusion-visibility theory
despite `HID` nethist markers (those were real but brief alt-tabs, and
the reconnect-reseat after them worked fine). `dtZero=0` ruled out clock
starvation. `xDemo=0`/`xBoot` ruled out demo-pause and boot-hold. The
BootWarmup post-veil pacing line (p50=16.7ms) proved rAF health. Headless
and headed Brave private-room repros all passed because the repro flow
never carried a persisted `fps-mode=classic` - repro of a settings-dependent
bug requires reproducing the settings, not the browser.
