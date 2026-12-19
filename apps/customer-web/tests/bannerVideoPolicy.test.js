import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { Window } from "happy-dom";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";

test("banner settings never suppress an available video and browser-denied playback can recover", async t => {
  const window = new Window({ url: "https://store.test/" });
  const saved = new Map();
  let denyAutoplay = false, attempts = 0;
  window.matchMedia = query => ({ matches: query.includes("reduced-motion"), addEventListener() {}, removeEventListener() {} });
  Object.defineProperty(window.document, "visibilityState", { configurable: true, value: "visible" });
  const media = window.HTMLMediaElement.prototype;
  media.canPlayType = () => "";
  media.play = function () {
    attempts++;
    if (denyAutoplay) return Promise.reject({ name: "NotAllowedError" });
    Object.defineProperty(this, "paused", { configurable: true, value: false });
    queueMicrotask(() => this.dispatchEvent(new window.Event("playing")));
    return Promise.resolve();
  };
  media.pause = function () { Object.defineProperty(this, "paused", { configurable: true, value: true }); };
  media.load = function () {};
  for (const [key, value] of Object.entries({
    window, document: window.document, navigator: window.navigator, Event: window.Event,
    IS_REACT_ACT_ENVIRONMENT: true,
    __MUMBAI_BANNER_IMAGE_ONLY__: true,
    IntersectionObserver: class {
      constructor(callback) { this.callback = callback; }
      observe() { this.callback([{ isIntersecting: true }]); }
      disconnect() {}
    },
  })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const server = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)), configFile: false, appType: "custom",
    server: { middlewareMode: true, hmr: false }, oxc: { jsx: { runtime: "automatic" } },
    plugins: [{ name: "observe-carousel-autoplay", transform(source, id) {
      if (!id.replaceAll("\\", "/").endsWith("/src/components/home/HeroBanner.jsx")) return;
      return source.replace('import { Swiper, SwiperSlide } from "swiper/react";', `
        import ReactFixture from "react";
        function Swiper(props) {
          ReactFixture.useEffect(() => { props.onSwiper(window.bannerTestSwiper); }, []);
          return ReactFixture.createElement("div", null, props.children);
        }
        function SwiperSlide(props) { return props.children; }
      `);
    } }],
  });
  let root;
  try {
    const { createRoot } = await import("react-dom/client");
    const { default: BannerVideo } = await server.ssrLoadModule("/src/components/home/BannerVideo.jsx");
    const { default: HeroBanner } = await server.ssrLoadModule("/src/components/home/HeroBanner.jsx");
    const host = window.document.createElement("div");
    window.document.body.append(host);
    let mountId = 0;
    const mount = async (Component, props) => {
      if (root) await act(async () => root.unmount());
      root = createRoot(host);
      await act(async () => root.render(React.createElement(Component, { ...props, key: ++mountId })));
    };
    const fallback = React.createElement("img", { src: "/poster.webp", alt: "Promotion image" });
    for (const effectiveType of ["slow-2g", "2g", "3g", "4g"]) {
      await t.test(`video starts with Data Saver, reduced motion and ${effectiveType}`, async () => {
        Object.defineProperty(window.navigator, "connection", { configurable: true, value: { saveData: true, effectiveType } });
        const before = attempts;
        await mount(BannerVideo, { src: "/promotion.mp4", label: "Promotion", reduceMotion: true, fallback });
        assert.ok(attempts > before);
        assert.equal(host.querySelector("video")?.getAttribute("src"), "/promotion.mp4");
        assert.match(host.querySelector("video").className, /opacity-100/);
        assert.equal(host.querySelector("video").muted, true);
        assert.ok(host.querySelector("img"), "poster remains available underneath playback");
      });
    }

    await t.test("an inactive slide does not start in the background", async () => {
      const before = attempts;
      await mount(BannerVideo, { src: "/promotion.mp4", active: false, fallback });
      assert.equal(attempts, before);
      assert.equal(host.querySelector("video"), null);
    });

    const banners = [
      { id: "video", media_type: "video", video_url: "/promotion.mp4", desktop_image: "/poster.webp" },
      { id: "photo", desktop_image: "/second.webp" },
    ];
    const createSwiper = () => ({
      realIndex: 0, destroyed: false, stops: 0, starts: 0,
      autoplay: {
        running: true,
        stop() { window.bannerTestSwiper.stops++; this.running = false; },
        start() { window.bannerTestSwiper.starts++; this.running = true; },
      },
      slideNext() {},
    });
    await t.test("reduced-motion carousels still wait for their video to finish", async () => {
      window.bannerTestSwiper = createSwiper();
      await mount(HeroBanner, { data: { banners } });
      assert.ok(window.bannerTestSwiper.stops > 0);
      assert.equal(window.bannerTestSwiper.autoplay.running, false);
    });

    await t.test("autoplay denial releases image slides and a real tap restores video playback", async () => {
      denyAutoplay = true;
      window.bannerTestSwiper = createSwiper();
      await mount(HeroBanner, { data: { banners } });
      assert.ok(host.querySelector("video"), "permission denial does not unmount the video");
      assert.equal(window.bannerTestSwiper.autoplay.running, true, "image slides can continue");
      denyAutoplay = false;
      const tap = new window.Event("click");
      Object.defineProperty(tap, "isTrusted", { value: true });
      await act(async () => window.document.dispatchEvent(tap));
      assert.match(host.querySelector("video").className, /opacity-100/);
      assert.equal(window.bannerTestSwiper.autoplay.running, false, "a recovered video gets its full duration");
    });
  } finally {
    if (root) await act(async () => root.unmount());
    await server.close();
    window.happyDOM.abort();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});
