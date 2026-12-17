# WebTransport on anabatic-server (ARM64)

Scope: building the native addon on the A1, wiring the cert, and renewing it.
Context and hosts are in `DEPLOYMENT/readme.md`.

## Why a source build

`@webtransport-bun/webtransport` ships a Rust napi-rs addon. Published prebuilds
cover darwin-arm64, darwin-x64, win32-x64-msvc and linux-x64-gnu. There is no
linux-arm64 prebuild, and the linux-x64-gnu build needs glibc 2.38. Oracle Linux 9
has glibc 2.34, so the x86 Micro cannot load it either. The only working path on the
A1 is to compile.

## Build

On the A1 (`ssh opc@92.5.61.55`):

```
export PATH="$HOME/.cargo/bin:$HOME/.bun/bin:$PATH"
git clone --depth 1 https://github.com/vmeansdev/webtransport-bun ~/webtransport-bun
cd ~/webtransport-bun && bun install
setsid nohup bun run build:native > /tmp/wtbuild.log 2>&1 < /dev/null &
```

- Use the exact upstream commit named by the npm nightly in
  `server_bun/package.json` (the `g<sha>` suffix). JS and native addon are a
  matched pair; do not upgrade one without the other.
- Install the Rust toolchain demanded by `.github/release-toolchain.json`
  (`rustup toolchain install <version>`; 20261215 wanted 1.95.0).
- Build is `bun run build:native` at the repo root. It took about 2 min 34 s on
  the 2-core A1 after dependencies were cached. Use `nice -n 19` during live hours.
- Output: `~/webtransport-bun/crates/native/webtransport-native.linux-arm64-gnu.node`
  (about 7 MB for 20261215).

Install the artifact OUTSIDE `node_modules`, because deploys now run
`bun install --frozen-lockfile` and `node_modules` is disposable:

```
mkdir -p ~/kribes/wt-native
cp ~/webtransport-bun/crates/native/webtransport-native.linux-arm64-gnu.node ~/kribes/wt-native/
```

`~/kribes/.env` and `~/kribes/server.env` must both contain:

```
WEBTRANSPORT_NATIVE_ADDON_PATH=$HOME/kribes/wt-native/webtransport-native.linux-arm64-gnu.node
```

The override is required on 20261215+: the package intentionally refuses
unsupported linux-arm64 auto-discovery before trying `prebuilds`. A local smoke
test must pass before restart:

```
cd ~/kribes/server_bun
WEBTRANSPORT_NATIVE_ADDON_PATH=$HOME/kribes/wt-native/webtransport-native.linux-arm64-gnu.node \
  ~/.bun/bin/bun _wt-smoke.ts
```

`_tools/deploy_server.sh` carries `server_bun/bun.lock` and runs
`bun install --frozen-lockfile` before arming drain. That keeps dependency
updates atomic enough for normal deploys, but the ARM artifact still has to be
built on the A1 first whenever the WT package version changes.

## Cert (self-signed, pinned by hash)

Browsers accept a self-signed WebTransport cert only when the client pins its
SHA-256 (`serverCertificateHashes`). Chrome requires a validity period under 14 days
for that pin. The server advertises the pin at `/wthash`, and the client reads it
from there, so no client-side hash is hand-copied.

```
mkdir -p ~/kribes/certs && cd ~/kribes/certs
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 13 \
  -subj /CN=92.5.61.55 -addext subjectAltName=IP:92.5.61.55 \
  -keyout key.pem -out cert.pem
```

The first cert expires **2026-11-06**. Renew before then:

1. Re-run the command above - **cert AND key together**. Regenerating
   only cert.pem leaves a KeyMismatch and WT silently stays off
   (happened 2026-11-07: renewed cert didn't pair with old key).
   Sanity: `openssl x509 -in cert.pem -pubkey -noout | diff - <(openssl pkey -in key.pem -pubout)`.
2. Restart the fleet: `sudo systemctl restart kribes-fleet.service`.
3. Confirm `/wthash` shows a new `sha256`. The client picks it up on the next load.

`FPS_WT_CERT` and `FPS_WT_KEY` in `~/kribes/server.env` point at these two files.

## Ports

- The WT listener is UDP `9443` on fleet w0. Fleet math is `BASE+1443`
  where `BASE` is the public matchmaker base `8000`, not w0's `FPS_PORT`
  8001. w1/w2 get `FPS_WT_PORT=0` (QUIC can't cross workers).
- Clients dial the port in `/wthash`, which is `FPS_WT_ADVERTISE_PORT` when set,
  otherwise the listener port. On the A1 it is `443`, because the HTTPS origin
  `https://play.jprice.app` only accepts WT on 443.
- Public UDP 443 reaches the listener through the custom iptables NAT rule
  in `anabatic-wt-forward.service`:
  `iptables -t nat -A PREROUTING -i enp0s6 -p udp --dport 443 -j REDIRECT --to-ports 9443`.
  A stale firewalld `443→9444` forward was removed on 2026-12-16; firewalld
  must not own this path. Confirm with
  `sudo iptables -t nat -S PREROUTING | grep -- '--dport 443'`.
  The service is enabled but normally inactive because `RemainAfterExit`
  only matters after it is started; boot or an explicit start should add
  the rule. It is not currently idempotent if the rule already exists.
- Open only UDP 443 on the OCI security list. Do not open 9443 publicly; the forward
  redirects 443 to the local listener. Verified 2026-10-24 with 9443 closed.
- Caddy must not use UDP 443 (HTTP/3 off, see `readme.md`).
- Kernel-level per-source DDoS limits live in `/etc/kribes-ddos.nft`
  (reflection-port drops + 500pps/src burst 100 packets on UDP 443/9444/9898
  in prerouting, before the 443→9443 NAT rewrite,
  30 new-conns/s on TCP 443/8443-8445), loaded by `kribes-ddos.service`.
  The UDP ceiling was raised 2026-12-16 because one WT client measures about
  40pps toward the server and several players/bots behind one NAT can exceed
  300pps without being an attack. The burst bucket is 100 because nft's tiny
  default burst dropped ordinary synchronized QUIC ACK microbursts even when
  the average rate was far below the cap. To reload, build a transactional file with
  `destroy table inet kribes` followed by `include "/etc/kribes-ddos.nft"` and
  apply it with `sudo nft -f`; loading the .nft directly duplicates rules in
  the already-live table.
- Verify from a browser on an https page at the same origin:
  `new WebTransport('https://play.jprice.app:443', {serverCertificateHashes:[{algorithm:'sha-256', value: <hash from /wthash>}]}).ready`
  resolves when the path works.

## Verify

1. `grep -c "failed to start" ~/kribes/server.log` returns 0.
2. `curl https://play.jprice.app/wthash` returns `"enabled":true` and `"port":443`.
3. `ss -ulpn | grep 9443` shows bun bound to UDP 9443.
4. In the client, the diagnostics line reads `tier: wt`. The tier log line is
   `[NetTiers] tier: WebTransport`. Watch for `wt session flapped` after a join.

## Known failure modes

- `Native addon not loaded` with `unsupported platform linux-arm64`: the
  `WEBTRANSPORT_NATIVE_ADDON_PATH` override is missing from the process env, or
  the stable `~/kribes/wt-native` artifact does not exist. With `GLIBC_2.38 not
  found`, the wrong prebuild was loaded.
- `Connection lost` right after connect, then `tier benched for 30s`: usually a
  session token reject (close 1008). That is an application reject, not a
  transport failure. It is tracked as a client fix in `readme.md`, Known issues.
- `E_SESSION_CLOSED` in the log: normal when a client closes. It is swallowed in
  `WtServer.ts`.
