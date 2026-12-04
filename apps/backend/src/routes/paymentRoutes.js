/**
 * Payment Routes — Stage 1: Backend Payment Foundation
 *
 * POST /api/payments/create-order  → Creates WooCommerce + Razorpay order
 * POST /api/payments/verify        → Verifies Razorpay payment signature
 *
 * Middleware chain:
 * 1. checkoutLimiter — rate limiting (reuses existing checkout rate limiter)
 * 2. requireAuth("customer") — session authentication
 * 3. requireVerifiedPhone — valid delivery contact phone (account verification is not required)
 * 4. requireIdempotency — duplicate request prevention
 */

import express from "express";
import { requireAuth, requireVerifiedPhone, optionalAuth } from "../middlewares/authMiddleware.js";
import { requireRole } from "../middlewares/roleMiddleware.js";
import {
  checkoutIpLimiter,
  checkoutLimiter,
  statusCheckLimiter,
  paymentRecoveryIpLimiter,
  paymentCallbackLimiter,
  staffBulkLimiter,
} from "../middlewares/rateLimiter.js";
import { requireIdempotency } from "../middlewares/idempotencyMiddleware.js";
import { schemas, validateRequest } from "../middlewares/requestValidation.js";
import {
  createOrder,
  verifyPayment,
  checkPaymentStatus,
  cancelPaymentOrder,
  handlePaymentCallback,
  handleWebhook,
  reconcileOrder,
} from "../controllers/paymentController.js";

const router = express.Router();

// POST /api/payments/create-order
router.post(
  "/create-order",
  validateRequest({ body: schemas.paymentCreateOrder }),
  checkoutIpLimiter,
  requireAuth("customer"),
  requireVerifiedPhone,
  requireIdempotency,
  checkoutLimiter,
  createOrder
);

// POST /api/payments/verify
// Cryptographic HMAC signature guarantees legitimacy; optionalAuth prevents 401 drops if session timed out during banking OTP
router.post(
  "/verify",
  validateRequest({ body: schemas.paymentVerify }),
  paymentRecoveryIpLimiter,
  optionalAuth("customer"),
  statusCheckLimiter,
  verifyPayment
);

// POST /api/payments/callback
// Server-side redirect fallback for gateway POST form submissions or cross-browser returns
router.post(
  "/callback",
  paymentCallbackLimiter,
  handlePaymentCallback
);

// POST /api/payments/check-status (App-Switch / Visibility / Reopen Recovery)
// Session required; coarse IP limiter runs pre-auth and user-scoped limiter runs post-auth
router.post(
  "/check-status",
  validateRequest({ body: schemas.paymentCheckStatus }),
  paymentRecoveryIpLimiter,
  requireAuth("customer"),
  statusCheckLimiter,
  checkPaymentStatus
);

// POST /api/payments/cancel (Customer Dismisses Checkout / Explicit Cancel)
router.post(
  "/cancel",
  paymentRecoveryIpLimiter,
  requireAuth("customer"),
  validateRequest({ body: schemas.paymentCancel }),
  statusCheckLimiter,
  cancelPaymentOrder
);

// POST /api/payments/webhook
// Unauthenticated machine-to-machine webhook from Razorpay (signature verified in controller, exempt from CSRF)
router.post(
  "/webhook",
  handleWebhook
);

// POST /api/payments/reconcile/:id
// Admin reconciliation endpoint (strictly restricted to administrators with validated numeric ID)
router.post(
  "/reconcile/:id",
  requireAuth("admin"),
  requireRole(["administrator"]),
  staffBulkLimiter,
  validateRequest({ params: schemas.idParam }),
  reconcileOrder
);

export default router;
