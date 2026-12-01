import { serverCache } from "../utils/memoryCache.js";
import { logger } from "../utils/logger.js";

const ORDER_DETAIL_TTL_MS = 90_000;
const getOrderCacheKey = (orderId) => `order:detail:${encodeURIComponent(orderId)}`;

// Read Redis on each new request when available so status updates in another
// process are visible before that process's invalidation notification arrives.
export const getOrderDetail = (orderId, fetchOrder) =>
  serverCache.getOrFetch(getOrderCacheKey(orderId), fetchOrder, ORDER_DETAIL_TTL_MS, {
    localFallbackOnly: true,
  });

export const invalidateOrderDetailCache = async (orderId) => {
  if (!orderId) return;

  const batch = serverCache.createInvalidationBatch().delete(getOrderCacheKey(orderId));
  try {
    await batch.flush();
  } catch (error) {
    logger.warn({ err: error.message }, "[Order Cache] Shared invalidation will be retried when Redis is available");
  }
};
