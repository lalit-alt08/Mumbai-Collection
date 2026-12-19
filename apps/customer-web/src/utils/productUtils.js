/**
 * Utility functions for product data presentation across customer-web
 */

/**
 * Strips marketplace scraper artifacts and noisy SEO keywords from product titles.
 * E.g. "Click to see full view 2 VIDEOS DOMS 14 Shades Brush Pen Box Pack | Super Soft Tip..."
 * becomes "DOMS 14 Shades Brush Pen Box Pack".
 *
 * @param {string} rawTitle
 * @returns {string}
 */
export function cleanProductTitle(rawTitle) {
  if (!rawTitle || typeof rawTitle !== "string") return "";

  let clean = rawTitle.trim();

  // Decode common HTML entities from marketplace/WooCommerce scrapes
  clean = clean
    .replace(/&amp;/g, "&")
    .replace(/&#038;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");

  // Strip prefix garbage such as "Click to see full view", "2 VIDEOS", "5 IMAGES"
  clean = clean
    .replace(/^(?:click\s+to\s+see\s+full\s+view\s*)?(?:\d+\s*(?:videos?|images?)\s*)?/i, "")
    .trim();

  // If title has pipe-delimited SEO keywords, take the primary product name segment
  if (clean.includes("|")) {
    const parts = clean
      .split("|")
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts[0] && parts[0].length >= 5) {
      clean = parts[0];
    }
  }

  return clean || rawTitle.trim();
}

export function getProductStock(product, cartItem = null) {
  const backordersAllowed = product?.backorders_allowed === true || cartItem?.backorders_allowed === true;
  const managesStock = product?.manage_stock === true &&
    product.stock_quantity !== null &&
    product.stock_quantity !== undefined &&
    product.stock_quantity !== "";
  const quantity = managesStock ? Number(product.stock_quantity) : null;

  const cartItemOutOfStock =
    cartItem?.quantity_limits?.maximum === 0 ||
    ((cartItem?.stock_status === "outofstock" || cartItem?.is_in_stock === false || Boolean(cartItem?.isOutOfStock)) &&
      (!managesStock || !Number.isFinite(quantity) || quantity <= 0));

  const isOutOfStock = !backordersAllowed && (
    cartItemOutOfStock ||
    product?.stock_status === "outofstock" ||
    (managesStock && (!Number.isFinite(quantity) || quantity <= 0))
  );

  const maxLimit = typeof cartItem?.quantity_limits?.maximum === "number"
    ? cartItem.quantity_limits.maximum
    : null;

  let maxStock;
  if (isOutOfStock) {
    maxStock = 0;
  } else if (backordersAllowed) {
    maxStock = 99;
  } else if (managesStock && Number.isFinite(quantity)) {
    maxStock = Math.max(0, quantity);
  } else if (maxLimit !== null) {
    maxStock = maxLimit;
  } else {
    maxStock = 99;
  }

  return { maxStock, isOutOfStock, availableStock: backordersAllowed ? null : maxStock, backordersAllowed };
}

export function buildProductOfferSchema(product) {
  if (!product || typeof product !== "object") return null;

  const rawPrice =
    product.price !== undefined && product.price !== null && product.price !== ""
      ? product.price
      : product.regular_price;

  if (rawPrice === undefined || rawPrice === null || String(rawPrice).trim() === "") {
    return null;
  }

  const parsedPrice = Number(rawPrice);
  if (!Number.isFinite(parsedPrice) || parsedPrice < 0) {
    return null;
  }

  const { isOutOfStock, backordersAllowed } = getProductStock(product);
  const unavailable = isOutOfStock || (!backordersAllowed && product.in_stock === false);

  let availability = "https://schema.org/InStock";
  if (unavailable) {
    availability = "https://schema.org/OutOfStock";
  } else if (backordersAllowed && product.stock_status === "onbackorder") {
    availability = "https://schema.org/BackOrder";
  }

  return {
    "@type": "Offer",
    priceCurrency: "INR",
    price: String(rawPrice).trim(),
    availability,
    seller: {
      "@type": "Organization",
      name: "Mumbai Collection",
    },
  };
}

export function getRemainingStock(product, quantityInCart = 0, cartItem = null) {
  const { maxStock, isOutOfStock } = getProductStock(product, cartItem);
  if (isOutOfStock) return 0;
  const currentQuantity = Math.max(0, Number(quantityInCart) || 0);
  return Math.max(0, maxStock - currentQuantity);
}

/**
 * Parses WooCommerce Store API error response to extract stock availability.
 * E.g. "You cannot add that amount of \"Keychain watch\" to the cart because there is not enough stock (0 remaining)."
 *
 * @param {any} error
 * @returns {{ isStockError: boolean, remaining: number|null, isOutOfStock: boolean }}
 */
export function parseCartStockError(error) {
  const response = error?.response?.data;
  const code = String(response?.code || "").toLowerCase();
  const rawMsg = String(response?.message || "");

  // Match e.g. "(0 remaining)" or "(2 remaining)"
  const match = rawMsg.match(/\((\d+)\s+remaining\)/i);
  if (match) {
    const remaining = parseInt(match[1], 10);
    return {
      isStockError: true,
      remaining,
      isOutOfStock: remaining <= 0,
    };
  }

  if (
    code.includes("out_of_stock") ||
    code.includes("partially_out_of_stock") ||
    /out of stock|not enough stock|insufficient stock/i.test(rawMsg)
  ) {
    return {
      isStockError: true,
      remaining: 0,
      isOutOfStock: true,
    };
  }

  if (/stock|inventory|quantity|available/i.test(`${code} ${rawMsg}`)) {
    return {
      isStockError: true,
      remaining: 0,
      isOutOfStock: true,
    };
  }

  return {
    isStockError: false,
    remaining: null,
    isOutOfStock: false,
  };
}

export function getCartFailureMessage(error) {
  if (error?.pendingCartLockHandled) return "";
  const stockInfo = parseCartStockError(error);
  if (stockInfo.isStockError) {
    if (stockInfo.remaining === 0 || stockInfo.isOutOfStock) {
      return "This item is now out of stock.";
    }
    if (typeof stockInfo.remaining === "number" && stockInfo.remaining > 0) {
      return `Only ${stockInfo.remaining} item${stockInfo.remaining > 1 ? "s" : ""} left in stock.`;
    }
    return "Stock changed while adding this item. Availability has been refreshed.";
  }
  return "Unable to update cart. Please try again.";
}

/**
 * Fisher-Yates (Knuth) unbiased array shuffle.
 * Returns a new shuffled array without mutating the input array.
 *
 * @template T
 * @param {T[]} items
 * @returns {T[]}
 */
export function shuffleProducts(items) {
  if (!Array.isArray(items) || items.length <= 1) return items ? [...items] : [];
  const shuffled = [...items];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

const PRODUCT_ORDER_SESSION_KEY = "mumbai_collection_product_order_seed_v1";
let fallbackProductOrderSeed = null;
const fallbackProductOrders = new Map();

/** Reuse one random ordering seed for the lifetime of this browser tab/app session. */
export function getSessionProductOrderSeed() {
  try {
    const savedSeed = window.sessionStorage.getItem(PRODUCT_ORDER_SESSION_KEY);
    if (savedSeed) return savedSeed;

    const seed = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    window.sessionStorage.setItem(PRODUCT_ORDER_SESSION_KEY, seed);
    return seed;
  } catch {
    // Keep a stable in-memory seed when storage is disabled or unavailable.
    if (!fallbackProductOrderSeed) {
      fallbackProductOrderSeed = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    }
    return fallbackProductOrderSeed;
  }
}

function hashProductOrderKey(value) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * Preserve the order of products already seen in this session. New products are
 * appended in a session-random order, so catalog refreshes cannot move existing cards.
 */
export function orderProductsForSession(items, seed = getSessionProductOrderSeed(), scope = "catalog", { retainUnseen = false } = {}) {
  if (!Array.isArray(items) || items.length === 0) return items ? [...items] : [];

  const inStock = [];
  const outOfStock = [];

  for (const product of items) {
    const { isOutOfStock } = getProductStock(product);
    if (isOutOfStock) {
      outOfStock.push(product);
    } else {
      inStock.push(product);
    }
  }

  const orderGroup = (groupItems, groupScope) => {
    if (groupItems.length === 0) return [];
    const scopeKey = `${PRODUCT_ORDER_SESSION_KEY}:${groupScope}`;
    let savedIds = [];
    try {
      const parsed = JSON.parse(window.sessionStorage.getItem(scopeKey) || "[]");
      if (Array.isArray(parsed)) savedIds = parsed.map(String);
      if (savedIds.length === 0) savedIds = fallbackProductOrders.get(groupScope) || [];
    } catch {
      savedIds = fallbackProductOrders.get(groupScope) || [];
    }

    const productById = new Map();
    groupItems.forEach((product, index) => {
      const id = product?.id == null ? `index-${index}` : String(product.id);
      if (!productById.has(id)) productById.set(id, product);
    });

    const nextIds = retainUnseen ? [...savedIds] : savedIds.filter((id) => productById.has(id));
    const knownIds = new Set(nextIds);
    const newIds = [...productById.keys()]
      .filter((id) => !knownIds.has(id))
      .sort((a, b) => hashProductOrderKey(`${seed}:${a}`) - hashProductOrderKey(`${seed}:${b}`) || a.localeCompare(b));
    nextIds.push(...newIds);

    try {
      window.sessionStorage.setItem(scopeKey, JSON.stringify(nextIds));
    } catch {}
    fallbackProductOrders.set(groupScope, nextIds);

    return nextIds.map((id) => productById.get(id)).filter(Boolean);
  };

  return [...orderGroup(inStock, `${scope}:in_stock`), ...orderGroup(outOfStock, `${scope}:out_of_stock`)];
}

/**
 * Reshuffles category products dynamically on each page visit/refresh.
 * Prioritizes available in-stock items first (in randomized order) so every product
 * gets equal visibility, while placing out-of-stock items at the tail of the list.
 *
 * @param {Array<Object>} products
 * @param {string|null} [seed=null]
 * @returns {Array<Object>}
 */
export function reshuffleCategoryProducts(products, seed = null) {
  if (!Array.isArray(products) || products.length <= 1) return products ? [...products] : [];

  const inStock = [];
  const outOfStock = [];

  for (const product of products) {
    const { isOutOfStock } = getProductStock(product);
    if (isOutOfStock) {
      outOfStock.push(product);
    } else {
      inStock.push(product);
    }
  }

  const shuffle = (list) => {
    if (!seed) return shuffleProducts(list);
    return [...list].sort(
      (a, b) =>
        hashProductOrderKey(`${seed}:${a?.id}`) - hashProductOrderKey(`${seed}:${b?.id}`) ||
        String(a?.id).localeCompare(String(b?.id))
    );
  };

  return [...shuffle(inStock), ...shuffle(outOfStock)];
}

/**
 * Filters out out-of-stock products and dynamically shuffles the remaining
 * in-stock products for the "You may also like" recommendation section.
 * Out-of-stock items are completely excluded so customers only see products they can purchase.
 *
 * @param {Array<Object>} products
 * @returns {Array<Object>}
 */
export function filterAndShuffleRelatedProducts(products) {
  if (!Array.isArray(products) || products.length === 0) return [];

  const inStockOnly = products.filter((product) => {
    const { isOutOfStock } = getProductStock(product);
    return !isOutOfStock;
  });

  return shuffleProducts(inStockOnly);
}

/** Interleave catalog items by primary category while retaining each category's order. */
export function mixProductsByCategory(products) {
  if (!Array.isArray(products) || products.length === 0) return [];
  const pools = new Map();
  const seen = new Set();

  for (const product of products) {
    if (product?.id == null || seen.has(String(product.id))) continue;
    seen.add(String(product.id));
    const category = Array.isArray(product.categories)
      ? product.categories.find((item) => item?.id != null)
      : null;
    const key = category ? String(category.id) : "uncategorized";
    if (!pools.has(key)) pools.set(key, []);
    pools.get(key).push(product);
  }

  const queues = [...pools.values()];
  const mixed = [];
  while (queues.length) {
    for (let index = queues.length - 1; index >= 0; index -= 1) {
      const product = queues[index].shift();
      if (product) mixed.push(product);
      if (queues[index].length === 0) queues.splice(index, 1);
    }
  }
  return mixed;
}

export function formatSubcategoryName(rawName, parentName = "") {
  if (!rawName || typeof rawName !== "string") return "";
  const name = rawName.trim();
  const parent = (parentName || "").trim();

  if (parent) {
    const escapedParent = parent.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const prefixRegex = new RegExp("^" + escapedParent + "\\s*[-â€“â€”/:]\\s*", "i");
    if (prefixRegex.test(name)) {
      const stripped = name.replace(prefixRegex, "").trim();
      if (stripped.length > 0) return stripped;
    }
  }

  return name;
}
