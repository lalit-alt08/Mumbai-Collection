import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ArrowLeft, ArrowRight, Search } from "lucide-react";
import ProductCard from "../components/product/ProductCard";
import { searchProducts } from "../services/productService";
import { useNoIndex } from "../hooks/useNoIndex";
import { normalizeSearchQuery, SEARCH_MAX_PAGE } from "../utils/searchQuery";

const RESULTS_PER_PAGE = 20;

function SearchResults() {
  useNoIndex();
  const [searchParams, setSearchParams] = useSearchParams();
  const query = normalizeSearchQuery(searchParams.get("q"));
  const parsedPage = Number.parseInt(searchParams.get("page") || "1", 10);
  const page = Number.isFinite(parsedPage) ? Math.max(1, Math.min(SEARCH_MAX_PAGE, parsedPage)) : 1;
  const [result, setResult] = useState(null);
  const [retryCount, setRetryCount] = useState(0);
  const resultKey = JSON.stringify([query, page, retryCount]);
  const current = result?.key === resultKey ? result : null;
  const products = current?.products || [];
  const total = current?.total || 0;
  const totalPages = current?.totalPages || 0;
  const error = current?.error;
  const loading = query.length >= 2 && !current;

  useEffect(() => {
    if (query.length < 2) return;
    const controller = new AbortController();
    searchProducts(query, {
      page,
      perPage: RESULTS_PER_PAGE,
      signal: controller.signal,
    })
      .then((data) => {
        if (controller.signal.aborted) return;
        setResult({
          key: resultKey,
          products: Array.isArray(data?.products) ? data.products : [],
          total: Number(data?.total) || 0,
          totalPages: Math.min(SEARCH_MAX_PAGE, Number(data?.totalPages) || 0),
        });
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setResult({ key: resultKey, error: "Search couldn’t load. Please try again." });
      });

    return () => controller.abort();
  }, [query, page, resultKey]);

  const updatePage = (nextPage) => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      if (nextPage <= 1) next.delete("page");
      else next.set("page", String(nextPage));
      return next;
    });
  };

  const firstResult = total === 0 ? 0 : (page - 1) * RESULTS_PER_PAGE + 1;
  const lastResult = Math.min(page * RESULTS_PER_PAGE, total);

  return (
    <main className="min-h-screen w-full bg-[#F0F8E8] px-4 pb-28 pt-4 text-[#1E293B] sm:px-6 md:pt-7">
      <div className="mx-auto max-w-7xl space-y-4 sm:space-y-5" aria-busy={loading}>
        <header className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1 border-b border-[#E2E8F0]/80 pb-3">
          <div className="min-w-0">
            <h1 className="mt-1 wrap-anywhere text-xl font-extrabold tracking-tight sm:text-2xl">
              Results for “{query || "…"}”
            </h1>
          </div>
          {!error && <p className="pb-0.5 text-xs font-medium text-[#64748B]" role="status">
            {loading ? "Searching…" : `${total} ${total === 1 ? "product" : "products"} found`}
          </p>}
        </header>

        {query.length < 2 ? (
          <div className="flex min-h-64 flex-col items-center justify-center rounded-2xl border border-[#E2E8F0] bg-[#FFFFFF] p-8 text-center">
            <Search size={24} className="mb-3 text-[#22499F]" />
            <h2 className="font-bold">Enter at least 2 characters</h2>
            <p className="mt-1 text-sm text-[#64748B]">Use the search box above to find products.</p>
          </div>
        ) : loading ? (
          <div className="grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3 lg:grid-cols-4">
            {Array.from({ length: 8 }, (_, index) => (
              <div key={index} className="aspect-[0.72] animate-pulse rounded-2xl border border-[#E2E8F0] bg-[#FFFFFF]" />
            ))}
          </div>
        ) : error ? (
          <div className="rounded-2xl border border-rose-400/30 bg-[#FFFFFF] p-8 text-center">
            <p role="alert" className="mb-4 text-sm text-rose-700">{error}</p>
            <button
              type="button"
              onClick={() => setRetryCount((count) => count + 1)}
              className="rounded-full bg-[#22499F] px-5 py-2.5 text-sm font-bold text-[#FFFFFF]"
            >
              Retry search
            </button>
          </div>
        ) : products.length === 0 ? (
          <div className="flex min-h-64 flex-col items-center justify-center rounded-2xl border border-[#E2E8F0] bg-[#FFFFFF] p-8 text-center">
            <Search size={24} className="mb-3 text-[#64748B]" />
            <h2 className="font-bold text-[#1E293B]">No products found</h2>
            <p className="mt-1 text-sm text-[#64748B]">
              {page > 1 ? "This page has no results." : "Try a shorter product name or a category."}
            </p>
            {page > 1 && (
              <button
                type="button"
                onClick={() => updatePage(1)}
                className="mt-4 rounded-full bg-[#22499F] px-5 py-2.5 text-sm font-bold text-[#FFFFFF] hover:bg-[#1b3a80] transition-colors cursor-pointer"
              >
                Return to Page 1
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3 lg:grid-cols-4">
              {products.map((product) => (
                <div key={product.id} className="min-w-0">
                  <ProductCard product={product} />
                </div>
              ))}
            </div>
            {totalPages > 1 && (
              <nav aria-label="Search result pages" className="flex flex-col items-center justify-center gap-3 pt-3 sm:flex-row sm:justify-between">
                <p className="text-xs text-[#64748B]">Showing {firstResult}–{lastResult} of {total}</p>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => updatePage(page - 1)}
                    className="inline-flex min-h-11 items-center gap-2 rounded-full border border-[#E2E8F0] px-4 text-sm font-semibold text-[#1E293B] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <ArrowLeft size={16} /> Previous
                  </button>
                  <span className="text-xs font-semibold text-[#64748B]">Page {page} of {totalPages}</span>
                  <button
                    type="button"
                    disabled={page >= totalPages}
                    onClick={() => updatePage(page + 1)}
                    className="inline-flex min-h-11 items-center gap-2 rounded-full border border-[#E2E8F0] px-4 text-sm font-semibold text-[#1E293B] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Next <ArrowRight size={16} />
                  </button>
                </div>
              </nav>
            )}
          </>
        )}
      </div>
    </main>
  );
}

export default SearchResults;
