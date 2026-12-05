import LoadingSpinner from "../LoadingSpinner.jsx";
import { AlertCircle, ArrowRight, Search, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { searchProducts } from "../../services/productService";
import { cleanProductTitle } from "../../utils/productUtils";
import { normalizeSearchQuery, SEARCH_MAX_QUERY_LENGTH } from "../../utils/searchQuery";

const SUGGESTION_LIMIT = 6;
const SUGGESTION_MAX_AGE_MS = 30_000;
const EMPTY_PRODUCTS = [];
const PLACEHOLDER_TERMS = [
  "toys",
  "Hot Wheels",
  "stationery",
  "gifts",
  "bottles",
  "board games",
];
const priceFormatter = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 2,
  minimumFractionDigits: 0,
});

function HighlightMatch({ text, query }) {
  const tokens = query.split(/\s+/)
    .filter((token) => token.length >= 2)
    .sort((a, b) => b.length - a.length);
  if (!tokens.length) return text;
  const escaped = tokens.map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return text.split(new RegExp(`(${escaped.join("|")})`, "gi")).map((part, index) =>
    index % 2 === 1
      ? <mark key={index} className="bg-transparent font-extrabold text-[#22499F]">{part}</mark>
      : part
  );
}

function SuggestionThumbnail({ src }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="grid size-11 shrink-0 place-items-center overflow-hidden rounded-xl bg-[#F0F8E8]">
      {src && !failed
        ? <img src={src} alt="" onError={() => setFailed(true)} className="size-full object-contain" />
        : <Search size={15} aria-hidden="true" className="text-[#64748B]" />}
    </span>
  );
}

function SearchBar({ open, setOpen }) {
  const location = useLocation();
  const navigate = useNavigate();
  const [isFocused, setIsFocused] = useState(false);
  const [placeholderIndex, setPlaceholderIndex] = useState(0);
  const [placeholderVisible, setPlaceholderVisible] = useState(true);
  const routeQuery = location.pathname === "/search"
    ? normalizeSearchQuery(new URLSearchParams(location.search).get("q"))
    : "";
  const [query, setQuery] = useState(routeQuery);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [request, setRequest] = useState(null);
  const [retry, setRetry] = useState(0);
  const [composing, setComposing] = useState(false);

  useEffect(() => {
    if (isFocused || query) {
      setPlaceholderVisible(true);
      return undefined;
    }

    let swapTimer = null;
    let enterFrame = null;
    const interval = setInterval(() => {
      if (document.hidden) return;
      setPlaceholderVisible(false);
      swapTimer = setTimeout(() => {
        setPlaceholderIndex((prev) => (prev + 1) % PLACEHOLDER_TERMS.length);
        enterFrame = window.requestAnimationFrame(() => setPlaceholderVisible(true));
      }, 260);
    }, 2800);

    return () => {
      clearInterval(interval);
      if (swapTimer) clearTimeout(swapTimer);
      if (enterFrame) window.cancelAnimationFrame(enterFrame);
    };
  }, [isFocused, query]);
  const inputRef = useRef(null);
  const formRef = useRef(null);
  const normalizedQuery = normalizeSearchQuery(query);
  const requestKey = normalizedQuery.toLowerCase();
  const canSearch = normalizedQuery.length >= 2 && !composing;
  const expanded = open && canSearch;
  const current = request?.key === requestKey && request?.retry === retry ? request : null;
  const products = current?.products || EMPTY_PRODUCTS;
  const loading = expanded && !current;
  const selected = expanded ? products[activeIndex] : null;
  const dismiss = useCallback(() => {
    setOpen(false);
    setActiveIndex(-1);
  }, [setOpen]);

  useEffect(() => {
    if (location.pathname === "/search") setQuery(routeQuery);
    setActiveIndex(-1);
  }, [location.pathname, location.search, routeQuery]);

  useEffect(() => {
    if (!expanded || current) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const data = await searchProducts(requestKey, {
          page: 1,
          perPage: SUGGESTION_LIMIT,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        const results = Array.isArray(data?.products) ? data.products : [];
        setRequest({ key: requestKey, retry, products: results, total: Number(data?.total) || results.length, fetchedAt: Date.now() });
      } catch {
        if (!controller.signal.aborted) setRequest({ key: requestKey, retry, error: true });
      }
    }, 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [current, expanded, requestKey, retry]);

  useEffect(() => {
    if (!open) return;
    const dismissOutside = (event) => {
      if (!formRef.current?.contains(event.target)) {
        dismiss();
        inputRef.current?.blur();
      }
    };
    document.addEventListener("pointerdown", dismissOutside);
    return () => document.removeEventListener("pointerdown", dismissOutside);
  }, [dismiss, open]);

  useEffect(() => {
    if (selected) document.getElementById(`search-suggestion-${activeIndex}`)?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, selected]);

  const openResults = () => {
    if (!canSearch) {
      inputRef.current?.focus();
      return;
    }
    dismiss();
    inputRef.current?.blur();
    navigate(`/search?q=${encodeURIComponent(normalizedQuery)}`);
  };

  const handleKeyDown = (event) => {
    if (event.nativeEvent.isComposing || composing) return;
    if (event.key === "Escape" && open) {
      event.preventDefault();
      dismiss();
      inputRef.current?.blur();
    } else if (canSearch && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      setOpen(true);
      const count = products.length;
      if (count) {
        setActiveIndex((index) => event.key === "ArrowDown"
          ? (index + 1) % count
          : (index < 1 ? count - 1 : index - 1));
      }
    } else if (event.key === "Enter" && selected) {
      event.preventDefault();
      dismiss();
      navigate(`/product/${selected.id}`);
    }
  };

  const status = loading
    ? "Searching products…"
    : current?.error
      ? "Suggestions couldn’t load."
      : products.length
        ? `${current.total} ${current.total === 1 ? "product" : "products"} found`
        : "No products found.";

  return (
    <form
      ref={formRef}
      role="search"
      aria-label="Product search"
      onSubmit={(event) => { event.preventDefault(); if (!composing) openResults(); }}
      onMouseDown={(event) => {
        // Safari can blur the input before clicking a button, removing the dropdown mid-tap.
        if (event.target.closest("button, a")) event.preventDefault();
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setIsFocused(false);
          dismiss();
        }
      }}
      className="w-full min-w-0"
    >
      <div className="appearance-pill-surface store-search-capsule flex min-h-12 items-center rounded-full border border-[#E2E8F0] bg-[#FFFFFF] px-1 shadow-sm transition focus-within:border-[#22499F] focus-within:ring-2 focus-within:ring-[#22499F]/20">
        <button
          type="submit"
          aria-label="Search catalog"
          className="store-search-submit grid size-11 shrink-0 place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-current"
        >
          <Search size={19} aria-hidden="true" />
        </button>
        <div className="relative flex flex-1 min-w-0 items-center">
          <input
            ref={inputRef}
            id="store-search-input"
            type="search"
            role="combobox"
            aria-label="Search products"
            aria-expanded={expanded}
            aria-controls={expanded ? "search-autocomplete-listbox" : undefined}
            aria-autocomplete="list"
            aria-activedescendant={selected ? `search-suggestion-${activeIndex}` : undefined}
            autoComplete="off"
            enterKeyHint="search"
            maxLength={SEARCH_MAX_QUERY_LENGTH}
            placeholder={isFocused ? "Search products" : ""}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(-1);
              setOpen(true);
            }}
            onFocus={() => {
              setIsFocused(true);
              setRequest((previous) => previous?.fetchedAt && Date.now() - previous.fetchedAt >= SUGGESTION_MAX_AGE_MS ? null : previous);
              setOpen(true);
            }}
            onKeyDown={handleKeyDown}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            className="w-full min-w-0 appearance-none border-0 bg-transparent ps-1.5 pe-2.5 text-base font-semibold text-[#1E293B] outline-none placeholder:text-[#64748B] [&::-webkit-search-cancel-button]:hidden"
          />
          {!isFocused && !query && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 left-0 right-0 flex items-center ps-1.5 pe-2.5 text-base font-semibold text-[#64748B] truncate select-none"
            >
              <span className="mr-1.5 shrink-0">Search</span>
              <span className="inline-flex overflow-hidden">
                {PLACEHOLDER_TERMS[placeholderIndex].split(/\s+/).map((word, wordIdx) => (
                  <span
                    key={`${placeholderIndex}-${word}-${wordIdx}`}
                    className="inline-block mr-[0.26em] last:mr-0 transition-[transform,opacity] duration-[850ms] ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform"
                    style={{
                      transform: placeholderVisible ? "translateY(0)" : "translateY(16px)",
                      opacity: placeholderVisible ? 1 : 0,
                      transitionDelay: `${wordIdx * 90}ms`,
                    }}
                  >
                    {word}
                  </span>
                ))}
              </span>
            </span>
          )}
        </div>
        {query && (
          <button
            type="button"
            onClick={() => { setQuery(""); setRequest(null); setActiveIndex(-1); setOpen(true); inputRef.current?.focus(); }}
            aria-label="Clear search"
            className="grid size-11 shrink-0 place-items-center rounded-full text-[#64748B] hover:bg-[#F0F8E8] focus-visible:outline-2 focus-visible:outline-[#22499F]"
          >
            <X size={17} aria-hidden="true" />
          </button>
        )}
      </div>
      <p role="status" className="sr-only">{expanded ? status : ""}</p>

      {/* Position against the full header row, including its adjacent controls. */}
      {expanded && (
        <div className="absolute inset-x-0 top-full z-50 mt-1 max-h-[min(55dvh,28rem)] overflow-y-auto overscroll-contain rounded-2xl border border-[#E2E8F0] bg-[#FFFFFF] shadow-xl">
          {products.length > 0 && (
            <div aria-hidden="true" className="flex justify-between border-b border-[#E2E8F0] px-3 py-2 text-xs font-semibold text-[#64748B]">
              <span>Products</span>
              <span>{status}</span>
            </div>
          )}
          <div id="search-autocomplete-listbox" role="listbox" aria-label="Product suggestions" aria-busy={loading}>
            {products.map((product, index) => {
              const isSelected = activeIndex === index;
              const name = cleanProductTitle(product.name);
              const src = product.images?.[0]?.src;
              const category = product.categories?.[0]?.name;
              const price = product.price !== "" && product.price != null ? Number(product.price) : NaN;
              return (
                <Link
                  key={product.id}
                  id={`search-suggestion-${index}`}
                  role="option"
                  aria-selected={isSelected}
                  tabIndex={-1}
                  to={`/product/${product.id}`}
                  onClick={dismiss}
                  className={`flex min-h-14 items-center gap-2.5 border-b border-[#E2E8F0] px-3 py-2 text-[#1E293B] ${isSelected ? "bg-[#F0F8E8]" : "hover:bg-[#F0F8E8]/60"}`}
                >
                  <SuggestionThumbnail key={src} src={src} />
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-2 text-sm font-bold leading-snug"><HighlightMatch text={name} query={normalizedQuery} /></span>
                    {category && <span className="block truncate text-xs text-[#64748B]">{category}</span>}
                  </span>
                  <span className="shrink-0 text-right text-xs font-bold">
                    {Number.isFinite(price) && priceFormatter.format(price)}
                    {product.stock_status === "outofstock" && <span className="block text-[11px] font-medium text-[#64748B]">Out of stock</span>}
                  </span>
                </Link>
              );
            })}
          </div>
          {!products.length && (
            <div className="flex flex-col items-center gap-1.5 px-4 py-5 text-center">
              {loading
                ? <LoadingSpinner size={18} />
                : current?.error
                  ? <AlertCircle size={18} aria-hidden="true" className="text-rose-600" />
                  : <Search size={18} aria-hidden="true" className="text-[#64748B]" />}
              <p className="text-sm font-semibold text-[#1E293B]">{status}</p>
              {current?.error ? (
                <button type="button" onClick={() => { setRetry((attempt) => attempt + 1); inputRef.current?.focus(); }} className="min-h-11 px-3 text-sm font-bold text-[#22499F]">
                  Retry
                </button>
              ) : !loading && (
                <p className="text-xs text-[#64748B]">Try a shorter product name or a category.</p>
              )}
            </div>
          )}
          {products.length > 0 && (
            <button type="submit" className="flex min-h-11 w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm font-bold text-[#22499F] hover:bg-[#F0F8E8] focus-visible:outline-2 focus-visible:outline-[#22499F]">
              View all results
              <ArrowRight size={16} aria-hidden="true" />
            </button>
          )}
        </div>
      )}
    </form>
  );
}

export default SearchBar;
