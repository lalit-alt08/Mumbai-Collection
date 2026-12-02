import { useState } from "react";
import { Link } from "react-router-dom";
import { useMediaQuery } from "../../hooks/useMediaQuery.js";
import { resolveMediaUrl } from "../../utils/imageUtils.js";
import BannerVideo from "./BannerVideo.jsx";

const DEFAULT_BANNER_IMAGE = "/banners/welcome-thin-banner.webp";

export default function MobileThinBanner({ banner, loading }) {
  const isMobile = useMediaQuery("(max-width: 767px)", true);
  const reduceMotion = useMediaQuery("(prefers-reduced-motion: reduce)");

  const [failedImage, setFailedImage] = useState(null);

  if (!isMobile) return null;
  if (loading) {
    return <div className="w-full aspect-[3/1] rounded-[14px] sm:rounded-[18px] bg-transparent animate-pulse" />;
  }
  if (!banner?.image || banner.is_active === false) return null;

  const title = banner.title || "Welcome to Mumbai Collection";
  const imageSrc = resolveMediaUrl(banner.image);
  const posterSrc = !imageSrc || failedImage === imageSrc ? DEFAULT_BANNER_IMAGE : imageSrc;
  const videoSrc = banner.media_type === "video" ? resolveMediaUrl(banner.video_url) : "";
  const image = (
    <img
      src={posterSrc}
      onError={posterSrc === DEFAULT_BANNER_IMAGE ? undefined : () => setFailedImage(imageSrc)}
      alt={title}
      className="absolute inset-0 h-full w-full object-cover"
      loading="eager"
      fetchPriority="high"
      decoding="async"
    />
  );
  const visual = videoSrc ? (
    <BannerVideo
      key={videoSrc}
      src={videoSrc}
      reduceMotion={reduceMotion}
      label={title}
      className="absolute inset-0"
      fallback={image}
    />
  ) : image;

  return (
    <div className="relative w-full aspect-[3/1] overflow-hidden rounded-[14px] sm:rounded-[18px] bg-[#F0F8E8]">
      {banner.link ? (
        <Link to={banner.link} aria-label={title} className="absolute inset-0 block">
          {visual}
        </Link>
      ) : visual}
    </div>
  );
}
