import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before, beforeEach } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

// Opt in with a disposable local Redis. Never clear the Redis from the application .env.
const redisUrl = process.env.STOCK_TEST_REDIS_URL;
if (redisUrl) assert.equal(new URL(redisUrl).hostname, "127.0.0.1");
process.env.REDIS_URL = redisUrl ?? "";
process.env.REDIS_HOST = "";
const spool = join(tmpdir(), `mumbai-stock-test-${randomUUID()}.json`);
process.env.CACHE_INVALIDATION_SPOOL_FILE = spool;

const { default: api } = await import("../src/config/woocommerce.js");
const { closeRedis, getRedisClient, isRedisSubscriberActive } = await import("../src/config/redis.js");
const { invalidateAllProductStock, invalidateProductStock, readPublicProductStock } = await import("../src/services/stockReadCache.js");
const { MemoryCache, serverCache } = await import("../src/utils/memoryCache.js");

before(async () => {
  if (!redisUrl) return;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (getRedisClient() && isRedisSubscriberActive()) {
      // Wait for the startup subscription and initial shared fence before asserting cache hits.
      await serverCache.getOrFetch("test:stock:ready", async () => true, 1);
      return;
    }
    await delay(20);
  }
  assert.fail("The disposable stock-test Redis did not become ready");
});

beforeEach(async () => serverCache.createInvalidationBatch().clear().flush());
after(async () => {
  await closeRedis();
  await rm(spool, { force: true });
});

test("stock batches share overlapping product IDs and invalidate only affected local entries", async (t) => {
  const batches = [];
  let quantity = 1;
  t.mock.method(api, "get", async (_resource, options) => {
    const ids = options.include.split(",").map(Number);
    batches.push(ids);
    return { data: ids.map((id) => ({ id, stock_quantity: quantity })) };
  });

  const [first, second] = await Promise.all([
    readPublicProductStock([1, 2]),
    readPublicProductStock([2, 3]),
  ]);
  assert.deepEqual(first.map(({ id }) => id), [1, 2]);
  assert.deepEqual(second.map(({ id }) => id), [2, 3]);
  assert.deepEqual(batches.flat().sort((a, b) => a - b), [1, 2, 3]);
  if (!redisUrl) assert.deepEqual(batches, [[1, 2, 3]]);
  const readsBeforeInvalidation = batches.length;

  quantity = 2;
  serverCache.set("stock:enrichment:product:2", { id: 2 }, 15000);
  const invalidation = serverCache.createInvalidationBatch();
  invalidateProductStock([2], invalidation);
  await invalidation.flush();
  assert.equal(serverCache.get("stock:enrichment:product:2"), null);
  const fresh = await readPublicProductStock([1, 2, 3]);
  assert.deepEqual(fresh.map(({ stock_quantity }) => stock_quantity), [1, 2, 1]);
  assert.deepEqual(batches.slice(readsBeforeInvalidation), [[2]]);
});

test("stock invalidation prevents an older batch from refilling the cache", async (t) => {
  let beginOldRead;
  const oldStarted = new Promise((resolve) => { beginOldRead = resolve; });
  let releaseOldRead;
  const oldResponse = new Promise((resolve) => { releaseOldRead = resolve; });
  let calls = 0;
  t.mock.method(api, "get", async () => {
    if (++calls === 1) {
      beginOldRead();
      return oldResponse;
    }
    return { data: [{ id: 11, stock_quantity: 8 }] };
  });

  const pending = readPublicProductStock([11]);
  await oldStarted;
  const invalidation = serverCache.createInvalidationBatch();
  invalidateProductStock([11], invalidation);
  await invalidation.flush();
  assert.equal((await readPublicProductStock([11]))[0].stock_quantity, 8);
  releaseOldRead({ data: [{ id: 11, stock_quantity: 0 }] });
  await pending;
  assert.equal((await readPublicProductStock([11]))[0].stock_quantity, 8);
  assert.equal(calls, 2);
});

function stockRedis() {
  if (redisUrl) return getRedisClient();
  const entries = new Map();
  return {
    mget: async (...keys) => keys.map((key) => entries.get(key) ?? null),
    get: async (key) => entries.get(key) ?? null,
    psetex: async (key, _ttl, value) => entries.set(key, value),
    set: async (key, value, _mode, _ttl, condition) => {
      if (condition === "NX" && entries.has(key)) return null;
      entries.set(key, value);
      return "OK";
    },
    incr: async (key) => entries.set(key, String(Number(entries.get(key) || 0) + 1)),
    publish: async () => {},
  };
}

function stockWorker(redis) {
  return new MemoryCache({
    redisProvider: () => redis,
    redisConfiguredCheck: () => true,
    redisActiveCheck: () => true,
    subscriberProvider: () => null,
    persistencePath: null,
  });
}

test("shared Redis preserves unrelated products and accepts bulk invalidation of both stock views", async () => {
  const redis = stockRedis();
  const writer = stockWorker(redis);
  const keys = ["public-stock:product:", "stock:enrichment:product:"]
    .flatMap((prefix) => [1, 2, 3].map((id) => prefix + id));
  await Promise.all(keys.map((key) => writer.getOrFetch(key, async () => "cached", 5000)));

  const exact = writer.createInvalidationBatch();
  invalidateProductStock([2], exact);
  await exact.flush();

  const coldReader = stockWorker(redis);
  assert.deepEqual(await Promise.all(keys.map((key) => coldReader.getOrFetch(key, async () => "fresh", 5000))),
    ["cached", "fresh", "cached", "cached", "fresh", "cached"]);

  const bulk = writer.createInvalidationBatch();
  invalidateAllProductStock(bulk);
  await bulk.flush();

  const afterBulk = stockWorker(redis);
  assert.deepEqual(await Promise.all(keys.map((key) => afterBulk.getOrFetch(key, async () => "after bulk", 5000))),
    keys.map(() => "after bulk"));
});

test("an in-flight stock read cannot refill Redis after another worker invalidates it", async () => {
  const redis = stockRedis();
  const writer = stockWorker(redis);
  const reader = stockWorker(redis);
  const key = "public-stock:product:20";
  let started;
  let finish;
  const oldStarted = new Promise((resolve) => { started = resolve; });
  const oldSnapshot = new Promise((resolve) => { finish = resolve; });
  const pending = reader.getOrFetch(key, () => {
    started();
    return oldSnapshot;
  }, 5000);
  await oldStarted;

  const exact = writer.createInvalidationBatch();
  invalidateProductStock([20], exact);
  await exact.flush();
  assert.equal(await reader.getOrFetch(key, async () => "fresh", 5000), "fresh");
  finish("old");
  await pending;

  const coldReader = stockWorker(redis);
  assert.equal(await coldReader.getOrFetch(key, () => assert.fail("Fresh stock should be in Redis"), 5000), "fresh");
});
