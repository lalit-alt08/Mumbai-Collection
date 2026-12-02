const STARTUP_TIMEOUT_MS = 2500;

export function watchBannerPlayback(video, { isInView, hasPlayed, onPlaying, onFallback }, page = document, browser = window) {
  let deadline;
  let disposed = false;
  let failed = false;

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

    if (!hasPlayed && deadline === undefined) deadline = setTimeout(showFallback, STARTUP_TIMEOUT_MS);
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
  page.addEventListener("visibilitychange", syncPlayback);
  browser.addEventListener("pageshow", syncPlayback);
  if (video.error) showFallback();
  else syncPlayback();

  return () => {
    disposed = true;
    clearDeadline();
    video.removeEventListener("playing", handlePlaying);
    video.removeEventListener("error", showFallback);
    page.removeEventListener("visibilitychange", syncPlayback);
    browser.removeEventListener("pageshow", syncPlayback);
  };
}
