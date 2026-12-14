/**
 * TTL cache with local single-flight and versioned Redis entries. Invalidations
 * advance shared generations:
 * 1. Global generation (mumbai:cache:global_gen:v3): Bumped on clear() and Redis
 *    reconnect to safely invalidate all entries across all namespaces without hardcoding.
 * 2. Namespace generation (mumbai:cache:ns_gen:v3:<ns>): Bumped on targeted invalidation
 *    (e.g. invalidatePrefix("catalog:")) so catalog updates do not touch unrelated
 *    caches (orders, employee, reviews, admin, etc.).
 *    Order details and product stock use short-lived generations per entity.
 *    Stock also observes its namespace generation for bulk invalidations.
 */
import { getRedisClient, getRedisSubscriber, isRedisConfigured, isRedisActive } from "../config/redis.js";
import { logger } from "./logger.js";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, unlinkSync, mkdirSync, renameSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const defaultSpoolPath = () => {
  try {
    return process.env.CACHE_INVALIDATION_SPOOL_FILE ||
      resolve(fileURLToPath(new URL("../../var/cache-invalidation-spool.json", import.meta.url)));
  } catch {
    return null;
  }
};

const CHANNEL = "mumbai:cache:invalidate:v3";
const GLOBAL_GEN_KEY = "mumbai:cache:global_gen:v3";
const ORDER_DETAIL_NAMESPACE_PREFIX = "order:detail:";
const KEY_GENERATION_TTL_MS = 5 * 60_000;

const isOrderDetailNamespace = (value) =>
  value.startsWith(ORDER_DETAIL_NAMESPACE_PREFIX) && value.length > ORDER_DETAIL_NAMESPACE_PREFIX.length;

const isProductStockNamespace = (value) =>
  /^(?:public-stock:product:|stock:enrichment:product:)\d+$/.test(value);

const customerOrdersNamespace = (value) => value.match(/^customer:orders:[1-9][0-9]*:/)?.[0];

const usesKeyGeneration = (value) =>
  isOrderDetailNamespace(value) || isProductStockNamespace(value) || customerOrdersNamespace(value) === value;

const usesGroupGeneration = (namespace) =>
  isProductStockNamespace(namespace) || customerOrdersNamespace(namespace) === namespace;

const getGroupNamespace = (str = "") => {
  if (!str) return "global";
  const idx = str.indexOf(":");
  return idx > 0 ? str.slice(0, idx).toLowerCase() : (str.toLowerCase() || "global");
};

const getNamespace = (key = "") =>
  customerOrdersNamespace(key) || (usesKeyGeneration(key) ? key : getGroupNamespace(key));

const getInvalidationNamespace = (type, value) =>
  type === "prefix" && isProductStockNamespace(value) ? getGroupNamespace(value) : getNamespace(value);

const getNsGenKey = (namespace) => `mumbai:cache:ns_gen:v3:${namespace}`;

const getRedisGenerations = async (redis, ns) => {
  if (!redis) return ["0", "0"];
  const namespaceKey = getNsGenKey(ns);
  const hasGroupGeneration = usesGroupGeneration(ns);
  const keys = [GLOBAL_GEN_KEY, namespaceKey];
  if (hasGroupGeneration) keys.push(getNsGenKey(getGroupNamespace(ns)));
  let [globalGen, nsGen, groupGen] = await redis.mget(...keys);
  if (usesKeyGeneration(ns) && nsGen === null) {
    // A fresh token prevents a slow read from reusing an expired generation.
    await redis.set(namespaceKey, randomUUID(), "PX", KEY_GENERATION_TTL_MS, "NX");
    [globalGen, nsGen, groupGen] = await redis.mget(...keys);
    if (nsGen === null) throw new Error("Cache key generation is unavailable");
  }
  if (hasGroupGeneration) return [globalGen || "0", `${groupGen || "0"}.${nsGen}`];
  return [globalGen || "0", nsGen || "0"];
};

const advanceRedisGeneration = async (redis, type, value) => {
  if (type === "clear") return redis.incr(GLOBAL_GEN_KEY);
  const ns = getInvalidationNamespace(type, value);
  if (usesKeyGeneration(ns)) {
    return redis.set(getNsGenKey(ns), randomUUID(), "PX", KEY_GENERATION_TTL_MS);
  }
  return redis.incr(getNsGenKey(ns));
};

const makeRedisKey = (globalGen, ns, nsGen, key) =>
  `mumbai:cache:v3:g${globalGen}:${ns}:n${nsGen}:${key}`;

export class InvalidationBatch {
  constructor(cache) {
    this.cache = cache;
    this.operations = [];
    this.errors = [];
    this.settled = false;
  }

  delete(key) {
    this.cache._invalidate("key", key, this);
    return this;
  }

  invalidatePrefix(prefix) {
    this.cache._invalidate("prefix", prefix, this);
    return this;
  }

  clear() {
    this.cache._invalidate("clear", "", this);
    return this;
  }

  async flush() {
    if (this.settled) {
      throw new Error("InvalidationBatch has already been flushed");
    }
    this.settled = true;
    await Promise.all(this.operations.map((p) => p.catch(() => {})));

    const redisConfigured = isRedisConfigured();
    const redisActive = isRedisActive();

    if (this.errors.length > 0) {
      const firstError = this.errors[0];
      const count = this.errors.length;
      const err = new Error(
        `Distributed cache invalidation failed for ${count} operation(s): ${firstError.message}`
      );
      err.cause = firstError;
      err.localInvalidated = true;
      err.distributedInvalidated = false;
      err.degraded = true;
      throw err;
    }

    return {
      localInvalidated: true,
      distributedInvalidated: redisConfigured && redisActive,
      degraded: false,
    };
  }
}

export class MemoryCache {
  constructor({
    defaultTtlMs = 60000,
    maxSize = 1000,
    redisProvider = getRedisClient,
    subscriberProvider = getRedisSubscriber,
    redisConfiguredCheck = isRedisConfigured,
    redisActiveCheck = isRedisActive,
    generationReader = getRedisGenerations,
    persistencePath = defaultSpoolPath(),
    fenceOnStart = false,
  } = {}) {
    this.defaultTtlMs = defaultTtlMs;
    this.maxSize = maxSize;
    this.redisProvider = redisProvider;
    this.redisConfiguredCheck = redisConfiguredCheck;
    this.redisActiveCheck = redisActiveCheck;
    this.generationReader = generationReader;
    this.persistencePath = persistencePath;
    this.store = new Map();
    this.inFlight = new Map();
    this.inFlightKeyGenerations = new WeakMap();
    this.source = randomUUID();
    this.revision = 0;
    this.pendingInvalidations = Promise.resolve();
    this.pendingInvalidationErrors = [];
    this.failedInvalidations = new Set();
    this.invalidationVersions = new Map();
    this.inFlightFlush = null;

    this._loadPersistedFailedInvalidations();
    // A fresh process cannot know whether a previous process lost an outage
    // queue. Fence all shared entries before allowing this process to read them.
    if (fenceOnStart && this.redisConfiguredCheck()) this._queueFailedInvalidation("clear", "");

    const sub = subscriberProvider();
    if (sub) {
      // Register pub/sub invalidation message handler once to prevent stacked duplicate listeners on reconnect
      sub.on("message", (channel, message) => {
        if (channel !== CHANNEL) return;
        try {
          const { source, type, value } = JSON.parse(message);
          if (source === this.source) return;
          this._invalidateLocal(type, value);
        } catch (err) {
          logger.warn({ err: err.message }, "Error processing cache invalidation message");
        }
      });

      const subscribe = async () => {
        try {
          await sub.subscribe(CHANNEL);
          // On reconnection, clear local in-memory cache to recover from any mutations missed while disconnected
          this._invalidateLocal("clear");
          await this._flushFailedInvalidations();
        } catch (err) {
          logger.warn({ err: err.message }, "Cache subscription unavailable");
        }
      };
      sub.on("ready", subscribe);
      if (sub.status === "ready") void subscribe();
    }
    setInterval(() => {
      const now = Date.now();
      for (const [key, entry] of this.store) if (entry.expiresAt <= now) this.store.delete(key);
    }, 30000).unref();
  }

  _persistFailedInvalidations() {
    if (!this.persistencePath) return;
    try {
      if (this.failedInvalidations.size === 0) {
        if (existsSync(this.persistencePath)) {
          unlinkSync(this.persistencePath);
        }
      } else {
        const dir = dirname(this.persistencePath);
        if (!existsSync(dir)) {
          mkdirSync(dir, { recursive: true, mode: 0o700 });
        }
        const data = JSON.stringify(Array.from(this.failedInvalidations));
        const tempPath = `${this.persistencePath}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
        writeFileSync(tempPath, data, "utf8");
        renameSync(tempPath, this.persistencePath);
      }
    } catch (err) {
      logger.error({ err: err.message }, "Could not persist pending invalidations; shared cache remains fenced");
    }
  }

  _loadPersistedFailedInvalidations() {
    if (!this.persistencePath) return;
    try {
      if (existsSync(this.persistencePath)) {
        const raw = readFileSync(this.persistencePath, "utf8");
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) throw new Error("Invalid cache invalidation spool format");
        for (const item of parsed) {
          const entry = JSON.parse(item);
          if (!["clear", "key", "prefix"].includes(entry.type) || typeof entry.value !== "string") {
            throw new Error("Invalid cache invalidation spool entry");
          }
          this.failedInvalidations.add(item);
        }
      }
    } catch (err) {
      logger.error({ err: err.message }, "Could not read pending cache invalidations; shared cache will be globally fenced");
      this.failedInvalidations.add(JSON.stringify({ type: "clear", value: "" }));
    }
  }

  _queueFailedInvalidation(type, value) {
    const item = JSON.stringify({ type, value });
    this.failedInvalidations.add(item);
    this.invalidationVersions.set(item, (this.invalidationVersions.get(item) || 0) + 1);
    this._persistFailedInvalidations();
  }

  _isKeyAffected(key) {
    if (this.failedInvalidations.size === 0) return false;
    const targetNs = getNamespace(key);
    for (const item of this.failedInvalidations) {
      try {
        const { type, value } = JSON.parse(item);
        if (type === "clear") return true;
        if (type === "key" && key === value) return true;
        if (type === "prefix" && key.startsWith(value)) return true;
        const invalidationNs = getInvalidationNamespace(type, value);
        if (invalidationNs === targetNs ||
            (isProductStockNamespace(targetNs) && invalidationNs === getGroupNamespace(targetNs))) return true;
      } catch (_) {}
    }
    return false;
  }

  _invalidateLocal(type, value) {
    this.revision++;
    for (const key of new Set([...this.store.keys(), ...this.inFlight.keys()])) {
      if (type === "clear" || (type === "key" ? key === value : key.startsWith(value))) {
        this.store.delete(key);
        this.inFlight.delete(key);
      }
    }
  }

  _putLocal(key, value, ttlMs) {
    if (this.store.size >= this.maxSize) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey) this.store.delete(oldestKey);
    }
    this.store.set(key, { value, expiresAt: Date.now() + ttlMs });
  }

  get(key) {
    if (this._isKeyAffected(key)) return null;
    const entry = this.store.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      this.store.delete(key);
      return null;
    }
    return entry.value;
  }

  set(key, value, ttlMs = this.defaultTtlMs) {
    if (this._isKeyAffected(key)) return;
    const capturedRevision = this.revision;
    this._putLocal(key, value, ttlMs);
    const redis = this.redisProvider();
    if (redis && value !== undefined) {
      const ns = getNamespace(key);
      void (async () => {
        try {
          const [globalGen, nsGen] = await this.generationReader(redis, ns);
          if (this.revision !== capturedRevision) return;
          const [checkGlobal, checkNs] = await this.generationReader(redis, ns);
          if (checkGlobal !== globalGen || checkNs !== nsGen || this.revision !== capturedRevision) {
            return;
          }
          await redis.psetex(makeRedisKey(globalGen, ns, nsGen, key), ttlMs, JSON.stringify(value));
        } catch (_) {}
      })();
    }
  }

  async createFence(key) {
    const revision = this.revision;
    const redis = this.redisProvider();
    let globalGen = null;
    let nsGen = null;
    if (redis) {
      try {
        const ns = getNamespace(key);
        [globalGen, nsGen] = await this.generationReader(redis, ns);
      } catch (_) {}
    }
    return { revision, globalGen, nsGen, key };
  }

  async setFenced(key, value, ttlMs = this.defaultTtlMs, fence) {
    if (!fence || fence.revision !== this.revision || this._isKeyAffected(key)) {
      return false;
    }
    const redis = this.redisProvider();
    if (redis && value !== undefined) {
      try {
        const ns = getNamespace(key);
        const [currentGlobal, currentNs] = await this.generationReader(redis, ns);
        // Reject if Redis generations advanced or local revision changed while fetching
        if (
          fence.globalGen !== null &&
          (currentGlobal !== fence.globalGen || currentNs !== fence.nsGen)
        ) {
          return false;
        }
        if (fence.revision !== this.revision) {
          return false;
        }
        this._putLocal(key, value, ttlMs);
        await redis.psetex(
          makeRedisKey(currentGlobal, ns, currentNs, key),
          ttlMs,
          JSON.stringify(value)
        );
        return true;
      } catch (err) {
        logger.debug({ err: err.message }, "setFenced Redis write unavailable");
      }
    }
    if (fence.revision === this.revision) {
      this._putLocal(key, value, ttlMs);
      return true;
    }
    return false;
  }

  async getOrFetch(key, fetchFn, ttlMs = this.defaultTtlMs, { localFallbackOnly = false } = {}) {
    if (this.inFlightFlush) {
      await this.inFlightFlush.catch(() => {});
    } else if (this.failedInvalidations.size > 0 && this.redisActiveCheck()) {
      await this._flushFailedInvalidations().catch(() => {});
    }

    if (this._isKeyAffected(key)) {
      if (this.inFlight.has(key)) return this.inFlight.get(key);
      const promise = (async () => {
        return await fetchFn();
      })();
      this.inFlight.set(key, promise);
      try {
        return await promise;
      } finally {
        if (this.inFlight.get(key) === promise) this.inFlight.delete(key);
      }
    }

    const redis = this.redisProvider();
    const cacheLocally = !localFallbackOnly || !redis;
    if (cacheLocally) {
      const local = this.get(key);
      if (local !== null) return local;
    }

    const ns = getNamespace(key);
    const keyed = usesKeyGeneration(ns);
    // Another worker may have invalidated this key while Pub/Sub is still in transit.
    const keyGenerations = keyed && redis
      ? await this.generationReader(redis, ns).catch(() => null)
      : null;
    const pending = this.inFlight.get(key);
    if (pending) {
      const pendingGenerations = this.inFlightKeyGenerations.get(pending);
      if (!keyed || (keyGenerations
        ? pendingGenerations?.[0] === keyGenerations[0] && pendingGenerations[1] === keyGenerations[1]
        : !pendingGenerations)) {
        return pending;
      }
    }

    const revision = this.revision;
    // Exact invalidations remove only the affected in-flight read.
    const isCurrentRead = (expectedRevision) => keyed
      ? this.inFlight.get(key) === promise
      : this.revision === expectedRevision;
    let capturedGlobal = null;
    let capturedNs = null;

    const promise = (async () => {
      if (this.inFlightFlush) {
        await this.inFlightFlush.catch(() => {});
      } else if (this.failedInvalidations.size > 0 && this.redisActiveCheck()) {
        await this._flushFailedInvalidations().catch(() => {});
      }

      if (this._isKeyAffected(key)) {
        return await fetchFn();
      }

      if (redis && (!keyed || keyGenerations)) {
        try {
          const [globalGen, nsGen] = keyGenerations ?? await this.generationReader(redis, ns);
          capturedGlobal = globalGen;
          capturedNs = nsGen;
          const redisKey = makeRedisKey(globalGen, ns, nsGen, key);
          const readStart = Date.now();
          const [cached, remainingPttl] = await Promise.all([
            redis.get(redisKey),
            typeof redis.pttl === "function" ? redis.pttl(redisKey) : Promise.resolve(-1),
          ]);
          if (cached !== null) {
            let isStale = false;
            let localTtl = ttlMs;
            if (typeof remainingPttl === "number") {
              if (remainingPttl <= 0 && remainingPttl !== -1) {
                isStale = true;
              } else if (remainingPttl > 0) {
                const elapsed = Date.now() - readStart;
                const effectivePttl = remainingPttl - elapsed;
                if (effectivePttl <= 0) {
                  isStale = true;
                } else {
                  localTtl = Math.min(ttlMs, effectivePttl);
                }
              }
            }

            if (!isStale) {
              const parsed = JSON.parse(cached);
              const [currentGlobal, currentNs] = await this.generationReader(redis, ns);
              const totalElapsed = Date.now() - readStart;
              let finalLocalTtl = localTtl;
              if (typeof remainingPttl === "number" && remainingPttl > 0) {
                const remainingAfterGenCheck = remainingPttl - totalElapsed;
                if (remainingAfterGenCheck <= 0) {
                  isStale = true;
                } else {
                  finalLocalTtl = Math.min(ttlMs, remainingAfterGenCheck);
                }
              }

              if (
                !isStale &&
                isCurrentRead(revision) &&
                currentGlobal === globalGen &&
                currentNs === nsGen
              ) {
                if (cacheLocally) this._putLocal(key, parsed, finalLocalTtl);
                return parsed;
              }
              capturedGlobal = currentGlobal;
              capturedNs = currentNs;
            }
          }
        } catch (err) { logger.debug({ err: err.message }, "Cache read unavailable"); }
      }
      const fetchRevision = this.revision;
      const result = await fetchFn();
      if (isCurrentRead(fetchRevision) && result !== undefined) {
        let generationsStable = true;
        let canWriteRedis = Boolean(redis && capturedGlobal !== null);
        let currentGlobal = capturedGlobal;
        let currentNs = capturedNs;
        if (canWriteRedis) {
          try {
            [currentGlobal, currentNs] = await this.generationReader(redis, ns);
            generationsStable = currentGlobal === capturedGlobal && currentNs === capturedNs;
          } catch (err) {
            // Preserve single-process availability during Redis outages, but do
            // not publish under generations that could not be verified.
            canWriteRedis = false;
            logger.debug({ err: err.message }, "Cache generation recheck unavailable");
          }
        }
        if (isCurrentRead(fetchRevision) && generationsStable && !this._isKeyAffected(key)) {
          if (cacheLocally) this._putLocal(key, result, ttlMs);
          if (canWriteRedis && currentGlobal !== null && typeof redis.psetex === "function") {
            void redis.psetex(makeRedisKey(currentGlobal, ns, currentNs, key), ttlMs, JSON.stringify(result)).catch(() => {});
          }
        }
      }
      return result;
    })();
    if (keyGenerations) this.inFlightKeyGenerations.set(promise, keyGenerations);
    this.inFlight.set(key, promise);
    try { return await promise; }
    finally { if (this.inFlight.get(key) === promise) this.inFlight.delete(key); }
  }

  createInvalidationBatch() {
    return new InvalidationBatch(this);
  }

  async _flushFailedInvalidations() {
    if (this.inFlightFlush) {
      return await this.inFlightFlush;
    }
    if (this.failedInvalidations.size === 0) return;
    const redis = this.redisProvider();
    if (!redis || !this.redisActiveCheck()) return;

    this.inFlightFlush = (async () => {
      try {
        const queued = Array.from(this.failedInvalidations);
        for (const item of queued) {
          const version = this.invalidationVersions.get(item) || 0;
          try {
            const { type, value } = JSON.parse(item);
            await advanceRedisGeneration(redis, type, value);
            if (typeof redis.publish === "function") {
              await redis.publish(CHANNEL, JSON.stringify({ source: this.source, type, value }));
            }
            if ((this.invalidationVersions.get(item) || 0) === version) {
              this.failedInvalidations.delete(item);
              this.invalidationVersions.delete(item);
            }
            this._persistFailedInvalidations();
          } catch (err) {
            logger.warn({ err: err.message }, "Retry of shared cache invalidation failed; kept in pending queue");
            break;
          }
        }
      } finally {
        this.inFlightFlush = null;
      }
    })();

    return await this.inFlightFlush;
  }

  _invalidate(type, value = "", batch = null) {
    this._invalidateLocal(type, value);

    const redisConfigured = this.redisConfiguredCheck();
    const redis = this.redisProvider();

    // 1. Single-process local development without Redis configured:
    // Local invalidation is sufficient; no cluster propagation expected.
    if (!redisConfigured) {
      return;
    }

    // 2. Redis is configured in environment, but disconnected or unavailable:
    // Queue invalidation for replay on reconnect and record degradation.
    if (!redis || !this.redisActiveCheck()) {
      this._queueFailedInvalidation(type, value);
      const degradedError = new Error("Redis is configured but unavailable; distributed cache invalidation degraded");
      degradedError.code = "REDIS_UNAVAILABLE";
      degradedError.degraded = true;
      if (batch) {
        batch.errors.push(degradedError);
      } else {
        this.pendingInvalidationErrors.push(degradedError);
      }
      return;
    }

    // 3. Redis is configured and active: perform generation bump and pub/sub broadcast.
    const task = (async () => {
      try {
        await advanceRedisGeneration(redis, type, value);
        await redis.publish(CHANNEL, JSON.stringify({ source: this.source, type, value }));
      } catch (err) {
        this._queueFailedInvalidation(type, value);
        if (batch) {
          batch.errors.push(err);
        } else {
          this.pendingInvalidationErrors.push(err);
        }
        logger.warn({ err: err.message }, "Shared cache invalidation unavailable; TTL fallback active");
        throw err;
      }
    })();

    if (batch) {
      batch.operations.push(task);
    } else {
      this.pendingInvalidations = this.pendingInvalidations
        .catch(() => {})
        .then(() => task)
        .catch(() => {});
    }
  }

  delete(key, batch = null) {
    const existed = this.store.has(key);
    this._invalidate("key", key, batch);
    return existed;
  }

  invalidatePrefix(prefix, batch = null) {
    this._invalidate("prefix", prefix, batch);
  }

  clear(batch = null) {
    this.inFlight.clear();
    this.store.clear();
    if (!batch) {
      this.pendingInvalidationErrors = [];
    }
    this._invalidate("clear", "", batch);
  }

  async flushPendingInvalidations() {
    await this.pendingInvalidations;
    const redisConfigured = isRedisConfigured();
    const redisActive = isRedisActive();

    if (this.pendingInvalidationErrors.length > 0) {
      const firstError = this.pendingInvalidationErrors[0];
      const count = this.pendingInvalidationErrors.length;
      this.pendingInvalidationErrors = [];
      const err = new Error(
        `Distributed cache invalidation failed for ${count} operation(s): ${firstError.message}`
      );
      err.cause = firstError;
      err.localInvalidated = true;
      err.distributedInvalidated = false;
      err.degraded = true;
      throw err;
    }

    return {
      localInvalidated: true,
      distributedInvalidated: redisConfigured && redisActive,
      degraded: false,
    };
  }
}

export const serverCache = new MemoryCache({ defaultTtlMs: 60000, maxSize: 500, fenceOnStart: true });
