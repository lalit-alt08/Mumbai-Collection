const STARTUP_TIMEOUT_MS = 6000;
const STALL_TIMEOUT_MS = 10000;

export function watchBannerPlayback(video, { isInView, hasPlayed, onPlaying, onFallback }, page = document, browser = window) {
  let deadline;
  let disposed = false;
  let failed = false;
  let lastPlaybackTime = video.currentTime;

  const canPlayNow = () => isInView() && page.visibilityState !== "hidden";
  const clearDeadline = () => {
    clearTimeout(deadline);
    deadline = undefined;
  };

  const showFallback = () => {
    if (disposed || failed) return;
    failed = true;
    clearDeadline();
    video.pause();
    video.removeAttribute("src");
    video.load();
    onFallback();
  };

  const handlePlaying = () => {
    hasPlayed = true;
    clearDeadline();
    onPlaying();
  };

  const watchForProgress = () => {
    if (disposed || failed || !canPlayNow() || video.ended || deadline !== undefined) return;
    deadline = setTimeout(() => {
      deadline = undefined;
      if (canPlayNow() && !video.ended) showFallback();
    }, hasPlayed ? STALL_TIMEOUT_MS : STARTUP_TIMEOUT_MS);
  };

  const handleProgress = () => {
    if (hasPlayed && video.currentTime !== lastPlaybackTime) {
      lastPlaybackTime = video.currentTime;
      clearDeadline();
      if (video.readyState < 3) watchForProgress();
    }
  };

  const handlePlayError = (error) => {
    if (error?.name !== "AbortError" && canPlayNow()) showFallback();
  };

  const syncPlayback = () => {
    if (disposed || failed) return;
    if (!canPlayNow()) {
      clearDeadline();
      video.pause();
      return;
    }

    if (!hasPlayed || video.readyState < 3) watchForProgress();
    if (!video.paused) return;
    video.muted = true;
    video.defaultMuted = true;
    try {
      video.play()?.catch(handlePlayError);
    } catch (error) {
      handlePlayError(error);
    }
  };

  video.addEventListener("playing", handlePlaying);
  video.addEventListener("error", showFallback);
  video.addEventListener("waiting", watchForProgress);
  video.addEventListener("stalled", watchForProgress);
  video.addEventListener("timeupdate", handleProgress);
  video.addEventListener("ended", clearDeadline);
  page.addEventListener("visibilitychange", syncPlayback);
  browser.addEventListener("pageshow", syncPlayback);
  if (video.error) showFallback();
  else syncPlayback();

  return () => {
    disposed = true;
    clearDeadline();
    video.removeEventListener("playing", handlePlaying);
    video.removeEventListener("error", showFallback);
    video.removeEventListener("waiting", watchForProgress);
    video.removeEventListener("stalled", watchForProgress);
    video.removeEventListener("timeupdate", handleProgress);
    video.removeEventListener("ended", clearDeadline);
    page.removeEventListener("visibilitychange", syncPlayback);
    browser.removeEventListener("pageshow", syncPlayback);
  };
}
