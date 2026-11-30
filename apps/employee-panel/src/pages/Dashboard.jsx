import { getFriendlyErrorMessage } from "../utils/errorMessage.js";
import { useState, useEffect, useRef } from "react";
import { Link, useOutletContext } from "react-router-dom";
import {
  Package,
  Truck,
  AlertTriangle,
  AlertCircle,
  RotateCcw,
  CheckCircle2,
  ArrowRight,
  Clock,
  ChevronRight,
  Eye,
  ShoppingBag,
  MapPin,
  Phone,
  Radio,
  Check,
  Send,
  Fan,
} from "lucide-react";
import { getOverview, updateOrderStatus, getPackingAlarms, acknowledgeOrder } from "../services/employeeApi.js";
import { useEmployeeAuth } from "../context/EmployeeAuthContext.jsx";
import { getDashboardCache, setDashboardCache, mergeDegradedOverview } from "../utils/dashboardCache.js";
import { OrdersPipelineCoordinator } from "../utils/ordersPipelineCoordinator.js";
import {
  triggerNewOrderNotification,
  acknowledgeOrderAlarm,
  getUnacknowledgedOrders,
  subscribeToAlarmState,
  requestNotificationPermission,
} from "../utils/orderNotification.js";

function Dashboard() {
  const { user } = useEmployeeAuth();
  const cachedOverviewData = getDashboardCache(user?.id);
  const [data, setData] = useState(() => cachedOverviewData);
  const outletContext = useOutletContext();
  const setPageRefresh = outletContext?.setPageRefresh;
  const [loading, setLoading] = useState(() => !cachedOverviewData);
  const [error, setError] = useState(null);
  const [updatingId, setUpdatingId] = useState(null);
  const [toast, setToast] = useState(null);
  const [alarmDegraded, setAlarmDegraded] = useState(false);
  const [ringingOrders, setRingingOrders] = useState([]);

  const showToast = (message, type = "success") => {
    setToast({ message, type });
    setTimeout(() => {
      setToast(null);
    }, 3500);
  };

  const pollTimerRef = useRef(null);
  const activeRequestRef = useRef(null);
  const alarmCoordinatorRef = useRef(null);
  if (!alarmCoordinatorRef.current) {
    alarmCoordinatorRef.current = new OrdersPipelineCoordinator({
      getPackingAlarms,
      getRingingIds: getUnacknowledgedOrders,
      onAlarmTrigger: triggerNewOrderNotification,
      onAlarmAcknowledge: acknowledgeOrderAlarm,
    });
  }

  // Authenticated Overview Fetcher
  const fetchOverview = async (isBackground = false) => {
    const activeRequest = activeRequestRef.current;
    if (activeRequest && !activeRequest.controller.signal.aborted) {
      return activeRequest.promise;
    }

    const controller = new AbortController();
    const requestPromise = (async () => {
      try {
        if (!isBackground) {
          setLoading(true);
          setError(null);
        }
        const res = await getOverview({ signal: controller.signal });
        if (res && res.success) {
          const payload = res.data || res;
          setData((previous) => {
            const merged = mergeDegradedOverview(previous, payload);
            setDashboardCache(user?.id, merged);
            return merged;
          });
          setError(null);
        } else {
          setError(res?.message || "Failed to load operations dashboard.");
        }
      } catch (err) {
        if (controller.signal.aborted || err.name === "CanceledError" || err.code === "ERR_CANCELED") {
          return;
        }
        setError("Could not refresh the dashboard. Displayed information may be out of date.");
      } finally {
        if (activeRequestRef.current?.controller === controller) {
          activeRequestRef.current = null;
        }
        if (!isBackground && !controller.signal.aborted) {
          setLoading(false);
        }
      }
    })();

    activeRequestRef.current = { controller, promise: requestPromise };
    return requestPromise;
  };

  // Request browser notification permissions on mount
  useEffect(() => {
    requestNotificationPermission();
  }, []);

  useEffect(() => subscribeToAlarmState((state) => setRingingOrders(state.unacknowledgedOrders || [])), []);

  // Keep the same authoritative alarm discovery used on the Orders screen.
  useEffect(() => {
    let disposed = false;
    let timer = null;
    const coordinator = alarmCoordinatorRef.current;
    const check = async () => {
      const result = await coordinator.checkActivePackingAlarms({ isHidden: document.hidden });
      if (disposed || document.hidden || ["skipped", "in_flight", "aborted"].includes(result?.status)) return;
      setAlarmDegraded(result?.status !== "success" || Boolean(result?.discovery_unavailable || result?.partial_discovery_failure));
    };
    const start = () => {
      if (document.hidden || timer) return;
      void check();
      timer = setInterval(check, 8000);
    };
    const stop = () => {
      if (timer) clearInterval(timer);
      timer = null;
      coordinator.alarmAbortController?.abort();
    };
    const onVisibility = () => document.hidden ? stop() : start();
    const onPageShow = (event) => {
      if (event.persisted && !document.hidden) {
        if (timer) void check();
        else start();
      }
    };
    const onOnline = () => {
      if (!document.hidden) {
        if (timer) void check();
        else start();
      }
    };
    start();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("online", onOnline);
    return () => {
      disposed = true;
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("online", onOnline);
    };
  }, []);

  // Initial load + 30s background polling
  useEffect(() => {
    fetchOverview(Boolean(cachedOverviewData));

    const startPolling = () => {
      if (!document.hidden && !pollTimerRef.current) {
        pollTimerRef.current = setInterval(() => {
          fetchOverview(true);
        }, 30000);
      }
    };

    const stopPolling = () => {
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        stopPolling();
        return;
      }
      fetchOverview(true);
      startPolling();
    };

    const handlePageShow = (event) => {
      if (event?.persisted && !document.hidden) {
        fetchOverview(true);
        startPolling();
      }
    };

    startPolling();
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pageshow", handlePageShow);

    return () => {
      stopPolling();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pageshow", handlePageShow);
      activeRequestRef.current?.controller.abort();
      activeRequestRef.current = null;
    };
  }, []);

  const fetchOverviewRef = useRef(fetchOverview);
  fetchOverviewRef.current = fetchOverview;

  // Register Dashboard tab re-tap refresh
  useEffect(() => {
    setPageRefresh?.(() => () => fetchOverviewRef.current?.(false));
    return () => setPageRefresh?.(null);
  }, [setPageRefresh]);

  // 1-Click Operational Status Transition
  const handleQuickStatusUpdate = async (orderId, newStatus) => {
    try {
      setUpdatingId(orderId);
      await updateOrderStatus(orderId, newStatus);
      showToast(`Order #${orderId} marked as ${newStatus}.`);
      acknowledgeOrderAlarm(orderId);
      try {
        const ack = await acknowledgeOrder(orderId);
        if (!ack?.success || ack.shared === false) {
          showToast(`Order #${orderId} updated, but its alert may still ring on other devices.`, "error");
        }
      } catch (_) {
        showToast(`Order #${orderId} updated, but its alert could not be confirmed on other devices.`, "error");
      }
      await fetchOverview(true);
    } catch (err) {
      showToast(
        getFriendlyErrorMessage(err, "Could not confirm the status update. Refresh the order and check its current status before retrying."),
        "error"
      );
    } finally {
      setUpdatingId(null);
    }
  };

  if (loading && !data) {
    return (
      <div className="flex h-96 items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-500/10 border border-emerald-500/20 shadow-xs">
            <Fan size={26} className="text-emerald-500 animate-spin" style={{ animationDuration: "1s" }} />
          </div>
          <p className="text-xs font-bold text-gray-400 uppercase tracking-wider">
            Loading Operations Console...
          </p>
        </div>
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-center text-rose-700">
        <p className="font-bold text-sm">{error}</p>
        <button
          onClick={() => fetchOverview(false)}
          className="mt-3 inline-flex items-center gap-2 rounded-xl bg-rose-600 px-4 py-2 text-xs font-bold text-white hover:bg-rose-500 transition cursor-pointer"
        >
          <RotateCcw size={14} /> Try Again
        </button>
      </div>
    );
  }

  const overviewData = data?.data || data || {};
  const summary = overviewData?.summary || {};
  const ordersNeedingAction = overviewData?.ordersNeedingAction || overviewData?.recentOrders || [];

  const ordersToPackCount = summary.ordersToPack ?? "—";
  const ordersOutForDeliveryCount = summary.ordersOutForDelivery ?? "—";
  const completedTodayCount = summary.completedToday ?? "—";
  const lowStockCount = summary.lowStockCount ?? "—";

  const ordersPackedCount = summary.ordersPacked ?? "—";
  const receivedTodayCount = summary.receivedToday ?? "—";

  return (
    <div className="space-y-5 sm:space-y-6">
      {(error || overviewData.is_degraded) && (
        <div role="status" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm font-semibold text-amber-900">
          {error || (overviewData.has_stale_data ? "Some information is unavailable; previously loaded values may be out of date." : "Some dashboard information is unavailable. Try refreshing shortly.")}
        </div>
      )}
      {alarmDegraded && (
        <div role="status" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm font-semibold text-amber-900">
          Order alerts are temporarily unavailable. Check the Orders page and store connection.
        </div>
      )}
      {ringingOrders.length > 0 && (
        <div role="status" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm font-semibold text-amber-900">
          {ringingOrders.length} order alert{ringingOrders.length === 1 ? "" : "s"} active. {" "}
          <Link to="/orders?date=all" className="font-bold underline">Open Orders to acknowledge</Link>
        </div>
      )}
      {/* Toast Notification */}
      {toast && (
        <div
          className={`fixed top-4 right-4 z-50 flex items-center gap-2 rounded-2xl px-4 py-3 text-xs font-extrabold text-white shadow-xl animate-in slide-in-from-top duration-200 ${
            toast.type === "error"
              ? "bg-rose-600 shadow-rose-600/30"
              : "bg-emerald-600 shadow-emerald-600/30"
          }`}
        >
          {toast.type === "error" ? <AlertCircle size={16} /> : <CheckCircle2 size={16} />}
          <span>{toast.message}</span>
        </div>
      )}

      {/* 4 TOP OPERATIONAL CURRENT-STATE CARDS */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {/* CARD 1: ORDERS TO PACK (Primary Emphasis) */}
        <div className="relative overflow-hidden rounded-2xl border-2 border-amber-300 bg-gradient-to-br from-amber-50/80 via-white to-amber-50/30 p-5 shadow-sm transition hover:shadow-md">
          <div className="flex items-center justify-between">
            <span className="text-xs font-black uppercase tracking-wider text-amber-900">
              Orders to Pack
            </span>
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500 text-white shadow-sm">
              <Package size={20} />
            </div>
          </div>
          <p className="mt-3 text-3xl sm:text-4xl font-black tracking-tight text-gray-900">
            {ordersToPackCount}
          </p>
          <div className="mt-3 flex items-center justify-between pt-2 border-t border-amber-200/60">
            <span className="text-xs font-bold text-amber-700">
              Need fulfillment
            </span>
            <Link
              to="/orders?status=processing&date=all"
              className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-2.5 py-1 text-xs font-extrabold text-white hover:bg-amber-700 transition"
            >
              PACK NOW <ChevronRight size={13} />
            </Link>
          </div>
        </div>

        {/* CARD 2: OUT FOR DELIVERY */}
        <div className="rounded-2xl border border-blue-100 bg-white p-5 shadow-sm transition hover:shadow-md">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-gray-500">
              Out for Delivery
            </span>
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
              <Truck size={20} />
            </div>
          </div>
          <p className="mt-3 text-3xl sm:text-4xl font-black tracking-tight text-gray-900">
            {ordersOutForDeliveryCount}
          </p>
          <div className="mt-3 flex items-center justify-between pt-2 border-t border-gray-100">
            <span className="text-xs font-medium text-blue-600">
              Currently on the road
            </span>
            <Link
              to="/orders?status=out-for-delivery&date=all"
              className="text-xs font-bold text-blue-600 hover:text-blue-700 flex items-center gap-0.5"
            >
              VIEW DISPATCH <ChevronRight size={12} />
            </Link>
          </div>
        </div>

        {/* CARD 3: COMPLETED TODAY */}
        <div className="rounded-2xl border border-emerald-100 bg-white p-5 shadow-sm transition hover:shadow-md">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-gray-500">
              Completed Today
            </span>
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
              <CheckCircle2 size={20} />
            </div>
          </div>
          <p className="mt-3 text-3xl sm:text-4xl font-black tracking-tight text-gray-900">
            {completedTodayCount}
          </p>
          <div className="mt-3 flex items-center justify-between pt-2 border-t border-gray-100">
            <span className="text-xs font-medium text-emerald-600">
              Successfully delivered today
            </span>
            <Link
              to="/orders?status=completed&date=today&date_basis=completed"
              className="text-xs font-bold text-emerald-600 hover:text-emerald-700 flex items-center gap-0.5"
            >
              VIEW TODAY <ChevronRight size={12} />
            </Link>
          </div>
        </div>

        {/* CARD 4: STOCK ACTIONS */}
        <div className="rounded-2xl border border-rose-100 bg-white p-5 shadow-sm transition hover:shadow-md">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-gray-500">
              Stock Actions
            </span>
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-rose-50 text-rose-600">
              <AlertTriangle size={20} />
            </div>
          </div>
          <p className="mt-3 text-3xl sm:text-4xl font-black tracking-tight text-rose-600">
            {lowStockCount}
          </p>
          <div className="mt-3 flex items-center justify-between pt-2 border-t border-gray-100">
            <span className="text-xs font-medium text-rose-600">
              Needs stock update
            </span>
            <Link
              to="/products?stock_status=lowstock"
              className="text-xs font-bold text-rose-600 hover:text-rose-700 flex items-center gap-0.5"
            >
              UPDATE STOCK <ChevronRight size={12} />
            </Link>
          </div>
        </div>
      </div>

      {/* TODAY'S WORK SUMMARY BAR */}
      <div className="rounded-2xl bg-white p-4 border border-gray-200 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-4 text-xs">
          <div className="flex items-center gap-2 font-black uppercase tracking-wider text-gray-500">
            <Clock size={14} className="text-[#7C3AED]" /> Today's Workload:
          </div>

          <div className="flex flex-wrap items-center gap-3 sm:gap-6 font-semibold text-gray-700">
            <div>
              <span className="text-gray-400">Received Today: </span>
              <span className="font-bold text-gray-900">{receivedTodayCount}</span>
            </div>
            <div className="hidden sm:block text-gray-300">|</div>
            <div>
              <span className="text-amber-600">To Pack: </span>
              <span className="font-bold text-amber-700">{ordersToPackCount}</span>
            </div>
            <div className="hidden sm:block text-gray-300">|</div>
            <div>
              <span className="text-purple-600">Packed: </span>
              <span className="font-bold text-purple-700">{ordersPackedCount}</span>
            </div>
            <div className="hidden sm:block text-gray-300">|</div>
            <div>
              <span className="text-blue-600">Out for Delivery: </span>
              <span className="font-bold text-blue-700">{ordersOutForDeliveryCount}</span>
            </div>
            <div className="hidden sm:block text-gray-300">|</div>
            <div>
              <span className="text-emerald-600">Delivered Today: </span>
              <span className="font-bold text-emerald-700">{completedTodayCount}</span>
            </div>
          </div>
        </div>
      </div>

      {/* MAIN TASK FORCE WORKSPACE: Orders Needing Action */}
      <div className="rounded-2xl border border-gray-200 bg-white p-5 sm:p-6 shadow-sm flex flex-col">
          <div className="flex items-center justify-between border-b border-gray-100 pb-4 mb-4">
            <div>
              <h2 className="text-base sm:text-lg font-black tracking-tight text-gray-900 flex items-center gap-2">
                Orders Needing Action
                <span className="rounded-full bg-[#7C3AED]/10 px-2.5 py-0.5 text-xs font-bold text-[#7C3AED]">
                  {overviewData.unavailable_sections?.includes("action_orders") ? "Unavailable" : `${ordersNeedingAction.length} shown`}
                </span>
              </h2>
              <p className="text-xs text-gray-500 mt-0.5">
                Preview of recent orders; open All Orders to see the full queue.
              </p>
            </div>

            <Link
              to="/orders?date=all"
              className="inline-flex items-center gap-1 text-xs font-bold text-[#7C3AED] hover:text-purple-700"
            >
              All Orders <ArrowRight size={13} />
            </Link>
          </div>

          {ordersNeedingAction.length === 0 ? (
            <div className="py-16 text-center my-auto">
              <div className={`mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl ${overviewData.unavailable_sections?.includes("action_orders") ? "bg-amber-50 text-amber-600" : "bg-emerald-50 text-emerald-600"}`}>
                {overviewData.unavailable_sections?.includes("action_orders") ? <AlertTriangle size={28} /> : <CheckCircle2 size={28} />}
              </div>
              <h3 className="text-sm font-bold text-gray-900">{overviewData.unavailable_sections?.includes("action_orders") ? "Orders temporarily unavailable" : "You're all caught up!"}</h3>
              <p className="text-xs text-gray-400 mt-1 max-w-sm mx-auto">
                {overviewData.unavailable_sections?.includes("action_orders") ? "Orders are temporarily unavailable. Please try again." : "No orders waiting for fulfillment or packing right now. New incoming customer orders will appear here automatically."}
              </p>
              {overviewData.unavailable_sections?.includes("action_orders") && <button type="button" onClick={() => fetchOverview(false)} className="mt-3 text-xs font-bold text-amber-700 underline">Try again</button>}
            </div>
          ) : (
            <div className="divide-y divide-gray-100 space-y-2 overflow-y-auto max-h-[600px] pr-1">
              {ordersNeedingAction.map((order) => {
                const status = order.status;
                const isUnpaid = Boolean(order.is_unpaid);
                const isProcessing = (status === "processing" || status === "pending" || status === "on-hold") && !isUnpaid;
                const isPacked = status === "packed" && !isUnpaid;
                const isOutForDelivery = (status === "out-for-delivery" || status === "dispatched") && !isUnpaid;
                const isUpdating = updatingId === order.id || Boolean(error) || Boolean(overviewData.unavailable_sections?.includes("action_orders"));
                const needsDeliveryReview = Boolean(order.delivery_review_required);

                return (
                  <div
                    key={order.id}
                    className="flex flex-col sm:flex-row sm:items-center justify-between py-4 gap-4 rounded-xl px-3 transition hover:bg-gray-50/80"
                  >
                    {/* Order Details */}
                    <div className="flex items-start gap-3.5 min-w-0">
                      <div className="flex h-9 min-w-[44px] px-2 shrink-0 items-center justify-center rounded-lg bg-slate-100 font-extrabold text-xs text-slate-800 border border-slate-200 tracking-tight">
                        #{order.order_number || order.id}
                      </div>

                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <p className="text-sm font-bold text-gray-900 truncate">
                            {order.customer_name || "Customer"}
                          </p>
                          <span
                            className={`rounded-full px-2.5 py-0.5 text-[11px] font-extrabold capitalize ${
                              isUnpaid
                                ? "bg-amber-100 text-amber-900 border border-amber-300"
                                : status === "completed"
                                ? "bg-emerald-100 text-emerald-800"
                                : status === "processing" || status === "pending"
                                ? "bg-amber-100 text-amber-800"
                                : status === "packed"
                                ? "bg-purple-100 text-purple-800"
                                : status === "out-for-delivery" || status === "dispatched"
                                ? "bg-blue-100 text-blue-800"
                                : "bg-gray-100 text-gray-700"
                            }`}
                          >
                            {isUnpaid
                              ? "Awaiting Payment"
                              : status === "processing"
                              ? "To Pack"
                              : status === "packed"
                              ? "Packed"
                              : status === "out-for-delivery" || status === "dispatched"
                              ? "Out For Delivery"
                              : status}
                          </span>
                        </div>

                        <p className="text-xs font-medium text-gray-700 mt-1">
                          {order.items_count || 1} item(s) · <span className="font-bold text-gray-900">₹{order.total || 0}</span>
                          {order.phone ? ` · ${order.phone}` : ""}
                        </p>

                        {order.delivery_address && (
                          <p className="text-xs font-medium text-gray-700 mt-0.5 truncate flex items-center gap-1">
                            <MapPin size={12} className="shrink-0 text-gray-600" />
                            {order.delivery_address}
                          </p>
                        )}
                      </div>
                    </div>

                    {/* PROMINENT OPERATIONAL 1-CLICK ACTION BUTTONS (42-46px height) */}
                    <div className="flex items-center gap-2 self-stretch sm:self-center shrink-0">
                      {isUnpaid && (
                        <span className="inline-flex items-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-bold text-amber-800 shadow-2xs">
                          <AlertCircle size={14} className="text-amber-600 shrink-0" />
                          <span>Awaiting Payment</span>
                        </span>
                      )}

                      {isProcessing && (
                        <button
                          onClick={() => handleQuickStatusUpdate(order.id, "packed")}
                          disabled={isUpdating}
                          className="flex-1 sm:flex-none flex items-center justify-center gap-2 h-11 px-5 rounded-xl bg-purple-600 text-white font-extrabold text-xs shadow-sm hover:bg-purple-500 active:scale-95 transition cursor-pointer disabled:opacity-50"
                        >
                          <Package size={16} />
                          PACK NOW →
                        </button>
                      )}

                      {needsDeliveryReview && (isPacked || isOutForDelivery) && (
                        <Link to={`/orders?status=${isPacked ? "packed" : "out-for-delivery"}&date=all&search=${encodeURIComponent(order.id)}`} className="flex-1 sm:flex-none flex items-center justify-center h-11 px-5 rounded-xl bg-amber-100 text-amber-900 font-extrabold text-xs">
                          REVIEW DELIVERY
                        </Link>
                      )}

                      {isPacked && !needsDeliveryReview && (
                        <button
                          onClick={() => handleQuickStatusUpdate(order.id, "out-for-delivery")}
                          disabled={isUpdating}
                          className="flex-1 sm:flex-none flex items-center justify-center gap-2 h-11 px-5 rounded-xl bg-blue-600 text-white font-extrabold text-xs shadow-sm hover:bg-blue-500 active:scale-95 transition cursor-pointer disabled:opacity-50"
                        >
                          <Truck size={16} />
                          DISPATCH →
                        </button>
                      )}

                      {isOutForDelivery && !needsDeliveryReview && (
                        <button
                          onClick={() => handleQuickStatusUpdate(order.id, "completed")}
                          disabled={isUpdating}
                          className="flex-1 sm:flex-none flex items-center justify-center gap-2 h-11 px-5 rounded-xl bg-emerald-600 text-white font-extrabold text-xs shadow-sm hover:bg-emerald-500 active:scale-95 transition cursor-pointer disabled:opacity-50"
                        >
                          <CheckCircle2 size={16} />
                          MARK DELIVERED
                        </button>
                      )}

                      {status === "completed" && (
                        <span className="inline-flex items-center gap-1 text-xs font-bold text-emerald-600 px-3 py-2">
                          <Check size={14} /> Completed
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
    </div>
  );
}

export default Dashboard;
