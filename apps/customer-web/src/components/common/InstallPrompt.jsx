import { useState, useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";
import { safeSessionStorage } from "../../utils/safeStorage.js";
import { X, Download } from "lucide-react";

export default function InstallPrompt() {
  const [deferredPrompt, setDeferredPrompt] = useState(null);
  const [showPrompt, setShowPrompt] = useState(false);

  const { pathname } = useLocation();
  const allowed = ["/", "/categories"].includes(pathname);
  const [isIOS, setIsIOS] = useState(false);
  const [showInstructions, setShowInstructions] = useState(false);
  const [installing, setInstalling] = useState(false);
  const busyRef = useRef(false);
  const timerRef = useRef(null);
  const mountedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    const standalone = window.matchMedia?.("(display-mode: standalone)").matches || navigator.standalone === true;
    if (standalone || safeSessionStorage.getItem("mumbai_pwa_dismissed")) return () => { mountedRef.current = false; };
    const ua = navigator.userAgent || "";
    const ios = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1);
    if (!ios && !/Android/i.test(ua)) return () => { mountedRef.current = false; };
    setIsIOS(ios);
    let dismissed = false;
    const schedulePrompt = (delay) => {
      clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        if (mountedRef.current && !dismissed) setShowPrompt(true);
      }, delay);
    };
    if (ios) schedulePrompt(8000);
    const onPrompt = (event) => {
      // A real browser event is authoritative even after a previous uninstall.
      if (dismissed || safeSessionStorage.getItem("mumbai_pwa_dismissed") || window.matchMedia?.("(display-mode: standalone)").matches) return;
      event.preventDefault();
      setDeferredPrompt(event);
      schedulePrompt(2000);
    };
    const onInstalled = () => {
      dismissed = true;
      clearTimeout(timerRef.current);
      setShowPrompt(false);
      setDeferredPrompt(null);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      mountedRef.current = false;
      clearTimeout(timerRef.current);
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  const handleInstallClick = async () => {
    if (isIOS) { setShowInstructions(true); return; }
    if (!deferredPrompt || busyRef.current) return;
    busyRef.current = true;
    setInstalling(true);
    try {
      await deferredPrompt.prompt();
      await deferredPrompt.userChoice;
    } catch {
      // Browser menus remain available if this one-use prompt becomes invalid.
    } finally {
      busyRef.current = false;
      if (mountedRef.current) {
        setInstalling(false);
        setShowPrompt(false);
        setDeferredPrompt(null);
      }
    }
  };

  const handleDismiss = () => {
    clearTimeout(timerRef.current);
    setShowPrompt(false);
    safeSessionStorage.setItem("mumbai_pwa_dismissed", "true");
  };

  if (!allowed || !showPrompt || (!isIOS && !deferredPrompt)) return null;

  return (
    <aside
      aria-label="Install app"
      className="md:hidden fixed top-3 left-3 right-3 z-[60] mx-auto max-w-md animate-in fade-in slide-in-from-top-4 duration-300"
    >
      <div className="flex items-center justify-between gap-3 rounded-2xl border border-[#E2E8F0] bg-[#FFFFFF]/95 p-3.5 shadow-2xl backdrop-blur-md">
        {/* App Icon */}
        <img
          src="/icons/icon-192.png"
          alt="Mumbai Collection"
          className="h-11 w-11 flex-shrink-0 rounded-xl shadow-md border border-[#E2E8F0]/80 object-cover"
        />

        {/* Text Info */}
        <div className="flex-1 min-w-0 pr-1">
          <h4 className="text-[14px] font-bold text-[#1E293B] truncate">
            Mumbai Collection
          </h4>
          <p className="text-[12px] text-[#64748B]">
            {showInstructions ? "Tap Share, then Add to Home Screen." : "Add the store to your Home Screen"}
          </p>
        </div>

        {/* Action Buttons */}
        <div className="flex items-center gap-2">
          <button
            onClick={handleInstallClick}
            disabled={installing}
            className="flex items-center gap-1.5 rounded-xl bg-[#22499F] px-3.5 py-2 text-[13px] font-extrabold text-[#FFFFFF] transition-all hover:bg-[#1B3B82] active:scale-95 cursor-pointer"
          >
            <Download size={15} strokeWidth={2.5} />
            <span>{isIOS ? "How" : installing ? "Opening..." : "Install"}</span>
          </button>

          <button
            onClick={handleDismiss}
            aria-label="Dismiss install prompt"
            className="rounded-lg p-1.5 text-[#64748B] transition-colors hover:bg-[#E2E8F0] hover:text-[#1E293B] cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>
      </div>
    </aside>
  );
}
