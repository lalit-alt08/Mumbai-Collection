import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";

test("pending checkout renders while checking and when idle", async () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const server = await createServer({ root, configFile: false, server: { middlewareMode: true, hmr: false }, appType: "custom", oxc: { jsx: { runtime: "automatic" } } });
  try {
    const { CheckoutBottomBar } = await server.ssrLoadModule("/src/components/checkout/CheckoutBottomBar.jsx");
    const props = { hasActivePendingPayment: true, addresses: [], finalTotal: 2388, checkoutAction: "payment_status", paymentStep: "" };
    const idle = renderToStaticMarkup(React.createElement(CheckoutBottomBar, { ...props, checkingPendingStatus: false }));
    const backgroundCheck = renderToStaticMarkup(React.createElement(CheckoutBottomBar, { ...props, checkingPendingStatus: true }));
    assert.equal(backgroundCheck, idle, "automatic checks keep the manual action steady");
    const manualCheck = renderToStaticMarkup(React.createElement(CheckoutBottomBar, {
      ...props, checkingPendingStatus: true, manualCheckStatus: "checking", isDisabled: true,
    }));
    assert.match(manualCheck, /aria-busy="true"[^>]*><span>Verifying payment…/);
    const cooldown = renderToStaticMarkup(React.createElement(CheckoutBottomBar, {
      ...props, manualCheckStatus: "cooldown", isDisabled: true,
    }));
    assert.match(cooldown, /<button[^>]*\sdisabled=""[^>]*><span>Check payment status/);
    assert.match(idle, /Check payment status/);
    assert.match(idle, /Payment pending/);
    assert.doesNotMatch(idle, /checkout-pending-desc|Cancel checkout|Try Paying Again/);
    const cancellable = renderToStaticMarkup(React.createElement(CheckoutBottomBar, { ...props, canCancelPending: true }));
    assert.match(cancellable, /Cancel checkout/);
    const retryable = renderToStaticMarkup(React.createElement(CheckoutBottomBar, { ...props, checkoutAction: "payment_retry", isPaymentUnpaid: true, canCancelPending: true }));
    assert.match(retryable, /Try Paying Again/);
    assert.match(retryable, /Cancel checkout/);
    assert.match(retryable, /Check payment status/);
    assert.match(retryable, /Cancel this checkout to edit your cart/);
    const recoveryOnly = renderToStaticMarkup(React.createElement(CheckoutBottomBar, {
      ...props, finalTotal: 0, isPaymentUnpaid: true, canCancelPending: true, recoveryOnly: true,
      addresses: [{ type: "home" }], selectedAddress: { type: "home" },
    }));
    assert.match(recoveryOnly, /Check payment status/);
    assert.match(recoveryOnly, /Cancel checkout/);
    assert.doesNotMatch(recoveryOnly, /Try Paying Again|Try paying again below/);
    assert.doesNotMatch(recoveryOnly, /Delivering to|No delivery address|TOTAL|₹|\bChange\b/);
    const normal = renderToStaticMarkup(React.createElement(CheckoutBottomBar, {
      ...props, hasActivePendingPayment: false, checkoutAction: "checkout", selectedAddress: { type: "home" },
    }));
    assert.match(normal, /Delivering to Home/);
    assert.match(normal, /TOTAL/);
    const confirming = renderToStaticMarkup(React.createElement(CheckoutBottomBar, { ...props, isConfirmingOrder: true, canCancelPending: false }));
    assert.match(confirming, /Payment received · Confirming your order/);
    assert.doesNotMatch(confirming, /Cancel checkout/);
    const refundPending = renderToStaticMarkup(React.createElement(CheckoutBottomBar, { ...props, isRefundPending: true, pendingStatusFeedback: "Refund pending — confirming your refund with Razorpay.", canCancelPending: false }));
    assert.match(refundPending, /Refund pending/);
    assert.doesNotMatch(refundPending, /Cancel checkout/);

    const { CustomerPendingPaymentBanner } = await server.ssrLoadModule("/src/components/orders/CustomerPendingPaymentBanner.jsx");
    const processingOrder = renderToStaticMarkup(React.createElement(CustomerPendingPaymentBanner, {
      pendingPayment: { razorpay_order_id: "order_pending" }, paymentState: "processing",
    }));
    assert.match(processingOrder, /Payment pending/);
    assert.match(processingOrder, /Check payment/);
    assert.match(processingOrder, /Waiting for payment confirmation/);
    assert.doesNotMatch(processingOrder, /Cancel checkout|Try Paying/);
    const processingCart = renderToStaticMarkup(React.createElement(CheckoutBottomBar, {
      ...props, pendingStatusFeedback: "Waiting for payment confirmation. This can take a few minutes. Please don’t pay again.",
    }));
    assert.match(processingCart, /Waiting for payment confirmation/);
    assert.doesNotMatch(processingCart, /Cancel checkout|Try Paying Again/);
  } finally {
    await server.close();
  }
});

test("cart item edits are disabled throughout payment recovery", async () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const server = await createServer({ root, configFile: false, server: { middlewareMode: true, hmr: false }, appType: "custom", oxc: { jsx: { runtime: "automatic" } } });
  try {
    const { default: CartItem } = await server.ssrLoadModule("/src/components/cart/CartItem.jsx");
    const item = { key: "last", name: "Test product", quantity: 1, prices: { price: 1000 } };
    const locked = renderToStaticMarkup(React.createElement(CartItem, { item, editsLocked: true }));
    const unlocked = renderToStaticMarkup(React.createElement(CartItem, { item }));
    const outOfStock = renderToStaticMarkup(React.createElement(CartItem, { item: { ...item, availableStock: 0 }, editsLocked: true }));
    const disabledButtons = /<button[^>]*\sdisabled=""/g;
    assert.equal((locked.match(disabledButtons) || []).length, 2);
    assert.equal((unlocked.match(disabledButtons) || []).length, 0);
    assert.equal((outOfStock.match(disabledButtons) || []).length, 3);
  } finally {
    await server.close();
  }
});
