// Netbot soak runner - connects N headless bots to a LIVE server over real
// WebSockets with simulated WAN conditions, lets them fight, then prints
// per-bot + aggregate telemetry. The assertions a soak can honestly make:
// zero shotRejected (every claim a legit client sends should resolve),
// damage actually applied, corrections not storming.
//
//   bun tools/netbot/soak.ts --url ws://127.0.0.1:7777/ws --bots 6 \
//       --seconds 60 --ping 60 --jitter 120 --loss 0.01 [--hop-every 30000]

import { LatencyLink } from './latency.ts';
import { NetClient } from './netClient.ts';
import { NetBot } from './bot.ts';
import { BOT_LOADOUTS, botClassForLoadout } from '../../shared/botLoadouts.ts';

function arg<T>(name: string, def: T, parse: (s: string) => T): T {
  const i = process.argv.indexOf(name);
  return i !== -1 && process.argv[i + 1] ? parse(process.argv[i + 1]) : def;
}
const num = (s: string) => Number(s);

const URL_ = arg('--url', 'ws://127.0.0.1:7777/ws', String);
const BOTS = arg('--bots', 6, num);
const SECONDS = arg('--seconds', 60, num);
const PING = arg('--ping', 60, num);
const JITTER = arg('--jitter', 120, num);
const LOSS = arg('--loss', 0.01, num);
const HOP_EVERY = arg('--hop-every', 0, num);
const DROP_EVERY = arg('--drop-every', 0, num);
const ROOM = arg('--room', '', String);
const MODE = arg('--mode', '', String);
const ROOMPASS = arg('--roompass', process.env.FPS_BOTLAB_PASSWORD ?? '', String) || undefined;
const STAGGER = arg('--stagger', 50, num);
const REPORT_EVERY = arg('--report-every', 0, num);
const RECONNECT = arg('--reconnect', 1, num) !== 0;
// Intentional always-on harnesses are detached by design. The marker makes
// that ownership explicit so the repo zombie sweep does not reap them as
// accidental orphans while still reaping ordinary transient soak debris.
const PERSISTENT = process.argv.includes('--persistent');
const TARGET = process.argv.includes('--target');
const SKIER = process.argv.includes('--skier');
const MOVER = process.argv.includes('--mover');
const TRANSPORT_RAW = arg('--transport', 'ws', String);
const TRANSPORT: 'ws' | 'wt' | 'wt-nobin' | 'udp' = TRANSPORT_RAW === 'wt' || TRANSPORT_RAW === 'wt-nobin' || TRANSPORT_RAW === 'udp' ? TRANSPORT_RAW : 'ws';

console.log(`netbot soak: ${BOTS} bots → ${URL_} for ${SECONDS}s (ping=${PING}ms jitter=${JITTER}ms loss=${LOSS} net=${TRANSPORT}${PERSISTENT ? ' persistent' : ''}${ROOM ? ` room=${ROOM}/${MODE}` : ''})`);

// Unique ids per run - the server pins each playerId to an HMAC identity
// token permanently (anti-impersonation), so reusing netbot_N across runs
// gets 'Player ID claimed' rejections. A browser survives this because
// localStorage keeps the token; a soak gets a fresh tag.
// Process-unique even when several one-bot harness processes start in the
// same millisecond; player ids are global across the server.
const RUN_TAG = `${process.pid.toString(36)}${Date.now().toString(36)}`;
const bots: { nc: NetClient; bot: NetBot }[] = [];
for (let i = 0; i < BOTS; i++) {
  const lo = BOT_LOADOUTS[i % BOT_LOADOUTS.length]!;
  const nc = new NetClient(URL_, `nb${RUN_TAG}_${i}`, new LatencyLink({ pingMs: PING, jitterMs: JITTER, lossRate: LOSS }), { ...(ROOM ? { room: ROOM, mode: MODE } : {}), armorClass: botClassForLoadout(lo), name: `NETBOT-${i}`, transport: TRANSPORT, roomPassword: ROOMPASS });
  const bot = new NetBot(nc, { hopEveryMs: HOP_EVERY > 0 ? HOP_EVERY : undefined, dropEveryMs: DROP_EVERY > 0 ? DROP_EVERY : undefined, loadout: lo, target: TARGET, skier: SKIER, mover: MOVER });
  bots.push({ nc, bot });
}

// Staggered connects - a simultaneous handshake burst over a shared
// tunnel/loopback dropped joins entirely in live testing (sockets open,
// no gameState ever). The bun test staggers for the same reason.
for (const b of bots) {
  // Backoff, not a fixed 2s: the worker join throttle is 20/min/IP, so a
  //  hot retry loop against a rate-limited reject self-starves the bucket
  //  forever (each attempt spends the budget the window would refill).
  let fails = 0;
  for (;;) {
    try {
      await b.nc.connect();
      break;
    } catch (error) {
      if (!RECONNECT) {throw error;}
      fails += 1;
      const waitMs = Math.min(2000 * 2 ** Math.min(fails - 1, 4), 30_000);
      console.log(`netbot ${b.nc.id} initial connect failed: ${error instanceof Error ? error.message : String(error)} - retrying in ${waitMs / 1000}s`);
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
  if (STAGGER > 0) {await new Promise((r) => setTimeout(r, STAGGER));}
}
console.log('all bots joined');
for (const b of bots) {b.bot.start();}

// Persistent harnesses must survive transient socket death: the bot's
// intervals keep running while NetClient re-handshakes with its session
// token, and gameplay sends stay gated until the fresh gameState lands.
const reconnecting = new Set<string>();
const rejoinFails = new Map<string, number>();
const rejoinBackoffUntil = new Map<string, number>();
const reconnectTimer = RECONNECT ? setInterval(() => {
  for (const { nc } of bots) {
    if (!nc.closed && nc.tickStarved(Date.now(), 5000)) {
      console.log(`netbot ${nc.id} tick-starved - forcing reconnect`);
      nc.close();
    }
    if (!nc.closed || reconnecting.has(nc.id)) {continue;}
    reconnecting.add(nc.id);
    const priorClose = nc.closeInfo;
    // Same throttle-aware backoff as the initial connect: hold the bot out
    //  of the rotation while the join bucket refills instead of hammering it.
    const fails = rejoinFails.get(nc.id) ?? 0;
    if (fails > 0) {
      reconnecting.delete(nc.id);
      if (Date.now() - (rejoinBackoffUntil.get(nc.id) ?? 0) < 0) {continue;}
    }
    void nc.connect()
      .then(() => { console.log(`netbot ${nc.id} rejoined after ${priorClose}`); rejoinFails.delete(nc.id); })
      .catch((error: unknown) => {
        const n = (rejoinFails.get(nc.id) ?? 0) + 1;
        rejoinFails.set(nc.id, n);
        const waitMs = Math.min(2000 * 2 ** Math.min(n - 1, 4), 30_000);
        rejoinBackoffUntil.set(nc.id, Date.now() + waitMs);
        console.log(`netbot ${nc.id} rejoin failed: ${error instanceof Error ? error.message : String(error)} - backing off ${waitMs / 1000}s`);
      })
      .finally(() => reconnecting.delete(nc.id));
  }
}, 2000) : null;

const reportTimer = REPORT_EVERY > 0 ? setInterval(() => {
  const parts = bots.map(({ nc }) => {
    const t = nc.tel;
    const rejects = [...t.rejects.values()].reduce((a, n) => a + n, 0);
    const ms = (v: number | undefined): string => v === undefined ? '-' : String(Math.round(v));
    const st = nc.wtStats();
    const dg = st?.datagrams as { droppedIncoming?: number; lostOutgoing?: number; expiredIncoming?: number; expiredOutgoing?: number } | undefined;
    const wt = st ? ` dg=${dg?.droppedIncoming ?? '-'}/${dg?.lostOutgoing ?? '-'}/${dg?.expiredIncoming ?? '-'}/${dg?.expiredOutgoing ?? '-'} pl=${typeof st.packetsLost === 'number' ? st.packetsLost : '-'}/${typeof st.packetsSent === 'number' ? st.packetsSent : '-'} srtt=${ms(st.smoothedRtt as number | undefined)}` : '';
    const udp = t.udpRx + t.udpTx > 0 ? ` udp=${t.udpRx}/${t.udpTx}` : '';
    return `${nc.id.slice(-2)} sh=${t.shots} hit=${t.hitsDealt}/${t.hitsTaken} kd=${t.kills}/${t.deaths} rej=${rejects} corr=${t.corrections} tick=${t.ticks} tg=${t.tickGaps}/${t.tickGapMax}+${t.tickReorders} ag=${t.tickArriveGaps.join('/')}|${Math.round(t.tickArriveGapMax)}${wt}${udp} rtt=${Math.round(nc.pingMs)}/${ms(nc.srvPingMs)} clk=${ms(nc.clockOffsetMs)} smp=${ms(nc.clockSampleMs)} bias=${ms(nc.clockBiasMs)}/${nc.clockBiasStreak} pc=${t.pingRx}/${t.srvPingRx}/${nc.clockStaleDrops} xp=${t.paintPaints}/${t.paintTx}/${t.paintWidMiss} mk=${t.moveKeysRx ?? 0} sm=B${(t.smoothBotN ?? 0) > 0 ? ((t.smoothBotLat ?? 0) / (t.smoothBotN ?? 1)).toFixed(2) : "-"}/H${(t.smoothHumN ?? 0) > 0 ? ((t.smoothHumLat ?? 0) / (t.smoothHumN ?? 1)).toFixed(2) : "-"}/o${t.smoothOver10 ?? 0}${nc.closed ? ' CLOSED' : ''}`;
  });
  console.log(`[netbot-report ${new Date().toISOString()}] ${parts.join(' | ')}`);
}, REPORT_EVERY * 1000) : null;

await new Promise((r) => setTimeout(r, SECONDS * 1000));

if (reconnectTimer) {clearInterval(reconnectTimer);}
if (reportTimer) {clearInterval(reportTimer);}
for (const b of bots) { b.bot.stop(); b.nc.close(); }
await new Promise((r) => setTimeout(r, 300)); // let the last wire events land

let fails = 0;
console.log('\n=== per-bot ===');
for (const { nc } of bots) {
  const t = nc.tel;
  const rejects = [...t.rejects.entries()].map(([r, n]) => `${r}:${n}`).join(' ') || 'none';
  const blocked = [...t.fireBlocked.entries()].map(([r, n]) => `${r}:${n}`).join(' ') || 'none';
  console.log(`${nc.id}: shots=${t.shots} claims=${t.claims} dealt=${t.hitsDealt} taken=${t.hitsTaken} ` +
    `intent=${t.fireIntents} blocked=[${blocked}] ` +
    `k/d=${t.kills}/${t.deaths} rejects=[${rejects}] corr=${t.corrections} dedup=${t.dedupDrops} ` +
    `hops=${t.hops} gs=${t.gameStates} tickGaps=${t.tickGaps}/${t.tickGapMax} tickReorders=${t.tickReorders} rtt=${nc.pingMs}ms${nc.closed ? ` CLOSED[${nc.closeInfo}]` : ''}`);
  // 'shooter dead' is a legal verdict, not wire loss - the fire intent
  // races the death edge under jitter (same exclusion as bigSoak/harshWan).
  const totalRejects = [...t.rejects.entries()]
    .filter(([r]) => !r.endsWith('shooter dead'))
    .reduce((a, [, n]) => a + n, 0);
  if (totalRejects > 0) {fails++;}
}
const totShots = bots.reduce((a, b) => a + b.nc.tel.shots, 0);
const totDealt = bots.reduce((a, b) => a + b.nc.tel.hitsDealt, 0);
const totKills = bots.reduce((a, b) => a + b.nc.tel.kills, 0);
console.log(`\n=== totals === shots=${totShots} hitsDealt=${totDealt} kills=${totKills}`);
if (!TARGET && totDealt === 0) { console.log('FAIL: no damage applied at all'); fails++; }
if (fails) { console.log(`FAIL: ${fails} check(s) failed`); process.exit(1); }
console.log('PASS');
process.exit(0);
