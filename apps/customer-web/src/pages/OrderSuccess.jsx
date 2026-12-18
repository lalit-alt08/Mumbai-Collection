import LoadingSpinner from "../components/LoadingSpinner.jsx";
import { useState, useEffect, useRef } from "react";
import { useAuth } from "../context/AuthContext";
import { useCart } from "../context/CartContext";
import { useParams, Link, useLocation, useSearchParams } from "react-router-dom";
import {
  Package,
  CreditCard,
  Calendar,
  Home,
  MapPin,
  ArrowRight,
  AlertCircle,
  Moon,
} from "lucide-react";
import { getOrderById } from "../services/orderService.js";
import { getScheduledFulfillmentLabel, isPaymentAwaitingDeliveryReview, isScheduledFulfillmentOrder } from "../utils/scheduledDelivery.js";
import { triggerHaptic } from "../utils/haptics.js";
import { playOrderSuccessSound } from "../utils/successSound.js";
import { verifyPayment, checkPaymentStatus } from "../services/paymentService.js";
import { describePaymentStatus } from "../utils/paymentStatus.js";
import {
  getPendingPayment,
  clearPendingPayment,
  clearCheckoutIdempotencyKey,
  hasMatchingDirectCheckoutCelebration,
  matchesServerConfirmedCheckoutCelebration,
  consumePendingCheckoutCelebration,
} from "../utils/checkoutIdempotency.js";

function clearMatchingPendingPayment(userId, razorpayOrderId) {
  if (!userId || !razorpayOrderId || getPendingPayment(userId)?.razorpay_order_id !== razorpayOrderId) return false;
  clearPendingPayment(userId);
  clearCheckoutIdempotencyKey(userId);
  return true;
}

function OrderSuccess() {
  const { user } = useAuth();
  const { refreshCart } = useCart();
  const refreshCartRef = useRef(refreshCart);
  refreshCartRef.current = refreshCart;
  const { id } = useParams();
  const [searchParams] = useSearchParams();
  const location = useLocation();

  const queryOrderId = searchParams.get("order") || searchParams.get("order_id") || searchParams.get("id");
  const rzpOrderId = searchParams.get("razorpay_order_id");
  const rzpPaymentId = searchParams.get("razorpay_payment_id");
  const rzpSignature = searchParams.get("razorpay_signature");

  const [activeOrderId, setActiveOrderId] = useState(id || queryOrderId || null);
  const [isResolvingRzp, setIsResolvingRzp] = useState(Boolean(!id && !queryOrderId && rzpOrderId));

  const [hasDirectCheckoutState] = useState(() =>
    Boolean(
      user?.id &&
      String(location.state?.confirmedUserId) === String(user.id) &&
      hasMatchingDirectCheckoutCelebration({
        userId: user.id,
        orderId: id || queryOrderId,
        token: location.state?.confirmationToken,
      })
    )
  );
  const [resolvedNewlyPaid, setResolvedNewlyPaid] = useState(false);
  const [paymentResolution, setPaymentResolution] = useState(null);
  const [paymentMethodTitle, setPaymentMethodTitle] = useState(
    location.state?.paymentMethod || "Online Payment"
  );
  const [orderStatus, setOrderStatus] = useState(
    location.state?.status || "Processing"
  );
  const [order, setOrder] = useState(null);
  const outcomeHeading = {
    pending: "Checking your order",
    "on-hold": "Checking your order",
    "checkout-draft": "Checking your order",
    failed: "Payment not completed",
    cancelled: "Order cancelled",
    refunded: "Refund processed",
  }[order?.status];
  const [fetchError, setFetchError] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [networkError, setNetworkError] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const [detailsFailed, setDetailsFailed] = useState(false);
  const chimePlayedRef = useRef(false);

  // Apply noindex, nofollow to keep order confirmation private from search engines
  useEffect(() => {
    let metaTag = document.querySelector('meta[name="robots"]');
    let created = false;
    if (!metaTag) {
      metaTag = document.createElement("meta");
      metaTag.name = "robots";
      document.head.appendChild(metaTag);
      created = true;
    }
    const previousContent = metaTag.content;
    metaTag.content = "noindex, nofollow";

    return () => {
      if (created && metaTag.parentNode) {
        metaTag.parentNode.removeChild(metaTag);
      } else if (metaTag) {
        metaTag.content = previousContent || "index, follow";
      }
    };
  }, []);

  // Handle cross-browser / UPI external redirect return with Razorpay query parameters
  useEffect(() => {
    if (activeOrderId) return;

    let cancelled = false;

    const resolvePayment = async () => {
      const paymentOrderId = rzpOrderId || getPendingPayment(user?.id)?.razorpay_order_id;
      if (!paymentOrderId) {
        setIsResolvingRzp(false);
        setFetchError(true);
        setErrorMessage("No order number provided.");
        return;
      }

      setIsResolvingRzp(true);
      setFetchError(false);
      setPaymentResolution(null);
      let result;
      if (rzpOrderId && rzpPaymentId && rzpSignature && retryCount === 0) {
        try {
          result = await verifyPayment({
            razorpay_order_id: paymentOrderId,
            razorpay_payment_id: rzpPaymentId,
            razorpay_signature: rzpSignature,
          });
        } catch (error) {
          result = error.response?.data;
        }
      }

      if (cancelled) return;
      const verification = describePaymentStatus(result);
      if (!["confirmed", "review", "refunded", "refund_pending", "ended"].includes(verification.state)) {
        try {
          result = await checkPaymentStatus(paymentOrderId);
        } catch (error) {
          result = error.response?.data;
        }
      }
      if (cancelled) return;

      const outcome = describePaymentStatus(result);
      if (outcome.state === "confirmed" && result.success === true && result.paid !== false &&
          !["pending", "on-hold", "failed", "refunded", "cancelled"].includes(result.orderStatus)) {
        const cleared = clearMatchingPendingPayment(user?.id, paymentOrderId);
        void refreshCartRef.current().catch(() => {});
        setResolvedNewlyPaid(cleared);
        setActiveOrderId(String(result.order_id));
        setPaymentMethodTitle("Online Payment");
      } else {
        setPaymentResolution(outcome.state === "confirmed" ? describePaymentStatus() : outcome);
      }
      setIsResolvingRzp(false);
    };

    resolvePayment();
    return () => {
      cancelled = true;
    };
  }, [activeOrderId, rzpOrderId, rzpPaymentId, rzpSignature, user?.id, retryCount]);

  // Fetch Order Details with automatic 3-attempt polling backoff
  useEffect(() => {
    if (!activeOrderId) return;

    let isMounted = true;
    let pollTimeout = null;
    setNetworkError(false);
    setFetchError(false);
    setDetailsFailed(false);

    const loadOrder = async (attempt = 1) => {
      try {
        const data = await getOrderById(activeOrderId);
        if (!isMounted) return;

        if (!data?.order) throw new Error("Order details unavailable");
        setOrder(data.order);

        if (data.order.online_payment_confirmed === true) {
          if (matchesServerConfirmedCheckoutCelebration({ userId: user?.id, order: data.order })) {
            setResolvedNewlyPaid(true);
          }
          if (clearMatchingPendingPayment(user?.id, data.order.razorpay_order_id)) {
            void refreshCartRef.current().catch(() => {});
          }
        }

        if (data?.order?.payment_method_title) {
          setPaymentMethodTitle(data.order.payment_method_title);
        }
        if (data?.order?.display_status || data?.order?.status) {
          setOrderStatus(data.order.display_status || data.order.status);
        }
      } catch (err) {
        if (!isMounted) return;

        if (hasDirectCheckoutState) {
          setDetailsFailed(true);
          return;
        }

        const status = err?.response?.status;
        const isTerminalError = status === 404 || status === 403 || status === 401;

        if (attempt < 3 && status !== 401 && status !== 403) {
          pollTimeout = setTimeout(() => {
            if (isMounted) loadOrder(attempt + 1);
          }, 2500);
          return;
        }

        if (isTerminalError) {
          setFetchError(true);
          setNetworkError(false);
          setErrorMessage(
            err?.response?.data?.message ||
              `We couldn't locate Order #${activeOrderId}, or you do not have permission to view it.`
          );
        } else {
          setNetworkError(true);
          setFetchError(false);
        }
      }
    };

    loadOrder(1);

    return () => {
      isMounted = false;
      if (pollTimeout) clearTimeout(pollTimeout);
    };
  }, [activeOrderId, hasDirectCheckoutState, retryCount, user?.id]);

  // Play Paytm-style payment confirmation chime + tactile haptic once for newly confirmed orders
  const shouldCelebrate = Boolean(
    activeOrderId &&
    !isResolvingRzp &&
    !fetchError &&
    !networkError &&
    !outcomeHeading &&
    (hasDirectCheckoutState || resolvedNewlyPaid)
  );

  useEffect(() => {
    if (!shouldCelebrate || chimePlayedRef.current) return;
    chimePlayedRef.current = true;
    consumePendingCheckoutCelebration();
    triggerHaptic("success");
    void playOrderSuccessSound(activeOrderId);
  }, [shouldCelebrate, activeOrderId]);

  if (isResolvingRzp) {
    return (
      <main className="order-success-page relative min-h-screen w-full overflow-hidden bg-[#F0F8E8] flex items-center justify-center px-4">
        <div className="order-success-card w-full max-w-[440px] rounded-[28px] border border-[#E2E8F0] bg-[#FFFFFF] p-7 sm:p-9 text-center shadow-[0_14px_40px_rgba(15,23,42,0.09)]">
          <div className="order-success-state-icon mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-[#F0F8E8] text-[#22499F] border border-[#E2E8F0]">
            <LoadingSpinner size={32} />
          </div>
          <h1 className="order-success-title text-[20px] font-black tracking-[-0.02em] text-[#1E293B]">
            Confirming Your Payment...
          </h1>
          <p className="order-success-sub mt-2 text-xs sm:text-sm leading-relaxed text-[#64748B]">
            We are connecting with your bank to verify your payment status and finalize your order.
          </p>
        </div>
      </main>
    );
  }

  if (!hasDirectCheckoutState && activeOrderId && !order && !networkError && !fetchError) {
    return (
      <main className="order-success-page min-h-[60vh] flex items-center justify-center p-8 text-center text-sm font-semibold text-[#64748B]" role="status">
        Loading order details...
      </main>
    );
  }

  if (networkError || paymentResolution) {
    return (
      <main className="order-success-page relative min-h-screen w-full overflow-hidden bg-[#F0F8E8] flex items-center justify-center px-4">
        <div className="order-success-card w-full max-w-[440px] rounded-[28px] border border-[#E2E8F0] bg-[#FFFFFF] p-7 sm:p-9 text-center shadow-[0_14px_40px_rgba(15,23,42,0.09)]">
          <div className="order-success-state-icon mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-[#F0F8E8] text-[#22499F] border border-[#E2E8F0]">
            <Package size={32} className="animate-pulse" />
          </div>
          <h1 className="order-success-title text-[20px] font-black tracking-[-0.02em] text-[#1E293B]">
            {paymentResolution ? "Payment Status" : "Checking Your Order Details..."}
          </h1>
          <p className="order-success-sub mt-2 text-xs sm:text-sm leading-relaxed text-[#64748B]">
            {paymentResolution
              ? paymentResolution.message || "Your payment is processing. Check again before paying."
              : "We are reconnecting with the store server to retrieve your order details."}
          </p>
          <div className="mt-6 flex flex-col sm:flex-row gap-3 justify-center">
            {(!paymentResolution || !["refunded", "ended"].includes(paymentResolution.state)) && <button
              type="button"
              onClick={() => setRetryCount((c) => c + 1)}
              className="order-success-cta inline-flex items-center justify-center gap-2 rounded-xl bg-[#22499F] px-5 py-2.5 text-xs font-black text-[#FFFFFF] shadow-sm hover:bg-[#1B3B82] transition cursor-pointer"
            >
              {paymentResolution ? "Check Payment Status" : "Retry Now"}
            </button>}
            <Link
              to="/orders"
              className="order-success-secondary inline-flex items-center justify-center rounded-xl border border-[#E2E8F0] bg-[#F8FAF6] px-5 py-2.5 text-xs font-bold text-[#475569] hover:bg-[#F0F8E8] hover:text-[#1E293B] transition"
            >
              View My Orders
            </Link>
          </div>
        </div>
      </main>
    );
  }

  if (fetchError) {
    return (
      <main className="order-success-page relative min-h-screen w-full overflow-hidden bg-[#F0F8E8] flex items-center justify-center px-4">
        <div className="order-success-card w-full max-w-[440px] rounded-[28px] border border-[#E2E8F0] bg-[#FFFFFF] p-7 sm:p-9 text-center shadow-[0_14px_40px_rgba(15,23,42,0.09)]">
          <div className="order-success-error-icon mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-rose-50 text-rose-600 border border-rose-200">
            <AlertCircle size={32} />
          </div>
          <h1 className="order-success-title text-[22px] font-black tracking-[-0.02em] text-[#1E293B]">
            Order Not Found
          </h1>
          <p className="order-success-sub mt-2 text-xs sm:text-sm leading-relaxed text-[#64748B]">
            {errorMessage || `We couldn't locate Order #${id}, or you do not have permission to view it.`}
          </p>
          <div className="mt-6 flex flex-col sm:flex-row gap-3 justify-center">
            <Link
              to="/orders"
              className="order-success-cta inline-flex items-center justify-center rounded-xl bg-[#22499F] px-5 py-2.5 text-xs font-black text-[#FFFFFF] shadow-sm hover:bg-[#1B3B82] transition"
            >
              View My Orders
            </Link>
            <Link
              to="/"
              className="order-success-secondary inline-flex items-center justify-center rounded-xl border border-[#E2E8F0] bg-[#F8FAF6] px-5 py-2.5 text-xs font-bold text-[#475569] hover:bg-[#F0F8E8] hover:text-[#1E293B] transition"
            >
              Return to Shop
            </Link>
          </div>
        </div>
      </main>
    );
  }

  if (outcomeHeading) {
    return (
      <main className="order-success-page min-h-screen flex items-center justify-center px-4">
        <section role="status" className="order-success-card w-full max-w-[440px] rounded-[28px] border bg-[#FFFFFF] p-7 text-center">
          <h1 className="order-success-title text-xl font-black text-[#1E293B]">{outcomeHeading}</h1>
          <p className="order-success-sub mt-2 text-sm text-[#64748B]">
            {order.status === "refunded"
              ? "Your bank may take additional time to credit the refund."
              : ["pending", "on-hold", "checkout-draft"].includes(order.status)
                ? "Check My Orders for updates before trying to pay again."
                : "You can view the latest status in My Orders."}
          </p>
          <Link to="/orders" className="order-success-cta mt-5 inline-flex rounded-full bg-[#22499F] px-5 py-2.5 text-sm font-bold text-white">
            My Orders
          </Link>
        </section>
      </main>
    );
  }

  const scheduledDeliveryMeta = order?.meta_data?.find((m) => m.key === "_scheduled_delivery_label")?.value;
  const isAfterHours = Boolean(location.state?.isAfterHours || isScheduledFulfillmentOrder(order) || scheduledDeliveryMeta);
  const needsDeliveryReview = isPaymentAwaitingDeliveryReview(order);
  const scheduledFulfillmentLabel = getScheduledFulfillmentLabel(order);
  const deliveryEtaText = detailsFailed && !order
    ? "Delivery timing unavailable"
    : !order
      ? "Checking delivery timing…"
      : needsDeliveryReview
        ? "To be confirmed by store"
        : isAfterHours
          ? `${scheduledFulfillmentLabel} (Delivery follows)`
          : "Same Day Delivery";

  return (
    <div className="order-success-page min-h-[calc(100vh-2rem)] w-full bg-[#F0F8E8] text-[#1E293B] flex items-center justify-center px-4 py-8 sm:py-12">
      <div className="order-success-enter w-full max-w-[440px]">
        {/* MAIN CARD */}
        <section className="order-success-card relative overflow-hidden rounded-[28px] border border-[#E2E8F0] bg-[#FFFFFF] p-6 sm:p-8 shadow-[0_18px_50px_rgba(15,23,42,0.10)]">
          {/* Subtle ambient top glow */}
          <div className="order-success-glow pointer-events-none absolute -top-16 left-1/2 -translate-x-1/2 h-40 w-72 rounded-full blur-3xl" />

          {/* Celebratory Animated Success Seal */}
          <div
            data-animate="live"
            className="order-success-tick-wrap relative mx-auto mb-5 flex h-24 w-24 items-center justify-center"
          >
            <span className="order-success-tick-halo" aria-hidden="true" />
            <svg
              viewBox="0 0 120 120"
              className="order-success-lottie-svg relative z-10 h-28 w-28 shrink-0 overflow-visible"
              fill="none"
              aria-hidden="true"
            >
              {/* 8 symmetric sunburst rays shooting out and collapsing to outer perimeter dots */}
              {[
                { x1: 60.0, y1: 22.0, x2: 60.0, y2: 4.0 },
                { x1: 86.87, y1: 33.13, x2: 99.6, y2: 20.4 },
                { x1: 98.0, y1: 60.0, x2: 116.0, y2: 60.0 },
                { x1: 86.87, y1: 86.87, x2: 99.6, y2: 99.6 },
                { x1: 60.0, y1: 98.0, x2: 60.0, y2: 116.0 },
                { x1: 33.13, y1: 86.87, x2: 20.4, y2: 99.6 },
                { x1: 22.0, y1: 60.0, x2: 4.0, y2: 60.0 },
                { x1: 33.13, y1: 33.13, x2: 20.4, y2: 20.4 },
              ].map((ray, idx) => (
                <line
                  key={idx}
                  x1={ray.x1}
                  y1={ray.y1}
                  x2={ray.x2}
                  y2={ray.y2}
                  pathLength="100"
                  strokeWidth="3.2"
                  strokeLinecap="butt"
                  className="order-success-lottie-ray"
                />
              ))}
              {/* 12-lobed scalloped emerald badge */}
              <g className="order-success-seal-group">
                <path
                  d="M 60.00 23.20 C 64.84 23.20, 63.49 26.36, 68.64 27.74 C 73.80 29.12, 74.21 25.71, 78.40 28.13 C 82.59 30.55, 79.85 32.61, 83.62 36.38 C 87.39 40.15, 89.45 37.41, 91.87 41.60 C 94.29 45.79, 90.88 46.20, 92.26 51.36 C 93.64 56.51, 96.80 55.16, 96.80 60.00 C 96.80 64.84, 93.64 63.49, 92.26 68.64 C 90.88 73.80, 94.29 74.21, 91.87 78.40 C 89.45 82.59, 87.39 79.85, 83.62 83.62 C 79.85 87.39, 82.59 89.45, 78.40 91.87 C 74.21 94.29, 73.80 90.88, 68.64 92.26 C 63.49 93.64, 64.84 96.80, 60.00 96.80 C 55.16 96.80, 56.51 93.64, 51.36 92.26 C 46.20 90.88, 45.79 94.29, 41.60 91.87 C 37.41 89.45, 40.15 87.39, 36.38 83.62 C 32.61 79.85, 30.55 82.59, 28.13 78.40 C 25.71 74.21, 29.12 73.80, 27.74 68.64 C 26.36 63.49, 23.20 64.84, 23.20 60.00 C 23.20 55.16, 26.36 56.51, 27.74 51.36 C 29.12 46.20, 25.71 45.79, 28.13 41.60 C 30.55 37.41, 32.61 40.15, 36.38 36.38 C 40.15 32.61, 37.41 30.55, 41.60 28.13 C 45.79 25.71, 46.20 29.12, 51.36 27.74 C 56.51 26.36, 55.16 23.20, 60.00 23.20 Z"
                  className="order-success-seal-fill"
                />
              </g>
              {/* Centered crisp white checkmark */}
              <path
                d="M 43.5 60.5 L 54.5 71.5 L 77.5 47.5"
                pathLength="100"
                stroke="#FFFFFF"
                strokeWidth="6.2"
                strokeLinecap="butt"
                strokeLinejoin="miter"
                className="order-success-check-path"
              />
            </svg>
          </div>

          {/* Order Number Badge & Title */}
          <div className="text-center">
            <p className="order-success-badge mb-1.5 text-[11px] font-extrabold uppercase tracking-[0.16em] text-[#22499F]">
              Order #{activeOrderId || id}
            </p>

            <h1 className="order-success-title text-2xl sm:text-[26px] font-black leading-snug tracking-[-0.02em] text-[#1E293B]">
              Order Placed Successfully!
            </h1>
          </div>

          {/* Night Order Notification Card */}
          {isAfterHours && (
            <div className="order-success-scheduled mt-5 rounded-2xl bg-[#0E223D] border border-[#22499F]/35 p-3.5 text-left flex items-center gap-3">
              <div className="order-success-scheduled-icon flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#FFFFFF] text-[#22499F] border border-[#22499F]/40 shadow-xs">
                <Moon size={18} />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-black text-white">
                  Scheduled fulfillment · {scheduledFulfillmentLabel}
                </p>
                <p className="order-success-scheduled-copy text-[11px] font-semibold text-slate-200 mt-0.5 leading-tight">
                  Our team will begin preparing your order when the store opens. Delivery follows preparation.
                </p>
              </div>
            </div>
          )}
          {needsDeliveryReview && (
            <div className="order-success-review mt-5 rounded-2xl border border-amber-300 bg-amber-50 p-3.5 text-left">
              <p className="order-success-review-title text-xs font-black text-amber-900">
                Payment received · Fulfillment confirmation pending
              </p>
              <p className="order-success-review-copy mt-1 text-[11px] font-semibold leading-tight text-amber-800">
                Your payment is safe. The store team will contact you to confirm delivery timing.
              </p>
            </div>
          )}

          {/* Order Summary Details Box */}
          {detailsFailed && (
            <div className="mt-4 text-center">
              <button
                type="button"
                onClick={() => setRetryCount((count) => count + 1)}
                className="order-success-link text-xs font-bold text-[#22499F] underline cursor-pointer"
              >
                Retry delivery details
              </button>
            </div>
          )}

          <div className="order-success-summary mt-6 rounded-2xl border border-[#E2E8F0] bg-[#F8FAF6] px-4 py-1">
            <SummaryRow
              icon={<Package size={17} />}
              label="Order Number"
              value={`#${activeOrderId || id}`}
            />

            <SummaryRow
              icon={<span className="order-success-dot h-2.5 w-2.5 rounded-full bg-[#22499F]" />}
              label="Status"
              value={
                <span className="order-success-status inline-block rounded-full border border-[#22499F]/30 bg-[#FFFFFF] px-3 py-1 text-xs font-extrabold text-[#22499F]">
                  {orderStatus}
                </span>
              }
            />

            <SummaryRow
              icon={<CreditCard size={17} />}
              label="Payment"
              value={paymentMethodTitle}
            />

            <SummaryRow
              icon={isAfterHours ? <Moon size={17} /> : <Calendar size={17} />}
              label={isAfterHours ? "Fulfillment Starts" : "Est. Delivery"}
              value={
                <span className="order-success-eta font-extrabold text-[#22499F]">
                  {deliveryEtaText}
                </span>
              }
              last
            />
          </div>

          {/* Action Buttons */}
          <div className="mt-6 space-y-3">
            {/* Track Order CTA */}
            <Link
              to={`/orders/${activeOrderId || id}/track`}
              onClick={() => triggerHaptic("medium")}
              className="order-success-cta group flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#22499F] px-5 text-sm font-black text-[#FFFFFF] shadow-[0_6px_18px_rgba(34,73,159,0.28)] transition-all hover:bg-[#1B3B82] active:scale-[0.99] cursor-pointer"
            >
              <MapPin size={18} strokeWidth={2.3} />
              <span>Track Order</span>
              <ArrowRight
                size={16}
                className="transition-transform group-hover:translate-x-1"
              />
            </Link>

            {/* Continue Shopping */}
            <Link
              to="/"
              onClick={() => triggerHaptic("light")}
              className="order-success-secondary flex h-12 w-full items-center justify-center gap-2 rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] px-5 text-sm font-bold text-[#475569] transition-all hover:bg-[#F0F8E8] hover:text-[#1E293B] active:scale-[0.99] cursor-pointer"
            >
              <Home size={17} />
              <span>Continue Shopping</span>
            </Link>
          </div>

          {/* Support Link */}
          <p className="order-success-support mt-5 text-center text-xs font-medium text-[#64748B]">
            Need help?{" "}
            <Link
              to="/contact"
              className="order-success-link font-bold text-[#22499F] hover:underline"
            >
              Contact Support
            </Link>
          </p>
        </section>
      </div>
    </div>
  );
}

function SummaryRow({ icon, label, value, last = false }) {
  return (
    <div
      className={`order-success-row flex min-h-[50px] items-center justify-between gap-3 ${
        !last ? "border-b border-[#E2E8F0]" : ""
      }`}
    >
      <div className="order-success-label flex shrink-0 items-center gap-2.5 text-sm font-medium text-[#64748B] whitespace-nowrap">
        <span className="order-success-row-icon flex w-[18px] shrink-0 items-center justify-center text-[#22499F]">
          {icon}
        </span>
        <span>{label}</span>
      </div>

      <div className="order-success-value min-w-0 text-right text-sm font-extrabold text-[#1E293B] break-words">
        {value}
      </div>
    </div>
  );
}

export default OrderSuccess;
