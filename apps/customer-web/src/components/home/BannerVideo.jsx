import { useEffect, useRef, useState } from "react";

const STARTUP_TIMEOUT_MS = 1500;
const SLOW_CONNECTION = /^(slow-2g|2g|3g)$/;

export default function BannerVideo({ src, active = true, reduceMotion, label, className, fallback }) {
  const containerRef = useRef(null);
  const videoRef = useRef(null);
  const [inView, setInView] = useState(false);
  const [started, setStarted] = useState(false);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [preferImage] = useState(() => {
    const connection = globalThis.navigator?.connection;
    return globalThis.__MUMBAI_BANNER_IMAGE_ONLY__ ??
      (connection?.saveData === true || SLOW_CONNECTION.test(connection?.effectiveType));
  });
  const canPlay = Boolean(src) && !reduceMotion && !preferImage && !failed;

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
    return () => document.removeEventListener("visibilitychange", start);
  }, [canPlay, active, inView, started]);

  useEffect(() => {
    const video = videoRef.current;
    if (!canPlay || !started || !video) return;

    let deadline;
    let disposed = false;
    const showFallback = () => {
      clearTimeout(deadline);
      setFailed(true);
      video.removeAttribute("src");
      video.load();
    };
    const onPlaying = () => {
      clearTimeout(deadline);
      setReady(true);
    };
    const syncPlayback = () => {
      clearTimeout(deadline);
      if (!active || !inView || document.visibilityState === "hidden") {
        video.pause();
        return;
      }
      if (!ready) deadline = setTimeout(showFallback, STARTUP_TIMEOUT_MS);
      if (video.paused) {
        video.muted = true;
        video.defaultMuted = true;
        video.play()?.catch((error) => {
          if (!disposed && error?.name !== "AbortError") showFallback();
        });
      }
    };

    video.addEventListener("playing", onPlaying);
    video.addEventListener("error", showFallback);
    document.addEventListener("visibilitychange", syncPlayback);
    if (video.error) showFallback();
    else syncPlayback();
    return () => {
      disposed = true;
      clearTimeout(deadline);
      video.removeEventListener("playing", onPlaying);
      video.removeEventListener("error", showFallback);
      document.removeEventListener("visibilitychange", syncPlayback);
    };
  }, [canPlay, active, inView, started, ready]);

  return (
    <div ref={containerRef} className={className}>
      {!canPlay && fallback}
      {canPlay && started && (
        <video
          ref={videoRef}
          src={src}
          muted
          playsInline
          loop
          preload="auto"
          disablePictureInPicture
          aria-label={label}
          className={`pointer-events-none absolute inset-0 h-full w-full object-cover ${ready ? "opacity-100" : "opacity-0"}`}
        />
      )}
    </div>
  );
}
