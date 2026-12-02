import { useEffect, useState } from "react";
import { BANNERS_RECOVERY_DELAY_MS, getBanners } from "../services/productService.js";

const REFRESH_INTERVAL_MS = 5 * 60_000;

export function useHomepageBanners() {
  const [data, setData] = useState(null);

  useEffect(() => {
    let mounted = true;
    let pending = false;
    let timer;

    const refresh = async (force = false) => {
      if (!mounted || pending || document.visibilityState === "hidden") return;
      clearTimeout(timer);
      pending = true;
      let needsRecovery = true;
      try {
        const next = await getBanners({ force });
        if (mounted) setData(next);
        needsRecovery = next.degraded === true;
      } catch {
        if (mounted) setData((current) => current ?? {});
      } finally {
        pending = false;
        if (mounted) {
          const delay = needsRecovery ? BANNERS_RECOVERY_DELAY_MS : REFRESH_INTERVAL_MS;
          timer = setTimeout(() => refresh(needsRecovery), delay);
        }
      }
    };

    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    const onPageShow = (event) => {
      if (event.persisted) onVisible();
    };

    void refresh();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      mounted = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, []);

  return data;
}
