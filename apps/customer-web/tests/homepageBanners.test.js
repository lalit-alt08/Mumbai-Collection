import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

test("Homepage banner loading", async (t) => {
  await t.test("Reuses the early /api/banners response without another read", async () => {
    const { getBanners, _setCatalogClientForTesting } = await import("../src/services/productService.js");
    const prevWindow = globalThis.window;
    let networkCalls = 0;
    try {
      const earlyPayload = {
        success: true,
        banners: [{ id: "hero-1", desktop_image: "/api/media/uploads/h.webp?v=1", is_active: true }],
        thin_banner: { id: "thin-1", image: "/banners/welcome-thin-banner.webp", is_active: true },
      };
      globalThis.window = { __MUMBAI_EARLY_BANNERS__: Promise.resolve(earlyPayload) };
      _setCatalogClientForTesting({
        async get() {
          networkCalls += 1;
          return { data: earlyPayload };
        },
      });
      const result = await getBanners();
      assert.deepEqual(result, earlyPayload);
      assert.equal(networkCalls, 0, "getBanners must reuse early head fetch when available");
    } finally {
      globalThis.window = prevWindow;
    }

  });

  await t.test("Preloads the primary image while a banner video starts", async () => {
    const indexHtmlSrc = readFileSync(new URL("../index.html", import.meta.url), "utf8");
    const script = Array.from(indexHtmlSrc.matchAll(/<script>([\s\S]*?)<\/script>/g), ([, body]) => body)
      .find((body) => body.includes("__MUMBAI_EARLY_BANNERS__"));
    assert.ok(script);
    assert.match(script, /\.finally\(clearDeadline\)/);
    assert.ok(indexHtmlSrc.indexOf(script) < indexHtmlSrc.indexOf("fonts.googleapis.com/css2"));

    const thin = { media_type: "video", video_url: "/thin.mp4?v=2", image: "/thin.webp?v=2" };
    const hero = { desktop_image: "/hero.webp?v=3", mobile_image: "/hero-mobile.webp?v=3" };
    const videoHero = { ...hero, media_type: "video", video_url: "/hero.mp4?v=4" };

    const preloads = async ({
      width, reducedMotion = false, connection, thinBanner = thin, primaryHero = hero,
    }) => {
      const links = [];
      const window = {
        location: { pathname: "/", protocol: "https:" },
        navigator: { connection },
        matchMedia: (query) => ({
          matches: query.includes("reduced-motion") ? reducedMotion : width <= Number(query.match(/\d+/)[0]),
        }),
      };
      const document = {
        createElement: () => ({ setAttribute() {} }),
        head: { appendChild: (link) => links.push(link.href) },
      };
      runInNewContext(script, {
        window,
        document,
        fetch: async () => ({
          ok: true,
          json: async () => ({ success: true, banners: [primaryHero], thin_banner: thinBanner }),
        }),
      });
      assert.ok(await window.__MUMBAI_EARLY_BANNERS__, "early response should remain available to React");
      return links;
    };

    assert.deepEqual(await preloads({ width: 390 }), [thin.image]);
    assert.deepEqual(await preloads({ width: 390, connection: { effectiveType: "4g" } }), [thin.image]);
    assert.deepEqual(await preloads({ width: 390, connection: { effectiveType: "4g", saveData: true } }), [thin.image]);
    for (const effectiveType of ["slow-2g", "2g", "3g"]) {
      assert.deepEqual(await preloads({ width: 390, connection: { effectiveType } }), [thin.image]);
    }
    assert.deepEqual(await preloads({ width: 390, thinBanner: { ...thin, is_active: false } }), [hero.mobile_image]);
    assert.deepEqual(await preloads({ width: 1280 }), [hero.desktop_image]);
    assert.deepEqual(await preloads({ width: 1280, primaryHero: videoHero }), [hero.desktop_image]);
    assert.deepEqual(await preloads({ width: 1280, primaryHero: videoHero, reducedMotion: true }), [hero.desktop_image]);
  });

  await t.test("Banner outages keep healthy content with a short cache lifetime", async (st) => {
    const { getBanners, _setCatalogClientForTesting } = await import("../src/services/productService.js?outage");
    let now = Date.now();
    st.mock.method(Date, "now", () => now);
    const old = { success: true, banners: [{ id: "old" }], thin_banner: { id: "thin" } };
    const fresh = { success: true, banners: [{ id: "new" }], thin_banner: null };
    const responses = [old, { success: true, degraded: true, banners: [], thin_banner: null }, fresh];
    let calls = 0;
    _setCatalogClientForTesting({ get: async () => ({ data: responses[calls++] }) });

    assert.deepEqual(await getBanners(), old);
    assert.deepEqual(await getBanners({ force: true }), { ...old, degraded: true });
    assert.equal((await getBanners()).degraded, true);
    assert.equal(calls, 2);
    now += 5_000;
    assert.deepEqual(await getBanners(), fresh);
    assert.equal(calls, 3);
  });

  await t.test("A refresh waits for an ordinary banner read and coalesces with other refreshes", async () => {
    const { getBanners, _setCatalogClientForTesting } = await import("../src/services/productService.js?refresh");
    const calls = [];
    let finishRead;
    const body = { success: true, banners: [], thin_banner: null };
    _setCatalogClientForTesting({
      get: (_path, options) => {
        calls.push(options?.params?.force);
        if (!options?.params?.force) return new Promise((resolve) => { finishRead = resolve; });
        return Promise.resolve({ data: body });
      },
    });

    const ordinary = getBanners();
    const refresh = getBanners({ force: true });
    const secondRefresh = getBanners({ force: true });
    await Promise.resolve();
    finishRead({ data: body });
    await Promise.all([ordinary, refresh, secondRefresh]);
    assert.deepEqual(calls, [undefined, "true"]);
  });
});
