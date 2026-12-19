import test from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import React, { act } from "react";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";

test("sound preference renders, persists and synchronizes in both storefront themes", async () => {
  const window = new Window({ url: "https://store.test/account" });
  const saved = new Map();
  let starts = 0;
  let playResult = () => Promise.resolve();
  window.Audio = class {
    load() {}
    pause() {}
    play() { starts++; return playResult(); }
  };
  Object.defineProperty(window.document, "hidden", { configurable: true, value: false });
  for (const [key, value] of Object.entries({
    window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement,
    Event: window.Event, IS_REACT_ACT_ENVIRONMENT: true,
    fetch: async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) }),
  })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const server = await createServer({ root: fileURLToPath(new URL("..", import.meta.url)), configFile: false, server: { middlewareMode: true, hmr: false }, appType: "custom", oxc: { jsx: { runtime: "automatic" } } });
  let root, uninstall;
  try {
    const { createRoot } = await import("react-dom/client");
    const { default: Setting } = await server.ssrLoadModule("/src/components/common/SoundEffectsSetting.jsx");
    const audio = await server.ssrLoadModule("/src/utils/interactionSound.js");
    uninstall = audio.installInteractionSounds();
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root.render(React.createElement(Setting)));
    const button = () => host.querySelector('button[aria-label="Sound effects"]');
    assert.equal(button().getAttribute("aria-pressed"), "false");
    assert.equal(button().textContent, "Off");
    assert.equal(starts, 0);
    assert.equal(button().getAttribute("data-click-sound"), "off", "preference clicks manage their own preview");

    for (const theme of ["light", "dark"]) {
      document.documentElement.dataset.storeTheme = theme;
      await act(async () => button().click());
      assert.equal(button().textContent, "On");
      assert.equal(button().getAttribute("aria-pressed"), "true");
      assert.equal(window.localStorage.getItem(audio.SOUND_EFFECTS_STORAGE_KEY), "true");
      await act(async () => host.querySelector('[aria-label="Test sound"]').click());
      assert.match(host.querySelector('[role="status"]').textContent, /Sound started/);
      const beforeMute = starts;
      await act(async () => button().click());
      assert.equal(button().textContent, "Off");
      assert.equal(starts, beforeMute, "muting has no extra click preview");
    }
    assert.equal(starts, 4, "enabling and testing preview once in each theme");

    window.localStorage.setItem(audio.SOUND_EFFECTS_STORAGE_KEY, "true");
    await act(async () => window.dispatchEvent(new window.StorageEvent("storage", { key: audio.SOUND_EFFECTS_STORAGE_KEY, newValue: "true" })));
    assert.equal(button().textContent, "On", "other tabs update the toggle");
    assert.equal(starts, 4, "cross-tab changes do not make a sound");
    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => root.render(React.createElement(Setting)));
    assert.equal(button().textContent, "On", "saved preference survives remount");
    assert.equal(starts, 4, "mount never previews automatically");

    playResult = () => Promise.reject(new Error("NotAllowedError"));
    await act(async () => host.querySelector('[aria-label="Test sound"]').click());
    assert.match(host.querySelector('[role="status"]').textContent, /Couldn’t play sound/);
    assert.equal(host.querySelector('[aria-label="Test sound"]').disabled, false);

    let finish;
    playResult = () => new Promise(resolve => { finish = resolve; });
    const before = starts;
    await act(async () => {
      host.querySelector('[aria-label="Test sound"]').click();
      host.querySelector('[aria-label="Test sound"]').click();
    });
    assert.equal(starts, before + 1, "fast repeated Test taps share one request");
    assert.equal(host.querySelector('[aria-label="Test sound"]').disabled, true);
    await act(async () => button().click());
    await act(async () => finish());
    assert.equal(host.querySelector('[aria-label="Test sound"]'), null);
    assert.equal(host.querySelector('[role="status"]').textContent, "Soft button clicks");
  } finally {
    if (root) await act(async () => root.unmount());
    uninstall?.();
    await server.close();
    window.happyDOM.abort();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});
