import test from "node:test";
import assert from "node:assert/strict";
import { getHeroSlot, TOP_HERO_SLOTS, MIDDLE_HERO_SLOTS, MAX_HERO_BANNERS } from "../../shared/heroBannerSlots.mjs";

test("expanded hero slots preserve the placement of existing banners", () => {
  assert.deepEqual(TOP_HERO_SLOTS, [1, 2, 3, 7, 8, 9]);
  assert.deepEqual(MIDDLE_HERO_SLOTS, [4, 5, 6, 10, 11, 12]);
  assert.equal(new Set([...TOP_HERO_SLOTS, ...MIDDLE_HERO_SLOTS]).size, MAX_HERO_BANNERS);
  assert.equal(getHeroSlot({}, 3), 4);
  assert.equal(getHeroSlot({ hero_slot: 10 }, 3), 10);
});
