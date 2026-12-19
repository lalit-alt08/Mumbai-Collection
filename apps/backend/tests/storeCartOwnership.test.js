import assert from "node:assert/strict";
import test from "node:test";
import axios from "axios";
import { _setStoreUpstreamAxiosForTesting, proxyStoreApi } from "../src/routes/storeRoutes.js";
import paymentIntentService from "../src/services/paymentIntentService.js";

const cookie = (name) => `wordpress_logged_in_test=${name}|9999999999|mock-session|mock-hmac`;
// Header-only fixture. The WooCommerce stub represents upstream signature validation.
const cartToken = (userId) => `header.${Buffer.from(JSON.stringify({ user_id: userId })).toString("base64url")}.signature`;

test("Store API forwards only cart credentials compatible with the validated customer", async (t) => {
  const customerCookie = cookie("customer");
  const guestToken = cartToken("t_guestCart123");
  const matchingToken = cartToken("4321");
  const previousAccountToken = cartToken("9876");
  t.mock.method(axios, "get", async (_url, { headers }) => {
    assert.equal(headers.Cookie, customerCookie);
    return { data: { logged_in: true, current_user_id: 4321, roles: ["customer"], session_panel: "customer" } };
  });

  let upstreamHeaders;
  _setStoreUpstreamAxiosForTesting(async ({ headers }) => {
    upstreamHeaders = headers;
    return { status: 200, headers: {}, data: { items: [] } };
  });
  t.after(() => _setStoreUpstreamAxiosForTesting());

  const call = async ({ method = "GET", path = "/cart", cookies = {}, headers = {} } = {}) => {
    upstreamHeaders = undefined;
    const response = {
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; return this; },
      setHeader() {},
    };
    await proxyStoreApi({ method, path, cookies, headers, query: {} }, response);
    return response;
  };

  const staffCookies = { mumbai_admin_auth: cookie("admin"), mumbai_employee_auth: cookie("employee") };
  const customerCookies = { ...staffCookies, mumbai_customer_auth: customerCookie };

  const guest = await call({
    method: "POST", path: "/cart/add-item", cookies: staffCookies,
    headers: { "cart-token": guestToken, cookie: cookie("raw-wordpress-cookie") },
  });
  assert.equal(guest.statusCode, 200);
  assert.deepEqual(upstreamHeaders, { "Cart-Token": guestToken });

  const guestCookie = "t_guestCart123|9999999999|9999999998|mock-hash";
  const guestRead = await call({ cookies: {
    ...staffCookies,
    wp_woocommerce_session_guest: guestCookie,
    wp_woocommerce_session_account: "4321|9999999999|9999999998|mock-hash",
  } });
  assert.equal(guestRead.statusCode, 200);
  assert.deepEqual(upstreamHeaders, { Cookie: `wp_woocommerce_session_guest=${encodeURIComponent(guestCookie)}` });

  const current = await call({ cookies: customerCookies, headers: { "cart-token": matchingToken } });
  assert.equal(current.statusCode, 200);
  assert.deepEqual(upstreamHeaders, { Cookie: customerCookie, "Cart-Token": matchingToken });

  // Guest token left over at sign-in and the old token on account switch both
  // bootstrap the cookie's cart on a read, before the frontend merges items.
  for (const oldToken of [guestToken, previousAccountToken, "malformed"]) {
    const headers = { "cart-token": oldToken, nonce: "previous-session" };
    const read = await call({ cookies: customerCookies, headers });
    assert.equal(read.statusCode, 200);
    assert.deepEqual(upstreamHeaders, { Cookie: customerCookie });

    const write = await call({ method: "POST", path: "/cart/add-item", cookies: customerCookies, headers });
    assert.equal(write.statusCode, 403);
    assert.equal(write.body.code, "CART_TOKEN_MISMATCH");
    assert.equal(upstreamHeaders, undefined);
  }

  const signedOut = await call({ cookies: staffCookies, headers: { "cart-token": matchingToken } });
  assert.equal(signedOut.statusCode, 200);
  assert.deepEqual(upstreamHeaders, {});

  const signedOutWrite = await call({
    method: "POST", path: "/cart/add-item", cookies: staffCookies, headers: { "cart-token": matchingToken },
  });
  assert.equal(signedOutWrite.statusCode, 403);
  assert.equal(upstreamHeaders, undefined);

  let pendingOrder = "orderOtherDevice";
  let checkoutBusy = false;
  let owner = null;
  t.mock.method(paymentIntentService, "acquireLock", async (key, nextOwner) => {
    assert.equal(key, "cart:4321");
    if (checkoutBusy) return false;
    owner = nextOwner;
    return true;
  });
  t.mock.method(paymentIntentService, "releaseLock", async (key, releasedOwner) => {
    assert.equal(key, "cart:4321");
    assert.equal(owner, releasedOwner);
    owner = null;
  });
  t.mock.method(paymentIntentService, "prepareCustomerCartWrite", async (id) => {
    assert.equal(id, 4321);
    assert.ok(owner);
    return pendingOrder;
  });
  const write = () => call({
    method: "POST", path: "/cart/add-item", cookies: customerCookies,
    headers: { "cart-token": matchingToken },
  });
  const blocked = await write();
  assert.equal(blocked.statusCode, 409);
  assert.equal(blocked.body.code, "PENDING_CHECKOUT");
  assert.equal(blocked.body.razorpay_order_id, pendingOrder);
  assert.equal(upstreamHeaders, undefined);
  assert.equal(owner, null);

  pendingOrder = null;
  checkoutBusy = true;
  assert.equal((await write()).body.code, "CART_UPDATE_IN_PROGRESS");
  assert.equal(upstreamHeaders, undefined);
  checkoutBusy = false;
  assert.equal((await write()).statusCode, 200);
  assert.equal(owner, null);
});
