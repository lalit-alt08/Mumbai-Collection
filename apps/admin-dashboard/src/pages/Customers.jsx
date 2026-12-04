import { useEffect, useState, useMemo, useRef } from "react";
import { useVisibleRevalidation } from "../hooks/useVisibleRevalidation.js";
import {
  Users,
  Search,
  Phone,
  Mail,
  MapPin,
  Package,
  ChevronLeft,
  ChevronRight,
  Eye,
  X,
  Clock,
  CheckCircle2,
  Calendar,
  ShoppingBag,
  ArrowUpDown,
  Filter,
  Sparkles,
  ChevronDown,
  Check,
  CreditCard,
  AlertTriangle,
} from "lucide-react";
import {
  getCustomers,
  getCustomerSuggestions,
  getCustomerOrders,
  getCustomerPayments,
  lookupPaymentReference,
} from "../services/adminApi";

const getCustomerInitials = (name) =>
  (name || "Customer")
    .split(" ")
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

const formatRupees = (value) =>
  (Number(value) || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 });

// Fixed delivery zone filter options
const LOCATION_FILTER_OPTIONS = [
  {
    id: "all",
    label: "All Locations",
    keywords: [],
  },
  {
    id: "vasai-east",
    label: "Vasai East",
    keywords: ["vasai east", "vasai (e)", "vasai-east", "evershine", "navghar", "401202", "401208"],
  },
  {
    id: "vasai-west",
    label: "Vasai West",
    keywords: ["vasai west", "vasai (w)", "vasai-west", "chulna", "babola", "ambadi", "401201"],
  },
  {
    id: "nallasopara-east",
    label: "Nallasopara East",
    keywords: [
      "nallasopara east",
      "nalasopara east",
      "nallasopara (e)",
      "nalasopara (e)",
      "achole",
      "moregaon",
      "401209",
    ],
  },
  {
    id: "nallasopara-west",
    label: "Nallasopara West",
    keywords: [
      "nallasopara west",
      "nalasopara west",
      "nallasopara (w)",
      "nalasopara (w)",
      "sopara west",
      "patankar",
      "401203",
    ],
  },
];

const SORT_OPTIONS = [
  { id: "ltv_desc", label: "Highest LTV", hint: "High to low spend" },
  { id: "ltv_asc", label: "Lowest LTV", hint: "Low to high spend" },
  { id: "orders_desc", label: "Most Orders", hint: "Frequent buyers" },
  { id: "recent", label: "Most Recent", hint: "Latest order date" },
  { id: "name_asc", label: "Name (A–Z)", hint: "Alphabetical" },
];

function Customers() {
  const [customers, setCustomers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [suggestions, setSuggestions] = useState([]);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [suggestionIndex, setSuggestionIndex] = useState(-1);
  const [suggestionsError, setSuggestionsError] = useState(false);
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const requestIdRef = useRef(0);
  const abortControllerRef = useRef(null);
  const ordersAbortControllerRef = useRef(null);
  const refAbortControllerRef = useRef(null);
  const [sortBy, setSortBy] = useState("ltv_desc");
  const [selectedLocation, setSelectedLocation] = useState("all");

  // Dropdown open states
  const [isLocationOpen, setIsLocationOpen] = useState(false);
  const [isSortOpen, setIsSortOpen] = useState(false);

  const locationDropdownRef = useRef(null);
  const sortDropdownRef = useRef(null);
  const searchContainerRef = useRef(null);

  // Pagination state
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalCustomers, setTotalCustomers] = useState(0);
  const perPage = 20;

  // Selected customer for Profile Modal
  const [selectedCustomer, setSelectedCustomer] = useState(null);
  const selectedCustomerRef = useRef(selectedCustomer);
  selectedCustomerRef.current = selectedCustomer;
  const [customerSummaryStale, setCustomerSummaryStale] = useState(false);
  const [customerOrders, setCustomerOrders] = useState([]);
  const [customerOrdersPage, setCustomerOrdersPage] = useState(1);
  const [customerOrdersTotalPages, setCustomerOrdersTotalPages] = useState(1);
  const [customerOrdersTotal, setCustomerOrdersTotal] = useState(0);
  const [customerOrdersLoading, setCustomerOrdersLoading] = useState(false);
  const [customerOrdersError, setCustomerOrdersError] = useState("");
  const [customerOrdersRetryKey, setCustomerOrdersRetryKey] = useState(0);

  // Customer Payments State
  const [customerPayments, setCustomerPayments] = useState([]);
  const [customerPaymentsLoading, setCustomerPaymentsLoading] = useState(false);
  const [customerPaymentsError, setCustomerPaymentsError] = useState("");
  const [customerPaymentsRetryKey, setCustomerPaymentsRetryKey] = useState(0);
  const [paymentCursor, setPaymentCursor] = useState(null);
  const [nextPaymentCursor, setNextPaymentCursor] = useState(null);
  const [paymentPaginationAvailable, setPaymentPaginationAvailable] = useState(true);

  // Manual Reference Lookup State
  const [refQuery, setRefQuery] = useState("");
  const [refLiveCheck, setRefLiveCheck] = useState(false);
  const [refResult, setRefResult] = useState(null);
  const [refLoading, setRefLoading] = useState(false);
  const [refError, setRefError] = useState("");

  // Close dropdowns on outside click or Escape
  useEffect(() => {
    function handleClickOutside(e) {
      if (searchContainerRef.current && !searchContainerRef.current.contains(e.target)) {
        setSuggestionsOpen(false);
      }
      if (locationDropdownRef.current && !locationDropdownRef.current.contains(e.target)) {
        setIsLocationOpen(false);
      }
      if (sortDropdownRef.current && !sortDropdownRef.current.contains(e.target)) {
        setIsSortOpen(false);
      }
    }

    function handleKeyDown(e) {
      if (e.key === "Escape") {
        setSuggestionsOpen(false);
        setIsLocationOpen(false);
        setIsSortOpen(false);
      }
    }

    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  // While the picker is open, suggestions own the search. Closing it applies the directory query.
  useEffect(() => {
    const normalized = searchQuery.trim();
    if (normalized.length >= 2 && suggestionsOpen && !suggestionsError) return undefined;
    const handler = setTimeout(() => {
      setDebouncedSearch(normalized.length >= 2 ? normalized : "");
      setPage(1);
    }, 350);
    return () => clearTimeout(handler);
  }, [searchQuery, suggestionsOpen, suggestionsError]);

  useEffect(() => {
    const search = searchQuery.trim();
    setSuggestions([]);
    setSuggestionsError(false);
    setSuggestionIndex(-1);
    if (search.length < 2 || !suggestionsOpen) return undefined;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const result = await getCustomerSuggestions(search, { signal: controller.signal });
        if (!controller.signal.aborted) { setSuggestions(result.customers || []); setSuggestionsError(false); setSuggestionIndex(-1); }
      } catch (error) {
        if (!controller.signal.aborted) { setSuggestions([]); setSuggestionsError(true); }
      }
    }, 350);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [searchQuery, suggestionsOpen]);

  const selectSuggestion = (customer) => {
    setSuggestionsOpen(false);
    setSelectedLocation('all');
    setSearchQuery(customer.email || customer.display_name);
    setDebouncedSearch(customer.email || customer.display_name);
    setPage(1);
  };

  // Fetch Customers with server pagination, sorting & search
  const fetchCustomerList = async ({ forceRefresh = false, background = false } = {}) => {
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const requestId = ++requestIdRef.current;
    try {
      if (!background) setLoading(true);
      setError("");
      const res = await getCustomers(
        {
          page,
          per_page: perPage,
          search: debouncedSearch.trim() || undefined,
          location: selectedLocation !== "all" ? selectedLocation : undefined,
          sort: sortBy,
          refresh: forceRefresh ? "1" : undefined,
        },
        { signal: controller.signal }
      );

      if (controller.signal.aborted || requestId !== requestIdRef.current) return;
      if (res.success && Array.isArray(res.customers)) {
        setCustomers(res.customers);
        const selected = selectedCustomerRef.current;
        let updated = selected && res.customers.find((customer) => String(customer.id) === String(selected.id));
        if (selected && !updated && selected.email && selected.email !== "N/A") {
          try {
            const lookup = await getCustomers({ search: selected.email, per_page: 100 }, { signal: controller.signal });
            if (controller.signal.aborted || requestId !== requestIdRef.current) return;
            updated = lookup.success && lookup.customers?.find((customer) => String(customer.id) === String(selected.id));
          } catch (lookupError) {
            if (controller.signal.aborted) return;
          }
        }
        if (updated) {
          setSelectedCustomer((current) => current && String(current.id) === String(updated.id) ? updated : current);
          setCustomerSummaryStale(false);
        } else if (selected && String(selectedCustomerRef.current?.id) === String(selected.id)) {
          setCustomerSummaryStale(true);
        }
        setTotalPages(res.totalPages || 1);
        setTotalCustomers(res.total || res.customers.length);
      } else if (background) {
        setError("Could not refresh customers. The displayed list may be out of date.");
      } else {
        setCustomers([]);
        setTotalPages(1);
        setTotalCustomers(0);
      }
    } catch (err) {
      if (controller.signal.aborted || err.name === "CanceledError" || err.code === "ERR_CANCELED") {
        return;
      }
      if (requestId !== requestIdRef.current) return;
      setError(err.response?.data?.message || err.message || "Failed to load customers directory. Please retry.");
      if (!background) setCustomers([]);
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      if (requestId === requestIdRef.current && !controller.signal.aborted) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    fetchCustomerList();
    return () => {
      abortControllerRef.current?.abort();
    };
  }, [page, debouncedSearch, selectedLocation, sortBy]);

  // Refresh the first page of each open history so new entries and status changes are visible.
  useVisibleRevalidation(
    () => {
      if (selectedCustomer?.id) {
        setCustomerOrdersPage(1);
        setCustomerOrdersRetryKey((current) => current + 1);
        setPaymentCursor(null);
        setCustomerPaymentsRetryKey((current) => current + 1);
      }
      return fetchCustomerList({ background: true });
    },
    () => Boolean(abortControllerRef.current)
  );

  // Fetch orders when customer is selected
  useEffect(() => {
    if (!selectedCustomer?.id) return undefined;
    ordersAbortControllerRef.current?.abort();
    const controller = new AbortController();
    ordersAbortControllerRef.current = controller;
    let active = true;
    const loadOrders = async () => {
      try {
        setCustomerOrdersLoading(true);
        setCustomerOrdersError("");
        const result = await getCustomerOrders(
          selectedCustomer.id,
          {
            page: customerOrdersPage,
            per_page: 10,
            email: selectedCustomer.email && selectedCustomer.email !== "N/A" ? selectedCustomer.email : undefined,
          },
          { signal: controller.signal }
        );
        if (!active || controller.signal.aborted) return;
        const fetchedOrders = Array.isArray(result.orders) ? result.orders : [];
        setCustomerOrders((current) => {
          if (customerOrdersPage === 1) return fetchedOrders;
          const existingIds = new Set(current.map((order) => String(order.id)));
          return [...current, ...fetchedOrders.filter((order) => !existingIds.has(String(order.id)))];
        });
        setCustomerOrdersTotal(result.total || 0);
        setCustomerOrdersTotalPages(result.totalPages || 1);
      } catch (requestError) {
        if (!active || controller.signal.aborted || requestError.name === "CanceledError" || requestError.code === "ERR_CANCELED") return;
        if (customerOrdersPage === 1) setCustomerOrders([]);
        setCustomerOrdersError(requestError.response?.data?.message || "Unable to load this customer’s order history.");
      } finally {
        if (ordersAbortControllerRef.current === controller) {
          ordersAbortControllerRef.current = null;
        }
        if (active && !controller.signal.aborted) setCustomerOrdersLoading(false);
      }
    };
    loadOrders();
    return () => {
      active = false;
      controller.abort();
    };
  }, [selectedCustomer?.id, customerOrdersPage, customerOrdersRetryKey]);

  // Fetch payments when customer is selected
  useEffect(() => {
    if (!selectedCustomer?.id) {
      setCustomerPayments([]);
      setCustomerPaymentsError("");
      setRefResult(null);
      setRefQuery("");
      setRefError("");
      return undefined;
    }
    const controller = new AbortController();
    let active = true;

    const loadPayments = async () => {
      try {
        setCustomerPaymentsLoading(true);
        setCustomerPaymentsError("");
        const res = await getCustomerPayments(selectedCustomer.id, { signal: controller.signal, params: paymentCursor ? { cursor: paymentCursor } : {} });
        if (!active || controller.signal.aborted) return;
        if (!Array.isArray(res.payments)) throw new Error("Invalid payment history response");
        setCustomerPayments((current) => {
          if (!paymentCursor) return res.payments;
          const seen = new Set(current.map((payment) => payment.rzp_order_id));
          return [...current, ...res.payments.filter((payment) => !seen.has(payment.rzp_order_id))];
        });
        setPaymentPaginationAvailable(typeof res.has_more === "boolean");
        setNextPaymentCursor(res.has_more && typeof res.next_cursor === "string" ? res.next_cursor : null);
      } catch (err) {
        if (!active || controller.signal.aborted || err.name === "CanceledError" || err.code === "ERR_CANCELED") return;
        if (!paymentCursor) setCustomerPayments([]);
        setCustomerPaymentsError(err.response?.data?.message || "Payment lookup unavailable");
      } finally {
        if (active && !controller.signal.aborted) {
          setCustomerPaymentsLoading(false);
        }
      }
    };

    loadPayments();
    return () => {
      active = false;
      controller.abort();
    };
  }, [selectedCustomer?.id, customerPaymentsRetryKey, paymentCursor]);

  const handleRefLookup = async (e) => {
    e?.preventDefault();
    const cleanRef = refQuery.trim();
    if (!cleanRef || !selectedCustomer?.id) return;

    refAbortControllerRef.current?.abort();
    const controller = new AbortController();
    refAbortControllerRef.current = controller;
    const lookupCustomerId = selectedCustomer.id;

    try {
      setRefLoading(true);
      setRefError("");
      setRefResult(null);
      const res = await lookupPaymentReference(cleanRef, refLiveCheck, { signal: controller.signal });
      if (controller.signal.aborted || selectedCustomer?.id !== lookupCustomerId) return;

      if (res.found && res.payment) {
        setRefResult(res.payment);
      } else {
        setRefResult(null);
        setRefError(res.message || "No matching payment record found");
      }
    } catch (err) {
      if (controller.signal.aborted || err.name === "CanceledError" || err.code === "ERR_CANCELED") return;
      if (selectedCustomer?.id !== lookupCustomerId) return;
      setRefResult(null);
      setRefError(err.response?.data?.message || "Payment lookup unavailable");
    } finally {
      if (refAbortControllerRef.current === controller) {
        refAbortControllerRef.current = null;
      }
      if (!controller.signal.aborted && selectedCustomer?.id === lookupCustomerId) {
        setRefLoading(false);
      }
    }
  };

  const openCustomerProfile = (customer) => {
    setCustomerSummaryStale(false);
    refAbortControllerRef.current?.abort();
    refAbortControllerRef.current = null;
    setCustomerOrders([]);
    setCustomerOrdersPage(1);
    setCustomerOrdersTotal(0);
    setCustomerOrdersTotalPages(1);
    setCustomerOrdersError("");
    setCustomerPayments([]);
    setCustomerPaymentsError("");
    setPaymentCursor(null);
    setNextPaymentCursor(null);
    setPaymentPaginationAvailable(true);
    setRefResult(null);
    setRefQuery("");
    setRefError("");
    setRefLoading(false);
    setSelectedCustomer(customer);
  };

  // Server-sorted customers list directly from API
  const processedCustomers = customers;

  // Format IST Date helper
  const formatISTDate = (dateStr) => {
    if (!dateStr) return "No orders yet";
    try {
      const d = new Date(dateStr);
      if (isNaN(d.getTime())) return "N/A";
      return d.toLocaleDateString("en-IN", {
        day: "numeric",
        month: "short",
        year: "numeric",
      });
    } catch {
      return "N/A";
    }
  };

  const getStatusBadge = (status) => {
    const s = String(status || "").toLowerCase();
    if (s === "completed" || s === "delivered") {
      return "bg-emerald-50 text-emerald-700 border-emerald-200";
    }
    if (s === "processing" || s === "out-for-delivery" || s === "out_for_delivery") {
      return "bg-blue-50 text-blue-700 border-blue-200";
    }
    if (s === "cancelled" || s === "failed" || s === "refunded") {
      return "bg-rose-50 text-rose-700 border-rose-200";
    }
    return "bg-amber-50 text-amber-700 border-amber-200";
  };

  const getPaymentOutcomeBadge = (outcomeType) => {
    switch (outcomeType) {
      case "order_created":
        return "bg-emerald-50 text-emerald-700 border-emerald-200";
      case "captured_no_order":
        return "bg-amber-50 text-amber-700 border-amber-200";
      case "captured_order_unverified":
        return "bg-amber-100 text-amber-800 border-amber-300 font-bold";
      case "refunded":
        return "bg-purple-50 text-purple-700 border-purple-200";
      case "partially_refunded":
        return "bg-purple-50 text-purple-800 border-purple-300 font-bold";
      case "refund_pending":
        return "bg-blue-50 text-blue-700 border-blue-200";
      case "needs_review":
        return "bg-amber-100 text-amber-900 border-amber-400 font-black";
      case "unconfirmed":
      case "failed":
      default:
        return "bg-rose-50 text-rose-700 border-rose-200";
    }
  };

  const activeSortLabel = SORT_OPTIONS.find((s) => s.id === sortBy)?.label || "Sort by";
  const activeLocationLabel = LOCATION_FILTER_OPTIONS.find((l) => l.id === selectedLocation)?.label || "All Locations";

  const latestOrder = customerOrders && customerOrders.length > 0 ? customerOrders[0] : null;

  return (
    <div className="space-y-6">
      {/* FILTER & SEARCH CONTROLS BAR */}
      <div className="rounded-2xl border border-gray-200/80 bg-white p-3.5 sm:p-4 shadow-xs space-y-3">
        {/* Search header label */}
        <div className="flex items-center justify-between px-0.5">
          <label htmlFor="customer-search-input" className="text-xs font-black uppercase tracking-wider text-gray-700 flex items-center gap-1.5">
            <Search size={13} className="text-[#FF8A00]" /> Find a customer
          </label>
          <span className="text-[11px] font-medium text-gray-400 hidden sm:inline">
            Search by customer name, phone, email, or location
          </span>
        </div>

        <div className="flex flex-col sm:flex-row gap-2.5 items-stretch sm:items-center justify-between">
          {/* Search Box */}
          <div ref={searchContainerRef} className="relative flex-1">
            <Search
              size={15}
              className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400"
            />
            <input
              id="customer-search-input"
              type="text"
              value={searchQuery}
              onChange={(e) => { setSearchQuery(e.target.value); setSuggestionsOpen(true); }}
              onFocus={() => setSuggestionsOpen(true)}
              role="combobox"
              aria-expanded={suggestionsOpen && suggestions.length > 0}
              aria-controls="customer-suggestions"
              aria-activedescendant={suggestionIndex >= 0 ? `customer-suggestion-${suggestionIndex}` : undefined}
              onKeyDown={(event) => {
                if (event.key === 'Escape') setSuggestionsOpen(false);
                if (event.key === 'ArrowDown' && suggestions.length) { event.preventDefault(); setSuggestionIndex((index) => Math.min(index + 1, suggestions.length - 1)); }
                if (event.key === 'ArrowUp' && suggestions.length) { event.preventDefault(); setSuggestionIndex((index) => Math.max(index - 1, 0)); }
                if (event.key === 'Enter' && suggestionsOpen) {
                  event.preventDefault();
                  if (suggestionIndex >= 0 && suggestions[suggestionIndex]) selectSuggestion(suggestions[suggestionIndex]);
                  else setSuggestionsOpen(false);
                }
              }}
              placeholder="Name, phone, or email…"
              className="w-full h-10 rounded-xl border border-gray-200 bg-gray-50/50 pl-9 pr-9 text-xs text-gray-900 placeholder-gray-400 focus:border-[#FF8A00] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#FF8A00]/15 transition"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery("")}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 p-0.5"
              >
                <X size={13} />
              </button>
            )}
            {searchQuery.trim().length === 1 && (
              <p className="px-2 pt-1 text-[10px] font-medium text-gray-400">Type one more character to search.</p>
            )}
            {suggestionsOpen && searchQuery.trim().length >= 2 && (
              <div id="customer-suggestions" role="listbox" className="absolute z-30 mt-1 w-full rounded-xl border border-gray-200 bg-white shadow-lg">
                {suggestionsError && <p className="p-3 text-xs text-gray-600">Suggestions unavailable. Directory search is still available.</p>}
                {suggestions.map((customer, index) => (
                  <button id={`customer-suggestion-${index}`} role="option" aria-selected={index === suggestionIndex} key={customer.customer_id} onClick={() => selectSuggestion(customer)} className={`block w-full px-3 py-2 text-left text-xs ${index === suggestionIndex ? 'bg-orange-50' : ''}`}>
                    <span className="block font-bold text-gray-900">{customer.display_name || 'Customer'}</span>
                    <span className="text-gray-600">{customer.location_key === 'unassigned' ? 'Location unavailable' : customer.location_key} {customer.phone_digits ? `· ••••${customer.phone_digits.slice(-4)}` : ''}</span>
                  </button>
                ))}
                <button onClick={() => setSuggestionsOpen(false)} className="w-full border-t px-3 py-2 text-left text-xs font-bold text-orange-700">View all results</button>
              </div>
            )}
          </div>

          {/* Location & Sort Dropdowns */}
          <div className="flex items-center gap-2">
            {/* Location Filter Dropdown */}
            <div className="relative flex-1 sm:flex-none" ref={locationDropdownRef}>
              <button
                type="button"
                onClick={() => {
                  setIsLocationOpen((prev) => !prev);
                  setIsSortOpen(false);
                }}
                className={`flex h-10 w-full sm:w-auto items-center justify-between gap-2 rounded-xl border px-3 text-xs font-bold transition shadow-xs ${
                  selectedLocation !== "all"
                    ? "border-[#FF8A00] bg-amber-50/50 text-[#FF8A00]"
                    : "border-gray-200 bg-white text-gray-700 hover:border-gray-300"
                }`}
              >
                <div className="flex items-center gap-1.5 truncate">
                  <MapPin size={13} className={selectedLocation !== "all" ? "text-[#FF8A00]" : "text-gray-400"} />
                  <span className="truncate">{activeLocationLabel}</span>
                </div>
                <ChevronDown size={13} className={`text-gray-400 transition-transform ${isLocationOpen ? "rotate-180" : ""}`} />
              </button>

              {isLocationOpen && (
                <div className="absolute left-0 mt-1.5 w-52 rounded-2xl border border-gray-100 bg-white py-1.5 shadow-xl z-30 animate-in fade-in-50 zoom-in-95 max-h-72 overflow-y-auto">
                  <div className="px-3 py-1 text-[10px] font-extrabold uppercase tracking-wider text-gray-400">
                    Filter by Location
                  </div>
                  {LOCATION_FILTER_OPTIONS.map((loc) => (
                    <button
                      key={loc.id}
                      type="button"
                      onClick={() => {
                        setSelectedLocation(loc.id);
                        setPage(1);
                        setIsLocationOpen(false);
                      }}
                      className={`flex w-full items-center justify-between px-3 py-2 text-xs font-semibold text-left transition ${
                        selectedLocation === loc.id
                          ? "bg-amber-50 text-[#FF8A00] font-bold"
                          : "text-gray-700 hover:bg-gray-50"
                      }`}
                    >
                      <span>{loc.label}</span>
                      {selectedLocation === loc.id && <Check size={13} className="text-[#FF8A00]" />}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Sort Dropdown */}
            <div className="relative flex-1 sm:flex-none" ref={sortDropdownRef}>
              <button
                type="button"
                onClick={() => {
                  setIsSortOpen((prev) => !prev);
                  setIsLocationOpen(false);
                }}
                className={`flex h-10 w-full sm:w-auto items-center justify-between gap-2 rounded-xl border px-3 text-xs font-bold transition shadow-xs ${
                  sortBy !== "ltv_desc"
                    ? "border-[#FF8A00] bg-amber-50/50 text-[#FF8A00]"
                    : "border-gray-200 bg-white text-gray-700 hover:border-gray-300"
                }`}
              >
                <div className="flex items-center gap-1.5 truncate">
                  <ArrowUpDown size={13} className={sortBy !== "ltv_desc" ? "text-[#FF8A00]" : "text-gray-400"} />
                  <span className="truncate">{activeSortLabel}</span>
                </div>
                <ChevronDown size={13} className={`text-gray-400 transition-transform ${isSortOpen ? "rotate-180" : ""}`} />
              </button>

              {isSortOpen && (
                <div className="absolute right-0 mt-1.5 w-48 rounded-2xl border border-gray-100 bg-white py-1.5 shadow-xl z-30 animate-in fade-in-50 zoom-in-95">
                  <div className="px-3 py-1 text-[10px] font-extrabold uppercase tracking-wider text-gray-400">
                    Sort Customers
                  </div>
                  {SORT_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setSortBy(opt.id);
                        setPage(1);
                        setIsSortOpen(false);
                      }}
                      className={`flex w-full items-center justify-between px-3 py-2 text-xs font-semibold text-left transition ${
                        sortBy === opt.id
                          ? "bg-amber-50 text-[#FF8A00] font-bold"
                          : "text-gray-700 hover:bg-gray-50"
                      }`}
                    >
                      <div>
                        <div>{opt.label}</div>
                        <div className="text-[10px] text-gray-400 font-normal">{opt.hint}</div>
                      </div>
                      {sortBy === opt.id && <Check size={13} className="text-[#FF8A00] flex-shrink-0" />}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* ERROR BANNER */}
      {error && (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-xs font-semibold text-rose-700 flex items-center justify-between">
          <span>{error}</span>
          <button
            onClick={() => fetchCustomerList({ forceRefresh: true })}
            className="underline font-bold hover:text-rose-900"
          >
            Retry
          </button>
        </div>
      )}

      {/* CUSTOMER DIRECTORY DATA TABLE */}
      <div className="rounded-2xl border border-gray-200/80 bg-white shadow-xs overflow-hidden">
        {loading ? (
          <div className="p-12 text-center">
            <div className="inline-flex h-10 w-10 animate-spin items-center justify-center rounded-full border-3 border-[#FF8A00] border-t-transparent mb-3" />
            <p className="text-xs font-bold text-gray-600">Loading registered customers...</p>
          </div>
        ) : processedCustomers.length === 0 ? (
          <div className="p-12 text-center space-y-2">
            <Users size={32} className="mx-auto text-gray-300" />
            <h3 className="text-sm font-bold text-gray-800">No Customers Found</h3>
            <p className="text-xs text-gray-500 max-w-sm mx-auto">
              {debouncedSearch
                ? `No customers matched "${debouncedSearch}". Try checking the spelling or clear the search.`
                : "No registered customers found in this filter."}
            </p>
            {debouncedSearch && (
              <button
                onClick={() => setSearchQuery("")}
                className="mt-2 inline-flex items-center gap-1 rounded-xl bg-gray-100 px-3 py-1.5 text-xs font-bold text-gray-700 hover:bg-gray-200 transition"
              >
                Clear Search
              </button>
            )}
          </div>
        ) : (
          <div>
            {/* DESKTOP TABLE */}
            <div className="hidden sm:block overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-gray-200/80 bg-gray-50/75 text-[11px] font-black uppercase tracking-wider text-gray-500">
                    <th className="py-3 px-4">Customer</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">Contact</th>
                    <th className="py-3 px-4">Location</th>
                    <th className="py-3 px-4 text-center">Orders</th>
                    <th className="py-3 px-4">LTV</th>
                    <th className="py-3 px-4">Last Order</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 font-medium">
                  {processedCustomers.map((c, idx) => {
                    const initials = getCustomerInitials(c.name);

                    return (
                      <tr key={c.id || c.email || idx} className="hover:bg-amber-50/30 transition">
                        {/* Customer Avatar & Name */}
                        <td className="py-3.5 px-4">
                          <div className="flex items-center gap-3">
                            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-tr from-[#FF8A00] to-[#FFA726] text-white font-black text-xs shadow-sm flex-shrink-0">
                              {initials}
                            </div>
                            <div className="min-w-0">
                              <div className="font-bold text-gray-900 truncate max-w-[150px] text-xs flex items-center gap-1.5">
                                <span className="truncate">{c.name || "Customer"}</span>
                              </div>
                              <span className="inline-block text-[10px] font-semibold text-gray-400">
                                ID: {c.id || "N/A"}
                              </span>
                            </div>
                          </div>
                        </td>

                        {/* Account Status Badge (Derived from durable suspension status) */}
                        <td className="py-3.5 px-4">
                          {c.is_suspended ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2.5 py-0.5 text-[10px] font-extrabold text-rose-700 border border-rose-200">
                              <AlertTriangle size={10} />
                              <span>Suspended</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[10px] font-extrabold text-emerald-700 border border-emerald-200">
                              <CheckCircle2 size={10} />
                              <span>Active</span>
                            </span>
                          )}
                        </td>

                        {/* Contact Info */}
                        <td className="py-3.5 px-4">
                          <div className="flex flex-col gap-0.5">
                            {c.phone ? (
                              <a
                                href={`tel:${c.phone}`}
                                className="inline-flex items-center gap-1 text-gray-900 font-bold hover:text-[#FF8A00] transition group text-xs"
                              >
                                <Phone size={11} className="text-gray-400 group-hover:text-[#FF8A00]" />
                                <span>{c.phone}</span>
                              </a>
                            ) : (
                              <span className="text-[10px] text-gray-400">No phone</span>
                            )}
                            <span className="flex items-center gap-1 text-[11px] text-gray-500 truncate max-w-[180px]">
                              <Mail size={11} className="text-gray-400 flex-shrink-0" />
                              <span className="truncate">{c.email || "N/A"}</span>
                            </span>
                          </div>
                        </td>

                        {/* Location */}
                        <td className="py-3.5 px-4">
                          <span className="inline-flex items-center gap-1 text-gray-700 text-[11px]">
                            <MapPin size={11} className="text-[#FF8A00] flex-shrink-0" />
                            <span className="truncate max-w-[140px]">{c.location || "Vasai, Maharashtra"}</span>
                          </span>
                        </td>

                        {/* Orders Count */}
                        <td className="py-3.5 px-4 text-center">
                          <span className="inline-flex items-center gap-1 rounded-full bg-gray-100 px-2.5 py-0.5 text-[11px] font-bold text-gray-800 border border-gray-200">
                            <Package size={11} className="text-gray-500" />
                            {c.ordersCount || 0}
                          </span>
                        </td>

                        {/* LTV */}
                        <td className="py-3.5 px-4">
                          <div className="font-black text-gray-900 text-xs tracking-tight tabular-nums">
                            ₹{formatRupees(c.lifetimeSpent)}
                          </div>
                        </td>

                        {/* Last Order Date */}
                        <td className="py-3.5 px-4 text-gray-500 text-[11px]">
                          <div className="flex items-center gap-1">
                            <Calendar size={11} className="text-gray-400" />
                            {formatISTDate(c.lastOrderDate)}
                          </div>
                        </td>

                        {/* Action Buttons: Primary View orders & payments */}
                        <td className="py-3.5 px-4 text-right">
                          <button
                            onClick={() => openCustomerProfile(c)}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-[#FF8A00] text-white px-3 py-1.5 text-[11px] font-bold shadow-xs hover:bg-[#e67c00] transition active:scale-95"
                          >
                            <Eye size={12} className="text-white" />
                            <span>View orders & payments</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* MOBILE STACKED CARDS (Zero Horizontal Scroll) */}
            <div className="block sm:hidden divide-y divide-gray-100">
              {processedCustomers.map((c, idx) => {
                const initials = getCustomerInitials(c.name);

                return (
                  <div key={c.id || c.email || idx} className="p-3.5 space-y-3 bg-white hover:bg-gray-50/60 transition">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-tr from-[#FF8A00] to-[#FFA726] text-white font-black text-xs shadow-sm flex-shrink-0">
                          {initials}
                        </div>
                        <div className="min-w-0">
                          <h4 className="font-bold text-gray-900 text-xs truncate">{c.name || "Customer"}</h4>
                          <p className="text-[10px] text-gray-400 font-medium">ID: {c.id || "N/A"}</p>
                        </div>
                      </div>

                      {c.is_suspended ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2 py-0.5 text-[9px] font-extrabold text-rose-700 border border-rose-200">
                          <AlertTriangle size={8} /> Suspended
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[9px] font-extrabold text-emerald-700 border border-emerald-200">
                          <CheckCircle2 size={8} /> Active
                        </span>
                      )}
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-[11px] bg-gray-50/70 p-2.5 rounded-xl border border-gray-100">
                      <div>
                        <span className="text-[10px] text-gray-400 block font-semibold uppercase">Lifetime Value</span>
                        <span className="font-black text-gray-900 text-xs tabular-nums">₹{formatRupees(c.lifetimeSpent)}</span>
                      </div>
                      <div>
                        <span className="text-[10px] text-gray-400 block font-semibold uppercase">Orders (LTV)</span>
                        <span className="font-black text-[#FF8A00] text-xs">{c.ordersCount || 0} orders</span>
                      </div>
                      <div className="col-span-2 pt-1 border-t border-gray-100 flex items-center justify-between text-[10px] text-gray-500">
                        <span className="truncate">{c.location || "Vasai, Maharashtra"}</span>
                        <span>{formatISTDate(c.lastOrderDate)}</span>
                      </div>
                    </div>

                    <div className="flex items-center justify-between pt-1 gap-2">
                      <div className="text-[11px] text-gray-500 truncate max-w-[150px]">
                        {c.phone || c.email || "No contact info"}
                      </div>

                      <button
                        onClick={() => openCustomerProfile(c)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-[#FF8A00] text-white px-3 py-1.5 text-[11px] font-bold shadow-xs hover:bg-[#e67c00] transition active:scale-95"
                      >
                        <Eye size={12} />
                        <span>View orders & payments</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* PAGINATION BAR */}
            <div className="flex items-center justify-between border-t border-gray-100 px-4 py-3 bg-gray-50/40 text-xs">
              <span className="text-gray-500 font-medium text-[11px]">
                Page <strong className="text-gray-900">{page}</strong> of <strong className="text-gray-900">{totalPages}</strong>
                <span className="ml-1">· {totalCustomers.toLocaleString("en-IN")} customers</span>
              </span>

              <div className="flex items-center gap-1.5">
                <button
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="flex items-center gap-1 rounded-xl border border-gray-200 bg-white px-3.5 py-1.5 text-xs font-bold text-gray-700 shadow-xs hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed transition active:scale-95"
                >
                  <ChevronLeft size={14} /> Prev
                </button>
                <button
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="flex items-center gap-1 rounded-xl border border-gray-200 bg-white px-3.5 py-1.5 text-xs font-bold text-gray-700 shadow-xs hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed transition active:scale-95"
                >
                  Next <ChevronRight size={14} />
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Customer Profile & Purchase History Modal */}
      {selectedCustomer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 sm:p-4 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="w-full max-w-2xl max-h-[92vh] flex flex-col rounded-3xl bg-white shadow-2xl overflow-hidden animate-in zoom-in-95 duration-200">
            {customerSummaryStale && <p role="status" className="bg-amber-50 px-4 py-2 text-xs font-semibold text-amber-800">Customer details could not be refreshed. Search for this customer again.</p>}
            {/* Modal Header */}
            <div className="flex items-center justify-between border-b border-gray-100 p-4 sm:p-6 bg-gradient-to-b from-gray-50/80 to-white">
              <div className="flex items-center gap-3 min-w-0">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-tr from-[#FF8A00] to-[#FFA726] text-white font-black text-base shadow-sm flex-shrink-0">
                  {(selectedCustomer.name || "Customer").slice(0, 2).toUpperCase()}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h3 className="text-base sm:text-lg font-black text-gray-900 truncate">
                      {selectedCustomer.name}
                    </h3>
                    {selectedCustomer.is_suspended ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2 py-0.5 text-[10px] font-extrabold text-rose-700 border border-rose-200">
                        <AlertTriangle size={9} /> Suspended
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-extrabold text-emerald-700 border border-emerald-200">
                        <CheckCircle2 size={9} /> Active
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-gray-500 font-medium">Customer ID: {selectedCustomer.id || "N/A"}</p>
                </div>
              </div>

              <button
                onClick={() => { refAbortControllerRef.current?.abort(); setSelectedCustomer(null); }}
                className="flex h-9 w-9 items-center justify-center rounded-full text-gray-400 hover:bg-gray-100 hover:text-gray-700 transition"
              >
                <X size={18} />
              </button>
            </div>

            {/* Modal Scrollable Body */}
            <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5 text-xs">
              {/* Exact Staff Reference Lookup Box */}
              <div className="rounded-2xl border border-gray-200/80 bg-gray-50/40 p-3.5 space-y-2 mt-2">
                <div className="flex items-center justify-between">
                  <label htmlFor="ref-lookup-input" className="text-[10px] font-extrabold uppercase tracking-wider text-gray-600">
                    Search Razorpay Reference
                  </label>
                  <label className="flex items-center gap-1.5 text-[10px] font-semibold text-gray-500 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={refLiveCheck}
                      onChange={(e) => setRefLiveCheck(e.target.checked)}
                      className="rounded text-[#FF8A00] focus:ring-[#FF8A00]"
                    />
                    Live gateway check
                  </label>
                </div>

                <p className="text-[11px] text-gray-600">Enter a Razorpay order ID (order_...) or payment ID (pay_...). WooCommerce order numbers are not supported.</p>

                <form onSubmit={handleRefLookup} className="flex gap-2">
                  <input
                    id="ref-lookup-input"
                    type="text"
                    value={refQuery}
                    onChange={(e) => setRefQuery(e.target.value)}
                    placeholder="order_... or pay_..."
                    className="flex-1 h-9 rounded-xl border border-gray-200 bg-white px-3 text-xs text-gray-900 placeholder-gray-400 focus:border-[#FF8A00] focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={refLoading || !refQuery.trim()}
                    className="h-9 px-3.5 rounded-xl bg-gray-900 text-white text-xs font-bold hover:bg-black disabled:opacity-50 transition"
                  >
                    {refLoading ? "Searching…" : "Lookup"}
                  </button>
                </form>

                {refError && (
                  <div className="text-center text-[11px] font-semibold text-rose-500 pt-1">
                    {refError}
                  </div>
                )}

                {refResult && (
                  <div className="rounded-xl border border-gray-200 bg-white p-3 space-y-2 text-xs">
                    {/* Explicit Customer Association */}
                    {refResult.customer_conflict ? (
                      <div className="rounded-lg bg-rose-50 px-2.5 py-1.5 border border-rose-200 text-[10px] font-bold text-rose-800 flex items-center gap-1.5">
                        <AlertTriangle size={12} className="text-rose-600 shrink-0" />
                        <span>Customer conflict: Payment initiated by Customer #{refResult.payment_customer_id}, but order placed for Customer #{refResult.order_customer_id}</span>
                      </div>
                    ) : refResult.user_id && Number(refResult.user_id) === Number(selectedCustomer.id) ? (
                      <div className="rounded-lg bg-emerald-50 px-2.5 py-1.5 border border-emerald-200 text-[10px] font-bold text-emerald-800 flex items-center gap-1.5">
                        <CheckCircle2 size={12} className="text-emerald-600 shrink-0" />
                        <span>Associated with this customer (#{selectedCustomer.id})</span>
                      </div>
                    ) : refResult.user_id && Number(refResult.user_id) !== Number(selectedCustomer.id) ? (
                      <div className="rounded-lg bg-amber-50 px-2.5 py-1.5 border border-amber-200 text-[10px] font-bold text-amber-800 flex items-center gap-1.5">
                        <AlertTriangle size={12} className="text-amber-600 shrink-0" />
                        <span>Notice: Associated with Customer #{refResult.user_id} (not Customer #{selectedCustomer.id})</span>
                      </div>
                    ) : (
                      <div className="rounded-lg bg-gray-50 px-2.5 py-1.5 border border-gray-200 text-[10px] font-medium text-gray-600 flex items-center gap-1.5">
                        <Clock size={12} className="text-gray-400 shrink-0" />
                        <span>Customer association could not be verified</span>
                      </div>
                    )}

                    <div className="flex items-center justify-between">
                      <span className={`inline-block rounded-full px-2 py-0.5 text-[9px] font-extrabold border ${getPaymentOutcomeBadge(refResult.outcome_type)}`}>
                        {refResult.outcome_label}
                      </span>
                      <span className="font-black text-gray-900">
                        ₹{Number(refResult.amount || 0).toLocaleString("en-IN")}
                      </span>
                    </div>
                    <div className="text-[10px] text-gray-500 font-mono">
                      {refResult.rzp_payment_id || refResult.rzp_order_id}
                    </div>
                    <div className="text-[10px] text-gray-400 flex items-center justify-between pt-1 border-t border-gray-100">
                      <span>Date: {formatISTDate(refResult.date)}</span>
                      <span>Status: {refResult.status}</span>
                    </div>
                  </div>
                )}
              </div>

              {/* Financial Metrics Strip */}
              <div className="grid grid-cols-3 gap-2.5 rounded-2xl bg-amber-50/40 p-3 sm:p-4 border border-amber-100/70 text-center">
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-gray-500">Lifetime Spend</span>
                  <div className="text-sm sm:text-base font-black text-gray-900 mt-0.5 tabular-nums">
                    ₹{formatRupees(selectedCustomer.lifetimeSpent)}
                  </div>
                </div>
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-gray-500">Orders (LTV)</span>
                  <div className="text-sm sm:text-base font-black text-[#FF8A00] mt-0.5 tabular-nums">
                    {selectedCustomer.ordersCount || 0}
                  </div>
                </div>
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-gray-500">Average Basket</span>
                  <div className="text-sm sm:text-base font-black text-gray-900 mt-0.5 tabular-nums">
                    ₹{formatRupees(selectedCustomer.ordersCount > 0 ? (Number(selectedCustomer.lifetimeSpent) || 0) / selectedCustomer.ordersCount : 0)}
                  </div>
                </div>
              </div>
              <p className="text-[11px] text-gray-600">LTV counts qualifying orders; order history also includes other statuses, so the totals can differ.</p>

              {/* Contact & Address Details */}
              <div className="rounded-2xl border border-gray-100 bg-gray-50/50 p-4 space-y-2.5">
                <h4 className="font-extrabold uppercase tracking-wider text-gray-400 text-[10px]">
                  Contact & Shipping Details
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <div>
                    <span className="text-gray-400 block text-[10px] font-bold uppercase">Email Address</span>
                    <span className="font-bold text-gray-900 break-all">{selectedCustomer.email || "N/A"}</span>
                  </div>
                  <div>
                    <span className="text-gray-400 block text-[10px] font-bold uppercase">Primary Mobile</span>
                    {selectedCustomer.phone ? (
                      <a href={`tel:${selectedCustomer.phone}`} className="font-bold text-[#FF8A00] hover:underline inline-flex items-center gap-1">
                        <Phone size={12} /> {selectedCustomer.phone}
                      </a>
                    ) : (
                      <span className="text-gray-400">Not provided</span>
                    )}
                  </div>
                  <div className="sm:col-span-2">
                    <span className="text-gray-400 block text-[10px] font-bold uppercase">Saved Address</span>
                    <span className="font-medium text-gray-700 leading-relaxed block mt-0.5">
                      {selectedCustomer.full_address || selectedCustomer.location}
                    </span>
                  </div>
                </div>
              </div>

              {/* Order History */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="font-extrabold uppercase tracking-wider text-gray-500 text-[10px] flex items-center gap-1.5">
                    <ShoppingBag size={13} className="text-[#FF8A00]" />
                    <span>Orders on file: {customerOrdersLoading && customerOrdersPage === 1 ? "Checking…" : (customerOrdersError ? "Unavailable" : customerOrdersTotal)}</span>
                  </h4>
                  {customerOrdersTotalPages > 1 && (
                    <span className="text-[10px] font-semibold text-gray-400">Page {customerOrdersPage} of {customerOrdersTotalPages}</span>
                  )}
                </div>

                {/* Latest Order Summary Card */}
                {latestOrder && (
                  <div className="rounded-2xl border border-blue-100 bg-blue-50/50 p-3 sm:p-4 space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-extrabold text-blue-900 flex items-center gap-1.5">
                        <Package size={14} className="text-blue-600" /> Latest Order: #{latestOrder.order_number}
                      </span>
                      <span className={`inline-block rounded-full px-2.5 py-0.5 text-[10px] font-extrabold uppercase border ${getStatusBadge(latestOrder.status)}`}>
                        {latestOrder.status}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-blue-800 font-medium">
                      <span>Amount: <strong className="text-gray-900">₹{Number(latestOrder.total || 0).toLocaleString("en-IN")}</strong></span>
                      <span>Date: <strong className="text-gray-900">{formatISTDate(latestOrder.date)}</strong></span>
                      <span>Payment: <strong className="text-gray-900">{latestOrder.payment_method}</strong></span>
                    </div>
                  </div>
                )}

                <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                  {customerOrdersLoading && customerOrdersPage === 1 ? (
                    <div className="p-4 text-center text-xs font-semibold text-gray-400">Loading order history…</div>
                  ) : customerOrders.length === 0 ? (
                    customerOrdersError ? (
                      <div className="p-4 text-center text-xs font-semibold text-rose-500">{customerOrdersError}</div>
                    ) : (
                      <div className="p-4 text-center text-xs text-gray-400 bg-gray-50 rounded-xl">
                        No past orders recorded for this profile.
                      </div>
                    )
                  ) : (
                    customerOrders.map((o) => (
                      <div
                        key={o.id}
                        className="flex items-center justify-between rounded-xl bg-gray-50/80 p-3 border border-gray-100 hover:bg-gray-100/60 transition"
                      >
                        <div className="space-y-0.5">
                          <div className="font-bold text-gray-900 text-xs">Order #{o.order_number}</div>
                          <div className="text-[10px] text-gray-500">
                            {formatISTDate(o.date)} • {o.payment_method}
                          </div>
                          {o.items?.length > 0 && (
                            <div className="pt-1 text-[10px] leading-relaxed text-gray-500">
                              {o.items.map((item, index) => (
                                <div key={`${item.product_id}-${index}`} className="truncate">{item.name} × {Number(item.quantity).toLocaleString("en-IN")}</div>
                              ))}
                            </div>
                          )}
                        </div>

                        <div className="text-right space-y-1">
                          <div className="font-black text-gray-900 text-xs">₹{Number(o.total || 0).toLocaleString("en-IN")}</div>
                          <span
                            className={`inline-block rounded-full px-2 py-0.5 text-[9px] font-extrabold uppercase border ${getStatusBadge(
                              o.status
                            )}`}
                          >
                            {o.status}
                          </span>
                        </div>
                      </div>
                    ))
                  )}
                </div>

                {customerOrders.length > 0 && (
                  <div className="flex flex-col items-center gap-2 pt-1">
                    <span className="text-[10px] text-gray-400">
                      Showing {customerOrders.length} of {customerOrdersTotal} orders
                    </span>
                    {customerOrdersError && (
                      <div className="text-center text-[11px] font-semibold text-rose-500" role="alert">
                        {customerOrdersError}
                        <button
                          onClick={() => setCustomerOrdersRetryKey((current) => current + 1)}
                          className="ml-2 underline underline-offset-2"
                        >Retry</button>
                      </div>
                    )}
                    {customerOrders.length < customerOrdersTotal && (
                      <button
                        disabled={customerOrdersLoading}
                        onClick={() => {
                          setCustomerOrdersError("");
                          setCustomerOrdersPage((current) => Math.min(customerOrdersTotalPages, current + 1));
                        }}
                        className="inline-flex min-h-10 items-center justify-center gap-2 rounded-xl border border-gray-200 bg-white px-5 py-2 text-xs font-bold text-gray-700 shadow-xs hover:bg-gray-50 disabled:cursor-wait disabled:opacity-60"
                      >
                        {customerOrdersLoading ? "Loading orders…" : "Load 10 more"}
                        {!customerOrdersLoading && <ChevronDown size={14} />}
                      </button>
                    )}
                  </div>
                )}
                {customerOrders.length === 0 && customerOrdersError && (
                  <button
                    onClick={() => setCustomerOrdersRetryKey((current) => current + 1)}
                    className="mx-auto block rounded-lg border border-gray-200 px-4 py-2 text-[10px] font-bold text-gray-600"
                  >Retry loading history</button>
                )}
              </div>

              {/* RECENT ONLINE PAYMENTS SECTION */}
              <div className="space-y-3 pt-3 border-t border-gray-100">
                <div className="flex items-center justify-between">
                  <h4 className="font-extrabold uppercase tracking-wider text-gray-500 text-[10px] flex items-center gap-1.5">
                    <CreditCard size={13} className="text-[#FF8A00]" /> Recent Online Payments
                  </h4>
                  <span className="text-[10px] font-medium text-gray-600">Newest first</span>
                </div>

                {/* Payments List */}
                <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                  {customerPaymentsLoading && customerPayments.length === 0 ? (
                    <div className="p-4 text-center text-xs font-semibold text-gray-400">
                      Checking recent payment records…
                    </div>
                  ) : customerPaymentsError && customerPayments.length === 0 ? (
                    <div className="rounded-xl border border-rose-100 bg-rose-50/60 p-3 text-center space-y-1.5">
                      <p className="text-xs font-semibold text-rose-600">Payment lookup unavailable</p>
                      <button
                        onClick={() => setCustomerPaymentsRetryKey((k) => k + 1)}
                        className="text-[10px] font-bold text-rose-700 underline hover:text-rose-900"
                      >
                        Retry lookup
                      </button>
                    </div>
                  ) : customerPayments.length === 0 ? (
                    <div className="p-4 text-center text-xs text-gray-400 bg-gray-50/80 rounded-xl">
                      No matching payment record found for this customer.
                    </div>
                  ) : (
                    customerPayments.map((p, idx) => (
                      <div
                        key={p.rzp_payment_id || p.rzp_order_id || idx}
                        className="flex items-center justify-between rounded-xl bg-gray-50/80 p-3 border border-gray-100 hover:bg-gray-100/60 transition text-xs"
                      >
                        <div className="space-y-0.5 min-w-0 pr-2">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className={`inline-block rounded-full px-2 py-0.5 text-[9px] font-extrabold border ${getPaymentOutcomeBadge(p.outcome_type)}`}>
                              {p.outcome_label}
                            </span>
                            <span className="font-mono text-[10px] text-gray-500 truncate">
                              {p.rzp_payment_id || p.rzp_order_id}
                            </span>
                          </div>
                          <div className="text-[10px] text-gray-400">
                            {formatISTDate(p.date)}
                          </div>
                        </div>

                        <div className="text-right shrink-0">
                          <div className="font-black text-gray-900 text-xs">
                            ₹{Number(p.amount || 0).toLocaleString("en-IN")}
                          </div>
                          {p.captured_amount_paise > 0 && p.captured_amount_paise !== p.amount_paise && (
                            <div className="text-[9px] text-gray-400">
                              Cap: ₹{formatRupees(p.captured_amount_paise / 100)}
                            </div>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
                {!paymentPaginationAvailable && !customerPaymentsLoading && !customerPaymentsError && (
                  <p className="text-[11px] text-amber-700">Older payments require the updated WordPress plugin.</p>
                )}
                {customerPayments.length > 0 && customerPaymentsError && (
                  <div role="alert" className="text-center text-[11px] font-semibold text-rose-600">
                    Could not load older payments. <button onClick={() => setCustomerPaymentsRetryKey((k) => k + 1)} className="underline">Retry</button>
                  </div>
                )}
                {nextPaymentCursor && !customerPaymentsError && (
                  <button
                    onClick={() => setPaymentCursor(nextPaymentCursor)}
                    disabled={customerPaymentsLoading}
                    className="mx-auto flex min-h-10 items-center justify-center gap-2 rounded-xl border border-gray-200 bg-white px-5 py-2 text-xs font-bold text-gray-700 disabled:opacity-60"
                  >
                    {customerPaymentsLoading && <span aria-hidden="true" className="h-4 w-4 animate-spin rounded-full border-2 border-gray-300 border-t-orange-500" />}
                    {customerPaymentsLoading ? "Loading payments…" : "Load more payments"}
                  </button>
                )}


              </div>
            </div>

            {/* Modal Footer */}
            <div className="flex items-center justify-end border-t border-gray-100 p-4 bg-gray-50/60">
              <button
                onClick={() => setSelectedCustomer(null)}
                className="rounded-xl border border-gray-200 bg-white px-5 py-2 text-xs font-bold text-gray-700 shadow-xs hover:bg-gray-50 transition"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default Customers;
