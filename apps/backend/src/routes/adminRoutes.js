import express from "express";
import multer from "multer";
import { getPaymentExceptions, retryPaymentException } from "../controllers/adminPaymentExceptionsController.js";

import {
  getDashboardOverview,
  getAdminAnalytics,
  getAdminAnalyticsReport,
} from "../controllers/adminAnalyticsController.js";

import {
  getAdminProducts,
  getAdminProductOptions,
  updateProduct,
  deleteProduct,
  createProduct,
  uploadProductImage,
  triggerOrphanCleanup,
} from "../controllers/adminProductController.js";

import {
  getAdminCustomers,
  getCustomerSuggestions,
  getAdminCustomerOrders,
  getAdminCustomerPayments,
  lookupAdminPaymentReference,
} from "../controllers/adminCustomerController.js";

import {
  getAdminOrders,
  updateAdminOrderStatus,
} from "../controllers/adminOrderController.js";

import {
  getAdminEmployees,
  requestEmployeeAccess,
  removeEmployeeInvitation,
  archiveEmployee,
  approveEmployee,
  rejectEmployee,
  updateEmployeeStatus,
  revokeEmployeeSessions,
} from "../controllers/adminEmployeeController.js";

import {
  getAdminStoreHours,
  updateAdminStoreHours,
  toggleAdminPeakHours,
} from "../controllers/adminStoreHoursController.js";

import {
  lookupCustomerSuspension,
  suspendCustomer,
  unsuspendCustomer,
} from "../controllers/adminCustomerSuspensionController.js";

import { requireAuth } from "../middlewares/authMiddleware.js";
import { requireRole } from "../middlewares/roleMiddleware.js";
import { requireIdempotency } from "../middlewares/idempotencyMiddleware.js";
import { validateImageBuffer } from "../utils/imageValidator.js";
import { staffAccountLimiter, staffBulkLimiter, staffReportLimiter, uploadLimiter } from "../middlewares/rateLimiter.js";
import { schemas, validateRequest } from "../middlewares/requestValidation.js";

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024, // 10MB max
  },
  fileFilter: (req, file, cb) => {
    const allowedTypes = [
      "image/jpeg",
      "image/png",
      "image/webp",
      "image/gif",
    ];

    if (!allowedTypes.includes(file.mimetype)) {
      const err = new Error("Only image files (JPEG, PNG, WebP, GIF) are allowed.");
      err.code = "INVALID_FILE_TYPE";
      return cb(err, false);
    }

    cb(null, true);
  },
});

const handleImageUpload = (req, res, next) => {
  upload.single("image")(req, res, (err) => {
    if (err) {
      if (err.code === "LIMIT_FILE_SIZE") {
        return res.status(400).json({
          success: false,
          message: "File size exceeds the 10MB limit.",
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

    const validation = validateImageBuffer(req.file);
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
const requireStaff = [requireAuth("admin"), requireRole(["administrator"])];

// Executive Dashboard & Overview
router.get(
  "/overview",
  ...requireStaff,
  staffAccountLimiter,
  getDashboardOverview
);

router.get("/payment-exceptions", ...requireStaff, staffAccountLimiter, getPaymentExceptions);
router.post("/payment-exceptions/:reference/retry", ...requireStaff, staffAccountLimiter, staffBulkLimiter, retryPaymentException);

// Products & Inventory Management
router.get(
  "/products/options",
  ...requireStaff,
  staffAccountLimiter,
  validateRequest({ query: schemas.pagination }),
  getAdminProductOptions
);

router.get(
  "/products",
  ...requireStaff,
  staffAccountLimiter,
  validateRequest({ query: schemas.pagination }),
  getAdminProducts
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
  "/products",
  ...requireStaff,
  staffAccountLimiter,
  requireIdempotency,
  validateRequest({ body: schemas.productCreate }),
  createProduct
);

router.post(
  "/upload",
  ...requireStaff,
  staffAccountLimiter,
  uploadLimiter,
  handleImageUpload,
  uploadProductImage
);

router.post(
  "/media/cleanup-orphans",
  ...requireStaff,
  staffBulkLimiter,
  triggerOrphanCleanup
);

// Customers Directory
router.get("/customer-suggestions", ...requireStaff, staffAccountLimiter, getCustomerSuggestions);
router.get(
  "/customers",
  ...requireStaff,
  staffAccountLimiter,
  validateRequest({ query: schemas.pagination }),
  getAdminCustomers
);

router.get(
  "/customers/:id/orders",
  ...requireStaff,
  staffAccountLimiter,
  validateRequest({ params: schemas.idParam, query: schemas.pagination }),
  getAdminCustomerOrders
);

router.get(
  "/customers/payment-lookup",
  ...requireStaff,
  staffReportLimiter,
  lookupAdminPaymentReference
);

router.get(
  "/customers/:id/payments",
  ...requireStaff,
  staffReportLimiter,
  validateRequest({ params: schemas.idParam }),
  getAdminCustomerPayments
);

// Order Management (H4: previously orphaned — now mounted)
router.get(
  "/orders",
  ...requireStaff,
  staffAccountLimiter,
  validateRequest({ query: schemas.pagination }),
  getAdminOrders
);

router.put(
  "/orders/:id/status",
  ...requireStaff,
  staffAccountLimiter,
  validateRequest({ params: schemas.idParam, body: schemas.orderStatus }),
  updateAdminOrderStatus
);

router.patch(
  "/orders/:id/status",
  ...requireStaff,
  staffAccountLimiter,
  validateRequest({ params: schemas.idParam, body: schemas.orderStatus }),
  updateAdminOrderStatus
);

// Dedicated Deep Analytics & Reporting
router.get(
  "/analytics",
  ...requireStaff,
  staffReportLimiter,
  getAdminAnalytics
);

router.get(
  "/analytics/report",
  ...requireStaff,
  staffReportLimiter,
  validateRequest({ query: schemas.analyticsReport }),
  getAdminAnalyticsReport
);

// Employee Access & Staff Directory Management
router.get(
  "/employees",
  ...requireStaff,
  staffAccountLimiter,
  validateRequest({ query: schemas.pagination }),
  getAdminEmployees
);

router.post(
  "/employees/access",
  ...requireStaff,
  staffAccountLimiter,
  validateRequest({ body: schemas.employeeAccess }),
  requestEmployeeAccess
);

router.delete(
  "/employees/invitation",
  ...requireStaff,
  staffAccountLimiter,
  validateRequest({ body: schemas.employeeInvitation }),
  removeEmployeeInvitation
);

router.patch(
  "/employees/:id/approve",
  ...requireStaff,
  staffAccountLimiter,
  validateRequest({ params: schemas.idParam, body: schemas.employeeRole }),
  approveEmployee
);

router.patch(
  "/employees/:id/reject",
  ...requireStaff,
  staffAccountLimiter,
  validateRequest({ params: schemas.idParam, body: schemas.employeeReject }),
  rejectEmployee
);

router.patch(
  "/employees/:id/status",
  ...requireStaff,
  staffAccountLimiter,
  validateRequest({ params: schemas.idParam, body: schemas.employeeStatus }),
  updateEmployeeStatus
);

router.post(
  "/employees/:id/archive",
  ...requireStaff,
  staffAccountLimiter,
  validateRequest({ params: schemas.idParam }),
  archiveEmployee
);

router.post(
  "/employees/:id/revoke-sessions",
  ...requireStaff,
  staffAccountLimiter,
  validateRequest({ params: schemas.idParam }),
  revokeEmployeeSessions
);

// Store Operating Hours Configuration
router.get(
  "/store-hours",
  ...requireStaff,
  staffAccountLimiter,
  getAdminStoreHours
);

router.put(
  "/store-hours",
  ...requireStaff,
  staffAccountLimiter,
  requireIdempotency,
  validateRequest({ body: schemas.storeHoursUpdate }),
  updateAdminStoreHours
);

router.put(
  "/store-hours/peak-toggle",
  ...requireStaff,
  staffAccountLimiter,
  validateRequest({ body: schemas.storeHoursPeakToggle }),
  toggleAdminPeakHours
);

// Customer Suspension Management
router.get(
  "/customer-suspension/lookup",
  ...requireStaff,
  staffAccountLimiter,
  validateRequest({ query: schemas.suspensionLookup }),
  lookupCustomerSuspension
);

router.post(
  "/customer-suspension/suspend",
  ...requireStaff,
  staffAccountLimiter,
  validateRequest({ body: schemas.suspension }),
  suspendCustomer
);

router.post(
  "/customer-suspension/unsuspend",
  ...requireStaff,
  staffAccountLimiter,
  validateRequest({ body: schemas.unsuspension }),
  unsuspendCustomer
);

export default router;

