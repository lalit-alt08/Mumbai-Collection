import test from "node:test";
import assert from "node:assert/strict";
import axios from "axios";
import wp from "../src/services/wordpress.js";
import { createOrder } from "../src/controllers/paymentController.js";
import { acceptCheckoutTerms } from "../src/controllers/profileController.js";
import { schemas } from "../src/middlewares/requestValidation.js";
import { proxyStoreApi } from "../src/routes/storeRoutes.js";

const response = () => ({
  statusCode: 200,
  status(code) { this.statusCode = code; return this; },
  set() { return this; },
  json(body) { this.body = body; return this; },
});

test("checkout terms cannot be bypassed and do not block existing customers", async (t) => {
  const original = wp.get;
  t.after(() => { wp.get = original; });
  const req = { wpUserId: 41, body: {}, headers: {} };

  wp.get = async () => ({ data: { is_suspended: false, terms_required: true } });
  let res = response();
  await createOrder(req, res);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.code, "TERMS_ACCEPTANCE_REQUIRED");

  wp.get = async () => ({ data: { is_suspended: false, terms_required: false } });
  res = response();
  await createOrder(req, res);
  assert.notEqual(res.body.code, "TERMS_ACCEPTANCE_REQUIRED");

  wp.get = async () => ({ data: { is_suspended: false } });
  res = response();
  await createOrder(req, res);
  assert.equal(res.statusCode, 503);
});

test("acceptance is bound to the active customer and requires an explicit checkbox", async (t) => {
  assert.equal(schemas.acceptCheckoutTerms.safeParse({ accepted: false, terms_version: "2026-12-03", expected_user_id: 41 }).success, false);
  const original = axios.post;
  t.after(() => { axios.post = original; });
  let calls = 0;
  axios.post = async (_url, body, config) => {
    calls += 1;
    assert.equal(config.headers["X-Mumbai-User-ID"], "41");
    assert.deepEqual(body, { accepted: true, terms_version: "2026-12-03" });
    return { data: { success: true, terms_required: false } };
  };
  const req = { wpUserId: 41, body: { accepted: true, terms_version: "2026-12-03", expected_user_id: 42 } };
  let res = response();
  await acceptCheckoutTerms(req, res);
  assert.equal(res.statusCode, 409);
  assert.equal(calls, 0);
  req.body.expected_user_id = 41;
  res = response();
  await acceptCheckoutTerms(req, res);
  assert.equal(calls, 1);
  assert.equal(res.body.terms_required, false);
});

test("the WooCommerce checkout proxy also rejects pending acceptance", async (t) => {
  const original = wp.get;
  t.after(() => { wp.get = original; });
  let checks = 0;
  wp.get = async (url) => {
    checks += 1;
    assert.match(url, /customer-suspension\/41$/);
    return { data: { is_suspended: false, terms_required: true } };
  };
  const req = {
    method: "POST", path: "/checkout", headers: {},
    body: { payment_method: "online" },
    cookies: { mumbai_customer_auth: "session" },
    storeCustomerSession: { valid: true, userId: 41, roles: ["customer"] },
  };
  for (const path of ["/checkout", "/checkout/123"]) {
    const res = response();
    await proxyStoreApi({ ...req, path }, res);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.code, "TERMS_ACCEPTANCE_REQUIRED");
  }
  assert.equal(checks, 2);
});
