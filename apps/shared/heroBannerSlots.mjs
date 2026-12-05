export const HERO_SLOTS_PER_CAROUSEL = 3;
export const MAX_HERO_BANNERS = 2 * HERO_SLOTS_PER_CAROUSEL;

export function getHeroSlot(banner, index) {
  return banner?.hero_slot ?? index + 1;
}
