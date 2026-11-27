// _tools/ambient_routes.mjs - probe the public API surface, one digest
// line for the ambient watch log. Exists because /leaderboard, /demos,
// /stats and friends 404'd in prod for an unknown stretch (the fleet
// matchmaker never forwarded them) and nothing noticed: the soaks only
// exercise the game lane, not the HTTP surface. Any non-200 is a
// REGRESSION - these routes are all supposed to answer.
const HOST = process.argv[2] ?? 'https://play.jprice.app';
const ROUTES = ['leaderboard', 'challenge', 'demos', 'stats', 'ping', 'rooms', 'health'];

const results = [];
for (const r of ROUTES) {
  try {
    const res = await fetch(`${HOST}/${r}`, { signal: AbortSignal.timeout(10000) });
    results.push([r, res.status]);
  } catch {
    results.push([r, 0]);
  }
}
const dead = results.filter(([, s]) => s !== 200);
const detail = results.map(([r, s]) => `${r}:${s}`).join(' ');
console.log(`${new Date().toISOString()} routes ${dead.length > 0 ? 'REGRESSION' : 'ok'} ${detail}`);
