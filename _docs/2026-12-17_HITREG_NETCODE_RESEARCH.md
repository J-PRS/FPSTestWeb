# Hit registration / lag compensation research - 2026-12-17

Scope: primary/high-trust netcode sources for Anabatic's exact spec: WYSIWYG LAN-feel shooting, what you see you hit you hit, what you see you missed you missed, favor the shooter, victim-behind-cover fallout accepted because the game is mostly open field.

## Executive conclusion

The industry-correct target is not "trust the client's hit claim". It is:

1. Server stays authoritative over damage.
2. The client sends enough timing/view evidence for the server to reconstruct exactly what the shooter rendered.
3. The server rewinds victim hitboxes to that same rendered epoch and tests server-owned collision there.
4. Projectile weapons rewind by projectile impact epoch, not instant fire epoch; the shell's age belongs to the projectile, the victim rewind belongs to the victim-render epoch at the visible contact.
5. Anti-cheat uses plausibility envelopes and bounded history, not false precision. A server can validate reachability and timestamp sanity while still accepting correct painted contacts even when its own replicated shell arc diverged slightly.

For Anabatic that means the important invariant is: the same victim render epoch that generated the pixels on the shooter screen must be the victim epoch used for validation. Inferring that epoch from ping/jitter/averages is not good enough for moving victims.

## Source findings

### Valve/Source: the canonical server rewind model

Valve's original Source networking paper describes authoritative server snapshots, client input delay, interpolation, and lag compensation as one system. Its rewind procedure explicitly accounts for both connection latency and the interpolation amount the client was using when the command was created, executes weapon logic against those backward-moved targets, then restores current positions.

Source: <https://developer.valvesoftware.com/wiki/Latency_Compensating_Methods_in_Client/Server_In-game_Protocol_Design_and_Optimization>

Consequences:

- Rewind is server-side validation, not client authority.
- The rewind target is the world state the client saw, not merely `serverNow - rtt/2`.
- Interpolation delay is part of the visible epoch and must not be omitted or double-counted.
- Hitboxes/history must be bounded, and entities must be restored after the query.

### Netick: use the exact visual interpolation tuple

Netick's lag compensation documentation is the clearest modern statement of correct-by-design WYSIWYG validation: hit queries resolve against the same `(From, To, Alpha)` snapshot interpolation triple used for visual interpolation, so the world queried is the world the player saw. Its docs also state the standard trust boundary: never trust a bare client hit claim; rewind and validate server-side.

Sources:

- <https://netick.net/docs/2/articles/lag-compensation>
- <https://netick.net/docs/2/api/Netick.Unity.Pro.LagCompensation>

Consequences:

- Best-in-class systems do not approximate the rendered victim epoch from network averages.
- The visual pipeline itself must export the epoch evidence used by validation.
- Our scalar `viewLagMs` is a minimal approximation of this model. The eventual stronger form is exact snapshot pair + alpha.

### Colyseus: one shared render-time timeline, do not mix timelines

Colyseus' lag-compensation docs say inputs carry a render-time stamp representing the client's view of the world. The render buffer used by the client and the rewind term used by the server must come from one source. Its determinism docs specifically warn that rewind must go to the acting client's render time, not server-now, and that mismatches arise when snapshot and reckoning timelines are mixed. Its hitscan guidance describes effective rewind distance as roughly `renderDelay + RTT + one tick`, but treats that as composition guidance, not something to infer independently twice.

Sources:

- <https://docs.colyseus.io/netcode/lag-compensation>
- <https://docs.colyseus.io/netcode/client-prediction>
- <https://docs.colyseus.io/netcode/determinism>

Consequences:

- Timestamp semantics must be explicit: is it wall time, render epoch, snapshot epoch, or extrapolated reckon epoch?
- The bug we fixed was exactly this class: our `pt` was the paint wall instant while victim validation needed the rendered victim epoch.
- A scalar is acceptable only if it is measured at the exact paint instant and is the same quantity the renderer actually used.

### Unity Netcode: rewind is the recommended server validation method

Unity's server-rewind documentation recommends server-side rewind for exactly the predicted-self/interpolated-remote problem: remotes are seen on an older timeline, and the server validates inputs against history rather than forcing players to lead by latency. Its hitscan sample also calls out rendering/interpolation delay details explicitly instead of treating ping as the whole answer.

Sources:

- <https://docs.unity3d.com/Packages/com.unity.netcode@7.3/manual/server-rewind.html>
- <https://github.com/Unity-Technologies/EntityComponentSystemSamples/blob/master/NetcodeSamples/Assets/Samples/HelloNetcode/2_Intermediate/03_HitScanWeapon/ShootingSystem.cs>

Consequences:

- Server rewind is not a hack or an over-trust compromise; it is the mainstream authoritative design.
- History windows are implementation policy. The exact visible epoch still matters more than the nominal cap.

### VALORANT/Riot: favor-the-shooter is server rewinding plus bounded caps

Riot's public netcode material describes remote visibility as network lag + interpolation/render buffering and explains how shots are processed against what the shooter currently has rendered. Its numerical caps are tuned for tactical-shooter corner play. Those caps are victim-protection policy, not universal physics. Under JP's explicit spec, the cap exists only as an anti-cheat history bound, not as a victim-cover fairness dial.

Sources:

- <https://technology.riotgames.com/news/peeking-valorants-netcode>
- <https://playvalorant.com/en-us/news/game-updates/04-on-peeker-s-advantage-ranked/>
- <https://playvalorant.com/en-us/news/game-updates/valorant-gameplay-consistency-update-2/>

Consequences:

- We keep a sanity/history cap for forged timestamps and memory bounds.
- We do not intentionally reject correct painted hits merely because the victim has since reached cover.

### Projectiles: different from hitscan; impact epoch matters

MechWarrior Online's netcode writeup states the key distinction directly: projectile weapons are not instant rays, because the victim can move while the shell is in flight and because players intentionally lead targets. Rewinding victims to fire time as if the projectile were hitscan is wrong. The desired compensation instead makes the projectile simulation and victim state line up at the time of impact/contact.

ARMAJET's projectile writeup describes deterministic projectile payloads: instigator, weapon, firing time, origin, direction/power. Clients predict presentation; the server simulates/decides damage. Its stated rewind composition separates input queue delay, interpolation/back-time, client latency, and firing delay rather than treating them as one blur.

Sources:

- <https://www.gamedeveloper.com/programming/why-making-multiplayer-games-is-hard-lag-compensating-weapons-in-mechwarrior-online>
- <https://medium.com/@geretti/netcode-series-part-4-projectiles-96427ac53633>

Consequences:

- Fire time and impact time are separate epochs.
- `paintTime` is the wall instant when the shell visibly connected.
- `victimRenderEpoch = paintTime + victimViewLag` is separate again: it names which victim sample the shooter saw at that paint instant.
- Projectile age validation should use shell/paint wall time; victim rewind should use the victim-render epoch. Mixing them was the defect.

## Concrete design answers

### 1. Correct-by-design WYSIWYG registration

The server should validate against a reconstruction of the shooter's rendered victim, with these inputs:

- shooter paint/contact wall instant;
- victim render staleness at that instant;
- victim identity and preferably exact shot id;
- server-owned victim history;
- server-owned shell identity and age/history where available.

It should not use a bare client hit claim as proof. Painted evidence can resolve ambiguity and rescue diverged replicated arcs only inside anti-cheat reachability bounds.

### 2. How timings compose

For projectiles, keep these separate:

- `tFire`: server-authoritative shell creation epoch;
- `tPaint`: wall time at which the painted contact occurred on the shooter;
- `lagVictim(tPaint)`: how stale the victim render sample was when painted;
- `victimEpoch = tPaint + lagVictim` in backwards-time terms;
- `flightAge`: elapsed shell lifetime at `tPaint`, used only to validate shell plausibility.

Do not double-count:

- interpolation delay is already inside victim render staleness;
- one-way latency is already reflected in the snapshot stream arrival and render buffer if measured at the victim entity;
- projectile flight time is not victim latency and must not be subtracted from victim rewind;
- server queueing is already part of when the paint report arrives, not part of what was rendered.

### 3. Projectiles vs hitscan

- Hitscan: fire and contact are the same gameplay instant; rewind victims to the shooter's rendered epoch at fire.
- Projectile: shell flight is real gameplay. Validate shell age/plausibility by fire-to-impact elapsed time, but validate victim position at the impact/paint epoch rendered by the shooter.
- Projectile nudge/forward prediction is a presentation/simulation alignment tool, not a substitute for victim-epoch validation.

### 4. Accepted anti-cheat bounds

Accepted bounds across the primary sources:

- server-owned bounded history;
- timestamp sanity and monotonic/plausible age;
- victim alive and targetable at the rewound epoch;
- shooter capable of firing that shell at that time;
- shell and victim positions reachable under known movement/projectile envelopes;
- static geometry never rewound;
- no acceptance of impossible superspeed/teleport claims;
- redundancy/duplicate suppression so repeated evidence cannot pay twice.

For Anabatic's explicit favor-shooter spec, the cap should be generous enough not to reject legitimate rendered epochs. Its purpose is forged-evidence containment, not victim protection.

### 5. Concrete implementation direction for Anabatic

Already implemented in this batch:

- exact paint reports now carry `viewLagMs` in the spare wire byte;
- server validation uses `paintVictimBackMs(pt, viewLagMs, fallback)` in projectile live, late-report, reachability, and beam anchor validation;
- shell age remains based on paint wall time, while victim rewind uses the rendered victim epoch;
- adoption is observable through `shot.viewLagN`, `shot.viewLagMissing`, and average lag counters.

Next correct-by-design upgrades, in order:

1. Measure production adoption: painted reports should overwhelmingly carry nonzero `viewLagMs`; missing should trend to zero.
2. Compare paint outcomes: `paintRefuseOwn` should collapse for legitimate shots; `paintRescueLive` should fire only when server replication truly diverged, not as the normal path.
3. Replace scalar `viewLagMs` with exact render snapshot evidence (`fromTick`, `toTick`, `alpha` or wire-equivalent) once the current invariant is proven in live traffic.
4. Separate measurement axes in hitvis permanently: shell replication error, victim render epoch error, victim rewind availability, transport ordering artifacts.
5. Keep caps/anti-cheat reachability, but tune them around measured legitimate distributions rather than victim-cover policy.

## Verdict for the current patch

The `viewLagMs` patch is the correct minimal architecture step. It does not yet implement Netick's full exact `(From, To, Alpha)` reconstruction, but it fixes the identified category error: validation no longer confuses the shell/paint wall instant with the victim-render epoch. This is exactly the direction supported by Valve, Netick, Colyseus, Unity, Riot, and projectile-netcode literature.
