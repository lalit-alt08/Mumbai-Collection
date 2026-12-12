import test from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';

test('installation promotion stays off iOS and supports Android install, dismissal and safe routes', async () => {
  const window = new Window({ url: 'https://store.test/' });
  const saved = new Map();
  for (const [key, value] of Object.entries({ window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, MutationObserver: window.MutationObserver, IS_REACT_ACT_ENVIRONMENT: true })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const originalTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn, delay, ...args) => originalTimeout(fn, delay === 2000 || delay === 8000 ? 1 : delay, ...args);
  const server = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), configFile: false, server: { middlewareMode: true, hmr: false }, appType: 'custom', oxc: { jsx: { runtime: 'automatic' } } });
  let root;
  try {
    const { createRoot } = await import('react-dom/client');
    const { MemoryRouter } = await import('react-router-dom');
    const { default: InstallPrompt } = await server.ssrLoadModule('/src/components/common/InstallPrompt.jsx');
    const host = window.document.createElement('div'); window.document.body.append(host);
    const settle = () => act(async () => { await new Promise(r => originalTimeout(r, 10)); });
    const mount = async (ua, path = '/') => {
      if (root) await act(async () => root.unmount());
      window.sessionStorage.clear();
      Object.defineProperty(window.navigator, 'userAgent', { configurable: true, value: ua });
      root = createRoot(host);
      await act(async () => root.render(React.createElement(MemoryRouter, { initialEntries: [path] }, React.createElement(InstallPrompt))));
      await settle();
    };
    for (const ua of ['Mozilla/5.0 (iPhone)', 'Mozilla/5.0 (iPad)']) {
      for (const path of ['/', '/categories']) {
        await mount(ua, path);
        assert.equal(host.querySelector('aside'), null, 'iOS has no install message');
      }
    }

    await mount('Android Mobile');
    let resolveChoice, calls = 0;
    const event = new window.Event('beforeinstallprompt', { cancelable: true });
    event.prompt = async () => { calls++; };
    event.userChoice = new Promise(r => resolveChoice = r);
    await act(async () => window.dispatchEvent(event)); await settle();
    const install = [...host.querySelectorAll('button')].find(b => b.textContent === 'Install');
    assert.ok(install);
    await act(async () => install.click());
    assert.equal(install.disabled, true);
    await act(async () => install.click()); assert.equal(calls, 1);
    await act(async () => resolveChoice({ outcome: 'accepted' }));
    assert.equal(host.querySelector('aside'), null);

    await mount('Android Mobile');
    await act(async () => window.dispatchEvent(event)); await settle();
    await act(async () => host.querySelector('[aria-label="Dismiss install prompt"]').click());
    assert.equal(host.querySelector('aside'), null);

    for (const path of ['/account', '/cart', '/profile-setup']) {
      await mount('Android Mobile', path);
      await act(async () => window.dispatchEvent(event)); await settle();
      assert.equal(host.querySelector('aside'), null, `${path} is not obscured by install promotion`);
    }

    // Exercise the rendered particle component with reduced motion enabled.
    const frames = new Map(); let frameId = 0, draws = 0, hidden = false;
    window.matchMedia = () => ({ matches: true });
    window.requestAnimationFrame = fn => { frames.set(++frameId, fn); return frameId; };
    window.cancelAnimationFrame = id => frames.delete(id);
    Object.defineProperty(window.document, 'hidden', { configurable: true, get: () => hidden });
    const ctx = { setTransform() {}, clearRect() { draws++; }, beginPath() {}, arc() {}, fill() {} };
    window.HTMLCanvasElement.prototype.getContext = () => ctx;
    const { default: Particles } = await server.ssrLoadModule('/src/components/home/DarkParticlesBackground.jsx');
    await act(async () => root.render(React.createElement(Particles)));
    for (let i = 0; i < 3; i++) {
      const [id, callback] = frames.entries().next().value;
      frames.delete(id); callback(performance.now() + i * 16.5);
      assert.equal(frames.size, 1, 'every visible frame schedules its successor without a frame cap');
    }
    assert.equal(draws, 3, 'reduced motion does not freeze the requested particle effect');
    hidden = true;
    window.document.dispatchEvent(new window.Event('visibilitychange'));
    assert.equal(frames.size, 0, 'hidden tabs stop drawing');
    hidden = false;
    window.document.dispatchEvent(new window.Event('visibilitychange'));
    assert.equal(frames.size, 1, 'visible tabs resume drawing');
  } finally {
    if (root) await act(async () => root.unmount());
    await server.close();
    window.happyDOM.abort();
    globalThis.setTimeout = originalTimeout;
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
  }
});
