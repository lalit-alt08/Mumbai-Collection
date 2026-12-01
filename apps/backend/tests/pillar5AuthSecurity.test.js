import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import axios from "axios";

process.env.NODE_ENV = "test";
process.env.WORDPRESS_URL = process.env.WORDPRESS_URL || "http://mock-wordpress";
process.env.MUMBAI_INTERNAL_API_KEY = process.env.MUMBAI_INTERNAL_API_KEY || "test_internal_key";

import app from "../src/app.js";
import wp from "../src/services/wordpress.js";
import { _setRedisClientForTesting } from "../src/config/redis.js";
import {
  approveEmployee,
  rejectEmployee,
  updateEmployeeStatus,
  revokeEmployeeSessions,
} from "../src/controllers/adminEmployeeController.js";
import {
  requireAuth,
  invalidateUserSessionCache,
  getSessionValidation,
  setSessionCache,
  _setDurableRevocationDirectoryForTesting,
} from "../src/middlewares/authMiddleware.js";
import { isOriginAllowedForPanel } from "../src/middlewares/csrfMiddleware.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");

const makeCookie = (token) =>
  `wordpress_logged_in_test=staffuser|${Math.floor(Date.now() / 1000) + 3600}|${token}|test_hmac`;

const isolateRevocationStorage = (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "mumbai-pillar5-revocations-"));
  _setDurableRevocationDirectoryForTesting(directory);
  t.after(() => {
    _setDurableRevocationDirectoryForTesting(null);
    for (const entry of fs.readdirSync(directory)) {
      fs.rmSync(path.join(directory, entry));
    }
    fs.rmdirSync(directory);
  });
};

const createFakeRedis = () => {
  const store = new Map();
  return {
    store,
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async set(key, value) {
      store.set(key, String(value));
      return "OK";
    },
    async incr(key) {
      const next = (store.has(key) ? Number(store.get(key)) : 0) + 1;
      store.set(key, String(next));
      return next;
    },
    async expire() {
      return 1;
    },
    async mget(...keys) {
      return keys.map((k) => (store.has(k) ? store.get(k) : null));
    },
    async psetex(key, _ttl, value) {
      store.set(key, String(value));
      return "OK";
    },
    async publish() {
      return 0;
    },
    async eval(_script, _numKeys, key, target) {
      const current = store.has(key) ? Number(store.get(key)) : null;
      const targetNum = Number(target);
      if (current === null || current < targetNum) {
        store.set(key, String(targetNum));
        return targetNum;
      }
      return current;
    },
    pipeline() {
      const ops = [];
      const pipe = {
        set: (k, v) => { ops.push(() => { store.set(k, String(v)); }); return pipe; },
        del: (k) => { ops.push(() => { store.delete(k); }); return pipe; },
        exec: async () => { ops.forEach((fn) => fn()); return ops.map(() => [null, "OK"]); },
      };
      return pipe;
    },
  };
};

const runController = async (fn, { body = {}, params = {}, user = { id: 1, roles: ["administrator"] }, wpUserId = 1 } = {}) => {
  let statusCode = 200;
  let responseData = null;
  const req = { body, params, query: {}, headers: {}, cookies: {}, user, wpUserId, ip: "127.0.0.1" };
  const res = {
    status(code) { statusCode = code; return this; },
    json(data) { responseData = data; return this; },
  };
  await fn(req, res);
  return { statusCode, responseData };
};

const runAuthMiddleware = async (middleware, cookie, panel) => {
  let statusCode = 200;
  let responseData = null;
  let nextCalled = false;
  const req = {
    headers: {},
    cookies: { [`mumbai_${panel}_auth`]: cookie },
    ip: "127.0.0.1",
  };
  const res = {
    status(code) { statusCode = code; return this; },
    json(data) { responseData = data; return this; },
  };
  await middleware(req, res, () => { nextCalled = true; });
  return { statusCode, responseData, nextCalled, req };
};

test("Pillar 5 Fix #1: Staff approval and reactivation return authoritative session_version and surface incomplete revocations", async (t) => {
  isolateRevocationStorage(t);
  const wpSource = fs.readFileSync(path.join(repoRoot, "apps/wordpress-plugin/mumbai-auth.php"), "utf8");

  const approveFn = wpSource.slice(
    wpSource.indexOf("function mumbai_admin_approve_employee("),
    wpSource.indexOf("function mumbai_admin_reject_employee(")
  );
  assert.match(approveFn, /mumbai_with_user_session_lock/);
  assert.match(approveFn, /mumbai_revoke_all_user_sessions_locked/);
  assert.match(approveFn, /'session_version'\s*=>\s*\(int\)\s*\$session_version/);

  const statusFn = wpSource.slice(
    wpSource.indexOf("function mumbai_admin_update_employee_status("),
    wpSource.indexOf("function mumbai_admin_revoke_employee_sessions(")
  );
  // Both deactivated and active (reactivation) branches use lock + revoke + session_version
  assert.equal((statusFn.match(/mumbai_revoke_all_user_sessions_locked/g) || []).length, 2);
  assert.equal((statusFn.match(/'session_version'\s*=>\s*\(int\)\s*\$session_version/g) || []).length, 2);

  // 1e. mumbai_login must evaluate panel eligibility, expiration, and response roles using $current_user inside mumbai_with_user_session_lock
  const loginFn = wpSource.slice(
    wpSource.indexOf("function mumbai_login("),
    wpSource.indexOf("function mumbai_is_privileged_account(")
  );
  const lockStart = loginFn.indexOf("mumbai_with_user_session_lock");
  const panelForbiddenIdx = loginFn.indexOf("panel_forbidden");
  const cleanCacheIdx = loginFn.indexOf("clean_user_cache", lockStart);
  assert.ok(lockStart > 0 && panelForbiddenIdx > cleanCacheIdx, "panel eligibility check must run inside lock after clean_user_cache");
  assert.match(loginFn, /'roles'\s*=>\s*\$locked_roles/);

  const originalWpPost = wp.post;
  const originalAxiosGet = axios.get;
  const fakeRedis = createFakeRedis();
  const targetUserId = 90001;
  await fakeRedis.set(`sess:user_ver:${targetUserId}`, "1");
  _setRedisClientForTesting(fakeRedis);

  t.after(async () => {
    wp.post = originalWpPost;
    axios.get = originalAxiosGet;
    _setRedisClientForTesting(null);
    const { closeRedis } = await import("../src/config/redis.js");
    await closeRedis();
  });

  // 1a. WP returns authoritative session_version: 2 on approval -> Node mirrors 2 without incrementing above WP
  wp.post = async (url) => {
    if (url.includes("/approve")) {
      return { data: { success: true, status: "approved", role: "employee", user_id: targetUserId, session_version: 2 } };
    }
    if (url.includes("/status")) {
      return { data: { success: true, status: "approved", role: "employee", user_id: targetUserId, session_version: 3 } };
    }
    throw new Error(`Unexpected url ${url}`);
  };

  const approveResult = await runController(approveEmployee, {
    params: { id: String(targetUserId) },
    body: { role: "employee" },
  });
  assert.equal(approveResult.statusCode, 200);
  assert.equal(await fakeRedis.get(`sess:user_ver:${targetUserId}`), "2");

  // 1b. Fresh employee session carrying version 2 passes; stale version 1 fails
  const employeeMiddleware = requireAuth("employee");
  const cookieV2 = makeCookie(`emp_v2_${crypto.randomBytes(6).toString("hex")}`);
  axios.get = async () => ({
    data: {
      logged_in: true,
      current_user_id: targetUserId,
      roles: ["employee"],
      email: "emp@example.com",
      session_version: 2,
      session_panel: "employee",
    },
  });
  const okV2 = await runAuthMiddleware(employeeMiddleware, cookieV2, "employee");
  assert.equal(okV2.nextCalled, true);

  // Reactivation bumps to version 3
  const reactivateResult = await runController(updateEmployeeStatus, {
    params: { id: String(targetUserId) },
    body: { status: "active" },
  });
  assert.equal(reactivateResult.statusCode, 200);
  assert.equal(await fakeRedis.get(`sess:user_ver:${targetUserId}`), "3");

  const staleRes = await runAuthMiddleware(employeeMiddleware, cookieV2, "employee");
  assert.equal(staleRes.nextCalled, false);
  assert.equal(staleRes.statusCode, 401);

  // 1c. Missing session_version from WP fails closed with 503 instead of incrementing Redis above WP
  wp.post = async () => ({ data: { success: true, status: "approved", role: "employee" } });
  const missingVer = await runController(approveEmployee, {
    params: { id: String(targetUserId) },
    body: { role: "employee" },
  });
  assert.equal(missingVer.statusCode, 503);
  assert.equal(missingVer.responseData.code, "SESSION_REVOCATION_INCOMPLETE");
  assert.equal(await fakeRedis.get(`sess:user_ver:${targetUserId}`), "3");

  // 1d. Failed Redis write surfaces 503 SESSION_REVOCATION_INCOMPLETE instead of returning silent 200
  wp.post = async () => ({ data: { success: true, status: "rejected", session_version: 4 } });
  const failingRedis = {
    async eval() { throw new Error("Redis ECONNREFUSED"); },
    async set() { throw new Error("Redis ECONNREFUSED"); },
    async publish() { throw new Error("Redis ECONNREFUSED"); },
  };
  _setRedisClientForTesting(failingRedis);
  for (const fn of [rejectEmployee, revokeEmployeeSessions]) {
    const res = await runController(fn, { params: { id: String(targetUserId) }, body: { reason: "test" } });
    assert.equal(res.statusCode, 503);
    assert.equal(res.responseData.code, "SESSION_REVOCATION_INCOMPLETE");
  }
  const directFail = await invalidateUserSessionCache(targetUserId, 4);
  assert.equal(directFail.success, false);
});

test("An out-of-order staff revocation cannot lower the disk version during a Redis outage", async (t) => {
  isolateRevocationStorage(t);
  const userId = 90001;
  const originalAxiosGet = axios.get;
  let upstreamCalls = 0;
  axios.get = async () => {
    upstreamCalls++;
    throw new Error("Unexpected WordPress lookup");
  };
  _setRedisClientForTesting(null);
  t.after(() => { axios.get = originalAxiosGet; });

  assert.equal((await invalidateUserSessionCache(userId, 3)).redisPersisted, false);
  assert.equal((await invalidateUserSessionCache(userId, 2)).durablePersisted, true);

  const employeeAuth = requireAuth("employee");
  for (const version of [2, 3]) {
    const cookie = makeCookie(crypto.randomBytes(24).toString("hex"));
    setSessionCache(cookie, {
      userId,
      roles: ["employee"],
      sessionPanel: "employee",
      userVersion: version,
      timestamp: Date.now(),
      expiresAt: Date.now() + 60_000,
    });
    const result = await runAuthMiddleware(employeeAuth, cookie, "employee");
    assert.equal(result.nextCalled, version === 3);
    assert.equal(result.statusCode, version === 3 ? 200 : 401);
  }
  assert.equal(upstreamCalls, 0);
});

test("Pillar 5 Fix #2: CORS & CSRF isolate admin, employee, and customer origins across routes", async (t) => {
  const prevEnv = { ...process.env };
  process.env.NODE_ENV = "production";
  process.env.CUSTOMER_ORIGIN = "https://mumbaicollections.in";
  process.env.ADMIN_ORIGIN = "https://admin.mumbaicollections.in";
  process.env.EMPLOYEE_ORIGIN = "https://employee.mumbaicollections.in";
  process.env.ALLOWED_ORIGINS = "https://www.mumbaicollections.in";

  t.after(() => {
    process.env = prevEnv;
  });

  // Panel origin matching unit assertions
  assert.equal(isOriginAllowedForPanel("https://admin.mumbaicollections.in", "admin"), true);
  assert.equal(isOriginAllowedForPanel("https://mumbaicollections.in", "admin"), false);
  assert.equal(isOriginAllowedForPanel("https://www.mumbaicollections.in", "admin"), false);
  assert.equal(isOriginAllowedForPanel("https://employee.mumbaicollections.in", "admin"), false);

  assert.equal(isOriginAllowedForPanel("https://employee.mumbaicollections.in", "employee"), true);
  assert.equal(isOriginAllowedForPanel("https://mumbaicollections.in", "employee"), false);
  assert.equal(isOriginAllowedForPanel("https://admin.mumbaicollections.in", "employee"), false);

  assert.equal(isOriginAllowedForPanel("https://mumbaicollections.in", "customer"), true);
  assert.equal(isOriginAllowedForPanel("https://www.mumbaicollections.in", "customer"), true);
  assert.equal(isOriginAllowedForPanel("https://admin.mumbaicollections.in", "customer"), false);
  assert.equal(isOriginAllowedForPanel("https://employee.mumbaicollections.in", "customer"), false);

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;
  t.after(() => server.close());

  // Cross-origin storefront/employee attempts to /api/admin/* & /api/payments/reconcile/* must be blocked across alternate casing
  for (const attackerOrigin of ["https://mumbaicollections.in", "https://employee.mumbaicollections.in"]) {
    for (const adminPath of ["/api/admin/employees", "/API/Admin/Employees"]) {
      const getRes = await fetch(`http://127.0.0.1:${port}${adminPath}`, {
        method: "GET",
        headers: { Origin: attackerOrigin, Cookie: "mumbai_admin_auth=fake" },
      });
      assert.equal(getRes.status, 403, `Expected 403 for ${adminPath} from ${attackerOrigin}`);
      assert.equal(getRes.headers.get("access-control-allow-origin"), null);
    }

    const patchRes = await fetch(`http://127.0.0.1:${port}/API/admin/employees/10/approve`, {
      method: "PATCH",
      headers: {
        Origin: attackerOrigin,
        "Content-Type": "application/json",
        Cookie: "mumbai_admin_auth=fake",
      },
      body: JSON.stringify({ role: "employee" }),
    });
    assert.equal(patchRes.status, 403);
    assert.equal(patchRes.headers.get("access-control-allow-origin"), null);

    for (const reconcilePath of ["/api/payments/reconcile/123", "/API/Payments/Reconcile/123/"]) {
      const reconcileRes = await fetch(`http://127.0.0.1:${port}${reconcilePath}`, {
        method: "POST",
        headers: {
          Origin: attackerOrigin,
          "Content-Type": "application/json",
          Cookie: "mumbai_admin_auth=fake",
        },
        body: JSON.stringify({}),
      });
      assert.equal(reconcileRes.status, 403, `Expected 403 for ${reconcilePath} from ${attackerOrigin}`);
      assert.equal(reconcileRes.headers.get("access-control-allow-origin"), null);
    }
  }

  // Legitimate admin origin passes CORS preflight for /api/payments/reconcile/:id (even mixed casing)
  const validReconcilePreflight = await fetch(`http://127.0.0.1:${port}/API/Payments/Reconcile/123`, {
    method: "OPTIONS",
    headers: {
      Origin: "https://admin.mumbaicollections.in",
      "Access-Control-Request-Method": "POST",
    },
  });
  assert.equal(validReconcilePreflight.status, 204);
  assert.equal(validReconcilePreflight.headers.get("access-control-allow-origin"), "https://admin.mumbaicollections.in");

  // Storefront origin attempting /api/employee/* (including mixed case) read/mutation must be blocked
  const empRes = await fetch(`http://127.0.0.1:${port}/Api/Employee/Products`, {
    method: "GET",
    headers: { Origin: "https://mumbaicollections.in", Cookie: "mumbai_employee_auth=fake" },
  });
  assert.equal(empRes.status, 403);
  assert.equal(empRes.headers.get("access-control-allow-origin"), null);

  // Storefront origin targeting /api/auth/logout with admin context must be blocked (even uppercase route)
  const logoutCrossRes = await fetch(`http://127.0.0.1:${port}/API/AUTH/logout`, {
    method: "POST",
    headers: {
      Origin: "https://mumbaicollections.in",
      "Content-Type": "application/json",
      "X-Mumbai-Panel": "admin",
      Cookie: "mumbai_admin_auth=fake",
    },
    body: JSON.stringify({ context: "admin" }),
  });
  assert.equal(logoutCrossRes.status, 403);
  assert.equal(logoutCrossRes.headers.get("access-control-allow-origin"), null);

  // Legitimate admin origin targeting /api/admin/* passes CORS & CSRF checks (proceeds to auth 401 for unauthenticated cookie)
  const validAdminPreflight = await fetch(`http://127.0.0.1:${port}/api/admin/employees`, {
    method: "OPTIONS",
    headers: {
      Origin: "https://admin.mumbaicollections.in",
      "Access-Control-Request-Method": "GET",
    },
  });
  assert.equal(validAdminPreflight.status, 204);
  assert.equal(validAdminPreflight.headers.get("access-control-allow-origin"), "https://admin.mumbaicollections.in");
});

test("Pillar 5 Fix #3: Session tokens are panel-bound in WP and enforced across fresh and cached Express checks", async (t) => {
  const wpSource = fs.readFileSync(path.join(repoRoot, "apps/wordpress-plugin/mumbai-auth.php"), "utf8");
  assert.match(wpSource, /\$session\['panel'\]\s*=\s*\$normalized_panel/);
  assert.match(wpSource, /'session_panel'\s*=>\s*\$token_panel/);

  const originalAxiosGet = axios.get;
  t.after(async () => {
    axios.get = originalAxiosGet;
    const { closeRedis } = await import("../src/config/redis.js");
    await closeRedis();
  });

  // Owner cookie issued via employee panel carries session_panel: "employee"
  const employeeIssuedToken = makeCookie(`owner_emp_${crypto.randomBytes(6).toString("hex")}`);
  axios.get = async () => ({
    data: {
      logged_in: true,
      current_user_id: 1,
      roles: ["administrator"],
      email: "owner@mumbaicollections.in",
      session_version: 5,
      session_panel: "employee",
    },
  });

  // 3a. Valid on employee panel
  const empAuth = requireAuth("employee");
  const empOk = await runAuthMiddleware(empAuth, employeeIssuedToken, "employee");
  assert.equal(empOk.nextCalled, true);

  // 3b. Replaying the same owner token against admin panel fails via BOTH cache and fresh check
  const adminAuth = requireAuth("admin");
  const adminReplayCached = await runAuthMiddleware(adminAuth, employeeIssuedToken, "admin");
  assert.equal(adminReplayCached.nextCalled, false);
  assert.equal(adminReplayCached.statusCode, 403);

  const validationMismatch = await getSessionValidation(employeeIssuedToken, "admin");
  assert.equal(validationMismatch.valid, false);
  assert.equal(validationMismatch.error, "SESSION_PANEL_MISMATCH");

  // 3c. Fresh uncached cross-panel attempt also fails
  const freshEmployeeToken = makeCookie(`owner_emp_fresh_${crypto.randomBytes(6).toString("hex")}`);
  const freshReplay = await runAuthMiddleware(adminAuth, freshEmployeeToken, "admin");
  assert.equal(freshReplay.nextCalled, false);
  assert.equal(freshReplay.statusCode, 403);

  // 3d. Separate admin-bound session works on admin panel simultaneously
  const adminIssuedToken = makeCookie(`owner_adm_${crypto.randomBytes(6).toString("hex")}`);
  axios.get = async () => ({
    data: {
      logged_in: true,
      current_user_id: 1,
      roles: ["administrator"],
      email: "owner@mumbaicollections.in",
      session_version: 5,
      session_panel: "admin",
    },
  });
  const adminOk = await runAuthMiddleware(adminAuth, adminIssuedToken, "admin");
  assert.equal(adminOk.nextCalled, true);

  // 3e. Unbound (null) or absent (undefined) session_panel claims are rejected on protected panels
  for (const mePayload of [
    { logged_in: true, current_user_id: 1, roles: ["administrator"], email: "owner@mumbaicollections.in", session_version: 5, session_panel: null },
    { logged_in: true, current_user_id: 1, roles: ["administrator"], email: "owner@mumbaicollections.in", session_version: 5 },
  ]) {
    const unboundToken = makeCookie(`unbound_${crypto.randomBytes(6).toString("hex")}`);
    axios.get = async () => ({ data: mePayload });
    const unboundRes = await runAuthMiddleware(adminAuth, unboundToken, "admin");
    assert.equal(unboundRes.nextCalled, false);
    assert.equal(unboundRes.statusCode, 403);
  }

  // 3f. Concurrent getSessionValidation calls share one WP lookup while checking each caller's expectedContext independently
  const concurrentToken = makeCookie(`concurrent_${crypto.randomBytes(6).toString("hex")}`);
  let concurrentWpCalls = 0;
  axios.get = async () => {
    concurrentWpCalls += 1;
    await new Promise((r) => setTimeout(r, 20));
    return {
      data: {
        logged_in: true,
        current_user_id: 1,
        roles: ["administrator"],
        email: "owner@mumbaicollections.in",
        session_version: 6,
        session_panel: "employee",
      },
    };
  };
  const [adminConcurrentRes, employeeConcurrentRes] = await Promise.all([
    getSessionValidation(concurrentToken, "admin"),
    getSessionValidation(concurrentToken, "employee"),
  ]);
  assert.equal(concurrentWpCalls, 1, "Concurrent callers with same cookie must share one upstream WP lookup");
  assert.equal(adminConcurrentRes.valid, false);
  assert.equal(adminConcurrentRes.error, "SESSION_PANEL_MISMATCH");
  assert.equal(employeeConcurrentRes.valid, true);

  // 3g. Legacy v1 Redis cache entries (sess:auth:<hash>) without sessionPanel are ignored after v2 cache namespace cutover
  const fakeRedis = createFakeRedis();
  _setRedisClientForTesting(fakeRedis);
  t.after(() => _setRedisClientForTesting(null));
  const legacyV1Token = makeCookie(`legacy_v1_${crypto.randomBytes(6).toString("hex")}`);
  const { authCacheKey } = await (async () => {
    const { getSessionKeyHashes } = await import("../src/middlewares/authMiddleware.js");
    return getSessionKeyHashes(legacyV1Token);
  })();
  await fakeRedis.set(
    `sess:auth:${authCacheKey}`,
    JSON.stringify({
      userId: 1,
      roles: ["administrator"],
      expiresAt: Date.now() + 3600 * 1000,
      timestamp: Date.now(),
    })
  );
  // WP rejects unbound legacy token
  axios.get = async () => ({
    data: {
      logged_in: true,
      current_user_id: 1,
      roles: ["administrator"],
      session_version: 1,
      session_panel: null,
    },
  });
  const legacyRes = await runAuthMiddleware(adminAuth, legacyV1Token, "admin");
  assert.equal(legacyRes.nextCalled, false);
  assert.equal(legacyRes.statusCode, 403);
  assert.equal(fakeRedis.store.has(`sess:auth:v2:${authCacheKey}`), false);
});

test("Pillar 5 Fix #4 & #5: Failed forced logout preserves pending lock; Google-only accounts blocked from staff promotion", () => {
  const adminCtx = fs.readFileSync(path.join(repoRoot, "apps/admin-dashboard/src/context/AdminAuthContext.jsx"), "utf8");
  const empCtx = fs.readFileSync(path.join(repoRoot, "apps/employee-panel/src/context/EmployeeAuthContext.jsx"), "utf8");
  const wpSource = fs.readFileSync(path.join(repoRoot, "apps/wordpress-plugin/mumbai-auth.php"), "utf8");
  const empPage = fs.readFileSync(path.join(repoRoot, "apps/admin-dashboard/src/pages/Employees.jsx"), "utf8");

  // #4: Neither panel clears user state or returns success in catch when logout request fails (even force: true)
  const adminLogoutBody = adminCtx.slice(adminCtx.indexOf("const logout ="), adminCtx.indexOf("const isAdmin ="));
  const adminCatch = adminLogoutBody.slice(adminLogoutBody.indexOf("} catch"));
  assert.doesNotMatch(adminCatch, /setUser\(null\)/);
  assert.doesNotMatch(adminCatch, /success:\s*true/);
  assert.match(adminLogoutBody, /res\?\.cookie_cleared\s*!==\s*true/);

  const empLogoutBody = empCtx.slice(empCtx.indexOf("const logout ="), empCtx.indexOf("const isEmployee ="));
  const empCatch = empLogoutBody.slice(empLogoutBody.lastIndexOf("} catch (err)"));
  assert.doesNotMatch(empCatch, /setUser\(null\)/);
  assert.doesNotMatch(empCatch, /success:\s*true/);
  assert.match(empLogoutBody, /res\?\.cookie_cleared\s*!==\s*true/);

  // #5: WordPress blocks Google-only accounts in request access, approval, and reactivation before role mutation
  const reqAccessFn = wpSource.slice(
    wpSource.indexOf("function mumbai_admin_request_employee_access("),
    wpSource.indexOf("function mumbai_admin_approve_employee(")
  );
  const approveFn = wpSource.slice(
    wpSource.indexOf("function mumbai_admin_approve_employee("),
    wpSource.indexOf("function mumbai_admin_reject_employee(")
  );
  const statusFn = wpSource.slice(
    wpSource.indexOf("function mumbai_admin_update_employee_status("),
    wpSource.indexOf("function mumbai_admin_revoke_employee_sessions(")
  );
  assert.match(reqAccessFn, /mumbai_is_google_only_account\(\$current\)/);
  assert.match(approveFn, /mumbai_is_google_only_account\(\$user\)/);
  assert.match(statusFn, /mumbai_is_google_only_account\(\$user\)/);

  // Admin UI surfaces explanation and disables action button for Google-only targets
  assert.match(empPage, /is_google_only/);
  assert.match(empPage, /Email &amp; Password Account Required/);
});
