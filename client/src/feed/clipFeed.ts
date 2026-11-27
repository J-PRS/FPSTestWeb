// Clip feed - TikTok-style fullscreen replay of the best-shots queue.
// One clip fills the screen; wheel / ↑↓ / swipe moves, space pauses.
// Entry: the /clips route (feedMode.on) or a ?feed flag on dev hosts.
// The world underneath is the normal offline boot - playback reuses the
// production demo-lifecycle wiring; this module is only the chrome + queue.

import type { DemoManager } from '../demo/index.js';
import type { CoolShotEntry } from '../demo/coolShots.js';
import type { DemoFile } from '../demo/types.js';
import { feedMode } from './feedMode.js';
import { ChildLogger } from '../core/Logger.js';
import type { HUD } from '../ui/hud.js';

const logger = new ChildLogger('ClipFeed');

interface FeedDeps {
  demoManager: DemoManager;
  hud: HUD;
  overlay: HTMLElement;
  canvas: HTMLCanvasElement;
  /** Same-task render - drawImage of the GL canvas reads a live buffer
   *  only inside the task that rendered it. */
  renderNow?: () => void;
}

const SLIDE_MS = 220;        // canvas slide in/out - one clip per screen
const NEXT_DELAY_MS = 900;   // linger on the last frame before advancing
const WHEEL_COOLDOWN = 450;  // one notch = one clip; don't stream past
// A clip that never reaches 'playing' (evicted server-side, 404, fetch
// failure) emits no onPlaybackEnd, so nothing would advance - the feed
// would wedge on the dead clip forever. Generous so slow fetches of
// legit clips aren't skipped.
const DEAD_CLIP_MS = 10_000;
// Drag commit: either ~1/5 viewport travelled or a real flick. The drag
// itself tracks the finger 1:1 (how TikTok/Reels pagers do it) - a
// threshold-only swipe reads as a canned animation, not a gesture.
const SWIPE_COMMIT_RATIO = 0.18;
const FLICK_V_PX_MS = 0.5;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, parent: HTMLElement, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) {e.className = cls;}
  if (text !== undefined) {e.textContent = text;}
  parent.append(e);
  return e;
}

function timeAgo(ts: number): string {
  const secs = Math.floor((Date.now() - ts) / 1000);
  if (secs < 60) {return `${secs}s ago`;}
  const mins = Math.floor(secs / 60);
  if (mins < 60) {return `${mins}m ago`;}
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) {return `${hrs}h ago`;}
  return `${Math.floor(hrs / 24)}d ago`;
}

/** Poster/canvas pane elements the feed gestures slide around. */
interface PaneEls {
  poster: HTMLCanvasElement;
  pctx: CanvasRenderingContext2D;
  canvas: HTMLCanvasElement;
}

function paintPlaceholder(panes: PaneEls, e: CoolShotEntry): void {
  panes.poster.width = panes.canvas.width;
  panes.poster.height = panes.canvas.height;
  const w = panes.poster.width, h = panes.poster.height;
  panes.pctx.fillStyle = '#0a0e12';
  panes.pctx.fillRect(0, 0, w, h);
  panes.pctx.textAlign = 'center';
  panes.pctx.fillStyle = 'rgba(255,255,255,0.85)';
  panes.pctx.font = `${Math.round(h * 0.045)}px monospace`;
  panes.pctx.fillText(e.description || 'Best shot', w / 2, h / 2 - h * 0.03, w * 0.9);
  const bits: string[] = [];
  if (e.weapon) {bits.push(e.weapon);}
  if (e.distance) {bits.push(`${Math.round(e.distance)}m`);}
  bits.push(`${e.projectileLifetime.toFixed(2)}s air`);
  panes.pctx.fillStyle = 'rgba(120,200,255,0.8)';
  panes.pctx.font = `${Math.round(h * 0.032)}px monospace`;
  panes.pctx.fillText(bits.join('  ·  '), w / 2, h / 2 + h * 0.03, w * 0.9);
  panes.poster.style.display = 'block';
  panes.poster.style.transition = 'none';
  panes.canvas.style.transition = 'none';
}

// The game canvas is centered via inline transform (left/top 50% +
// translate(-50%,-50%)) - every transform write here MUST keep that
// prefix or the canvas collapses to a bottom-right quadrant on narrow
// windows (the 16:9 overscan is wider than a portrait viewport).
const CENTER = 'translate(-50%, -50%)';
const centered = (y: number): string => `${CENTER} translateY(${y}px)`;

// off = finger travel toward the neighbor (+ up/next, - down/prev).
function trackPanes(panes: PaneEls, off: number, dir: 1 | -1): void {
  panes.canvas.style.transform = centered(-off);
  panes.poster.style.transform = `translateY(${dir * window.innerHeight - off}px)`;
}

function hidePoster(panes: PaneEls): void {
  panes.poster.style.display = 'none';
  panes.poster.style.transform = '';
  panes.poster.style.transition = '';
  panes.canvas.style.transform = CENTER;
  panes.canvas.style.transition = '';
}

// Spring/landing: both panes ease to their resting offsets together.
function slidePanes(panes: PaneEls, dir: 1 | -1, commit: boolean, ms: number): Promise<void> {
  return new Promise((resolve): void => {
    const vh = window.innerHeight;
    const ease = `transform ${ms}ms ease-out`;
    panes.poster.style.transition = ease;
    panes.canvas.style.transition = ease;
    panes.canvas.style.transform = centered(commit ? -dir * vh : 0);
    panes.poster.style.transform = `translateY(${commit ? 0 : dir * vh}px)`;
    setTimeout(resolve, ms);
  });
}


/** Initial queue: fetch, fresh-window filter, seeded-order shuffle,
 *  deep-link seek. Extracted from startClipFeed for the max-lines cap. */
async function loadInitialQueue(dm: FeedDeps['demoManager'], linkMode: { startAt?: string | null }): Promise<{ entries: CoolShotEntry[]; index: number }> {
await dm.fetchCoolShotsFromServer();
// Copy before shuffling - getCoolShots returns the manager's live
// array and the panel's best-first order must survive feed playback.
// Dev-time window: prefer clips from the last 24h - stale demos from
// older builds break playback. Under 20 fresh ones, fall back to the
// 20 most recent overall so the feed isn't empty.
const all = [...dm.getCoolShots()].toSorted((a, b): number => b.timestamp - a.timestamp);
const cutoff = Date.now() - 86_400_000;
const fresh = all.filter((e): boolean => e.timestamp > cutoff);
const entries = fresh.length >= 20 ? fresh : all.slice(0, 20);
// Shuffle the queue - the index is lifetime-sorted, which makes every
// feed session replay the same top-N run. Fresh clips shuffle among
// themselves and come FIRST; stale fallback padding trails behind.
const cutoffIdx = fresh.length >= 20 ? 20 : fresh.length;
const shuffle = (a: CoolShotEntry[], lo: number, hi: number): void => {
  for (let i = hi - 1; i > lo; i -= 1) {
    const j = lo + Math.floor(Math.random() * (i - lo + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
};
shuffle(entries, 0, cutoffIdx);
shuffle(entries, cutoffIdx, entries.length);
logger.info(`Clip feed: ${entries.length} clip(s)`);
let index = 0;
if (linkMode.startAt) {
  const at = entries.findIndex((e): boolean => e.filename === linkMode.startAt || e.id === linkMode.startAt);
  if (at === -1) {logger.warn(`Deep-link clip not on the server: ${linkMode.startAt}`);}
  else {index = at;}
}
  return { entries, index };
}

/** Drag gesture tracking for the swipe-to-advance touch path. */
interface DragT {
    startY: number;
    samples: { t: number; y: number }[];
    mounted: boolean; dir: 1 | -1; ni: number;
    ready: Promise<DemoFile | null> | null;
}

/** The feed's shared mutable playback state - one object so the
 *  playback core can live at module level under the max-lines cap. */
interface FeedCore {
  d: FeedDeps;
  dm: FeedDeps['demoManager'];
  panes: PaneEls;
  entries: CoolShotEntry[];
  index: number;
  wheelLock: number;
  wheelAcc: number;
  advancing: number;
  clearScreen: boolean;
  clipGen: number;
  drag: DragT | null;
  root: HTMLElement;
  counter: HTMLElement;
  metaDesc: HTMLElement;
  metaStats: HTMLElement;
  empty: HTMLElement;
  progressFill: HTMLElement;
  btnPause: HTMLElement;
  btnShare: HTMLElement;
  hint: HTMLElement;
  btnUp: HTMLElement;
  btnDown: HTMLElement;
  btnSave: HTMLElement;
  btnClear: HTMLElement;
  btnExit: HTMLElement;
}

const wrapIdx = (c: FeedCore, i: number): number => ((i % c.entries.length) + c.entries.length) % c.entries.length;
// Never rejects: IDB/read failures and corrupt blobs all degrade to a
// plain miss - a throw inside a pager transition would strand
// `c.advancing` with the poster frozen over the feed.
const resolveClip = (dm: FeedDeps['demoManager'], e: CoolShotEntry): Promise<DemoFile | null> =>
  dm.coolShotMgr.resolveClipData(e).catch((): null => null);

function mountPlay(c: FeedCore, data: DemoFile): boolean {
  try {
    c.dm.onPlaybackStart?.();
    c.dm.player.load(data);
    c.dm.player.seek(0);
    c.dm.player.play();
    c.dm.setMode('playing');
    return true;
  } catch { return false; }
}

const current = (c: FeedCore): CoolShotEntry | undefined => c.entries[c.index];

function paintMeta(c: FeedCore): void {
  const e = current(c);
  c.empty.style.display = e ? 'none' : 'flex';
  if (!e) {
    c.counter.textContent = '0 / 0';
    c.metaDesc.textContent = '';
    c.metaStats.textContent = '';
    return;
  }
  c.counter.textContent = `${c.index + 1} / ${c.entries.length}`;
  c.metaDesc.textContent = e.description || 'Best shot';
  const bits: string[] = [];
  if (e.weapon) {bits.push(e.weapon);}
  if (e.distance) {bits.push(`${Math.round(e.distance)}m`);}
  bits.push(`${e.projectileLifetime.toFixed(2)}s air`);
  if (e.timestamp) {bits.push(timeAgo(e.timestamp));}
  c.metaStats.textContent = bits.join(' · ');
  c.hint.style.opacity = c.index === 0 ? '1' : '0';
}

function updateAddress(c: FeedCore): void {
  const e = current(c);
  if (!e?.filename) {return;}
  // Deep-link follows playback - the address bar always holds the live
  // clip's shareable URL.
  const want = `/clips/${e.filename}`;
  if (window.location.pathname !== want) {
    history.replaceState(null, '', want);
  }
}

function playClip(c: FeedCore, i: number, preloaded?: DemoFile | null): void {
  if (c.entries.length === 0) {paintMeta(c); return;}
  c.index = wrapIdx(c, i);
c.clipGen += 1;
  const e = c.entries[c.index]!;
  paintMeta(c);
  updateAddress(c);
  if (preloaded && mountPlay(c, preloaded)) {
    // mounted above
  } else {c.dm.playCoolShotById(e.id);}
  // Dead-clip watchdog - fire-and-forget playback gives no failure
  // signal, so a clip that never starts gets skipped on a timer.
  const g = c.clipGen;
  setTimeout((): void => {
    if (g === c.clipGen && c.dm.mode !== 'playing' && c.dm.mode !== 'paused') {goClip(c, 1);}
  }, DEAD_CLIP_MS);
  // Warm the next clip so the swipe lands with no network gap.
  const nxt = c.entries[wrapIdx(c, c.index + 1)];
  if (nxt?.filename) {c.dm.coolShotMgr.prefetchClip(nxt.filename).catch((): void => { /* prefetch is best-effort */ });}
}

// Shared commit tail: slide the playing clip out, swap the canvas to
// the new clip behind the covering poster, then reveal.
async function commitAdvance(c: FeedCore, dir: 1 | -1, ni: number, ready: Promise<DemoFile | null>): Promise<void> {
  await slidePanes(c.panes, dir, true, SLIDE_MS);
  // Canvas lands at 0 behind the placeholder poster - invisible swap.
  c.d.canvas.style.transition = 'none';
  c.d.canvas.style.transform = CENTER;
  const data = await ready;
  playClip(c, ni, data);
  // Let one real frame render beneath the placeholder before reveal.
  requestAnimationFrame((): void => hidePoster(c.panes));
}

async function goClip(c: FeedCore, dir: 1 | -1): Promise<void> {
  // Every await below is non-rejecting by contract (slidePanes resolves
  // on a timer, resolveClip catches to null) - the try is lint honesty
  // for the nine fire-and-forget call sites, not a real failure path.
  try {
  if (c.entries.length === 0 || c.advancing) {return;}
  // An auto-advance/keys/wheel goClip(c, ) can land mid-gesture - cancel the
  // c.drag outright or touchend's commit path advances a second clip.
  c.drag = null;
  c.advancing = dir;
  const ni = wrapIdx(c, c.index + dir);
  const e = c.entries[ni]!;
  paintPlaceholder(c.panes, e);
  c.panes.poster.style.transform = `translateY(${dir * window.innerHeight}px)`;
  c.d.canvas.style.transform = centered(0);
  await commitAdvance(c, dir, ni, resolveClip(c.dm, e));
  } catch { /* see above - unreachable today, cheap insurance */ }
  c.advancing = 0;
}

function scheduleNext(c: FeedCore): void {
  // Generation-guarded: a swipe/keys into the next clip inside the
  // window would otherwise let the stale timer advance AGAIN and
  // double-skip. Also yields to a manual seek/pause - either means
  // the user took the wheel.
  const g = c.clipGen;
  setTimeout((): void => {
    if (c.advancing || g !== c.clipGen) {return;}
    // 'paused' is overloaded: manual pause (hold the feed) AND the mode
    // natural end leaves - the lifecycle parks the clock at duration,
    // so end-of-clip must still advance while a mid-clip pause holds.
    const parkedAtEnd = c.dm.player.duration > 0 && c.dm.player.currentTimeValue >= c.dm.player.duration;
    if (c.dm.mode === 'playing' || (c.dm.mode === 'paused' && !parkedAtEnd)) {return;}
    goClip(c, 1);
  }, NEXT_DELAY_MS);
}


/** All DOM/keyboard/touch wiring + the progress rAF - extracted
 *  from startClipFeed for the max-lines cap. */
function wireInput(c: FeedCore, exitToP: string): void {
c.btnUp.addEventListener('click', (): Promise<void> => goClip(c, -1));
c.btnDown.addEventListener('click', (): Promise<void> => goClip(c, 1));
c.btnPause.addEventListener('click', (): void => c.dm.togglePlayPause());
c.btnSave.addEventListener('click', (): void => {
  const e = current(c);
  if (e) {c.dm.downloadCoolShotById(e.id);}
});
c.btnShare.addEventListener('click', (): void => {
  const e = current(c);
  if (!e?.filename) {return;}
  navigator.clipboard?.writeText(`${window.location.origin}/clips/${e.filename}`)
    .then((): void => { c.btnShare.textContent = '✓'; setTimeout((): void => { c.btnShare.textContent = '⤴'; }, 1200); return; })
    .catch((): void => { return; });
});
const toggleClear = (): void => {
  c.clearScreen = !c.clearScreen;
  c.root.classList.toggle('feed-clear', c.clearScreen);
};
c.btnClear.addEventListener('click', toggleClear);
// Auto-routed (touch) exits keep the ?play opt-out so they don't loop
// back into the feed; URL-routed exits drop to / normally.
c.btnExit.addEventListener('click', (): void => { window.location.href = exitToP; });

// Wheel deltas accumulate - a mouse notch arrives as one big event,
// but precision trackpads stream many small ones that never reach a
// per-event threshold (the feed would never move on a laptop pad).
window.addEventListener('wheel', (ev): void => {
  const now = performance.now();
  if (now < c.wheelLock) {c.wheelAcc = 0; return;}
  if (Math.sign(ev.deltaY) !== Math.sign(c.wheelAcc)) {c.wheelAcc = 0;}
  c.wheelAcc += ev.deltaY;
  if (Math.abs(c.wheelAcc) < 40) {return;}
  c.wheelLock = now + WHEEL_COOLDOWN;
  const dir = c.wheelAcc > 0 ? 1 : -1;
  c.wheelAcc = 0;
  goClip(c, dir as 1 | -1);
}, { passive: true });

window.addEventListener('keydown', (ev): void => {
  switch (ev.code) {
    case 'ArrowDown': { goClip(c, 1); break;
    }
    case 'ArrowUp': { goClip(c, -1); break;
    }
    case 'Space': { ev.preventDefault(); c.dm.togglePlayPause(); break;
    }
    case 'KeyC': { toggleClear(); break;
    }
    case 'Escape': { window.location.href = exitToP; break;
    }
        default: { break; }
}
});

// Tracked c.drag: the canvas follows the finger (translate only, no
// transition), then commits past ~18% viewport or a flick and springs
// back otherwise. touch-action:none is set while the feed runs so the
// browser doesn't fight the gesture with pull-to-refresh.
c.d.canvas.style.touchAction = 'none';
window.addEventListener('touchstart', (ev): void => {
  if (c.entries.length === 0 || c.advancing) {return;}
  c.drag = {
    startY: ev.touches[0]!.clientY,
    samples: [{ t: performance.now(), y: ev.touches[0]!.clientY }],
    mounted: false, dir: 1, ni: c.index, ready: null,
  };
}, { passive: true });
window.addEventListener('touchmove', (ev): void => {
  if (!c.drag) {return;}
  const y = ev.touches[0]!.clientY;
  c.drag.samples.push({ t: performance.now(), y });
  if (c.drag.samples.length > 8) {c.drag.samples.shift();}
  const dy = c.drag.startY - y; // + = swiping up = next clip
  // Arm the neighbor on first meaningful travel - its placeholder card
  // tracks in with the finger; the real frame lands at commit. The
  // outgoing clip never pauses (one GL canvas = only it can animate).
  if (!c.drag.mounted && Math.abs(dy) > 12) {
    c.drag.mounted = true;
    c.drag.dir = dy >= 0 ? 1 : -1;
    c.drag.ni = wrapIdx(c, c.index + c.drag.dir);
    paintPlaceholder(c.panes, c.entries[c.drag.ni]!);
    c.drag.ready = resolveClip(c.dm, c.entries[c.drag.ni]!);
    trackPanes(c.panes, Math.max(-window.innerHeight, Math.min(window.innerHeight, dy)), c.drag.dir);
  }
  if (c.drag.mounted) {
    const off = Math.max(-window.innerHeight, Math.min(window.innerHeight, dy));
    trackPanes(c.panes, off, c.drag.dir);
  }
}, { passive: true });
window.addEventListener('touchend', (ev): void => {
  if (!c.drag) {return;}
  const d0 = c.drag;
  c.drag = null;
  const endY = ev.changedTouches[0]!.clientY;
  const dy = d0.startY - endY;
  // Flick velocity from the recent sample window - a short fast fling
  // commits even when the travel was small.
  const now = performance.now();
  const s0 = d0.samples.find((s): boolean => now - s.t <= 120) ?? d0.samples[0]!;
  const v = now > s0.t ? (s0.y - endY) / (now - s0.t) : 0; // px/ms, + = up
  const dir: 1 | -1 = (Math.abs(v) > 0.01 ? v : dy) >= 0 ? 1 : -1;
  if (!d0.mounted || c.advancing) {return;} // tap - nothing mounted
  const commit = Math.abs(dy) > window.innerHeight * SWIPE_COMMIT_RATIO || Math.abs(v) > FLICK_V_PX_MS;
  if (commit && dir === d0.dir) {
    c.advancing = dir;
    const {ni} = d0;
    const ready = d0.ready ?? resolveClip(c.dm, c.entries[ni]!);
    (async (): Promise<void> => {
      await commitAdvance(c, dir, ni, ready);
      c.advancing = 0;
    })().catch((): void => { /* nav is best-effort - see goClip(c, ) */ });
  } else {
    // Spring back - the outgoing clip never paused, so the restore is
    // pure CSS: both c.panes ease home and the poster drops.
    (async (): Promise<void> => {
      await slidePanes(c.panes, d0.dir, false, SLIDE_MS);
      hidePoster(c.panes);
    })().catch((): void => { /* nav is best-effort - see goClip(c, ) */ });
  }
}, { passive: true });

// Progress bar + pause icon ride their own rAF - the demo UI's time
// updates target its hidden transport bar, not the feed.
const tick = (): void => {
  const dur = c.dm.player.duration;
  c.progressFill.style.transform = `scaleX(${dur > 0 ? Math.min(1, c.dm.player.currentTimeValue / dur) : 0})`;
  c.btnPause.textContent = c.dm.mode === 'playing' ? '❚❚' : '▶';
  requestAnimationFrame(tick);
};
requestAnimationFrame(tick);


}

export async function startClipFeed(d: FeedDeps): Promise<void> {
  const dm = d.demoManager;
  d.hud.hide();
  d.overlay.style.display = 'none';
  document.body.classList.remove('menu-open');

  const root = el('div', '', document.body);
  root.id = 'clipfeed';
  const top = el('div', 'feed-top', root);
  el('span', 'feed-title', top, 'BEST SHOTS');
  const counter = el('span', 'feed-count', top, '');
  const metaCard = el('div', 'feed-meta', root);
  const metaDesc = el('div', 'feed-desc', metaCard);
  const metaStats = el('div', 'feed-stats', metaCard);
  const hint = el('div', 'feed-hint', root, 'scroll · ↑↓ · swipe - next/prev · space - pause · C - hide UI · ESC - exit');
  const rail = el('div', 'feed-rail', root);
  const btnUp = el('button', 'feed-btn', rail, '▲');
  const btnPause = el('button', 'feed-btn', rail, '❚❚');
  const btnDown = el('button', 'feed-btn', rail, '▼');
  const btnShare = el('button', 'feed-btn', rail, '⤴');
  const btnSave = el('button', 'feed-btn', rail, '↓');
  const btnClear = el('button', 'feed-btn', rail, '◌');
  const btnExit = el('button', 'feed-btn', rail, '✕');
  const progress = el('div', 'feed-progress', root);
  const progressFill = el('div', 'feed-progress-fill', progress);
  progress.addEventListener('click', (ev): void => {
    const dur = dm.player.duration;
    if (dur <= 0) {return;}
    const rect = progress.getBoundingClientRect();
    dm.player.seek(((ev.clientX - rect.left) / rect.width) * dur);
  });
  const empty = el('div', 'feed-empty', root, 'No clips yet - play a round, hit a shot, come back.');

  btnUp.title = 'Previous (↑)';
  btnDown.title = 'Next (↓)';
  btnPause.title = 'Pause (space)';
  btnShare.title = 'Copy clip link';
  btnSave.title = 'Download .demo';
  btnClear.title = 'Hide UI (C)';
  btnExit.title = 'Exit feed (ESC)';

  const poster = document.createElement('canvas');
  poster.id = 'clipfeed-poster';
  document.body.append(poster);
  const pctx = poster.getContext('2d')!;
  const panes: PaneEls = { poster, pctx, canvas: d.canvas };
  const core: FeedCore = {
    d, dm, panes,
    entries: [], index: 0, wheelLock: 0, wheelAcc: 0, advancing: 0,
    clearScreen: false, clipGen: 0, drag: null,
    root, counter, metaDesc, metaStats, empty, progressFill, btnPause, btnShare,
    hint, btnUp, btnDown, btnSave, btnClear, btnExit,
  };

  // Placeholder card for the incoming pane - a real frame would require
  // swapping the world mid-drag, which is exactly the mount hitch the
  // deferred-mirror design avoids. Meta reads like the feed's own card.
  // The lifecycle's own onPlaybackEnd only freezes the last frame - the
  // feed chains the auto-advance behind it.
  const prevEnd = dm.onPlaybackEnd;
  dm.onPlaybackEnd = (): void => { prevEnd?.(); scheduleNext(core); };
  const exitTo = feedMode.auto ? '/?play' : '/';
  wireInput(core, exitTo);
  const { entries: e0, index: i0 } = await loadInitialQueue(dm, feedMode);
  core.entries = e0;
  core.index = i0;
  playClip(core, core.index);
}
