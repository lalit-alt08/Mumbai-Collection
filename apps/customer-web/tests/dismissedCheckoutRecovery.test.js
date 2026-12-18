import axios from "axios";
import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { Window } from "happy-dom";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";

test("dismissed checkout recovery cancels only verified unpaid attempts and preserves newer checkout identities", async () => {
  const window = new Window({ url: "https://store.test/cart" });
  Object.defineProperty(window.document, "hidden", { configurable: true, value: false });
  Object.defineProperty(window.navigator, "onLine", { configurable: true, value: true });
  const saved = new Map();
  for (const [key, value] of Object.entries({
    window, document: window.document, navigator: window.navigator,
    Event: window.Event, IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const server = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false, appType: "custom",
    server: { middlewareMode: true, hmr: false },

  });
  let root;
  const originalAdapter = axios.defaults.adapter;
  let currentMock;
  axios.defaults.adapter = async config => ({
    data: await (config.url.includes("/cancel") ? currentMock.cancel() : currentMock.check()),
    status: 200, statusText: "OK", headers: {}, config,
  });
  try {
    const { createRoot } = await import("react-dom/client");
    const { usePendingPayment } = await server.ssrLoadModule("/src/components/checkout/usePendingPayment.js");
    const storage = await server.ssrLoadModule("/src/utils/checkoutIdempotency.js");
    const mock = {}; currentMock = mock;
    const host = window.document.createElement("div");
    window.document.body.append(host);
    for (const mode of ["unpaid", "processing", "confirmed", "rejected", "replaced", "payment_delayed"]) {
      const old = { razorpay_order_id: "old", gatewayDismissed: true };
      storage.setPendingPayment(old, 7);
      let recovery, cancellations = 0, navigations = 0;
      const activeOrderRef = { current: "old" };
      const activeUserRef = { current: 7 };
      mock.check = async () => mode === "confirmed"
        ? { success: true, order_id: 20 }
        : mode === "processing" ? { processing: true }
        : { payment_unpaid: true, can_cancel: true, paid: false };
      mock.cancel = async () => {
        cancellations++;
        if (mode === "replaced") {
          storage.setPendingPayment({ razorpay_order_id: "new" }, 7);
          activeOrderRef.current = "new";
        }
        if (mode === "rejected") return { success: false, status: 409 };
        if (mode === "payment_delayed") return { success: false, code: "PAYMENT_REVIEW_REQUIRED", support_required: true };
        return { success: true, cancelled: true };
      };
      function Harness() {
        recovery = usePendingPayment({
          user: { id: 7 }, isAuthenticated: true,
          activeUserRef, activeOrderRef, idempotencyKeyRef: { current: "key" },
          refreshCart: async () => {}, setError() {}, setUnconfirmedQuote() {},
          navigate() { navigations++; },
        });
        return null;
      }
      root = createRoot(host);
      await act(async () => root.render(React.createElement(Harness)));
      const pending = storage.getPendingPayment(7);
      assert.equal(cancellations, ["unpaid", "rejected", "replaced", "payment_delayed"].includes(mode) ? 1 : 0, mode);
      assert.equal(Boolean(pending), ["processing", "rejected", "replaced", "payment_delayed"].includes(mode), mode);
      assert.equal(navigations, mode === "confirmed" ? 1 : 0, mode);
      if (mode === "replaced") assert.equal(pending.razorpay_order_id, "new");
      if (mode === "payment_delayed") {
        assert.equal(pending.support_required, true);
        assert.equal(recovery.isPaymentUnpaid, false);
        assert.equal(recovery.canCancelPending, false);
        await act(async () => recovery.handleRetryPayment());
        assert.equal(cancellations, 1, "payment flagged as delayed cannot be cancelled or retried");
      }
      if (mode === "processing" || mode === "rejected") assert.ok(recovery.pollTimerRef.current, "bounded retry scheduled");
      if (mode === "processing") {
        mock.check = async () => ({ payment_unpaid: true, can_cancel: true, paid: false });
        await act(async () => recovery.verifyPendingOrder("scheduled"));
        assert.equal(cancellations, 1, "later unpaid response triggers safe cancellation");
        assert.equal(storage.getPendingPayment(7), null, "cart unlocks after confirmed cancellation");
      }
      await act(async () => root.unmount());
      root = null;
      storage.clearPendingPayment(7);
    }
  } finally {
    if (root) await act(async () => root.unmount());
    axios.defaults.adapter = originalAdapter;
    await server.close();
    window.happyDOM.abort();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});
