/** stateholder.ts - the dev-watch blob role as a standalone process.
 *  restartheal spawns this instead of hosting the holder in-proc: the
 *  in-proc holder shares an event loop with puppeteer + the probe,
 *  which the handoff-conviction work is actively discriminating. */
let blob: unknown = null;
let puts = 0;
let gets = 0;
const srv = Bun.serve({
  port: process.env.HOLDER_PORT ? Number(process.env.HOLDER_PORT) : 0,
  hostname: '127.0.0.1',
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === '/state' && req.method === 'PUT') {
      blob = await req.json();
      puts += 1;
      console.log(`PUT #${puts} bytes=${JSON.stringify(blob).length}`);
      return new Response('ok');
    }
    if (url.pathname === '/state') {
      gets += 1;
      console.log(`GET #${gets} blob=${blob ? 'present' : 'empty'}`);
      return blob
        ? new Response(JSON.stringify(blob), { headers: { 'Content-Type': 'application/json' } })
        : new Response('empty', { status: 204 });
    }
    if (url.pathname === '/stats') {return new Response(JSON.stringify({ puts, gets, has: blob !== null }));}
    return new Response('nope', { status: 404 });
  },
});
console.log(`HOLDER_PORT=${srv.port}`);
