import test from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";

const flush = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};

test("native click playback stays immediate, reusable and bounded on mobile", async t => {
  const window = new Window({ url: "https://store.test/" });
  const saved = new Map(), players = [];
  let now = 1000, hidden = false;
  let playResult = () => Promise.resolve();
  class Audio {
    constructor() {
      this.plays = 0; this.pauses = 0; this.loads = 0;
      this.currentTime = 0; this.paused = true; this.error = null;
      this.readyState = 4;
      players.push(this);
    }
    load() { this.loads++; this.error = null; }
    pause() { this.pauses++; this.paused = true; if (this.seekDropsReady) this.readyState = 1; }
    play() { this.plays++; this.paused = false; return playResult(); }
  }
  window.Audio = Audio;
  Object.defineProperty(window.document, "hidden", { configurable: true, get: () => hidden });
  for (const [key, value] of Object.entries({ window, document: window.document, Event: window.Event })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  t.mock.method(performance, "now", () => now);
  const audio = await import("../src/utils/interactionSound.js");
  const { default: storage } = await import("../src/utils/safeStorage.js");
  const enableWithoutPreview = () => storage.setItem(audio.SOUND_EFFECTS_STORAGE_KEY, "true");
  t.beforeEach(async () => {
    await audio.setSoundEffectsEnabled(false);
    hidden = false; now += 1000;
    playResult = () => Promise.resolve();
    if (players[0]) { players[0].readyState = 4; players[0].seekDropsReady = false; }
  });
  try {
    await t.test("default off creates no player or audio request", async () => {
      const uninstall = audio.installInteractionSounds();
      assert.equal(audio.getSoundEffectsEnabled(), false);
      assert.equal(await audio.playInteractionSound(), false);
      assert.equal(players.length, 0);
      uninstall();
    });

    await t.test("enabling previews with one reusable native player", async () => {
      assert.equal(await audio.setSoundEffectsEnabled(true), true);
      const player = players[0];
      assert.equal(players.length, 1);
      assert.match(player.src, /click\.mp3$/);
      assert.equal(player.preload, "auto");
      assert.equal(player.volume, 0.35);
      assert.equal(player.loads, 1);
      assert.equal(player.plays, 1);
    });

    await t.test("play starts within the tap, before a busy shopping action", async () => {
      enableWithoutPreview();
      const before = players[0].plays;
      const played = audio.playInteractionSound();
      assert.equal(players[0].plays, before + 1);
      now += 350;
      assert.equal(await played, true);
      assert.equal(players.length, 1);
      assert.equal(players[0].loads, 1);
    });

    await t.test("fast ordinary taps drop and the next tap rewinds the same clip", async () => {
      enableWithoutPreview();
      assert.equal(await audio.playInteractionSound(), true);
      const player = players[0], before = player.plays;
      now += 50;
      assert.equal(await audio.playInteractionSound(), false);
      assert.equal(player.plays, before);
      player.currentTime = 0.2;
      now += 70;
      assert.equal(await audio.playInteractionSound(), true);
      assert.equal(player.currentTime, 0);
      assert.equal(player.plays, before + 1);
      assert.equal(players.length, 1);
    });

    await t.test("a cancelled old play promise cannot pause the latest tap", async () => {
      enableWithoutPreview();
      const first = deferred(), second = deferred();
      playResult = () => first.promise;
      const earlier = audio.playInteractionSound();
      now += 120;
      playResult = () => second.promise;
      const latest = audio.playInteractionSound();
      assert.equal(await earlier, false);
      first.reject(new Error("AbortError"));
      await flush();
      assert.equal(players[0].paused, false);
      second.resolve();
      assert.equal(await latest, true);
    });

    await t.test("slow loads time out without playing later, while explicit previews can warm up", async child => {
      child.mock.timers.enable({ apis: ["setTimeout"] });
      enableWithoutPreview();
      players[0].readyState = 0;
      const loading = deferred();
      playResult = () => loading.promise;
      const stale = audio.playInteractionSound();
      child.mock.timers.tick(201);
      assert.equal(await stale, false);
      assert.equal(players[0].paused, true);
      loading.resolve();
      await flush();
      assert.equal(players[0].paused, true);
      now += 1000;
      const previewReady = deferred();
      playResult = () => previewReady.promise;
      const preview = audio.playInteractionSound({ preview: true });
      child.mock.timers.tick(1000);
      assert.equal(players[0].paused, false);
      previewReady.resolve();
      assert.equal(await preview, true);
    });

    await t.test("ready media seeking survives a busy handler without being stopped by the load deadline", async child => {
      child.mock.timers.enable({ apis: ["setTimeout"] });
      enableWithoutPreview();
      players[0].seekDropsReady = true;
      const seeking = deferred();
      playResult = () => seeking.promise;
      const playing = audio.playInteractionSound();
      now += 350;
      child.mock.timers.tick(350);
      assert.equal(players[0].paused, false);
      seeking.resolve();
      assert.equal(await playing, true);
    });

    await t.test("mute and backgrounding stop current and pending playback", async () => {
      enableWithoutPreview();
      const uninstall = audio.installInteractionSounds();
      assert.equal(await audio.playInteractionSound(), true);
      hidden = true;
      document.dispatchEvent(new Event("visibilitychange"));
      assert.equal(players[0].paused, true);
      assert.equal(await audio.playInteractionSound(), false);
      hidden = false;
      const loading = deferred();
      playResult = () => loading.promise;
      const pending = audio.playInteractionSound();
      await audio.setSoundEffectsEnabled(false);
      assert.equal(await pending, false);
      loading.resolve();
      await flush();
      assert.equal(players[0].paused, true);
      uninstall();
    });

    await t.test("trusted controls and iOS forwarding produce one sound without changing actions", async () => {
      enableWithoutPreview();
      let click;
      const original = document.addEventListener.bind(document);
      const spy = t.mock.method(document, "addEventListener", (name, handler, options) => {
        if (name === "click") { click = handler; assert.equal(options, true); }
        original(name, handler, options);
      });
      const uninstall = audio.installInteractionSounds();
      document.body.innerHTML = '<button id="add"><span>ADD</span></button><a href="/cart">Cart</a><input type="text"><button disabled>Disabled</button><button aria-disabled="true">Busy</button><button data-click-sound="off">Mute</button><span class="haptic-tap-target"><button>Back</button><input type="checkbox" class="haptic-tap-target__switch" aria-hidden="true"></span>';
      let actions = 0;
      const add = document.querySelector("#add");
      add.addEventListener("click", () => actions++);
      const dispatch = async (target, overrides = {}) => {
        now += 150;
        const before = players[0].plays;
        click({ target, isTrusted: true, button: 0, ...overrides });
        await flush();
        return players[0].plays - before;
      };
      try {
        assert.equal(await dispatch(add.firstChild), 1);
        add.click();
        await flush();
        assert.equal(actions, 1);
        assert.equal(await dispatch(add, { isTrusted: false }), 0);
        assert.equal(await dispatch(add, { button: 2 }), 0);
        assert.equal(await dispatch(document.querySelector("a"), { detail: 0 }), 1);
        for (const selector of ['input[type="text"]', 'button[disabled]', 'button[aria-disabled]', '[data-click-sound="off"]']) {
          assert.equal(await dispatch(document.querySelector(selector)), 0, selector);
        }
        assert.equal(await dispatch(document.querySelector(".haptic-tap-target__switch")), 1);
        assert.equal(await dispatch(document.querySelector(".haptic-tap-target button"), { isTrusted: false }), 0);
      } finally { uninstall(); spy.mock.restore(); }
    });

    await t.test("other tabs stop sound, and returning enabled users preload silently", async () => {
      enableWithoutPreview();
      const before = players[0].plays;
      const uninstall = audio.installInteractionSounds();
      assert.equal(players[0].plays, before);
      assert.equal(await audio.playInteractionSound(), true);
      storage.setItem(audio.SOUND_EFFECTS_STORAGE_KEY, "false");
      window.dispatchEvent(new window.StorageEvent("storage", { key: audio.SOUND_EFFECTS_STORAGE_KEY, newValue: "false" }));
      assert.equal(players[0].paused, true);
      uninstall();
      const pauses = players[0].pauses;
      window.dispatchEvent(new window.StorageEvent("storage", { key: audio.SOUND_EFFECTS_STORAGE_KEY }));
      assert.equal(players[0].pauses, pauses);
    });

    await t.test("blocked playback, load errors and missing browser audio stay recoverable", async () => {
      enableWithoutPreview();
      playResult = () => Promise.reject(new Error("NotAllowedError"));
      assert.equal(await audio.playInteractionSound(), false);
      now += 150;
      playResult = () => { throw new Error("Media error"); };
      assert.equal(await audio.playInteractionSound(), false);
      now += 150;
      playResult = () => Promise.resolve();
      const loads = players[0].loads;
      players[0].error = { code: 2 };
      assert.equal(await audio.playInteractionSound(), true);
      assert.equal(players[0].loads, loads + 1);
      await audio.setSoundEffectsEnabled(false);
      enableWithoutPreview();
      window.Audio = undefined;
      assert.equal(await audio.playInteractionSound(), false);
      window.Audio = Audio;
    });
  } finally {
    await audio.setSoundEffectsEnabled(false);
    window.happyDOM.abort();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});
