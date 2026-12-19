# Phantom-seat targeting: deployables firing at empty terrain (2026-12-19)

## Symptom

A deployed hopper (or turret, mortar, CG, loiter, drone) keeps lobbing
fire at one fixed spot of empty terrain. No enemy visible there. It never
stops, never repositions, never retargets.

## Mechanism

The server player roster and the client-rendered world have different
membership epochs:

- A seat's `PlayerState` is created at the join handshake: `isDead=false`,
  positioned at a picked spawn point, perfectly stationary forever.
  Nothing reaps it - keepalive pings keep `lastSeen` fresh, so even an
  abandoned open tab persists indefinitely.
- The client visual for that player only exists after the `playerJoined`
  broadcast, which fires **at the first position report**
  (`joinAnnounced` in PlayerManager).
- A seat that joins but never spawns into the world (menu-idle tab,
  half-completed join, zombie seat from a killed browser) therefore is:
  alive, stationary, targetable - and rendered NOWHERE.

Sensor weapons converging on it read as fire pouring into empty terrain.
Because the phantom never moves, never dies (blasts do hit it, but it
stands there dead or undamaged either way invisible), and never stops
being the nearest foe, the firing is at ONE spot FOREVER.

The in-world predicate already existed as a house pattern -
`(p.isBot || p.hasReceivedPosition)` gates the roster fanout
(MessageHandler), the tick loop (TickLoop), and unbury (roomUnbury).
`sentryFoe`, the deployable targeting gate, never got it. The escort
drone even hand-copied sentryFoe's predicate inline - the same
patch-layer duplication disease as the classic-mode leak
(traps/2026-12-18_classic-mode-leak-frozen-pods.md).

## The fix

One line in `sentryFoe` (deployTicks.ts) - the single funnel every
sensor-guided deployable scans through:

    if (!p.isBot && !p.hasReceivedPosition) {return false;}

The drone's inline copy of the predicate was deleted and routed through
sentryFoe instead. Proximity furniture (mines, pads, heal stations) was
deliberately left alone: dumb triggers are not sensing, and a phantom
interaction there is harmless decor.

## The invariant

**Targetability and renderability must share an epoch.** If a client
can't see it, nothing may shoot it; if nothing may shoot it, the client
must not see it. Any future gate that admits one side without the other
recreates this bug class.

## Test evidence

`tests/scenarios/deployTargeting.test.ts` - 'a never-spawned seat is no
target': a human seat positioned in turret range with
`hasReceivedPosition=false` eats zero turretShots over 80 ticks; flipping
the flag produces fire immediately. Harness note: `pin()` now sets
hasReceivedPosition=true because pinning semantically means placing a
live in-world body - six older tests (hopper/mortar/cg/sentry/loiter/
spider) implicitly depended on that and their local `addAt` helpers got
the same one line.

## Diagnostic lesson

Same lesson as the classic-mode leak, second verse: when the engine
appears to hallucinate, diff the inputs against a sibling system that
gets it right. The roster/tick loops already knew what "in-world" means;
the targeting gate just never asked.
