import express from "express";
import axios from "axios";
import { httpsAgent, httpAgent } from "../config/httpAgent.js";
import { transformMediaUrls } from "../utils/mediaUrl.js";
import { serverCache } from "../utils/memoryCache.js";
import { getSessionValidation, rolesMatchAuthContext } from "../middlewares/authMiddleware.js";
import { checkoutLimiter } from "../middlewares/rateLimiter.js";
import { requireIdempotency } from "../middlewares/idempotencyMiddleware.js";
import { logError, logger } from "../utils/logger.js";
import storeHoursService from "../services/storeHoursService.js";
import { fetchAllProductCategories } from "../services/productService.js";
import { invalidateProductStock } from "../services/stockReadCache.js";
import { validateDeliveryAddress } from "../controllers/addressController.js";
import { MIN_ORDER_VALUE_INR, sendCartTokenMismatch } from "../utils/paymentCheckoutUtils.js";
import api from "../config/woocommerce.js";
import wp from "../services/wordpress.js";
import paymentIntentService from "../services/paymentIntentService.js";
import { acquireCustomerCartLease } from "../services/paymentLease.js";

const router = express.Router();

const WP_BASE_URL = process.env.WORDPRESS_URL || "https://mumbai-collection.local";

let storeUpstreamAxios = axios;
export const _setStoreUpstreamAxiosForTesting = (client) => {
  storeUpstreamAxios = client || axios;
};

const DEFAULT_CART_ENRICHMENT_BUDGET_MS = 4500;
let cartEnrichmentBudgetMs = DEFAULT_CART_ENRICHMENT_BUDGET_MS;
export const _setCartEnrichmentBudgetForTesting = (ms) => {
  cartEnrichmentBudgetMs =
    Number.isInteger(ms) && ms > 0 ? ms : DEFAULT_CART_ENRICHMENT_BUDGET_MS;
};

// Safe last-known store-hours fallback cache with maximum 5-minute TTL
let lastKnownStoreStatus = null;
const STORE_HOURS_FALLBACK_MAX_AGE_MS = 5 * 60 * 1000;

export const _resetStoreRoutesHoursFallbackForTesting = () => {
  lastKnownStoreStatus = null;
};

// Strict allow-list of WooCommerce Store API v1 endpoints (batch proxy omitted to prevent amplification)
const ALLOWED_STORE_PATTERNS = [
  /^\/cart(\/.*)?$/,
  /^\/checkout(\/.*)?$/,
  /^\/products(\/.*)?$/,
];

const isGuestCartOwner = (owner) => typeof owner === "string" && /^t_[a-z0-9]+$/i.test(owner);

// Read the owner for comparison only. WooCommerce still verifies the token signature.
const readCartTokenOwner = (token) => {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const { user_id: owner } = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return typeof owner === "string" || Number.isSafeInteger(owner) ? String(owner) : null;
  } catch {
    return null;
  }
};

/**
 * Universal Store API Gateway Proxy
 * Forwards requests to WooCommerce Store API v1 (/wp-json/wc/store/v1/)
 * and relays Store API Nonce, Cart-Token, and session cookies.
 */
export async function proxyStoreApi(req, res) {
  const targetPath = req.path || "";

  // Guard against path traversal attacks (e.g. .. or backslashes)
  if (
    targetPath.includes("..") ||
    targetPath.includes("\\") ||
    targetPath.includes("%2e") ||
    targetPath.includes("%2E")
  ) {
    return res.status(403).json({
      success: false,
      code: "INVALID_PATH",
      message: "Path traversal is strictly prohibited.",
    });
  }

  // Strict allow-list enforcement: only authorized WooCommerce Store API endpoints may be proxied
  const isAllowed = ALLOWED_STORE_PATTERNS.some((pattern) => pattern.test(targetPath));
  if (!isAllowed) {
    return res.status(403).json({
      success: false,
      code: "ENDPOINT_NOT_ALLOWED",
      message: "Requested store endpoint is not permitted.",
    });
  }

  const targetUrl = `${WP_BASE_URL}/wp-json/wc/store/v1${targetPath}`;
  const normalizedPath = targetPath.replace(/\/+$/, "");
  const isCartPath = /^\/cart(?:\/|$)/.test(targetPath);
  const isCheckoutPath = /^\/checkout(?:\/|$)/.test(targetPath);
  const isReadRequest = req.method === "GET" || req.method === "HEAD";
  const isCheckoutRequest = req.method === "POST" && normalizedPath === "/checkout";
  const cartHeaders = {};
  let sessionData;

  if (isCartPath || isCheckoutPath) {
    const customerAuth = req.cookies?.mumbai_customer_auth || req.cookies?.mumbai_wp_auth;
    if (customerAuth) {
      sessionData = req.storeCustomerSession || await getSessionValidation(customerAuth, "customer");
      if (sessionData?.error === "AUTH_UNAVAILABLE" || sessionData?.error === "AUTH_TIMEOUT") {
        return res.status(503).json({
          success: false,
          code: "SERVICE_UNAVAILABLE",
          message: "Store authentication is temporarily unavailable. Please try again shortly.",
        });
      }
    }

    const validSession = sessionData?.valid && sessionData.userId;
    const isCustomerSession = validSession && rolesMatchAuthContext("customer", sessionData.roles);
    if (isCheckoutPath && !validSession) {
      return res.status(401).json({ success: false, code: "AUTH_REQUIRED", message: "Please log in to place an order." });
    }
    if (isCheckoutPath && (!isCustomerSession || !sessionData.roles?.includes("customer"))) {
      return res.status(403).json({
        success: false,
        code: "CUSTOMER_ROLE_REQUIRED",
        message: "Store purchases are reserved for customer accounts. Staff accounts cannot place retail orders.",
      });
    }

    if (isCustomerSession) {
      cartHeaders.Cookie = customerAuth;
    } else {
      // Keep WooCommerce's guest cookie fallback without relaying WordPress or staff credentials.
      const guestCookies = Object.entries(req.cookies || {})
        .filter(([name, value]) =>
          /^wp_woocommerce_session_[a-z0-9]+$/i.test(name) &&
          typeof value === "string" && isGuestCartOwner(value.split("|", 1)[0]))
        .map(([name, value]) => `${name}=${encodeURIComponent(value)}`);
      if (guestCookies.length) cartHeaders.Cookie = guestCookies.join("; ");
    }

    const cartToken = req.headers["cart-token"];
    const tokenOwner = readCartTokenOwner(cartToken);
    const tokenMatches = isCustomerSession
      ? tokenOwner === String(sessionData.userId)
      : isGuestCartOwner(tokenOwner);
    if (cartToken && !tokenMatches) {
      // An ordinary cart read can refresh credentials after a browser switches accounts.
      if (!isReadRequest || normalizedPath !== "/cart") {
        return sendCartTokenMismatch(res, "Cart session does not belong to this account. Reload your cart and try again.");
      }
    } else {
      if (cartToken) cartHeaders["Cart-Token"] = cartToken;
      if (req.headers.nonce) cartHeaders.Nonce = req.headers.nonce;
    }
  }

  let cartLease;
  try {
    // Server-side enforcement for checkout order creation
    let checkoutCartItems = [];

    // /checkout/{id} can also process payment for an existing WooCommerce order.
    if (isCheckoutPath && !isReadRequest) {
      try {
        const eligibility = await wp.get(`/wp-json/mumbai-auth/v1/internal/customer-suspension/${sessionData.userId}`, { timeout: 8000 });
        if (typeof eligibility.data?.terms_required !== "boolean" || typeof eligibility.data?.is_suspended !== "boolean") {
          throw new Error("Checkout eligibility unavailable");
        }
        if (eligibility.data.is_suspended) {
          return res.status(403).json({ success: false, code: "CUSTOMER_SUSPENDED", message: "Your account is currently suspended and you cannot place new orders." });
        }
        if (eligibility.data.terms_required) {
          return res.status(403).json({ success: false, code: "TERMS_ACCEPTANCE_REQUIRED", message: "Please accept the terms to continue checkout." });
        }
      } catch (error) {
        logError(req, error, "Unable to verify checkout eligibility");
        return res.status(503).json({ success: false, code: "CHECKOUT_ELIGIBILITY_UNAVAILABLE", message: "Unable to verify checkout eligibility. Please try again." });
      }
    }

    if (isCheckoutRequest) {
      if (!req.body?.payment_method || String(req.body.payment_method).toLowerCase() === "cod") {
        return res.status(400).json({ success: false, code: "PAYMENT_METHOD_UNAVAILABLE", message: "Cash on delivery is no longer available. Please pay online." });
      }
      const expectedTotal = req.headers["x-mumbai-expected-total"];
      if (expectedTotal !== undefined) {
        if (!/^(0|[1-9][0-9]{0,11})$/.test(String(expectedTotal))) {
          return res.status(400).json({ success: false, code: "INVALID_CHECKOUT_TOTAL", message: "Please review your cart before continuing." });
        }
        try {
          const capability = await storeUpstreamAxios.get(`${WP_BASE_URL}/wp-json/mumbai-auth/v1/checkout-total-capability`, { httpAgent, httpsAgent, timeout: 4000 });
          if (capability.data?.version !== 1) throw new Error("Checkout total validation unavailable");
        } catch (_) {
          return res.status(503).json({ success: false, code: "CHECKOUT_TOTAL_UNAVAILABLE", message: "Checkout is temporarily unavailable. Please try again shortly." });
        }
      }
      // 1. Authoritative Store Hours Guard (Asia/Kolkata)
      const storeGuard = await storeHoursService.checkCheckoutStoreGuard(
        lastKnownStoreStatus,
        (val) => { lastKnownStoreStatus = val; }
      );
      if (!storeGuard.allowed) {
        return res.status(storeGuard.statusCode).json(storeGuard.payload);
      }

      if (sessionData.isSuspended) {
        return res.status(403).json({
          success: false,
          code: "CUSTOMER_SUSPENDED",
          message: "Your account is currently suspended and you cannot place new orders.",
        });
      }

      const payloadPhone =
        req.body?.billing_address?.phone ||
        req.body?.shipping_address?.phone ||
        req.body?.phone;
      const rawDigits = typeof payloadPhone === "string" ? payloadPhone.replace(/\D/g, "") : "";
      const cleanPhone = rawDigits.length === 12 && rawDigits.startsWith("91") ? rawDigits.slice(2) : rawDigits;
      const isPayloadPhoneValid = /^[6-9]\d{9}$/.test(cleanPhone);

      if (!sessionData.isPhoneVerified) {
        return res.status(403).json({
          success: false,
          code: "PHONE_NOT_VERIFIED",
          message: "Please enter your mobile number in your profile before placing an order.",
        });
      }

      const deliveryAddress = req.body?.shipping_address || req.body?.billing_address;
      const deliveryValidation = validateDeliveryAddress(deliveryAddress);
      if (!deliveryValidation.valid) {
        return res.status(400).json({
          success: false,
          code: "INVALID_DELIVERY_ADDRESS",
          message: deliveryValidation.message,
        });
      }

      if (req.body?.billing_address) {
        const billingValidation = validateDeliveryAddress(req.body.billing_address);
        if (!billingValidation.valid) {
          return res.status(400).json({
            success: false,
            code: "INVALID_BILLING_ADDRESS",
            message: billingValidation.message,
          });
        }
      }
    }

    if ((isCartPath || isCheckoutPath) && !isReadRequest && cartHeaders.Cookie &&
        sessionData?.valid && rolesMatchAuthContext("customer", sessionData.roles)) {
      const customerId = sessionData.userId;
      cartLease = await acquireCustomerCartLease(customerId);
      if (!cartLease) {
        return res.status(409).json({
          success: false, code: "CART_UPDATE_IN_PROGRESS", message: "Your cart is being updated. Try again in a moment.",
        });
      }
      const pendingOrderId = await paymentIntentService.prepareCustomerCartWrite(customerId);
      if (pendingOrderId) {
        return res.status(409).json({
          success: false,
          code: "PENDING_CHECKOUT",
          razorpay_order_id: pendingOrderId,
          customer_id: customerId,
          message: "Check your previous payment before changing your cart.",
        });
      }
    }

    if (isCheckoutRequest) {
      try {
        const cartRes = await storeUpstreamAxios.get(`${WP_BASE_URL}/wp-json/wc/store/v1/cart`, {
          headers: cartHeaders,
          httpAgent,
          httpsAgent,
          timeout: 10000,
        });

        const cart = cartRes.data;
        if (!cart?.items || cart.items.length === 0) {
          return res.status(400).json({
            success: false,
            code: "EMPTY_CART",
            message: "Your cart is empty.",
          });
        }
        checkoutCartItems = cart.items;

        const itemsSubtotal = cart.totals?.total_items
          ? Number(cart.totals.total_items) / 100
          : (Array.isArray(cart.items)
              ? cart.items.reduce(
                  (sum, item) =>
                    sum +
                    (Number(item.totals?.line_subtotal) ||
                      Number(item.totals?.line_total) ||
                      0),
                  0
                ) / 100
              : 0);

        if (itemsSubtotal < MIN_ORDER_VALUE_INR) {
          const shortfall = Math.max(0, MIN_ORDER_VALUE_INR - itemsSubtotal);
          return res.status(400).json({
            success: false,
            code: "MIN_ORDER_VALUE",
            message: `Minimum product order value of ₹${MIN_ORDER_VALUE_INR} is required. Please add ₹${shortfall} more.`,
          });
        }
      } catch (cartErr) {
        logError(req, cartErr, "[StoreGateway] Authoritative cart validation failed before checkout");
        return res.status(502).json({
          success: false,
          code: "CART_FETCH_FAILED",
          message: "Unable to verify cart contents before checkout. Please try again.",
        });
      }
    }

    const forwardHeaders = { ...cartHeaders };
    if (req.headers["content-type"]) forwardHeaders["Content-Type"] = req.headers["content-type"];
    if (isCheckoutRequest && req.headers["x-mumbai-expected-total"]) {
      forwardHeaders["X-Mumbai-Expected-Total"] = req.headers["x-mumbai-expected-total"];
    }

    const requestTimeoutMs = isCheckoutRequest ? 25000 : 10000;
    const readAbortController = isReadRequest ? new AbortController() : null;
    let readTimeoutId = null;
    let onClientClose = null;

    if (readAbortController) {
      readTimeoutId = setTimeout(() => readAbortController.abort(), requestTimeoutMs);
      readTimeoutId.unref?.();
      if (typeof res?.on === "function") {
        onClientClose = () => {
          if (!res.writableEnded) readAbortController.abort();
        };
        res.on("close", onClientClose);
      }
    }

    let response;
    try {
      await cartLease?.refresh();
      response = await storeUpstreamAxios({
        method: req.method,
        url: targetUrl,
        params: req.query,
        data: req.method !== "GET" && req.method !== "HEAD" ? req.body : undefined,
        headers: forwardHeaders,
        httpAgent,
        httpsAgent,
        ...(readAbortController ? { signal: readAbortController.signal } : {}),
        validateStatus: () => true,
        timeout: requestTimeoutMs,
      });
    } finally {
      if (readTimeoutId) clearTimeout(readTimeoutId);
      if (onClientClose && typeof res?.removeListener === "function") {
        res.removeListener("close", onClientClose);
      }
    }

    if (response.headers.nonce) {
      res.setHeader("Nonce", response.headers.nonce);
    }
    if (response.headers["cart-token"]) {
      res.setHeader("Cart-Token", response.headers["cart-token"]);
    }
    if (response.headers["set-cookie"]) {
      res.setHeader("Set-Cookie", response.headers["set-cookie"]);
    }

    // Prevent aggressive mobile browser caching on cart and checkout mutations and reads
    if (targetPath.startsWith("/cart") || targetPath.startsWith("/checkout")) {
      res.setHeader("Cache-Control", "private, no-cache, no-store, must-revalidate");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("Expires", "0");
    }

    // Real-time invalidation: Immediately clear operational caches upon successful order placement
    if (
      req.method === "POST" &&
      targetPath.replace(/\/+$/, "") === "/checkout" &&
      response.status >= 200 &&
      response.status < 300
    ) {
      serverCache.invalidatePrefix("employee:overview");
      serverCache.invalidatePrefix("admin:analytics");
      serverCache.invalidatePrefix("admin:customers");
      serverCache.delete("product_stock_counts");
      serverCache.invalidatePrefix("admin_products:");
      serverCache.invalidatePrefix("catalog:products:");
      serverCache.invalidatePrefix("catalog:category:");

      // Selectively invalidate detail caches for ordered products without wiping browse catalog
      const responseItems = Array.isArray(response.data?.items)
        ? response.data.items
        : Array.isArray(response.data?.line_items)
          ? response.data.line_items
          : [];
      const orderItems = checkoutCartItems.length > 0
        ? [...checkoutCartItems, ...responseItems]
        : responseItems;
      const productIdsToInvalidate = new Set();
      const enrichmentIdsToInvalidate = new Set();
      for (const item of orderItems) {
        const productId = item?.product_id || item?.id;
        if (productId) {
          productIdsToInvalidate.add(productId);
          enrichmentIdsToInvalidate.add(productId);
        }
        if (item?.variation_id && item.variation_id !== productId) {
          enrichmentIdsToInvalidate.add(item.variation_id);
        }
      }
      for (const productId of productIdsToInvalidate) {
        serverCache.delete(`catalog:product:${productId}`);
      }
      invalidateProductStock([...enrichmentIdsToInvalidate]);

      // NOTE: ORDER_CREATED notifications are intentionally NOT published here.
      // COD is disabled at checkout; paymentFinalizeService publishes ORDER_CREATED
      // only after Razorpay payment capture and WooCommerce order verification succeed.
    }

    // Live stock enrichment: WooCommerce Store API only reads cached session data on GET /cart.
    // Attach authoritative live stock status to prevent stale out-of-stock items passing silently in cart.
    if (
      response.status === 200 &&
      response.data &&
      Array.isArray(response.data.items) &&
      response.data.items.length > 0 &&
      targetPath.includes("/cart")
    ) {
      const productIds = [
        ...new Set(
          response.data.items
            .map((item) => item?.id)
            .filter((id) => id !== undefined && id !== null && id !== "")
        ),
      ];
      const productsById = new Map();
      let cursor = 0;
      const workerCount = Math.min(5, productIds.length);
      const enrichmentDeadline = Date.now() + cartEnrichmentBudgetMs;
      let stopEnrichment = Boolean(res?.destroyed || res?.writableEnded);
      const onEnrichmentClose = () => {
        if (!res?.writableEnded) stopEnrichment = true;
      };
      if (typeof res?.on === "function") {
        res.on("close", onEnrichmentClose);
      }

      try {
        await Promise.all(
          Array.from({ length: workerCount }, async () => {
            while (!stopEnrichment && Date.now() < enrichmentDeadline && cursor < productIds.length) {
              const productId = productIds[cursor++];
              try {
                const prod = await serverCache.getOrFetch(
                  `stock:enrichment:product:${productId}`,
                  async () => {
                    const prodRes = await api.get(
                      `products/${productId}`,
                      {},
                      { timeout: 3500, signal: AbortSignal.timeout(3500) }
                    );
                    if (!prodRes?.data) {
                      throw new Error(`Missing product data for ${productId}`);
                    }
                    return { ...prodRes.data, stock_checked_at: Date.now() };
                  },
                  15000
                );
                if (prod) {
                  productsById.set(productId, prod);
                }
              } catch (_) {
                // fail-safe, retain original item
              }
            }
          })
        );
      } finally {
        if (typeof res?.removeListener === "function") {
          res.removeListener("close", onEnrichmentClose);
        }
      }

      for (const item of response.data.items) {
        const prod = productsById.get(item?.id);
        if (prod && typeof prod.manage_stock !== "undefined") {
          if (
            Date.now() - prod.stock_checked_at <= 5000 &&
            typeof prod.stock_status === "string" &&
            (!prod.manage_stock || Number.isFinite(prod.stock_quantity) || prod.stock_status === "outofstock")
          ) {
            item.mumbai_stock = {
              manage_stock: prod.manage_stock,
              stock_quantity: prod.stock_quantity ?? null,
              stock_status: prod.stock_status,
              backorders_allowed: prod.backorders_allowed === true,
            };
          }
          const backordersAllowed = Boolean(prod.backorders_allowed);
          const managesStock = prod.manage_stock === true && typeof prod.stock_quantity === "number";
          const isDepleted = !backordersAllowed && (
            prod.stock_status === "outofstock" ||
            (managesStock && prod.stock_quantity <= 0)
          );
          const isQuantityShort = !backordersAllowed && managesStock && prod.stock_quantity > 0 && prod.stock_quantity < item.quantity;
          const isShort = isDepleted || isQuantityShort;

          item.is_in_stock = !isDepleted;
          item.stock_status = isDepleted ? "outofstock" : "instock";
          item.isOutOfStock = isDepleted;
          item.isQuantityShort = isQuantityShort;
          if (isShort) {
            if (!item.quantity_limits) item.quantity_limits = {};
            item.quantity_limits.maximum =
              managesStock
                ? Math.max(0, prod.stock_quantity)
                : isDepleted ? 0 : 99;
          }
        }
      }
    }

    return res.status(response.status).json(transformMediaUrls(response.data, req));
  } catch (error) {
    logError(req, error, "Store API proxy error");
    const status = error.response?.status || 502;
    return res.status(status).json({
      success: false,
      message: "Store service is temporarily unavailable. Please try again.",
      code: "store_gateway_error",
    });
  } finally {
    await cartLease?.release();
  }
}

/**
 * Resolve and enforce authenticated customer identity before checkout rate limiting and idempotency.
 * Fails closed with 401 if unauthenticated, ensuring requireIdempotency runs only with a verified req.wpUserId.
 */
const resolveCheckoutCustomer = async (req, res, next) => {
  const customerAuth =
    req.cookies?.mumbai_customer_auth ||
    req.cookies?.mumbai_wp_auth;

  if (!customerAuth) {
    return res.status(401).json({
      success: false,
      code: "AUTH_REQUIRED",
      message: "Please log in to place an order.",
    });
  }

  try {
    const sessionData = await getSessionValidation(customerAuth, "customer");

    if (sessionData?.error === "AUTH_UNAVAILABLE" || sessionData?.error === "AUTH_TIMEOUT") {
      return res.status(503).json({
        success: false,
        code: "SERVICE_UNAVAILABLE",
        message: "Store checkout is momentarily synchronizing. Please try again in a few moments.",
      });
    }

    if (!sessionData?.valid || !sessionData.userId) {
      return res.status(401).json({
        success: false,
        code: "AUTH_REQUIRED",
        message: "Please log in to place an order.",
      });
    }

    if (!rolesMatchAuthContext("customer", sessionData.roles) || !sessionData.roles?.includes("customer")) {
      return res.status(403).json({
        success: false,
        code: "CUSTOMER_ROLE_REQUIRED",
        message: "Store purchases are reserved for customer accounts. Staff accounts cannot place retail orders.",
      });
    }

    if (sessionData.isSuspended) {
      return res.status(403).json({
        success: false,
        code: "CUSTOMER_SUSPENDED",
        message: "Your account is currently suspended and you cannot place new orders.",
      });
    }

    const payloadPhone =
      req.body?.billing_address?.phone ||
      req.body?.shipping_address?.phone ||
      req.body?.phone;
    const rawDigits = typeof payloadPhone === "string" ? payloadPhone.replace(/\D/g, "") : "";
    const cleanPhone = rawDigits.length === 12 && rawDigits.startsWith("91") ? rawDigits.slice(2) : rawDigits;
    const isPayloadPhoneValid = /^[6-9]\d{9}$/.test(cleanPhone);

    if (!sessionData.isPhoneVerified) {
      return res.status(403).json({
        success: false,
        code: "PHONE_NOT_VERIFIED",
        message: "Please enter your mobile number in your profile before placing an order.",
      });
    }

    const deliveryAddress = req.body?.shipping_address || req.body?.billing_address;
    const deliveryValidation = validateDeliveryAddress(deliveryAddress);
    if (!deliveryValidation.valid) {
      return res.status(400).json({
        success: false,
        code: "INVALID_DELIVERY_ADDRESS",
        message: deliveryValidation.message,
      });
    }

    if (req.body?.billing_address) {
      const billingValidation = validateDeliveryAddress(req.body.billing_address);
      if (!billingValidation.valid) {
        return res.status(400).json({
          success: false,
          code: "INVALID_BILLING_ADDRESS",
          message: billingValidation.message,
        });
      }
    }

    req.storeCustomerSession = sessionData;
    req.wpUserId = sessionData.userId;
    req.user = {
      id: sessionData.userId,
      roles: sessionData.roles || [],
      email: sessionData.email || "",
      is_phone_verified: sessionData.isPhoneVerified === true,
      is_suspended: false,
    };
    req.isPhoneVerified = sessionData.isPhoneVerified === true;
    req.isSuspended = false;
    next();
  } catch (err) {
    logError(req, err, "Checkout customer authentication error");
    return res.status(401).json({
      success: false,
      code: "AUTH_REQUIRED",
      message: "Please log in to place an order.",
    });
  }
};

// Apply checkout customer resolution, idempotency, and rate limiting specifically to POST /checkout
router.post(
  ["/checkout", "/checkout/"],
  resolveCheckoutCustomer,
  requireIdempotency,
  checkoutLimiter
);

let sitemapCatalogProviderForTesting = null;
export const _setSitemapCatalogProviderForTesting = (fn) => {
  sitemapCatalogProviderForTesting = fn;
};

const escapeXml = (str) => {
  if (str === null || str === undefined) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
};

const SITEMAP_PAGE_SIZE = 100;
// A sitemap <urlset> is limited to 50,000 URLs. Keep enough room for the
// static and category entries when selecting product URLs below.
const SITEMAP_MAX_PAGES = 500;
const SITEMAP_MAX_URLS = 50000;
const SITEMAP_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

const fetchAllPublishedProductsForSitemap = async () => {
  const products = [];
  const fetchPage = async (page) => {
    const response = await api.get("products", {
      status: "publish",
      page,
      per_page: SITEMAP_PAGE_SIZE,
      _fields: "id,status,catalog_visibility,date_modified_gmt,date_modified,date_created,categories",
    });
    if (!Array.isArray(response?.data)) {
      throw new Error("Invalid WooCommerce product sitemap response");
    }
    return response;
  };

  const firstPage = await fetchPage(1);
  products.push(...firstPage.data);
  const reportedPages = Number.parseInt(firstPage.headers?.["x-wp-totalpages"], 10);

  if (Number.isFinite(reportedPages) && reportedPages > 0) {
    // WooCommerce pages are independent reads; fetch a small bounded group in
    // parallel to avoid a long serial crawl for catalogs with thousands of items.
    const concurrency = 4;
    const pagesToFetch = Math.min(reportedPages, SITEMAP_MAX_PAGES);
    for (let start = 2; start <= pagesToFetch; start += concurrency) {
      const pages = Array.from(
        { length: Math.min(concurrency, pagesToFetch - start + 1) },
        (_, index) => start + index
      );
      const responses = await Promise.all(pages.map(fetchPage));
      for (const response of responses) products.push(...response.data);
    }
    return products;
  }

  // If the upstream does not provide pagination headers, walk until the first
  // short page while retaining the same explicit safety ceiling.
  if (firstPage.data.length < SITEMAP_PAGE_SIZE) return products;
  for (let page = 2; page <= SITEMAP_MAX_PAGES; page += 1) {
    const response = await fetchPage(page);
    products.push(...response.data);
    if (response.data.length < SITEMAP_PAGE_SIZE) return products;
  }

  // Respect the single-file URL/page safety ceiling. The sitemap builder caps
  // emitted URLs separately so this remains a valid document for large stores.
  return products;
};

// Dynamic Sitemap Generator (published products + categories + static policy pages)
export const generateSitemapXml = async (req, res) => {
  try {
    const buildSitemapXml = async () => {

    const BASE_SITE_URL = (
      process.env.CUSTOMER_ORIGIN ||
      process.env.CLIENT_ORIGIN ||
      process.env.FRONTEND_URL ||
      "https://mumbaicollections.in"
    ).replace(/\/+$/, "");

    // 1. Static Core Pages
    const staticUrls = [
      { loc: `${BASE_SITE_URL}/`, priority: "1.0", changefreq: "daily" },
      { loc: `${BASE_SITE_URL}/categories`, priority: "0.8", changefreq: "weekly" },
      { loc: `${BASE_SITE_URL}/contact`, priority: "0.6", changefreq: "monthly" },
      { loc: `${BASE_SITE_URL}/privacy-policy`, priority: "0.5", changefreq: "monthly" },
      { loc: `${BASE_SITE_URL}/terms`, priority: "0.5", changefreq: "monthly" },
      { loc: `${BASE_SITE_URL}/return-policy`, priority: "0.5", changefreq: "monthly" },
      { loc: `${BASE_SITE_URL}/shipping-policy`, priority: "0.5", changefreq: "monthly" },
    ];

    let rawProducts = [];
    let rawCategories = [];

    if (sitemapCatalogProviderForTesting) {
      const data = await sitemapCatalogProviderForTesting();
      rawProducts = data.products || [];
      rawCategories = data.categories || [];
    } else {
      rawProducts = await fetchAllPublishedProductsForSitemap();
      rawCategories = await fetchAllProductCategories({
        fields: "id,name,slug,parent,count",
      });
    }

    // Exclude drafts, private, pending, and out-of-catalog/hidden visibility products
    const validProducts = rawProducts.filter(
      (prod) =>
        prod &&
        prod.id &&
        prod.status === "publish" &&
        prod.catalog_visibility !== "hidden"
    );

    const categoryById = new Map(
      rawCategories.filter((category) => category?.id).map((category) => [Number(category.id), category])
    );
    const populatedCategoryIds = new Set();

    // Authoritative: Identify populated categories directly from valid published products (prevents stale DB counts from adding empty categories)
    for (const prod of validProducts) {
      if (Array.isArray(prod.categories)) {
        for (const cat of prod.categories) {
          if (cat?.id) {
            let currentId = Number(cat.id);
            const visited = new Set();
            while (currentId > 0 && !visited.has(currentId)) {
              visited.add(currentId);
              populatedCategoryIds.add(currentId);
              const parentCat = categoryById.get(currentId);
              const parentId = Number(parentCat?.parent) || 0;
              if (parentId <= 0) break;
              currentId = parentId;
            }
          }
        }
      }
    }

    const validCategories = rawCategories.filter(
      (category) =>
        category &&
        (category.slug || category.id) &&
        category.slug?.toLowerCase() !== "uncategorized" &&
        category.name?.toLowerCase() !== "uncategorized" &&
        populatedCategoryIds.has(Number(category.id))
    );

    let xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n`;

    for (const page of staticUrls) {
      xml += `  <url>\n    <loc>${escapeXml(page.loc)}</loc>\n    <changefreq>${escapeXml(page.changefreq)}</changefreq>\n    <priority>${escapeXml(page.priority)}</priority>\n  </url>\n`;
    }

    for (const cat of validCategories) {
      const catSlug = cat.slug || cat.id;
      xml += `  <url>\n    <loc>${escapeXml(`${BASE_SITE_URL}/category/${catSlug}`)}</loc>\n    <changefreq>weekly</changefreq>\n    <priority>0.7</priority>\n  </url>\n`;
    }

    const maxProductUrls = Math.max(
      0,
      SITEMAP_MAX_URLS - staticUrls.length - validCategories.length
    );
    // WooCommerce returns products newest-first by default. If the safety cap
    // is ever reached, keep the sitemap valid and prioritize recently changed
    // catalog entries rather than emitting an oversized <urlset>.
    for (const prod of validProducts.slice(0, maxProductUrls)) {
      const lastMod = prod.date_modified_gmt || prod.date_modified || prod.date_created;
      let lastModTag = "";
      if (lastMod) {
        try {
          const dateStr = new Date(lastMod).toISOString().split("T")[0];
          lastModTag = `\n    <lastmod>${escapeXml(dateStr)}</lastmod>`;
        } catch (_) {}
      }
      xml += `  <url>\n    <loc>${escapeXml(`${BASE_SITE_URL}/product/${prod.id}`)}</loc>${lastModTag}\n    <changefreq>weekly</changefreq>\n    <priority>0.8</priority>\n  </url>\n`;
    }

    xml += `</urlset>`;

      return xml;
    };

    // Cache the generated document and coalesce concurrent cold requests so a
    // sitemap crawl does not launch duplicate full-catalog scans.
    const xml = sitemapCatalogProviderForTesting
      ? await buildSitemapXml()
      : await serverCache.getOrFetch("seo:sitemap_xml", buildSitemapXml, SITEMAP_CACHE_TTL_MS);
    res.setHeader("Content-Type", "application/xml; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=300, s-maxage=300");
    return res.send(xml);
  } catch (error) {
    logger.warn({ err: error.message }, "[SEO] Failed generating dynamic sitemap, returning static fallback");
    res.setHeader("Content-Type", "application/xml; charset=utf-8");
    return res.send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>https://mumbaicollections.in/</loc><priority>1.0</priority></url>\n</urlset>`);
  }
};

router.get("/sitemap.xml", generateSitemapXml);

// Mount proxy middleware for all methods and paths under /api/store
router.use(proxyStoreApi);

export default router;
