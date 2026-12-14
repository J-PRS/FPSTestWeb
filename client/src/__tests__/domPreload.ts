/* Headless DOM floor for net-layer unit tests. Modules with incidental
 * module-scope DOM touches (font warms, diag exports, fps:set listeners)
 * evaluate at import time - before any per-file stub can exist. This
 * preload provides the minimum in-memory window/document/localStorage so
 * those imports evaluate; it is NOT a rendering environment and never
 * should grow into one. */
type AnyRec = Record<string, unknown>;
const g = globalThis as unknown as AnyRec;

const store = new Map<string, string>();
const ls = {
  getItem: (k: string): string | null => store.get(k) ?? null,
  setItem: (k: string, v: string): void => { store.set(k, String(v)); },
  removeItem: (k: string): void => { store.delete(k); },
  clear: (): void => { store.clear(); },
};

/** Universal no-op object: any property read returns itself, any call
 *  returns itself - covers canvas 2d contexts, gradients and whatever
 *  else module-scope cosmetic code touches, without an API surface we
 *  have to maintain. Numeric reads yield NaN, which never matters in a
 *  renderless test. */
const anyProxy: unknown = new Proxy((): unknown => anyProxy, {
  get: (): unknown => anyProxy,
  apply: (): unknown => anyProxy,
});

function noopEl(): AnyRec {
  const el: AnyRec = {
    style: {}, classList: { add(): void {}, remove(): void {}, toggle(): void {} },
    append(): void {}, appendChild: (c: unknown): unknown => c, remove(): void {},
    addEventListener(): void {}, removeEventListener(): void {},
    setAttribute(): void {}, getContext: (): unknown => anyProxy,
    textContent: '', id: '', hidden: false, width: 0, height: 0,
  };
  return el;
}

if (!g.window) {
  g.window = {
    addEventListener(): void {}, removeEventListener(): void {},
    localStorage: ls, performance: g.performance, navigator: { userAgent: 'bun-test' },
    devicePixelRatio: 1,
    location: { protocol: 'http:', href: 'http://localhost/', search: '', hash: '', host: 'localhost', hostname: 'localhost', pathname: '/', reload(): void {} },
    dispatchEvent(): void {},
    CustomEvent: undefined,
  };
}
if (!g.document) {
  g.document = {
    createElement: noopEl, createElementNS: noopEl,
    getElementById: noopEl, querySelector: noopEl, querySelectorAll: (): unknown[] => [],
    addEventListener(): void {}, removeEventListener(): void {},
    fonts: { load: (): Promise<unknown> => Promise.resolve() },
    body: { append(): void {}, appendChild: (c: unknown): unknown => c },
    hidden: false, visibilityState: 'visible',
  };
}
if (!g.CustomEvent) {
  g.CustomEvent = class CustomEvent {
    detail: unknown;
    constructor(public type: string, init?: { detail?: unknown }) { this.detail = init?.detail; }
  };
}
if (!g.localStorage) {g.localStorage = ls;}
if (!g.navigator) {g.navigator = { userAgent: 'bun-test' };}
