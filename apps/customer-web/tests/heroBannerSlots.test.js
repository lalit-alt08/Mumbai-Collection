import test from "node:test";
import assert from "node:assert/strict";
import { getHeroSlot, TOP_HERO_SLOTS, MIDDLE_HERO_SLOTS, MAX_HERO_BANNERS } from "../../shared/heroBannerSlots.mjs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";

test("expanded hero slots preserve the placement of existing banners", () => {
  assert.deepEqual(TOP_HERO_SLOTS, [1, 2, 3, 7, 8, 9]);
  assert.deepEqual(MIDDLE_HERO_SLOTS, [4, 5, 6, 10, 11, 12]);
  assert.equal(new Set([...TOP_HERO_SLOTS, ...MIDDLE_HERO_SLOTS]).size, MAX_HERO_BANNERS);
  assert.equal(getHeroSlot({}, 3), 4);
  assert.equal(getHeroSlot({ hero_slot: 10 }, 3), 10);
});

test("the hero carousel renders all six configured slides", async () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const server = await createServer({ root, configFile: false, server: { middlewareMode: true, hmr: false }, appType: "custom", oxc: { jsx: { runtime: "automatic" } } });
  try {
    const { default: HeroBanner } = await server.ssrLoadModule("/src/components/home/HeroBanner.jsx");
    const banners = Array.from({ length: 6 }, (_, index) => ({
      id: `hero-${index + 1}`,
      title: `Slide ${index + 1}`,
      desktop_image: `/slide-${index + 1}.webp`,
      is_active: true,
    }));
    const markup = renderToStaticMarkup(React.createElement(HeroBanner, { data: { banners } }));
    for (let index = 1; index <= 6; index++) {
      assert.match(markup, new RegExp(`alt="Slide ${index}"`));
    }
  } finally {
    await server.close();
  }
});
