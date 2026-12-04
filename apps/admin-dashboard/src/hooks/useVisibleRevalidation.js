import { useEffect, useRef } from "react";

/**
 * Revalidates page data when the app wakes from background/sleep,
 * returns from bfcache (persisted pageshow), or reconnects online.
 * Prevents overlapping in-flight calls and respects page busy states.
 *
 * @param {Function} onRevalidate - Callback to fetch fresh data.
 * @param {Function} [isBusy] - Optional function returning true if a fetch is already in flight.
 */
export function useVisibleRevalidation(onRevalidate, isBusy) {
  const onRevalidateRef = useRef(onRevalidate);
  onRevalidateRef.current = onRevalidate;
  const isBusyRef = useRef(isBusy);
  isBusyRef.current = isBusy;
  const inFlightRef = useRef(false);
  const pendingRef = useRef(false);
  const drainRef = useRef(null);
  const lastWakeRef = useRef(0);

  useEffect(() => {
    if (pendingRef.current) drainRef.current?.();
  });

  useEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") return;

    let disposed = false;
    const drain = async () => {
      if (disposed || !pendingRef.current || document.visibilityState !== "visible") return;
      if (inFlightRef.current || (typeof isBusyRef.current === "function" && isBusyRef.current())) return;
      if (typeof onRevalidateRef.current !== "function") return;

      try {
        pendingRef.current = false;
        inFlightRef.current = true;
        await onRevalidateRef.current();
      } catch (_) {
        // Handled by the page's own error boundary / state
      } finally {
        inFlightRef.current = false;
        if (!disposed && pendingRef.current) void drain();
      }
    };
    drainRef.current = drain;
    const triggerRevalidation = () => {
      const now = Date.now();
      if (now - lastWakeRef.current < 250) return;
      lastWakeRef.current = now;
      pendingRef.current = true;
      void drain();
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void triggerRevalidation();
      }
    };

    const handlePageShow = (event) => {
      // Restrict strictly to back-forward cache restores (bfcache); ordinary page loads already mount
      if (event?.persisted) {
        void triggerRevalidation();
      }
    };

    const handleOnline = () => {
      if (document.visibilityState === "visible") {
        void triggerRevalidation();
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pageshow", handlePageShow);
    window.addEventListener("online", handleOnline);

    return () => {
      disposed = true;
      pendingRef.current = false;
      drainRef.current = null;
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pageshow", handlePageShow);
      window.removeEventListener("online", handleOnline);
    };
  }, []);
}

export default useVisibleRevalidation;
