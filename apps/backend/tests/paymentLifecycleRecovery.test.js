import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import service, { _setWpClientForTesting } from '../src/services/paymentIntentService.js';
import { finalizePaymentAndCreateOrder, checkPaymentStatus, cancelPaymentOrder, handleWebhook } from '../src/controllers/paymentController.js';
import { runPaymentReconciliation } from '../src/services/reconciliationService.js';
import { refundRazorpayPayment, _setRazorpayInstanceForTesting } from '../src/services/razorpayService.js';
import { _setAnomalyHandlerForTesting } from '../src/services/alertService.js';
import storeHours from '../src/services/storeHoursService.js';
import api from '../src/config/woocommerce.js';
import { serverCache } from '../src/utils/memoryCache.js';
import { startBackgroundWorkers, stopBackgroundWorkers } from '../src/server.js';
import { stopAlertWorker } from '../src/services/alertOutbox.js';

test('Payment lifecycle recovery regressions (mock gateways; no money or HTTP server)', async t => {
  const originals = { ...service };
  const oldGet = api.get, oldPut = api.put, oldPost = api.post, oldHours = storeHours.getStoreStatus;
  let intent, order, creations, refunds, released, gateway, batches, locks;
  const response = () => ({ statusCode: 200, body: null, status(n) { this.statusCode=n; return this; }, json(body) { this.body=body; return this; } });
  t.beforeEach(() => {
    Object.assign(service, originals);
    serverCache.clear();
    intent = { rzp_order_id: 'order_lifecycle', customer_id: 7, status: 'created', amount_in_paise: 54000, created_at: Date.now(),
      stock_reservation_id: 'stock-token-123', checkout_payload: { customer_id: 7, line_items: [{ product_id: 9, quantity: 2 }] } };
    order=null; creations=0; refunds=0; released=0; batches=[]; locks=new Map();
    service.acquireLock=async (key, owner) => { if (locks.has(key) && locks.get(key)!==owner) return false; locks.set(key,owner); return true; };
    service.releaseLock=async (key,owner) => { if (locks.get(key)===owner) locks.delete(key); return true; };
    service.getPaymentIntent=async () => ({ ...intent });
    service.findWcOrderByRazorpayOrderId=async () => order;
    service.hasNewerCheckout=async () => false;
    service.reserveCheckoutStock=async () => ({ success:true });
    service.releaseCheckoutStock=async () => { released++; return true; };
    service.clearCustomerWcCart=async () => true;
    service.updatePaymentIntentStatus=async p => {
      if (p.fromStatus && p.fromStatus!==intent.status) return false;
      if (p.toStatus==='paid' && !intent.first_paid_at) intent.first_paid_at=new Date().toISOString().slice(0,19).replace('T',' ');
      intent.status=p.toStatus;
      if (p.rzpPaymentId) intent.rzp_payment_id=p.rzpPaymentId;
      if (p.incrementAttempts) intent.attempts=(intent.attempts||0)+1;
      if (p.errorReason) intent.error_reason=p.errorReason;
      if (p.refundId) intent.refund_id=p.refundId;
      return true;
    };
    service.createPaidOrder=async () => { creations++; order={ id:88, customer_id:7, total:'540.00', status:'processing' }; return { data:order }; };
    service.fetchReconciliationList=async p => { batches.push(p); return { intents:[{ rzp_order_id:'order_lifecycle', status:intent.status }], hasMore:false }; };
    service.fetchOrphanWebhookEvents=async () => ({ count:0, orphans:[] });
    gateway={ payments: {
      fetch:async () => ({ id:'pay_lifecycle', order_id:'order_lifecycle', status:'captured', amount:54000, currency:'INR', amount_refunded:0 }),
      fetchMultipleRefund:async () => ({ items:[] }),
      refund:async () => { refunds++; return { id:'refund_lifecycle', amount:54000, status:'pending' }; },
    }, orders:{ fetch:async () => ({ id: 'order_lifecycle', status:'created',amount_paid:0 }), fetchPayments:async () => ({ items:[{ id:'pay_lifecycle',status:'captured' }] }) } };
    _setRazorpayInstanceForTesting(gateway);
    _setWpClientForTesting({ post:async () => ({ data:{ success:true,updated:true } }) });
    _setAnomalyHandlerForTesting(async () => ({ success:true, queued:true }));
    storeHours.getStoreStatus=async () => ({ is_open:true });
    api.get=async () => ({ data:order || { status:'processing' } });
    api.put=async () => ({ data:{} }); api.post=async () => ({ data:{} });
    process.env.RAZORPAY_WEBHOOK_SECRET='test_webhook_secret';
  });
  t.after(() => {
    Object.assign(service,originals); api.get=oldGet; api.put=oldPut; api.post=oldPost; storeHours.getStoreStatus=oldHours;
    _setRazorpayInstanceForTesting(null); _setWpClientForTesting(null); _setAnomalyHandlerForTesting(null);
  });
  const finalize = () => finalizePaymentAndCreateOrder({ rzpOrderId:'order_lifecycle',rzpPaymentId:'pay_lifecycle',expectedCustomerId:7 });
  const sendEvent = async body => {
    const raw=JSON.stringify(body), res=response();
    await handleWebhook({ body,rawBody:raw,headers:{ 'x-razorpay-signature':crypto.createHmac('sha256',process.env.RAZORPAY_WEBHOOK_SECRET).update(raw).digest('hex'), 'x-razorpay-event-id':crypto.randomUUID() } },res);
    await new Promise(resolve=>setTimeout(resolve,25));
    return res;
  };
  await t.test('refund recovery blocks fulfillment even when stock is available',async () => {
    for (const status of ['refund_pending','refund_failed','refund_escalated']) {
      intent.status=status;
      const result=await finalize();
      assert.equal(result.terminal,true); assert.equal(creations,0); assert.equal(refunds,0);
    }
  });
  await t.test("frequent unpaid sweeps retain urgent priority and skip broad WooCommerce scans", async () => {
    const queries = [];
    const updates = [];
    intent.created_at = Date.now() - 11 * 60 * 1000;
    service.fetchReconciliationList = async ({ statusGroup }) => {
      queries.push(statusGroup);
      return { intents: statusGroup === 'unpaid' ? [{ ...intent, next_retry_at: null }] : [], hasMore: false };
    };
    service.fetchUnfulfilledRazorpayOrders = async () => assert.fail('Broad scans must be skipped');
    service.fetchOrphanWebhookEvents = async () => assert.fail('Orphan scans must be skipped');
    const update = service.updatePaymentIntentStatus;
    service.updatePaymentIntentStatus = async p => { updates.push(p); return update(p); };
    gateway.orders.fetchPayments = async () => ({ items: [] });
    await runPaymentReconciliation({ urgentOnly: true });
    assert.deepEqual(queries, ['urgent']);
    queries.length = 0;
    await runPaymentReconciliation({ urgentOnly: true, includeUnpaid: true });
    assert.deepEqual(queries, ['urgent', 'unpaid']);
    assert.ok(updates[0].nextRetrySeconds >= 239 && updates[0].nextRetrySeconds <= 240);
    assert.equal(updates[0].errorReason, undefined, 'pre-expiry checks do not grow abandoned backoff');
    assert.equal(intent.status, 'created');
    intent.created_at = Date.now() - 16 * 60 * 1000;
    await runPaymentReconciliation({ urgentOnly: true, includeUnpaid: true });
    assert.equal(intent.status, 'cancelled');
    assert.equal(released, 1);
  });
  await t.test("the worker runs urgent, unpaid and broad sweeps on their separate cadences", async context => {
    const intervals = [];
    const queries = [];
    let broadScans = 0;
    let now = Date.now();
    const start = now;
    context.mock.method(Date, 'now', () => now);
    context.mock.method(globalThis, 'setInterval', (callback, milliseconds) => {
      const timer = { callback, milliseconds, unref() {} };
      intervals.push(timer);
      return timer;
    });
    context.mock.method(globalThis, 'setTimeout', () => ({ unref() {} }));
    context.mock.method(globalThis, 'clearInterval', () => {});
    context.mock.method(globalThis, 'clearTimeout', () => {});
    service.fetchReconciliationList = async ({ statusGroup }) => {
      queries.push(statusGroup);
      return { intents: [], hasMore: false };
    };
    service.fetchUnfulfilledRazorpayOrders = async () => { broadScans++; return []; };
    try {
      startBackgroundWorkers();
      const periodic = intervals.find(timer => timer.milliseconds === 120000);
      assert.ok(periodic);
      for (const minute of [2, 4, 6, 8, 10]) {
        queries.length = 0;
        now = start + minute * 60000;
        await periodic.callback();
        assert.deepEqual(queries, [2, 6].includes(minute) ? ['urgent'] : ['urgent', 'unpaid']);
        if (minute < 10) assert.equal(broadScans, 0);
      }
      assert.equal(broadScans, 1);
    } finally {
      stopBackgroundWorkers();
      await stopAlertWorker();
      context.mock.restoreAll();
    }
  });
  await t.test("a created or authorised gateway attempt retains short checks after checkout expiry", async () => {
    intent.created_at = Date.now() - 20 * 60 * 1000;
    const updates = [];
    service.fetchReconciliationList = async ({ statusGroup }) => ({
      intents: statusGroup === 'unpaid' ? [{ ...intent, next_retry_at: null, error_reason: 'UNPAID_POLLS:4' }] : [], hasMore: false,
    });
    service.updatePaymentIntentStatus = async p => { updates.push(p); return true; };
    for (const status of ['created', 'authorized']) {
      gateway.orders.fetchPayments = async () => ({ items: [{ status }] });
      await runPaymentReconciliation({ urgentOnly: true, includeUnpaid: true });
      assert.equal(updates.at(-1).nextRetrySeconds, 120);
      assert.equal(updates.at(-1).errorReason, undefined);
      assert.equal(intent.status, 'created');
      assert.equal(released, 0);
    }
  });
  await t.test("admin recovery closes a confirmed unpaid checkout and preserves an authorised one", async () => {
    service.recordManualPaymentRecovery = async () => {};
    intent.status = "reconciliation_escalated";
    intent.error_reason = "GATEWAY_LOOKUP_FAILURES:3";
    gateway.orders.fetch = async () => ({ id: intent.rzp_order_id, status: "attempted", amount_paid: 0 });
    gateway.orders.fetchPayments = async () => ({ items: [{ status: "authorized" }] });
    const manualRetry = { rzpOrderId: intent.rzp_order_id, adminId: 21 };
    const blocked = await runPaymentReconciliation({ manualRetry });
    assert.equal(blocked.errorCount, 1);
    assert.equal(intent.status, "reconciliation_escalated");
    assert.equal(released, 0);

    gateway.orders.fetchPayments = async () => ({ items: [{ status: "failed" }] });
    const recovered = await runPaymentReconciliation({ manualRetry });
    assert.equal(recovered.errorCount, 0);
    assert.equal(intent.status, "cancelled");
    assert.equal(released, 1);
  });
  await t.test("background recovery closes an old unpaid checkout only after checking again under lease", async () => {
    intent.created_at = Date.now() - 9 * 86400000;
    service.fetchReconciliationList = async ({ statusGroup }) => ({
      intents: statusGroup === "unpaid" ? [{ ...intent }] : [], hasMore: false,
    });
    service.fetchUnfulfilledRazorpayOrders = async () => [];
    gateway.orders.fetch = async () => ({ id: intent.rzp_order_id, status: "attempted", amount_paid: 0 });
    let reads = 0;
    gateway.orders.fetchPayments = async () => ({ items: ++reads === 2 ? [{ status: "authorized" }] : [] });
    await runPaymentReconciliation();
    assert.equal(intent.status, "created");
    assert.equal(released, 0);
    await runPaymentReconciliation();
    assert.equal(intent.status, "cancelled");
    assert.equal(released, 1);
  });
  await t.test("amount mismatch retry requires a full gateway refund and matching refunded store order", async () => {
    Object.assign(intent, { status: "amount_mismatch", wc_order_id: 88, rzp_payment_id: "pay_lifecycle", captured_amount_paise: 54000 });
    order = { id: 88, customer_id: 7, status: "refunded" };
    const manualRetry = { rzpOrderId: intent.rzp_order_id, adminId: 21 };
    service.recordManualPaymentRecovery = async () => {};
    gateway.orders.fetchPayments = async () => ({ items: [{ id: intent.rzp_payment_id, status: "refunded" }] });
    const payment = { id: intent.rzp_payment_id, order_id: intent.rzp_order_id, status: "refunded", amount: 54000, amount_refunded: 100 };
    gateway.payments.fetch = async () => payment;
    await runPaymentReconciliation({ manualRetry });
    assert.equal(intent.status, "amount_mismatch");
    payment.amount_refunded = 54000;
    await runPaymentReconciliation({ manualRetry });
    assert.equal(intent.status, "refunded");
    assert.equal(refunds, 0);
    assert.equal(creations, 0);
  });
  await t.test("completed order cleanup retries only cart work after an upstream failure", async () => {
    Object.assign(intent, { status: "order_created", wc_order_id: 88, next_retry_at: "2026-01-01 00:00:00", cart_snapshot: [{ key: "pen", quantity: 1 }] });
    service.fetchReconciliationList = async ({ statusGroup }) => ({
      intents: statusGroup === "unpaid" ? [{ ...intent, user_id: 7 }] : [], hasMore: false,
    });
    service.fetchUnfulfilledRazorpayOrders = async () => [];
    let clears = 0;
    service.clearCustomerWcCart = async (userId, snapshot, id) => {
      assert.equal(locks.has("cart:7"), true);
      assert.equal(userId, 7);
      assert.deepEqual(snapshot, intent.cart_snapshot);
      assert.equal(id, intent.rzp_order_id);
      return ++clears > 1;
    };
    await runPaymentReconciliation();
    await runPaymentReconciliation();
    assert.equal(clears, 2);
    assert.equal(intent.status, "order_created");
    assert.equal(refunds, 0);
    assert.equal(creations, 0);
  });
  await t.test("a linked order lookup failure blocks automatic order creation and refunds", async () => {
    intent.status = "paid";
    intent.wc_order_id = 88;
    api.get = async () => ({ data: null });
    const result = await finalize();
    assert.equal(result.status, 503);
    assert.equal(creations, 0);
    assert.equal(refunds, 0);
    api.get = async () => { throw Object.assign(new Error("WooCommerce unavailable"), { response: { status: 503 } }); };
    const res = response();
    await checkPaymentStatus({ body: { razorpay_order_id: intent.rzp_order_id }, user: { id: 7 } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.confirming, true);
    assert.equal(res.body.paid, true);
    assert.equal(creations, 0);
    assert.equal(refunds, 0);
  });
  await t.test("reconciliation records a full refund before order creation when the webhook was missed", async () => {
    gateway.orders.fetchPayments = async () => ({ items: [{ id: "pay_lifecycle", status: "refunded" }] });
    gateway.payments.fetch = async () => ({
      id: "pay_lifecycle", order_id: "order_lifecycle", amount: 54000, amount_refunded: 54000, status: "refunded",
    });
    const result = await runPaymentReconciliation({ olderThanMinutes: 0 });
    assert.equal(result.refundsConfirmed, 1);
    assert.equal(intent.status, "refunded");
    assert.equal(refunds, 0, "Recovery must never submit a second refund");
    assert.equal(creations, 0);
  });
  await t.test('reconciler uses the shared financial-total guard',async () => {
    service.createPaidOrder=async () => { creations++; return { data:{ id:88,total:'600.00' } }; };
    await runPaymentReconciliation({ olderThanMinutes:0 });
    assert.equal(creations,1); assert.equal(intent.status,'amount_mismatch');
  });
  await t.test('webhook failure preserves paid recovery instead of orphaning it',async () => {
    service.createPaidOrder=async () => { throw new Error('WooCommerce temporarily down'); };
    await sendEvent({ event:'payment.captured',payload:{ payment:{ entity:{ id:'pay_lifecycle',order_id:'order_lifecycle' } } } });
    assert.equal(intent.status,'paid');
  });
  await t.test('pagination follows stable cursors without offset or watermark',async () => {
    service.fetchReconciliationList=async p => {
      batches.push(p);
      return { intents:[{ rzp_order_id:p.cursor ? 'order_b' : 'order_a',status:'created' }],hasMore:!p.cursor,nextCursor:'order_a' };
    };
    gateway.orders.fetchPayments=async () => ({ items:[] });
    const result=await runPaymentReconciliation();
    assert.equal(result.processed,2); assert.equal(batches[1].cursor,'order_a'); assert.equal(batches[1].page,undefined);
  });
  await t.test('a gateway pending refund is observed without submitting another refund',async () => {
    gateway.payments.fetchMultipleRefund=async () => ({ items:[{ id:'refund_existing',status:'pending',amount:54000 }] });
    const result=await refundRazorpayPayment({ paymentId:'pay_lifecycle',amountInPaise:54000 });
    assert.equal(result.existing_pending,true); assert.equal(refunds,0);
  });
  await t.test('intentional partial refund does not enroll the remaining balance for refund',async () => {
    intent.status='order_created';
    gateway.payments.fetch=async () => ({ id:'pay_lifecycle',order_id:'order_lifecycle',amount:54000,amount_refunded:1000,refund_status:'partial' });
    await sendEvent({ event:'refund.processed',payload:{ refund:{ entity:{ id:'refund_partial',payment_id:'pay_lifecycle' } } } });
    assert.equal(intent.status,'order_created'); assert.equal(refunds,0);
  });
  await t.test('gateway outage during cancellation retains stock and recoverable state',async () => {
    gateway.orders.fetch=async () => { throw new Error('gateway unavailable'); };
    const res=response();
    await cancelPaymentOrder({ body:{ razorpay_order_id:'order_lifecycle' },user:{ id:7 } },res);
    assert.equal(res.statusCode,503); assert.equal(intent.status,'created'); assert.equal(released,0);
  });
  await t.test("first-tap cancellation requires explicit zero payment and no matching store order", async () => {
    const cancel = async () => {
      const res = response();
      await cancelPaymentOrder({ body: { razorpay_order_id: intent.rzp_order_id }, user: { id: 7 } }, res);
      return res;
    };
    gateway.orders.fetchPayments = async () => ({ items: [] });
    for (const invalid of [null, {}, { id: 'order_other', status: 'created', amount_paid: 0 },
      { id: intent.rzp_order_id, status: 'created' },
      { id: intent.rzp_order_id, status: 'paid', amount_paid: 54000 }]) {
      gateway.orders.fetch = async () => invalid;
      assert.equal((await cancel()).statusCode, 409);
      assert.equal(intent.status, 'created');
      assert.equal(released, 0);
    }
    gateway.orders.fetch = async () => ({ id: intent.rzp_order_id, status: 'attempted', amount_paid: 0 });
    order = { id: 88, status: 'on-hold', customer_id: 7 };
    assert.equal((await cancel()).statusCode, 409);
    assert.equal(released, 0);
    order = null;
    const originalLookup = service.findWcOrderByRazorpayOrderId;
    service.findWcOrderByRazorpayOrderId = async () => { throw new Error('WooCommerce unavailable'); };
    assert.equal((await cancel()).statusCode, 503);
    assert.equal(intent.status, 'created');
    service.findWcOrderByRazorpayOrderId = originalLookup;
    gateway.orders.fetchPayments = async () => ({ items: [{ status: 'authorized' }] });
    assert.equal((await cancel()).statusCode, 409);
    assert.equal(intent.status, 'created');
    gateway.orders.fetchPayments = async () => ({ items: [{ status: 'failed' }] });
    assert.equal((await cancel()).body.cancelled, true);
    assert.equal(intent.status, 'cancelled');
    assert.equal(released, 1);
  });
  await t.test('late capture after cancellation is finalized by reconciliation',async () => {
    intent.status='cancelled';
    await runPaymentReconciliation({ olderThanMinutes:0 });
    assert.equal(creations,1); assert.equal(intent.status,'order_created');
  });
  await t.test("a late capture on a superseded checkout is refunded once without creating an order", async () => {
    intent.status = "cancelled";
    service.hasNewerCheckout = async (id) => {
      assert.equal(id, intent.rzp_order_id);
      assert.equal(locks.has("cart:7"), true);
      return true;
    };
    service.reserveCheckoutStock = async () => assert.fail("A superseded checkout must not reserve stock");
    service.clearCustomerWcCart = async () => assert.fail("A superseded checkout must not clear the cart");
    const result = await finalize();
    assert.equal(result.code, "SUPERSEDED_CHECKOUT");
    assert.equal(intent.status, "refund_pending");
    assert.equal(creations, 0);
    assert.equal(refunds, 1);
    await finalize();
    assert.equal(refunds, 1);
  });
  await t.test("uncertain supersession keeps a cancelled capture recoverable", async () => {
    intent.status = "cancelled";
    service.hasNewerCheckout = async () => { throw new Error("Checkout history unavailable"); };
    const result = await finalize();
    assert.equal(result.confirming, true);
    assert.equal(intent.status, "cancelled");
    assert.equal(creations, 0);
    assert.equal(refunds, 0);
  });
  await t.test('a retry deadline does not reset when updated_at changes',async () => {
    intent.status='paid'; intent.rzp_payment_id='pay_lifecycle';
    intent.first_paid_at=new Date(Date.now()-20*60000).toISOString().slice(0,19).replace('T',' ');
    intent.updated_at=new Date().toISOString();
    const alerts = [];
    _setAnomalyHandlerForTesting(async (alert) => { alerts.push(alert); return { success: true }; });
    const result=await finalize();
    assert.equal(creations,0); assert.equal(refunds,1); assert.equal(result.refunded,false); assert.equal(intent.status,'refund_pending');
    assert.equal(result.code, 'FINALIZATION_TIMEOUT');
    assert.match(result.message, /refund has been initiated/i);
    assert.equal(intent.refund_id, 'refund_lifecycle');
    assert.equal(alerts.find((alert) => alert.type === 'AUTO_REFUND_INITIATED').details.reason, 'FINALIZATION_TIMEOUT');

    gateway.payments.fetch = async () => ({
      id: 'pay_lifecycle', order_id: 'order_lifecycle', amount: 54000, amount_refunded: 54000, refund_status: 'full',
    });
    await runPaymentReconciliation({ urgentOnly: true });
    assert.equal(intent.status, 'refunded');
    assert.equal(refunds, 1, 'recorded settlement never submits a second refund');
    assert.equal(alerts.filter((alert) => alert.type === 'FULL_REFUND_PROCESSED').length, 1);
    assert.deepEqual(batches.map((batch) => batch.statusGroup), ['urgent']);
  });
  await t.test('an unconfirmed refund submission reports pending without claiming initiation', async () => {
    intent.status = 'paid';
    intent.first_paid_at = new Date(Date.now() - 20 * 60000).toISOString().slice(0, 19).replace('T', ' ');
    gateway.payments.refund = async () => { throw new Error('Gateway unavailable'); };
    const result = await finalize();
    assert.equal(intent.status, 'refund_failed');
    assert.equal(result.refund_status, 'pending');
    assert.doesNotMatch(result.message, /initiated|processed/);
  });
  await t.test('manual retry audits the attempt and preserves an existing order', async () => {
    const attempts = [];
    service.recordManualPaymentRecovery = async (action) => { attempts.push(action); };
    intent.status = 'refund_escalated';
    intent.rzp_payment_id = 'pay_lifecycle';
    intent.error_reason = 'Refund recovery attempt 3: Gateway unreachable';
    order = { id: 88, status: 'processing' };
    const manualRetry = { rzpOrderId: 'order_lifecycle', adminId: 21 };
    const result = await runPaymentReconciliation({ manualRetry });
    assert.deepEqual(attempts, [manualRetry]);
    assert.equal(result.errorCount, 1);
    assert.equal(refunds, 0);
    assert.equal(intent.status, 'refund_escalated');
    assert.equal(batches.length, 0);

    order = null;
    const safeRetry = await runPaymentReconciliation({ manualRetry });
    assert.equal(safeRetry.errorCount, 0);
    assert.equal(refunds, 1);
    assert.equal(intent.status, 'refund_pending');
  });
  await t.test('manual retry resumes a paused gateway lookup after fresh capture verification', async () => {
    service.recordManualPaymentRecovery = async () => {};
    intent.status = 'reconciliation_escalated';
    intent.error_reason = 'GATEWAY_LOOKUP_FAILURES:3 | Gateway unreachable';
    await runPaymentReconciliation({ manualRetry: { rzpOrderId: 'order_lifecycle', adminId: 21 } });
    assert.equal(creations, 1);
    assert.equal(intent.status, 'order_created');
  });
  await t.test('manual retry stops when the database link references an order the lookup cannot verify', async () => {
    service.recordManualPaymentRecovery = async () => {};
    intent.status = 'paid';
    intent.wc_order_id = 88;
    order = null;
    const result = await runPaymentReconciliation({ manualRetry: { rzpOrderId: 'order_lifecycle', adminId: 21 } });
    assert.equal(result.errorCount, 1);
    assert.equal(creations, 0);
    assert.equal(refunds, 0);
  });
  await t.test('a first recovered capture gets an order attempt even if gateway payment is older',async () => {
    gateway.payments.fetch=async () => ({ id:'pay_lifecycle',order_id:'order_lifecycle',status:'captured',amount:54000,currency:'INR',created_at:Math.floor(Date.now()/1000)-3600 });
    await runPaymentReconciliation({ olderThanMinutes:0 });
    assert.equal(creations,1); assert.equal(refunds,0);
  });
  await t.test('failed durable paid transition prevents WooCommerce creation',async () => {
    service.updatePaymentIntentStatus=async () => false;
    const result=await finalize();
    assert.equal(result.status,503); assert.equal(creations,0);
  });
  await t.test('browser and reconciler competing for one payment create only one order',async () => {
    let entered, finish;
    const started=new Promise(resolve=>{ entered=resolve; });
    const gate=new Promise(resolve=>{ finish=resolve; });
    service.createPaidOrder=async () => {
      entered(); await gate; creations++;
      order={ id:88,total:'540.00',customer_id:7,status:'processing' };
      return { data:order };
    };
    const browser=finalize();
    await started;
    const concurrent=await finalizePaymentAndCreateOrder({ rzpOrderId:'order_lifecycle',rzpPaymentId:'pay_lifecycle',source:'reconciler' });
    assert.equal(concurrent.status,409);
    finish(); await browser;
    assert.equal(creations,1);
  });
  await t.test('uncertain WooCommerce lookup never permits a duplicate creation',async () => {
    service.findWcOrderByRazorpayOrderId=async () => { throw new Error('lookup unavailable'); };
    const result = await finalize();
    assert.equal(result.confirming, true);
    assert.equal(result.status, 503);
    assert.equal(creations,0); assert.equal(locks.size,0);
  });
  await t.test('finalization bypasses stale process memory for payment state',async () => {
    service.getPaymentIntent=async (_id, options) => {
      assert.equal(options?.fresh,true);
      return { ...intent,status:'refund_pending' };
    };
    assert.equal((await finalize()).terminal,true);
    assert.equal(creations,0);
  });
  await t.test('a partial manual refund before order creation requires review',async () => {
    gateway.payments.fetch=async () => ({ id:'pay_lifecycle',order_id:'order_lifecycle',status:'captured',amount:54000,currency:'INR',amount_refunded:1000,refund_status:'partial' });
    await finalize();
    assert.equal(intent.status,'refund_escalated'); assert.equal(creations,0); assert.equal(refunds,0);
  });
  await t.test('invalid gateway payment lookups count toward the refund retry limit',async () => {
    intent.status='refund_pending'; intent.rzp_payment_id='pay_lifecycle';
    gateway.payments.fetch=async () => { throw { statusCode:400,error:{ code:'BAD_REQUEST_ERROR',description:'The id provided does not exist' } }; };
    for (let attempt=1;attempt<=3;attempt++) {
      const result=await runPaymentReconciliation();
      assert.equal(result.errorCount,1);
      assert.match(result.errors[0].error,/id provided does not exist/);
      assert.equal(result.errors[0].status,400);
      assert.equal(intent.attempts,attempt);
    }
    assert.equal(intent.status,'refund_escalated');
    assert.equal(refunds,0); assert.equal(creations,0);
  });
  await t.test('an already exhausted refund is escalated before another gateway request',async () => {
    intent.status='refund_failed'; intent.attempts=36;
    let lookups=0;
    gateway.payments.fetch=async () => { lookups++; throw new Error('Gateway unavailable'); };
    const result=await runPaymentReconciliation();
    assert.equal(intent.status,'refund_escalated');
    assert.equal(result.escalated,1); assert.equal(lookups,0); assert.equal(refunds,0);
  });
  await t.test('failed payment discovery pauses for review without initiating refunds',async () => {
    gateway.orders.fetchPayments=async () => { throw { statusCode:404,error:{ code:'BAD_REQUEST_ERROR',description:'Order not found' } }; };
    for (let attempt=0;attempt<3;attempt++) await runPaymentReconciliation();
    assert.equal(intent.status,'reconciliation_escalated');
    assert.equal(intent.attempts,3); assert.equal(refunds,0); assert.equal(creations,0);
    const result=await finalize();
    assert.equal(result.terminal,true); assert.equal(result.support_required,true);
    const res=response();
    await cancelPaymentOrder({ body:{ razorpay_order_id:'order_lifecycle' },user:{ id:7 } },res);
    assert.equal(res.statusCode,409); assert.equal(released,0);
  });
  await t.test('a failed escalation write does not falsely report an escalated payment',async () => {
    intent.status='refund_failed'; intent.attempts=36;
    service.updatePaymentIntentStatus=async () => false;
    const result=await runPaymentReconciliation();
    assert.equal(intent.status,'refund_failed'); assert.equal(result.escalated,0);
    assert.equal(result.errorCount,1); assert.equal(refunds,0);
  });
  await t.test('previous WooCommerce failures do not consume the gateway lookup limit',async () => {
    intent.status='paid'; intent.attempts=10; intent.error_reason='WooCommerce temporarily unavailable';
    intent.first_paid_at=new Date().toISOString().slice(0,19).replace('T',' ');
    await runPaymentReconciliation();
    assert.equal(intent.status,'order_created'); assert.equal(creations,1); assert.equal(refunds,0);
  });
  await t.test('orphan refund webhook is replayed cleanly into refunded intent and order',async () => {
    intent.status='order_created';
    intent.wc_order_id=88;
    order={ id:88, customer_id:7, total:'540.00', status:'processing' };
    const webhookStatuses=[];
    service.fetchReconciliationList=async () => ({ intents:[], hasMore:false });
    service.updateWebhookEventStatus=async p => { webhookStatuses.push(p); return true; };
    service.fetchOrphanWebhookEvents=async () => ({
      count:1,
      orphans:[{
        event_id:'evt_orphan_refund_replay',
        event_type:'refund.processed',
        rzp_order_id:'order_lifecycle',
        rzp_payment_id:'pay_lifecycle',
        status:'orphan',
        raw_payload:JSON.stringify({ payload:{ refund:{ entity:{ id:'rfnd_replay_1', payment_id:'pay_lifecycle' } } } }),
      }],
    });
    gateway.payments.fetch=async () => ({
      id:'pay_lifecycle', order_id:'order_lifecycle', status:'refunded', amount:54000, amount_refunded:54000, refund_status:'full',
    });
    let putBody=null;
    api.put=async (_url, body) => { putBody=body; return { data:{ id:88, status:'refunded' } }; };
    const res=await runPaymentReconciliation();
    assert.equal(res.orphanRefundsRecovered, 1);
    assert.equal(res.errorCount, 0);
    assert.equal(intent.status, 'refunded');
    assert.equal(putBody?.status, 'refunded');
    assert.deepEqual(webhookStatuses, [{ eventId:'evt_orphan_refund_replay', status:'processed' }]);
  });
  await t.test('unrecoverable orphan refund webhook escalates after 3 reconciliation attempts',async () => {
    const webhookStatuses=[];
    const alerts=[];
    service.fetchReconciliationList=async () => ({ intents:[], hasMore:false });
    service.getPaymentIntent=async () => null;
    service.updateWebhookEventStatus=async p => { webhookStatuses.push(p); return true; };
    service.fetchOrphanWebhookEvents=async () => ({
      count:1,
      orphans:[{
        event_id:'evt_orphan_refund_perm_fail',
        event_type:'refund.processed',
        rzp_order_id:'order_missing',
        rzp_payment_id:'pay_missing',
        status:'orphan',
        raw_payload:null,
      }],
    });
    gateway.payments.fetch=async () => ({ id:'pay_missing', order_id:'order_missing', amount:54000, amount_refunded:54000, refund_status:'full' });
    _setAnomalyHandlerForTesting(async payload => { alerts.push(payload); return { success:true, queued:true }; });
    await runPaymentReconciliation();
    await runPaymentReconciliation();
    const third=await runPaymentReconciliation();
    assert.equal(third.escalated, 1);
    assert.deepEqual(webhookStatuses, [{ eventId:'evt_orphan_refund_perm_fail', status:'failed' }]);
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].type, 'ORPHAN_REFUND_WEBHOOK_ESCALATED');
  });
  await t.test('refund status write failure is not reported as recovered',async () => {
    intent.status='order_created'; intent.wc_order_id=88;
    order={ id:88, status:'processing' };
    service.fetchReconciliationList=async () => ({ intents:[], hasMore:false });
    service.fetchOrphanWebhookEvents=async () => ({ orphans:[{
      event_id:'evt_failed_status_write', event_type:'refund.processed', rzp_order_id:'order_lifecycle', rzp_payment_id:'pay_lifecycle',
    }], nextCursor:null });
    let allowStatusWrite=false, notes=0;
    service.updateWebhookEventStatus=async () => allowStatusWrite;
    api.put=async () => { order.status='refunded'; return { data:order }; };
    api.post=async () => { notes++; return { data:{} }; };
    gateway.payments.fetch=async () => ({ id:'pay_lifecycle', order_id:'order_lifecycle', amount:54000, amount_refunded:54000, refund_status:'full' });
    const result=await runPaymentReconciliation();
    assert.equal(result.orphanRefundsRecovered,0);
    assert.equal(result.errorCount,1);
    allowStatusWrite=true;
    const retry=await runPaymentReconciliation();
    assert.equal(retry.orphanRefundsRecovered,1);
    assert.equal(notes,1);
  });
  await t.test('escalation alert failure leaves the event eligible for retry without blocking subsequent events',async () => {
    intent.status='order_created';
    intent.wc_order_id=88;
    order={ id:88, status:'processing' };
    let orphansBatch=[{
      event_id:'evt_failed_escalation_alert', event_type:'refund.processed', rzp_order_id:'order_missing', rzp_payment_id:'pay_missing',
    }];
    service.fetchReconciliationList=async () => ({ intents:[], hasMore:false });
    service.fetchOrphanWebhookEvents=async () => ({ orphans:orphansBatch, nextCursor:null });
    service.getPaymentIntent=async rzpOrderId => (rzpOrderId==='order_lifecycle' ? intent : null);
    gateway.payments.fetch=async paymentId => (
      paymentId==='pay_lifecycle'
        ? { id:'pay_lifecycle', order_id:'order_lifecycle', amount:54000, amount_refunded:54000, refund_status:'full' }
        : { id:paymentId, order_id:'order_missing', amount:54000, amount_refunded:54000, refund_status:'full' }
    );
    const statuses=[];
    service.updateWebhookEventStatus=async p => { statuses.push(p); return true; };
    _setAnomalyHandlerForTesting(async () => ({ success:false, queued:false }));
    await runPaymentReconciliation(); await runPaymentReconciliation();
    orphansBatch=[
      { event_id:'evt_failed_escalation_alert', event_type:'refund.processed', rzp_order_id:'order_missing', rzp_payment_id:'pay_missing' },
      { event_id:'evt_healthy_behind_failed', event_type:'refund.processed', rzp_order_id:'order_lifecycle', rzp_payment_id:'pay_lifecycle' },
    ];
    const failed=await runPaymentReconciliation();
    assert.equal(failed.escalated,0);
    assert.equal(failed.errorCount,1);
    assert.equal(failed.orphanRefundsRecovered,1);
    assert.equal(failed.errors[0]?.eventId,'evt_failed_escalation_alert');
    assert.deepEqual(statuses,[{ eventId:'evt_healthy_behind_failed',status:'processed' }]);
    orphansBatch=[{
      event_id:'evt_failed_escalation_alert', event_type:'refund.processed', rzp_order_id:'order_missing', rzp_payment_id:'pay_missing',
    }];
    _setAnomalyHandlerForTesting(async () => ({ success:true, queued:true }));
    const retried=await runPaymentReconciliation();
    assert.equal(retried.escalated,1);
    assert.deepEqual(statuses,[
      { eventId:'evt_healthy_behind_failed',status:'processed' },
      { eventId:'evt_failed_escalation_alert',status:'failed' },
    ]);
  });
  await t.test('refund scan continues beyond 500 unresolved events on the next run',async () => {
    service.fetchReconciliationList=async () => ({ intents:[], hasMore:false });
    const rows=Array.from({ length:501 }, (_, index) => ({
      event_id:`evt_backlog_${String(index).padStart(4,'0')}`,
      event_type:'refund.processed', rzp_payment_id:'pay_missing',
    }));
    const cursors=[];
    service.fetchOrphanWebhookEvents=async ({ cursor, refundOnly, eventGroup }) => {
      if (eventGroup==='capture') return { orphans:[], nextCursor:null };
      assert.equal(refundOnly,true);
      cursors.push(cursor);
      const start=cursor ? Number(cursor.eventId.slice(-4))+1 : 0;
      const batch=rows.slice(start,start+50);
      return { orphans:batch, nextCursor:batch.length===50 ? { createdAt:'2026-01-01 00:00:00',eventId:batch.at(-1).event_id } : null };
    };
    gateway.payments.fetch=async () => { throw new Error('Temporarily unavailable'); };
    const first=await runPaymentReconciliation();
    const second=await runPaymentReconciliation();
    assert.equal(first.processed,500);
    assert.equal(second.processed,1);
    assert.equal(cursors[10].eventId,'evt_backlog_0499');
  });

  await t.test('status checks establish an owner and share one in-flight gateway read', async () => {
    const req = (id) => ({ wpUserId: id, body: { razorpay_order_id: 'order_lifecycle' } });
    let releaseRead;
    let readStarted;
    const started = new Promise(resolve => { readStarted = resolve; });
    let gatewayReads = 0;
    gateway.orders.fetchPayments = async () => {
      gatewayReads++;
      readStarted();
      await new Promise(resolve => { releaseRead = resolve; });
      return { items: [] };
    };
    const first = response();
    const second = response();
    const other = response();
    const checking = checkPaymentStatus(req(7), first);
    await started;
    const checkingAgain = checkPaymentStatus(req(7), second);
    await checkPaymentStatus(req(8), other);
    assert.equal(other.statusCode, 404);
    releaseRead();
    await Promise.all([checking, checkingAgain]);
    assert.equal(gatewayReads, 1);
    assert.equal(first.body.payment_unpaid, true);
    assert.deepEqual(first.body, second.body);

    service.getPaymentIntent = async () => null;
    const unknown = response();
    await checkPaymentStatus(req(7), unknown);
    assert.equal(unknown.statusCode, 404);
    assert.equal(gatewayReads, 1);

    order = { id: 88, customer_id: 7, status: 'pending' };
    gateway.orders.fetchPayments = async () => ({ items: [{ status: 'created' }] });
    const legacy = response();
    await checkPaymentStatus(req(7), legacy);
    assert.equal(legacy.body.processing, true);
    assert.equal(legacy.body.can_cancel, false);

    service.getPaymentIntent = async () => ({ ...intent, customer_id: null });
    const unownedCancel = response();
    await cancelPaymentOrder(req(7), unownedCancel);
    assert.equal(unownedCancel.statusCode, 403);
    assert.equal(released, 0);
  });


});
