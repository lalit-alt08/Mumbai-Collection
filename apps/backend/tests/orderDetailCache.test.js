import assert from "node:assert/strict";
import test from "node:test";
import { _setRedisClientForTesting, _setRedisConfiguredForTesting } from "../src/config/redis.js";
import { getOrderDetail, invalidateOrderDetailCache } from "../src/services/orderDetailCache.js";
import { MemoryCache } from "../src/utils/memoryCache.js";

const orderGenerationKey = (orderId) => `mumbai:cache:ns_gen:v3:order:detail:${orderId}`;

function mockRedis(t) {
  const values = new Map();
  const redis = {
    get: async (key) => values.get(key) ?? null,
    mget: async (...keys) => keys.map((key) => values.get(key) ?? null),
    incr: async (key) => values.set(key, String(Number(values.get(key) || 0) + 1)),
    psetex: async (key, _ttl, value) => values.set(key, value),
    set: async (key, value, mode, ttl, condition) => {
      assert.equal(mode, "PX");
      assert.ok(ttl > 0);
      if (condition === "NX" && values.has(key)) return null;
      values.set(key, value);
      return "OK";
    },
    publish: async () => {},
  };
  _setRedisClientForTesting(redis);
  _setRedisConfiguredForTesting(true);
  t.after(() => {
    _setRedisClientForTesting(undefined);
    _setRedisConfiguredForTesting(null);
  });
  return { redis, values };
}

test("a late order read cannot restore the old status after invalidation", async (t) => {
  const { redis } = mockRedis(t);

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
  await redis.set(orderGenerationKey(orderId), "remote-generation", "PX", 300_000);
  assert.equal((await getOrderDetail(orderId, async () => ({ status: "completed" }))).status, "completed");
});

test("invalidating an order preserves cached and in-flight reads for other orders", async (t) => {
  mockRedis(t);
  await getOrderDetail(202, async () => ({ status: "packed" }));

  let signalFetch;
  let finishFetch;
  const fetching = new Promise((resolve) => { signalFetch = resolve; });
  const result = new Promise((resolve) => { finishFetch = resolve; });
  const pendingRead = getOrderDetail(303, () => { signalFetch(); return result; });
  await fetching;

  await invalidateOrderDetailCache(101);
  finishFetch({ status: "processing" });
  await pendingRead;

  const unexpectedFetch = () => assert.fail("Expected order details cached across unrelated invalidation");
  assert.equal((await getOrderDetail(202, unexpectedFetch)).status, "packed");
  assert.equal((await getOrderDetail(303, unexpectedFetch)).status, "processing");
});

test("an expired order generation does not make an older cached entry readable", async (t) => {
  const { values } = mockRedis(t);
  const orderId = 404;
  await getOrderDetail(orderId, async () => ({ status: "processing" }));
  const originalGeneration = values.get(orderGenerationKey(orderId));
  values.delete(orderGenerationKey(orderId));

  assert.equal((await getOrderDetail(orderId, async () => ({ status: "packed" }))).status, "packed");
  assert.notEqual(values.get(orderGenerationKey(orderId)), originalGeneration);
});

test("a tracking request after another worker invalidates the order skips its old in-flight read", async (t) => {
  const { redis } = mockRedis(t);
  const reader = new MemoryCache({
    redisProvider: () => redis,
    subscriberProvider: () => null,
    persistencePath: null,
  });
  const orderId = 505;
  const read = (fetchOrder) => reader.getOrFetch(`order:detail:${orderId}`, fetchOrder, 90_000, {
    localFallbackOnly: true,
  });

  let startOldRead;
  let finishOldRead;
  const oldReadStarted = new Promise((resolve) => { startOldRead = resolve; });
  const oldSnapshot = new Promise((resolve) => { finishOldRead = resolve; });
  const oldRead = read(() => {
    startOldRead();
    return oldSnapshot;
  });
  await oldReadStarted;
  await invalidateOrderDetailCache(orderId);

  let freshReads = 0;
  const fetchFresh = async () => {
    freshReads++;
    return { status: "out-for-delivery" };
  };
  const freshRequests = [read(fetchFresh), read(fetchFresh)];
  finishOldRead({ status: "packed" });

  assert.equal((await oldRead).status, "packed");
  assert.deepEqual((await Promise.all(freshRequests)).map((order) => order.status), [
    "out-for-delivery",
    "out-for-delivery",
  ]);
  assert.equal(freshReads, 1);
  assert.equal((await read(() => assert.fail("Expected the new status to stay cached"))).status, "out-for-delivery");
});

test("customer order-list invalidation refreshes every page for that customer only", async (t) => {
  const { redis } = mockRedis(t);
  const worker = () => new MemoryCache({
    redisProvider: () => redis,
    subscriberProvider: () => null,
    persistencePath: null,
  });
  const writer = worker();
  const customerA = "customer:orders:101:";
  const customerB = "customer:orders:102:";
  const pages = [customerA + "p1", customerA + "p2", customerB + "p1"];
  for (const key of pages) await writer.getOrFetch(key, async () => "old snapshot");

  const change = writer.createInvalidationBatch();
  change.invalidatePrefix(customerA);
  await change.flush();

  const reader = worker();
  for (const key of pages.slice(0, 2)) {
    assert.equal(await reader.getOrFetch(key, async () => "new snapshot"), "new snapshot");
  }
  assert.equal(await reader.getOrFetch(pages[2], () => assert.fail("Unrelated Redis entry was evicted")), "old snapshot");

  const reset = writer.createInvalidationBatch();
  reset.invalidatePrefix("customer:orders:");
  await reset.flush();
  assert.equal(await worker().getOrFetch(pages[2], async () => "after broad invalidation"), "after broad invalidation");
});
