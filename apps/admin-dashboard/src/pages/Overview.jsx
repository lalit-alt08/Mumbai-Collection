import LoadingSpinner from "../components/LoadingSpinner.jsx";
import PaymentExceptions from "../components/PaymentExceptions.jsx";
import { useEffect, useRef, useState } from "react";
import { Link, useOutletContext } from "react-router-dom";
import {
  TrendingUp,
  Package,
  ShoppingBag,
  AlertTriangle,
  ArrowUpRight,
  Clock,
  CheckCircle2,
  Truck,
  RotateCcw,
  Boxes,
  Users,
  Calendar,
  ChevronDown,
} from "lucide-react";
import { getOverview, reconcilePayment } from "../services/adminApi";
import { useVisibleRevalidation } from "../hooks/useVisibleRevalidation.js";
import { formatOrderDateTimeIST, getStatusBadgeClass } from "../utils/recentOrdersFormatter.js";
import { resolveMediaUrl } from "../utils/imageUtils.js";

function InventoryAlertItem({ product }) {
  const [imgFailed, setImgFailed] = useState(false);
  useEffect(() => setImgFailed(false), [product.image]);
  const resolvedUrl = !imgFailed && product.image ? resolveMediaUrl(product.image) : null;

  return (
    <Link
      to={`/products?product_id=${encodeURIComponent(product.id)}`}
      className="group flex items-center justify-between rounded-xl bg-gray-50 p-3 border border-gray-100 hover:bg-gray-100/80 hover:border-gray-200 transition"
      title={`View ${product.name} in Products`}
    >
      <div className="flex items-center gap-3 min-w-0 flex-1 mr-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-white border border-gray-200 shadow-2xs">
          {resolvedUrl ? (
            <img
              src={resolvedUrl}
              alt={product.name}
              className="h-full w-full object-contain"
              loading="lazy"
              onError={() => setImgFailed(true)}
            />
          ) : (
            <Boxes size={18} className="text-gray-400 group-hover:text-gray-600 transition" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <h4 className="truncate text-xs font-bold text-gray-900 group-hover:text-[#FF8A00] transition">
            {product.name}
          </h4>
          <span className="text-[10px] text-gray-500 font-medium">₹{product.price}</span>
        </div>
      </div>

      <span className="shrink-0 rounded-full bg-rose-50 px-2.5 py-1 text-[10px] font-bold text-rose-700 border border-rose-200">
        {product.stock_quantity !== null && product.stock_quantity !== undefined && product.stock_quantity > 0
          ? `${product.stock_quantity} left`
          : "Out of stock"}
      </span>
    </Link>
  );
}

function Overview() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reconcilingId, setReconcilingId] = useState(null);
  const [reconcileFeedback, setReconcileFeedback] = useState(null);
  const [isOrdersOpen, setIsOrdersOpen] = useState(true);
  const snapshotTime = Date.parse(data?.generatedAt);
  const { setDashboardRefresh } = useOutletContext();

  const dashboardRequestRef = useRef(null);
  const fetchDashboardData = async (isRefresh = false) => {
    dashboardRequestRef.current?.abort();
    const controller = new AbortController();
    dashboardRequestRef.current = controller;
    try {
      setLoading(true);
      setError("");
      const res = await getOverview(isRefresh ? { refresh: "true" } : {}, { signal: controller.signal });
      if (!controller.signal.aborted && res.success) {
        setData(res.data);
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      setError("Failed to load dashboard metrics. Check backend connection.");
    } finally {
      if (dashboardRequestRef.current === controller) {
        dashboardRequestRef.current = null;
      }
      if (!controller.signal.aborted) setLoading(false);
    }
  };

  const fetchDashboardDataRef = useRef(fetchDashboardData);
  fetchDashboardDataRef.current = fetchDashboardData;

  useEffect(() => {
    setDashboardRefresh(() => () => fetchDashboardDataRef.current(true));
    return () => setDashboardRefresh(null);
  }, [setDashboardRefresh]);

  // Automatic revalidation can reuse the overview cache. Manual refresh still bypasses it.
  useVisibleRevalidation(() => fetchDashboardDataRef.current(), () => Boolean(dashboardRequestRef.current));

  const handleReconcile = async (orderId) => {
    try {
      setReconcilingId(orderId);
      setReconcileFeedback(null);
      const res = await reconcilePayment(orderId);

      const isUpdated = res?.action === "updated_to_processing";
      const message = res?.message || (isUpdated ? "Payment matched! Order updated to processing." : "Reconciliation complete.");

      setReconcileFeedback({
        id: orderId,
        type: isUpdated ? "success" : "info",
        message: `Order #${orderId}: ${message}`,
      });

      if (isUpdated) {
        await fetchDashboardData(true);
      }
    } catch (err) {
      setReconcileFeedback({
        id: orderId,
        type: "error",
        message: `Order #${orderId}: ${err?.response?.data?.message || err.message || "Failed to reconcile payment."}`,
      });
    } finally {
      setReconcilingId(null);
    }
  };

  useEffect(() => {
    fetchDashboardData(false);
    return () => dashboardRequestRef.current?.abort();
  }, []);

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="h-8 w-48 animate-pulse rounded-lg bg-gray-200" />
        <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
          {[1, 2, 3].map((n) => (
            <div key={n} className="h-32 animate-pulse rounded-2xl bg-white p-6 shadow-sm" />
          ))}
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="rounded-2xl border border-red-200 bg-red-50 p-8 text-center">
        <p className="text-sm font-semibold text-red-600">{error || "Could not load data"}</p>
        <button
          onClick={() => fetchDashboardData(true)}
          className="mt-4 rounded-full bg-red-600 px-6 py-2 text-xs font-bold text-white hover:bg-red-700"
        >
          Retry Connection
        </button>
      </div>
    );
  }

  const { summary, salesTrend, lowStockProducts, recentOrders, inventoryAvailable = true } = data;

  // Max sales for chart scaling
  const maxRevenue = Math.max(...salesTrend.map((d) => d.revenue), 1);

  return (
    <div className="space-y-5 sm:space-y-6">
      {/* 3 Executive Metric Cards */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3 sm:gap-4">
        {/* Today's Sales */}
        <div className="flex items-center justify-between gap-4 rounded-2xl border border-gray-100 bg-white p-4 shadow-xs sm:p-5">
          <div className="min-w-0">
            <span className="text-[10px] font-bold uppercase tracking-wider text-gray-500 sm:text-xs">
              Today&apos;s Revenue
            </span>
            <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="text-2xl font-bold tracking-tight text-gray-900 sm:text-3xl">
                ₹{summary.todaySales.toLocaleString("en-IN")}
              </span>
              <span className="text-[11px] font-medium text-gray-500 sm:text-xs">
                Avg order ₹{summary.avgOrderValue.toLocaleString("en-IN")}
              </span>
            </div>
          </div>
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-orange-50 text-orange-600 sm:h-10 sm:w-10">
            <TrendingUp size={18} />
          </div>
        </div>

        {/* Monthly Sales */}
        <div className="flex items-center justify-between gap-4 rounded-2xl border border-gray-100 bg-white p-4 shadow-xs sm:p-5">
          <div className="min-w-0">
            <span className="text-[10px] font-bold uppercase tracking-wider text-gray-500 sm:text-xs">
              Monthly Sales
            </span>
            <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="text-2xl font-bold tracking-tight text-gray-900 sm:text-3xl">
                ₹{(summary.monthSales ?? 0).toLocaleString("en-IN")}
              </span>
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-600 sm:text-xs">
                <TrendingUp size={12} />
                {summary.monthOrdersCount ?? 0} orders
              </span>
            </div>
          </div>
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-600 sm:h-10 sm:w-10">
            <Calendar size={18} />
          </div>
        </div>

        {/* Low Stock Alerts */}
        <div className="flex items-center justify-between gap-4 rounded-2xl border border-gray-100 bg-white p-4 shadow-xs sm:col-span-2 sm:p-5 xl:col-span-1">
          <div className="min-w-0">
            <span className="text-[10px] font-bold uppercase tracking-wider text-gray-500 sm:text-xs">
              Low Stock Warnings
            </span>
            <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="text-2xl font-bold tracking-tight text-gray-900 sm:text-3xl">
                {summary.lowStockCount == null ? "Unavailable" : summary.lowStockCount}
              </span>
              <span className="text-[11px] font-medium text-gray-500 sm:text-xs">
                {summary.lowStockCount == null ? "count unavailable" : "critical products"}
              </span>
            </div>
            <Link
              to="/products?stock=lowstock"
              className="mt-0.5 inline-flex text-[11px] font-semibold text-amber-700 hover:text-amber-800 sm:text-xs"
            >
              Review inventory <span aria-hidden="true" className="ml-1">→</span>
            </Link>
          </div>
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-600 sm:h-10 sm:w-10">
            <AlertTriangle size={18} />
          </div>
        </div>
      </div>

      {/* Sales Trend Chart & Low Stock Widget */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3 sm:gap-5">
        {/* Weekly Revenue Bar Chart */}
        <div className={`rounded-2xl border border-gray-100 bg-white p-4 shadow-xs sm:p-5 ${lowStockProducts.length === 0 ? "lg:col-span-3" : "lg:col-span-2"}`}>
          <div className="mb-5 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-sm font-bold text-gray-900 sm:text-base">Weekly Revenue</h2>
              <p className="mt-0.5 text-xs text-gray-500">Last 7 days</p>
            </div>
            <span className="inline-flex w-fit items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-[10px] font-semibold text-emerald-700">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              Synced
            </span>
          </div>

          <div className="flex h-36 items-end gap-2 pt-3 sm:h-44 sm:gap-5">
            {salesTrend.map((day) => {
              const heightPercent = (day.revenue / maxRevenue) * 100;
              return (
                <div key={day.date} className="flex flex-1 flex-col items-center gap-2 group h-full justify-end">
                  <div className="opacity-0 group-hover:opacity-100 transition text-[11px] font-bold text-gray-700">
                    ₹{day.revenue}
                  </div>
                  <div
                    style={{ height: `${heightPercent}%` }}
                    className="w-full rounded-xl bg-gradient-to-t from-[#FF8A00] to-[#FFA726] transition-all duration-500 group-hover:shadow-[0_4px_16px_rgba(255,138,0,0.4)] group-hover:scale-105"
                  />
                  <span className="text-[11px] font-bold text-gray-500">{day.label}</span>
                </div>
              );
            })}
          </div>
        </div>

        {/* Low Stock Quick Glance — shown only when action is needed */}
        {(lowStockProducts.length > 0 || !inventoryAvailable) && (
          <div className="rounded-2xl border border-gray-100 bg-white p-4 shadow-xs sm:p-5">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-sm font-bold text-gray-900 sm:text-base">Inventory Alerts</h2>
              <Link to="/products?stock=lowstock" className="text-[11px] font-semibold text-amber-700 hover:underline sm:text-xs">
                View All
              </Link>
            </div>
            <div className="space-y-3">
              {!inventoryAvailable && (
                <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800" role="status">
                  Inventory alerts could not be refreshed. Try refreshing the dashboard.
                </p>
              )}
              {lowStockProducts.map((p) => (
                <InventoryAlertItem key={p.id} product={p} />
              ))}
            </div>
          </div>
        )}
      </div>

      <PaymentExceptions />

      {/* Recent Orders Live Stream with Instant Status Changer */}
      <div className="rounded-2xl bg-white p-4 sm:p-6 shadow-sm border border-gray-100">
        <div className="flex items-center justify-between">
          <div
            onClick={() => setIsOrdersOpen((prev) => !prev)}
            className="flex items-center gap-2 cursor-pointer select-none group"
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                setIsOrdersOpen((prev) => !prev);
              }
            }}
            aria-expanded={isOrdersOpen}
          >
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-bold text-gray-900 group-hover:text-gray-700 transition">
                  Recent Customer Orders
                </h2>
                {recentOrders?.length > 0 && (
                  <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[10px] font-bold text-gray-600">
                    {recentOrders.length}
                  </span>
                )}
              </div>
              <p className="text-xs font-medium text-gray-500">
                Live order overview across the store
                {Number.isFinite(snapshotTime) && (
                  <span className="ml-2 text-[10px] text-gray-400">
                    • Updated {new Date(snapshotTime).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" })}
                  </span>
                )}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className="hidden sm:inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-[11px] font-bold text-emerald-700">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
              Live
            </span>
            <button
              type="button"
              onClick={() => setIsOrdersOpen((prev) => !prev)}
              aria-label={isOrdersOpen ? "Collapse orders list" : "Expand orders list"}
              className="flex h-8 w-8 items-center justify-center rounded-xl border border-gray-200 bg-white text-gray-500 shadow-xs transition hover:bg-gray-50 hover:text-gray-900 active:scale-95 cursor-pointer"
            >
              <ChevronDown
                size={16}
                className={`transition-transform duration-200 ${isOrdersOpen ? "rotate-180" : "rotate-0"}`}
              />
            </button>
          </div>
        </div>

        {isOrdersOpen && (
          <div className="mt-4 sm:mt-6">
        {/* Reconcile Feedback Banner */}
        {reconcileFeedback && (
          <div
            className={`mb-4 flex items-center justify-between gap-2 rounded-xl p-3 text-xs font-medium border ${
              reconcileFeedback.type === "success"
                ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                : reconcileFeedback.type === "error"
                ? "bg-rose-50 text-rose-800 border-rose-200"
                : "bg-blue-50 text-blue-800 border-blue-200"
            }`}
          >
            <div className="flex items-center gap-2">
              {reconcileFeedback.type === "success" ? (
                <CheckCircle2 size={15} className="shrink-0 text-emerald-600" />
              ) : (
                <AlertTriangle size={15} className="shrink-0 text-amber-600" />
              )}
              <span>{reconcileFeedback.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setReconcileFeedback(null)}
              className="text-gray-400 hover:text-gray-700 text-sm font-bold cursor-pointer"
            >
              &times;
            </button>
          </div>
        )}

        {/* Mobile View: Compact order cards */}
        <div className="space-y-2.5 md:hidden">
          {data?.recentOrdersAvailable === false ? (
            <div className="py-10 text-center text-xs font-medium text-amber-600 bg-amber-50/50 rounded-xl border border-dashed border-amber-200">
              Recent orders temporarily unavailable. Check backend connection.
            </div>
          ) : !recentOrders || recentOrders.length === 0 ? (
            <div className="py-10 text-center text-xs font-medium text-gray-500 bg-gray-50/50 rounded-xl border border-dashed border-gray-200">
              No orders received yet.
            </div>
          ) : (
            recentOrders.map((o) => (
              <div
                key={o.id}
                className="rounded-xl border border-gray-200 bg-white p-3 sm:p-3.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-baseline gap-2">
                    <span className="shrink-0 text-sm font-bold text-gray-900">#{o.order_number}</span>
                    <span className="truncate text-[10px] text-gray-500 sm:text-[11px]">
                      {formatOrderDateTimeIST(o.date)}
                    </span>
                  </div>
                  <span
                    className={`shrink-0 inline-flex items-center rounded-full px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide ${getStatusBadgeClass(
                      o.status
                    )}`}
                  >
                    {o.status}
                  </span>
                </div>

                <div className="mt-2 flex items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-semibold text-gray-900">
                      {o.customer_name}
                    </div>
                    {(o.customer_phone || o.customer_email) && (
                      <div className="mt-0.5 truncate text-[10px] text-gray-500">
                        {o.customer_phone ? (
                          <a
                            href={`tel:${o.customer_phone}`}
                            className="font-medium text-gray-500 hover:text-gray-800"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {o.customer_phone}
                          </a>
                        ) : (
                          <span className="truncate">{o.customer_email}</span>
                        )}
                      </div>
                    )}
                  </div>
                  <span className="shrink-0 text-sm font-bold tracking-tight text-gray-900">
                    ₹{o.total}
                  </span>
                </div>

                <div className="mt-2 flex items-center justify-between gap-2 border-t border-gray-100 pt-2">
                  <div className="flex min-w-0 items-center gap-3 text-[10px] text-gray-500 sm:text-[11px]">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
                      <span className="truncate">{o.payment_method || "Cash on delivery"}</span>
                    </span>
                    <span className="shrink-0 inline-flex items-center gap-1">
                      <ShoppingBag size={11} />
                      {o.items_count} item{o.items_count !== 1 ? "s" : ""}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleReconcile(o.id)}
                    disabled={reconcilingId === o.id}
                    title="Reconcile Payment with Gateway"
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-gray-200 px-2 py-1 text-[10px] font-semibold text-gray-600 transition hover:bg-gray-50 hover:text-gray-900 active:scale-95 disabled:opacity-50 cursor-pointer"
                  >
                    {reconcilingId === o.id ? (
                      <LoadingSpinner size={11} />
                    ) : (
                      <RotateCcw size={11} className="text-gray-400" />
                    )}
                    Reconcile
                  </button>
                </div>
              </div>
            ))
          )}
        </div>

        {/* Desktop View: Preserved Table Layout (hidden md:block) */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-gray-100 bg-gray-50/50 text-[11px] font-extrabold uppercase tracking-wider text-gray-400">
              <tr>
                <th className="py-3 px-4">Order #</th>
                <th className="py-3 px-4">Customer</th>
                <th className="py-3 px-4">Items</th>
                <th className="py-3 px-4">Order Total</th>
                <th className="py-3 px-4 text-center">Status</th>
                <th className="py-3 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 font-medium">
              {data?.recentOrdersAvailable === false ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-xs font-medium text-amber-600 bg-amber-50/30">
                    Recent orders temporarily unavailable. Check backend connection.
                  </td>
                </tr>
              ) : !recentOrders || recentOrders.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-xs font-medium text-gray-500">
                    No orders received yet.
                  </td>
                </tr>
              ) : (
                recentOrders.map((o) => (
                  <tr key={o.id} className="hover:bg-gray-50/60 transition">
                    <td className="py-4 px-4 font-bold text-gray-900">
                      #{o.order_number}
                      <div className="text-[10px] text-gray-400 font-normal">
                        {formatOrderDateTimeIST(o.date)}
                      </div>
                    </td>
                    <td className="py-4 px-4">
                      <div className="font-bold text-gray-900">{o.customer_name}</div>
                      <div className="text-[10px] text-gray-400">{o.customer_phone || o.customer_email}</div>
                    </td>
                    <td className="py-4 px-4 font-semibold text-gray-700">
                      {o.items_count} item{o.items_count !== 1 ? "s" : ""}
                    </td>
                    <td className="py-4 px-4 font-black text-gray-900">
                      ₹{o.total}
                      <div className="text-[10px] text-gray-400 font-normal">{o.payment_method}</div>
                    </td>
                    <td className="py-4 px-4 text-center">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-[10px] font-extrabold ${getStatusBadgeClass(
                          o.status
                        )}`}
                      >
                        {o.status}
                      </span>
                    </td>
                    <td className="py-4 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => handleReconcile(o.id)}
                        disabled={reconcilingId === o.id}
                        title="Reconcile payment with Razorpay gateway"
                        className="inline-flex items-center gap-1 rounded-lg border border-gray-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-gray-700 shadow-2xs hover:bg-gray-50 hover:text-gray-900 active:scale-95 disabled:opacity-50 cursor-pointer"
                      >
                        {reconcilingId === o.id ? (
                          <LoadingSpinner size={12} />
                        ) : (
                          <RotateCcw size={12} className="text-gray-400" />
                        )}
                        <span>Reconcile</span>
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default Overview;
