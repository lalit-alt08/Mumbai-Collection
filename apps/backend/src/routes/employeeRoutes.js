import express from "express";
import multer from "multer";

import {
  getEmployeeOrders,
  getEmployeePackingAlarms,
  updateOrderStatus,
  confirmOrderDeliveryReview,
  bulkDispatchOrders,
  sendOrderRefundEmail,
  getEmployeeOverview,
  uploadEmployeeMedia,
  deleteEmployeeMedia,
  acknowledgeEmployeeOrder,
  getEmployeePushPublicKey,
  subscribeEmployeePush,
  unsubscribeEmployeePush,
} from "../controllers/employeeController.js";
import { handleEmployeeOrderStream } from "../services/orderNotificationService.js";

import {
  getAdminProducts,
  getAdminProductById,
  updateProduct,
  createProduct,
  deleteProduct,
} from "../controllers/adminProductController.js";

import {
  getAdminCategories,
  createCategory,
  updateCategory,
  reorderCategories,
} from "../controllers/adminCategoryController.js";

import {
  getEmployeeBanners,
  updateEmployeeBanners,
  uploadBannerVideo,
} from "../controllers/bannerController.js";

import { requireAuth } from "../middlewares/authMiddleware.js";
import { requireRole } from "../middlewares/roleMiddleware.js";
import { requireIdempotency } from "../middlewares/idempotencyMiddleware.js";
import {
  EMPLOYEE_MAX_IMAGE_SIZE_BYTES,
  validateImageBuffer,
} from "../utils/imageValidator.js";
import {
  MAX_VIDEO_SIZE_BYTES,
  validateMp4Buffer,
} from "../utils/videoValidator.js";
import { staffAccountLimiter, staffBulkLimiter, staffStreamLimiter, uploadLimiter } from "../middlewares/rateLimiter.js";
import { schemas, validateRequest } from "../middlewares/requestValidation.js";

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: EMPLOYEE_MAX_IMAGE_SIZE_BYTES,
  },
  fileFilter: (req, file, cb) => {
    // Do not trust the client-provided MIME type. The authoritative
    // content/dimension validator runs after Multer has buffered the file.
    cb(null, true);
  },
});

const handleImageUpload = (req, res, next) => {
  upload.single("image")(req, res, (err) => {
    if (err) {
      if (err.code === "LIMIT_FILE_SIZE") {
        return res.status(400).json({
          success: false,
          message: "File size exceeds the 5MB limit.",
        });
      }
      return res.status(400).json({
        success: false,
        message: err.message || "Invalid image upload.",
      });
    }

    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: "No image file provided.",
      });
    }

    const validation = validateImageBuffer(req.file, {
      maxFileSizeBytes: EMPLOYEE_MAX_IMAGE_SIZE_BYTES,
    });
    if (!validation.valid) {
      return res.status(400).json({
        success: false,
        message: validation.message,
      });
    }

    next();
  });
};

const videoUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_VIDEO_SIZE_BYTES,
  },
  fileFilter: (req, file, cb) => {
    // Content and H.264 codec validation runs after buffering
    cb(null, true);
  },
});

const handleVideoUpload = (req, res, next) => {
  videoUpload.single("video")(req, res, (err) => {
    if (err) {
      if (err.code === "LIMIT_FILE_SIZE") {
        return res.status(400).json({
          success: false,
          message: "File size exceeds the 5MB limit for banner videos.",
        });
      }
      return res.status(400).json({
        success: false,
        message: err.message || "Invalid video upload.",
      });
    }

    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: "No video file provided.",
      });
    }

    const validation = validateMp4Buffer(req.file.buffer, {
      maxSizeBytes: MAX_VIDEO_SIZE_BYTES,
    });
    if (!validation.valid) {
      return res.status(400).json({
        success: false,
        message: validation.message,
      });
    }

    next();
  });
};

const router = express.Router();

const ALLOWED_EMPLOYEE_ROLES = ["employee", "administrator"];
const requireStaff = [requireAuth("employee"), requireRole(ALLOWED_EMPLOYEE_ROLES)];

// Employee Dashboard / Operations Overview Counts
router.get(
  "/overview",
  ...requireStaff,
  staffAccountLimiter,
  getEmployeeOverview
);

// Orders & Dispatch Management (Real-time SSE Stream & Filtered Lists)
router.get(
  "/orders/stream",
  ...requireStaff,
  staffStreamLimiter,
  handleEmployeeOrderStream
);

router.get(
  "/orders",
  ...requireStaff,
  staffAccountLimiter,
  validateRequest({ query: schemas.pagination }),
  getEmployeeOrders
);

router.get(
  "/orders/packing-alarms",
  ...requireStaff,
  staffAccountLimiter,
  getEmployeePackingAlarms
);

router.post(
  "/orders/bulk-status",
  ...requireStaff,
  staffBulkLimiter,
  bulkDispatchOrders
);

router.post(
  "/orders/:id/acknowledge",
  ...requireStaff,
  staffAccountLimiter,
  validateRequest({ params: schemas.idParam }),
  acknowledgeEmployeeOrder
);

router.get(
  "/push/vapid-public-key",
  ...requireStaff,
  staffAccountLimiter,
  getEmployeePushPublicKey
);

router.post(
  "/push/subscribe",
  ...requireStaff,
  staffAccountLimiter,
  subscribeEmployeePush
);

router.post(
  "/push/unsubscribe",
  ...requireStaff,
  staffAccountLimiter,
  unsubscribeEmployeePush
);

router.patch(
  "/orders/:id/status",
  ...requireStaff,
  staffAccountLimiter,
  validateRequest({ params: schemas.idParam, body: schemas.orderStatus }),
  updateOrderStatus
);

router.post(
  "/orders/:id/delivery-review",
  ...requireStaff,
  staffAccountLimiter,
  validateRequest({ params: schemas.idParam }),
  confirmOrderDeliveryReview
);

router.post(
  "/orders/:id/refund-email",
  ...requireStaff,
  staffAccountLimiter,
  validateRequest({ params: schemas.idParam }),
  sendOrderRefundEmail
);

// Products & Inventory Management (Product deletion is an approved business requirement for employees)
router.get(
  "/products",
  ...requireStaff,
  staffAccountLimiter,
  validateRequest({ query: schemas.pagination }),
  getAdminProducts
);

router.get(
  "/products/:id",
  ...requireStaff,
  staffAccountLimiter,
  validateRequest({ params: schemas.idParam }),
  getAdminProductById
);

router.get(
  "/categories",
  ...requireStaff,
  staffAccountLimiter,
  getAdminCategories
);

router.post(
  "/categories",
  ...requireStaff,
  staffAccountLimiter,
  requireIdempotency,
  validateRequest({ body: schemas.categoryCreate }),
  createCategory
);

router.put(
  "/categories/reorder",
  ...requireStaff,
  staffBulkLimiter,
  requireIdempotency,
  validateRequest({ body: schemas.categoryReorder }),
  reorderCategories
);

router.put(
  "/categories/:id",
  ...requireStaff,
  staffAccountLimiter,
  requireIdempotency,
  validateRequest({ params: schemas.idParam, body: schemas.categoryUpdate }),
  updateCategory
);

router.post(
  "/products",
  ...requireStaff,
  staffAccountLimiter,
  requireIdempotency,
  validateRequest({ body: schemas.productCreate }),
  createProduct
);

router.put(
  "/products/:id",
  ...requireStaff,
  staffAccountLimiter,
  validateRequest({ params: schemas.idParam, body: schemas.productUpdate }),
  updateProduct
);

router.patch(
  "/products/:id",
  ...requireStaff,
  staffAccountLimiter,
  validateRequest({ params: schemas.idParam, body: schemas.productUpdate }),
  updateProduct
);

router.delete(
  "/products/:id",
  ...requireStaff,
  staffAccountLimiter,
  validateRequest({ params: schemas.idParam }),
  deleteProduct
);

router.post(
  "/upload",
  ...requireStaff,
  staffAccountLimiter,
  uploadLimiter,
  handleImageUpload,
  uploadEmployeeMedia
);

router.delete(
  "/media/:id",
  ...requireStaff,
  staffAccountLimiter,
  deleteEmployeeMedia
);

// Homepage Banners Management (Max 3)
router.get(
  "/banners",
  ...requireStaff,
  staffAccountLimiter,
  getEmployeeBanners
);

router.post(
  "/banners/video",
  ...requireStaff,
  staffAccountLimiter,
  uploadLimiter,
  handleVideoUpload,
  uploadBannerVideo
);

router.put(
  "/banners",
  ...requireStaff,
  staffAccountLimiter,
  requireIdempotency,
  updateEmployeeBanners
);

export default router;
