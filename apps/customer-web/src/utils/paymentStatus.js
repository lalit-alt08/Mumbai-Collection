export const canPollPaymentStatus = () =>
  globalThis.document?.hidden !== true && globalThis.navigator?.onLine !== false;

const RETRY_DELAYS_MS = [2000, 4000, 8000, 15000, ...Array(20).fill(30000)];
const RESUME_COOLDOWN_MS = 4000;
const MAX_AUTOMATIC_RESTARTS = 2;
export const PAYMENT_PROCESSING_MESSAGE = "Waiting for payment confirmation. This can take a few minutes. Please don’t pay again.";

export function createPaymentStatusSchedule() {
  let checks = 0;
  let lastCheckAt = -Infinity;
  let restarts = 0;

  return {
    canCheckAutomatically: () => checks <= RETRY_DELAYS_MS.length,
    retryDelay: () => RETRY_DELAYS_MS[checks - 1],
    resumeDelay: () => Math.max(0, RESUME_COOLDOWN_MS - (Date.now() - lastCheckAt)),
    restartIfExhausted() {
      if (checks <= RETRY_DELAYS_MS.length || restarts >= MAX_AUTOMATIC_RESTARTS) return false;
      restarts += 1;
      // The explicit status check is the first check of the new bounded window.
      checks = 1;
      return true;
    },
    recordCheck() {
      checks += 1;
      lastCheckAt = Date.now();
    },
  };
}

export const isCheckoutCancellationConfirmed = (result) =>
  result?.success === true && result?.cancelled === true && !result?.support_required;

export const PAYMENT_DELAYED_MESSAGE = "Your payment is taking longer to resolve. Please do not pay again. Contact support with your checkout reference.";

export function paymentSupportLink(reference) {
  const message = reference
    ? `Hi, could you help me check my payment? My checkout reference is ${reference}.`
    : "Hi, could you help me check a payment on Mumbai Collection?";
  return `https://wa.me/918793601567?text=${encodeURIComponent(message)}`;
}

export function describePaymentStatus(result) {
  const outcome = (state, fallback) => ({ state, message: result?.message || fallback });
  if (result?.support_required || result?._flagged || result?.orderStatus === "on-hold") {
    return { state: "review", message: PAYMENT_DELAYED_MESSAGE };
  }
  if (result?.refunded || result?.refund_status === "completed") {
    return outcome("refunded", "Your full refund has been processed. Your bank may take additional time to credit it.");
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
    return { state: "processing", message: PAYMENT_PROCESSING_MESSAGE };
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
