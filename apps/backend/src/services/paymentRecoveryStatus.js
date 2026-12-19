export const PAYMENT_DELAYED = "Your payment is taking longer to resolve. Please do not pay again. Contact support with your checkout reference.";
export const PAYMENT_PROCESSING = "Waiting for payment confirmation. This can take a few minutes. Please don’t pay again.";
export const REFUND_PROCESSED = "Your full refund has been processed. Your bank may take additional time to credit it.";

export function hasPaymentConfirmationDelay(firstPaidAt) {
  if (!firstPaidAt) return false;
  const stamp = Date.parse(`${String(firstPaidAt).replace(" ", "T")}Z`);
  return Date.now() - stamp >= 5 * 60 * 1000;
}

export function refundRecoveryStatus(intent) {
  const paused = intent.status === "refund_escalated";
  const initiated = intent.status === "refund_pending" && Boolean(intent.refund_id);
  return {
    terminal: paused,
    support_required: paused,
    refunded: false,
    refund_status: "pending",
    refund_id: intent.refund_id || null,
    message: paused ? PAYMENT_DELAYED : initiated
      ? "Your refund has been initiated. Please do not pay again for this checkout."
      : "Refund pending. We’re checking its status. Please do not pay again for this checkout.",
  };
}
