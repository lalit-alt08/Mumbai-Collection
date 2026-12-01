import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

test("first paint is light on a dark device and honors saved choices", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const script = html.match(/<script>\s*([\s\S]*?mumbai_storefront_theme[\s\S]*?)<\/script>/)?.[1];
  assert.ok(script);
  assert.match(html, /<html [^>]*data-store-theme="light"[^>]*>/);

  for (const [stored, expectedTheme, expectedPreference] of [
    [null, "light", "light"],
    ["invalid", "light", "light"],
    ["light", "light", "light"],
    ["dark", "dark", "dark"],
    ["system", "dark", "system"],
  ]) {
    const documentElement = { dataset: {}, style: {} };
    runInNewContext(script, {
      localStorage: { getItem: () => stored },
      window: { matchMedia: () => ({ matches: true }) },
      document: { documentElement, querySelector: () => ({ setAttribute() {} }) },
    });
    assert.equal(documentElement.dataset.storeTheme, expectedTheme);
    assert.equal(documentElement.dataset.storeThemePreference, expectedPreference);
  }
});

test("store appearance persists, updates browser chrome, and follows other tabs", async () => {
  const values = new Map();
  const handlers = {};
  let systemDark = true;
  const media = {
    get matches() { return systemDark; },
    addEventListener: (_event, handler) => { handlers.systemChange = handler; },
  };
  const meta = { value: null, setAttribute(_key, value) { this.value = value; } };
  globalThis.window = {
    localStorage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
    },
    addEventListener: (event, fn) => { handlers[event] = fn; },
    matchMedia: () => media,
  };
  globalThis.document = {
    documentElement: { dataset: {}, style: {} },
    querySelector: () => meta,
  };
  const { setStorefrontTheme, THEME_STORAGE_KEY } = await import("../src/utils/storefrontTheme.js");
  assert.equal(document.documentElement.dataset.storeThemePreference, "light");
  assert.equal(document.documentElement.dataset.storeTheme, "light");
  assert.equal(values.has(THEME_STORAGE_KEY), false);
  setStorefrontTheme("system");
  assert.equal(document.documentElement.dataset.storeTheme, "dark");
  systemDark = false;
  handlers.systemChange();
  assert.equal(document.documentElement.dataset.storeTheme, "light");
  setStorefrontTheme("dark");
  assert.equal(values.get(THEME_STORAGE_KEY), "dark");
  assert.equal(document.documentElement.dataset.storeTheme, "dark");
  assert.equal(meta.value, "#1F272E");
  values.set(THEME_STORAGE_KEY, "light");
  handlers.storage({ key: THEME_STORAGE_KEY });
  assert.equal(document.documentElement.dataset.storeTheme, "light");
  assert.equal(meta.value, "#F0F8E8");
  delete globalThis.window;
  delete globalThis.document;
});

test("dark storefront text and action colors have readable contrast", async () => {
  const css = await readFile(new URL("../src/index.css", import.meta.url), "utf8");
  const findColor = (rule, property) => {
    const match = css.match(new RegExp(`${rule}[^{}]*\\{[^{}]*${property}:\\s*(#[\\da-f]{6})`, "i"));
    assert.ok(match, `Missing ${property} for ${rule}`);
    return match[1];
  };
  const luminance = (hex) => {
    const channels = hex.slice(1).match(/../g).map((channel) => parseInt(channel, 16) / 255)
      .map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  };
  const contrast = (a, b) => {
    const values = [luminance(a), luminance(b)].sort((x, y) => x - y);
    return (values[1] + 0.05) / (values[0] + 0.05);
  };
  const body = css.match(/html\[data-store-theme="dark"\] body\s*\{\s*background:\s*(#[\da-f]{6});\s*color:\s*(#[\da-f]{6})/i);
  assert.ok(body, "Missing dark page colors");
  const action = findColor("\\.store-primary-action:not\\(:disabled\\)", "background");
  const actionText = findColor("\\.store-primary-action:not\\(:disabled\\)", "color");
  assert.ok(contrast(body[1], body[2]) >= 4.5, "Page text needs at least 4.5:1 contrast");
  assert.ok(contrast(action, actionText) >= 4.5, "Action text needs at least 4.5:1 contrast");
});
