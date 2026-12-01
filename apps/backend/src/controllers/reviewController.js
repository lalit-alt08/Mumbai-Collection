import api from "../config/woocommerce.js";
import axios from "axios";
import { httpAgent, httpsAgent } from "../config/httpAgent.js";
import { formatCustomerDisplayName } from "../utils/nameFormatter.js";
import { logError, logger } from "../utils/logger.js";
import { serverCache } from "../utils/memoryCache.js";
import wp from "../services/wordpress.js";

/**
 * In-process promise mutex map for serializing review check + insert per user and product
 */
const reviewMutex = new Map();

/**
 * Standard 404 response for review lookups (prevents IDOR leakage)
 */
const reviewNotFound = (res) =>
  res.status(404).json({
    success: false,
    message: "Review not found.",
  });

/**
 * Invalidate product review and catalog card caches
 */
const invalidateProductReviewCache = (productId) => {
  if (!productId) return;
  serverCache.delete(`reviews:product:${productId}`);
  serverCache.delete(`catalog:product:${productId}`);
};

/**
 * Decode HTML entities returned by WordPress / WooCommerce
 */
const decodeHtmlEntities = (str) => {
  if (!str || typeof str !== "string") return "";
  return str
    .replace(/&#038;/g, "&")
    .replace(/&amp;/g, "&")
    .replace(/&#039;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(dec))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
};

/**
 * Helper to sanitize customer reviewer display name, avoiding email/phone/system fallbacks
 */
const maskReviewerName = (rawName) => {
  const tokens = String(rawName || "").trim().split(/\s+/).filter(Boolean);
  if (tokens.length <= 1) return tokens[0] || "";
  const first = tokens[0];
  const lastInitial = tokens[tokens.length - 1].charAt(0).toUpperCase();
  return `${first} ${lastInitial}.`;
};

/**
 * Helper to sanitize customer reviewer display name, avoiding email/phone/system fallbacks
 * and masking full legal names to privacy-preserving initials (e.g. "Ramesh C.")
 */
const sanitizeReviewerDisplayName = (rawName, fallback = "Customer") => {
  if (!rawName || typeof rawName !== "string") return fallback;
  const name = rawName.trim();
  if (!name) return fallback;

  // Never leak email addresses as reviewer name
  if (name.includes("@")) return fallback;

  // Never leak raw phone numbers as reviewer name
  if (/^\+?\d[\d\s-]{7,}\d$/.test(name)) return fallback;

  // Filter out system placeholders
  const lower = name.toLowerCase();
  if (
    lower === "customer" ||
    lower === "verified customer" ||
    lower === "shopper" ||
    lower === "guest customer" ||
    lower === "mumbaicollection" ||
    lower === "mumbai collection"
  ) {
    return fallback;
  }

  return maskReviewerName(name);
};

/**
 * Helper to fetch customer email and display name from session and WordPress
 */
const getCustomerDetails = async (req) => {
  const userId = req.user?.id || req.wpUserId;
  let reviewerName = (req.user?.name || "").trim() || "Customer";
  let reviewerEmail = (req.user?.email || req.wpUserEmail || "").trim();

  if (!reviewerEmail && userId) {
    reviewerEmail = `customer_${userId}@mumbai-collection.local`;
  }

  // Check email-to-name cache first
  if (reviewerName === "Customer" && reviewerEmail.includes("@")) {
    const cachedName = serverCache.get(`customer:email_name:${reviewerEmail.toLowerCase()}`);
    if (cachedName && cachedName !== "Customer") {
      reviewerName = cachedName;
    }
  }

  // If reviewer name is default/empty, attempt WordPress lookup (cached 5 min)
  if (reviewerName === "Customer" && (req.wpAuthCookie || userId)) {
    const cacheKey = `customer:review_details:${userId || req.wpAuthCookie?.slice(0, 32)}`;
    const cached = serverCache.get(cacheKey);
    if (cached) {
      if (cached.reviewerName && reviewerName === "Customer") reviewerName = cached.reviewerName;
      if (cached.reviewerEmail && !reviewerEmail.includes("@")) reviewerEmail = cached.reviewerEmail;
    } else {
      if (req.wpAuthCookie && process.env.WORDPRESS_URL) {
        try {
          const meRes = await axios.get(
            `${process.env.WORDPRESS_URL}/wp-json/mumbai-auth/v1/me`,
            {
              headers: { Cookie: req.wpAuthCookie },
              httpAgent,
              httpsAgent,
              timeout: 4000,
            }
          );
          if (meRes.data?.email && !reviewerEmail.includes("@")) {
            reviewerEmail = meRes.data.email;
          }
          const possibleName = (
            meRes.data?.name ||
            meRes.data?.display_name ||
            meRes.data?.user?.display_name ||
            ""
          ).trim();
          if (possibleName && sanitizeReviewerDisplayName(possibleName, "") !== "") {
            reviewerName = possibleName;
          }
        } catch (_) {}
      }

      if (reviewerName === "Customer" && userId && process.env.WORDPRESS_URL && process.env.MUMBAI_INTERNAL_API_KEY) {
        try {
          const profRes = await axios.get(
            `${process.env.WORDPRESS_URL}/wp-json/mumbai-auth/v1/profile`,
            {
              headers: {
                "X-Mumbai-Internal-Key": process.env.MUMBAI_INTERNAL_API_KEY,
                "X-Mumbai-User-ID": String(userId),
              },
              httpAgent,
              httpsAgent,
              timeout: 4000,
            }
          );
          const fullName = (
            profRes.data?.profile?.full_name ||
            profRes.data?.full_name ||
            ""
          ).trim();
          if (fullName && sanitizeReviewerDisplayName(fullName, "") !== "") {
            reviewerName = fullName;
          }
        } catch (_) {}
      }

      if (reviewerName === "Customer" && userId) {
        try {
          const custRes = await api.get(`customers/${userId}`);
          const custData = custRes?.data;
          if (custData) {
            const nameFromCust = formatCustomerDisplayName(
              custData.first_name,
              custData.last_name,
              custData.username || ""
            );
            if (nameFromCust && sanitizeReviewerDisplayName(nameFromCust, "") !== "") {
              reviewerName = nameFromCust;
            }
          }
        } catch (_) {}
      }

      if (reviewerName !== "Customer" || (reviewerEmail && reviewerEmail.includes("@"))) {
        serverCache.set(cacheKey, { reviewerName, reviewerEmail }, 300000);
      }
    }
  }

  if (reviewerName !== "Customer" && reviewerEmail && reviewerEmail.includes("@")) {
    serverCache.set(`customer:email_name:${reviewerEmail.toLowerCase()}`, reviewerName, 86400000);
  }

  return { userId, reviewerName, reviewerEmail };
};

/**
 * Get Reviews and Rating Summary for a Product
 */
export const getProductReviews = async (req, res) => {
  try {
    const productId = Number(req.params.productId);
    if (!productId || isNaN(productId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid product ID.",
      });
    }

    // Resolve current authenticated customer's email and name directly from session (no slow WP calls on read)
    const currentCustomerEmail = (req.user?.email || req.wpUserEmail || "").toLowerCase().trim();
    const currentCustomerName = (req.user?.name || "").trim();

    // High-performance public single-flight read-through cache (5-minute TTL)
    const publicCacheKey = `reviews:product:${productId}`;
    const publicReviewData = await serverCache.getOrFetch(
      publicCacheKey,
      async () => {
        const [latestReviewsResult, summaryResult] = await Promise.allSettled([
          api.get("products/reviews", {
            product: [productId],
            status: "approved",
            per_page: 50,
            page: 1,
            order: "desc",
            orderby: "date",
          }),
          wp.get(`/wp-json/mumbai-auth/v1/catalog/products/${productId}/review-summary`),
        ]);

        if (latestReviewsResult.status !== "fulfilled") {
          throw latestReviewsResult.reason;
        }
        const latestReviewsRes = latestReviewsResult.value;
        const rawLatest50 = Array.isArray(latestReviewsRes?.data) ? latestReviewsRes.data : [];
        let summary = summaryResult.status === "fulfilled" ? (summaryResult.value?.data || {}) : {};
        if (summaryResult.status !== "fulfilled") {
          logger.warn(
            { productId, err: summaryResult.reason?.message },
            "Exact review aggregate unavailable; using WooCommerce product totals"
          );
          const productRes = await api.get(`products/${productId}`, {
            _fields: "id,average_rating,rating_count",
          });
          summary = {
            totalReviews: Number(productRes.data?.rating_count) || 0,
            averageRating: Number(productRes.data?.average_rating) || 0,
            ratingDistribution: { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 },
          };
        }
        const ratingDistribution = summary.ratingDistribution || { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
        const totalReviews = Number(summary.totalReviews) || 0;
        const averageRating = Number(summary.averageRating) || 0;

        const formattedReviews = rawLatest50.map((r) => {
          const ratingNum = Math.max(1, Math.min(5, Number(r.rating) || 5));

          // Strip HTML tags using safe regex while preserving text like "<3" and "a < b"
          const cleanReview = decodeHtmlEntities(
            String(r.review || "").replace(/<\/?[a-z][^>]*>/gi, "")
          ).trim();

          let reviewerDisplay = sanitizeReviewerDisplayName(r.reviewer, "Customer");
          if (reviewerDisplay === "Customer" && r.reviewer_email) {
            const cachedReviewer = serverCache.get(`customer:email_name:${r.reviewer_email.toLowerCase()}`);
            if (cachedReviewer && cachedReviewer !== "Customer") {
              reviewerDisplay = cachedReviewer;
            }
          }

          return {
            id: r.id,
            productId: r.product_id,
            rating: ratingNum,
            reviewer: reviewerDisplay,
            reviewerEmail: (r.reviewer_email || "").toLowerCase().trim(),
            review: cleanReview,
            verified: Boolean(r.verified),
            dateCreated: r.date_created,
          };
        });

        return {
          productId,
          averageRating,
          totalReviews,
          ratingDistribution,
          reviews: formattedReviews,
        };
      },
      900000 // 15-minute fallback for direct wp-admin moderation; API writes invalidate immediately
    );

    // Dynamic, user-specific mapping for current requester (prevents cross-user cache leakage)
    const clientReviews = publicReviewData.reviews.map((r) => {
      const isOwner = Boolean(
        currentCustomerEmail &&
        r.reviewerEmail &&
        r.reviewerEmail === currentCustomerEmail
      );

      let reviewerDisplay = r.reviewer;
      if (isOwner && reviewerDisplay === "Customer" && currentCustomerName && currentCustomerName !== "Customer") {
        reviewerDisplay = currentCustomerName;
      }

      return {
        id: r.id,
        productId: r.productId,
        rating: r.rating,
        reviewer: reviewerDisplay,
        review: r.review,
        verified: r.verified,
        dateCreated: r.dateCreated,
        isOwner,
      };
    });

    if (typeof res.set === "function") {
      res.set("Cache-Control", "private, no-cache");
    } else if (typeof res.setHeader === "function") {
      res.setHeader("Cache-Control", "private, no-cache");
    }
    res.json({
      success: true,
      productId: publicReviewData.productId,
      averageRating: publicReviewData.averageRating,
      totalReviews: publicReviewData.totalReviews,
      ratingDistribution: publicReviewData.ratingDistribution,
      reviews: clientReviews,
    });
  } catch (error) {
    logError(req, error, "Get product reviews error");
    res.status(500).json({
      success: false,
      message: "Failed to load product reviews.",
      reviews: [],
      averageRating: 0,
      totalReviews: 0,
    });
  }
};

/**
 * Submit or Update a Product Review (1 per customer/product)
 */
export const createOrUpdateReview = async (req, res) => {
  try {
    const productId = Number(req.params.productId);
    if (!productId || isNaN(productId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid product ID.",
      });
    }

    const userId = req.user?.id || req.wpUserId;
    if (!userId) {
      return res.status(401).json({ success: false, message: "Please sign in to submit a review." });
    }

    let isSuspended;
    try {
      const { data } = await wp.get(`/wp-json/mumbai-auth/v1/internal/customer-suspension/${userId}`, { timeout: 8000 });
      if (typeof data?.is_suspended !== "boolean") throw new Error("Invalid suspension status");
      isSuspended = data.is_suspended;
    } catch (error) {
      logError(req, error, "Review suspension check failed");
      return res.status(503).json({
        success: false,
        code: "SUSPENSION_STATUS_UNAVAILABLE",
        message: "Unable to verify review eligibility. Please try again.",
      });
    }

    if (isSuspended) {
      return res.status(403).json({
        success: false,
        code: "CUSTOMER_SUSPENDED",
        message: "Your account is currently suspended and you cannot submit product reviews.",
      });
    }

    const { rating, review } = req.body;
    const ratingNum = Number(rating);

    if (!ratingNum || !Number.isInteger(ratingNum) || ratingNum < 1 || ratingNum > 5) {
      return res.status(400).json({
        success: false,
        message: "Rating must be a whole number between 1 and 5 stars.",
      });
    }

    if (!review || typeof review !== "string" || !review.trim()) {
      return res.status(400).json({
        success: false,
        message: "Please write a review comment.",
      });
    }

    if (review.trim().length > 2000) {
      return res.status(400).json({
        success: false,
        message: "Review cannot exceed 2000 characters.",
      });
    }

    let { reviewerName, reviewerEmail } = await getCustomerDetails(req);

    if (!reviewerEmail) {
      return res.status(401).json({
        success: false,
        message: "Please sign in to submit a review.",
      });
    }

    // Sanitize review text: strip HTML tags but preserve text like "<3" and "5 > 4"
    const cleanReview = review.replace(/<\/?[a-z][^>]*>/gi, "").trim();

    // Acquire per-key in-process mutex to serialize check + insert per customer and product
    const mutexKey = `${userId || reviewerEmail}:${productId}`;
    while (reviewMutex.has(mutexKey)) {
      try {
        await reviewMutex.get(mutexKey);
      } catch (_) {}
    }

    let releaseMutex;
    const mutexPromise = new Promise((resolve) => {
      releaseMutex = resolve;
    });
    reviewMutex.set(mutexKey, mutexPromise);

    try {
      // Check the indexed WordPress comment table so reviews beyond the first
      // WooCommerce REST page cannot bypass the one-review-per-customer rule.
      let existingReviewId = null;
      try {
        const existingReviewRes = await wp.get(
          `/wp-json/mumbai-auth/v1/catalog/products/${productId}/review-exists`,
          { params: { email: reviewerEmail } }
        );
        if (existingReviewRes?.data?.exists) {
          existingReviewId = existingReviewRes.data.reviewId;
        }
      } catch (lookupError) {
        logger.warn(
          { productId, err: lookupError?.message },
          "Indexed review lookup unavailable; using paginated compatibility check"
        );
        for (let page = 1; page <= 50 && !existingReviewId; page += 1) {
          const pageRes = await api.get("products/reviews", {
            product: [productId],
            status: "all",
            per_page: 100,
            page,
          });
          const list = Array.isArray(pageRes?.data) ? pageRes.data : [];
          const match = list.find((item) =>
            item.reviewer_email &&
            item.reviewer_email.toLowerCase() === reviewerEmail.toLowerCase()
          );
          if (match) existingReviewId = match.id;
          const totalPages = Number(pageRes.headers?.["x-wp-totalpages"]);
          if (list.length < 100 || (Number.isFinite(totalPages) && page >= totalPages)) break;
        }
      }
      if (existingReviewId) {
        return res.status(409).json({
          success: false,
          code: "ALREADY_REVIEWED",
          message: "You have already reviewed this product. Each customer can submit one review.",
          reviewId: existingReviewId,
        });
      }

      // Create new review
      const sanitizedReviewerName = sanitizeReviewerDisplayName(reviewerName, "Customer");
      const createRes = await api.post("products/reviews", {
        product_id: productId,
        reviewer: sanitizedReviewerName,
        reviewer_email: reviewerEmail,
        rating: ratingNum,
        review: cleanReview,
        status: "approved",
      });

      const resultReview = createRes.data;

      // Targeted cache invalidation: invalidate only this product's reviews and product card cache
      invalidateProductReviewCache(productId);

      return res.status(200).json({
        success: true,
        message: "Thank you! Your review has been submitted.",
        review: {
          id: resultReview.id,
          productId: resultReview.product_id,
          rating: resultReview.rating,
          reviewer: sanitizeReviewerDisplayName(resultReview.reviewer || sanitizedReviewerName, "Customer"),
          review: cleanReview,
          verified: Boolean(resultReview.verified),
          dateCreated: resultReview.date_created,
          isOwner: true,
        },
      });
    } finally {
      reviewMutex.delete(mutexKey);
      if (releaseMutex) releaseMutex();
    }
  } catch (error) {
    logError(req, error, "Submit review error");
    return res.status(500).json({
      success: false,
      message:
        error.response?.data?.message ||
        error.message ||
        "Failed to submit review.",
    });
  }
};

/**
 * Delete Own Review
 */
export const deleteReview = async (req, res) => {
  try {
    const reviewId = Number(req.params.reviewId);
    if (!reviewId || isNaN(reviewId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid review ID.",
      });
    }

    const { reviewerEmail } = await getCustomerDetails(req);

    // Fetch review to verify customer ownership
    let reviewData;
    try {
      const reviewRes = await api.get(`products/reviews/${reviewId}`);
      reviewData = reviewRes.data;
    } catch (_) {
      // Nonexistent review in WooCommerce -> generic 404 (prevents leaking 500 error)
      return reviewNotFound(res);
    }

    // Ownership check: If review does not exist or belongs to another user, return 404
    // (Prevents IDOR resource enumeration and avoids leaking review existence via 403)
    if (
      !reviewData ||
      !reviewData.reviewer_email ||
      reviewData.reviewer_email.toLowerCase() !== (reviewerEmail || "").toLowerCase()
    ) {
      return reviewNotFound(res);
    }

    await api.delete(`products/reviews/${reviewId}`, {
      force: true,
    });

    // Note: Delete-then-re-post remains permitted by design. Rate limiting (reviewLimiter: 5/15m) bounds submissions.
    invalidateProductReviewCache(reviewData?.product_id);

    return res.json({
      success: true,
      message: "Review deleted successfully.",
    });
  } catch (error) {
    logError(req, error, "Delete review error");
    return res.status(500).json({
      success: false,
      message: "Failed to delete review.",
    });
  }
};
