# 2026-11-26 - UDP lane unlock on the electrobun native shell

Scope: the volatile datagram lane (position/input/shot claims up, tick frames
down) for the native-shell client. Started from "how much work to unlock UDP
on the electrobun client" - the answer was "mostly built already", but live
verification exposed four independent gaps, any one of which was fatal. All
fixed and verified end-to-end the same evening.

## Architecture recap (all pre-existing)

- **Server** (`server_bun/src/UdpLane.ts`): one datagram socket
  (`FPS_UDP_PORT=9898`), sessions bind by a 16-byte token issued in
  `gameState.udp`. Token-keyed, rate-capped (200/s/addr), staleness-fallback
  to ws after 2.5s of silence. Datagrams feed the same trusted binary
  dispatch as ws frames - the lane cannot mint sessions or mutate state.
- **Shell** (`native/src/bun/index.ts`): loopback ws-to-UDP relay inside the
  electrobun main process. Page datagrams go out as raw UDP to the box;
  inbound datagrams return over the same ws. The shell stamps `?shim=<port>`
  on the boot URL so the client knows the relay exists.
- **Client** (`client/src/networking/udpLane.ts`): adopts when gameState
  carries `udp:{token,port}`; volatile binary frames reroute through the
  shim while the reliable lane (session, events) stays on ws/wt.
- NSG ingress for UDP 9898 was in place since 2026-10-27.

## The four gaps (each independently fatal)

### 1. Chromium hard-blocks the loopback dial

`ws://127.0.0.1` from a public-https origin fails outright with
`ERR_BLOCKED_BY_LOCAL_NETWORK_ACCESS_CHECKS` - no permission prompt, no
fallback. WebView2 is Chromium, so the shell's shim could never connect.
Observed firsthand in a headless probe: the dial only succeeded with
`--disable-features=LocalNetworkAccessChecks`.

Fix: the flag added to `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` in
`native/_run_prod.bat` (commit `3996acf1`). Accepted risk: widens loopback
access for anything the webview loads - fine while the shell only loads
anabatic.gg; do not browse arbitrary sites in it.

### 2. dist was an October 29 build predating the shim logic

The deepest gap, and invisible until CDP inspection showed the boot URL
never carried `?shim` at all. `_build.bat` ran `hutch run build` - which
produces the **stable installer** tree (self-extracting stub requiring its
`.installer` folder; running it bare shows "installer package is
incomplete") - and then copied `build/dev-win-x64` into `dist/`. Since the
dev tree was never rebuilt by that command, dist silently stayed an
October 29 binary - before the relay/shim feature existed.

Fix: `_build.bat` now calls `hutch electrobun build` (the dev portable
layout) via the full per-user path, and dist was refreshed from a real
build (commit `5e58dfad`).

### 3. Zombie relays exhaust the port scan

Killing `launcher.exe` orphans the bun relay child. Each dead shell left
its relay listening; the scan range is only 5 ports (8787-8791), so after
a handful of launches every port was squatted, the scan exhausted, and the
shell stamped nothing - silently. Observed live: 4 orphaned relays from 4
different pids.

Fix: before binding, the shell probes a squatted port; a responder that
answers the relay banner IS a working relay (same target lane) and gets
adopted instead of treated as lost (commit `5e58dfad`). Effectively one
machine-wide relay, first launcher wins.

### 4. Relay bound 0.0.0.0

Anyone on the LAN could have driven datagrams through the relay or forged
inbound frames toward the page. Found via netstat during the best-practices
pass. Fix: `hostname: "127.0.0.1"` on the relay listener (commit `5e58dfad`).

## Client-side hardening (deployed)

`client/src/networking/udpLane.ts` now captures the `?shim` stamp at
module-init time into sessionStorage (commits `c274ac3f` + predecessor).
Motivation: room navigation rebuilds the query string, and the first fix
attempt persisted inside `adopt()` - which only runs after navigation, a
chicken-and-egg that left the storage null (verified via CDP:
`fps-shim` absent). Deployed to anabatic.gg (version.txt stamp
`1795722941`). Later inspection showed `/pub/` navigation does preserve
unknown params, so this is belt-and-suspenders - harmless either way.

## Verification evidence

- **tcpdump on the prod box** (`sudo tcpdump -i any -n udp port 9898`):
  datagrams flowing in both directions between the home IP and
  10.0.0.68:9898 at full rate - client claims in (~50-70B), server tick
  frames out (~225-315B, matching tick cadence). Captured twice: once with
  a hand-baked shim URL, once with the shell self-stamping.
- **CDP inspection of the live shell** (webview carries
  `--remote-debugging-port` in test launches): final state shows the room
  URL carrying `&shim=8787` with zero hand-holding, loopback dial OPEN,
  relay bound on `127.0.0.1:8787` only.
- The diagnostic tier label to watch in-game: `wt+udp` (or `ws+udp`) in
  the Alt+Q dump.

## Best-practices research notes

- Electrobun's own RPC transport is itself a loopback websocket
  (encrypted, ports 50000+) - the pattern is idiomatic for the framework,
  not exotic. Their hardening history (issue #518: unauthenticated upgrade,
  all-interfaces bind, 500MB payload cap) is exactly the trap list for
  loopback relays; the relay now matches on the points that matter for a
  trustless volatile lane.
- The lane is safe by design regardless of relay misuse: datagrams carry
  only already-untrusted game frames - token-bound, rate-capped,
  server-validated, session-minting impossible.
- Not done (rejected as unjustified rework): migrating volatile frames to
  electrobun's native RPC bridge. JSON-ish RPC serialization overhead on a
  20-60Hz binary path, while the measured result - full-rate datagram flow
  - is already achieved.

## Open items

- Loss/reorder behavior of UDP vs the wt lane under real play is
  unmeasured - the first real match on `wt+udp` is the test. Watch
  `loss:`/`jitter:` in Alt+Q vs browser sessions.
- The zombie-relay lifecycle is mitigated (probe-reuse) but the orphaning
  itself remains: killing launcher.exe still leaves the bun child. Benign
  now, since the orphan IS the reusable relay; documented here so nobody
  "fixes" the reuse by accident.
- `_run_test.bat` (autopilot + remote-debugging-port harness used for this
  verification) was deliberately not committed - recreate from this doc if
  needed: `_run_prod.bat` with `FULLSCREEN=0`,
  `--remote-debugging-port=<free>` appended to the WebView2 flags, and
  `CLIENT_URL` carrying `?autopilot=1`.
