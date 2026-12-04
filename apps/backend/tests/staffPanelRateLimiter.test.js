import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import { _setRedisClientForTesting } from "../src/config/redis.js";
import {
  staffAccountLimiter,
  staffBulkLimiter,
  staffPanelIpLimiter,
  staffReportLimiter,
  staffStreamLimiter,
} from "../src/middlewares/rateLimiter.js";

before(() => _setRedisClientForTesting(null));
after(() => _setRedisClientForTesting(undefined));

const run = async (limiter, req) => {
  const res = {
    headers: {},
    set(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; },
  };
  await limiter(req, res, () => { res.statusCode = 200; });
  return res;
};

const useBudget = async (limiter, req, count) => {
  for (let i = 0; i < count; i += 1) assert.equal((await run(limiter, req)).statusCode, 200);
  const blocked = await run(limiter, req);
  assert.equal(blocked.statusCode, 429);
  assert.ok(blocked.body.retryAfter > 0);
  assert.equal(blocked.headers["Retry-After"], String(blocked.body.retryAfter));
};

test("staff IP limits apply without a session and isolate panel and IP budgets", async () => {
  const req = { baseUrl: "/api/admin", ip: "192.0.2.2" };
  await useBudget(staffPanelIpLimiter, req, 600);
  assert.equal((await run(staffPanelIpLimiter, { ...req, baseUrl: "/API/ADMIN" })).statusCode, 429);
  assert.equal((await run(staffPanelIpLimiter, { ...req, baseUrl: "/api/employee" })).statusCode, 200);
  assert.equal((await run(staffPanelIpLimiter, { ...req, ip: "192.0.2.3" })).statusCode, 200);
});

test("staff read and write budgets track the authorized account across IP changes", async () => {
  const req = { baseUrl: "/api/employee", wpUserId: 21, method: "GET", ip: "192.0.2.2" };
  await useBudget(staffAccountLimiter, req, 180);
  assert.equal((await run(staffAccountLimiter, { ...req, ip: "192.0.2.3", method: "HEAD" })).statusCode, 429);
  assert.equal((await run(staffAccountLimiter, { ...req, wpUserId: 22 })).statusCode, 200);
  await useBudget(staffAccountLimiter, { ...req, method: "PATCH" }, 60);
});

test("bulk actions, reports and stream reconnects each have their own budget", async () => {
  const req = { baseUrl: "/api/employee", wpUserId: 23, method: "GET" };
  await useBudget(staffStreamLimiter, req, 20);
  await useBudget(staffBulkLimiter, { ...req, method: "POST" }, 12);
  await useBudget(staffReportLimiter, { ...req, baseUrl: "/api/admin" }, 20);
  assert.equal((await run(staffAccountLimiter, req)).statusCode, 200);
});
