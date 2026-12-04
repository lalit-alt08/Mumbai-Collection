import assert from "node:assert/strict";
import { test } from "node:test";
import { watchBannerPlayback } from "../src/utils/bannerPlayback.js";

function setup(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const browser = new EventTarget();
  const video = Object.assign(new EventTarget(), {
    paused: true,
    play: t.mock.fn(function () { this.paused = false; return Promise.resolve(); }),
    pause() { this.paused = true; },
    removeAttribute: t.mock.fn(),
    load: t.mock.fn(),
  });
  const onPlaying = t.mock.fn();
  const onFallback = t.mock.fn();
  const watch = () => {
    t.after(watchBannerPlayback(video, {
      isInView: () => true,
      hasPlayed: false,
      onPlaying,
      onFallback,
    }, page, browser));
  };
  return { page, browser, video, onPlaying, onFallback, watch };
}

test("a video that starts after the old cutoff keeps playing", (t) => {
  const { video, onPlaying, onFallback, watch } = setup(t);
  watch();

  t.mock.timers.tick(5000);
  assert.equal(video.muted, true);
  assert.equal(onFallback.mock.callCount(), 0);

  video.dispatchEvent(new Event("playing"));
  t.mock.timers.tick(5000);
  assert.equal(onPlaying.mock.callCount(), 1);
  assert.equal(video.load.mock.callCount(), 0);
  assert.equal(onFallback.mock.callCount(), 0);
});

test("the startup budget stops a stalled request and switches to the image once", (t) => {
  const { video, onFallback, watch } = setup(t);
  watch();

  t.mock.timers.tick(5999);
  assert.equal(onFallback.mock.callCount(), 0);
  t.mock.timers.tick(1);
  video.dispatchEvent(new Event("error"));
  assert.equal(video.paused, true);
  assert.equal(video.removeAttribute.mock.calls[0].arguments[0], "src");
  assert.equal(video.load.mock.callCount(), 1);
  assert.equal(onFallback.mock.callCount(), 1);
});

test("autoplay denial falls back immediately", async (t) => {
  const { video, onFallback, watch } = setup(t);
  video.play.mock.mockImplementation(() => Promise.reject({ name: "NotAllowedError" }));
  watch();
  await Promise.resolve();

  assert.equal(video.load.mock.callCount(), 1);
  assert.equal(onFallback.mock.callCount(), 1);
});

test("hidden tabs pause without falling back and resume on page return", (t) => {
  const { page, browser, video, onFallback, watch } = setup(t);
  watch();
  page.visibilityState = "hidden";
  page.dispatchEvent(new Event("visibilitychange"));
  t.mock.timers.tick(5000);
  assert.equal(video.paused, true);
  assert.equal(onFallback.mock.callCount(), 0);

  page.visibilityState = "visible";
  browser.dispatchEvent(new Event("pageshow"));
  assert.equal(video.play.mock.callCount(), 2);
});
