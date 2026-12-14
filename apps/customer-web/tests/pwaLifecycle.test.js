import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
const bootstrap = fs.readFileSync(new URL('../src/pwa/bootstrap.js', import.meta.url), 'utf8');
function fixture(path = '/') {
  let now = 0, fetches = 0, reloads = 0, id = 0;
  let deployment = '<script src="/assets/index-new.js"></script>';
  const timers = new Map(), events = {}, docEvents = {};
  const retry = { hidden: true, addEventListener() {} };
  const doc = { visibilityState: 'visible', activeElement: { tagName: 'BODY' },
    documentElement: { dataset: {}, classList: { add() {} } },
    querySelector: q => q.includes('script[src')
      ? { src: 'https://store.test/assets/index-old.js' }
      : q.includes('data-pwa-busy') && doc.documentElement.dataset.pwaBusy === 'true' ? {} : null,
    getElementById: n => n === 'mc-boot-retry' ? retry : n === 'mc-boot' ? {} : null,
    addEventListener: (n, f) => docEvents[n] = f };
  const win = { navigator: { standalone: true, onLine: true },
    location: { pathname: path, reload: () => reloads++ }, matchMedia: () => ({ matches: false }),
    history: { pushState() {} }, addEventListener: (n, f) => events[n] = f };
  const ctx = { document: doc, window: win, Date: { now: () => now }, AbortController,
    setTimeout: (f, ms) => { timers.set(++id, { f, at: now + ms }); return id; },
    clearTimeout: i => timers.delete(i),
    fetch: async () => { fetches++; return { ok: true, text: async () => deployment }; } };
  vm.runInNewContext(bootstrap, ctx);
  return { doc, win, events, docEvents, retry, setDeployment(html) { deployment = html; },
    get fetches() { return fetches; }, get reloads() { return reloads; },
    tick(ms) { now += ms; for (const [i, t] of [...timers]) if (t.at <= now) { timers.delete(i); t.f(); } },
    ready() { events['mc-app-ready'](); } };
}
const flush = () => new Promise(r => setImmediate(r));
test('boot feedback survives stalled startup and exposes bounded manual recovery', () => {
  const f = fixture(); f.tick(15000); assert.equal(f.retry.hidden, false); assert.equal(f.fetches, 0);
  const ready = fixture(); ready.ready(); ready.tick(15000); assert.equal(ready.retry.hidden, true);
});
test('actual sensitive routes defer detected updates until a safe browse transition', async () => {
  for (const path of ['/cart', '/account/profile', '/account/addresses', '/profile-setup', '/order-success/123', '/account/orders', '/orders/123/track']) {
    const f = fixture(path); f.ready(); f.tick(10000); await flush();
    assert.equal(f.fetches, 1, path); assert.equal(f.reloads, 0, path);
    f.win.location.pathname = '/'; f.win.history.pushState(); f.tick(0); assert.equal(f.reloads, 1, path);
  }
});
test('readiness and repeated app switches do not multiply update reads', async () => {
  const f = fixture('/account/profile'); f.tick(30000); assert.equal(f.fetches, 0);
  f.ready(); f.tick(10000); await flush(); assert.equal(f.fetches, 1);
  f.docEvents.visibilitychange(); f.docEvents.visibilitychange(); assert.equal(f.fetches, 1);
});
test('unchanged deployments use a five-minute cooldown rather than fetching on every app return', async () => {
  const f = fixture('/account/profile'); f.setDeployment('<script src="/assets/index-old.js"></script>');
  f.ready(); f.tick(10000); await flush(); assert.equal(f.fetches, 1);
  f.docEvents.visibilitychange(); f.docEvents.visibilitychange(); assert.equal(f.fetches, 1);
  f.tick(299999); f.docEvents.visibilitychange(); assert.equal(f.fetches, 1);
  f.tick(1); f.docEvents.visibilitychange(); await flush(); assert.equal(f.fetches, 2);
});
test('offline and hidden apps do not fetch deployment HTML', () => {
  for (const mode of ['offline', 'hidden']) {
    const f = fixture(); if (mode === 'offline') f.win.navigator.onLine = false; else f.doc.visibilityState = 'hidden';
    f.ready(); f.tick(10000); assert.equal(f.fetches, 0);
  }
});
test('focused inputs prevent automatic update reloads', async () => {
  const f = fixture(); f.doc.activeElement = { tagName: 'INPUT' }; f.ready(); f.tick(10000); await flush(); assert.equal(f.reloads, 0);
});
test('a detected update waits for a safe return after a cart write', async () => {
  const f = fixture('/product/example');
  f.doc.documentElement.dataset.pwaBusy = 'true';
  f.ready();
  f.tick(10000);
  await flush();
  assert.equal(f.fetches, 1);
  assert.equal(f.reloads, 0);
  delete f.doc.documentElement.dataset.pwaBusy;
  f.docEvents.visibilitychange();
  assert.equal(f.reloads, 1);
  assert.equal(f.fetches, 1);
});
const install = fs.readFileSync(new URL('../src/components/common/InstallPrompt.jsx', import.meta.url), 'utf8');
function installEffect(ctx) {
  const start = install.indexOf('useEffect(() => {') + 'useEffect('.length;
  const end = install.indexOf('  }, []);', start) + '  }'.length;
  return vm.runInNewContext('(' + install.slice(start, end) + ')', ctx)();
}
test('real install events work without persistent storage and pending timers are disposed', () => {
  const events = {}, timers = new Map(); let timer = 0, prompt = null, shown = false;
  const ctx = { window: { matchMedia: () => ({ matches: false }), addEventListener: (n, f) => events[n] = f, removeEventListener() {} },
    navigator: { userAgent: 'Android Mobile' }, safeSessionStorage: { getItem: () => null },
    mountedRef: { current: false }, timerRef: { current: null }, setIsIOS() {},
    setDeferredPrompt: v => prompt = v, setShowPrompt: v => shown = v,
    setTimeout: f => { timers.set(++timer, f); return timer; }, clearTimeout: i => timers.delete(i) };
  const dispose = installEffect(ctx); const event = { preventDefault() {} };
  events.beforeinstallprompt(event); assert.equal(prompt, event); assert.equal(timers.size, 1);
  dispose(); assert.equal(timers.size, 0); assert.equal(shown, false);
});
test('iPhone does not schedule installation guidance or capture install events', () => {
  let listeners = 0, timers = 0;
  const ctx = { window: { matchMedia: () => ({ matches: false }), addEventListener() { listeners++; }, removeEventListener() {} },
    navigator: { userAgent: 'iPhone' }, safeSessionStorage: { getItem: () => null }, mountedRef: { current: false },
    timerRef: { current: null }, setDeferredPrompt() {}, setShowPrompt() {}, setTimeout: () => ++timers, clearTimeout() {} };
  installEffect(ctx); assert.equal(listeners, 0); assert.equal(timers, 0);
  assert.match(install, /\["\/", "\/categories"\]\.includes\(pathname\)/);
  assert.doesNotMatch(install, /Tap Share, then Add to Home Screen/);
});
test('startup shell and external bootstrap do not register a service worker', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /id="mc-boot"/); assert.match(html, /defer src="\/__PWA_BOOTSTRAP__"/);
  assert.match(html, /media="print" data-store-font/); assert.doesNotMatch(bootstrap, /serviceWorker\.register|caches\.open/);
  const manifest = JSON.parse(fs.readFileSync(new URL('../public/manifest.json', import.meta.url)));
  assert.equal(manifest.background_color, '#F0F8E8');
});
