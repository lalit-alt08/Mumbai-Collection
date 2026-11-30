export const canPollPaymentStatus = () =>
  globalThis.document?.hidden !== true && globalThis.navigator?.onLine !== false;

export function describePaymentStatus(result) {
  const outcome = (state, fallback) => ({ state, message: result?.message || fallback });
  if (result?.support_required || result?._flagged || result?.orderStatus === "on-hold") {
    return outcome("review", "This payment needs store review. Please do not pay again.");
  }
  if (result?.refunded || result?.refund_status === "completed") {
    return outcome("refunded", "Your payment was refunded.");
  }
  if (result?.refund_status === "pending") {
    return outcome("refund_pending", "Refund pending. We’re checking its status with Razorpay.");
  }
  if (result?.terminal || result?.cancelled) {
    return outcome("ended", "This payment attempt has ended.");
  }
  if (result?.success && result?.order_id) return outcome("confirmed", "Order confirmed.");
  if (result?.confirming || result?.captured || result?.paid === true) {
    return outcome("confirming", "Payment received · Confirming your order");
  }
  if (result?.processing || result?.authorized) {
    return outcome("processing", "Payment is processing with your bank. Please check again in a moment.");
  }
  if (result?.payment_unpaid === true || (result?.can_cancel === true && result?.paid === false)) {
    return {
      state: "unpaid",
      message: result.can_cancel
        ? "No payment received. You can try paying again in Cart or cancel this checkout."
        : "No payment received. You can try paying again in Cart.",
    };
  }
  return outcome("unknown", "Payment status could not be verified. Please check again before paying.");
}
