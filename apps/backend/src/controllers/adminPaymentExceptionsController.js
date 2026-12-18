import paymentIntentService from "../services/paymentIntentService.js";
import { canRetryPaymentRecovery, runPaymentReconciliation } from "../services/reconciliationService.js";
import { getErrorMessage, logger, sanitizeError } from "../utils/logger.js";

const checkoutReference = /^order_[a-zA-Z0-9]{1,64}$/;

export async function getPaymentExceptions(req, res) {
  const cursor = req.query.cursor ?? "";
  if (typeof cursor !== "string" || (cursor && !checkoutReference.test(cursor))) {
    return res.status(400).json({ message: "Invalid checkout reference." });
  }
  try {
    const batch = await paymentIntentService.fetchReconciliationList({ statusGroup: "exceptions", limit: 20, cursor });
    return res.json({
      exceptions: batch.intents.map((intent) => ({
        reference: intent.rzp_order_id,
        paymentId: intent.rzp_payment_id,
        orderId: intent.wc_order_id,
        status: intent.status,
        amountPaise: Number(intent.captured_amount_paise) || Number(intent.amount_in_paise),
        waitingSince: intent.first_paid_at || intent.created_at,
        lastFailure: intent.error_reason ? getErrorMessage({ message: intent.error_reason }).slice(0, 300) : "",
        lastAttemptAt: intent.last_attempt_at,
        nextRetryAt: intent.next_retry_at,
        canRetry: canRetryPaymentRecovery(intent),
        history: intent.manual_recovery_history || [],
      })),
      nextCursor: batch.hasMore ? batch.nextCursor : null,
    });
  } catch (error) {
    logger.warn({ err: sanitizeError(error) }, "[Admin] Could not load payment exceptions");
    return res.status(503).json({ message: "Could not load payment exceptions. Try again shortly." });
  }
}

export async function retryPaymentException(req, res) {
  const rzpOrderId = req.params.reference;
  const adminId = Number(req.wpUserId || req.user?.id);
  if (!checkoutReference.test(rzpOrderId)) return res.status(400).json({ message: "Invalid checkout reference." });
  if (!Number.isSafeInteger(adminId) || adminId <= 0) return res.status(403).json({ message: "Administrator access required." });
  try {
    const result = await runPaymentReconciliation({ manualRetry: { rzpOrderId, adminId } });
    if (result.skipped) {
      return res.status(409).json({ message: result.reason === "locked"
        ? "Recovery is already running. Refresh the list and try again shortly."
        : "This checkout is no longer eligible for automatic recovery. Refresh the list." });
    }
    const latest = await paymentIntentService.getPaymentIntent(rzpOrderId, { fresh: true });
    if (latest?.status === "refunded") return res.json({ message: "Full refund confirmed." });
    if (latest?.status === "order_created") return res.json({ message: "Order confirmed." });
    if (latest?.status === "cancelled" && !result.errorCount) return res.json({ message: "Unpaid checkout closed." });
    if (result.errorCount || result.escalated) {
      return res.status(409).json({ message: "Payment remains unresolved. Check the latest status and failure details." });
    }
    return res.json({ message: "Recovery check finished. This payment is still open." });
  } catch (error) {
    logger.error({ rzpOrderId, adminId, err: sanitizeError(error) }, "[Admin] Payment recovery result could not be confirmed");
    return res.status(503).json({ message: "Could not confirm the recovery result. Refresh the list before retrying." });
  }
}
