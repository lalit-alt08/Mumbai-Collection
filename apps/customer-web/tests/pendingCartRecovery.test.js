import test from "node:test";
import assert from "node:assert/strict";
import axios from "axios";
import { Window } from "happy-dom";

test("a rejected shopper edit recovers only a confirmed unpaid checkout and replays once", async t => {
  const window = new Window({ url: "https://store.test/cart" });
  const originals = new Map();
  for (const [key, value] of Object.entries({ window, document: window.document, Event: window.Event, CustomEvent: window.CustomEvent })) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  let cancellation;
  let cancellations;
  const originalAdapter = axios.defaults.adapter;
  axios.defaults.adapter = async config => {
    assert.match(config.baseURL, /\/payments$/);
    assert.equal(config.url, "/cancel");
    assert.equal(JSON.parse(config.data).razorpay_order_id, "order_old");
    cancellations++;
    return { config, status: 200, headers: {}, data: await cancellation() };
  };
  const api = await import("../src/services/storeApi.js");
  const storage = await import("../src/utils/checkoutIdempotency.js");
  const { default: safeStorage } = await import("../src/utils/safeStorage.js");
  axios.defaults.adapter = originalAdapter;
  const storeAdapter = api.storeClient.defaults.adapter;
  let writes;
  let blocked;
  let applied;
  let blockedAlways;
  let writeFailure;
  let lastReminder;
  const conflict = config => Object.assign(new Error("Checkout pending"), {
    config, response: { status: 409, data: { code: "PENDING_CHECKOUT", customer_id: 7, razorpay_order_id: "order_old" } },
  });
  const reminder = event => { blocked++; lastReminder = event.detail; };
  window.addEventListener(storage.PENDING_CART_EDIT_BLOCKED, reminder);
  t.beforeEach(() => {
    api.clearCartSession();
    safeStorage.setItem("wc_nonce", "nonce");
    storage.setPendingPayment({ razorpay_order_id: "order_old" }, 7);
    cancellations = 0;
    writes = 0;
    applied = 0;
    blocked = 0;
    lastReminder = null;
    blockedAlways = false;
    writeFailure = null;
    cancellation = async () => ({ success: true, cancelled: true });
    api.storeClient.defaults.adapter = async config => {
      writes++;
      if (writeFailure) throw Object.assign(writeFailure, { config });
      if (writes === 1 || blockedAlways) throw conflict(config);
      applied++;
      return { config, status: 200, headers: {}, data: { items: [{ id: 10, quantity: 2 }] } };
    };
  });
  try {
    for (const [name, edit] of [
      ["add", () => api.addToCart(10, 1, [], { recoverPendingCheckout: true })],
      ["quantity", () => api.updateCartItem("item", 2, { recoverPendingCheckout: true })],
      ["remove", () => api.removeCartItem("item", { recoverPendingCheckout: true })],
    ]) {
      await t.test(name, async () => {
        assert.equal((await edit()).items[0].id, 10);
        assert.equal(cancellations, 1);
        assert.equal(writes, 2);
        assert.equal(applied, 1);
        assert.equal(blocked, 0);
        assert.equal(storage.getPendingPayment(7), null);
      });
    }
    await t.test("pending, captured, unavailable and incomplete responses retain the cart lock", async () => {
      blockedAlways = true;
      for (const result of [
        { success: false, code: "PAYMENT_PROCESSING" },
        { success: false, code: "PAYMENT_ALREADY_CAPTURED" },
        { success: false, code: "CHECKOUT_ALREADY_PAID" },
        { success: false, status: 503 },
        { cancelled: true },
        { success: true, cancelled: true, support_required: true },
      ]) {
        api.invalidateCartRequests();
        cancellation = async () => result;
        await assert.rejects(api.addToCart(10, 1, [], { recoverPendingCheckout: true }), error => error.pendingCartLockHandled === true);
        assert.equal(storage.getPendingPayment(7).razorpay_order_id, "order_old");
        assert.equal(lastReminder.checkStatus, ["CHECKOUT_ALREADY_PAID", "PAYMENT_ALREADY_CAPTURED", "PAYMENT_PROCESSING"].includes(result.code));
      }
      assert.equal(applied, 0);
      assert.equal(cancellations, 6);
      assert.equal(blocked, 6);
    });
    await t.test("repeated blocked edits share a cooldown without cart, gateway or stock requests", async () => {
      blockedAlways = true;
      cancellation = async () => ({ success: false, code: "PAYMENT_PROCESSING" });
      await assert.rejects(api.addToCart(10, 1, [], { recoverPendingCheckout: true }));
      await assert.rejects(api.updateCartItem("item", 2, { recoverPendingCheckout: true }), error => error.pendingCartLockHandled);
      await assert.rejects(api.removeCartItem("item", { recoverPendingCheckout: true }), error => error.pendingCartLockHandled);
      assert.equal(writes, 1);
      assert.equal(cancellations, 1);
      const now = Date.now();
      const clock = t.mock.method(Date, "now", () => now + 4001);
      try {
        await assert.rejects(api.addToCart(10, 1, [], { recoverPendingCheckout: true }));
        assert.equal(writes, 2);
        assert.equal(cancellations, 2);
      } finally { clock.mock.restore(); }
    });
    await t.test("a cleared checkout removes the cooldown immediately", async () => {
      cancellation = async () => ({ success: false, code: "PAYMENT_PROCESSING" });
      await assert.rejects(api.addToCart(10, 1, [], { recoverPendingCheckout: true }));
      storage.clearPendingPayment(7);
      assert.equal((await api.addToCart(10, 1, [], { recoverPendingCheckout: true })).items[0].id, 10);
      assert.equal(writes, 2);
    });
    await t.test("background writes cannot cancel a checkout", async () => {
      await assert.rejects(api.addToCart(10));
      assert.equal(cancellations, 0);
      assert.equal(applied, 0);
    });
    await t.test("a background rejection still allows recovery on the first shopper tap", async () => {
      blockedAlways = true;
      cancellation = async () => ({ success: false, code: "PAYMENT_PROCESSING" });
      await assert.rejects(api.addToCart(10));
      await assert.rejects(api.addToCart(10, 1, [], { recoverPendingCheckout: true }));
      assert.equal(cancellations, 1);
      assert.equal(writes, 2);
    });
    await t.test("a second server lock stops the retry", async () => {
      blockedAlways = true;
      await assert.rejects(api.addToCart(10, 1, [], { recoverPendingCheckout: true }));
      assert.equal(writes, 2);
      assert.equal(cancellations, 1);
      assert.equal(applied, 0);
      assert.equal(storage.getPendingPayment(7).razorpay_order_id, "order_old");
    });
    await t.test("a session switch during cancellation prevents replay and storage cleanup", async () => {
      cancellation = async () => { api.clearCartSession(); return { success: true, cancelled: true }; };
      await assert.rejects(api.addToCart(10, 1, [], { recoverPendingCheckout: true }), { code: "ERR_CANCELED" });
      assert.equal(writes, 1);
      assert.equal(storage.getPendingPayment(7).razorpay_order_id, "order_old");
    });
    await t.test("a newer checkout survives cancellation of the old checkout", async () => {
      cancellation = async () => {
        storage.setPendingPayment({ razorpay_order_id: "order_new" }, 7);
        return { success: true, cancelled: true };
      };
      await assert.rejects(api.addToCart(10, 1, [], { recoverPendingCheckout: true }));
      assert.equal(writes, 1);
      assert.equal(storage.getPendingPayment(7).razorpay_order_id, "order_new");
    });
    await t.test("a lost mutation response is never replayed", async () => {
      writeFailure = Object.assign(new Error("Timed out"), { code: "ECONNABORTED" });
      await assert.rejects(api.addToCart(10, 1, [], { recoverPendingCheckout: true }));
      assert.equal(writes, 1);
      assert.equal(cancellations, 0);
    });
  } finally {
    api.storeClient.defaults.adapter = storeAdapter;
    api.clearCartSession();
    axios.defaults.adapter = originalAdapter;
    window.happyDOM.abort();
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});
