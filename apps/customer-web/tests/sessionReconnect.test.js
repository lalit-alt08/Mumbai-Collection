import assert from "node:assert/strict";
import { test } from "node:test";
import { startSessionReconnect } from "../src/utils/sessionReconnect.js";

function setup(t) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  t.mock.method(Math, "random", () => 0.5);
  const page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const browser = Object.assign(new EventTarget(), {
    navigator: { onLine: true },
    setTimeout,
    clearTimeout,
  });
  const advance = async (ms) => {
    t.mock.timers.tick(ms);
    await Promise.resolve();
  };
  return { page, browser, advance };
}

test("session retries back off with jitter and stop after success", async (t) => {
  const { page, browser, advance } = setup(t);
  let attempts = 0;
  const refresh = t.mock.fn(async () => (
    ++attempts === 6 ? { ok: true } : { ok: false, reason: "unavailable" }
  ));
  const stop = startSessionReconnect(refresh, page, browser);
  t.after(stop);

  for (const [attempt, delay] of [10_500, 20_500, 40_500, 60_500, 60_500, 60_500].entries()) {
    await advance(delay - 1);
    assert.equal(refresh.mock.callCount(), attempt);
    await advance(1);
    assert.equal(refresh.mock.callCount(), attempt + 1);
  }
  browser.dispatchEvent(new Event("online"));
  await advance(120_000);
  assert.equal(refresh.mock.callCount(), 6);
});

test("hidden and offline tabs pause, then resume once and stop after expiry", async (t) => {
  const { page, browser, advance } = setup(t);
  let settle;
  const refresh = t.mock.fn(() => new Promise((resolve) => { settle = resolve; }));
  const stop = startSessionReconnect(refresh, page, browser);
  t.after(stop);

  page.visibilityState = "hidden";
  page.dispatchEvent(new Event("visibilitychange"));
  await advance(120_000);
  assert.equal(refresh.mock.callCount(), 0);

  browser.navigator.onLine = false;
  page.visibilityState = "visible";
  page.dispatchEvent(new Event("visibilitychange"));
  await advance(120_000);
  assert.equal(refresh.mock.callCount(), 0);

  browser.navigator.onLine = true;
  browser.dispatchEvent(new Event("online"));
  page.dispatchEvent(new Event("visibilitychange"));
  assert.equal(refresh.mock.callCount(), 1);
  settle({ ok: false, reason: "unauthorized" });
  await advance(0);
  page.dispatchEvent(new Event("visibilitychange"));
  await advance(120_000);
  assert.equal(refresh.mock.callCount(), 1);
});
