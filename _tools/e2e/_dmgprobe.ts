// Online direct-hit double-paint probe v3: pin the player 4m in front of
// a bot, fire discs with real fire-input pulsing, capture __dmglog paints
// AND __hitvisEvent stamp/confirm stream for correlation.
import { launchClient, closeClient } from './browser.ts';

const c = await launchClient('http://localhost:5400/?room=dmgprobe&bots=4&map=rimrock',
  { preload: "localStorage.setItem('fps-autoq','false')" });
try {
  await c.waitFor('window.__test && window.__test.networkManager && window.__test.networkManager.isConnected()', 90000);
  await c.waitFor('window.__test.world.remotePlayers.entities.size >= 1', 30000);
  await new Promise((r) => setTimeout(r, 2000));
  await c.page.evaluate(() => {
    (window as any).__dmglog = [];
    (window as any).__hv = [];
    (window as any).__hitvisEvent = (e: any) => { (window as any).__hv.push({ ...e, t: Math.round(e.t) }); };
  });

  for (let shot = 0; shot < 20; shot++) {
    await c.page.evaluate(() => {
      const t = (window as any).__test;
      const p = t.player;
      const es = [...t.world.remotePlayers.entities.values()];
      // nearest living bot
      let b = null; let bd = Infinity;
      for (const e of es) { if (e.isDead) continue; const d = e.position.distanceToSquared(p.pos); if (d < bd) { bd = d; b = e; } }
      if (!b) {return;}
      // pin 4m in front of the bot, re-pin EVERY shot so knockback never separates us
      const px = b.position.x, pz = b.position.z + 10;
      const ph = t.terrain.getHeight(px, pz);
      p.pos.set(px, ph + 1, pz);
      p.vel.set(0, 0, 0);
      const dx = b.position.x - p.pos.x;
      const dy = (b.position.y - 0.6) - (p.pos.y + 1.5);
      const dz = b.position.z - p.pos.z;
      p.yaw = Math.atan2(dx, dz);
      p.pitch = Math.atan2(dy, Math.hypot(dx, dz));
      p.input.mouseHeld = true;
      p.input.firePending = true;
      p.input.fireAt = performance.now();
      p.input.needsRelease = false;
    });
    await new Promise((r) => setTimeout(r, 250));
    await c.page.evaluate(() => { (window as any).__test.player.input.mouseHeld = false; });
    await new Promise((r) => setTimeout(r, 550));
  }
  await new Promise((r) => setTimeout(r, 3000));

  const out = await c.page.evaluate(() => {
    const log = (window as any).__dmglog ?? [];
    const hv = (window as any).__hv ?? [];
    const pairs = [];
    for (let i = 0; i < log.length; i++) {
      for (let j = i + 1; j < log.length; j++) {
        const a = log[i], b = log[j];
        if (b.t - a.t > 400) {break;}
        const d = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
        if (d < 3.5) {pairs.push({ dmgA: +a.dmg.toFixed(1), colA: a.color, dmgB: +b.dmg.toFixed(1), colB: b.color, d: +d.toFixed(2), gapMs: Math.round(b.t - a.t) });}
      }
    }
    return JSON.stringify({
      total: log.length,
      entries: log.map((l: any) => ({ dmg: +l.dmg.toFixed(1), col: l.color, t: Math.round(l.t) })).slice(0, 60),
      pairCount: pairs.length, pairs: pairs.slice(0, 12),
      hv: hv.slice(0, 60),
    });
  });
  console.log('RESULT:', out);
} finally { await closeClient(c); }
