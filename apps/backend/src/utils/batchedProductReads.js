import { serverCache } from "./memoryCache.js";

/** Coalesce cold reads by product while preserving the caller's requested order. */
export function createBatchedProductReader({ keyPrefix, ttlMs, fetchProducts }) {
  let queue = [];

  async function flush() {
    const requests = queue;
    queue = [];
    for (let offset = 0; offset < requests.length; offset += 100) {
      const group = requests.slice(offset, offset + 100);
      try {
        const ids = [...new Set(group.map(({ id }) => id))];
        const products = await fetchProducts(ids);
        const byId = new Map(products.map((product) => [Number(product.id), product]));
        for (const request of group) request.resolve(byId.get(request.id));
      } catch (error) {
        for (const request of group) request.reject(error);
      }
    }
  }

  return async (ids) => {
    const reads = await Promise.all(ids.map((id) => serverCache.getOrFetch(
      keyPrefix + id,
      () => new Promise((resolve, reject) => {
        if (!queue.length) setImmediate(flush);
        queue.push({ id, resolve, reject });
      }),
      ttlMs
    )));
    return reads.filter(Boolean);
  };
}
