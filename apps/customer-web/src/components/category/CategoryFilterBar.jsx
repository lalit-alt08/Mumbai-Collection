import { useState, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import {
  SlidersHorizontal,
  ArrowUpDown,
  ChevronDown,
  Check,
  X,
  Zap,
} from "lucide-react";
import { triggerHaptic } from "../../utils/haptics";

const PILL_LAYOUT = "relative flex h-11 w-full min-w-0 flex-col items-center justify-center gap-0.5 rounded-full px-1 min-[400px]:flex-row min-[400px]:gap-1.5 min-[400px]:px-2 sm:h-9 sm:w-auto sm:px-3.5";

const SORT_OPTIONS = [
  { id: "default", label: "Featured" },
  { id: "price-asc", label: "Lowest Price" },
  { id: "price-desc", label: "Highest Price" },
  { id: "rating", label: "Top Rated" },
  { id: "newest", label: "Newest Arrivals" },
];

const PRICE_OPTIONS = [
  { id: "all", label: "All Prices" },
  { id: "under-500", label: "Under ₹500" },
  { id: "500-1000", label: "₹500 – ₹1,000" },
  { id: "1000-2000", label: "₹1,000 – ₹2,000" },
  { id: "above-2000", label: "Above ₹2,000" },
];

export default function CategoryFilterBar({
  sortBy = "default",
  setSortBy,
  priceFilter = "all",
  setPriceFilter,
  inStockOnly = false,
  setInStockOnly,
  onReset,
  onApply,
  totalProducts = 0,
  isVisible = true,
}) {
  const [isSheetOpen, setIsSheetOpen] = useState(false);
  const [targetSection, setTargetSection] = useState("all"); // 'all' | 'sort' | 'price' | 'stock'
  const [draft, setDraft] = useState({ sortBy, priceFilter, inStockOnly });

  const sheetScrollRef = useRef(null);
  const sortSectionRef = useRef(null);
  const priceSectionRef = useRef(null);
  const stockSectionRef = useRef(null);
  const sheetDialogRef = useRef(null);
  const closeButtonRef = useRef(null);
  const triggerButtonRef = useRef(null);

  // Synchronize draft state when the modal opens or parent filters change while closed
  const handleOpenSheet = (section = "all", e) => {
    triggerHaptic("light");
    triggerButtonRef.current = e?.currentTarget || document.activeElement;
    setDraft({ sortBy, priceFilter, inStockOnly });
    setTargetSection(section);
    setIsSheetOpen(true);
  };

  const handleCloseSheet = () => {
    triggerHaptic("light");
    setIsSheetOpen(false);
  };

  // Focus management: move focus inside dialog on open, and restore focus to trigger pill on close
  useEffect(() => {
    if (isSheetOpen) {
      const focusTimer = setTimeout(() => {
        closeButtonRef.current?.focus({ preventScroll: true });
      }, 50);
      return () => clearTimeout(focusTimer);
    } else if (triggerButtonRef.current) {
      triggerButtonRef.current.focus?.({ preventScroll: true });
      triggerButtonRef.current = null;
    }
  }, [isSheetOpen]);

  // Keyboard navigation, focus trap & auto-scroll into target section when opened
  useEffect(() => {
    if (!isSheetOpen) return;

    const scrollTimer = setTimeout(() => {
      if (targetSection === "sort" && sortSectionRef.current) {
        sortSectionRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
      } else if (targetSection === "price" && priceSectionRef.current) {
        priceSectionRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
      } else if (targetSection === "stock" && stockSectionRef.current) {
        stockSectionRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
      } else if (sheetScrollRef.current) {
        sheetScrollRef.current.scrollTo({ top: 0, behavior: "instant" });
      }
    }, 60);

    const handleKeyDown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        handleCloseSheet();
        return;
      }

      if (e.key === "Tab") {
        const dialogEl = sheetDialogRef.current;
        if (!dialogEl) return;

        const focusableElements = Array.from(
          dialogEl.querySelectorAll(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        );
        if (focusableElements.length === 0) return;

        const firstElement = focusableElements[0];
        const lastElement = focusableElements[focusableElements.length - 1];

        if (e.shiftKey) {
          if (document.activeElement === firstElement || !dialogEl.contains(document.activeElement)) {
            e.preventDefault();
            lastElement.focus();
          }
        } else {
          if (document.activeElement === lastElement || !dialogEl.contains(document.activeElement)) {
            e.preventDefault();
            firstElement.focus();
          }
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      clearTimeout(scrollTimer);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isSheetOpen, targetSection]);

  // Count active filters (non-default values)
  const activeCount =
    (sortBy !== "default" ? 1 : 0) +
    (priceFilter !== "all" ? 1 : 0) +
    (inStockOnly ? 1 : 0);

  const currentSortObj = SORT_OPTIONS.find((s) => s.id === sortBy);
  const currentSortLabel = sortBy === "default" ? "Sort" : currentSortObj?.label || "Sort";

  const currentPriceObj = PRICE_OPTIONS.find((p) => p.id === priceFilter);
  const currentPriceLabel = priceFilter === "all" ? "Price" : currentPriceObj?.label || "Price";

  const isDraftDefault =
    draft.sortBy === "default" &&
    draft.priceFilter === "all" &&
    !draft.inStockOnly;

  const handleApply = () => {
    triggerHaptic("light");
    const isUnchanged =
      draft.sortBy === sortBy &&
      draft.priceFilter === priceFilter &&
      draft.inStockOnly === inStockOnly;

    setIsSheetOpen(false);

    // Only invoke parent onApply and trigger network request if the draft selection differs
    if (!isUnchanged && onApply) {
      onApply(draft);
    }
  };

  const handleClearAllDraft = () => {
    triggerHaptic("light");
    setDraft({ sortBy: "default", priceFilter: "all", inStockOnly: false });
  };

  const handleToggleStockDirect = () => {
    triggerHaptic("light");
    if (setInStockOnly) {
      setInStockOnly((prev) => !prev);
    }
  };

  const handleResetDirect = () => {
    triggerHaptic("light");
    if (onReset) onReset();
  };

  return (
    <div
      className={`relative shrink-0 z-30 bg-[#F0F8E8] px-3 sm:px-4 select-none transition-all duration-250 ease-out ${
        isVisible
          ? "max-h-32 py-1.5 opacity-100 translate-y-0"
          : "max-h-0 py-0 opacity-0 -translate-y-2 overflow-hidden pointer-events-none"
      }`}
    >
      <div className="mx-auto max-w-7xl flex items-center justify-between gap-2">
        <div className="grid w-full min-w-0 grid-cols-4 items-center gap-1.5 py-0.5 min-[400px]:gap-2 sm:flex sm:w-auto sm:flex-wrap">
          {/* 1. All Filters Pill (Stretched & Prominent) */}
          <div className="min-w-0">
            <button
              type="button"
              onClick={(e) => handleOpenSheet("all", e)}
              aria-expanded={isSheetOpen && targetSection === "all"}
              aria-label={activeCount ? `Filter options, ${activeCount} active` : "Filter options"}
              className={`${PILL_LAYOUT} text-[11.5px] sm:text-[12px] font-extrabold tracking-[0.01em] transition-all active:scale-95 cursor-pointer antialiased shadow-xs ${
                activeCount > 0
                  ? "bg-[#FFFFFF] text-[#22499F] border border-[#22499F]/70 shadow-[0_0_12px_rgba(66,214,232,0.2)]"
                  : isSheetOpen && targetSection === "all"
                  ? "bg-[#FFFFFF] text-[#1E293B] border border-[#22499F]/50 ring-1 ring-[#22499F]/30"
                  : "bg-[#FFFFFF] text-[#1E293B] border border-[#E2E8F0] hover:border-[#22499F]/50"
              }`}
            >
              <SlidersHorizontal
                size={12}
                strokeWidth={2.4}
                className={`shrink-0 transition-colors ${activeCount > 0 ? "text-[#22499F]" : "text-[#64748B]"}`}
              />
              <span>Filters</span>
              {activeCount > 0 && (
                <span aria-hidden="true" className="absolute right-1 top-1 flex h-3.5 min-w-3.5 shrink-0 items-center justify-center rounded-full bg-[#22499F] px-1 text-[9.5px] font-black leading-none text-[#FFFFFF] min-[400px]:static">
                  {activeCount}
                </span>
              )}
            </button>
          </div>

          {/* 2. Sort By Pill */}
          <div className="min-w-0">
            <button
              type="button"
              onClick={(e) => handleOpenSheet("sort", e)}
              aria-expanded={isSheetOpen && targetSection === "sort"}
              aria-label={sortBy === "default" ? "Sort products" : `Sort products: ${currentSortLabel}`}
              className={`${PILL_LAYOUT} text-[11.5px] sm:text-[12px] font-bold transition-all active:scale-95 cursor-pointer antialiased shadow-xs ${
                sortBy !== "default"
                  ? "bg-[#FFFFFF] text-[#22499F] border border-[#22499F]/70 shadow-[0_0_12px_rgba(66,214,232,0.2)]"
                  : isSheetOpen && targetSection === "sort"
                  ? "bg-[#FFFFFF] text-[#1E293B] border border-[#22499F]/50 ring-1 ring-[#22499F]/30"
                  : "bg-[#FFFFFF] text-[#1E293B] border border-[#E2E8F0] hover:border-[#22499F]/50"
              }`}
            >
              <ArrowUpDown
                size={12}
                strokeWidth={2.2}
                className={`shrink-0 transition-colors ${sortBy !== "default" ? "text-[#22499F]" : "text-[#64748B]"}`}
              />
              <span className="min-[560px]:hidden">Sort</span>
              <span className="hidden min-w-0 leading-tight min-[560px]:inline sm:max-w-[120px] sm:truncate">{currentSortLabel}</span>
              <ChevronDown
                size={12}
                strokeWidth={2.4}
                className={`hidden shrink-0 transition-transform duration-200 min-[400px]:block ${
                  isSheetOpen && targetSection === "sort" ? "rotate-180 text-[#22499F]" : "text-[#64748B]"
                }`}
              />
            </button>
          </div>

          {/* 3. Price Filter Pill */}
          <div className="min-w-0">
            <button
              type="button"
              onClick={(e) => handleOpenSheet("price", e)}
              aria-expanded={isSheetOpen && targetSection === "price"}
              aria-label={priceFilter === "all" ? "Filter by price" : `Filter by price: ${currentPriceLabel}`}
              className={`${PILL_LAYOUT} text-[11.5px] sm:text-[12px] font-bold transition-all active:scale-95 cursor-pointer antialiased shadow-xs ${
                priceFilter !== "all"
                  ? "bg-[#FFFFFF] text-[#22499F] border border-[#22499F]/70 shadow-[0_0_12px_rgba(66,214,232,0.2)]"
                  : isSheetOpen && targetSection === "price"
                  ? "bg-[#FFFFFF] text-[#1E293B] border border-[#22499F]/50 ring-1 ring-[#22499F]/30"
                  : "bg-[#FFFFFF] text-[#1E293B] border border-[#E2E8F0] hover:border-[#22499F]/50"
              }`}
            >
              <span className={`text-[12px] font-bold shrink-0 ${priceFilter !== "all" ? "text-[#22499F]" : "text-[#64748B]"}`}>₹</span>
              <span className="min-[560px]:hidden">Price</span>
              <span className="hidden min-w-0 leading-tight min-[560px]:inline sm:max-w-[120px] sm:truncate">{currentPriceLabel}</span>
              <ChevronDown
                size={12}
                strokeWidth={2.4}
                className={`hidden shrink-0 transition-transform duration-200 min-[400px]:block ${
                  isSheetOpen && targetSection === "price" ? "rotate-180 text-[#22499F]" : "text-[#64748B]"
                }`}
              />
            </button>
          </div>

          {/* 4. In Stock Instant Toggle Pill */}
          <div className="min-w-0">
            <button
              type="button"
              onClick={handleToggleStockDirect}
              aria-pressed={inStockOnly}
              aria-label="Toggle in-stock only"
              className={`${PILL_LAYOUT} text-[11.5px] sm:text-[12px] font-bold transition-all active:scale-95 cursor-pointer antialiased shadow-xs ${
                inStockOnly
                  ? "bg-[#FFFFFF] text-[#22499F] border border-[#22499F]/70 shadow-[0_0_12px_rgba(66,214,232,0.2)]"
                  : "bg-[#FFFFFF] text-[#1E293B] border border-[#E2E8F0] hover:border-[#22499F]/50"
              }`}
            >
              <Zap
                size={12}
                strokeWidth={2.4}
                className={`shrink-0 transition-colors ${inStockOnly ? "text-[#22499F] fill-[#22499F]" : "text-[#64748B]"}`}
              />
              <span className="whitespace-nowrap">In Stock</span>
            </button>
          </div>

          {/* 5. Clear / Reset Button (Shown only when active; spans full width if wrapped on mobile) */}
          {activeCount > 0 && (
            <button
              type="button"
              onClick={handleResetDirect}
              aria-label="Reset all filters"
              className="filter-reset-pill col-span-full flex w-full sm:w-auto shrink-0 items-center justify-center gap-1.5 rounded-full px-3 h-8 text-[11.5px] font-bold transition-all active:scale-95 cursor-pointer"
            >
              <X size={12} strokeWidth={2.8} />
              <span>Reset filters</span>
            </button>
          )}
        </div>

        {/* Product count display */}
        <div className="shrink-0 text-xs font-semibold text-[#64748B] hidden sm:block whitespace-nowrap pl-3">
          {totalProducts} {totalProducts === 1 ? "item" : "items"}
        </div>
      </div>

      {/* ────────────────────────────────────────────────────────── */}
      {/* FULL FILTER MODAL (PORTALED ABOVE BOTTOM NAV & Z-30)       */}
      {/* ────────────────────────────────────────────────────────── */}
      {isSheetOpen && typeof document !== "undefined" && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="filter-sheet-title"
          className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-xs p-0 sm:p-4 animate-in fade-in duration-150"
          onClick={handleCloseSheet}
        >
          <div
            ref={sheetDialogRef}
            className="w-full max-w-md rounded-t-[24px] sm:rounded-3xl bg-[#FFFFFF] border border-[#E2E8F0] p-4 sm:p-5 text-[#1E293B] shadow-2xl relative animate-in slide-in-from-bottom-4 duration-200 max-h-[82dvh] overflow-hidden flex flex-col pb-[max(1rem,env(safe-area-inset-bottom,0px))]"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Mobile Drag Pill */}
            <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-[#CBD5E1] sm:hidden" />

            {/* Header - Fixed (shrink-0) */}
            <div className="flex items-center justify-between pb-3 border-b border-[#E2E8F0]/80 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#F0F8E8] text-[#22499F] border border-[#22499F]/30">
                  <SlidersHorizontal size={17} strokeWidth={2.5} />
                </div>
                <div className="min-w-0">
                  <h3 id="filter-sheet-title" className="text-[17px] sm:text-[19px] font-black text-[#1E293B] tracking-[-0.015em] leading-tight antialiased">
                    Filter & Sort
                  </h3>
                  <p className="text-[12px] sm:text-[12.5px] font-medium text-[#64748B] mt-0.5 leading-snug antialiased">
                    Choose your preferences
                  </p>
                </div>
              </div>
              <button
                ref={closeButtonRef}
                type="button"
                onClick={handleCloseSheet}
                aria-label="Close"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#F0F8E8] text-[#1E293B] hover:bg-[#FFFFFF] hover:text-[#22499F] border border-[#E2E8F0] transition active:scale-95 cursor-pointer focus:outline-none focus:ring-2 focus:ring-[#22499F]"
              >
                <X size={17} strokeWidth={2.5} />
              </button>
            </div>

            {/* Scrollable Filter Body */}
            <div ref={sheetScrollRef} className="min-h-0 flex-1 overflow-y-auto px-0.5 pt-3.5 pb-4 space-y-4 overscroll-contain scroll-pb-4">
              {/* SECTION: SORT BY */}
              <div ref={sortSectionRef} tabIndex={-1} className="outline-none">
                <div className="flex items-center justify-between mb-2">
                  <label className="text-[11px] font-black uppercase tracking-wider text-[#64748B]">
                    Sort By
                  </label>
                  {draft.sortBy !== "default" && (
                    <button
                      type="button"
                      onClick={() => setDraft((prev) => ({ ...prev, sortBy: "default" }))}
                      className="text-xs font-extrabold text-[#22499F] hover:underline cursor-pointer"
                    >
                      Reset
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {SORT_OPTIONS.map((opt) => {
                    const isSelected = opt.id === draft.sortBy;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          triggerHaptic("light");
                          setDraft((prev) => ({ ...prev, sortBy: opt.id }));
                        }}
                        className={`flex items-center justify-between gap-1.5 px-3 py-2 min-h-[38px] rounded-full text-[12px] sm:text-[12.5px] font-bold border transition-all text-left active:scale-[0.98] cursor-pointer antialiased ${
                          isSelected
                            ? "bg-[#FFFFFF] text-[#22499F] border-[#22499F] shadow-[0_0_10px_rgba(66,214,232,0.2)] ring-1 ring-[#22499F]/50"
                            : "bg-[#FFFFFF] text-[#1E293B] border-[#E2E8F0] hover:border-[#22499F]/40"
                        }`}
                      >
                        <span className="min-w-0 truncate leading-tight">{opt.label}</span>
                        {isSelected && <Check size={13} strokeWidth={3} className="text-[#22499F] shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* SECTION: PRICE RANGE */}
              <div ref={priceSectionRef} tabIndex={-1} className="outline-none">
                <div className="flex items-center justify-between mb-2">
                  <label className="text-[11px] font-black uppercase tracking-wider text-[#64748B]">
                    Price Range
                  </label>
                  {draft.priceFilter !== "all" && (
                    <button
                      type="button"
                      onClick={() => setDraft((prev) => ({ ...prev, priceFilter: "all" }))}
                      className="text-xs font-extrabold text-[#22499F] hover:underline cursor-pointer"
                    >
                      Reset
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {PRICE_OPTIONS.map((opt) => {
                    const isSelected = opt.id === draft.priceFilter;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          triggerHaptic("light");
                          setDraft((prev) => ({ ...prev, priceFilter: opt.id }));
                        }}
                        className={`flex items-center justify-between gap-1.5 px-3 py-2 min-h-[38px] rounded-full text-[12px] sm:text-[12.5px] font-bold border transition-all text-left active:scale-[0.98] cursor-pointer antialiased ${
                          isSelected
                            ? "bg-[#FFFFFF] text-[#22499F] border-[#22499F] shadow-[0_0_10px_rgba(66,214,232,0.2)] ring-1 ring-[#22499F]/50"
                            : "bg-[#FFFFFF] text-[#1E293B] border-[#E2E8F0] hover:border-[#22499F]/40"
                        }`}
                      >
                        <span className="min-w-0 truncate leading-tight">{opt.label}</span>
                        {isSelected && <Check size={13} strokeWidth={3} className="text-[#22499F] shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* SECTION: AVAILABILITY & STOCK */}
              <div ref={stockSectionRef} tabIndex={-1} className="outline-none">
                <label className="text-[11px] font-black uppercase tracking-wider text-[#64748B] mb-2 block">
                  Availability
                </label>
                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic("light");
                    setDraft((prev) => ({ ...prev, inStockOnly: !prev.inStockOnly }));
                  }}
                  className={`inline-flex items-center justify-between gap-2.5 px-4 py-2 min-h-[38px] rounded-full border text-[12px] sm:text-[12.5px] font-bold transition-all active:scale-[0.98] cursor-pointer antialiased ${
                    draft.inStockOnly
                      ? "bg-[#FFFFFF] text-[#22499F] border-[#22499F] shadow-[0_0_10px_rgba(66,214,232,0.2)] ring-1 ring-[#22499F]/50"
                      : "bg-[#FFFFFF] text-[#1E293B] border-[#E2E8F0] hover:border-[#22499F]/40"
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    <Zap size={13} strokeWidth={2.4} className={draft.inStockOnly ? "text-[#22499F] fill-[#22499F]" : "text-[#64748B]"} />
                    <span>In Stock Only</span>
                  </div>
                  {draft.inStockOnly && <Check size={14} strokeWidth={3} className="text-[#22499F] shrink-0" />}
                </button>
              </div>
            </div>

            {/* Footer Actions - Fixed (shrink-0) with Safe-Area Padding */}
            <div className="pt-3 border-t border-[#E2E8F0]/80 flex items-center gap-2.5 shrink-0">
              <button
                type="button"
                onClick={handleClearAllDraft}
                disabled={isDraftDefault}
                className={`flex items-center justify-center gap-1.5 rounded-2xl px-4 py-3 min-h-[44px] text-[13px] font-extrabold border transition-all active:scale-95 antialiased shrink-0 ${
                  isDraftDefault
                    ? "bg-[#FFFFFF]/80 text-[#94A3B8] border-[#E2E8F0] cursor-not-allowed opacity-70"
                    : "filter-reset-pill cursor-pointer shadow-xs"
                }`}
              >
                <X size={14} strokeWidth={2.6} />
                <span>Clear All</span>
              </button>

              <button
                type="button"
                onClick={handleApply}
                className="flex-1 min-w-0 rounded-2xl bg-[#22499F] hover:bg-[#1B3B82] active:bg-[#1B3B82] px-4 py-3 min-h-[44px] text-[14px] font-black tracking-[-0.01em] text-[#FFFFFF] shadow-[0_4px_16px_rgba(66,214,232,0.3)] transition-all active:scale-[0.98] cursor-pointer text-center flex items-center justify-center select-none antialiased"
              >
                Apply Filters
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}
