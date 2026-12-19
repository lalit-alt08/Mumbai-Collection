import { useEffect, useRef, useState } from "react";
import { watchBannerPlayback } from "../../utils/bannerPlayback.js";

export default function BannerVideo({ src, active = true, label, className, fallback, onEnded, onUnavailable, onAvailable }) {
  const containerRef = useRef(null);
  const videoRef = useRef(null);
  const [inView, setInView] = useState(false);
  const [started, setStarted] = useState(false);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const canPlay = Boolean(src) && !failed;

  useEffect(() => {
    if (!active) return;
    if (canPlay && !autoplayBlocked) onAvailable?.(src);
    else onUnavailable?.(src);
  }, [active, canPlay, autoplayBlocked, onUnavailable, onAvailable, src]);

  useEffect(() => {
    if (!canPlay) {
      setInView(false);
      setStarted(false);
      setReady(false);
      return;
    }
    if (typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }

    const observer = new IntersectionObserver(([entry]) => {
      setInView(entry.isIntersecting);
    });
    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, [canPlay]);

  useEffect(() => {
    if (!canPlay || !active || !inView || started) return;
    const start = () => {
      if (document.visibilityState !== "hidden") setStarted(true);
    };
    start();
    document.addEventListener("visibilitychange", start);
    window.addEventListener("pageshow", start);
    return () => {
      document.removeEventListener("visibilitychange", start);
      window.removeEventListener("pageshow", start);
    };
  }, [canPlay, active, inView, started]);

  useEffect(() => {
    const video = videoRef.current;
    if (!canPlay || !started || !video) return;

    return watchBannerPlayback(video, {
      isInView: () => active && inView,
      hasPlayed: ready,
      onPlaying: () => { setReady(true); setAutoplayBlocked(false); },
      onAutoplayBlocked: () => { setReady(false); setAutoplayBlocked(true); },
      onFallback: () => setFailed(true),
    });
  }, [canPlay, active, inView, started, ready]);

  return (
    <div ref={containerRef} className={className}>
      {fallback}
      {canPlay && started && (
        <video
          ref={videoRef}
          src={src}
          muted
          playsInline
          loop={!onEnded}
          onEnded={onEnded}
          preload="auto"
          disablePictureInPicture
          aria-label={label}
          className={`pointer-events-none absolute inset-0 h-full w-full object-cover transition-opacity duration-300 motion-reduce:transition-none ${ready ? "opacity-100" : "opacity-0"}`}
        />
      )}
    </div>
  );
}
