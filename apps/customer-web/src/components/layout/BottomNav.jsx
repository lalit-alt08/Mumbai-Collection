import { useState, useEffect, useRef } from "react";
import { Link, useLocation } from "react-router-dom";
import { Home, LayoutGrid, Package, ShoppingCart } from "lucide-react";
import { triggerHaptic } from "../../utils/haptics";
import HapticTapTarget from "../common/HapticTapTarget";
import { useCart } from "../../context/CartContext";

function BottomNav() {
  const location = useLocation();
  const path = location.pathname;
  const { cart } = useCart();

  const totalQuantity =
    cart?.items?.reduce(
      (total, item) => total + Number(item.quantity || 0),
      0
    ) || 0;

  // 1. Determine whether BottomNav should be completely hidden on specific dedicated-action pages
  const hideOnPages = [
    "/cart",
    "/checkout",
    "/order-success",
    "/order-failed",
    "/track-order",
    "/product",
    "/terms",
    "/return-policy",
    "/privacy-policy",
    "/shipping-policy",
    "/login",
    "/register",
    "/forgot-password",
    "/reset-password",
    "/profile-setup",
  ];

  const isOrderTrackRoute = path.includes("/track");
  const shouldHideCompletely =
    isOrderTrackRoute || hideOnPages.some((p) => path.startsWith(p));

  // 2. Scroll-direction listener specifically for the Homepage (/)
  const isHomePage = path === "/";
  const [isVisible, setIsVisible] = useState(true);
  const lastScrollYRef = useRef(0);
  const tickingRef = useRef(false);

  useEffect(() => {
    if (!isHomePage) {
      setIsVisible(true);
      return;
    }

    lastScrollYRef.current = window.scrollY;

    const handleScroll = () => {
      if (!tickingRef.current) {
        window.requestAnimationFrame(() => {
          const currentScrollY = window.scrollY;
          const prevScrollY = lastScrollYRef.current;
          const delta = currentScrollY - prevScrollY;

          // Always show when near top of the page
          if (currentScrollY <= 25) {
            setIsVisible(true);
          } else if (delta > 8 && currentScrollY > 60) {
            // Scrolling down -> hide smoothly
            setIsVisible(false);
          } else if (delta < -8) {
            // Scrolling up -> show
            setIsVisible(true);
          }

          lastScrollYRef.current = Math.max(0, currentScrollY);
          tickingRef.current = false;
        });
        tickingRef.current = true;
      }
    };

    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", handleScroll);
    };
  }, [isHomePage]);

  if (shouldHideCompletely) {
    return null;
  }

  // 3. Navigation items & active state detection
  const navItems = [
    {
      id: "home",
      label: "Home",
      to: "/",
      icon: Home,
      isActive: path === "/",
    },
    {
      id: "categories",
      label: "Categories",
      to: "/categories",
      icon: LayoutGrid,
      isActive: path.startsWith("/categor"),
    },
    {
      id: "cart",
      label: "Cart",
      to: "/cart",
      icon: ShoppingCart,
      isActive: path.startsWith("/cart"),
      badge: totalQuantity > 0 ? (totalQuantity > 99 ? "99+" : totalQuantity) : null,
    },
    {
      id: "orders",
      label: "Orders",
      to: "/orders",
      icon: Package,
      isActive: path.startsWith("/orders") || path.startsWith("/account/orders"),
    },
  ];
  const activeIndex = navItems.findIndex((item) => item.isActive);

  return (
    <nav
      aria-label="Mobile Navigation"
      inert={!isVisible}
      className="store-glass-surface store-glass-nav fixed inset-x-2.5 z-40 mx-auto max-w-lg rounded-full p-[3px] lg:hidden"
      style={{
        touchAction: "manipulation",
      }}
    >
      <div
        className="store-glass-track relative grid h-[54px] select-none"
        style={{
          "--glass-count": navItems.length,
          "--glass-target": activeIndex < 0 ? "none" : activeIndex,
        }}
      >
        {activeIndex >= 0 && <span aria-hidden="true" className="store-glass-lens" />}
        {navItems.map((item, index) => {
          const Icon = item.icon;
          const active = item.isActive;

          return (
            <HapticTapTarget
              key={item.id}
              className="relative flex min-w-0 self-stretch"
              radius="9999px"
              enabled={!active}
            >
              <Link
                to={item.to}
                aria-current={active ? "page" : undefined}
                onClick={() => {
                  if (active && item.id === "categories") {
                    try {
                      sessionStorage.removeItem("mc_categories_scroll_session");
                    } catch (_) {}
                    window.scrollTo({ top: 0, left: 0, behavior: "smooth" });
                  } else if (!active) {
                    triggerHaptic("selection");
                  }
                }}
                style={{ touchAction: "manipulation", "--glass-slot": index }}
                className="store-glass-nav-link flex flex-1 flex-col items-center justify-center rounded-full py-1 transition-transform duration-150 active:scale-95 select-none"
              >
                <div className="relative flex h-6 w-6 items-center justify-center">
                  <Icon
                    size={21}
                    strokeWidth={active ? 2.5 : 2.0}
                    className={`shrink-0 ${
                      active ? "fill-current/15" : ""
                    }`}
                  />
                  {item.badge && (
                    <span className="absolute -top-1.5 -right-2.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-[#F4B54B] px-1 text-[9px] font-black text-[#1E293B] shadow-sm ring-2 ring-[#FFFFFF]">
                      {item.badge}
                    </span>
                  )}
                </div>

                <span
                  className={`mt-1 text-[12px] max-[360px]:text-[11px] tracking-tight leading-none text-center ${
                    active ? "font-extrabold" : "font-semibold"
                  }`}
                >
                  {item.label}
                </span>
              </Link>
            </HapticTapTarget>
          );
        })}
      </div>
    </nav>
  );
}

export default BottomNav;
