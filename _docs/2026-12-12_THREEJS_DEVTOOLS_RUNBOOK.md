# threejs-devtools-mcp runbook (operational 2026-12-12)

Live interrogation of a running Anabatic scene: objects, materials, shaders,
GPU memory, leak census, scene diffs. Replaces guessing from dumps with
direct object-level answers.

## Setup (per session, ~1 min)

1. The MCP server `threejs-devtools` is installed org-wide (stdio, `npx -y threejs-devtools-mcp`).
   First call in a session may take minutes (npx cold download) - retry, it warms.
2. Point the proxy at the preview build: call `set_dev_url` with `http://localhost:5500`.
3. **PORT COLLISION GOTCHA**: a brave/chrome instance on this machine owns
   `127.0.0.1:9222` (remote debugging). The MCP proxy binds `0.0.0.0:9222` and
   loses loopback to it. Reach the proxy via the LAN IP instead:
   `http://100.94.14.100:9222/` (machine IP - check `ipconfig` if it changes).
   Verify: `curl http://<lanip>:9222/` returns the Anabatic HTML.
4. Launch a probe browser THROUGH THE PROXY (bridge injects into the HTML):
   `chrome --headless=new --user-data-dir=C:/TEMP/_WEB/tdtprofile "http://<lanip>:9222/"`
   Wait ~15s for load. Verify with `bridge_status` (should say connected).
5. Interrogate: `memory_stats`, `dispose_check` (leak census), `scene_tree`,
   `scene_diff` (snapshot/diff over time), `object_details`, `shader_source`,
   `perf_monitor`, `run_js` (arbitrary eval in page - not recorded).

## Notes

- The bridge captures the renderer only if the page loads AFTER the proxy is
  pointed - refresh the probe tab if tools say "scene not found".
- Only the latest tab is active; close extras (bridge_status warns on multiples).
- The probe instance is a second game client - it joins the match as a player.
  Use ?bot or spectator params if a passive observer is wanted.
- Screenshots/texture previews save to a screenshots/ folder in the project.
- `dispose_check` semantics: "orphaned" = renderer-tracked but not in scene -
  pooled-but-parked resources read as orphans, so interpret against pool
  knowledge; a RISING orphan count across play is the leak signal, not the
  static count.
