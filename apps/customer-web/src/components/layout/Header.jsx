import SearchBar from "./SearchBar";
import { User, ArrowLeft } from "lucide-react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import { triggerHaptic } from "../../utils/haptics";
import HapticTapTarget from "../common/HapticTapTarget";
import { useState, useEffect, useLayoutEffect, useRef } from "react";
import { useStorefrontTheme } from "../../utils/storefrontTheme.js";

function Header({ isSearchActive, onSearchActiveChange }) {
  const { user } = useAuth();
  const theme = useStorefrontTheme();
  const location = useLocation();
  const navigate = useNavigate();

  const isAuthPage = [
    "/login",
    "/register",
    "/forgot-password",
    "/reset-password",
  ].some((p) => location.pathname.startsWith(p));

  const isHomePage = location.pathname === "/";
  const isSearchPage = location.pathname.startsWith("/search");

  const [isInputFocused, setIsInputFocused] = useState(false);
  const searchAreaRef = useRef(null);
  const [searchAreaHeight, setSearchAreaHeight] = useState(0);

  // Focus detection: keep search bar visible strictly when an input is actively focused
  useEffect(() => {
    const handleFocusIn = (e) => {
      const target = e.target;
      if (
        target &&
        (target.tagName === "INPUT" || target.getAttribute("role") === "searchbox")
      ) {
        setIsInputFocused(true);
      }
    };
    const handleFocusOut = (e) => {
      const target = e.target;
      if (
        target &&
        (target.tagName === "INPUT" || target.getAttribute("role") === "searchbox")
      ) {
        setIsInputFocused(false);
      }
    };

    document.addEventListener("focusin", handleFocusIn);
    document.addEventListener("focusout", handleFocusOut);
    return () => {
      document.removeEventListener("focusin", handleFocusIn);
      document.removeEventListener("focusout", handleFocusOut);
    };
  }, []);

  // Preserve the header's layout height while its search area scrolls above the
  // viewport. Resizing the header at a scroll threshold can trigger browser
  // scroll anchoring and repeatedly cross that same threshold on iOS.
  useLayoutEffect(() => {
    const searchArea = searchAreaRef.current;
    if (!isHomePage || !searchArea) return;

    const measure = () => setSearchAreaHeight(searchArea.getBoundingClientRect().height);
    measure();
    window.addEventListener("resize", measure);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(searchArea);
    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, [isHomePage]);

  // Seamlessly mix the page color all the way to the top status bar while letting particles show through
  const headerBgClass = isHomePage
    ? "home-page-header"
    : "bg-[#F0F8E8]";

  // Clean, razor-sharp, solid surface with crisp border
  const surfaceClasses = "appearance-pill-surface bg-[#FFFFFF] border border-[#E2E8F0] shadow-xs";

  if (isAuthPage) {
    return null;
  }

  return (
    <header
      id="storefront-header"
      className={`sticky z-50 w-full ${headerBgClass} px-3 sm:px-4 md:px-8 pb-2 sm:pb-2.5 md:pb-3`}
      style={{
        top: isHomePage && !isInputFocused && !isSearchActive
          ? `calc(var(--network-banner-height, 0px) - ${searchAreaHeight}px)`
          : "var(--network-banner-height, 0px)",
        paddingTop: "max(8px, calc(var(--safe-area-top, env(safe-area-inset-top, 0px)) + 4px))",
      }}
    >
      <div className="relative mx-auto max-w-7xl">
        {/* Search keeps its layout space so scrolling cannot move its own threshold. */}
        <div ref={searchAreaRef} className="grid relative z-20">
          <div className="min-h-0 overflow-visible">
            {/* ================= CENTERED BRAND LOGO ABOVE SEARCH BAR ================= */}
            {!isSearchPage && (
              <div className="mb-1.5 sm:mb-2 flex min-h-[40px] sm:min-h-[46px] md:min-h-[54px] items-center justify-center">
                <Link
                  to="/"
                  onClick={() => triggerHaptic("light")}
                  aria-label="Mumbai Collection Home"
                  className="inline-flex max-w-[85%] sm:max-w-[82%] items-center justify-center shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#22499F]/50 rounded-lg"
                >
                  <img
                    src={theme === "dark" ? "/logo-dark.png?v=20261219-5" : "/logo-light.png?v=20261219-5"}
                    alt="Mumbai Collection"
                    width={theme === "dark" ? 944 : 948}
                    height={theme === "dark" ? 96 : 159}
                    decoding="async"
                    className="w-[235px] sm:w-[275px] md:w-[320px] max-w-full h-auto max-h-11 sm:max-h-12 md:max-h-14 object-contain select-none"
                  />
                </Link>
              </div>
            )}

            {/* ================= SEARCH BAR & CONTROLS ROW ================= */}
            <div className="relative flex min-w-0 items-center gap-2.5 pb-1 sm:gap-3 md:gap-3.5 lg:gap-4">
              {/* ================= CIRCULAR BACK BUTTON (Search page) ================= */}
              {isSearchPage && (
                <HapticTapTarget className="h-11 w-11 shrink-0" radius="9999px">
                  <button
                    type="button"
                    onClick={() => {
                      triggerHaptic("light");
                      if (window.history.state && window.history.state.idx > 0) {
                        navigate(-1);
                      } else {
                        navigate("/");
                      }
                    }}
                    aria-label="Back"
                    className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full ${surfaceClasses} text-[#1E293B] shadow-xs transition-all hover:bg-[#F0F8E8] hover:text-[#22499F] hover:border-[#22499F]/70 active:scale-95 cursor-pointer`}
                  >
                    <ArrowLeft size={20} strokeWidth={2.2} />
                  </button>
                </HapticTapTarget>
              )}

              <div className="flex-1 min-w-0">
                <SearchBar open={isSearchActive} setOpen={onSearchActiveChange} />
              </div>

              {/* ================= USER PROFILE — SEPARATE CIRCULAR BUTTON OUTSIDE SEARCHBOX ================= */}
              <HapticTapTarget className="h-11 w-11 shrink-0" radius="9999px">
                <Link
                  to={user ? "/account" : "/login"}
                  onClick={() => triggerHaptic("light")}
                  aria-label={user ? "Profile" : "Sign In"}
                  className={`relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full ${surfaceClasses} text-[#22499F] shadow-xs transition-all hover:bg-[#F0F8E8] hover:border-[#22499F]/70 active:scale-95 cursor-pointer`}
                >
                  <User size={20} strokeWidth={2.2} />
                </Link>
              </HapticTapTarget>
            </div>
          </div>
        </div>
      </div>
    </header>
  );
}

export default Header;
