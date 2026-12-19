import test from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";

const flush = () => new Promise(resolve => setImmediate(resolve));

test("storefront click audio is optional, bounded and independent of shopping actions", async t => {
  const window = new Window({ url: "https://store.test/" });
  const saved = new Map();
  let now = 1000, hidden = false, fetches = 0, decodes = 0, contexts = 0;
  const sources = [];
  let fetchResult = async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) });
  let decodeResult = async () => ({ duration: 0.366 });
  const context = {
    state: "running", currentTime: 0, destination: {},
    resume: async () => { context.state = "running"; },
    decodeAudioData: () => { decodes++; return decodeResult(); },
    createBufferSource() {
      const source = {
        starts: 0, stops: 0, disconnected: false,
        connect() {}, disconnect() { this.disconnected = true; },
        start() { this.starts++; },
        stop() { this.stops++; this.onended?.(); },
      };
      sources.push(source);
      return source;
    },
    createGain: () => ({ gain: { setValueAtTime(value) { assert.equal(value, 0.18); } }, connect() {}, disconnect() {} }),
  };
  window.AudioContext = class { constructor() { contexts++; return context; } };
  Object.defineProperty(window.document, "hidden", { configurable: true, get: () => hidden });
  for (const [key, value] of Object.entries({
    window, document: window.document, Event: window.Event,
    fetch: url => { fetches++; assert.match(String(url), /click\.mp3$/); return fetchResult(); },
  })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  t.mock.method(performance, "now", () => now);
  const audio = await import("../src/utils/interactionSound.js");
  const { default: storage } = await import("../src/utils/safeStorage.js");
  t.beforeEach(() => {
    audio.setSoundEffectsEnabled(false);
    hidden = false;
    now += 1000;
    context.state = "running";
    context.resume = async () => { context.state = "running"; };
  });
  const enableWithoutPreview = () => storage.setItem(audio.SOUND_EFFECTS_STORAGE_KEY, "true");
  try {
    await t.test("default off does not fetch, decode or allocate audio", async () => {
      const uninstall = audio.installInteractionSounds();
      assert.equal(audio.getSoundEffectsEnabled(), false);
      assert.equal(await audio.playInteractionSound(), false);
      await flush();
      assert.equal(fetches, 0);
      assert.equal(contexts, 0);
      uninstall();
    });

    await t.test("network and decoder failures are harmless and retryable", async () => {
      enableWithoutPreview();
      fetchResult = () => { throw new Error("Offline"); };
      assert.equal(await audio.playInteractionSound(), false);
      now += 150;
      fetchResult = async () => ({ ok: false });
      assert.equal(await audio.playInteractionSound(), false);
      now += 150;
      fetchResult = async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) });
      decodeResult = async () => { throw new Error("Decode unavailable"); };
      assert.equal(await audio.playInteractionSound(), false);
      now += 150;
      decodeResult = async () => ({ duration: 0.366 });
      assert.equal(await audio.playInteractionSound(), true);
      assert.equal(fetches, 3, "successfully downloaded bytes are reused after a decode failure");
      assert.equal(decodes, 2);
    });

    await t.test("enabling previews once, fast taps drop and later taps replace the previous sound", async () => {
      const before = sources.length;
      audio.setSoundEffectsEnabled(true);
      await flush();
      assert.equal(sources.length, before + 1);
      const first = sources.at(-1);
      now += 50;
      assert.equal(await audio.playInteractionSound(), false);
      assert.equal(sources.length, before + 1);
      now += 70;
      assert.equal(await audio.playInteractionSound(), true);
      assert.equal(first.stops, 1);
      assert.equal(first.disconnected, true);
      assert.equal(fetches, 3, "taps do not download the clip again");
      assert.equal(decodes, 2, "taps reuse the decoded buffer");
      const { unlockSuccessSound } = await import("../src/utils/successSound.js");
      unlockSuccessSound();
      assert.equal(contexts, 1, "order confirmation and click audio share one context");
    });

    await t.test("ready audio starts inside the tap before a busy shopping action", async () => {
      enableWithoutPreview();
      const before = sources.length;
      const played = audio.playInteractionSound();
      assert.equal(sources.length, before + 1, "playback starts before yielding to the button handler");
      assert.equal(sources.at(-1).starts, 1);
      now += 350;
      assert.equal(await played, true, "a slow render cannot discard a sound already started");
    });

    await t.test("explicit enable preview tolerates cold audio startup without queueing ordinary taps", async () => {
      context.state = "suspended";
      let finish;
      context.resume = () => new Promise(resolve => { finish = () => { context.state = "running"; resolve(); }; });
      const preview = audio.setSoundEffectsEnabled(true);
      const before = sources.length;
      now += 350;
      finish();
      await preview;
      assert.equal(sources.length, before + 1, "the requested settings preview can finish warming up");
    });

    await t.test("slow resume never queues old taps or plays stale feedback", async () => {
      enableWithoutPreview();
      let resume;
      context.state = "suspended";
      context.resume = () => new Promise(resolve => { resume = () => { context.state = "running"; resolve(); }; });
      const stale = audio.playInteractionSound();
      now += 201;
      resume();
      assert.equal(await stale, false);

      let finish;
      context.state = "suspended";
      const waiting = new Promise(resolve => { finish = () => { context.state = "running"; resolve(); }; });
      context.resume = () => waiting;
      now += 150;
      const earlier = audio.playInteractionSound();
      now += 120;
      const latest = audio.playInteractionSound();
      finish();
      assert.equal(await earlier, false);
      assert.equal(await latest, true);
    });

    await t.test("muting or hiding the app stops current sound and cancels pending playback", async () => {
      enableWithoutPreview();
      const uninstall = audio.installInteractionSounds();
      assert.equal(await audio.playInteractionSound(), true);
      const source = sources.at(-1);
      hidden = true;
      document.dispatchEvent(new Event("visibilitychange"));
      assert.equal(source.stops, 1);
      assert.equal(await audio.playInteractionSound(), false);
      hidden = false;
      let finish;
      context.state = "suspended";
      context.resume = () => new Promise(resolve => { finish = () => { context.state = "running"; resolve(); }; });
      const pending = audio.playInteractionSound();
      audio.setSoundEffectsEnabled(false);
      finish();
      assert.equal(await pending, false);
      uninstall();
    });

    await t.test("one trusted click covers buttons, links, keyboard activation and iOS haptic forwarding", async () => {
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
        const before = sources.length;
        click({ target, isTrusted: true, button: 0, ...overrides });
        await flush();
        return sources.length - before;
      };
      assert.equal(await dispatch(add.firstChild), 1);
      add.click();
      await flush();
      assert.equal(actions, 1, "normal action still executes");
      assert.equal(await dispatch(add, { isTrusted: false }), 0);
      assert.equal(await dispatch(add, { button: 2 }), 0);
      assert.equal(await dispatch(document.querySelector("a"), { detail: 0 }), 1, "keyboard activation works");
      for (const selector of ['input[type="text"]', 'button[disabled]', 'button[aria-disabled]', '[data-click-sound="off"]']) {
        assert.equal(await dispatch(document.querySelector(selector)), 0, selector);
      }
      assert.equal(await dispatch(document.querySelector(".haptic-tap-target__switch")), 1);
      assert.equal(await dispatch(document.querySelector(".haptic-tap-target button"), { isTrusted: false }), 0);
      uninstall();
      spy.mock.restore();
    });

    await t.test("another tab muting stops sound and cleanup removes listeners", async () => {
      enableWithoutPreview();
      const uninstall = audio.installInteractionSounds();
      assert.equal(await audio.playInteractionSound(), true);
      const source = sources.at(-1);
      storage.setItem(audio.SOUND_EFFECTS_STORAGE_KEY, "false");
      window.dispatchEvent(new window.StorageEvent("storage", { key: audio.SOUND_EFFECTS_STORAGE_KEY, newValue: "false" }));
      assert.equal(source.stops, 1);
      uninstall();
      enableWithoutPreview();
      window.dispatchEvent(new window.StorageEvent("storage", { key: audio.SOUND_EFFECTS_STORAGE_KEY }));
      assert.equal(source.stops, 1, "uninstalled listeners no longer react");
    });

    await t.test("blocked browser audio and stop failures never throw into the UI", async () => {
      enableWithoutPreview();
      context.state = "suspended";
      context.resume = () => Promise.reject(new Error("NotAllowedError"));
      assert.equal(await audio.playInteractionSound(), false);
      now += 150;
      context.state = "running";
      assert.equal(await audio.playInteractionSound(), true);
      sources.at(-1).stop = () => { throw new Error("Already stopped"); };
      assert.doesNotThrow(() => audio.setSoundEffectsEnabled(false));
      const Constructor = window.AudioContext;
      window.AudioContext = undefined;
      enableWithoutPreview();
      assert.equal(await audio.playInteractionSound(), false);
      window.AudioContext = Constructor;
    });

    await t.test("returning shoppers prepare enabled audio before tapping without autoplay", async () => {
      enableWithoutPreview();
      const freshAudio = await import("../src/utils/interactionSound.js?warmup-check");
      context.state = "suspended";
      let resumes = 0;
      context.resume = async () => { resumes++; context.state = "running"; };
      const beforeFetch = fetches, beforeDecode = decodes, beforeStart = sources.length;
      const uninstall = freshAudio.installInteractionSounds();
      try {
        await flush();
        assert.equal(fetches, beforeFetch + 1);
        assert.equal(decodes, beforeDecode + 1);
        assert.equal(resumes, 0, "preparation does not bypass the user gesture");
        assert.equal(sources.length, beforeStart, "loading the page is silent");
        context.state = "running";
        const played = freshAudio.playInteractionSound();
        assert.equal(sources.length, beforeStart + 1, "prepared buffer is immediately usable");
        assert.equal(await played, true);
      } finally {
        uninstall();
      }
    });
  } finally {
    audio.setSoundEffectsEnabled(false);
    window.happyDOM.abort();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});
