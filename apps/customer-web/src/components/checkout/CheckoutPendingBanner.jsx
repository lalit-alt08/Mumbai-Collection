import { Clock } from "lucide-react";
import { getCartReturnState } from "../../utils/navigation.js";
import { PAYMENT_DELAYED_MESSAGE, paymentSupportLink } from "../../utils/paymentStatus.js";

export function CheckoutPendingBanner({
  pendingPayment,
  sessionExpiredPending,
  isPersistentPending,
  manualCheckStatus,
  cancellingPending,
  pendingStatusFeedback,
  canCancelPending,
  isPaymentUnpaid,
  onRetryPayment,
  verifyPendingOrder,
  handleCancelUnpaidCheckout,
  navigate,
}) {
  if (pendingPayment?.support_required || pendingPayment?.confirmation_delayed) {
    const refId = pendingPayment.razorpay_order_id || pendingPayment.orderId || "";
    return (
      <div className="rounded-[20px] border border-amber-500/70 bg-amber-950/60 p-4 text-xs text-amber-200 shadow-md">
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-amber-600/30 text-amber-300">
            <Clock size={18} />
          </div>
          <div className="flex-1">
            <h4 className="font-extrabold text-amber-100 text-sm">
              Payment confirmation delayed
            </h4>
            <p className="mt-1 leading-relaxed text-amber-300/90 text-[12px]">
              {pendingPayment.support_required
                ? PAYMENT_DELAYED_MESSAGE
                : "We received your payment. Your order is taking longer to confirm. Please do not pay again."}
            </p>
            {refId && (
              <div className="mt-2 rounded-lg bg-amber-900/40 px-2.5 py-1 text-[11px] font-mono text-amber-200 inline-block border border-amber-700/50">
                Checkout Reference: <span className="font-bold select-all">{refId}</span>
              </div>
            )}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => verifyPendingOrder()}
                disabled={Boolean(manualCheckStatus) || cancellingPending}
                aria-busy={manualCheckStatus === "checking"}
                className="rounded-xl bg-[#22499F] px-3.5 py-1.5 font-bold text-[#FFFFFF] shadow-xs hover:bg-[#1B3B82] active:scale-95 cursor-pointer disabled:opacity-50"
              >
                {manualCheckStatus === "checking" ? "Verifying payment…" : "Check Status Again"}
              </button>
              <a
                href={paymentSupportLink(refId)}
                target="_blank"
                rel="noopener noreferrer"
                className="rounded-xl border border-emerald-700/80 bg-emerald-950/60 px-3.5 py-1.5 font-bold text-emerald-400 hover:bg-emerald-900/70"
              >
                Contact support
              </a>
            </div>
          </div>
        </div>
      </div>
    );
  }
  if (sessionExpiredPending) {
    return (
      <div className="flex items-center justify-between rounded-xl border border-amber-800/60 bg-amber-950/40 px-3.5 py-2.5 text-xs text-amber-200">
        <span className="font-semibold">
          Your session expired while confirming payment. Sign in to resume your order.
        </span>
        <button
          type="button"
          onClick={() => navigate("/login", { state: getCartReturnState() })}
          className="rounded-lg bg-[#22499F] px-3 py-1 font-bold text-[#FFFFFF] hover:bg-[#1B3B82] hover:text-[#FFFFFF] cursor-pointer"
        >
          Sign In
        </button>
      </div>
    );
  }

  return null;
}
