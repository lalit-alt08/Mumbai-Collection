import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import axios from "axios";
import {
  clearSavedAddresses,
  loadSavedAddresses,
  trackSavedAddressWrite,
} from "../src/services/savedAddresses.js";

afterEach(clearSavedAddresses);

test("address reads share an in-flight request and reuse it for 30 seconds", async (t) => {
  let now = 0;
  t.mock.method(Date, "now", () => now);
  const addresses = [{ id: "home" }];
  const get = t.mock.method(axios, "get", async () => ({ data: { userId: 7, addresses } }));

  assert.deepEqual(await Promise.all([loadSavedAddresses(7), loadSavedAddresses("7")]), [addresses, addresses]);
  now = 29_999;
  assert.deepEqual(await loadSavedAddresses(7), addresses);
  assert.equal(get.mock.callCount(), 1);

  now = 30_000;
  await loadSavedAddresses(7);
  assert.equal(get.mock.callCount(), 2);
});

test("a response for a different account is rejected and legacy reads stay uncached", async (t) => {
  const get = t.mock.method(axios, "get", async () => ({ data: { userId: 9, addresses: [] } }));
  await assert.rejects(loadSavedAddresses(7), /different account/);

  get.mock.mockImplementation(async () => ({ data: { addresses: [] } }));
  assert.deepEqual(await loadSavedAddresses(7), []);
  assert.deepEqual(await loadSavedAddresses(7), []);
  assert.equal(get.mock.callCount(), 3);
});

test("account switches and address writes discard pending responses", async (t) => {
  const requests = [];
  t.mock.method(axios, "get", (_url, { signal }) => new Promise((resolve) => {
    requests.push({ resolve, signal });
  }));

  const previousAccount = loadSavedAddresses(7);
  const currentAccount = loadSavedAddresses(9);
  assert.equal(requests[0].signal.aborted, true);
  requests[0].resolve({ data: { userId: 7, addresses: [{ id: "previous" }] } });
  await assert.rejects(previousAccount, { code: "ERR_CANCELED" });

  const writeError = new Error("Response was lost");
  await assert.rejects(trackSavedAddressWrite(Promise.reject(writeError)), { message: writeError.message });
  assert.equal(requests[1].signal.aborted, true);
  requests[1].resolve({ data: { userId: 9, addresses: [{ id: "outdated" }] } });
  await assert.rejects(currentAccount, { code: "ERR_CANCELED" });

  const fresh = loadSavedAddresses(9);
  requests[2].resolve({ data: { userId: 9, addresses: [{ id: "updated" }] } });
  assert.deepEqual(await fresh, [{ id: "updated" }]);
  clearSavedAddresses();
  const next = loadSavedAddresses(9);
  requests[3].resolve({ data: { userId: 9, addresses: [] } });
  assert.deepEqual(await next, []);
});
