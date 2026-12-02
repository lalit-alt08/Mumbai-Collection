import assert from "node:assert/strict";
import test from "node:test";
import api from "../src/config/woocommerce.js";
import { invalidateProductStock, readPublicProductStock } from "../src/services/stockReadCache.js";
import { serverCache } from "../src/utils/memoryCache.js";

test("stock batches share overlapping product IDs and invalidate only affected local entries", async (t) => {
  serverCache.clear();
  t.after(() => serverCache.clear());
  const batches = [];
  t.mock.method(api, "get", async (_resource, options) => {
    const ids = options.include.split(",").map(Number);
    batches.push(ids);
    return { data: ids.map((id) => ({ id, stock_quantity: batches.length })) };
  });

  const [first, second] = await Promise.all([
    readPublicProductStock([1, 2]),
    readPublicProductStock([2, 3]),
  ]);
  assert.deepEqual(first.map(({ id }) => id), [1, 2]);
  assert.deepEqual(second.map(({ id }) => id), [2, 3]);
  assert.deepEqual(batches, [[1, 2, 3]]);

  serverCache.set("stock:enrichment:product:2", { id: 2 }, 15000);
  invalidateProductStock([2]);
  assert.equal(serverCache.get("stock:enrichment:product:2"), null);
  const fresh = await readPublicProductStock([1, 2, 3]);
  assert.deepEqual(fresh.map(({ stock_quantity }) => stock_quantity), [1, 2, 1]);
  assert.deepEqual(batches, [[1, 2, 3], [2]]);
});

test("stock invalidation prevents an older batch from refilling the cache", async (t) => {
  serverCache.clear();
  t.after(() => serverCache.clear());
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
  invalidateProductStock([11]);
  assert.equal((await readPublicProductStock([11]))[0].stock_quantity, 8);
  releaseOldRead({ data: [{ id: 11, stock_quantity: 0 }] });
  await pending;
  assert.equal((await readPublicProductStock([11]))[0].stock_quantity, 8);
  assert.equal(calls, 2);
});
