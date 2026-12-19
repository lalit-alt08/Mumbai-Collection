const STARTUP_TIMEOUT_MS = 30000;
const STALL_TIMEOUT_MS = 10000;

export function watchBannerPlayback(video, { isInView, hasPlayed, onPlaying, onFallback, onAutoplayBlocked }, page = document, browser = window) {
  let deadline;
  let disposed = false;
  let failed = false;
  let autoplayBlocked = false;
  let lastPlaybackTime = video.currentTime;

  const canPlayNow = () => isInView() && page.visibilityState !== "hidden";
  const clearDeadline = () => {
    clearTimeout(deadline);
    deadline = undefined;
  };

  const clearGestureRetry = () => {
    page.removeEventListener("click", retryAfterGesture, true);
    page.removeEventListener("keydown", retryAfterGesture, true);
  };

  const retryAfterGesture = (event) => {
    if (disposed || failed || !autoplayBlocked || event.isTrusted === false || !canPlayNow()) return;
    if (event.type === "keydown" && event.key !== "Enter" && event.key !== " ") return;
    autoplayBlocked = false;
    clearGestureRetry();
    syncPlayback();
  };

  const showFallback = () => {
    if (disposed || failed) return;
    failed = true;
    clearDeadline();
    clearGestureRetry();
    video.pause();
    video.removeAttribute("src");
    video.load();
    onFallback();
  };

  const handlePlaying = () => {
    if (disposed || failed) return;
    hasPlayed = true;
    autoplayBlocked = false;
    clearDeadline();
    clearGestureRetry();
    onPlaying();
  };

  const watchForProgress = () => {
    if (disposed || failed || autoplayBlocked || !canPlayNow() || video.ended || deadline !== undefined) return;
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
    if (disposed || failed || !canPlayNow() || error?.name === "AbortError") return;
    if (error?.name === "NotAllowedError") {
      // Battery saver or browser policy may require a real tap. Keep the video
      // mounted and retry within that gesture instead of disabling it permanently.
      autoplayBlocked = true;
      clearDeadline();
      page.addEventListener("click", retryAfterGesture, true);
      page.addEventListener("keydown", retryAfterGesture, true);
      onAutoplayBlocked?.();
    } else showFallback();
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
    clearGestureRetry();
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
