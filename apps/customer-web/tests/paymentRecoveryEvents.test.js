import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { Window } from "happy-dom";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";

test("paid edit recovery restarts exhausted status checks and the Cart action confirms the order", async t => {
  const window = new Window({ url: "https://store.test/cart" });
  const originals = new Map();
  for (const [key, value] of Object.entries({
    window, document: window.document, navigator: window.navigator, Event: window.Event,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const server = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)), configFile: false, appType: "custom",
    server: { middlewareMode: true, hmr: false },
    plugins: [{
      name: "payment-status-fixture",
      transform(source, id) {
        if (id.replaceAll("\\", "/").endsWith("/src/services/paymentService.js")) {
          return `let handler;
            let cancelHandler = () => { throw new Error('Unexpected cancellation'); };
            export const setHandler = fn => { handler = fn; };
            export const setCancelHandler = fn => { cancelHandler = fn; };
            export const checkPaymentStatus = id => handler(id);
            export const cancelPaymentOrder = id => cancelHandler(id);`;
        }
      },
    }],
  });
  let root;
  let now = Date.now();
  const clock = t.mock.method(Date, "now", () => now);
  try {
    const { createRoot } = await import("react-dom/client");
    const { usePendingPayment } = await server.ssrLoadModule("/src/components/checkout/usePendingPayment.js");
    const storage = await server.ssrLoadModule("/src/utils/checkoutIdempotency.js");
    const gateway = await server.ssrLoadModule("/src/services/paymentService.js");
    let checks = 0;
    let result = { success: false, paid: false, can_cancel: true, payment_unpaid: true };
    gateway.setHandler(async id => { assert.equal(id, "order_paid"); checks++; return result; });
    const navigations = [];
    let recovery;
    function Harness() {
      const activeOrderRef = React.useRef(null);
      const activeUserRef = React.useRef(7);
      recovery = usePendingPayment({
        user: { id: 7 }, isAuthenticated: true, activeOrderRef, activeUserRef,
        navigate: path => navigations.push(path), refreshCart: async () => {}, setError: () => {},
      });
      return null;
    }
    const host = window.document.createElement("div");
    window.document.body.append(host);
    storage.setPendingPayment({ razorpay_order_id: "order_paid" }, 7);
    root = createRoot(host);
    await act(async () => root.render(React.createElement(Harness)));
    for (let i = 0; i < 30; i++) {
      now += 4001;
      await act(async () => recovery.verifyPendingOrder("resume"));
    }
    const exhaustedChecks = checks;
    assert.equal(exhaustedChecks, 25);
    now += 4001;
    await act(async () => recovery.verifyPendingOrder("resume"));
    assert.equal(checks, exhaustedChecks, "automatic checks have stopped");
    result = { paid: true, captured: true, confirming: true };
    await act(async () => window.dispatchEvent(new window.CustomEvent(storage.PENDING_CART_EDIT_BLOCKED, {
      detail: { customerId: 7, orderId: "order_paid", recoveryChecked: true, checkStatus: true },
    })));
    assert.equal(checks, exhaustedChecks + 1, "a captured cancellation response restarts confirmation");
    assert.equal(recovery.isConfirmingOrder, true);
    result = { success: true, order_id: 88, orderStatus: "processing" };
    now += 4001;
    await act(async () => window.dispatchEvent(new window.Event(storage.PENDING_PAYMENT_STATUS_REQUESTED)));
    assert.equal(checks, exhaustedChecks + 2);
    assert.deepEqual(navigations, ["/order-success/88"]);
    assert.equal(storage.getPendingPayment(7), null);

    result = { success: false, paid: false, can_cancel: true, payment_unpaid: true };
    storage.setPendingPayment({ razorpay_order_id: "order_paid" }, 7);
    await act(async () => root.render(React.createElement(Harness, { key: "manual-restart" })));
    for (let i = 0; i < 30; i++) {
      now += 4001;
      await act(async () => recovery.verifyPendingOrder("resume"));
    }
    const beforeManual = checks;
    result = { processing: true };
    await act(async () => recovery.verifyPendingOrder("manual"));
    assert.equal(checks, beforeManual + 1);
    assert.match(recovery.pendingStatusFeedback, /Waiting for payment confirmation/);
    assert.notEqual(recovery.pollTimerRef.current, null, "manual checks restart automatic recovery");
    storage.setPendingPayment({ razorpay_order_id: "order_paid", gatewayDismissed: true }, 7);
    gateway.setCancelHandler(async () => ({ success: true, cancelled: true }));
    result = { paid: false, can_cancel: true, payment_unpaid: true };
    await act(async () => recovery.verifyPendingOrder("scheduled"));
    assert.equal(storage.getPendingPayment(7), null, "verified failure cancels a dismissed checkout");

    storage.setPendingPayment({ razorpay_order_id: "order_paid" }, 7);
    await act(async () => root.render(React.createElement(Harness, { key: "cancel-restart" })));
    assert.equal(recovery.canCancelPending, true);
    gateway.setCancelHandler(async () => ({ success: false, status: 409, code: "PAYMENT_PROCESSING" }));
    result = { processing: true };
    const beforeCancel = checks;
    await act(async () => recovery.handleCancelUnpaidCheckout());
    assert.notEqual(recovery.pollTimerRef.current, null, "failed cancellation schedules recovery");
    now += 4001;
    await act(async () => new Promise(resolve => setTimeout(resolve, 4100)));
    assert.equal(checks, beforeCancel + 1);
    assert.match(recovery.pendingStatusFeedback, /Waiting for payment confirmation/);
    result = { support_required: true };
    now += 4001;
    await act(async () => recovery.verifyPendingOrder("recovery"));
    assert.equal(recovery.pollTimerRef.current, null, "review states stop automatic polling");
  } finally {
    if (root) await act(async () => root.unmount());
    clock.mock.restore();
    await server.close();
    window.happyDOM.abort();
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});
