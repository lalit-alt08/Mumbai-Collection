import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { Window } from "happy-dom";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";

test("blocked cart edits open one shared sheet, with dismissal, cart navigation and automatic closure on resolution", async () => {
  const window = new Window({ url: "https://store.test/product/1" });
  const saved = new Map();
  for (const [key, value] of Object.entries({
    window, document: window.document, navigator: window.navigator, Event: window.Event,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const server = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)), configFile: false, appType: "custom",
    server: { middlewareMode: true, hmr: false },
    oxc: { jsx: { runtime: "automatic" } },
    plugins: [{
      name: "sheet-user-fixture",
      transform(source, id) {
        if (id.replaceAll("\\", "/").endsWith("/src/context/AuthContext.jsx")) {
          return 'export const useAuth = () => ({ user: { id: 7 } });';
        }
      },
    }],
  });
  let root;
  try {
    const { createRoot } = await import("react-dom/client");
    const { MemoryRouter, useLocation } = await import("react-router-dom");
    const { default: Sheet } = await server.ssrLoadModule("/src/components/common/PendingCheckoutSheet.jsx");
    const { usePendingCartLock } = await server.ssrLoadModule("/src/hooks/usePendingCartLock.js");
    const storage = await server.ssrLoadModule("/src/utils/checkoutIdempotency.js");
    let mutations = 0;
    function Harness() {
      const { blockCartChange } = usePendingCartLock();
      const { pathname } = useLocation();
      return React.createElement(React.Fragment, null,
        React.createElement("output", null, pathname),
        React.createElement("button", { onClick() { if (!blockCartChange()) mutations++; } }, "ADD"),
        React.createElement(Sheet));
    }
    const host = window.document.createElement("div");
    window.document.body.append(host);
    root = createRoot(host);
    const click = async text => {
      const button = [...window.document.querySelectorAll("button")].find(n => n.textContent === text);
      assert.ok(button, text);
      await act(async () => button.click());
    };
    storage.setPendingPayment({ razorpay_order_id: "first" }, 7);
    await act(async () => root.render(React.createElement(MemoryRouter, {
      initialEntries: ["/product/1"],
    }, React.createElement(Harness))));
    assert.equal(window.document.querySelector("dialog"), null, "no reminder while browsing");
    await click("ADD");
    assert.equal(mutations, 0);
    assert.equal(window.document.querySelectorAll("dialog[open]").length, 1);
    assert.equal(window.document.body.style.overflow, "hidden");
    assert.match(window.document.querySelector("dialog").textContent, /previous checkout is still open/);
    await click("Continue browsing");
    assert.equal(window.document.querySelector("dialog"), null);
    assert.equal(window.document.body.style.overflow, "");
    await click("ADD");
    await act(async () => window.document.querySelector("dialog").dispatchEvent(new window.Event("cancel", { cancelable: true })));
    assert.equal(window.document.querySelector("dialog"), null, "Escape dismissal");
    await click("ADD");
    await act(async () => storage.clearPendingPayment(7));
    assert.equal(window.document.querySelector("dialog"), null, "resolved checkout closes the sheet");
    await click("ADD");
    assert.equal(mutations, 1, "unlocked edits proceed normally");
    await act(async () => {
      storage.setPendingPayment({ razorpay_order_id: "second" }, 7);
      window.dispatchEvent(new window.CustomEvent(storage.PENDING_CART_EDIT_BLOCKED, {
        detail: { customerId: 7, orderId: "second" },
      }));
    });
    assert.equal(window.document.querySelectorAll("dialog[open]").length, 1, "first server conflict opens the sheet");
    await click("Go to cart ");
    assert.equal(host.querySelector("output").textContent, "/cart");
    assert.equal(window.document.querySelector("dialog"), null);
    await act(async () => window.dispatchEvent(new window.CustomEvent(storage.PENDING_CART_EDIT_BLOCKED, {
      detail: { customerId: 7, orderId: "second", recoveryChecked: true },
    })));
    assert.equal(window.document.querySelectorAll("dialog[open]").length, 1, "an unresolved item edit in Cart shows visible feedback");
    assert.match(window.document.querySelector("dialog").textContent, /Please don’t pay again/);
    assert.equal([...window.document.querySelectorAll("button")].some(button => button.textContent === "Go to cart "), false);
    let statusChecks = 0;
    window.addEventListener(storage.PENDING_PAYMENT_STATUS_REQUESTED, () => statusChecks++);
    await click("Check payment status");
    assert.equal(statusChecks, 1);
    assert.equal(host.querySelector("output").textContent, "/cart");
    assert.equal(window.document.querySelector("dialog"), null);
  } finally {
    if (root) await act(async () => root.unmount());
    await server.close();
    window.happyDOM.abort();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});
