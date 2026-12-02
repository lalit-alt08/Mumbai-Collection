import { serverCache } from "../utils/memoryCache.js";
import { createBatchedProductReader } from "../utils/batchedProductReads.js";
import { fetchProductStockByIds } from "./productService.js";

const publicPrefix = "public-stock:product:";
const cartPrefix = "stock:enrichment:product:";

export const readPublicProductStock = createBatchedProductReader({
  keyPrefix: publicPrefix,
  ttlMs: 5000,
  fetchProducts: fetchProductStockByIds,
});

export function invalidateProductStock(ids, cache = serverCache) {
  const validIds = ids.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0);
  for (const id of new Set(validIds)) {
    cache.delete(publicPrefix + id);
    cache.delete(cartPrefix + id);
  }
}

export function invalidateAllProductStock(cache = serverCache) {
  cache.invalidatePrefix(publicPrefix);
  cache.invalidatePrefix(cartPrefix);
}
