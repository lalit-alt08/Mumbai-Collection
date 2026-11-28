/**
 * CSRF Protection & Browser-Origin Isolation Middleware
 * Validates Origin and same-origin Referer fallback against panel-specific allowlists.
 */

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const VALID_PANELS = new Set(["customer", "admin", "employee"]);

const normalizeRequestPath = (req) => {
  const raw = String(req?.originalUrl || req?.baseUrl || req?.path || "");
  const withoutQuery = raw.split("?")[0];
  let decoded = withoutQuery;
  try {
    decoded = decodeURIComponent(withoutQuery);
  } catch (_) {}
  const normalized = decoded.toLowerCase().replace(/\/+$/, "");
  return normalized || "/";
};

const matchesPathPrefix = (pathname, prefix) =>
  pathname === prefix || pathname.startsWith(`${prefix}/`);

export const expandOriginsList = (origins = []) => {
  const raw = (Array.isArray(origins) ? origins : [])
    .map((s) => (typeof s === "string" ? s.trim().replace(/\/$/, "") : ""))
    .filter(Boolean);

  const expanded = new Set(raw);
  for (const originStr of raw) {
    try {
      const u = new URL(originStr);
      if (u.hostname.startsWith("www.")) {
        u.hostname = u.hostname.slice(4);
        expanded.add(u.origin);
      } else if (
        !u.hostname.startsWith("admin.") &&
        !u.hostname.startsWith("employee.") &&
        u.hostname.includes(".") &&
        !["localhost", "127.0.0.1"].includes(u.hostname)
      ) {
        u.hostname = `www.${u.hostname}`;
        expanded.add(u.origin);
      }
    } catch (_) {}
  }

  return [...expanded];
};

const parseEnvOrigins = (...envValues) =>
  envValues
    .flatMap((val) => String(val || "").split(","))
    .map((s) => s.trim().replace(/\/$/, ""))
    .filter(Boolean);

export const getOriginsForPanel = (panel, extraAllowed = []) => {
  const adminList = expandOriginsList([
    ...parseEnvOrigins(process.env.ADMIN_ORIGIN || "http://localhost:5174", process.env.ADMIN_ALLOWED_ORIGINS),
  ]);
  const employeeList = expandOriginsList([
    ...parseEnvOrigins(process.env.EMPLOYEE_ORIGIN || "http://localhost:5175", process.env.EMPLOYEE_ALLOWED_ORIGINS),
  ]);

  if (panel === "admin") {
    return [...new Set([...adminList, ...(Array.isArray(extraAllowed) ? extraAllowed : [])])];
  }
  if (panel === "employee") {
    return [...new Set([...employeeList, ...(Array.isArray(extraAllowed) ? extraAllowed : [])])];
  }

  const staffOrigins = new Set([...adminList, ...employeeList]);
  const customerRaw = parseEnvOrigins(
    process.env.CUSTOMER_ORIGIN || "http://localhost:5173",
    process.env.CLIENT_ORIGIN,
    process.env.FRONTEND_URL,
    process.env.ALLOWED_ORIGINS
  );
  const customerList = expandOriginsList(customerRaw).filter((origin) => !staffOrigins.has(origin));

  if (panel === "customer") {
    const filteredExtra = (Array.isArray(extraAllowed) ? extraAllowed : []).filter(
      (origin) => !staffOrigins.has(String(origin || "").trim().replace(/\/$/, ""))
    );
    return [...new Set([...customerList, ...filteredExtra])];
  }

  return expandOriginsList([
    ...customerRaw,
    ...parseEnvOrigins(
      process.env.ADMIN_ORIGIN,
      process.env.ADMIN_ALLOWED_ORIGINS,
      process.env.EMPLOYEE_ORIGIN,
      process.env.EMPLOYEE_ALLOWED_ORIGINS
    ),
    ...(Array.isArray(extraAllowed) ? extraAllowed : []),
  ]);
};

const isOriginMatchingAllowlist = (origin, configuredOrigins, { panel = null } = {}) => {
  if (!origin || typeof origin !== "string") return false;

  try {
    const parsed = new URL(origin);
    const host = parsed.hostname.toLowerCase();
    const isProduction = process.env.NODE_ENV === "production";
    const normalizedOrigin = parsed.origin;
    const expandedOrigins = expandOriginsList(configuredOrigins);

    if (expandedOrigins.includes(normalizedOrigin)) {
      return true;
    }

    if (isProduction) {
      return false;
    }

    if (
      (!isProduction || process.env.ALLOW_LOCAL_ORIGINS === "true") &&
      ["http:", "https:"].includes(parsed.protocol) &&
      ["localhost", "127.0.0.1", "::1"].includes(host)
    ) {
      if (panel === "admin" && parsed.port && parsed.port !== "5174") return false;
      if (panel === "employee" && parsed.port && parsed.port !== "5175") return false;
      if (panel === "customer" && ["5174", "5175"].includes(parsed.port)) return false;
      return true;
    }

    if (
      !panel &&
      parsed.protocol === "https:" &&
      (host === "vercel.app" || host.endsWith(".vercel.app") || host === "trycloudflare.com" || host.endsWith(".trycloudflare.com"))
    ) {
      return true;
    }

    return false;
  } catch {
    return false;
  }
};

export const isOriginAllowed = (origin, allowedOrigins = []) => {
  const envAllowed = parseEnvOrigins(process.env.ALLOWED_ORIGINS);
  const configuredOrigins = [
    ...parseEnvOrigins(
      process.env.CUSTOMER_ORIGIN,
      process.env.ADMIN_ORIGIN,
      process.env.ADMIN_ALLOWED_ORIGINS,
      process.env.EMPLOYEE_ORIGIN,
      process.env.EMPLOYEE_ALLOWED_ORIGINS,
      process.env.CLIENT_ORIGIN,
      process.env.FRONTEND_URL
    ),
    ...envAllowed,
    ...(Array.isArray(allowedOrigins) ? allowedOrigins : []),
  ];

  return isOriginMatchingAllowlist(origin, configuredOrigins, { panel: null });
};

export const isOriginAllowedForPanel = (origin, panel, extraAllowed = []) => {
  if (!VALID_PANELS.has(panel)) {
    return isOriginAllowed(origin, extraAllowed);
  }
  const panelOrigins = getOriginsForPanel(panel, extraAllowed);
  return isOriginMatchingAllowlist(origin, panelOrigins, { panel });
};

export const resolveRequestPanelScope = (req) => {
  const pathname = normalizeRequestPath(req);
  if (matchesPathPrefix(pathname, "/api/admin") || matchesPathPrefix(pathname, "/api/payments/reconcile")) {
    return "admin";
  }
  if (matchesPathPrefix(pathname, "/api/employee")) {
    return "employee";
  }
  if (matchesPathPrefix(pathname, "/api/auth")) {
    const rawPanel =
      req?.body?.context ||
      req?.query?.context ||
      req?.headers?.["x-mumbai-panel"];
    if (VALID_PANELS.has(rawPanel)) {
      return rawPanel;
    }
    const originHeader = req?.headers?.origin;
    if (originHeader) {
      if (isOriginAllowedForPanel(originHeader, "admin")) return "admin";
      if (isOriginAllowedForPanel(originHeader, "employee")) return "employee";
      return "customer";
    }
  }
  return null;
};

export const verifyCsrf = (allowedOrigins = []) => {
  const allowedList = Array.isArray(allowedOrigins) ? allowedOrigins : [];
  const fail = (res, msg) => res.status(403).json({ success: false, message: `CSRF validation failed: ${msg}` });

  return (req, res, next) => {
    const pathname = normalizeRequestPath(req);
    if (matchesPathPrefix(pathname, "/api/payments/webhook") || matchesPathPrefix(pathname, "/api/payments/callback")) {
      return next();
    }
    if (req.method === "OPTIONS") return next();

    const panelScope = resolveRequestPanelScope(req);
    const checkOrigin = (candidateOrigin) =>
      panelScope
        ? isOriginAllowedForPanel(candidateOrigin, panelScope, panelScope === "customer" ? allowedList : [])
        : isOriginAllowed(candidateOrigin, allowedList);

    const originHeader = req.headers.origin;
    const refererHeader = req.headers.referer;

    // Enforce browser-origin isolation on panel reads when Origin/Referer is attached
    if (SAFE_METHODS.has(req.method)) {
      if (panelScope === "admin" || panelScope === "employee" || (panelScope === "customer" && matchesPathPrefix(pathname, "/api/auth"))) {
        if (originHeader) {
          return checkOrigin(originHeader) ? next() : fail(res, `unauthorized origin for ${panelScope} panel.`);
        }
        if (refererHeader) {
          try {
            const refererOrigin = new URL(refererHeader).origin;
            return checkOrigin(refererOrigin) ? next() : fail(res, `unauthorized referer for ${panelScope} panel.`);
          } catch {
            return fail(res, "malformed referer.");
          }
        }
        if (req.headers["sec-fetch-site"] === "cross-site") {
          return fail(res, "cross-site request blocked.");
        }
      }
      return next();
    }

    if (originHeader) {
      return checkOrigin(originHeader) ? next() : fail(res, "unauthorized origin.");
    }

    if (refererHeader) {
      try {
        const refererOrigin = new URL(refererHeader).origin;
        return checkOrigin(refererOrigin) ? next() : fail(res, "unauthorized referer.");
      } catch {
        return fail(res, "malformed referer.");
      }
    }

    if (req.headers["sec-fetch-site"] === "cross-site") {
      return fail(res, "cross-site request blocked.");
    }

    const hasAuthCookie = Boolean(
      req.cookies?.mumbai_customer_auth ||
      req.cookies?.mumbai_admin_auth ||
      req.cookies?.mumbai_employee_auth ||
      req.cookies?.mumbai_wp_auth
    );

    if (!hasAuthCookie || process.env.NODE_ENV === "development" || process.env.NODE_ENV === "test") {
      return next();
    }

    return fail(res, "missing origin and referer headers.");
  };
};

export default verifyCsrf;
