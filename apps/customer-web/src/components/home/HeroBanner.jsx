import { useState, useEffect, useCallback } from "react";
import { Link } from "react-router-dom";

import { Swiper, SwiperSlide } from "swiper/react";
import { Autoplay } from "swiper/modules";

import "swiper/css";

import { useMediaQuery } from "../../hooks/useMediaQuery.js";
import { resolveMediaUrl } from "../../utils/imageUtils.js";
import BannerVideo from "./BannerVideo.jsx";
import { HERO_SLOTS_PER_CAROUSEL } from "../../../../shared/heroBannerSlots.mjs";

const heroSize = "aspect-video sm:aspect-[16/6] md:max-h-[300px] lg:max-h-[340px]";

function HeroBanner({ data, prioritizeImage = true, borderBeam = false }) {
  const loading = data === null;
  const banners = (data?.banners ?? [])
    .filter((banner) => banner && banner.is_active !== false &&
      (banner.desktop_image || banner.mobile_image || (banner.media_type === "video" && banner.video_url)))
    .slice(0, HERO_SLOTS_PER_CAROUSEL);
  const [failedImages, setFailedImages] = useState({});
  const [activeSlideIndex, setActiveSlideIndex] = useState(0);
  const [swiperInstance, setSwiperInstance] = useState(null);
  const [unavailableVideos, setUnavailableVideos] = useState({});
  const handleVideoUnavailable = useCallback((src) => {
    setUnavailableVideos((current) => current[src] ? current : { ...current, [src]: true });
  }, []);
  const handleVideoAvailable = useCallback((src) => {
    setUnavailableVideos((current) => {
      if (!current[src]) return current;
      const next = { ...current };
      delete next[src];
      return next;
    });
  }, []);
  const reduceMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const isMobile = useMediaQuery("(max-width: 767px)");
  const thinBanner = data?.thin_banner;
  const hasPrimaryThinBanner = isMobile && thinBanner?.image && thinBanner.is_active !== false;

  useEffect(() => {
    if (data?.success && !data.degraded) setFailedImages({});
  }, [data]);

  const activeBanner = banners[activeSlideIndex];
  const activeVideoSrc = activeBanner?.media_type === "video" ? resolveMediaUrl(activeBanner.video_url) : "";
  const waitForVideo = Boolean(activeVideoSrc && !reduceMotion && !unavailableVideos[activeVideoSrc]);

  useEffect(() => {
    if (!swiperInstance || swiperInstance.destroyed || !swiperInstance.autoplay) return;
    if ((waitForVideo || banners.length <= 1) && swiperInstance.autoplay.running) swiperInstance.autoplay.stop();
    else if (!waitForVideo && banners.length > 1 && !swiperInstance.autoplay.running) swiperInstance.autoplay.start();
  }, [swiperInstance, waitForVideo, activeSlideIndex, banners.length]);

  if (loading) {
    return (
      <div className={`${heroSize} -mx-2 sm:mx-0 rounded-[18px] sm:rounded-[22px] bg-[#FFFFFF] border border-[#E2E8F0]/60 animate-pulse`} />
    );
  }

  // If no live banners are configured, do not render static placeholders
  if (banners.length === 0) {
    return null;
  }

  const isMultiSlide = banners.length > 1;

  const carousel = (
    <Swiper
      key={banners.map((banner, index) => banner.id || index).join(":")}
      modules={[Autoplay]}
      autoplay={
        isMultiSlide
          ? {
              delay: 5000,
              disableOnInteraction: false,
              waitForTransition: !reduceMotion,
            }
          : false
      }
      speed={reduceMotion ? 0 : 700}
      loop={isMultiSlide}
      onSwiper={(swiper) => {
        setSwiperInstance(swiper);
        setActiveSlideIndex(swiper.realIndex ?? swiper.activeIndex ?? 0);
      }}
      onSlideChange={(swiper) => setActiveSlideIndex(swiper.realIndex ?? swiper.activeIndex ?? 0)}
      className="home-hero-carousel relative z-10 overflow-hidden rounded-[18px] sm:rounded-[22px] bg-[#FFFFFF]"
    >
        {banners.map((item, index) => {
          const rawDesktop = item.desktop_image || item.mobile_image;
          const rawMobile = item.mobile_image || item.desktop_image;
          const desktopSrc = resolveMediaUrl(rawDesktop);
          const mobileSrc = resolveMediaUrl(rawMobile);
          const hasDistinctImages = Boolean(desktopSrc && mobileSrc && desktopSrc !== mobileSrc);
          const imageKey = `${item.id}:${desktopSrc}:${mobileSrc}`;
          const videoSrc = item.media_type === "video" ? resolveMediaUrl(item.video_url) : "";
          const title = item.title || "Mumbai Collection Promotional Banner";
          const primaryImage = prioritizeImage && index === 0 && !hasPrimaryThinBanner;
          const image = (
            <img
              src={desktopSrc || mobileSrc}
              alt={title}
              width="1600"
              height="700"
              loading={primaryImage ? "eager" : "lazy"}
              decoding="async"
              onError={() => setFailedImages((current) => ({ ...current, [imageKey]: true }))}
              fetchPriority={primaryImage ? "high" : "auto"}
              className={`${heroSize} w-full rounded-[18px] sm:rounded-[22px] object-cover`}
            />
          );

          const BannerImage = (!desktopSrc && !mobileSrc) || failedImages[imageKey] ? (
            <div className={`${heroSize} flex items-center justify-center bg-gray-100 text-gray-600`}>
              {item.title || "Promotion"}
            </div>
          ) : hasDistinctImages ? (
            <picture className="block w-full">
              <source media="(max-width: 639px)" srcSet={mobileSrc} />
              <source media="(min-width: 640px)" srcSet={desktopSrc} />
              {image}
            </picture>
          ) : image;

          const SlideContent = videoSrc ? (
            <BannerVideo
              key={videoSrc}
              src={videoSrc}
              active={index === activeSlideIndex}
              reduceMotion={reduceMotion}
              label={title}
              className={`${heroSize} relative w-full overflow-hidden rounded-[18px] sm:rounded-[22px] bg-[#F0F8E8]`}
              fallback={BannerImage}
              onUnavailable={handleVideoUnavailable}
              onAvailable={handleVideoAvailable}
              onEnded={isMultiSlide ? () => {
                if (index === activeSlideIndex && swiperInstance && !swiperInstance.destroyed) {
                  swiperInstance.slideNext();
                }
              } : undefined}
            />
          ) : (
            BannerImage
          );

          return (
            <SwiperSlide
              key={item.id || index}
            >
              {item.link ? (
                <Link to={item.link} aria-label={title} className="block w-full cursor-pointer focus:outline-none">
                  {SlideContent}
                </Link>
              ) : (
                <div className="block w-full">{SlideContent}</div>
              )}
            </SwiperSlide>
          );
        })}
    </Swiper>
  );

  if (!borderBeam) {
    return <div className="-mx-2 sm:mx-0">{carousel}</div>;
  }

  return (
    <div className="relative -mx-2 sm:mx-0">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -inset-1 overflow-hidden rounded-[22px] sm:rounded-[26px] opacity-60 blur-md"
      >
        <div className="hero-beam-gradient absolute inset-[-150%] will-change-transform" />
      </div>
      <div className="relative overflow-hidden rounded-[20px] sm:rounded-[24px] p-[2.5px]">
        <div
          aria-hidden="true"
          className="hero-beam-gradient pointer-events-none absolute inset-[-150%] will-change-transform"
        />
        {carousel}
      </div>
    </div>
  );
}

export default HeroBanner;
