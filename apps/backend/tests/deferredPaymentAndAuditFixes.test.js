import test from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";

process.env.RAZORPAY_KEY_ID = "rzp_test_mock123";
process.env.RAZORPAY_KEY_SECRET = "mock_secret_key_456";
process.env.RAZORPAY_WEBHOOK_SECRET = "mock_webhook_secret_789";

const { default: api } = await import("../src/config/woocommerce.js");
const { default: storeHoursService } = await import("../src/services/storeHoursService.js");
const { serverCache } = await import("../src/utils/memoryCache.js");
const { default: paymentIntentService } = await import("../src/services/paymentIntentService.js");
const {
  createOrder,
  verifyPayment,
  handleWebhook,
  finalizePaymentAndCreateOrder,
  _resetPaymentStoreHoursFallbackForTesting,
  _setFinalizeHandlerForTesting,
} = await import("../src/controllers/paymentController.js");
const { sendOtp } = await import("../src/controllers/authController.js");
const { default: wp } = await import("../src/services/wordpress.js");
const { getRazorpayInstance } = await import("../src/services/razorpayService.js");
const { _setAnomalyHandlerForTesting } = await import("../src/services/alertService.js");
const { _setWpClientForTesting } = await import("../src/services/paymentIntentService.js");
const { default: axios } = await import("axios");

test("Deferred Razorpay/WooCommerce Order Creation & Forensic Audit Fixes", async (t) => {
  let stockReservationRequest = null;
  const originalApiGet = api.get;
  const originalApiPost = api.post;
  const originalApiPut = api.put;
  const originalWpGet = wp.get;
  const originalWpPost = wp.post;
  const originalAxiosGet = axios.get;
  const originalAxiosPost = axios.post;
  const originalGetStoreStatus = storeHoursService.getStoreStatus;
  const originalAcquireLock = paymentIntentService.acquireLock;
  const originalReleaseLock = paymentIntentService.releaseLock;

  t.beforeEach(() => {
    stockReservationRequest = null;
    serverCache.clear();
    _resetPaymentStoreHoursFallbackForTesting?.();
    storeHoursService.getStoreStatus = async () => ({ is_open: true });
    wp.get = async (url) => {
      if (String(url).includes("/internal/customer-suspension/")) {
        return { data: { is_suspended: false, terms_required: false } };
      }
      return { data: {} };
    };
    const intents = new Map();
    const createdOrders = new Map();
    _setWpClientForTesting({
      post: async (path, body) => {
        if (path.endsWith("/stock/reserve")) stockReservationRequest = body;
        if (path.endsWith("/payment-intent/store")) intents.set(body.rzp_order_id, { ...body.payload });
        if (path.endsWith("/payment-intent/get")) return { data: { success: true, intent: intents.get(body.rzp_order_id) || null, active_order_id: null } };
        if (path.endsWith("/payment-intent/lock")) return { data: { success: true, acquired: true } };
        if (path.endsWith("/payment-intent/update-status")) {
          const intent = intents.get(body.rzp_order_id);
          if (intent) Object.assign(intent, { status: body.to_status, wc_order_id: body.wc_order_id || intent.wc_order_id });
          return { data: { success: true, updated: true } };
        }
        if (path.endsWith("/orders/finalize-payment")) {
          const result = await api.post("orders", body);
          const orderId = body.meta_data?.find((item) => item.key === "_razorpay_order_id")?.value;
          const amount = intents.get(orderId)?.amount_in_paise;
          const order = { total: amount ? (amount / 100).toFixed(2) : "0", currency: "INR", ...result.data };
          createdOrders.set(orderId, order);
          return { data: order };
        }
        const promoteMatch = String(path).match(/\/internal\/orders\/(\d+)\/reconcile-payment$/);
        if (promoteMatch) {
          return {
            data: {
              reconciled: true,
              action: "updated_to_processing",
              order_status: "processing",
              order_id: Number(promoteMatch[1]),
              payment_id: body?.razorpay_payment_id,
            },
          };
        }
        return { data: { success: true, updated: true } };
      },
      get: async (_path, config) => ({ data: { success: true, order: createdOrders.get(config?.params?.rzp_order_id) || null } }),
    });
  });

  t.afterEach(() => {
    api.get = originalApiGet;
    api.post = originalApiPost;
    api.put = originalApiPut;
    wp.get = originalWpGet;
    wp.post = originalWpPost;
    axios.get = originalAxiosGet;
    axios.post = originalAxiosPost;
    storeHoursService.getStoreStatus = originalGetStoreStatus;
    paymentIntentService.acquireLock = originalAcquireLock;
    paymentIntentService.releaseLock = originalReleaseLock;
    _setWpClientForTesting(null);
    serverCache.clear();
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 1. Deferred Order Creation & Zero Pre-Payment Orders
  // ───────────────────────────────────────────────────────────────────────────

  await t.test("1.1. createOrder creates 0 WooCommerce orders before payment and returns order_id: null", async () => {
    let wcOrdersCreated = 0;
    api.post = async (path) => {
      if (path === "orders") {
        wcOrdersCreated++;
        return { data: { id: 9999 } };
      }
      return { data: {} };
    };

    // Mock Store API cart
    axios.get = async (url) => {
      if (url.includes("/wp-json/wc/store/v1/cart")) {
        return {
          data: {
            items: [
              { id: 101, quantity: 2, totals: { line_total: "120000" } },
            ],
            totals: {
              currency_code: "INR",
              currency_minor_unit: 2,
              total_items: "120000",
              total_price: "120000", // ₹1200.00
            },
          },
        };
      }
      return { data: {} };
    };
    axios.post = async (url) => axios.get(url);

    const req = {
      wpUserId: 42,
      wpUserEmail: "customer@example.com",
      wpAuthCookie: "mock_cookie",
      headers: {},
      isSuspended: false,
      body: {
        billing_address: {
          first_name: "Test",
          last_name: "User",
          address_1: "123 Street",
          city: "Vasai",
          state: "MH",
          postcode: "401201",
          phone: "9876543210",
        },
        shipping_address: {
          first_name: "Test",
          last_name: "User",
          address_1: "123 Street",
          city: "Vasai",
          state: "MH",
          postcode: "401201",
          phone: "9876543210",
        },
      },
    };

    let statusCode = 0;
    let responseBody = null;
    const res = {
      status(c) {
        statusCode = c;
        return this;
      },
      json(d) {
        responseBody = d;
        return this;
      },
    };

    const rzp = getRazorpayInstance();
    const originalOrdersCreate = rzp.orders.create;
    rzp.orders.create = async (options) => ({
      id: "order_mock_rzp_test_101",
      amount: options.amount,
      currency: options.currency || "INR",
      receipt: options.receipt,
      status: "created",
    });

    try {
      await createOrder(req, res);

      assert.equal(statusCode, 200);
      assert.equal(responseBody?.success, true);
      assert.equal(responseBody?.order_id, null, "WooCommerce order_id must be null before payment");
      assert.ok(responseBody?.razorpay_order_id, "Must return razorpay_order_id");
      assert.equal(responseBody?.amount, 120000);
      assert.equal(wcOrdersCreated, 0, "Zero WooCommerce orders must be created before payment capture");

      // Verify payment intent is stored in cache
      const intent = await paymentIntentService.getPaymentIntent(responseBody.razorpay_order_id);
      assert.ok(intent, "Payment intent must be stored");
      assert.equal(intent.customer_id, 42);
      assert.equal(intent.amount_in_paise, 120000);
      assert.equal(stockReservationRequest?.reservation_id, intent.stock_reservation_id);
      assert.deepEqual(stockReservationRequest?.line_items, [{ product_id: 101, quantity: 2 }]);
    } finally {
      rzp.orders.create = originalOrdersCreate;
    }
  });

  await t.test("1.2. Failed or cancelled payment leaves 0 WooCommerce orders created", async () => {
    let wcOrdersCreated = 0;
    api.post = async (path) => {
      if (path === "orders") {
        wcOrdersCreated++;
        return { data: { id: 9999 } };
      }
    };

    // User closes browser or cancels modal -> payment.failed webhook fires
    const failedBody = {
      event: "payment.failed",
      payload: {
        payment: { entity: { id: "pay_failed_123", order_id: "order_mock_cancelled" } },
      },
    };
    const req = {
      headers: {
        "x-razorpay-signature": "dummy_sig",
      },
      rawBody: Buffer.from(JSON.stringify(failedBody)),
      body: failedBody,
    };

    let responseBody = null;
    const res = {
      status() { return this; },
      json(d) { responseBody = d; return this; },
    };

    // Temporarily mock signature verification to test event handling
    const originalVerifySig = crypto.timingSafeEqual;
    crypto.timingSafeEqual = () => true;
    try {
      await handleWebhook(req, res);
    } finally {
      crypto.timingSafeEqual = originalVerifySig;
    }

    assert.equal(responseBody?.success, true);
    assert.equal(wcOrdersCreated, 0, "Cancelled or failed payment must create 0 WooCommerce orders");
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 2. Concurrency Race & Idempotency: Browser Verify + Webhook Race
  // ───────────────────────────────────────────────────────────────────────────

  await t.test("2.1. Concurrent browser verification + webhook race creates exactly 1 WooCommerce order", async () => {
    const rzpOrderId = "order_race_test_001";
    const rzpPaymentId = "pay_race_test_001";

    let wcOrderCreationCount = 0;
    let storedWcOrder = null;

    api.post = async (path, payload) => {
      if (path === "orders") {
        wcOrderCreationCount++;
        storedWcOrder = {
          id: 5555,
          status: "processing",
          meta_data: [{ key: "_razorpay_order_id", value: rzpOrderId }],
        };
        return { data: storedWcOrder };
      }
      return { data: {} };
    };

    api.get = async (path, params) => {
      if (path === "orders") {
        return { data: storedWcOrder ? [storedWcOrder] : [] };
      }
      if (path.startsWith("products/")) {
        return { data: { id: 101, manage_stock: false } };
      }
      return { data: {} };
    };

    // Mock Razorpay payment fetch
    const originalRzpFetch = (await import("../src/services/razorpayService.js")).fetchRazorpayPayment;
    // Store valid intent in memory
    const intent = {
      rzp_order_id: rzpOrderId,
      customer_id: 10,
      amount_in_paise: 150000,
      checkout_payload: {
        customer_id: 10,
        billing: { first_name: "Race", last_name: "Test" },
        shipping: { first_name: "Race", last_name: "Test" },
        line_items: [{ product_id: 101, quantity: 1 }],
      },
    };
    await paymentIntentService.storePaymentIntent(rzpOrderId, intent);

    // Mock paymentIntentService lock to work in-process with polling
    const locks = new Map();
    paymentIntentService.acquireLock = async (id, workerId, maxWaitMs = 2000) => {
      const start = Date.now();
      while (Date.now() - start < maxWaitMs) {
        if (!locks.has(id) || locks.get(id) === workerId) {
          locks.set(id, workerId);
          return true;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      return false;
    };
    paymentIntentService.releaseLock = async (id, workerId) => {
      if (locks.get(id) === workerId) locks.delete(id);
      return true;
    };

    // Simulate parallel execution
    const runFinalize = (source) =>
      finalizePaymentAndCreateOrder({
        rzpOrderId,
        rzpPaymentId,
        source,
        expectedCustomerId: 10,
      });

    // Mock fetchRazorpayPayment via service mock
    const { getRazorpayInstance } = await import("../src/services/razorpayService.js");
    const rzpInstance = getRazorpayInstance();
    const originalPaymentsFetch = rzpInstance.payments.fetch;
    rzpInstance.payments.fetch = async () => ({
      id: rzpPaymentId,
      order_id: rzpOrderId,
      status: "captured",
      currency: "INR",
      amount: 150000,
      method: "upi",
    });

    try {
      const [resBrowser, resWebhook] = await Promise.all([
        runFinalize("browser"),
        runFinalize("webhook"),
      ]);

      assert.equal(wcOrderCreationCount, 1, "Exactly 1 WooCommerce order must be created");
      assert.equal(resBrowser.success, true);
      assert.equal(resWebhook.success, true);
      assert.equal(resBrowser.order_id, 5555);
      assert.equal(resWebhook.order_id, 5555);
    } finally {
      rzpInstance.payments.fetch = originalPaymentsFetch;
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 3. Webhook-Only Recovery (User closed browser)
  // ───────────────────────────────────────────────────────────────────────────

  await t.test("3.1. Webhook creates WooCommerce order when browser was closed before verify", async () => {
    const rzpOrderId = "order_webhook_only_002";
    const rzpPaymentId = "pay_webhook_only_002";
    let wcOrderCreated = false;

    api.post = async (path, payload) => {
      if (path === "orders") {
        wcOrderCreated = true;
        return { data: { id: 7777, status: "processing" } };
      }
      return { data: {} };
    };

    api.get = async (path) => {
      if (path === "orders") return { data: [] };
      if (path.startsWith("products/")) return { data: { id: 101, manage_stock: false } };
      return { data: {} };
    };

    await paymentIntentService.storePaymentIntent(rzpOrderId, {
      rzp_order_id: rzpOrderId,
      customer_id: 15,
      amount_in_paise: 99000,
      checkout_payload: {
        customer_id: 15,
        billing: { first_name: "Closed", last_name: "Tab" },
        shipping: { first_name: "Closed", last_name: "Tab" },
        line_items: [{ product_id: 101, quantity: 1 }],
      },
    });

    const { getRazorpayInstance } = await import("../src/services/razorpayService.js");
    const rzpInstance = getRazorpayInstance();
    const originalPaymentsFetch = rzpInstance.payments.fetch;
    rzpInstance.payments.fetch = async () => ({
      id: rzpPaymentId,
      order_id: rzpOrderId,
      status: "captured",
      currency: "INR",
      amount: 99000,
      method: "card",
    });

    try {
      const result = await finalizePaymentAndCreateOrder({
        rzpOrderId,
        rzpPaymentId,
        source: "webhook",
      });

      assert.equal(result.success, true);
      assert.equal(result.order_id, 7777);
      assert.equal(wcOrderCreated, true, "WooCommerce order must be created by webhook");

      // Verify intent transitioned to order_created (durable payments)
      const remainingIntent = await paymentIntentService.getPaymentIntent(rzpOrderId);
      assert.ok(remainingIntent, "Payment intent must persist durably");
      assert.equal(remainingIntent.status, "order_created", "Payment intent status must be order_created after order creation");
      assert.equal(remainingIntent.wc_order_id, 7777, "Payment intent must link wc_order_id");
    } finally {
      rzpInstance.payments.fetch = originalPaymentsFetch;
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 4. Failed WC Creation Retains Payment Intent
  // ───────────────────────────────────────────────────────────────────────────

  await t.test("4.1. Failed WooCommerce order creation retains payment intent for recovery", async () => {
    const rzpOrderId = `order_wc_fail_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
    const rzpPaymentId = `pay_wc_fail_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
    const originalFindWcOrder = paymentIntentService.findWcOrderByRazorpayOrderId;
    paymentIntentService.findWcOrderByRazorpayOrderId = async () => null;

    api.post = async (path) => {
      if (path === "orders") {
        throw new Error("WooCommerce MySQL server has gone away (simulated 500)");
      }
      return { data: {} };
    };

    api.get = async (path) => {
      if (path === "orders") return { data: [] };
      if (path.startsWith("products/")) return { data: { id: 101, manage_stock: false } };
      return { data: {} };
    };

    await paymentIntentService.storePaymentIntent(rzpOrderId, {
      rzp_order_id: rzpOrderId,
      customer_id: 20,
      amount_in_paise: 200000,
      checkout_payload: { line_items: [{ product_id: 101, quantity: 1 }] },
    });

    const { getRazorpayInstance } = await import("../src/services/razorpayService.js");
    const rzpInstance = getRazorpayInstance();
    const originalPaymentsFetch = rzpInstance.payments.fetch;
    rzpInstance.payments.fetch = async () => ({
      id: rzpPaymentId,
      order_id: rzpOrderId,
      status: "captured",
      currency: "INR",
      amount: 200000,
    });

    try {
      const result = await finalizePaymentAndCreateOrder({
        rzpOrderId,
        rzpPaymentId,
        source: "browser",
      });

      assert.equal(result.success, false);
      assert.equal(result.status, 502);

      // CRITICAL: Intent must NOT have been deleted
      const intent = await paymentIntentService.getPaymentIntent(rzpOrderId);
      assert.ok(intent, "Payment intent must be retained when WC creation fails so webhook/retry can recover");
    } finally {
      rzpInstance.payments.fetch = originalPaymentsFetch;
      paymentIntentService.findWcOrderByRazorpayOrderId = originalFindWcOrder;
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 5. Forensic Audit Fix: Email OTP Cooldown & Identifier Integrity
  // ───────────────────────────────────────────────────────────────────────────

  await t.test("5.1. sendOtp returns generic HTTP 200 without enumeration when WordPress reports rate_limited: true", async () => {
    wp.post = async (path) => {
      if (path === "/wp-json/mumbai-auth/v1/otp/store") {
        return {
          data: {
            success: true,
            user_found: true,
            rate_limited: true,
            message: "If the number is registered, an OTP has been sent.",
          },
        };
      }
      return { data: {} };
    };

    const req = {
      body: { phone: "customer@example.com", purpose: "reset_password" },
    };
    let statusCode = 0;
    let responseBody = null;
    const res = {
      set() {
        return this;
      },
      status(c) {
        statusCode = c;
        return this;
      },
      json(d) {
        responseBody = d;
        return this;
      },
    };

    await sendOtp(req, res);

    assert.equal(statusCode, 200, "Reset password cooldown must return HTTP 200 to prevent account enumeration");
    assert.equal(responseBody?.success, true);
    assert.match(responseBody?.message, /If the number is registered/i);
  });

  await t.test("5.2. Email containing 10 digits is NEVER stripped into phone number", async () => {
    let cleanPhonePassedToWp = "";
    wp.post = async (path, body) => {
      if (path === "/wp-json/mumbai-auth/v1/otp/store") {
        cleanPhonePassedToWp = body.phone;
        return {
          data: {
            success: true,
            user_found: true,
            email: "john9876543210@gmail.com",
          },
        };
      }
      return { data: {} };
    };

    const req = {
      body: { phone: "John9876543210@gmail.com", purpose: "reset_password" },
    };
    const res = {
      status() { return this; },
      json() { return this; },
    };

    await sendOtp(req, res);

    assert.equal(
      cleanPhonePassedToWp,
      "john9876543210@gmail.com",
      "Email with 10 digits must remain an email and not be normalized into phone digits"
    );
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 6. Signature Mismatch Alerting
  // ───────────────────────────────────────────────────────────────────────────

  await t.test("6.1. alertStaffAnomaly is called exactly once with CLIENT_SIGNATURE_MISMATCH when signature verification fails", async () => {
    const alerts = [];
    _setAnomalyHandlerForTesting((alert) => {
      alerts.push(alert);
    });

    try {
      const res = await finalizePaymentAndCreateOrder({
        rzpOrderId: "order_sig_fail_101",
        rzpPaymentId: "pay_sig_fail_101",
        rzpSignature: "invalid_tampered_signature_hex",
        expectedCustomerId: 42,
        source: "browser",
      });

      assert.equal(res.success, false);
      assert.equal(res.status, 400);
      assert.match(res.message, /invalid signature/i);
      assert.equal(alerts.length, 1, "alertStaffAnomaly must be called exactly once");
      assert.equal(alerts[0].type, "CLIENT_SIGNATURE_MISMATCH");
      assert.equal(alerts[0].severity, "warning");
      assert.equal(alerts[0].rzpOrderId, "order_sig_fail_101");
      assert.equal(alerts[0].rzpPaymentId, "pay_sig_fail_101");
    } finally {
      _setAnomalyHandlerForTesting(null);
    }
  });

  await t.test("6.2. alertStaffAnomaly is NOT called on successful signature verification", async () => {
    const alerts = [];
    _setAnomalyHandlerForTesting((alert) => {
      alerts.push(alert);
    });

    const rzpOrderId = "order_sig_success_102";
    const rzpPaymentId = "pay_sig_success_102";
    const validSignature = crypto
      .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
      .update(`${rzpOrderId}|${rzpPaymentId}`)
      .digest("hex");

    // Store payment intent
    await paymentIntentService.storePaymentIntent(rzpOrderId, {
      rzp_order_id: rzpOrderId,
      customer_id: 42,
      amount_in_paise: 50000,
      stock_reservation_id: "reservation_sig_success_102",
      checkout_payload: { line_items: [{ product_id: 101, quantity: 1 }] },
    });

    const rzp = getRazorpayInstance();
    const originalPaymentsFetch = rzp.payments.fetch;
    rzp.payments.fetch = async () => ({
      id: rzpPaymentId,
      order_id: rzpOrderId,
      status: "captured",
      amount: 50000,
      currency: "INR",
    });

    api.post = async () => ({ data: { id: 7777 } });
    api.get = async () => ({ data: [] });

    try {
      const res = await finalizePaymentAndCreateOrder({
        rzpOrderId,
        rzpPaymentId,
        rzpSignature: validSignature,
        expectedCustomerId: 42,
        source: "browser",
      });

      assert.equal(res.success, true);
      assert.equal(res.order_id, 7777);
      const signatureAlerts = alerts.filter((a) => a.type === "CLIENT_SIGNATURE_MISMATCH");
      assert.equal(signatureAlerts.length, 0, "alertStaffAnomaly must NOT be called on success");
    } finally {
      rzp.payments.fetch = originalPaymentsFetch;
      _setAnomalyHandlerForTesting(null);
    }
  });

  await t.test("6.3. a paid checkout that reserved the last units is not rejected by WooCommerce's held-stock response", async () => {
    const rzpOrderId = "order_last_units_103";
    const rzpPaymentId = "pay_last_units_103";
    const validSignature = crypto
      .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
      .update(`${rzpOrderId}|${rzpPaymentId}`)
      .digest("hex");

    await paymentIntentService.storePaymentIntent(rzpOrderId, {
      rzp_order_id: rzpOrderId,
      customer_id: 42,
      amount_in_paise: 50000,
      stock_reservation_id: "reservation_last_units_103",
      checkout_payload: { line_items: [{ product_id: 101, quantity: 3 }] },
    });

    const rzp = getRazorpayInstance();
    const originalPaymentsFetch = rzp.payments.fetch;
    const originalRefund = rzp.payments.refund;
    let productStockWasQueried = false;
    let orderCreated = false;
    rzp.payments.fetch = async () => ({
      id: rzpPaymentId,
      order_id: rzpOrderId,
      status: "captured",
      amount: 50000,
      currency: "INR",
    });
    rzp.payments.refund = async () => {
      throw new Error("This valid reservation must not be refunded");
    };
    api.get = async (path) => {
      if (path === "products") {
        productStockWasQueried = true;
        return { data: [{ id: 101, manage_stock: true, stock_quantity: 0, stock_status: "outofstock" }] };
      }
      return { data: [] };
    };
    api.post = async (path, payload) => {
      if (path === "orders") {
        orderCreated = true;
        assert.equal(payload.line_items[0].quantity, 3);
        return { data: { id: 7803, total: "500.00", status: "processing" } };
      }
      return { data: {} };
    };

    try {
      const result = await finalizePaymentAndCreateOrder({
        rzpOrderId,
        rzpPaymentId,
        rzpSignature: validSignature,
        expectedCustomerId: 42,
        source: "browser",
      });

      assert.equal(result.success, true);
      assert.equal(result.order_id, 7803);
      assert.equal(orderCreated, true);
      assert.equal(productStockWasQueried, false, "the own-hold-adjusted stock endpoint must not override the reservation result");
      assert.equal(stockReservationRequest?.reservation_id, "reservation_last_units_103");
    } finally {
      rzp.payments.fetch = originalPaymentsFetch;
      rzp.payments.refund = originalRefund;
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 7. VerifyPayment Status Code & String Status Resilience
  // ───────────────────────────────────────────────────────────────────────────

  await t.test("7.1. /verify endpoint returns HTTP 200 and does not crash when finalizePaymentAndCreateOrder returns { success: true, order_id: 1, status: 'processing' }", async () => {
    _setFinalizeHandlerForTesting(async () => ({
      success: true,
      order_id: 1,
      status: "processing", // string status that previously caused TypeError in res.status(...)
      orderStatus: "processing",
      message: "Payment verified successfully.",
    }));

    const req = {
      wpUserId: 42,
      body: {
        razorpay_order_id: "order_test_str_status",
        razorpay_payment_id: "pay_test_str_status",
        razorpay_signature: "sig_test_str_status",
      },
    };

    let statusCode = null;
    let responseBody = null;
    const res = {
      status(code) {
        if (typeof code !== "number" || code < 100 || code > 999) {
          throw new TypeError(`Invalid status code: "${code}". Status code must be an integer.`);
        }
        statusCode = code;
        return this;
      },
      json(body) {
        responseBody = body;
        return this;
      },
    };

    try {
      await verifyPayment(req, res);

      assert.equal(statusCode, 200, "Must return HTTP 200, not crash or return 500");
      assert.equal(responseBody?.success, true);
      assert.equal(responseBody?.order_id, 1);
    } finally {
      _setFinalizeHandlerForTesting(null);
    }
  });
});
