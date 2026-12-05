import { useState, useEffect, useRef } from "react";
import { Link, useLocation } from "react-router-dom";
import { ChevronRight } from "lucide-react";
import { useCart } from "../../context/CartContext";
import { getCatalogImageUrl } from "../../utils/imageUtils";

function FloatingCartBar({ hiddenForSearch }) {
  const { cart } = useCart();
  const location = useLocation();
  const path = location.pathname;

  const isHomePage = path === "/";
  const isProductPage = path.startsWith("/product");

  // 1. Hide floating cart pill while scrolling (up or down), reappear 400ms after scroll stops
  // All React hooks MUST be called unconditionally at the top level of the component!
  const [isVisible, setIsVisible] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const scrollTimeoutRef = useRef(null);

  // Hide floating cart when any modal/dialog is open
  useEffect(() => {
    const checkModal = () => {
      const hasOpenModal =
        document.body.dataset.modalOpen === "true" ||
        !!document.querySelector('[role="dialog"], [aria-modal="true"], [data-modal="true"]');
      setIsModalOpen(hasOpenModal);
    };

    checkModal();

    const handleModalEvent = (e) => {
      if (typeof e.detail?.open === "boolean") {
        setIsModalOpen(e.detail.open);
      } else {
        checkModal();
      }
    };

    window.addEventListener("mc-modal-state", handleModalEvent);

    const observer = new MutationObserver(() => {
      checkModal();
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["role", "aria-modal", "data-modal", "data-modal-open"],
    });

    return () => {
      window.removeEventListener("mc-modal-state", handleModalEvent);
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    setIsVisible(true);

    const handleScroll = (event) => {
      const target = event?.target;
      // Ignore purely horizontal rail swipes so vertical scrolling drives hide/reappear
      if (
        target &&
        target !== document &&
        target !== window &&
        target !== document.documentElement &&
        target.scrollHeight <= target.clientHeight
      ) {
        return;
      }

      setIsVisible(false);
      if (scrollTimeoutRef.current) {
        clearTimeout(scrollTimeoutRef.current);
      }
      scrollTimeoutRef.current = setTimeout(() => {
        scrollTimeoutRef.current = null;
        setIsVisible(true);
      }, 400);
    };

    window.addEventListener("scroll", handleScroll, { capture: true, passive: true });
    return () => {
      window.removeEventListener("scroll", handleScroll, { capture: true });
      if (scrollTimeoutRef.current) {
        clearTimeout(scrollTimeoutRef.current);
      }
    };
  }, [path]);

  // 2. Hide on checkout, cart, success, error, tracking, account, setup, support, and wishlist pages
  const hideOnPages = [
    "/cart",
    "/checkout",
    "/order-success",
    "/order-failed",
    "/track-order",
    "/orders",
    "/profile-setup",
    "/account",
    "/profile",
    "/login",
    "/register",
    "/forgot-password",
    "/reset-password",
    "/contact",
    "/support",
    "/favorites",
    "/return-policy",
    "/shipping-policy",
    "/terms",
    "/privacy-policy",
  ];

  const hasItems = cart && cart.items && cart.items.length > 0;
  const totalItems = hasItems
    ? cart.items.reduce((total, item) => total + (Number(item.quantity) || 0), 0)
    : 0;

  if (hiddenForSearch || isModalOpen || hideOnPages.some((p) => path.startsWith(p)) || !hasItems || totalItems === 0) {
    return null;
  }

  const firstItemImage = hasItems ? getCatalogImageUrl(cart.items[0]) : null;
  const firstItemAlt = hasItems ? cart.items[0]?.name || "Cart item" : "Cart item";

  // Responsive bottom positioning:
  // On product pages below 'lg' (1024px), the View Cart action is merged directly into the sticky bottom bar.
  // FloatingCartBar is hidden on mobile product pages to prevent double-stacking, and visible at lg:bottom-8 on desktop.
  // On other pages below 'lg' (1024px), it floats above BottomNav on phone & tablet (<1024px), and at bottom-8 on desktop (>=1024px).
  const bottomPositionClass = isProductPage
    ? "hidden lg:flex lg:bottom-8"
    : "bottom-[calc(76px+env(safe-area-inset-bottom,0px))] lg:bottom-8";

  // Hide while scrolling and reappear smoothly once scrolling pauses
  const visibilityClass = isVisible
    ? "translate-y-0 opacity-100 pointer-events-auto"
    : "translate-y-4 opacity-0 pointer-events-none";

  return (
    <aside
      aria-label="Floating cart summary"
      className={`fixed left-1/2 z-50 w-auto -translate-x-1/2 transition-all duration-300 ease-in-out ${bottomPositionClass} ${visibilityClass}`}
    >
      <Link
        to="/cart"
        className="group flex min-w-[215px] max-w-[260px] items-center justify-between gap-2.5 rounded-full bg-[#22499F] border border-[#22499F] py-1.5 pl-1.5 pr-2.5 shadow-[0_8px_24px_rgba(34,73,159,0.35)] transition-all hover:scale-[1.02] hover:border-[#E2E8F0]/60 active:scale-[0.98]"
      >
        <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#FFFFFF] p-0.5 border border-white/20 shadow-xs">
          {firstItemImage ? (
            <img
              src={firstItemImage}
              alt={firstItemAlt}
              className="h-full w-full rounded-full object-contain"
            />
          ) : (
            <div className="h-full w-full rounded-full bg-[#F0F8E8]" />
          )}
        </div>

        <div className="flex flex-col text-left min-w-0 flex-1">
          <span className="text-[13px] font-bold text-white leading-tight truncate">
            View cart
          </span>
          <span className="text-[11px] font-semibold text-[#F4B54B] leading-tight mt-0.5 font-bold">
            {totalItems} {totalItems === 1 ? "Item" : "Items"}
          </span>
        </div>

        <div className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full bg-[#1F272E]/75 text-[#FFBF80] ml-0.5 transition-colors group-hover:bg-[#1F272E] group-hover:text-[#FFAC5C]">
          <ChevronRight size={15} strokeWidth={2.8} />
        </div>
      </Link>
    </aside>
  );
}

export default FloatingCartBar;
