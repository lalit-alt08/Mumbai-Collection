const RETRY_DELAYS_MS = [10_000, 20_000, 40_000, 60_000];
const MIN_WAKE_GAP_MS = 2_000;

export function startSessionReconnect(refresh, page = document, browser = window) {
  let timer;
  let attempt = 0;
  let inFlight = false;
  let stopped = false;
  let lastStartedAt = -Infinity;

  const canRetry = () => !stopped && page.visibilityState !== "hidden" && browser.navigator.onLine !== false;
  const clearTimer = () => browser.clearTimeout(timer);
  const schedule = (delay = RETRY_DELAYS_MS[attempt] + Math.floor(Math.random() * 1_000)) => {
    if (canRetry()) timer = browser.setTimeout(retry, delay);
  };

  async function retry() {
    clearTimer();
    if (!canRetry() || inFlight) return;

    lastStartedAt = Date.now();
    inFlight = true;
    try {
      const result = await refresh();
      if (result.ok || result.reason === "unauthorized" || result.reason === "logged_out") {
        stop();
      } else if (result.reason === "unavailable") {
        attempt = Math.min(attempt + 1, RETRY_DELAYS_MS.length - 1);
      }
    } finally {
      inFlight = false;
      schedule();
    }
  }

  function onConnectionOrVisibilityChange() {
    clearTimer();
    if (!canRetry() || inFlight) return;

    const wait = MIN_WAKE_GAP_MS - (Date.now() - lastStartedAt);
    if (wait > 0) schedule(wait);
    else void retry();
  }

  function stop() {
    stopped = true;
    clearTimer();
    page.removeEventListener("visibilitychange", onConnectionOrVisibilityChange);
    browser.removeEventListener("online", onConnectionOrVisibilityChange);
    browser.removeEventListener("offline", onConnectionOrVisibilityChange);
  }

  page.addEventListener("visibilitychange", onConnectionOrVisibilityChange);
  browser.addEventListener("online", onConnectionOrVisibilityChange);
  browser.addEventListener("offline", onConnectionOrVisibilityChange);
  schedule();
  return stop;
}
