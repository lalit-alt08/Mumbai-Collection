import LoadingSpinner from "../LoadingSpinner.jsx";
import { Clock } from "lucide-react";
import { Link } from "react-router-dom";
import { PAYMENT_DELAYED_MESSAGE, PAYMENT_PROCESSING_MESSAGE, paymentSupportLink } from "../../utils/paymentStatus.js";

const PAYMENT_LABELS = {
  verifying: ["Verifying payment", "VERIFYING", "verifying"],
  review: ["Payment confirmation delayed", "DELAYED", "review"],
  unpaid: ["No Payment Received", "UNPAID", "unpaid"],
  confirming: ["Payment received", "CONFIRMING ORDER", "pending"],
  refund_pending: ["Refund pending", "REFUND PENDING", "pending"],
  pending: ["Payment pending"],
};

export function CustomerPendingPaymentBanner({
  pendingPayment,
  pendingFeedback,
  checkingPending,
  paymentActionBusy,
  cancellingPending,
  canCancelPending,
  paymentState,
  onCheckPending,
  onCancelPending,
}) {
  if (!pendingPayment) return null;

  const isSupport = Boolean(pendingPayment.support_required);
  const reference = pendingPayment.razorpay_order_id;
  const isPaymentUnpaid = !isSupport && paymentState === "unpaid";
  const labelState = checkingPending ? "verifying" : isSupport ? "review" : paymentState;
  const [title, label, style] = PAYMENT_LABELS[labelState] || PAYMENT_LABELS.pending;
  const feedback = pendingFeedback || (paymentState === "processing" ? PAYMENT_PROCESSING_MESSAGE : "");

  return (
    <div className="mb-6 rounded-[24px] border border-[#E2E8F0] bg-[#FFFFFF] p-5 sm:p-6 shadow-[0_8px_30px_rgba(0,0,0,0.3)]">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3.5 flex-1 min-w-0">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[#FFFFFF] text-[#22499F] border border-[#E2E8F0]">
            {checkingPending ? (
              <LoadingSpinner size={20} />
            ) : (
              <Clock size={22} className="text-[#22499F]" />
            )}
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center justify-between sm:justify-start gap-2 flex-wrap">
              <h3 role="status" aria-live="polite" className="text-sm font-extrabold text-[#1E293B] whitespace-nowrap">
                {title}
              </h3>
              {label && (
                <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-[10px] font-extrabold border whitespace-nowrap status-pill-${style}`}>
                  {label}
                </span>
              )}
            </div>
            {(isSupport || feedback) && (
              <p className="mt-1 text-xs text-[#64748B] leading-relaxed">{isSupport ? PAYMENT_DELAYED_MESSAGE : feedback}</p>
            )}
            {(isSupport || pendingPayment.confirmation_delayed) && reference && (
              <p className="mt-1 break-all text-xs text-[#64748B]">Checkout reference {reference}</p>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
          {isPaymentUnpaid && !checkingPending && !cancellingPending && (
            <Link
              to="/cart"
              className="rounded-full bg-[#22499F] px-4 py-2 text-xs font-black text-[#FFFFFF] shadow-xs hover:bg-[#1B3B82] active:scale-95 cursor-pointer"
            >
              Try Paying in Cart
            </Link>
          )}
          <button
            type="button"
            onClick={() => onCheckPending(pendingPayment.razorpay_order_id)}
            disabled={paymentActionBusy || checkingPending || cancellingPending}
            className={`rounded-full px-4 py-2 text-xs font-black shadow-xs active:scale-95 cursor-pointer disabled:opacity-50 ${
              isPaymentUnpaid
                ? "border border-[#E2E8F0] bg-white text-[#1E293B] hover:bg-slate-50"
                : "bg-[#22499F] text-[#FFFFFF] hover:bg-[#1B3B82]"
            }`}
          >
            {checkingPending ? "Checking payment…" : isPaymentUnpaid ? "Check Status Again" : "Check payment"}
          </button>
          {!isSupport && canCancelPending && onCancelPending && (
            <button
              type="button"
              onClick={() => onCancelPending(pendingPayment.razorpay_order_id)}
              disabled={paymentActionBusy || cancellingPending || checkingPending}
              className="pending-cancel-pill active:scale-95 cursor-pointer disabled:opacity-50"
            >
              {cancellingPending ? "Ending attempt…" : "Cancel checkout"}
            </button>
          )}
          <a
            href={paymentSupportLink(reference)}
            target="_blank"
            rel="noopener noreferrer"
            className="rounded-full border border-[#E2E8F0] bg-[#FFFFFF] px-3.5 py-2 text-xs font-bold text-[#1E293B] hover:bg-[#F1F5F9]"
          >
            Contact support
          </a>
        </div>
      </div>
    </div>
  );
}
