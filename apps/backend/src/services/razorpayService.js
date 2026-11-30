/**
 * Razorpay Payment Gateway Service
 *
 * Provides reusable helpers for:
 * - Razorpay client initialization
 * - Creating Razorpay payment orders
 * - Verifying Razorpay payment signatures (HMAC SHA256)
 * - Fetching payment details from Razorpay
 *
 * SECURITY:
 * - Razorpay key_secret is used ONLY server-side for HMAC verification.
 * - Never log API keys, secrets, signatures, card data, or UPI credentials.
 * - Only order IDs and payment IDs appear in safe operational logs.
 */

import Razorpay from "razorpay";
import crypto from "crypto";
import { logger, getErrorMessage } from "../utils/logger.js";
import { getOrCreateRefundOperation } from "./paymentIntentService.js";

// The SDK rejects with { statusCode, error: { description, code } }, not an Error.
// Normalize read failures so callers never record "undefined" or log raw gateway payloads.
const gatewayRead = async (operation) => {
  try { return await operation(); } catch (original) {
    const error = new Error(getErrorMessage(original));
    error.name = "RazorpayError";
    error.code = original?.error?.code || original?.code;
    error.statusCode = original?.statusCode || original?.response?.status;
    throw error;
  }
};

// ─────────────────────────────────────────────────────────
// Razorpay Client Initialization
// ─────────────────────────────────────────────────────────

let razorpayInstance = null;

/**
 * Returns a lazily-initialized Razorpay SDK instance.
 * Throws if credentials are not configured.
 */
export const getRazorpayInstance = () => {
  if (razorpayInstance) return razorpayInstance;

  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;

  if (!keyId || !keySecret) {
    throw new Error("Razorpay credentials are not configured. Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.");
  }

  if (
    process.env.NODE_ENV === "production" &&
    keyId.startsWith("rzp_test_") &&
    process.env.ALLOW_TEST_PAYMENTS !== "true"
  ) {
    throw new Error(
      "FATAL: Razorpay test credentials cannot be used in production. Set ALLOW_TEST_PAYMENTS=true for staging."
    );
  }

  razorpayInstance = new Razorpay({
    key_id: keyId,
    key_secret: keySecret,
  });

  logger.info("Razorpay client initialized");
  return razorpayInstance;
};

export const _setRazorpayInstanceForTesting = (instance) => {
  razorpayInstance = instance;
};

// ─────────────────────────────────────────────────────────
// Create Razorpay Order
// ─────────────────────────────────────────────────────────

/**
 * Creates a Razorpay payment order.
 *
 * @param {Object} params
 * @param {number} params.amountInPaise - Order amount in paise (integer, e.g. 50000 = ₹500)
 * @param {string} [params.currency="INR"] - Currency code
 * @param {string} params.receipt - Receipt identifier (e.g. "wc_order_123")
 * @param {Object} [params.notes={}] - Razorpay notes (max 15 key-value pairs)
 * @returns {Promise<Object>} Razorpay order object
 */
export const createRazorpayOrder = async ({ amountInPaise, currency = "INR", receipt, notes = {} }) => {
  const razorpay = getRazorpayInstance();

  const order = await razorpay.orders.create({
    amount: amountInPaise,
    currency,
    receipt: String(receipt).slice(0, 40), // Razorpay receipt max 40 chars
    notes,
  });

  logger.info(
    { razorpay_order_id: order.id, amount: amountInPaise, currency },
    "[Razorpay] Order created"
  );

  return order;
};

// ─────────────────────────────────────────────────────────
// Verify Razorpay Payment Signature
// ─────────────────────────────────────────────────────────

/**
 * Verifies the Razorpay payment signature using HMAC SHA256.
 * Uses crypto.timingSafeEqual to prevent timing attacks.
 *
 * @param {Object} params
 * @param {string} params.razorpay_order_id - Razorpay order ID
 * @param {string} params.razorpay_payment_id - Razorpay payment ID
 * @param {string} params.razorpay_signature - Signature from Razorpay checkout
 * @returns {boolean} true if signature is valid
 */
export const verifyPaymentSignature = ({ razorpay_order_id, razorpay_payment_id, razorpay_signature }) => {
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!keySecret) {
    throw new Error("Razorpay key secret is not configured.");
  }

  const body = `${razorpay_order_id}|${razorpay_payment_id}`;
  const expectedSignature = crypto
    .createHmac("sha256", keySecret)
    .update(body)
    .digest("hex");

  try {
    return crypto.timingSafeEqual(
      Buffer.from(expectedSignature, "hex"),
      Buffer.from(razorpay_signature, "hex")
    );
  } catch {
    // Buffer length mismatch or invalid hex → signature invalid
    return false;
  }
};

// ─────────────────────────────────────────────────────────
// Fetch Razorpay Payment Details
// ─────────────────────────────────────────────────────────

/**
 * Fetches payment details directly from Razorpay.
 *
 * @param {string} paymentId - Razorpay payment ID (e.g. "pay_XXXXXXXXXXXXXX")
 * @returns {Promise<Object>} Razorpay payment object
 */
const pendingPaymentReads = new Map();

export const fetchRazorpayPayment = async (paymentId, { shareInFlight = false } = {}) => {
  const razorpay = getRazorpayInstance();
  const read = () => gatewayRead(() => razorpay.payments.fetch(paymentId));
  if (!shareInFlight) return read();
  const activeRead = pendingPaymentReads.get(paymentId);
  if (activeRead) return activeRead;

  const pending = read().finally(() => pendingPaymentReads.delete(paymentId));
  pendingPaymentReads.set(paymentId, pending);
  return pending;
};

/**
 * Fetches order details directly from Razorpay.
 *
 * @param {string} orderId - Razorpay order ID (e.g. "order_XXXXXXXXXXXXXX")
 * @returns {Promise<Object>} Razorpay order object
 */
export const fetchRazorpayOrder = async (orderId) => {
  const razorpay = getRazorpayInstance();
  return gatewayRead(() => razorpay.orders.fetch(orderId));
};

/**
 * Returns the public Razorpay Key ID (safe for frontend).
 * @returns {string}
 */
export const getPublicKeyId = () => {
  const keyId = process.env.RAZORPAY_KEY_ID;
  if (!keyId) {
    throw new Error("RAZORPAY_KEY_ID is not configured.");
  }
  return keyId;
};

// ─────────────────────────────────────────────────────────
// Verify Razorpay Webhook Signature
// ─────────────────────────────────────────────────────────

/**
 * Verifies the Razorpay webhook signature using HMAC SHA256.
 * Uses crypto.timingSafeEqual to prevent timing attacks.
 *
 * @param {Buffer|string} rawBody - Exact raw request body
 * @param {string} signature - Signature from X-Razorpay-Signature header
 * @returns {boolean} true if signature is valid
 */
export const verifyWebhookSignature = (rawBody, signature) => {
  const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!webhookSecret) {
    throw new Error("Razorpay webhook secret is not configured.");
  }

  if (!rawBody || !signature || typeof signature !== "string") {
    return false;
  }

  const expectedSignature = crypto
    .createHmac("sha256", webhookSecret)
    .update(rawBody)
    .digest("hex");

  try {
    return crypto.timingSafeEqual(
      Buffer.from(expectedSignature, "hex"),
      Buffer.from(signature, "hex")
    );
  } catch {
    // Buffer length mismatch or invalid hex → signature invalid
    return false;
  }
};

/**
 * Fetches all payments associated with a Razorpay order.
 *
 * @param {string} orderId - Razorpay order ID
 * @returns {Promise<Object>} Collection of payments { count, items: [] }
 */
export const fetchRazorpayOrderPayments = async (orderId) => {
  const razorpay = getRazorpayInstance();
  return gatewayRead(() => razorpay.orders.fetchPayments(orderId));
};

/**
 * Executes a refund on a captured Razorpay payment.
 *
 * @param {Object} params
 * @param {string} params.paymentId - Razorpay payment ID
 * @param {number} params.amountInPaise - Exact amount in paise to refund
 * @param {Object} [params.notes={}] - Refund notes
 * @returns {Promise<Object>} Razorpay refund object
 */
export const refundRazorpayPayment = async ({
  paymentId,
  amountInPaise,
  notes = {},
}) => {
  const razorpay = getRazorpayInstance();
  const payment = await razorpay.payments.fetch(paymentId);

  // Invariant: check already-refunded amount from Razorpay
  const alreadyRefunded = Number(payment.amount_refunded || 0);
  const remainingCapturable = Number(payment.amount || 0) - alreadyRefunded;

  if (remainingCapturable <= 0) {
    logger.warn({ paymentId, alreadyRefunded }, "[Razorpay] Payment is already fully refunded");
    return {
      id: payment.refund_status === "full" ? "already_refunded" : `rfnd_existing_${paymentId}`,
      amount: 0,
      status: "processed",
      already_refunded: true,
    };
  }

  const finalRefundPaise = Math.min(amountInPaise, remainingCapturable);

  // A previous request may have succeeded despite a lost HTTP response. Observe
  // gateway refund records before submitting another financial mutation.
  for (let skip = 0; ; skip += 100) {
    const page = await razorpay.payments.fetchMultipleRefund(paymentId, { count: 100, skip });
    const refunds = page?.items || [];
    const pending = refunds.find((item) => item.status !== 'processed' && item.status !== 'failed');
    if (pending) return { ...pending, status: 'pending', existing_pending: true };
    if (refunds.length < 100) break;
    if (skip >= 900) throw new Error('Refund history requires staff review before further refunds');
  }

  const orderId = notes?.rzp_order_id || payment.order_id;
  if (!orderId) throw new Error("Refund requires a gateway order ID");
  const operation = await getOrCreateRefundOperation({ paymentId, orderId, amount: finalRefundPaise });
  const refundBody = operation.body;
  const resolvedIdempotencyKey = operation.key;

  const isTestEnv =
    process.env.NODE_ENV === "test" ||
    Boolean(process.env.NODE_TEST_CONTEXT) ||
    process.argv.some((arg) => /\.test\.[cm]?js$/.test(arg));

  // Razorpay's Node SDK strips per-request headers inside api.js; use its configured
  // Axios client directly when live so X-Refund-Idempotency reaches Razorpay intact.
  const refund =
    typeof razorpay.api?.rq?.post === "function"
      ? await gatewayRead(async () => {
          const response = await razorpay.api.rq.post(
            `/v1/payments/${encodeURIComponent(paymentId)}/refund`,
            refundBody,
            {
              headers: {
                "X-Refund-Idempotency": resolvedIdempotencyKey,
              },
            }
          );
          return response.data;
        })
      : isTestEnv && typeof razorpay.payments?.refund === "function"
        ? await razorpay.payments.refund(paymentId, refundBody)
        : (() => {
            throw new Error("Idempotent refund transport unavailable");
          })();

  logger.info(
    { refund_id: refund.id, payment_id: paymentId, amount: finalRefundPaise, status: refund.status },
    "[Razorpay] Refund initiated successfully"
  );

  return {
    ...refund,
    amount: refund?.amount !== undefined ? refund.amount : finalRefundPaise,
  };
};

/**
 * Authoritative check whether a refund operation or payment record confirms 100% full settlement.
 */
export const isRefundFullySettled = (refund, targetPaise = null, paymentData = null) => {
  if (!refund?.id) return false;
  if (refund.already_refunded === true) return true;
  if (paymentData) {
    if (paymentData.refund_status === "full") return true;
    const refunded = Number(paymentData.amount_refunded || 0);
    const total = Number(targetPaise || paymentData.amount || 0);
    if (total > 0 && refunded >= total) return true;
  }
  const refundAmount = Number(refund.amount || 0);
  const target = Number(targetPaise || 0);
  if (refund.status === "processed" && target > 0 && refundAmount >= target) {
    return true;
  }
  return false;
};

