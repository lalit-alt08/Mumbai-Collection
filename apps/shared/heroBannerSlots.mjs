export const HERO_SLOTS_PER_CAROUSEL = 6;
export const MAX_HERO_BANNERS = 2 * HERO_SLOTS_PER_CAROUSEL;
export const TOP_HERO_SLOTS = [1, 2, 3, 7, 8, 9];
export const MIDDLE_HERO_SLOTS = [4, 5, 6, 10, 11, 12];

export function getHeroSlot(banner, index) {
  return banner?.hero_slot ?? index + 1;
}
