import assert from "node:assert/strict";
import test from "node:test";
import { _setRedisClientForTesting, _setRedisConfiguredForTesting } from "../src/config/redis.js";
import { getOrderDetail, invalidateOrderDetailCache } from "../src/services/orderDetailCache.js";

test("a late order read cannot restore the old status after invalidation", async (t) => {
  const values = new Map();
  const redis = {
    get: async (key) => values.get(key) ?? null,
    mget: async (...keys) => keys.map((key) => values.get(key) ?? null),
    incr: async (key) => values.set(key, String(Number(values.get(key) || 0) + 1)),
    psetex: async (key, _ttl, value) => values.set(key, value),
    publish: async () => {},
  };
  _setRedisClientForTesting(redis);
  _setRedisConfiguredForTesting(true);
  t.after(() => {
    _setRedisClientForTesting(undefined);
    _setRedisConfiguredForTesting(null);
  });

  let signalFetch;
  let finishOldFetch;
  const fetching = new Promise((resolve) => { signalFetch = resolve; });
  const oldResult = new Promise((resolve) => { finishOldFetch = resolve; });
  const orderId = 483;
  const oldRead = getOrderDetail(orderId, () => { signalFetch(); return oldResult; });
  await fetching;

  await invalidateOrderDetailCache(orderId);
  assert.equal((await getOrderDetail(orderId, async () => ({ status: "packed" }))).status, "packed");

  finishOldFetch({ status: "processing" });
  assert.equal((await oldRead).status, "processing");
  assert.equal((await getOrderDetail(orderId, () => assert.fail("Expected the fresh cached status"))).status, "packed");

  // Model an update published by another worker before this worker receives Pub/Sub.
  await redis.incr("mumbai:cache:ns_gen:v3:order");
  assert.equal((await getOrderDetail(orderId, async () => ({ status: "completed" }))).status, "completed");
});
